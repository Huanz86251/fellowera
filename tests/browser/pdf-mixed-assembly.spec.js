import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { combineFixture } from '../pdf-combine-fixture.mjs';
import { inspectPdfProperties } from '../../src/pdf/document-properties.js';
import { cameraPhoto, orientedCameraJpeg } from './photo-fixture.js';
import { rasterTextPages } from './scan-fixture.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const assembly = (page) => page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
const result = (page) => page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
const source = (dialog, name) => button(dialog, 'Review source ' + name);
const item = (name, buffer, mimeType) => ({ name, mimeType, buffer: Buffer.from(buffer) });

async function choosePages(dialog, range) {
  await dialog.getByLabel('Source page range').fill(range);
  await button(dialog, 'Select by range').click();
}

async function beforePage(dialog, name, page) {
  await dialog.getByLabel('Photo placement').selectOption({ label: 'Before a page of ' + name });
  await dialog.getByLabel('Before source page').fill(String(page));
}

async function download(page, dialog, evidencePath) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download combined PDF').click()]);
  if (evidencePath) await file.saveAs(evidencePath);
  return readFile(await file.path());
}

async function labelsOf(bytes) {
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try { return await (await task.promise).getPageLabels(); }
  finally { await task.destroy(); }
}

function photoSize(pdf, index) {
  const objects = pdf.getPage(index).node.Resources().lookup(PDFName.of('XObject'));
  const image = objects.values().map((ref) => pdf.context.lookup(ref)).find((value) => value.dict?.lookup(PDFName.of('Subtype')) === PDFName.of('Image'));
  return ['Width', 'Height'].map((name) => image.dict.lookup(PDFName.of(name)).asNumber());
}

test('distinguishes same-named PDF placements from names that already have a source ordinal', async ({ page }) => {
  await page.goto('./en.html');
  await button(page, 'Merge PDFs').click();
  const dialog = assembly(page);
  const picker = dialog.locator('.page-import-intake input[type=file]');
  async function addPdf(name, content) {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText(content);
    await picker.setInputFiles(item(name, await pdf.save(), 'application/pdf'));
  }
  const names = dialog.locator('.page-import-source strong');
  await addPdf('Inspection.pdf', 'North inspection');
  await expect(names).toHaveText(['Inspection.pdf']);
  await addPdf('Inspection.pdf', 'South inspection notes');
  await expect(names).toHaveText(['1 · Inspection.pdf', '2 · Inspection.pdf']);
  await addPdf('1 · Inspection.pdf', 'An actual filename with its own prefix');
  await expect(names).toHaveText(['1 · Inspection.pdf', '2 · Inspection.pdf', '3 · 1 · Inspection.pdf']);
  await button(dialog, 'Remove source 3 · 1 · Inspection.pdf').click();
  await picker.setInputFiles(item('Receipt.png', await cameraPhoto(page), 'image/png'));
  await source(dialog, 'Receipt.png').click();
  await expect(dialog.getByAltText('Photo preview Receipt.png')).toBeVisible();
  await beforePage(dialog, '2 · Inspection.pdf', 1);
  await expect(dialog.locator('.page-import-assembly-order li > span:last-child')).toHaveText([
    '1 · Inspection.pdf', 'Receipt.png', '2 · Inspection.pdf',
  ]);
});

test('places an oriented JPEG between native PDF pages and downloads the reviewed paper, fields, labels and navigation', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin, other = [];
  page.on('request', (request) => { if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) other.push(request.url()); });
  const [a, b, jpeg] = await Promise.all([combineFixture('Checklist'), combineFixture('Appendix'), orientedCameraJpeg(page)]);
  await page.getByLabel('Choose a local file').setInputFiles([item('Checklist.pdf', a, 'application/pdf'), item('Receipt.jpg', jpeg, 'image/jpeg'), item('Appendix.pdf', b, 'application/pdf')]);
  const dialog = assembly(page);
  await expect(source(dialog, 'Receipt.jpg')).toContainText('Photo · 1 page');
  await expect(source(dialog, 'Appendix.pdf')).toContainText('3 of 3 selected');
  await source(dialog, 'Appendix.pdf').click();
  await choosePages(dialog, '3, 1');
  await source(dialog, 'Receipt.jpg').click();
  await expect(dialog.getByAltText('Photo preview Receipt.jpg')).toBeVisible();
  await dialog.getByLabel('Paper size').selectOption('letter');
  await dialog.getByLabel('Page orientation').selectOption('landscape');
  await dialog.getByLabel('Margin (mm)').fill('8');
  await beforePage(dialog, 'Checklist.pdf', 2);
  const order = dialog.locator('.page-import-assembly-order li');
  await expect(order).toHaveText(['Page 1Checklist.pdf', 'Page 2Receipt.jpg', 'Pages 3–4Checklist.pdf', 'Pages 5–6Appendix.pdf']);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('mixed-checklist.pdf'), a);
    await writeFile(evidence.outputPath('mixed-appendix.pdf'), b);
    await writeFile(evidence.outputPath('mixed-camera.jpg'), jpeg);
    await page.screenshot({ path: evidence.outputPath('mixed-order.png') });
  }
  await button(dialog, 'Review combined PDF').click();
  const review = result(page);
  await expect(review.getByText('6 pages from 3 files')).toBeVisible();
  await expect(review.getByText('Checklist.pdf · Source page 1')).toBeVisible();
  await button(review, 'Next created page').click();
  await expect(review.getByAltText('Created PDF page 2')).toBeVisible();
  await expect(review.getByText('Receipt.jpg', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('mixed-review.png') });
  const bytes = await download(page, review, process.env.STRATA_SAVE_EVIDENCE ? evidence.outputPath('mixed-delivered.pdf') : undefined);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(pdf.getPages().map((p) => p.getRotation().angle)).toEqual([0, 0, 0, 0, 90, 0]);
  expect(pdf.getPage(1).getSize()).toEqual({ width: 792, height: 612 });
  expect(photoSize(pdf, 1)).toEqual([1280, 1000]);
  expect(pdf.getForm().getFields().map((field) => field.getText()).sort()).toEqual(['00041', '00073']);
  expect(await labelsOf(bytes)).toEqual(['A-1', '2', 'A-2', 'A-3', '附件-3', '附件-1']);
  expect(await inspectPdfProperties(bytes)).toMatchObject({ pages: 6, openingTarget: { page: 1, values: [52, 390, 1.25] } });
  await button(review, 'Open in workspace').click();
  await expect(page.locator('.pdf-location-label')).toHaveText('A-1');
  await button(page, 'Receipt.jpg').click();
  await expect(page.locator('.pdf-location-target')).toContainText('Page 2 of 6');
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(other).toEqual([]);
});

test('keeps a rotated photo and a reviewed placement through writer cancellation and restores an omitted target on touch', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.pauseMixedPhoto = true;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          this.photoWriter = /\/photo-pdf\.worker[-.]/u.test(new URL(url, location.href).pathname);
        }
        postMessage(message, ...args) {
          if (this.photoWriter && window.pauseMixedPhoto && message?.action === 'append') { window.photoWritePaused = true; return; }
          super.postMessage(message, ...args);
        }
      };
    });
    await page.goto('./?lang=en');
    const [bytes, png] = await Promise.all([combineFixture('Checklist'), cameraPhoto(page)]);
    const longName = 'VeryLongInspectionRecord'.repeat(7) + '.pdf';
    const dropped = await page.evaluateHandle((files) => {
      const transfer = new DataTransfer();
      for (const { name, type, bytes } of files) transfer.items.add(new File([Uint8Array.from(bytes)], name, { type }));
      return transfer;
    }, [{ name: longName, type: 'application/pdf', bytes: [...bytes] }, { name: 'Camera.png', type: 'image/png', bytes: [...png] },
      { name: 'Bad.jpg', type: 'image/jpeg', bytes: [4, 1, 2] }]);
    await page.locator('main').dispatchEvent('drop', { dataTransfer: dropped });
    const dialog = assembly(page);
    const build = button(dialog, 'Review combined PDF');
    await expect(source(dialog, 'Bad.jpg')).toContainText('Needs attention');
    await expect(build).toBeDisabled();
    await button(dialog, 'Remove source Bad.jpg').tap();
    await source(dialog, 'Camera.png').tap();
    await beforePage(dialog, longName, 2);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await button(dialog, 'Rotate photo').tap();
    await expect(dialog.getByAltText('Photo preview Camera.png')).toBeVisible();
    await source(dialog, longName).tap();
    await choosePages(dialog, '1, 3');
    await expect(dialog.getByRole('alert')).toContainText('Choose a destination page still selected');
    await expect(build).toBeDisabled();
    await choosePages(dialog, '1-3');
    await expect(build).toBeEnabled();
    await build.scrollIntoViewIfNeeded();
    expect(await build.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await build.tap();
    await expect.poll(() => page.evaluate(() => window.photoWritePaused === true)).toBe(true);
    await button(dialog, 'Stop combining').tap();
    await expect(dialog.getByText('Combination stopped.', { exact: false })).toBeVisible();
    await expect.poll(() => page.workers().filter((worker) => /\/(?:image|photo-pdf)\.worker[-.]/u.test(new URL(worker.url()).pathname)).length).toBe(0);
    await source(dialog, 'Camera.png').tap();
    await expect(dialog.getByLabel('Before source page')).toHaveValue('2');
    await page.evaluate(() => { window.pauseMixedPhoto = false; });
    await build.tap();
    const review = result(page);
    await expect(review.getByText('4 pages from 2 files')).toBeVisible();
    const pdf = await PDFDocument.load(await download(page, review), { updateMetadata: false });
    expect(photoSize(pdf, 1)).toEqual([1280, 1000]);
    await button(review, 'Back to files').tap();
    await expect(dialog.getByLabel('Before source page')).toHaveValue('2');
  } finally { await context.close(); }
});

test('adds a long photo to an open PDF queue, retains the local splits, and inserts their reviewed bands in sequence', async ({ page }) => {
  await page.goto('./?lang=en');
  await button(page, 'Merge PDFs').click();
  const dialog = assembly(page);
  await dialog.getByLabel('Add files').setInputFiles(item('Checklist.pdf', await combineFixture('Checklist'), 'application/pdf'));
  await expect(source(dialog, 'Checklist.pdf')).toContainText('3 of 3 selected');
  const long = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 380; canvas.height = 1800;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f6eddd'; ctx.fillRect(0, 0, 380, 1800);
    for (let y = 35; y < 1740; y += 100) { ctx.fillStyle = '#324342'; ctx.font = '24px Arial'; ctx.fillText('Receipt row ' + y, 25, y + 35); }
    ctx.fillStyle = '#be422c'; ctx.fillRect(0, 0, 380, 16);
    ctx.fillStyle = '#414cc7'; ctx.fillRect(0, 1784, 380, 16);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await dialog.getByLabel('Add files').setInputFiles(item('Long receipt.png', Buffer.from(long, 'base64'), 'image/png'));
  await source(dialog, 'Long receipt.png').click();
  await beforePage(dialog, 'Checklist.pdf', 3);
  await button(dialog, 'Split across pages').click();
  const split = page.getByRole('dialog', { name: 'Split long photo', exact: true });
  await split.getByLabel('Page overlap').selectOption('5');
  await expect(split.getByAltText('Split page 1 preview')).toBeVisible();
  const count = await split.getByLabel('Split preview page').locator('option').count();
  expect(count).toBeGreaterThan(2);
  await button(split, 'Keep page breaks').click();
  await expect(source(dialog, 'Long receipt.png')).toContainText(`${count} pages`);
  await dialog.getByLabel('Paper size').selectOption('a5');
  await expect(button(dialog, 'Review combined PDF')).toBeDisabled();
  await expect(dialog.getByText('Review the page breaks for “Long receipt.png”.')).toBeVisible();
  await dialog.getByLabel('Paper size').selectOption('a4');
  await expect(dialog.getByLabel('Before source page')).toHaveValue('3');
  await button(dialog, 'Review combined PDF').click();
  const review = result(page);
  await expect(review.getByText(`${count + 3} pages from 2 files`)).toBeVisible();
  const bytes = await download(page, review);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(pdf.getPageCount()).toBe(count + 3);
  for (let page = 2; page < 2 + count; page++) expect(photoSize(pdf, page)[0]).toBe(380);
  expect((await labelsOf(bytes)).at(-1)).toBe('A-3');
});

test('pastes two photos with a PDF and shares the local writer and recognition worker across both photo sources', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const started = [];
  page.on('worker', (worker) => started.push(new URL(worker.url()).pathname));
  const [a, b] = await rasterTextPages(page, [['ALPHA 866134', 'Receiving checkpoint'], ['BRAVO 593764', 'Inspection complete']]);
  const file = await combineFixture('Checklist');
  await page.getByRole('main').evaluate((element, entries) => {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    for (const [name, type, bytes] of entries) event.clipboardData.items.add(new File([Uint8Array.from(bytes)], name, { type }));
    element.dispatchEvent(event);
  }, [['Checklist.pdf', 'application/pdf', [...file]], ['Alpha.png', 'image/png', [...a]], ['Bravo.png', 'image/png', [...b]]]);
  const dialog = assembly(page);
  await expect(source(dialog, 'Bravo.png')).toContainText('Photo · 1 page');
  await source(dialog, 'Alpha.png').click();
  await beforePage(dialog, 'Checklist.pdf', 2);
  await dialog.getByLabel('Make text searchable').check();
  await source(dialog, 'Bravo.png').click();
  await beforePage(dialog, 'Checklist.pdf', 2);
  const build = button(dialog, 'Review combined PDF');
  await build.click();
  const review = result(page);
  await expect(review.getByText('5 pages from 3 files')).toBeVisible({ timeout: 20_000 });
  const bytes = await download(page, review, process.env.STRATA_SAVE_EVIDENCE ? evidence.outputPath('mixed-ocr.pdf') : undefined);
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const text = async (page) => (await (await pdf.getPage(page)).getTextContent()).items.map(({ str }) => str).join(' ');
    expect(await text(2)).toContain('866134');
    expect(await text(3)).toContain('593764');
    expect(await text(4)).toContain('Checklist page 2');
  } finally { await task.destroy(); }
  expect(started.filter((path) => /\/photo-pdf\.worker[-.]/u.test(path))).toHaveLength(1);
  expect(started.filter((path) => path.endsWith('/ocr/worker.min.js'))).toHaveLength(1);
  await button(review, 'Close dialog').click();
  await expect.poll(() => page.workers().length).toBe(0);
});
