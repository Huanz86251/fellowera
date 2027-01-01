import { documentStorage } from './document-storage.js';
import { readerPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';
import { expect, test } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { inflateSync } from 'node:zlib';
import { cameraPhoto, orientedCameraJpeg } from './photo-fixture.js';
import { editablePdf } from '../pdf-fixture.mjs';
import { rasterTextPages } from './scan-fixture.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const panel = (page) => page.getByRole('dialog', { name: 'Photos to PDF', exact: true });
const file = (name, buffer, mimeType = 'image/png') => ({ name, buffer, mimeType });
const workers = (page) => page.workers().filter((worker) => /^(image|photo-pdf)\.worker(?:-|\.)/.test(new URL(worker.url()).pathname.split('/').at(-1)));
const ocrWorkers = (page) => page.workers().filter((worker) => new URL(worker.url()).pathname.endsWith('/ocr/worker.min.js'));
const evidence = process.env.STRATA_PHOTO_PDF_EVIDENCE;
async function download(page, label = 'Download PDF') {
  const [item] = await Promise.all([page.waitForEvent('download'), button(panel(page), label).click()]);
  return { name: item.suggestedFilename(), bytes: await readFile(await item.path()) };
}
async function artifacts(name, bytes) { if (evidence) { await mkdir(evidence, { recursive: true }); await writeFile(join(evidence, name), bytes); } }
async function screenshot(page, name) { if (evidence) await page.screenshot({ path: join(evidence, name) }); }
async function ready(page) { await expect(button(panel(page), 'Create PDF')).toBeEnabled(); }
async function generated(page) {
  await expect(panel(page).getByAltText('Created PDF page 1', { exact: true })).toBeVisible();
  await expect(panel(page).getByRole('region', { name: 'Created PDF preview', exact: true })).toBeFocused();
}

test('opens photo assembly from a JPG to PDF search and from both PDF workbenches', async ({ page }) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('./?lang=en');
  const homepageSearch = page.locator('.home-tool-search input');
  await homepageSearch.fill('JPG to PDF');
  await expect(page.locator('.home-tool-results a').first()).toHaveAttribute('href', './jpg-to-pdf-en.html');
  await homepageSearch.press('Enter');
  await expect(page).toHaveURL(/\/jpg-to-pdf-en\.html$/u);
  const landing = page.locator('.tool-landing');
  const picker = button(landing, 'Add photos');
  const [choose] = await Promise.all([page.waitForEvent('filechooser'), picker.click()]);
  expect(choose.isMultiple()).toBeTruthy();
  const photos = [
    file('Portrait.png', await cameraPhoto(page)),
    file('Turned.jpg', await orientedCameraJpeg(page), 'image/jpeg'),
  ];
  await choose.setFiles(photos);
  await ready(page);
  const dialog = panel(page);
  await button(dialog, 'Move up photo Turned.jpg').click();
  await dialog.getByLabel('Create bookmarks from photo names', { exact: true }).check();
  await dialog.getByLabel('PDF name', { exact: true }).fill('Photo receipts');
  await button(dialog, 'Create PDF').click();
  await generated(page);
  const result = await download(page);
  expect(result.name).toBe('Photo receipts.pdf');
  const pdf = await PDFDocument.load(result.bytes);
  expect(pdf.getPageCount()).toBe(2);
  const outline = pdf.catalog.lookup(PDFName.of('Outlines')).lookup(PDFName.of('First'));
  expect(outline.lookup(PDFName.of('Title')).decodeText()).toBe('Turned.jpg');
  expect(outline.lookup(PDFName.of('Next')).lookup(PDFName.of('Title')).decodeText()).toBe('Portrait.png');
  await artifacts('jpg-guide-photo-receipts.pdf', result.bytes);
  await button(dialog, 'Close dialog').click();
  await expect(picker).toBeFocused();

  await page.goto('./pdf-viewer-en.html');
  await page.locator('input[type=file]').first().setInputFiles(file('Existing.pdf', Buffer.from(await editablePdf()), 'application/pdf'));
  const launch = button(page, 'Find PDF tools');
  async function openPhotos() {
    await expect(launch).toBeEnabled();
    await launch.click();
    const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
    const search = finder.getByRole('combobox');
    await search.fill('JPG to PDF');
    await expect(finder.getByRole('option', { name: /^Photos to PDF/u })).toHaveAttribute('aria-selected', 'true');
    await expect(finder.locator('[role=option][id$="-image-export"]')).toHaveCount(0);
    await search.press('Enter');
    await expect(dialog.getByLabel('Add photos', { exact: true })).toBeAttached();
    await button(dialog, 'Close dialog').click();
    await expect(launch).toBeFocused();
  }
  await openPhotos();
  await expect(page.getByRole('heading', { name: 'Existing', exact: true, level: 1 })).toBeVisible();
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Add text').click();
  await editor.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('Keep this edit');
  await button(editor, 'Place in the middle').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  await openPhotos();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
});

test('keeps photo PDF creation, cancellation and retry on the same keyboard control', async ({ page }) => {
  await page.goto('./jpg-to-pdf-en.html');
  await page.locator('input[type=file]').first().setInputFiles(file('Receipt.png', await cameraPhoto(page)));
  await ready(page);
  const dialog = panel(page);
  const create = button(dialog, 'Create PDF');
  const stop = button(dialog, 'Stop creating PDF');
  const writer = /\/photo-pdf\.worker(?:[-.]|\?)/u;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const holdWriter = async (route) => { await gate; await route.continue().catch(() => {}); };
  await page.route(writer, holdWriter);
  try {
    const launch = page.waitForRequest(writer);
    await create.focus();
    await page.keyboard.down('Enter');
    await launch;
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expect(stop).toBeFocused();
    await expect(dialog.getByRole('status').filter({ hasText: 'Preparing…' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(create).toBeFocused();
    await expect(dialog.getByRole('status').filter({ hasText: 'Stopped.' })).toBeVisible();
  } finally { release(); await page.unroute(writer, holdWriter); }

  await page.route(writer, (route) => route.abort(), { times: 1 });
  await create.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Retry creating the PDF');
  await expect(create).toBeFocused();
  await expect(dialog.locator('.photo-pdf-row strong')).toHaveText('1. Receipt.png');
  await create.press('Enter');
  await generated(page);
  const saved = await download(page);
  expect((await PDFDocument.load(saved.bytes)).getPageCount()).toBe(1);
  await artifacts('photo-pdf-keyboard-retry.pdf', saved.bytes);
});

test('keeps the previous photo PDF painted until a replacement with fewer pages is decoded', async ({ page }, proof) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto('./jpg-to-pdf-en.html');
  await page.locator('input[type=file]').first().setInputFiles([
    file('Receipt.png', await cameraPhoto(page)), file('Turned.jpg', await orientedCameraJpeg(page), 'image/jpeg'),
  ]);
  await ready(page);
  const dialog = panel(page);
  const output = dialog.locator('.photo-pdf-result');
  const image = output.locator('.photo-preview-window img');
  await dialog.getByLabel('Paper size', { exact: true }).selectOption('a5');
  await dialog.getByLabel('Page orientation', { exact: true }).selectOption('portrait');
  await dialog.getByLabel('PDF name', { exact: true }).fill('Previous photos');
  await button(dialog, 'Create PDF').click();
  await generated(page);
  await button(output, 'Next created page').click();
  await expect(image).toHaveAttribute('alt', 'Created PDF page 2');
  await expect.poll(() => image.evaluate((raster) => raster.naturalWidth)).toBeGreaterThan(0);
  const earlier = await image.getAttribute('src');
  const previous = await download(page);
  await artifacts('photo-preview-previous.pdf', previous.bytes);
  await button(dialog, 'Remove photo Turned.jpg').click();
  await dialog.getByLabel('Paper size', { exact: true }).selectOption('letter');
  await dialog.getByLabel('Page orientation', { exact: true }).selectOption('landscape');
  await dialog.getByLabel('PDF name', { exact: true }).fill('Updated receipt');
  const update = button(dialog, 'Update PDF');
  const stopped = button(dialog, 'Stop creating PDF');
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode;
    const revoke = URL.revokeObjectURL;
    const record = window.photoHandoff = { held: [], revoked: [], fail: false };
    HTMLImageElement.prototype.decode = function () {
      const url = this.src;
      return decode.call(this).then(() => {
        if (record.fail) throw new DOMException('Test preview decode failed.', 'EncodingError');
        return new Promise((release) => { record.held.push({ url, release }); });
      });
    };
    URL.revokeObjectURL = function (url) { record.revoked.push(url); return revoke.call(this, url); };
  });
  const held = () => page.evaluate(() => window.photoHandoff.held.map(({ url }) => url));
  const release = (index) => page.evaluate((slot) => window.photoHandoff.held[slot].release(), index);
  const revoked = (url) => page.evaluate((target) => window.photoHandoff.revoked.filter((entry) => entry === target).length, url);

  await update.press('Enter');
  await expect.poll(async () => (await held()).length).toBe(1);
  const [canceled] = await held();
  await expect(image).toHaveAttribute('src', earlier);
  await expect(stopped).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(update).toBeEnabled();
  await expect.poll(() => revoked(canceled)).toBe(1);
  await release(0);
  await expect(image).toHaveAttribute('src', earlier);
  expect((await download(page, 'Download previous PDF')).bytes).toEqual(previous.bytes);

  await page.evaluate(() => { window.photoHandoff.fail = true; });
  await update.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Test preview decode failed.');
  await expect(image).toHaveAttribute('src', earlier);
  expect((await download(page, 'Download previous PDF')).bytes).toEqual(previous.bytes);
  await page.evaluate(() => { window.photoHandoff.fail = false; });

  const capture = await output.evaluateHandle(() => {
    const frames = [];
    let next;
    function frame() {
      const preview = document.querySelector('.photo-pdf-result');
      const [raster] = preview?.querySelectorAll('.photo-preview-window img') ?? [];
      frames.push({ caption: preview?.querySelector('figcaption > span')?.textContent, alt: raster?.alt,
        pageCount: preview?.querySelector('.generated-pdf-page-nav > span')?.textContent,
        size: raster && [raster.naturalWidth, raster.naturalHeight], images: preview?.querySelectorAll('.photo-preview-window img').length });
      next = requestAnimationFrame(frame);
    }
    frame();
    return () => { cancelAnimationFrame(next); return frames; };
  });
  await update.press('Enter');
  await expect.poll(async () => (await held()).length).toBe(2);
  const [, adopted] = await held();
  await expect(image).toHaveAttribute('src', earlier);
  await expect(output.locator('figcaption > span')).toHaveText('Actual PDF page: Turned.jpg');
  await expect(button(dialog, 'Download PDF')).toHaveCount(0);
  await release(1);
  await generated(page);
  await expect(image).toHaveAttribute('src', adopted);
  const frames = await capture.evaluate((stop) => stop());
  await capture.dispose();
  await proof.attach('photo PDF preview handoff frames', { body: JSON.stringify(frames), contentType: 'application/json' });
  expect(frames.length).toBeGreaterThan(5);
  for (const frame of frames) {
    expect(frame.images).toBe(1);
    expect(frame.size.every((side) => side > 0)).toBe(true);
    if (frame.alt === 'Created PDF page 2') {
      expect(frame).toMatchObject({ caption: 'Actual PDF page: Turned.jpg', pageCount: '/ 2' });
      expect(frame.size[1]).toBeGreaterThan(frame.size[0]);
    } else {
      expect(frame).toMatchObject({ alt: 'Created PDF page 1', caption: 'Actual PDF page: Receipt.png', pageCount: '/ 1' });
      expect(frame.size[0]).toBeGreaterThan(frame.size[1]);
    }
  }
  await button(dialog, 'Review photos').click();
  await button(dialog, 'Review created PDF').click();
  await expect(image).toHaveAttribute('src', adopted);
  expect(await revoked(adopted)).toBe(0);
  const updated = await download(page);
  await artifacts('photo-preview-updated.pdf', updated.bytes);
  expect(updated.name).toBe('Updated receipt.pdf');
  expect((await PDFDocument.load(updated.bytes)).getPages().map((paper) => paper.getSize())).toEqual([{ width: 792, height: 612 }]);
  await button(dialog, 'Close dialog').click();
  await expect.poll(() => revoked(adopted)).toBe(1);
});

function embeddedImages(pdf, index) {
  const dictionary = pdf.getPage(index).node.Resources().lookup(PDFName.of('XObject'));
  return dictionary.values().map((ref) => pdf.context.lookup(ref)).filter((image) => image.dict?.get(PDFName.of('Subtype'))?.toString() === '/Image');
}

async function searchableReceipt(page) {
  const pictures = await page.evaluate(async () => {
    const font = new FontFace('ReceiptFixture', 'url(' + new URL('engines/pdf-edit/NotoSansCJKsc-Regular.otf', document.baseURI) + ')');
    document.fonts.add(await font.load());
    const canvas = document.createElement('canvas');
    canvas.width = 960; canvas.height = 2440;
    const draw = canvas.getContext('2d');
    draw.fillStyle = '#fff'; draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.fillStyle = '#151b18'; draw.font = '40px Arial';
    draw.fillText('Receipt register', 65, 118);
    draw.fillText('ORDER 730194   TOTAL 386.45', 65, 210);
    draw.font = '33px Arial';
    draw.fillText('SEAM 819205', 65, 1383);
    draw.fillText('SEAM 819205', 65, 1840);
    draw.fillText('FINAL ITEM 560732', 65, 2360);
    draw.font = '36px ReceiptFixture';
    draw.fillText('现场验收记录', 65, 1546);
    const receipt = canvas.toDataURL('image/png').split(',')[1];
    canvas.width = 500; canvas.height = 600;
    draw.fillStyle = '#fff'; draw.fillRect(0, 0, canvas.width, canvas.height);
    return [receipt, canvas.toDataURL('image/png').split(',')[1]];
  });
  return pictures.map((image, index) => file(index ? 'Blank.png' : 'Receipt.png', Buffer.from(image, 'base64')));
}

test('creates searchable photos with one text owner per overlapping row and native bilingual selection', async ({ page, baseURL }) => {
  const requests = unexpectedPdfRequests(page, baseURL);
  await page.goto('./?lang=en');
  const dialog = panel(page);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(await searchableReceipt(page));
  await ready(page);
  await dialog.getByLabel('Create bookmarks from photo names', { exact: true }).check();
  await button(dialog, 'Split across pages').click();
  const split = page.getByRole('dialog', { name: 'Split long photo', exact: true });
  await split.getByLabel('Prefer gaps between lines', { exact: true }).uncheck();
  await split.getByLabel('Page overlap', { exact: true }).selectOption('10');
  await button(split, 'Keep page breaks').click();
  await button(dialog, 'Create PDF').click();
  await generated(page);
  const original = await download(page);
  expect(ocrWorkers(page)).toHaveLength(0);
  const searchable = dialog.getByLabel('Make text searchable', { exact: true });
  await expect(searchable).not.toBeChecked();
  await searchable.check();
  await dialog.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
  await button(dialog, 'Update PDF').click();
  const preview = dialog.getByRole('region', { name: 'Created PDF preview', exact: true });
  await preview.getByText('Review recognized text on this page', { exact: true }).click();
  await expect(preview.getByText('Text found on 2 of 3 pages.', { exact: true })).toBeVisible();
  await expect(preview.getByLabel('Recognized text', { exact: true })).toContainText('730194');
  const result = await download(page);
  const before = await PDFDocument.load(original.bytes), after = await PDFDocument.load(result.bytes);
  expect(after.getPageCount()).toBe(3);
  expect(after.catalog.lookup(PDFName.of('Outlines')).lookup(PDFName.of('Count')).asNumber()).toBe(2);
  for (let index = 0; index < 3; index++) {
    expect(after.getPage(index).getSize()).toEqual(before.getPage(index).getSize());
    expect(Buffer.from(embeddedImages(after, index)[0].contents)).toEqual(Buffer.from(embeddedImages(before, index)[0].contents));
  }
  const source = getDocument({ data: new Uint8Array(result.bytes), verbosity: 0 });
  try {
    const pdf = await source.promise, texts = [];
    for (const number of [1, 2, 3]) texts.push((await (await pdf.getPage(number)).getTextContent()).items.map(({ str }) => str).join(' ').replace(/\s+/g, ' '));
    expect(texts.join(' ').match(/SEAM 819205/g)).toHaveLength(2);
    expect(texts[1]).toContain('现场验收记录');
    expect(texts[1]).toContain('FINAL ITEM 560732');
    expect(texts[2]).toBe('');
  } finally { await source.destroy(); }
  const jump = preview.getByLabel('Created PDF page', { exact: true });
  await jump.fill('3'); await jump.press('Enter');
  await expect(preview.getByText('No text found on this page.', { exact: true })).toBeVisible();
  await artifacts('photo-search-source.pdf', original.bytes);
  await artifacts('photo-search-result.pdf', result.bytes);
  await button(dialog, 'Open PDF').click();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await button(page, 'Find').click();
  await page.getByLabel('Find PDF text', { exact: true }).fill('现场验收记录');
  await button(page, 'Search').click();
  await expect(page.getByRole('button', { name: /Page 2.*现场验收记录/ })).toBeVisible();
  await (await readerPdfTool(page, 'Make PDF searchable')).click();
  const recognition = page.getByRole('dialog', { name: 'Make PDF searchable', exact: true });
  await recognition.getByLabel('Recognition language', { exact: true }).selectOption('chi_sim+eng');
  await button(recognition, 'Recognize scanned text').click();
  await expect(recognition.getByText('Text added to 0 pages', { exact: true })).toBeVisible();
  await button(recognition, 'Close').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests).toEqual([]);
});

test('stops and retries photo text recognition after a failed model at 390px with the previous PDF retained', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  const [image] = await rasterTextPages(page, [['Order confirmation', 'Payment received 386.45', 'Receiving desk']]);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(file('Order.png', image));
  const dialog = panel(page);
  await button(dialog, 'Create PDF').click();
  await generated(page);
  const previous = await download(page);
  await dialog.getByLabel('Make text searchable', { exact: true }).check();
  const language = dialog.getByLabel('Recognition language', { exact: true });
  await expect(language).toHaveValue('eng');
  const model = '**/engines/ocr/eng.traineddata.gz';
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(model, async (route) => { await gate; await route.continue().catch(() => {}); });
  try {
    const loading = page.waitForRequest(model);
    await button(dialog, 'Update PDF').click();
    await loading;
    await expect.poll(() => ocrWorkers(page).length).toBe(1);
    await expect(dialog.getByText('Loading local text recognition…', { exact: true })).toBeVisible();
    await expect(dialog.locator('.download-file')).toContainText('eng.traineddata.gz');
    await expect(dialog.locator('.download-bytes')).toHaveText('0 MB / 3 MB');
    await expect(dialog.locator('.photo-pdf-count')).toHaveText('1 planned page');
    await expect(dialog.getByText(/Settings or order changed/)).toHaveCount(0);
    await expect(dialog.locator('.download-progress progress')).toHaveAttribute('value', '0');
    expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await button(dialog, 'Stop creating PDF').click();
    await expect(button(dialog, 'Update PDF')).toBeEnabled();
    await expect(dialog.locator('.download-progress')).toHaveCount(0);
    await expect.poll(() => ocrWorkers(page).length).toBe(0);
  } finally { release(); await page.unroute(model); }
  await page.route('**/engines/ocr/worker.min.js', (route) => route.abort(), { times: 1 });
  await button(dialog, 'Update PDF').click();
  await expect(dialog.getByRole('alert')).toContainText('Text recognition stopped on “Order.png”');
  expect((await download(page, 'Download previous PDF')).bytes).toEqual(previous.bytes);
  await expect(language).toHaveValue('eng');
  await button(dialog, 'Update PDF').click();
  const preview = dialog.getByRole('region', { name: 'Created PDF preview', exact: true });
  await preview.getByText('Review recognized text on this page', { exact: true }).click();
  await expect(preview.getByLabel('Recognized text', { exact: true })).toContainText('386.45');
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBeTruthy();
  await screenshot(page, 'photo-search-390px.png');
  await button(dialog, 'Close').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('creates an ordered photo PDF with retained corrections, actual previews, Unicode bookmarks and a usable previous copy', async ({ page }) => {
  await page.goto('./?lang=en');
  const png = await cameraPhoto(page), jpeg = await orientedCameraJpeg(page);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles([file('凭证 01.png', png), file('Turned.jpg', jpeg, 'image/jpeg')]);
  await ready(page); const dialog = panel(page);
  await button(dialog, 'Correct, crop and enhance').click();
  const correction = page.getByRole('dialog', { name: 'Adjust this photo', exact: true });
  await expect(correction.locator('.photo-sliders')).toHaveCSS('display', 'grid');
  await correction.getByRole('checkbox', { name: 'Correct perspective', exact: true }).check();
  await correction.getByLabel('From left (%)').fill('19'); await correction.getByLabel('From left (%)').press('Enter');
  await correction.getByLabel('Paper proportions', { exact: true }).selectOption('letter');
  await correction.getByLabel('Whiten paper', { exact: true }).fill('24');
  await button(correction, 'Keep photo adjustments').click(); await ready(page);
  await button(dialog, 'Correct, crop and enhance').click();
  await expect(correction.getByLabel('From left (%)')).toHaveValue('19');
  await expect(correction.getByLabel('Paper proportions', { exact: true })).toHaveValue('letter');
  await expect(correction.getByLabel('Whiten paper', { exact: true })).toHaveValue('24');
  await button(correction, 'Cancel').click();
  await dialog.locator('.photo-pdf-row').first().dragTo(dialog.locator('.photo-pdf-row').nth(1));
  await expect(dialog.locator('.photo-pdf-row').first()).toContainText('Turned.jpg');
  await dialog.getByLabel('Paper size', { exact: true }).selectOption('letter');
  await dialog.getByLabel('PDF name', { exact: true }).fill('本地收据');
  await dialog.getByLabel('Create bookmarks from photo names', { exact: true }).check();
  await button(dialog, 'Create PDF').click(); await generated(page);
  const first = await download(page); await artifacts('photo-ordered.pdf', first.bytes);
  const pdf = await PDFDocument.load(first.bytes);
  expect(first.name).toBe('本地收据.pdf'); expect(pdf.getTitle()).toBe('本地收据');
  expect(pdf.getPages().map((item) => item.getSize())).toEqual([{ width: 792, height: 612 }, { width: 612, height: 792 }]);
  const outline = pdf.catalog.lookup(PDFName.of('Outlines')).lookup(PDFName.of('First'));
  expect(outline.lookup(PDFName.of('Title')).decodeText()).toBe('Turned.jpg');
  expect(outline.lookup(PDFName.of('Next')).lookup(PDFName.of('Title')).decodeText()).toBe('凭证 01.png');
  await button(dialog, 'Next created page').click(); await expect(dialog.getByAltText('Created PDF page 2', { exact: true })).toBeVisible();
  await dialog.getByLabel('Page orientation', { exact: true }).selectOption('landscape');
  await expect(dialog.getByText(/Settings or order changed/)).toBeVisible();
  expect((await download(page, 'Download previous PDF')).bytes.equals(first.bytes)).toBe(true);
  await button(dialog, 'Update PDF').click(); await generated(page);
  const updated = await download(page); await artifacts('photo-updated.pdf', updated.bytes);
  expect((await PDFDocument.load(updated.bytes)).getPages().map((item) => item.getSize())).toEqual([{ width: 792, height: 612 }, { width: 792, height: 612 }]);
  await screenshot(page, 'photo-pdf-desktop.png');
  let restoreReader = false;
  await page.route(/\/assets\/PdfReader-[\w-]+\.js(?:\?|$)/, (route) => restoreReader ? route.continue() : route.abort('connectionrefused'));
  await button(dialog, 'Open PDF').click(); await expect(button(page, 'Retry opening file')).toBeVisible();
  await expect(dialog).toBeHidden(); await button(page, 'Dismiss file message').click();
  await expect(dialog).toBeVisible(); expect((await download(page)).bytes.equals(updated.bytes)).toBe(true);
  restoreReader = true;
  await button(dialog, 'Open PDF').click(); await expect(dialog).toBeHidden();
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await button(page, 'Close file').click();
  // The photo workers must stop now. The PDF parser stays warm for 15 seconds.
  await expect.poll(() => workers(page).length).toBe(0);
  await expect.poll(() => page.workers().length, { timeout: 20_000 }).toBe(0);
});

test('accepts clipboard and dropped photos at 390px with oriented JPEG, transparent PNG and local smaller-file output', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests = unexpectedPdfRequests(page, baseURL);
  await page.goto('./?lang=en'); const jpeg = await orientedCameraJpeg(page);
  await page.evaluate((base64) => {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true });
    event.clipboardData.items.add(new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], 'Clipboard.jpg', { type: 'image/jpeg' }));
    document.body.dispatchEvent(event);
  }, jpeg.toString('base64'));
  await ready(page); const dialog = panel(page);
  await dialog.evaluate((node) => {
    const canvas = document.createElement('canvas'); canvas.width = 80; canvas.height = 50; const draw = canvas.getContext('2d');
    draw.fillStyle = '#f008'; draw.fillRect(0, 0, 40, 50); draw.fillStyle = '#00f'; draw.fillRect(40, 0, 40, 50);
    const transfer = new DataTransfer(); transfer.items.add(new File([Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]), (char) => char.charCodeAt(0))], 'Transparent.png', { type: 'image/png' }));
    node.querySelector('.photo-pdf-intake').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await ready(page);
  await dialog.getByLabel('Image quality', { exact: true }).selectOption('balanced');
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await button(dialog, 'Create PDF').click(); await generated(page);
  const saved = await download(page); await artifacts('photo-mobile-quality.pdf', saved.bytes);
  const pdf = await PDFDocument.load(saved.bytes), jpg = embeddedImages(pdf, 0)[0], transparent = embeddedImages(pdf, 1)[0];
  expect(jpg.dict.get(PDFName.of('Filter')).toString()).toBe('/DCTDecode');
  expect([jpg.dict.get(PDFName.of('Width')).asNumber(), jpg.dict.get(PDFName.of('Height')).asNumber()]).toEqual([1280, 1000]);
  expect(transparent.dict.has(PDFName.of('SMask'))).toBe(true);
  await screenshot(page, 'photo-pdf-mobile.png'); await button(dialog, 'Close').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests).toEqual([]);
  expect(await documentStorage(page)).toEqual({ local: 0, session: 0, dbs: 0, caches: 0 });
});

test('retains reviewed photos and the previous PDF through a stopped or failed writer and releases all workers on close', async ({ page }) => {
  await page.addInitScript(() => {
    const Worker = window.Worker;
    window.Worker = class extends Worker {
      constructor(url, options) { const photoWriter = new URL(url, location.href).pathname.split('/').at(-1).startsWith('photo-pdf.worker'); super(url, options); this.photoWriter = photoWriter; }
      postMessage(data, ...rest) {
        if (this.photoWriter && data.action === 'append' && window.photoWriterMode === 'fail') {
          window.photoWriterMode = ''; queueMicrotask(() => this.onerror?.(new Event('error'))); return;
        }
        if (this.photoWriter && data.action === 'append' && window.photoWriterMode === 'hold') { window.photoWriterHeld = true; return; }
        return super.postMessage(data, ...rest);
      }
    };
  });
  await page.goto('./?lang=en');
  await button(page, 'Photos to PDF').click(); const dialog = panel(page);
  await dialog.getByLabel('Add photos', { exact: true }).setInputFiles(file('Camera.png', await cameraPhoto(page)));
  await ready(page); await button(dialog, 'Create PDF').click(); await generated(page); const first = await download(page);
  await dialog.getByLabel('Margin (mm)', { exact: true }).fill('15');
  await page.evaluate(() => { window.photoWriterMode = 'fail'; });
  await button(dialog, 'Update PDF').click(); await expect(dialog.getByRole('alert')).toContainText('PDF writer stopped');
  expect((await download(page, 'Download previous PDF')).bytes.equals(first.bytes)).toBe(true);
  await page.evaluate(() => { window.photoWriterMode = 'hold'; });
  await button(dialog, 'Update PDF').click(); await expect.poll(() => page.evaluate(() => window.photoWriterHeld)).toBe(true);
  expect(workers(page).length).toBe(2); await button(dialog, 'Stop creating PDF').click();
  await expect(dialog.getByText('Stopped. Your photos and adjustments are retained.', { exact: true })).toBeVisible();
  await expect.poll(() => workers(page).length).toBe(0);
  await page.evaluate(() => { window.photoWriterMode = ''; window.photoWriterHeld = false; });
  await button(dialog, 'Update PDF').click(); await generated(page);
  await dialog.getByLabel('Margin (mm)', { exact: true }).fill('8');
  await page.evaluate(() => { window.photoWriterMode = 'hold'; });
  await button(dialog, 'Update PDF').click(); await expect.poll(() => page.evaluate(() => window.photoWriterHeld)).toBe(true);
  await button(dialog, 'Close').click(); await expect.poll(() => page.workers().map((worker) => worker.url())).toEqual([]);
  await button(page, 'Photos to PDF').click(); await expect(panel(page).locator('.photo-pdf-row')).toHaveCount(0);
  await expect(button(panel(page), 'Create PDF')).toBeDisabled(); await button(panel(page), 'Close').click();
});

test('retries the photo tool entry, isolates bad inputs and returns to the intact builder when existing edits are retained', async ({ page }) => {
  let restored = false; const failures = [];
  await page.route(/\/assets\/PhotoPdfDialog-[\w-]+\.js(?:\?|$)/, (route) => {
    failures.push(route.request().url()); return restored ? route.continue() : route.abort('connectionrefused');
  });
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(file('Original.pdf', Buffer.from(await editablePdf()), 'application/pdf'));
  await button(page, 'Edit PDF').click(); await expect(page.locator('.edit-sheet img')).toBeVisible();
  await button(page, 'Add text').click(); await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('Keep this edit');
  await button(page, 'Place in the middle').click();
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(file('Local.png', await cameraPhoto(page)));
  await expect(panel(page).getByText('The photo tool could not load. You can retry.', { exact: true })).toBeVisible();
  await expect(page.locator('.edit-sheet img')).toBeVisible(); restored = true;
  await button(panel(page), 'Retry').click(); await ready(page);
  expect(failures.some((url) => new URL(url).searchParams.has('strata-retry'))).toBe(true);
  const huge = Buffer.alloc(32); huge.set([137, 80, 78, 71, 13, 10, 26, 10]); huge.set(Buffer.from('IHDR'), 12); huge.writeUInt32BE(20_000, 16); huge.writeUInt32BE(20_000, 20);
  await panel(page).getByLabel('Add photos', { exact: true }).setInputFiles([file('Bad.png', Buffer.from('unreadable')), file('Huge.png', huge)]);
  await expect(panel(page).getByRole('button', { name: 'Retry photo Huge.png', exact: true })).toBeVisible();
  await expect(button(panel(page), 'Create PDF')).toBeDisabled();
  await button(panel(page), 'Remove photo Bad.png').click(); await button(panel(page), 'Remove photo Huge.png').click();
  await ready(page); await button(panel(page), 'Create PDF').click(); await generated(page); const created = await download(page);
  await button(panel(page), 'Open PDF').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true }); await expect(discard).toBeVisible();
  await button(discard, 'Keep editing').click(); await expect(panel(page)).toBeVisible();
  expect((await download(page)).bytes.equals(created.bytes)).toBe(true);
  await button(panel(page), 'Open PDF').click(); await expect(discard).toBeVisible(); await button(discard, 'Discard changes').click();
  await expect(panel(page)).toBeHidden(); await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
  await button(page, 'Close file').click(); await expect.poll(() => page.workers().length).toBe(0);
});

test('keeps source DPI dimensions after large-image resampling and creates image-size pages for a two-pixel transparent source', async ({ page }) => {
  await page.goto('./?lang=en');
  const images = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 6000; canvas.height = 4000;
    const draw = canvas.getContext('2d'); draw.fillStyle = '#f5f2e7'; draw.fillRect(0, 0, 6000, 4000);
    draw.fillStyle = '#cf3030'; draw.fillRect(0, 0, 500, 500); draw.fillStyle = '#2040cf'; draw.fillRect(5500, 3500, 500, 500);
    const large = canvas.toDataURL('image/jpeg', .9).split(',')[1];
    canvas.width = 2; canvas.height = 1; const small = canvas.getContext('2d'); small.fillStyle = '#f008'; small.fillRect(0, 0, 1, 1);
    small.fillStyle = '#00f'; small.fillRect(1, 0, 1, 1);
    return { large, tiny: canvas.toDataURL('image/png').split(',')[1] };
  });
  const largeBytes = Buffer.from(images.large, 'base64'); await artifacts('photo-large-source.jpg', largeBytes);
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(file('Large.jpg', largeBytes, 'image/jpeg'));
  await ready(page); const dialog = panel(page);
  await dialog.getByLabel('Paper size', { exact: true }).selectOption('image');
  await dialog.getByLabel('Size basis (DPI)', { exact: true }).selectOption('300');
  await dialog.getByLabel('Margin (mm)', { exact: true }).fill('0');
  await button(dialog, 'Create PDF').click(); await generated(page);
  const first = await download(page); await artifacts('photo-large-dpi.pdf', first.bytes);
  const pdf = await PDFDocument.load(first.bytes), image = embeddedImages(pdf, 0)[0];
  expect(pdf.getPage(0).getSize()).toEqual({ width: 1440, height: 960 });
  expect(image.dict.get(PDFName.of('Width')).asNumber() * image.dict.get(PDFName.of('Height')).asNumber()).toBeLessThanOrEqual(10_000_000);
  await button(dialog, 'Remove photo Large.jpg').click();
  await dialog.getByLabel('Add photos', { exact: true }).setInputFiles(file('Tiny.png', Buffer.from(images.tiny, 'base64')));
  await button(dialog, 'Update PDF').click(); await generated(page);
  const tiny = await download(page); await artifacts('photo-tiny-dpi.pdf', tiny.bytes);
  expect((await PDFDocument.load(tiny.bytes)).getPage(0).getSize()).toEqual({ width: .48, height: .24 });
  await button(dialog, 'Close').click(); await expect.poll(() => page.workers().length).toBe(0);
});

async function longPhoto(page, turned = false) {
  const base64 = await page.evaluate((turned) => {
    const width = 640, height = 6680;
    const canvas = document.createElement('canvas'); canvas.width = turned ? height : width; canvas.height = turned ? width : height;
    const draw = canvas.getContext('2d');
    if (turned) draw.setTransform(0, -1, 1, 0, 0, width);
    draw.fillStyle = '#ffffff'; draw.fillRect(0, 0, width, height);
    const left = turned ? 18 : 0, top = turned ? 310 : 0;
    const right = width - left, bottom = height - top;
    draw.fillStyle = '#f0ebd8'; draw.fillRect(left, top, right - left, bottom - top);
    draw.font = '23px Arial';
    for (let y = top + 62; y < bottom - 160; y += 106) {
      draw.fillStyle = '#d7dcce'; draw.fillRect(22, y, 588, 67);
      draw.fillStyle = '#153025'; draw.fillText('Receiving log ' + y, 36, y + 37);
    }
    draw.fillStyle = '#bf3626'; draw.fillRect(left, top, right - left, 20);
    draw.fillStyle = '#264ec0'; draw.fillRect(left, bottom - 20, right - left, 20);
    return canvas.toDataURL('image/png').split(',')[1];
  }, turned);
  return file(turned ? 'Sideways receipt.png' : '长清单.png', Buffer.from(base64, 'base64'));
}

test('reviews and moves long-photo breaks, embeds native strips with exact overlap, and preserves the following photo and bookmarks', async ({ page }) => {
  await page.goto('./?lang=en');
  const receipt = await longPhoto(page), cover = file('Cover.png', await cameraPhoto(page));
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles([receipt, cover]);
  await ready(page);
  const dialog = panel(page);
  await dialog.getByLabel('Create bookmarks from photo names', { exact: true }).check();
  await button(dialog, 'Split across pages').click();
  const review = page.getByRole('dialog', { name: 'Split long photo', exact: true });
  const overlap = review.getByLabel('Page overlap', { exact: true });
  await expect(overlap).toHaveValue('0');
  await overlap.selectOption('5');
  await expect(review.getByAltText('Split page 1 preview', { exact: true })).toBeVisible();
  const slider = review.getByRole('slider', { name: 'Move page break', exact: true });
  const original = Number(await slider.inputValue()), min = Number(await slider.getAttribute('min'));
  const delta = min < original ? -1 : 1;
  await expect(slider).toBeEnabled();
  await slider.press(delta < 0 ? 'ArrowLeft' : 'ArrowRight');
  await expect(slider).toHaveValue(String(original + delta));
  await expect(review.getByAltText('Content around the page break', { exact: true })).toBeVisible();
  const navigation = review.getByLabel('Split preview page', { exact: true });
  const sections = await navigation.locator('option').count();
  expect(sections).toBeGreaterThan(5);
  await navigation.selectOption({ value: String(sections) });
  await expect(review.getByAltText('Split page ' + sections + ' preview', { exact: true })).toBeVisible();
  await expect(slider).toHaveCount(0);
  await button(review, 'Keep page breaks').click();
  await expect(dialog.locator('.photo-pdf-count')).toHaveText((sections + 1) + ' planned pages');
  await button(dialog, 'Review page breaks').click();
  await expect(slider).toHaveValue(String(original + delta));
  await button(review, 'Cancel').click();
  await button(dialog, 'Create PDF').click(); await generated(page);
  const saved = await download(page); await artifacts('photo-split-order.pdf', saved.bytes);
  const pdf = await PDFDocument.load(saved.bytes);
  expect(pdf.getPageCount()).toBe(sections + 1);
  const rows = [];
  for (let index = 0; index < sections; index++) {
    const items = embeddedImages(pdf, index);
    expect(items).toHaveLength(1);
    expect(items[0].dict.get(PDFName.of('Width')).asNumber()).toBe(640);
    rows.push(inflateSync(items[0].getContents()));
  }
  const stride = 640 * 3, repeated = Math.round(5 * 640 / 190) * stride;
  for (let index = 1; index < sections; index++) expect(rows[index].subarray(0, repeated).equals(rows[index - 1].subarray(-repeated))).toBe(true);
  expect(rows.reduce((sum, part) => sum + part.length / stride, 0) - (sections - 1) * (repeated / stride)).toBe(6680);
  expect(Array.from(rows[0].subarray(0, 3))).toEqual([191, 54, 38]);
  expect(Array.from(rows.at(-1).subarray(-3))).toEqual([38, 78, 192]);
  const outline = pdf.catalog.lookup(PDFName.of('Outlines'));
  expect(outline.lookup(PDFName.of('Count')).asNumber()).toBe(2);
  expect(outline.lookup(PDFName.of('Last')).lookup(PDFName.of('Dest')).get(0).toString()).toBe(pdf.getPage(sections).ref.toString());
  await dialog.getByLabel('Created PDF page', { exact: true }).fill(String(sections + 1));
  await dialog.getByLabel('Created PDF page', { exact: true }).press('Enter');
  await expect(dialog.getByText('Actual PDF page: Cover.png')).toBeVisible();
  await button(dialog, 'Close').click(); await expect.poll(() => page.workers().length).toBe(0);
});

test('reviews a turned and trimmed receipt at 390px, keeps previous output after a canceled split write, and rechecks paper changes', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const Worker = window.Worker;
    window.Worker = class extends Worker {
      constructor(url, options) {
        const imageWorker = new URL(url, location.href).pathname.split('/').at(-1).startsWith('image.worker');
        super(url, options); this.imageWorker = imageWorker;
      }
      postMessage(data, ...rest) {
        if (this.imageWorker && data.action === 'split-band' && !data.payload.preview && window.holdSplitExport) {
          window.splitExportHeld = true; return;
        }
        return super.postMessage(data, ...rest);
      }
    };
  });
  const requests = unexpectedPdfRequests(page, baseURL);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(await longPhoto(page, true)); await ready(page);
  const dialog = panel(page);
  await expect(button(dialog, 'Split across pages')).toHaveCount(0);
  await button(dialog, 'Rotate photo').click(); await ready(page);
  await button(dialog, 'Correct, crop and enhance').click();
  const adjust = page.getByRole('dialog', { name: 'Adjust this photo', exact: true });
  await adjust.getByLabel('Whiten paper', { exact: true }).fill('55');
  await adjust.getByRole('checkbox', { name: 'Trim blank borders', exact: true }).check();
  await button(adjust, 'Keep photo adjustments').click();
  await button(dialog, 'Split across pages').click();
  const review = page.getByRole('dialog', { name: 'Split long photo', exact: true });
  await expect(review.getByAltText('Content around the page break', { exact: true })).toBeVisible();
  expect(await review.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  const overview = await review.locator('.photo-split-map img').evaluate(async (image) => {
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const draw = canvas.getContext('2d'); draw.drawImage(image, 0, 0);
    const x = Math.floor(canvas.width / 2);
    return [2, canvas.height - 3].map((y) => Array.from(draw.getImageData(x, y, 1, 1).data.slice(0, 3)));
  });
  expect(overview[0][0]).toBeGreaterThan(140); expect(overview[0][2]).toBeLessThan(105);
  expect(overview[1][2]).toBeGreaterThan(150); expect(overview[1][0]).toBeLessThan(105);
  await screenshot(page, 'photo-split-mobile.png');
  await button(review, 'Keep page breaks').click(); await button(dialog, 'Create PDF').click(); await generated(page);
  const first = await download(page); await artifacts('photo-split-turned.pdf', first.bytes);
  const pdf = await PDFDocument.load(first.bytes), prepared = embeddedImages(pdf, 0)[0];
  expect(pdf.getPageCount()).toBeGreaterThan(4);
  // The bounded correction path keeps the existing whole-photo tone processing.
  const pixels = inflateSync(prepared.getContents()), width = prepared.dict.get(PDFName.of('Width')).asNumber();
  expect(width).toBeLessThan(490);
  const middle = Math.floor(width / 2) * 3;
  expect(pixels[width * 3 * 2 + middle]).toBeGreaterThan(140); expect(pixels[width * 3 * 2 + middle + 2]).toBeLessThan(105);
  expect(pixels[width * 3 * 30 + middle]).toBeGreaterThan(240);
  await dialog.getByLabel('Page orientation', { exact: true }).selectOption('landscape');
  await expect(button(dialog, 'Update PDF')).toBeDisabled();
  expect((await download(page, 'Download previous PDF')).bytes.equals(first.bytes)).toBe(true);
  await button(dialog, 'Show photo needing review').click(); await button(dialog, 'Review page breaks').click();
  await expect(review.getByAltText('Split page 1 preview', { exact: true })).toBeVisible();
  await button(review, 'Keep page breaks').click();
  await page.evaluate(() => { window.holdSplitExport = true; });
  await button(dialog, 'Update PDF').click(); await expect.poll(() => page.evaluate(() => window.splitExportHeld)).toBe(true);
  expect(workers(page).length).toBe(2);
  await button(dialog, 'Stop creating PDF').click();
  await expect(dialog.getByText('Stopped. Your photos and adjustments are retained.', { exact: true })).toBeVisible();
  await expect.poll(() => workers(page).length).toBe(0);
  expect((await download(page, 'Download previous PDF')).bytes.equals(first.bytes)).toBe(true);
  await page.evaluate(() => { window.holdSplitExport = false; });
  await button(dialog, 'Update PDF').click(); await generated(page);
  const updated = await PDFDocument.load((await download(page)).bytes);
  expect(updated.getPageCount()).toBeGreaterThan(pdf.getPageCount());
  expect(updated.getPage(0).getWidth()).toBeGreaterThan(updated.getPage(0).getHeight());
  await button(dialog, 'Close').click(); await expect.poll(() => page.workers().length).toBe(0);
  expect(requests).toEqual([]);
});
