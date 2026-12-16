import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { appendPdfRevision } from '../../src/pdf/edit/incremental-revision.js';
import { printableMarginPdf, sparsePrintableMarginPdf, variedMarginPdf } from '../pdf-page-crop-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const cropTitle = 'Crop PDF pages';
const workers = (page) => page.workers().filter((worker) => /\/page-crop\.worker(?:[.-])/u.test(new URL(worker.url()).pathname)).length;

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Margin review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
}

async function cropDialog(page) {
  await button(page, 'Find PDF tools').click();
  await page.getByRole('combobox', { name: 'Search PDF tools' }).fill('trim blank margins');
  await page.getByRole('option', { name: /^Crop PDF pages/u }).click();
  const dialog = page.getByRole('dialog', { name: cropTitle, exact: true });
  await expect(dialog.getByRole('region', { name: 'Crop area preview' })).toBeVisible();
  return dialog;
}

async function deliver(page, trigger, evidence) {
  const pending = page.waitForEvent('download');
  await trigger.click();
  await (await pending).saveAs(evidence);
  return PDFDocument.load(await readFile(evidence), { updateMetadata: false, throwOnInvalidObject: true });
}

const crops = (doc) => doc.getPages().map((page) => page.getCropBox());
const pageReview = (dialog, number) => dialog.getByRole('navigation', { name: 'Crop review pages' })
  .getByRole('button', { name: new RegExp(`^Page ${number} `, 'u') });
const margin = (dialog, name) => dialog.getByRole('spinbutton', { name, exact: true });
const clearHit = (control) => control.evaluate((element) => {
  const rect = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
});

test('keeps the desktop crop shell and focus while the chosen PDF opens', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const source = await PDFDocument.create();
  source.addPage([430, 610]).drawText('Local crop certificate', { x: 75, y: 480 });
  const bytes = Buffer.from(await source.save());
  const module = /\/(?:assets\/PageCropDialog-[\w-]+\.js|src\/pdf\/PageCropDialog\.jsx)(?:[?].*)?$/u;
  const pending = Promise.withResolvers();
  const hold = async (route) => { await pending.promise; await route.continue().catch(() => {}); };
  await page.route(module, hold);
  await page.goto('./crop-pdf-en.html');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Choose PDF').click()]);
  await chooser.setFiles({ name: 'Local crop certificate.pdf', mimeType: 'application/pdf', buffer: bytes });
  const dialog = page.getByRole('dialog', { name: cropTitle, exact: true });
  const close = button(dialog, 'Close dialog');
  const dimensions = async () => {
    const { x, y, width } = await dialog.boundingBox();
    return { x, y, width };
  };
  try {
    await expect(dialog.getByText('Opening the page crop tool…', { exact: true })).toBeVisible();
    await expect(close).toBeFocused();
    await dialog.evaluate((element) => { window.openCropShell = element; });
    const before = await dimensions();
    expect(before.width).toBe(1080);
    expect((await dialog.boundingBox()).height).toBeLessThan(350);
    pending.resolve();
    const paper = dialog.getByRole('img', { name: 'Original page 1', exact: true });
    await expect(paper).toBeVisible();
    await expect.poll(() => paper.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
    expect(await dialog.evaluate((element) => element === window.openCropShell)).toBe(true);
    expect(await dimensions()).toEqual(before);
    await expect(close).toBeFocused();
  } finally {
    pending.resolve();
    await page.unroute(module, hold);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').press('Enter')]);
  expect(await readFile(await download.path())).toEqual(bytes);
});

test('suggests distinct margin crops, keeps pale ink and reopens a native form, named link and bookmark', async ({ page, baseURL }, evidence) => {
  test.setTimeout(65_000);
  const bytes = await variedMarginPdf();
  await writeFile(evidence.outputPath('before.pdf'), bytes);
  const external = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) external.push(url.href);
  });
  await open(page, bytes);
  const dialog = await cropDialog(page);
  await expect(dialog.getByText('Cropping changes the visible page area. Original content stays in the PDF.')).toBeVisible();
  await button(dialog, 'Suggest crops').click();
  await expect(pageReview(dialog, 4)).toContainText('Blank or annotations only');
  await expect(pageReview(dialog, 5)).toContainText('Suggested');
  await expect(dialog).toContainText('4 pages to crop');
  await expect.poll(() => workers(page)).toBe(0);
  await pageReview(dialog, 3).click();
  await expect(dialog.getByRole('img', { name: 'Original page 3' })).toBeVisible();
  await expect.poll(() => clearHit(button(dialog, 'Preview cropped pages'))).toBe(true);
  await page.screenshot({ path: evidence.outputPath('crop-planner.png') });
  await button(dialog, 'Preview cropped pages').click();
  const comparison = dialog.locator('.paper-comparison-pair img');
  await expect(comparison).toHaveCount(2);
  await expect.poll(() => comparison.evaluateAll((items) => items.every((image) => image.naturalWidth > 0))).toBe(true);
  await page.screenshot({ path: evidence.outputPath('crop-comparison.png') });
  const doc = await deliver(page, button(dialog, 'Download cropped PDF'), evidence.outputPath('cropped.pdf'));
  const [first, second, third, fourth, fifth] = crops(doc);
  expect(first.x).toBeGreaterThan(60);
  expect(second.x).toBeLessThan(40);
  expect(first.y).toBeLessThan(25);
  expect(second.y).toBeLessThan(35);
  expect(third.width).toBeLessThan(455);
  expect(fourth).toEqual({ x: 0, y: 0, width: 500, height: 650 });
  expect(fifth.x).toBeGreaterThan(65);
  expect(fifth.x + fifth.width).toBeGreaterThan(323);
  expect(fifth.x + fifth.width).toBeLessThan(360);
  expect(doc.getForm().getTextField('Dispatch reference').getText()).toBe('000362');
  expect(doc.getPage(2).node.lookup(PDFName.of('UserUnit')).asNumber()).toBe(1.25);
  await button(dialog, 'Change crops').click();
  await expect(dialog.getByRole('combobox', { name: 'Pages to crop', exact: true })).toBeFocused();
  await expect(pageReview(dialog, 3)).toHaveAttribute('aria-pressed', 'true');
  await button(dialog, 'Preview cropped pages').click();
  await button(dialog, 'Open cropped PDF').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.pdf-location')).toContainText('Page 3 of 5');
  await expect(page.locator('[data-pdf-paper="3"]')).toContainText('Rotated dispatch slip');
  await button(page, 'Previous PDF page').click();
  await button(page, 'Previous PDF page').click();
  await button(page.locator('.pdf-sheet-wrap'), 'Go to dispatch slip').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 3 of 5');
  await button(page, 'Previous PDF page').click();
  await button(page.getByRole('list', { name: 'Bookmark list' }), 'Dispatch slip').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 3 of 5');
  expect(external).toEqual([]);
  await expect.poll(() => workers(page)).toBe(0);
});

test('retains screen and print layer artwork in a suggested crop download', async ({ page }, evidence) => {
  const source = await printableMarginPdf();
  await writeFile(evidence.outputPath('print-layer-crop-source.pdf'), source);
  await open(page, source);
  const dialog = await cropDialog(page);
  await button(dialog, 'Suggest crops').click();
  await expect(pageReview(dialog, 1)).toContainText('Suggested');
  await button(dialog, 'Preview cropped pages').click();
  await expect.poll(() => dialog.locator('.paper-comparison-pair img').evaluateAll((items) =>
    items.length === 2 && items.every((image) => image.naturalWidth > 0))).toBe(true);
  const output = await deliver(page, button(dialog, 'Download cropped PDF'), evidence.outputPath('print-layer-cropped.pdf'));
  const [cropped] = crops(output);
  expect(cropped.x).toBeLessThan(57);
  expect(cropped.x + cropped.width).toBeGreaterThan(374);
  expect(cropped.y).toBeLessThan(27);
  expect(cropped.y + cropped.height).toBeGreaterThan(296);
  expect(cropped.width).toBeLessThan(400);
  expect(cropped.height).toBeLessThan(340);
  const options = output.catalog.lookup(PDFName.of('OCProperties'));
  expect(options.lookup(PDFName.of('OCGs')).size()).toBe(2);
});

test('keeps the original crop for fine print marks while cropping another page', async ({ page }, evidence) => {
  const source = await sparsePrintableMarginPdf();
  await writeFile(evidence.outputPath('sparse-print-layer-source.pdf'), source);
  const original = crops(await PDFDocument.load(source));
  await open(page, source);
  const dialog = await cropDialog(page);
  await button(dialog, 'Suggest crops').click();
  const secondPage = pageReview(dialog, 2);
  await expect(secondPage).toContainText('Suggested');
  const firstPageStatus = await pageReview(dialog, 1).innerText();
  await secondPage.click();
  await button(dialog, 'Preview cropped pages').click();
  await expect.poll(() => dialog.locator('.paper-comparison-pair img').evaluateAll((items) =>
    items.length === 2 && items.every((image) => image.naturalWidth > 0))).toBe(true);
  const output = await deliver(page, button(dialog, 'Download cropped PDF'), evidence.outputPath('sparse-print-layer-cropped.pdf'));
  const [first, second] = crops(output);
  expect.soft(firstPageStatus).toContain('Review');
  expect.soft(first).toEqual(original[0]);
  expect(second.width).toBeLessThan(original[1].width);
  expect(second.height).toBeLessThan(original[1].height);
  expect(output.getPage(1).getRotation().angle).toBe(270);
  expect(output.getForm().getTextField('Unrelated reference').getText()).toBe('00072');
});

test('keeps a French decimal crop through typing, keyboard steps and download', async ({ browser, baseURL }, evidence) => {
  const page = await browser.newPage({ baseURL, locale: 'fr-FR' });
  try {
    const source = await PDFDocument.create();
    source.addPage([360, 480]).drawText('Gate inspection record', { x: 30, y: 360, size: 14 });
    await page.goto('./pdf-viewer-fr.html');
    const chosen = page.waitForEvent('filechooser');
    await button(page, 'Choisir un PDF').click();
    await (await chosen).setFiles({
      name: 'Gate inspection.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await source.save()),
    });
    await button(page, 'Chercher un outil PDF').click();
    const finder = page.getByRole('dialog', { name: 'Rechercher un outil PDF' });
    await finder.getByRole('combobox').fill('rogner');
    await finder.getByRole('option', { name: /^Rogner les pages du PDF/u }).click();
    const dialog = page.getByRole('dialog', { name: 'Rogner les pages du PDF', exact: true });
    const left = margin(dialog, 'Gauche');
    await left.fill('');
    await left.pressSequentially('3,');
    await expect(left).toHaveValue('3,');
    await left.pressSequentially('5');
    await expect(left).toHaveValue('3,5');
    await expect(left).toHaveAttribute('aria-valuenow', '3.5');
    await left.press('ArrowUp');
    await expect(left).toHaveValue('4.5');
    await left.press('ArrowDown');
    await expect(left).toHaveValue('3.5');
    await left.fill('3,,5');
    await expect(left).toHaveAttribute('aria-invalid', 'true');
    await left.press('Tab');
    await expect(left).toHaveValue('3.5');
    await button(dialog, 'Prévisualiser les pages rognées').click();
    const pdf = await deliver(page, button(dialog, 'Télécharger le PDF rogné'), evidence.outputPath('french-decimal-crop.pdf'));
    expect(pdf.getPage(0).getCropBox().x).toBeCloseTo(3.5 * 72 / 25.4, 8);
  } finally { await page.close(); }
});

test('applies a reviewed page range with live repeated form values and undoes or redoes only the crop', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const bytes = await variedMarginPdf();
  const original = await PDFDocument.load(bytes);
  await open(page, bytes);
  await button(page, 'Fill form').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  const fields = editor.getByRole('group', { name: 'Fillable fields on the page', exact: true });
  await fields.getByLabel('Dispatch reference', { exact: true }).fill('090012');
  const dialog = await cropDialog(page);
  await dialog.getByRole('combobox', { name: 'Pages to crop', exact: true }).selectOption('range');
  await dialog.getByLabel('Crop page range', { exact: true }).fill('1, 3');
  await expect(dialog.getByRole('navigation', { name: 'Crop review pages' }).getByRole('button')).toHaveCount(2);
  await button(dialog, 'Suggest crops').click();
  await expect(dialog).toContainText('2 pages to crop');
  await button(dialog, 'Preview cropped pages').click();
  await button(dialog, 'Apply in editor').click();
  await expect(dialog).toHaveCount(0);
  const applied = await deliver(page, button(editor, 'Download PDF'), evidence.outputPath('editor-applied.pdf'));
  expect(crops(applied)[0]).not.toEqual(crops(original)[0]);
  expect(crops(applied)[2]).not.toEqual(crops(original)[2]);
  expect(crops(applied)[1]).toEqual(crops(original)[1]);
  expect(applied.getForm().getTextField('Dispatch reference').getText()).toBe('090012');
  await button(editor, 'Undo PDF edit').click();
  const undone = await deliver(page, button(editor, 'Download PDF'), evidence.outputPath('editor-undone.pdf'));
  expect(crops(undone)).toEqual(crops(original));
  expect(undone.getForm().getTextField('Dispatch reference').getText()).toBe('090012');
  await button(editor, 'Redo PDF edit').click();
  const redone = await deliver(page, button(editor, 'Download PDF'), evidence.outputPath('editor-redone.pdf'));
  expect(crops(redone)).toEqual(crops(applied));
});

for (const [title, rotateBeforeCrop] of [
  ['downloads a single reviewed crop with previous PDF revisions and keeps exact Undo bytes', false],
  ['downloads one PDF revision after rotating and cropping the same page', true],
]) test(title, async ({ page }, evidence) => {
  test.setTimeout(65_000);
  const seed = await readFile(new URL('../fixtures/pdf-document-properties/plain-classic.pdf', import.meta.url));
  const pdf = await PDFDocument.load(seed, { updateMetadata: false });
  const rotated = pdf.getPage(1);
  rotated.setRotation(degrees(rotateBeforeCrop ? 90 : 270));
  rotated.setCropBox(8, 12, 380, 280);
  const bytes = Buffer.from(appendPdfRevision(seed, pdf.context, [[rotated.ref, rotated.node]]));
  const lastXref = (file) => /startxref\s+(\d+)\s+%%EOF\s*$/u.exec(file.toString('latin1'))?.[1];
  await writeFile(evidence.outputPath('history-source.pdf'), bytes);
  const panel = page.getByRole('region', { name: 'Organize pages', exact: true });
  const revision = button(panel, 'Download with previous revisions');
  const ordinary = page.getByRole('region', { name: 'PDF editor' }).getByRole('button', { name: 'Download PDF', exact: true });
  const file = (name) => evidence.outputPath(name + '.pdf');

  await open(page, bytes);
  await button(page, 'Next PDF page').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 2 of 2');
  await button(page, 'Edit PDF').click();
  await (await editorPdfTool(page, 'Organize pages')).click();
  await expect(revision).toHaveCount(0);
  if (rotateBeforeCrop) {
    await button(panel, 'Rotate right').click();
    await deliver(page, revision, file('rotation-only'));
  }
  await button(panel, cropTitle).click();
  const dialog = page.getByRole('dialog', { name: cropTitle, exact: true });
  await dialog.getByRole('combobox', { name: 'Pages to crop', exact: true }).selectOption('current');
  await expect(pageReview(dialog, 2)).toBeVisible();
  await margin(dialog, 'Left').fill('6');
  await margin(dialog, 'Top').fill('8');
  await button(dialog, 'Preview cropped pages').click();
  await button(dialog, 'Apply in editor').click();
  await expect(dialog).toHaveCount(0);
  await expect(revision).toBeEnabled();
  await expect(panel.getByText('This copy includes content from earlier PDF revisions.', { exact: true })).toBeVisible();
  const cropped = await deliver(page, ordinary, file('ordinary-crop'));
  expect((await readFile(file('ordinary-crop'))).subarray(0, bytes.length)).not.toEqual(bytes);
  const saved = await deliver(page, revision, file('history-crop'));
  const appended = await readFile(file('history-crop'));
  expect(appended.subarray(0, bytes.length)).toEqual(bytes);
  expect(appended.subarray(bytes.length).toString('latin1')).toContain('/Prev ' + lastXref(bytes));
  const ordinaryCrops = crops(cropped);
  expect(saved.getPageCount()).toBe(ordinaryCrops.length);
  for (const [index, crop] of crops(saved).entries()) {
    for (const [edge, value] of Object.entries(crop)) expect(value).toBeCloseTo(ordinaryCrops[index][edge], 4);
  }
  expect(crops(saved)[0]).toEqual(crops(pdf)[0]);
  expect(crops(saved)[1]).not.toEqual(crops(pdf)[1]);
  expect(saved.getPage(1).getRotation().angle).toBe(rotateBeforeCrop ? 180 : 270);
  expect(saved.getForm().getTextField('Project name').getText()).toBe('Old value');

  await button(page, 'Undo PDF edit').click();
  if (!rotateBeforeCrop) await expect(revision).toHaveCount(0);
  await deliver(page, rotateBeforeCrop ? revision : ordinary, file('undo'));
  expect(await readFile(file('undo'))).toEqual(rotateBeforeCrop ? await readFile(file('rotation-only')) : bytes);
  await button(page, 'Redo PDF edit').click();
  await deliver(page, revision, file('redo'));
  expect(await readFile(file('redo'))).toEqual(appended);

  await button(panel, 'Rotate right').click();
  await expect(revision).toHaveCount(0);
  await button(page, 'Undo PDF edit').click();
  await expect(revision).toBeEnabled();
  if (rotateBeforeCrop) {
    await button(page, 'Undo PDF edit').click();
    await button(page, 'Undo PDF edit').click();
    await expect(revision).toHaveCount(0);
    await deliver(page, ordinary, file('undo-both'));
    expect(await readFile(file('undo-both'))).toEqual(bytes);
  }

  await open(page, appended);
  await button(page, 'Next PDF page').click();
  await expect(page.locator('.pdf-location')).toContainText('Page 2 of 2');
  await expect(page.locator('[data-pdf-paper="2"]')).toContainText('beta page two');
});

test('reviews crop edges on a 320 px touch screen and stops a live margin scan without losing edits', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(65_000);
  const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.holdSuggestion = true;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          const path = new URL(url, location.href).pathname;
          super(url, options);
          this.cropWorker = /\/page-crop\.worker(?:[.-])/u.test(path);
        }
        postMessage(message, ...rest) {
          if (this.cropWorker && message?.action === 'suggest' && window.holdSuggestion) return;
          super.postMessage(message, ...rest);
        }
      };
    });
    await open(page, await variedMarginPdf());
    const dialog = await cropDialog(page);
    const left = button(dialog, 'Move left crop edge');
    await expect(left).toHaveCount(1);
    await left.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const edge = await left.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const point = { x: Math.round(edge.x + edge.width / 2), y: Math.round(edge.y + edge.height / 2) };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, x: point.x + 12 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => Number(await margin(dialog, 'Left').inputValue())).toBeGreaterThan(5);
    const top = button(dialog, 'Move top crop edge');
    await top.press('Shift+ArrowDown');
    await expect(margin(dialog, 'Top')).toHaveValue('2.12');
    const selectedLeft = await margin(dialog, 'Left').inputValue();

    await pageReview(dialog, 4).tap();
    await margin(dialog, 'Left').fill('40');
    await expect(dialog.getByRole('alert')).toContainText('hide a form, link or annotation');
    await expect(button(dialog, 'Preview cropped pages')).toBeDisabled();
    await button(dialog, 'Keep original page').tap();
    await expect(pageReview(dialog, 4)).toContainText('Original');
    await button(dialog, 'Suggest crops').tap();
    await expect.poll(() => workers(page)).toBe(1);
    await button(dialog, 'Stop').tap();
    await expect.poll(() => workers(page)).toBe(0);
    await pageReview(dialog, 1).tap();
    await expect(margin(dialog, 'Left')).toHaveValue(selectedLeft);
    await expect(margin(dialog, 'Top')).toHaveValue('2.12');
    await page.evaluate(() => { window.holdSuggestion = false; });
    await button(dialog, 'Suggest crops').tap();
    await expect(pageReview(dialog, 5)).toContainText('Suggested');
    await expect(pageReview(dialog, 1)).toContainText('Manual');
    await expect(pageReview(dialog, 4)).toContainText('Original');
    await expect(left).toHaveCount(1);
    const bounds = await dialog.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
    await left.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await expect.poll(() => clearHit(button(dialog, 'Close dialog'))).toBe(true);
    await expect.poll(() => clearHit(button(dialog, 'Preview cropped pages'))).toBe(true);
    await page.screenshot({ path: evidence.outputPath('crop-mobile.png') });
    await button(dialog, 'Copy margins to selected pages').tap();
    await expect(dialog).toContainText('pages kept their previous settings');
    await expect(pageReview(dialog, 4)).toContainText('Original');
    await button(dialog, 'Preview cropped pages').tap();
    const doc = await deliver(page, button(dialog, 'Download cropped PDF'), evidence.outputPath('mobile-crop.pdf'));
    expect(crops(doc)[3]).toEqual({ x: 0, y: 0, width: 500, height: 650 });
    await button(dialog, 'Close').tap();
    await expect.poll(() => workers(page)).toBe(0);
  } finally { await page.close(); }
});
