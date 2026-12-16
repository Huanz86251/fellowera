import { expect, test } from '@playwright/test';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { fillableWorkOrderPdf } from '../pdf-fixture.mjs';
import { imageExportPdf, imageSourceLimitPdf, inheritedStampExportPdf, layeredImageExportPdf } from '../pdf-page-image-fixture.mjs';
import { readerPdfTool } from './pdf-reader-tool.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const selector = (scope, name) => scope.getByRole('combobox', { name, exact: true });
const panel = (page, lang = 'en') => page.getByRole('dialog', { name: lang === 'zh' ? 'PDF 转图片' : 'PDF to images', exact: true });
const file = (name, buffer) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(buffer) });

async function open(page, name, source, lang = 'en') {
  await page.goto('./?lang=' + lang);
  await page.locator('input[type=file]').first().setInputFiles(file(name, source));
}

async function download(page, control, target) {
  await expect(control).toBeEnabled();
  const pending = page.waitForEvent('download');
  await control.click();
  const event = await pending;
  await event.saveAs(target);
  return event.suggestedFilename();
}

async function unzip(filepath) {
  const archive = new ZipReader(new BlobReader(new Blob([await readFile(filepath)])));
  try {
    return new Map(await Promise.all((await archive.getEntries()).map(async (entry) =>
      [entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter()))])));
  } finally { await archive.close(); }
}

function pngHeader(bytes) {
  for (let start = 8; start + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(start);
    if (bytes.toString('ascii', start + 4, start + 8) === 'pHYs') {
      return [bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes.readUInt32BE(start + 8), bytes[start + 16]];
    }
    start += length + 12;
  }
  throw new Error('Missing PNG density.');
}

async function findImageTool(page) {
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('PDF to PNG');
  return finder.getByRole('option', { name: /^PDF to images/u });
}

test('keeps the page image preview and receipts specific to current settings', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      if (window.failPageImageExport && Math.max(this.width, this.height) > 1100) {
        window.rejectPageImageExport = () => callback(null);
        return;
      }
      if (window.holdFirstImagePreview && this.width === 360 && this.height === 550) {
        return encode.call(this, (blob) => { window.releaseFirstImagePreview = () => callback(blob); }, type, quality);
      }
      return encode.call(this, callback, type, quality);
    };
  });
  await page.goto('./pdf-to-png-en.html');
  await page.locator('input[type=file]').first().setInputFiles(file('Sample plates.pdf', await imageExportPdf()));
  const dialog = panel(page);
  const review = dialog.getByRole('region', { name: 'Image preview', exact: true });
  const invalid = review.getByText('Correct the export settings to preview the image.', { exact: true });
  const primary = button(dialog, 'Download image ZIP');
  const previewDownload = button(dialog, 'Download previewed page');
  const dpi = dialog.getByRole('textbox', { name: 'Resolution (DPI)', exact: true });
  await expect(review.getByRole('img')).toBeVisible();
  await dpi.fill('700');
  await expect(review.getByRole('img')).toHaveCount(0);
  await expect(invalid).toBeVisible();
  await expect(primary).toBeDisabled();
  await button(dialog, '72 DPI').click();
  await selector(dialog, 'Pages to export').selectOption('range');
  const range = dialog.getByRole('textbox', { name: 'Page numbers', exact: true });
  await range.fill('0, 3');
  await expect(invalid).toBeVisible();
  await expect(review.getByRole('img')).toHaveCount(0);
  await range.fill('3, 1');

  const viewed = selector(dialog, 'Preview page');
  await viewed.selectOption('3');
  await expect(review.getByRole('img', { name: 'Image preview of page 3', exact: true })).toBeVisible();
  await page.evaluate(() => { window.holdFirstImagePreview = true; });
  await viewed.selectOption('1');
  await expect.poll(() => page.evaluate(() => Boolean(window.releaseFirstImagePreview))).toBe(true);
  await expect(review.getByRole('img')).toHaveCount(0);
  await expect(previewDownload).toBeDisabled();
  await expect(primary).toBeEnabled();
  await page.evaluate(() => { window.holdFirstImagePreview = false; window.releaseFirstImagePreview(); });
  await expect(review.getByRole('img', { name: 'Image preview of page 1', exact: true })).toBeVisible();
  await expect(previewDownload).toBeEnabled();

  await button(dialog, '300 DPI').click();
  await expect(primary).toBeEnabled();
  await expect(review.getByRole('img')).toBeVisible();
  const paper = review.locator('.page-image-paper');
  const beforeExport = await paper.boundingBox();
  await page.evaluate(() => { window.failPageImageExport = true; });
  await primary.click();
  await expect(button(dialog, 'Stop export')).toBeFocused();
  await expect.poll(() => page.evaluate(() => Boolean(window.rejectPageImageExport))).toBe(true);
  const rendering = await paper.boundingBox();
  await page.evaluate(() => window.rejectPageImageExport());
  const failure = dialog.getByRole('alert').filter({ hasText: 'The image export could not finish.' });
  await expect(failure).toBeVisible();
  const failed = await paper.boundingBox();
  await selector(dialog, 'Image format').selectOption('jpg');
  await expect(failure).toHaveCount(0);
  await page.evaluate(() => { window.failPageImageExport = false; });
  await button(dialog, '72 DPI').click();
  const target = evidence.outputPath('resumed-images.zip');
  await download(page, primary, target);
  const files = await unzip(target);
  expect([...files.keys()]).toEqual(['01 - Sample plates - page 3.jpg', '02 - Sample plates - page 1.jpg']);
  for (const bytes of files.values()) expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
  const saved = await paper.boundingBox();
  await evidence.attach('page image export bounds', { body: JSON.stringify({ beforeExport, rendering, failed, saved }),
    contentType: 'application/json' });
  for (const bounds of [rendering, failed, saved]) {
    expect(Math.abs(bounds.y - beforeExport.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(bounds.x - beforeExport.x)).toBeLessThanOrEqual(1);
  }
});

test('retries a failed browser image load without changing the selected pages or settings', async ({ page }, evidence) => {
  await page.addInitScript(() => {
    const createImageUrl = URL.createObjectURL;
    URL.createObjectURL = function (blob) {
      const url = createImageUrl.call(this, blob);
      if (window.revokeNextJpegPreview && blob.type === 'image/jpeg') {
        window.revokeNextJpegPreview = false;
        URL.revokeObjectURL(url);
      }
      return url;
    };
  });
  await page.goto('./pdf-to-jpg-en.html');
  await page.locator('input[type=file]').first().setInputFiles(file('Sample plates.pdf', await imageExportPdf()));
  const dialog = panel(page);
  const review = dialog.getByRole('region', { name: 'Image preview', exact: true });
  const preview = review.getByRole('img', { name: 'Image preview of page 3', exact: true });
  const primary = button(dialog, 'Download image ZIP');
  const previewDownload = button(dialog, 'Download previewed page');
  await selector(dialog, 'Pages to export').selectOption('range');
  await dialog.getByRole('textbox', { name: 'Page numbers', exact: true }).fill('3, 1');
  await selector(dialog, 'Preview page').selectOption('3');
  await expect(preview).toBeVisible();
  await page.evaluate(() => { window.revokeNextJpegPreview = true; });
  await button(dialog, '72 DPI').click();
  const retry = button(review, 'Retry preview');
  await expect(retry).toBeVisible();
  await expect(preview).toHaveCount(0);
  await expect(previewDownload).toBeDisabled();
  await expect(primary).toBeEnabled();
  await retry.click();
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((image) => [image.naturalWidth, image.naturalHeight])).toEqual([310, 500]);
  await expect(selector(dialog, 'Image format')).toHaveValue('jpg');
  await expect(dialog.getByRole('textbox', { name: 'Page numbers', exact: true })).toHaveValue('3, 1');
  const saved = evidence.outputPath('preview-retry.jpg');
  await download(page, previewDownload, saved);
  expect((await readFile(saved)).subarray(0, 3).toString('hex')).toBe('ffd8ff');
});

for (const format of ['png', 'jpg']) test(`starts a direct PDF to ${format.toUpperCase()} conversion with every page`, async ({ page }, proof) => {
  await page.goto(`./pdf-to-${format}-en.html`);
  await page.locator('input[type=file]').first().setInputFiles(file('Converted plates.pdf', await imageExportPdf()));
  const dialog = panel(page);
  await expect(selector(dialog, 'Pages to export')).toHaveValue('all');
  await expect(selector(dialog, 'Image format')).toHaveValue(format);
  await button(dialog, '72 DPI').click();
  const target = proof.outputPath('page-images.zip');
  await download(page, button(dialog, 'Download image ZIP'), target);
  const files = await unzip(target);
  expect([...files.keys()]).toEqual([1, 2, 3].map((page) => `0${page} - Converted plates - page ${page}.${format}`));
  for (const bytes of files.values()) if (format === 'png') {
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  } else {
    expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
  }
});

test('previews rotated crops and exports ordered PNGs with physical resolution', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  const source = await imageExportPdf();
  await writeFile(evidence.outputPath('original-images.pdf'), source);
  await open(page, 'Sample plates.pdf', source);
  await (await findImageTool(page)).click();
  const dialog = panel(page);
  await expect(selector(dialog, 'Pages to export')).toHaveValue('current');
  await selector(dialog, 'Pages to export').selectOption('range');
  await dialog.getByRole('textbox', { name: 'Page numbers', exact: true }).fill('3, 1, 3');
  await expect(dialog.getByText('2 pages selected', { exact: true })).toBeVisible();
  await selector(dialog, 'Preview page').selectOption('3');
  await expect(dialog.getByRole('img', { name: 'Image preview of page 3' })).toBeVisible();
  await expect(dialog.getByText('645 × 1,041 px · 150 DPI', { exact: true })).toBeVisible();
  await page.screenshot({ path: evidence.outputPath('selected-pages.png') });
  const singlePath = evidence.outputPath('cropped-page.png');
  const preview = button(dialog, 'Download previewed page');
  const [single] = await Promise.all([page.waitForEvent('download'), preview.press('Enter')]);
  expect(single.suggestedFilename()).toBe('Sample plates - page 3.png');
  await single.saveAs(singlePath);
  await expect(preview).toBeFocused();
  const requested = dialog.getByRole('status').filter({ hasText: 'Check your browser downloads.' });
  await expect(requested).toHaveText('Download requested for Sample plates - page 3.png. Check your browser downloads.');
  await selector(dialog, 'Preview page').selectOption('1');
  await expect(requested).toHaveCount(0);
  await selector(dialog, 'Preview page').selectOption('3');
  const zipPath = evidence.outputPath('ordered-images.zip');
  const archive = button(dialog, 'Download image ZIP');
  await download(page, archive, zipPath);
  await expect(archive).toBeFocused();
  await expect(requested).toHaveText('Download requested for Sample plates - images.zip. Check your browser downloads.');
  const files = await unzip(zipPath);
  expect([...files.keys()]).toEqual(['01 - Sample plates - page 3.png', '02 - Sample plates - page 1.png']);
  expect(pngHeader(files.get('01 - Sample plates - page 3.png'))).toEqual([645, 1041, 5906, 1]);
  expect(pngHeader(files.get('02 - Sample plates - page 1.png'))).toEqual([750, 1145, 5906, 1]);
  expect(files.get('01 - Sample plates - page 3.png')).toEqual(await readFile(singlePath));
  await selector(dialog, 'Image format').selectOption('jpg');
  await expect(requested).toHaveCount(0);
  await button(dialog, 'Close dialog').click();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
});

test('refuses page images when the source artwork exceeds the renderer limit', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  const source = await imageSourceLimitPdf();
  const filename = 'Large artwork.pdf';
  const warning = 'Page 2 contains an image that exceeds the browser rendering limit.';
  const deliveries = [];
  page.on('download', (event) => deliveries.push(event.suggestedFilename()));
  await open(page, filename, source);
  await (await findImageTool(page)).click();
  const dialog = panel(page);
  const scope = selector(dialog, 'Pages to export');
  const pages = dialog.getByRole('textbox', { name: 'Page numbers', exact: true });
  const previewPage = selector(dialog, 'Preview page');
  const zip = button(dialog, 'Download image ZIP');
  await button(dialog, '72 DPI').click();
  await scope.selectOption('range');
  await pages.fill('3,2,1');
  await previewPage.selectOption('3');
  await expect(dialog.getByRole('img', { name: 'Image preview of page 3' })).toBeVisible();
  await zip.click();
  await expect(dialog.getByRole('alert').filter({ hasText: warning })).toBeVisible();
  await expect(scope).toBeFocused();
  await expect(zip).toBeDisabled();
  expect(deliveries).toEqual([]);

  await previewPage.selectOption('2');
  await expect(dialog.getByRole('status').filter({ hasText: warning })).toBeVisible();
  await expect(dialog.getByRole('img')).toHaveCount(0);
  await expect(button(dialog, 'Download previewed page')).toBeDisabled();
  await expect(zip).toBeDisabled();
  await dialog.screenshot({ path: evidence.outputPath('source-image-limit.png') });

  await pages.fill('3,1');
  const target = evidence.outputPath('safe-pages.zip');
  await download(page, zip, target);
  const files = await unzip(target);
  expect([...files.keys()]).toEqual(['01 - Large artwork - page 3.png', '02 - Large artwork - page 1.png']);
  const expectedPixels = [[0, 204, 0], [0, 0, 0]];
  for (const [index, bytes] of [...files.values()].entries()) {
    expect(pngHeader(bytes)).toEqual([144, 144, 2835, 1]);
    const center = await page.evaluate(async (values) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(values)], { type: 'image/png' }));
      const draw = new OffscreenCanvas(image.width, image.height).getContext('2d');
      draw.drawImage(image, 0, 0);
      image.close();
      return [...draw.getImageData(72, 72, 1, 1).data.slice(0, 3)];
    }, [...bytes]);
    expect(center).toEqual(expectedPixels[index]);
  }
  await button(dialog, 'Close dialog').click();
  const original = evidence.outputPath('original.pdf');
  await download(page, button(page, 'Download this PDF'), original);
  expect(await readFile(original)).toEqual(Buffer.from(source));

  await button(page, 'Edit PDF').click();
  await expect(page.locator('.edit-sheet').getByRole('img')).toBeVisible({ timeout: 20_000 });
  await (await findImageTool(page)).click();
  await scope.selectOption('range');
  await pages.fill('2');
  await selector(dialog, 'Image format').selectOption('jpg');
  await expect(dialog.getByRole('status').filter({ hasText: warning })).toBeVisible();
  await expect(button(dialog, 'Download image')).toBeDisabled();
  expect(deliveries).toEqual(['Large artwork - images.zip', filename]);
});

test('exports the reader’s reviewed PDF layers and retains authored defaults on a direct route', async ({ page }, evidence) => {
  const source = await layeredImageExportPdf();
  const reviewed = [[255, 255, 255], [36, 89, 199], [36, 153, 76]];
  const authored = [[204, 31, 41], [255, 255, 255], [36, 153, 76]];
  async function readPixels(input) {
    const preview = input instanceof HTMLImageElement;
    if (preview) await input.decode();
    const image = preview ? input : await createImageBitmap(new Blob([Uint8Array.from(input)]));
    const width = preview ? image.naturalWidth : image.width;
    const height = preview ? image.naturalHeight : image.height;
    const canvas = new OffscreenCanvas(width, height);
    const drawing = canvas.getContext('2d');
    drawing.drawImage(image, 0, 0);
    if (!preview) image.close();
    return [70, 175, 280].map((x) => [...drawing.getImageData(Math.round(x * width / 360),
      Math.round(127 * height / 220), 1, 1).data.slice(0, 3)]);
  }
  function expectColors(values, expected) {
    expect(Math.max(...values.flatMap((color, i) => color.map((channel, j) => Math.abs(channel - expected[i][j]))))).toBeLessThanOrEqual(8);
  }
  async function verifyExport(format, colors, target) {
    const dialog = panel(page);
    await button(dialog, '72 DPI').click();
    await expect(selector(dialog, 'Image format')).toHaveValue(format);
    const preview = dialog.getByRole('img', { name: 'Image preview of page 1' });
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate((image) => [image.naturalWidth, image.naturalHeight])).toEqual([360, 220]);
    expectColors(await preview.evaluate(readPixels), colors);
    const path = evidence.outputPath(target);
    await download(page, button(dialog, 'Download image'), path);
    expectColors(await page.evaluate(readPixels, [...await readFile(path)]), colors);
  }

  await open(page, 'Survey overlays.pdf', source);
  const grid = page.getByRole('checkbox', { name: 'Survey grid', exact: true });
  const marker = page.getByRole('checkbox', { name: 'Review marker', exact: true });
  await expect(grid).toBeChecked();
  await expect(marker).not.toBeChecked();
  await grid.uncheck();
  await marker.check();
  await (await findImageTool(page)).click();
  await verifyExport('png', reviewed, 'reviewed.png');
  await selector(panel(page), 'Image format').selectOption('jpg');
  await verifyExport('jpg', reviewed, 'reviewed.jpg');

  await page.goto('./pdf-to-jpg-en.html');
  await page.locator('input[type=file]').first().setInputFiles(file('Survey overlays.pdf', source));
  await verifyExport('jpg', authored, 'default.jpg');
});

test('keeps inherited stamp resources in page image exports', async ({ page }, evidence) => {
  const source = await inheritedStampExportPdf();
  await page.goto('./pdf-to-png-en.html');
  await page.locator('input[type=file]').first().setInputFiles(file('Shared stamps.pdf', source));
  const dialog = panel(page);
  await button(dialog, '72 DPI').click();
  await selector(dialog, 'Pages to export').selectOption('range');
  await dialog.getByRole('textbox', { name: 'Page numbers', exact: true }).fill('2, 1');
  await selector(dialog, 'Preview page').selectOption('1');
  const preview = dialog.getByRole('img', { name: 'Image preview of page 1', exact: true });
  const marks = dialog.getByRole('checkbox', { name: 'Include visible annotations and form values', exact: true });
  const downloadZip = button(dialog, 'Download image ZIP');
  async function sample(input) {
    const preview = input instanceof HTMLImageElement;
    if (preview) await input.decode();
    const image = preview ? input : await createImageBitmap(new Blob([Uint8Array.from(input)]));
    const drawing = new OffscreenCanvas(220, 260).getContext('2d');
    drawing.drawImage(image, 0, 0, 220, 260);
    if (!preview) image.close();
    return [...drawing.getImageData(100, 140, 1, 1).data];
  }
  const expectedFiles = ['01 - Shared stamps - page 2.png', '02 - Shared stamps - page 1.png'];
  for (const include of [true, false]) {
    await marks.setChecked(include);
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(sample)).toEqual(include ? [255, 0, 0, 255] : [255, 255, 255, 255]);
    const saved = evidence.outputPath(include ? 'included-stamps.zip' : 'excluded-stamps.zip');
    expect(await download(page, downloadZip, saved)).toBe('Shared stamps - images.zip');
    const entries = await unzip(saved);
    expect([...entries.keys()]).toEqual(expectedFiles);
    const pixels = await Promise.all([...entries.values()].map((bytes) => page.evaluate(sample, [...bytes])));
    expect(pixels).toEqual(include ? [[0, 0, 255, 255], [255, 0, 0, 255]] : [[255, 255, 255, 255], [255, 255, 255, 255]]);
  }
});

test('rejects an oversized JPEG selection and stops and retries on a Chinese touch viewport', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(75_000);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, baseURL, locale: 'zh-CN' });
  try {
    const outside = [];
    const site = new URL(baseURL).origin;
    await page.route('**/*', (route) => {
      const { origin, pathname, search } = new URL(route.request().url());
      const method = route.request().method();
      if (origin === site && method === 'GET') return route.continue();
      // The shared account header can request anonymous session metadata on the public build.
      if (origin === 'https://api.fellowera.com' && pathname === '/api/latex/auth/session' &&
          search === '?include=account-profile' && method === 'GET') {
        return route.fulfill({
          json: { signedIn: false, account: null },
          headers: { 'Access-Control-Allow-Origin': site, 'Access-Control-Allow-Credentials': 'true' },
        });
      }
      outside.push(route.request().url());
      return route.abort();
    });
    await page.addInitScript(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
        if (window.holdImageExport && type === 'image/jpeg' && Math.max(this.width, this.height) > 1100) {
          window.finishStoppedImage = () => callback(null);
          return;
        }
        return encode.call(this, callback, type, quality);
      };
    });
    const source = await imageExportPdf({ oversized: true });
    await writeFile(evidence.outputPath('oversized-source.pdf'), source);
    await open(page, '图版.pdf', source, 'zh');
    await (await readerPdfTool(page, 'PDF 转图片', { touch: true, chinese: true })).tap();
    const dialog = panel(page, 'zh');
    await selector(dialog, '导出哪些页面').selectOption('all');
    await selector(dialog, '格式').selectOption('jpg');
    await selector(dialog, '色彩').selectOption('gray');
    await button(dialog, '300 DPI').tap();
    await expect(dialog.getByText(/第 4 页将生成/u)).toBeVisible();
    const primary = button(dialog, '下载图片 ZIP');
    await expect(primary).toBeDisabled();
    await selector(dialog, '导出哪些页面').selectOption('range');
    const range = dialog.getByRole('textbox', { name: '页码范围', exact: true });
    await range.fill('0、3');
    await expect(range).toHaveAttribute('aria-invalid', 'true');
    await range.fill('３、１');
    await expect(primary).toBeEnabled();
    await expect(dialog.getByRole('img', { name: '第 1 页图片预览' })).toBeVisible();
    await primary.scrollIntoViewIfNeeded();
    const target = await primary.boundingBox();
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.x + target.width).toBeLessThanOrEqual(390);
  await expect(button(dialog, '关闭窗口')).toBeInViewport();
    await page.screenshot({ path: evidence.outputPath('mobile-gray.png') });
    await page.evaluate(() => { window.holdImageExport = true; });
    const deliveries = [];
    page.on('download', (result) => deliveries.push(result.suggestedFilename()));
    await primary.tap();
    await expect.poll(() => page.evaluate(() => Boolean(window.finishStoppedImage))).toBe(true);
    const stop = button(dialog, '停止导出');
    await expect(stop).toBeFocused();
    await stop.tap();
    await expect(dialog.getByText('已停止导出。页码和设置已保留。', { exact: true })).toBeVisible();
    await expect(primary).toBeFocused();
    expect(deliveries).toHaveLength(0);
    await page.evaluate(() => { window.holdImageExport = false; window.finishStoppedImage(); });
    await expect(range).toHaveValue('３、１');
    const zipPath = evidence.outputPath('gray-300.zip');
    await download(page, primary, zipPath);
    const copies = await unzip(zipPath);
    expect([...copies.keys()]).toEqual(['01 - 图版 - page 3.jpg', '02 - 图版 - page 1.jpg']);
    const third = copies.values().next().value;
    expect(third.toString('ascii', 6, 11)).toBe('JFIF\0');
    expect([third[13], third.readUInt16BE(14), third.readUInt16BE(16)]).toEqual([1, 300, 300]);
    await button(dialog, '关闭窗口').tap();
    await button(page, '关闭文件').tap();
    await expect.poll(() => page.workers().length).toBe(0);
    expect(outside).toEqual([]);
    expect(await page.evaluate(async () => [localStorage.length, sessionStorage.length, (await indexedDB.databases()).length, (await caches.keys()).length]))
      .toEqual([0, 0, 0, 0]);
  } finally { await page.close(); }
});

test('honors copy permissions and exports recent editor annotations and form values', async ({ page }, evidence) => {
  test.setTimeout(90_000);
  const restricted = await readFile(new URL('../pdf-fill-only-fixture.pdf', import.meta.url));
  await open(page, 'Restricted.pdf', restricted);
  await page.getByLabel('PDF password', { exact: true }).fill('form-fixture-fill');
  await button(page, 'Unlock').click();
  await expect(button(page, 'PDF to images')).toHaveCount(0);
  await expect(await findImageTool(page)).toHaveAttribute('aria-disabled', 'true');

  const source = await fillableWorkOrderPdf();
  await writeFile(evidence.outputPath('editor-original.pdf'), source);
  await open(page, 'Working service.pdf', source);
  await button(page, 'Edit PDF').click();
  const sheet = page.locator('.edit-sheet');
  await expect(sheet.getByRole('img')).toBeVisible({ timeout: 20_000 });
  await button(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('本机已审阅');
  const bounds = await sheet.boundingBox();
  await sheet.click({ position: { x: Math.floor(bounds.width * .24), y: Math.floor(bounds.height * .78) } });
  await expect(page.getByRole('button', { name: '本机已审阅' }).first()).toBeVisible({ timeout: 20_000 });
  await button(page, 'Forms').click();
  await button(page, 'Fill on page').click();
  const applicant = page.getByRole('group', { name: 'Fillable fields on the page' }).getByLabel('Applicant', { exact: true });
  await applicant.fill('北区待确认');
  await (await findImageTool(page)).click();
  const dialog = panel(page);
  await expect(dialog.getByRole('img', { name: 'Image preview of page 1' })).toBeVisible();
  await selector(dialog, 'Pages to export').selectOption('current');
  await button(dialog, '72 DPI').click();
  const marked = evidence.outputPath('working-with-marks.png');
  await download(page, button(dialog, 'Download image'), marked);
  await dialog.getByRole('checkbox', { name: 'Include visible annotations and form values' }).uncheck();
  await expect(dialog.getByRole('img', { name: 'Image preview of page 1' })).toBeVisible();
  const clean = evidence.outputPath('working-without-marks.png');
  await download(page, button(dialog, 'Download image'), clean);
  expect(await readFile(marked)).not.toEqual(await readFile(clean));
  await button(dialog, 'Close dialog').click();
  await expect(applicant).toHaveValue('北区待确认');
  const edited = evidence.outputPath('editor-working.pdf');
  await download(page, button(page, 'Download PDF'), edited);
  const reopened = await PDFDocument.load(await readFile(edited));
  expect(reopened.getForm().getTextField('Applicant').getText()).toBe('北区待确认');
});
