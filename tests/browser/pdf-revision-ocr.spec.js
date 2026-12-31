import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { degrees, PDFDocument } from 'pdf-lib';
import { rasterTextPages } from './scan-fixture.js';
import { readerPdfTool } from './pdf-reader-tool.js';

const button = (view, name) => view.getByRole('button', { name, exact: true });
const file = (name, data) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(data) });
const ocrWorker = /\/engines\/ocr\/worker\.min\.js$/;

async function scanPdf(images, { cover = '', rotated = -1 } = {}) {
  const pdf = await PDFDocument.create();
  if (cover) pdf.addPage([450, 610]).drawText(cover, { x: 40, y: 540, size: 21 });
  for (const [i, bytes] of images.entries()) {
    const image = await pdf.embedPng(bytes);
    if (i === rotated) {
      const page = pdf.addPage([676, 508]);
      page.setCropBox(17, 23, 610, 450);
      page.setRotation(degrees(90));
      page.drawImage(image, { x: 627, y: 23, width: 450, height: 610, rotate: degrees(90) });
    } else {
      pdf.addPage([450, 610]).drawImage(image, { x: 0, y: 0, width: 450, height: 610 });
    }
  }
  return pdf.save();
}

async function openComparison(page, earlier, revised, { compact = false } = {}) {
  await page.getByLabel('Choose a local file').setInputFiles(file('scanned-earlier.pdf', earlier));
  const launch = await readerPdfTool(page, 'Compare PDF versions');
  await launch.click();
  const dialog = page.getByRole('dialog', { name: 'Compare PDF versions', exact: true });
  await dialog.getByRole('region', { name: 'Revised', exact: true }).locator('input[type=file]').setInputFiles(file('scanned-revised.pdf', revised));
  return dialog;
}

test('compares scanned wording in two languages after pages move and exports searchable findings', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const header = ['Service inspection', 'Equipment reading SR 017'];
  const chinese = ['现场巡检记录', '项目名称 城北设备维护'];
  // Use short lines and large print so OCR keeps the date and rotated status legible.
  const [before, after] = await rasterTextPages(page, [
    [...header, 'Delivery date: 22 November', 'Keep all records'],
    [...header, 'Delivery date: 3 December', 'Keep all records'],
  ], { bodySize: 50 });
  const [pending, accepted] = await rasterTextPages(page, [
    [...chinese, '交付状态 等待审核', '保留检查记录'],
    [...chinese, '交付状态 完成验收', '保留检查记录'],
  ], { bodySize: 54 });
  const dialog = await openComparison(page,
    await scanPdf([before, pending], { cover: 'Native cover', rotated: 1 }),
    await scanPdf([accepted, after], { cover: 'Native cover', rotated: 0 }));
  const workers = [];
  const unexpected = [];
  const origin = new URL(page.url()).origin;
  page.on('worker', (worker) => { if (ocrWorker.test(worker.url())) workers.push(worker); });
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  await dialog.getByLabel('Scan recognition').selectOption('missing');
  await dialog.getByLabel('Recognition language').selectOption('chi_sim+eng');
  await button(dialog, 'Compare versions').click();
  const filter = dialog.getByLabel('Filter by change type');
  const search = dialog.getByLabel('Find page or changed text');
  await filter.selectOption('text');
  await search.fill('完 成 验 收');
  await expect(dialog.locator('del')).toHaveText('等待审核');
  await expect(dialog.locator('ins')).toHaveText('完成验收');
  await expect(dialog.getByText('Earlier · page 3 · OCR')).toBeVisible();
  await expect(dialog.getByText('Revised · page 2 · OCR')).toBeVisible();
  await search.fill('December');
  await expect(dialog.locator('del')).toHaveText('22 November');
  await expect(dialog.locator('ins')).toHaveText('3 December');
  await expect(dialog.getByText('Earlier · page 2 · OCR')).toBeVisible();
  await expect(dialog.getByText('Revised · page 3 · OCR')).toBeVisible();

  await dialog.getByText('Adjust page pairing', { exact: true }).click();
  await dialog.getByLabel('Revised page to pair').selectOption('');
  await button(dialog, 'Apply pairing').click();
  await expect(dialog.getByRole('button', { name: /^Page 2.*Removed/ })).toBeVisible();
  await dialog.getByText('Adjust page pairing', { exact: true }).click();
  await dialog.getByLabel('Revised page to pair').selectOption('3');
  await button(dialog, 'Apply pairing').click();
  await expect(dialog.getByRole('button', { name: /^Page 2 Page 3/ })).toBeVisible();
  await filter.selectOption('text');
  await search.fill('December');
  await expect(dialog.locator('ins')).toHaveText('3 December');
  expect(workers).toHaveLength(1);
  await expect.poll(() => page.workers().some((worker) => ocrWorker.test(worker.url()))).toBe(false);

  await button(dialog, 'Export report').click();
  const complete = page.waitForEvent('download', { timeout: 24_000 });
  await button(dialog, 'Download report PDF').click();
  const download = await complete;
  const data = await readFile(await download.path());
  expect((await PDFDocument.load(data)).getPageCount()).toBeGreaterThanOrEqual(2);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('comparison-ocr.pdf'), data);
    await page.screenshot({ path: evidence.outputPath('comparison-ocr.png') });
  }
  expect(unexpected).toEqual([]);
});

test('cancels during OCR model loading and replaces a truncated cache entry on retry', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  async function version(text) {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([450, 610]);
    sheet.drawText('Inspection report', { x: 40, y: 540, size: 24 });
    sheet.drawText('Delivery date: ' + text, { x: 40, y: 490, size: 22 });
    return pdf.save();
  }
  const dialog = await openComparison(page, await version('22 November'), await version('3 December'), { compact: true });
  await dialog.getByLabel('Scan recognition').selectOption('all');
  await dialog.getByLabel('Include images and layout').uncheck();
  let release;
  let seen;
  const requestStarted = new Promise((done) => { seen = done; });
  const pending = new Promise((done) => { release = done; });
  const languageModel = '**/engines/ocr/eng.traineddata.gz';
  await page.route(languageModel, async (route) => {
    seen();
    await pending;
    await route.continue().catch(() => {});
  });
  try {
    await button(dialog, 'Compare versions').click();
    await requestStarted;
    await expect(dialog.locator('.download-file')).toContainText('eng.traineddata.gz');
    // The language request and worker startup run in parallel.
    await expect.poll(() => page.workers().some((worker) => ocrWorker.test(worker.url()))).toBe(true);
    await button(dialog, 'Cancel comparison').click();
    await expect(button(dialog, 'Compare versions')).toBeEnabled();
    await expect.poll(() => page.workers().some((worker) => ocrWorker.test(worker.url()))).toBe(false);
  } finally {
    release();
    await page.unroute(languageModel);
  }
  // Simulate a previously stored, incomplete model. One retry must
  // recover the original comparison without a manual site data reset.
  const cacheName = 'fellowera-ocr-4.0.0-best-int-v1';
  const modelUrl = new URL('engines/ocr/eng.traineddata.gz', page.url()).href;
  await page.evaluate(async ({ cacheName, modelUrl }) => {
    const cache = await caches.open(cacheName);
    await cache.put(modelUrl, new Response(Uint8Array.of(24, 0, 0, 0)));
  }, { cacheName, modelUrl });
  await button(dialog, 'Compare versions').click();
  await expect(dialog.locator('del')).toHaveText('22 November');
  await expect(dialog.locator('ins')).toHaveText('3 December');
  await expect(dialog.getByText('Earlier · page 1 · OCR')).toBeVisible();
  await expect.poll(() => page.evaluate(async ({ cacheName, modelUrl }) => {
    const response = await (await caches.open(cacheName)).match(modelUrl);
    return response ? (await response.blob()).size : 0;
  }, { cacheName, modelUrl })).toBeGreaterThan(4);
});

test('retains page comparison and exposes OCR failures without inventing wording changes', async ({ page }) => {
  await page.goto('./?lang=en');
  const [before, after] = await rasterTextPages(page, [
    ['Service inspection', 'Delivery date: 22 November'], ['Service inspection', 'Delivery date: 3 December'],
  ]);
  const dialog = await openComparison(page, await scanPdf([before]), await scanPdf([after]));
  await page.route(ocrWorker, (route) => route.abort('failed'));
  await dialog.getByLabel('Scan recognition').selectOption('missing');
  await button(dialog, 'Compare versions').click();
  await expect(dialog.getByText(/Earlier page 1.*OCR did not finish/)).toBeVisible();
  await expect(dialog.getByText(/Revised page 1.*OCR did not finish/)).toBeVisible();
  await expect(dialog.locator('del,ins')).toHaveCount(0);
  await expect(dialog.getByRole('img', { name: 'Earlier · page 1', exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Revised · page 1', exact: true })).toBeVisible();
});
