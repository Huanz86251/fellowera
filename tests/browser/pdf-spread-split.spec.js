import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { annotationEntries, tagValue } from '../../src/pdf/tagged-page-objects.js';
import { spreadBookPdf, stackedSpreadPdf } from '../pdf-spread-fixture.mjs';
import { gutterSpreadPdf } from '../pdf-gutter-fixture.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const splitWorker = (worker) => /\/spread\.worker(?:[.-])/u.test(new URL(worker.url()).pathname);
const gutterWorker = (worker) => /\/spread-gutter\.worker(?:[.-])/u.test(new URL(worker.url()).pathname);

async function open(page, bytes, filename = 'Book scan.pdf') {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
}

async function splitDialog(page, query = 'split a page in half') {
  await button(page, 'Find PDF tools').click();
  const search = page.getByRole('combobox', { name: 'Search PDF tools' });
  await search.fill(query);
  await page.getByRole('option', { name: /^Split two-page scans/u }).click();
  const dialog = page.getByRole('dialog', { name: 'Split two-page scans' });
  await expect(dialog.getByRole('navigation', { name: 'Source pages' })).toBeVisible();
  return dialog;
}

async function resultDownload(page, dialog, evidence) {
  const action = button(dialog, 'Download split PDF');
  await expect(action).toBeEnabled({ timeout: 20_000 });
  const pending = page.waitForEvent('download');
  await action.click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/-reading-pages\.pdf$/u);
  if (evidence) await download.saveAs(evidence);
  return readFile(await download.path());
}

test('drags a local spread cut, reverses reading order, keeps the cover and downloads isolated native and OCR pages', async ({ page }, evidence) => {
  const original = await spreadBookPdf();
  await open(page, original);
  const dialog = await splitDialog(page);
  await dialog.getByRole('combobox', { name: 'Reading order', exact: true }).selectOption('reverse');
  await expect(dialog.getByRole('checkbox', { name: 'Split source page 1', exact: true })).not.toBeChecked();
  await expect(dialog.getByText('3 source pages → 5 reading pages', { exact: true })).toBeVisible();
  const paper = dialog.locator('.spread-paper');
  await expect(paper.getByRole('img', { name: 'Source PDF page 2' })).toBeVisible();
  const bounds = await paper.boundingBox();
  const grabbed = bounds.x + bounds.width / 2 + 14;
  await page.mouse.move(grabbed, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await expect(dialog.getByRole('slider')).toHaveValue('50');
  await page.mouse.move(grabbed + bounds.width * .04, bounds.y + bounds.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(dialog.getByRole('slider')).toHaveValue('54');
  await button(dialog, 'Source 3 4–5').click();
  await expect(dialog.getByRole('slider')).toHaveValue('50');
  await button(dialog, 'Source 2 2–3').click();
  await expect(dialog.getByRole('slider')).toHaveValue('54');
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await dialog.screenshot({ path: evidence.outputPath('spread-review.png') });
    await writeFile(evidence.outputPath('spread-source.pdf'), original);
  }
  const external = [];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/u, (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await button(dialog, 'Review split PDF').click();
  const preview = dialog.getByRole('region', { name: 'Split PDF preview' });
  await expect(preview).toBeFocused();
  await expect(preview.getByRole('img', { name: 'Created PDF page 2' })).toBeVisible();
  const bytes = await resultDownload(page, dialog, process.env.STRATA_SAVE_EVIDENCE && evidence.outputPath('spread-rtl.pdf'));
  await button(preview, 'Next created page').click();
  await expect(preview.getByRole('img', { name: 'Created PDF page 3' })).toBeVisible();
  const task = getDocument({ data: new Uint8Array(bytes) });
  try {
    const doc = await task.promise;
    const values = [];
    for (const number of [2, 3, 4, 5]) values.push((await (await doc.getPage(number)).getTextContent()).items.map(({ str }) => str).join('').trim());
    expect(values).toEqual(['RIGHT FIR', 'LEFT REED', 'ROTATED PINE', 'ROTATED OAK']);
    const [left, right] = await doc.getOutline();
    expect(await doc.getPageIndex(left.dest[0])).toBe(2);
    expect(await doc.getPageIndex(right.dest[0])).toBe(1);
  } finally { await task.destroy(); }
  expect(external).toEqual([]);
  await button(dialog, 'Back to settings').click();
  await expect(button(dialog, 'Review split PDF')).toBeFocused();
  await expect(dialog.getByRole('slider')).toHaveValue('54');
  await button(dialog, 'Close').click();
  await expect(button(page, 'Find PDF tools')).toBeFocused();
  await open(page, bytes, 'Split reading copy.pdf');
  const cover = page.locator('.pdf-sheet-wrap').filter({ has: page.locator('[data-pdf-paper="1"]') });
  const links = cover.locator('.pdf-link-overlay');
  await expect(links).toHaveCount(2);
  await links.first().click();
  await expect(page.locator('[data-pdf-paper="3"]')).toContainText('LEFT REED');
  await button(page, 'Right chapter').click();
  await expect(page.locator('[data-pdf-paper="2"]')).toContainText('RIGHT FIR');
});

test('stops a pending local split without losing settings and includes the current editor annotation', async ({ page }, evidence) => {
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage;
    let blocked = false;
    Worker.prototype.postMessage = function (message, ...args) {
      if (!blocked && message.action === 'fix' && message.payload?.axis === 'horizontal') {
        blocked = true;
        document.documentElement.setAttribute('data-blocked-spread-fix', '');
        return;
      }
      return send.call(this, message, ...args);
    };
  });
  await open(page, await stackedSpreadPdf(), 'Stacked pages.pdf');
  await button(page, 'Edit PDF').click();
  await button(page, 'Add text').click();
  await page.getByLabel('Text', { exact: true }).fill('EDITOR NOTE');
  const canvas = page.locator('.edit-sheet');
  await expect(canvas.locator('img')).toBeVisible();
  const bounds = await canvas.boundingBox();
  await page.mouse.click(bounds.x + bounds.width * .23, bounds.y + bounds.height * .19);
  await expect(canvas.getByRole('button', { name: 'EDITOR NOTE' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await splitDialog(page);
  await button(dialog, 'Top and bottom').click();
  const order = dialog.getByRole('combobox', { name: 'Reading order', exact: true });
  await order.selectOption('reverse');
  await expect(dialog.getByText('1 source page → 2 reading pages')).toBeVisible();
  await button(dialog, 'Review split PDF').click();
  await expect(page.locator('html')).toHaveAttribute('data-blocked-spread-fix', '');
  await expect.poll(() => page.workers().filter(splitWorker).length).toBe(1);
  const downloads = [];
  page.on('download', (download) => downloads.push(download));
  await button(dialog, 'Stop').click();
  await expect.poll(() => page.workers().filter(splitWorker).length).toBe(0);
  await expect(button(dialog, 'Review split PDF')).toBeFocused();
  await expect(order).toHaveValue('reverse');
  expect(downloads).toHaveLength(0);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('spread-mobile-settings.png') });
  await button(dialog, 'Review split PDF').click();
  const bytes = await resultDownload(page, dialog, process.env.STRATA_SAVE_EVIDENCE && evidence.outputPath('spread-stack.pdf'));
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBe(2);
  expect(annotationEntries(doc.getPage(0))).toHaveLength(0);
  expect(annotationEntries(doc.getPage(1)).map(({ dict }) => tagValue(dict, 'Contents').decodeText())).toContain('EDITOR NOTE');
  await expect.poll(() => page.workers().filter(splitWorker).length).toBe(0);
});

test('suggests each photographed or text gutter, reviews artwork, and writes the exact chosen PDF cuts', async ({ page }, evidence) => {
  const source = await gutterSpreadPdf();
  const external = [];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1[:/]|localhost[:/])/u, (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await open(page, source, 'Offset book gutters.pdf');
  const dialog = await splitDialog(page, 'book gutter');
  await button(dialog, 'Find cut lines').click();
  await expect(dialog.getByText('2 suggested · 1 to review', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.workers().filter(gutterWorker).length).toBe(0);
  await expect(dialog.getByRole('checkbox', { name: 'Split source page 1', exact: true })).not.toBeChecked();
  const cut = dialog.getByRole('slider');
  const left = Number(await cut.inputValue());
  expect(Math.abs(left - 46)).toBeLessThanOrEqual(1.5);
  await expect(button(dialog, 'Source 2 2–3')).toHaveAccessibleDescription('Suggested · gap');
  await button(dialog, 'Source 3 4–5').click();
  const spine = Number(await cut.inputValue());
  expect(Math.abs(spine - 58)).toBeLessThanOrEqual(1.5);
  await expect(button(dialog, 'Source 3 4–5')).toHaveAccessibleDescription('Suggested · spine');
  if (process.env.STRATA_SAVE_EVIDENCE) await dialog.screenshot({ path: evidence.outputPath('gutter-spine-review.png') });
  await button(dialog, 'Review next cut').click();
  await expect(cut).toBeFocused();
  await expect(cut).toHaveValue('50');
  await expect(dialog).toContainText('No clear gutter was found.');
  await button(dialog, 'Use this cut').click();
  await expect(cut).toBeFocused();
  await expect(button(dialog, 'Source 4 6–7')).toHaveAccessibleDescription('Adjusted');
  await button(dialog, 'Source 2 2–3').click();
  await cut.press('ArrowRight');
  await expect(cut).toHaveValue(String(left + .5));
  await button(dialog, 'Top and bottom').click();
  await button(dialog, 'Left and right').click();
  await expect(cut).toHaveValue(String(left + .5));
  await button(dialog, 'Use suggested cut at ' + left + '%').click();
  await expect(cut).toBeFocused();
  await expect(cut).toHaveValue(String(left));
  await dialog.getByRole('combobox', { name: 'Reading order', exact: true }).selectOption('reverse');
  await button(dialog, 'Review split PDF').click();
  const bytes = await resultDownload(page, dialog, process.env.STRATA_SAVE_EVIDENCE && evidence.outputPath('gutter-reading-pages.pdf'));
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('gutter-source.pdf'), source);
    await writeFile(evidence.outputPath('gutter-positions.json'), JSON.stringify({ left, spine, art: 50 }));
  }
  const output = await PDFDocument.load(bytes);
  expect(output.getPageCount()).toBe(7);
  expect(output.getPage(0).getCropBox()).toEqual({ x: 0, y: 0, width: 352, height: 480 });
  expect(output.getPage(1).getCropBox().x).toBeCloseTo(720 * left / 100, 4);
  expect(output.getPage(3).getCropBox().y).toBeCloseTo(12 + 708 * spine / 100, 4);
  expect(output.getPage(3).getRotation().angle).toBe(90);
  const coverLink = annotationEntries(output.getPage(0))[0].dict.lookup(PDFName.of('Dest'));
  expect(coverLink.get(0)).toBe(output.getPage(3).ref);
  expect(external).toEqual([]);
});

test('returns focus to the manual cut when stopping the last pending gutter', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 810 });
  await page.addInitScript(() => {
    const native = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.action === 'find-gutter') {
        document.documentElement.setAttribute('data-gutter-pending', '');
        return;
      }
      return native.call(this, message, ...args);
    };
  });
  await open(page, await gutterSpreadPdf(), 'Single pending gutter.pdf');
  const dialog = await splitDialog(page);
  await dialog.getByRole('combobox', { name: 'Pages to split', exact: true }).selectOption('range');
  await dialog.getByLabel('Source page numbers', { exact: true }).fill('2');
  const find = button(dialog, 'Find cut lines');
  await find.click();
  await expect(page.locator('html')).toHaveAttribute('data-gutter-pending', '');
  const cut = dialog.getByRole('slider');
  await cut.press('ArrowRight');
  await expect(cut).toHaveValue('50.5');
  await button(dialog, 'Stop finding cut lines').press('Enter');
  await expect(find).toBeDisabled();
  await expect(cut).toBeFocused();
  await expect.poll(() => page.workers().filter(gutterWorker).length).toBe(0);
});

test('stops cut analysis at phone width, retains completed suggestions, and resumes the remaining pages', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 810 });
  await page.addInitScript(() => {
    const native = Worker.prototype.postMessage;
    window.spreadAnalysisCalls = 0;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.action === 'find-gutter' && ++window.spreadAnalysisCalls === 2) return;
      return native.call(this, message, ...args);
    };
  });
  await open(page, await gutterSpreadPdf(), 'Mobile book scan.pdf');
  const dialog = await splitDialog(page);
  const find = button(dialog, 'Find cut lines');
  await find.click();
  await expect(dialog.getByText('Checked 1 of 3 pages', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.workers().filter(gutterWorker).length).toBe(1);
  const cut = dialog.getByRole('slider');
  const previousCut = Number(await cut.inputValue());
  await cut.press('ArrowRight');
  await expect(cut).toHaveValue(String(previousCut + .5));
  await button(dialog, 'Stop finding cut lines').click();
  await expect(find).toBeFocused();
  await expect.poll(() => page.workers().filter(gutterWorker).length).toBe(0);
  await expect(cut).toHaveValue(String(previousCut + .5));
  await find.click();
  await expect(dialog.getByText('1 suggested · 1 to review', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(cut).toHaveValue(String(previousCut + .5));
  await expect.poll(() => page.evaluate(() => window.spreadAnalysisCalls)).toBe(4);
  await expect.poll(() => page.workers().filter(gutterWorker).length).toBe(0);
  await button(dialog, 'Review next cut').click();
  await expect(cut).toBeFocused();
  await expect(cut).toHaveValue('50');
});
