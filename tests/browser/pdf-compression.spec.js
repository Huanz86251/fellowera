import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { concatTransformationMatrix, decodePDFRawStream, degrees, drawObject, PDFDocument, PDFHexString, PDFName, PDFRawStream,
  popGraphicsState, pushGraphicsState } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { optimizePdf } from '../../src/pdf/compression.js';
import { ascii85, transparencyGroupCompressionPdf } from '../pdf-compression-fixture.mjs';
import { editablePdf } from '../pdf-fixture.mjs';
import { editorPdfTool, readerPdfTool, unexpectedPdfRequests } from './pdf-reader-tool.js';

const action = (root, name) => root.getByRole('button', { name, exact: true });
const key = PDFName.of;
const images = (doc) => doc.context.enumerateIndirectObjects().map(([, object]) => object)
  .filter((object) => object instanceof PDFRawStream && object.dict.lookup(key('Subtype')) === key('Image'));
const upload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

// Capture the parser while the document is open. The built app can load
// PDF.js from a preloaded blob, whereas Vite uses a module worker URL.
function previewParser(page) {
  return page.workers().find(worker => worker.url().startsWith('blob:') ||
    /\/pdf\.worker(?:-[^/?]+)?\.js(?:\?.*)?$/u.test(worker.url()));
}

async function expectPreviewReleased(page, parser) {
  // engine.js allows this one parser to idle for 15 s. Compression and
  // any other workers must exit promptly, then even the parser must go.
  await expect.poll(() => page.workers().filter(worker => worker !== parser).map(worker => worker.url())).toEqual([]);
  await expect.poll(() => page.workers().map(worker => worker.url()), { timeout: 20_000 }).toEqual([]);
}

async function openBatch(page) {
  await page.goto('./?lang=en');
  await action(page, 'Compress multiple PDFs').click();
  const dialog = page.getByRole('dialog', { name: 'Compress multiple PDFs' });
  await expect(dialog.getByLabel('Choose PDFs', { exact: true })).toBeAttached();
  return dialog;
}

async function zipContents(page, dialog) {
  const [download] = await Promise.all([page.waitForEvent('download'), action(dialog, 'Download ZIP').click()]);
  const bytes = await readFile(await download.path());
  expect(download.suggestedFilename()).toBe('FellowEra-compressed-pdfs.zip');
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  try {
    return { bytes, files: new Map(await Promise.all((await reader.getEntries()).map(async (entry) =>
      [entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter()))]))) };
  } finally { await reader.close(); }
}

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'local-scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
  await expect(action(page, 'Edit PDF')).toBeVisible({ timeout: 18_000 });
}

async function download(page, container) {
  const [file] = await Promise.all([page.waitForEvent('download'), action(container, 'Download compressed PDF').click()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

async function scanJpeg(page) {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1690;
    canvas.height = 2200;
    const context = canvas.getContext('2d');
    const sample = context.createImageData(canvas.width, canvas.height);
    let seed = 46;
    for (let offset = 0; offset < sample.data.length; offset += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed >>> 28;
      sample.data.set([240 + noise, 237 + noise, 229 + noise, 255], offset);
    }
    context.putImageData(sample, 0, 0);
    context.fillStyle = '#26363b';
    context.font = 'bold 62px serif';
    context.fillText('RECEIVING REPORT', 110, 215);
    context.font = '32px sans-serif';
    for (let row = 0; row < 24; row++) context.fillText('Line ' + (row + 1) + '   Package count and inspection results', 110, 350 + row * 62);
    return canvas.toDataURL('image/jpeg', .99);
  });
}

function appendRaster(doc, page, stream, w, h) {
  const id = page.node.newXObject('Scan', doc.context.register(stream));
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(w, 0, 0, h, 12, 22), drawObject(id), popGraphicsState());
}

test('keeps transparency group mask pixels while compressing an independent page image', async ({ page, baseURL }, proof) => {
  await page.setViewportSize({ width: 1920, height: 960 });
  const outside = unexpectedPdfRequests(page, baseURL);
  const source = await transparencyGroupCompressionPdf();
  await page.goto('./compress-pdf-en.html');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), action(page, 'Choose PDF').click()]);
  await picker.setFiles(upload('approval-stencil.pdf', source));
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  const original = await PDFDocument.load(source, { updateMetadata: false });
  const draws = (document) => images(document).sort((a, b) => b.dict.lookup(key('Width')).asNumber() - a.dict.lookup(key('Width')).asNumber());
  const [originalMask, originalPageImage] = draws(original);
  for (const [preset, initialPage, file] of [['Smaller', 2, 'download'], ['Preserve images', 1, 'preserve']]) {
    await dialog.getByRole('radio', { name: preset, exact: true }).check();
    await action(dialog, 'Prepare preview').click();
    await expect(dialog.getByRole('img', { name: 'Compressed page ' + initialPage })).toBeVisible({ timeout: 20_000 });
    const preview = dialog.locator('.compress-result strong');
    await expect(preview.first()).toHaveText(await page.locator('.document-name span').filter({ hasText: /[KM]B$/u }).last().innerText());
    const amount = await preview.nth(1).innerText();
    expect(amount).toMatch(/ [KM]B$/u);
    await expect(dialog.locator('.dialog-actions small')).toHaveText(amount);
    const saved = await download(page, dialog);
    expect(saved.bytes.length).toBeLessThan(source.length);
    const reopened = await PDFDocument.load(saved.bytes, { updateMetadata: false });
    const [resultMask, resultPageImage] = draws(reopened);
    expect(resultMask.dict.lookup(key('Width')).asNumber()).toBe(1432);
    expect(resultMask.dict.lookup(key('Height')).asNumber()).toBe(32);
    expect(resultMask.dict.lookup(key('Filter'))?.toString()).toBe('/FlateDecode');
    expect(resultMask.getContents().length).toBeLessThan(originalMask.getContents().length);
    expect(Buffer.from(decodePDFRawStream(resultMask).decode())).toEqual(Buffer.from(originalMask.getContents()));
    if (preset === 'Smaller') {
      expect(resultPageImage.getContents().length).toBeLessThan(originalPageImage.getContents().length);
    } else {
      expect(Buffer.from(resultPageImage.getContents())).toEqual(Buffer.from(originalPageImage.getContents()));
    }
    expect(reopened.getPages().map(pdfPage => pdfPage.getSize())).toEqual(original.getPages().map(pdfPage => pdfPage.getSize()));
    expect(reopened.getForm().getTextField('Case code').getText()).toBe('P-0024');
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('compression-mask-' + file + '.pdf'), saved.bytes);
  }
  expect(outside).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('compression-mask-source.pdf'), source);
});

test('keeps both comparison pictures painted until a new zoom or page is ready', async ({ page }) => {
  const source = await transparencyGroupCompressionPdf();
  await page.goto('./compress-pdf-en.html');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), action(page, 'Choose PDF').click()]);
  await picker.setFiles(upload('comparison.pdf', source));
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  await dialog.getByRole('radio', { name: 'Smaller', exact: true }).check();
  await action(dialog, 'Prepare preview').click();
  await expect(dialog.getByRole('img', { name: 'Compressed page 2' })).toBeVisible();
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('.delivery-preview img')];
    return images.length === 2 && images.every((image) => image.complete && image.naturalWidth > 0);
  });

  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...options) {
      encode.call(this, (blob) => setTimeout(() => callback(blob), 175), ...options);
    };
    window.comparisonFrames = [];
    const sample = () => {
      const stage = document.querySelector('.delivery-preview');
      const images = [...(stage?.querySelectorAll('img') ?? [])];
      window.comparisonFrames.push({
        pages: images.map((image) => image.alt),
        painted: images.every((image) => image.complete && image.naturalWidth > 0),
        loader: !!document.querySelector('.delivery-comparison [role=status]'),
        focus: document.activeElement?.getAttribute('aria-label'),
      });
      window.comparisonFrame = requestAnimationFrame(sample);
    };
    window.comparisonFrame = requestAnimationFrame(sample);
  });
  const zoom = action(dialog, 'Zoom detail');
  await zoom.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Rendering the comparison…', { exact: true })).toBeVisible();
  await expect(action(dialog, 'Download compressed PDF')).toBeDisabled();
  await page.waitForFunction(() => document.querySelector('.delivery-preview.detail img')?.naturalWidth > 1000);
  const previous = action(dialog, 'Previous comparison page');
  await previous.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('img', { name: 'Compressed page 1' })).toBeVisible();
  await expect(previous).toBeDisabled();
  await expect(previous).toBeFocused();
  // Let the next browser frame observe the committed page before inspecting the trace.
  await page.waitForFunction(() => window.comparisonFrames.at(-1).pages[1] === 'Compressed page 1');
  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.comparisonFrame);
    return window.comparisonFrames;
  });
  expect(frames.filter((frame) => frame.loader).length).toBeGreaterThan(6);
  expect(frames.every((frame) => frame.painted && frame.pages.length === 2 &&
    frame.pages[0].split(' ').at(-1) === frame.pages[1].split(' ').at(-1))).toBe(true);
  expect(frames.filter((frame) => frame.loader && frame.focus === 'Previous comparison page')
    .every((frame) => frame.pages[1] === 'Compressed page 2')).toBe(true);
  const output = await download(page, dialog);
  expect(output.name).toBe('comparison.compressed.pdf');
  expect(output.bytes.length).toBeLessThan(source.length);
  const reopened = await PDFDocument.load(output.bytes, { updateMetadata: false });
  expect(reopened.getPageCount()).toBe(2);
  expect(reopened.getForm().getTextField('Case code').getText()).toBe('P-0024');

  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      HTMLImageElement.prototype.decode = decode;
      return Promise.reject(new Error('Held comparison decode failed.'));
    };
  });
  const next = action(dialog, 'Next comparison page');
  await next.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Could not render the comparison.');
  await expect(dialog.getByRole('img', { name: 'Compressed page 1' })).toBeVisible();
  await expect(action(dialog, 'Download compressed PDF')).toBeDisabled();
  await previous.press('Enter');
  await expect(action(dialog, 'Download compressed PDF')).toBeEnabled();
  expect((await download(page, dialog)).bytes).toEqual(output.bytes);
});

test('opens a requested PDF size limit once without sending the search or preparing a copy', async ({ page }) => {
  const navigations = [];
  page.on('request', request => {
    if (request.resourceType() === 'document') navigations.push(new URL(request.url()));
  });
  await page.goto('./');
  const search = page.locator('.home-tool-search input[type="search"]');
  await search.fill('compress PDF to 0 KB');
  await search.press('Enter');
  await expect(search).toHaveValue('compress PDF to 0 KB');
  await expect(page.locator('.home-tool-results [role=status]')).toContainText('positive size');
  await search.fill('compress PDF to 500 KB');
  await expect(page.locator('.home-tool-results a').first()).toHaveAttribute('href', './compress-pdf-en.html#max=500KB');
  await search.press('Enter');
  const hint = page.locator('.tool-compression-limit');
  await expect(hint).toContainText('500 KB');
  expect(navigations.at(-1).pathname).toMatch(/\/compress-pdf-en\.html$/u);
  expect(navigations.at(-1).search + navigations.at(-1).hash).toBe('');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), action(page, 'Choose PDF').click()]);
  await picker.setFiles(upload('limit.pdf', await editablePdf()));
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  const input = dialog.getByLabel('Maximum file size (optional)', { exact: true });
  await expect(input).toHaveValue('500');
  await expect(dialog.getByLabel('File size unit')).toHaveValue('KB');
  expect(new URL(page.url()).hash).toBe('');
  await expect(action(dialog, 'Prepare preview')).toBeEnabled();
  await expect(action(dialog, 'Download compressed PDF')).toBeDisabled();
  await input.fill('150');
  await expect(input).toHaveValue('150');
  await page.reload();
  await expect(action(page, 'Choose PDF')).toBeVisible();
  await expect(hint).toHaveCount(0);
});

test('measures a single PDF against its byte limit and keeps missed targets explicit', async ({ page }, proof) => {
  test.setTimeout(65_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const jpeg = Buffer.from((await scanJpeg(page)).split(',')[1], 'base64');
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  await pdf.attach(Uint8Array.of(5, 9, 8), 'control.dat');
  const scan = PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB',
    Width: 1690, Height: 2200, BitsPerComponent: 8, Filter: 'DCTDecode' }), jpeg);
  appendRaster(pdf, pdf.addPage([610, 805]), scan, 586, 761);
  const source = await pdf.save();
  await page.goto('./compress-pdf-en.html');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), action(page, 'Choose PDF').click()]);
  await picker.setFiles(upload('size-limit.pdf', source));
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  const input = dialog.getByLabel('Maximum file size (optional)', { exact: true });
  const unit = dialog.getByRole('combobox', { name: 'File size unit', exact: true });
  await expect(unit).toHaveValue('KB');
  await unit.selectOption('B');
  const prepare = action(dialog, 'Prepare preview');
  const delivery = action(dialog, 'Download compressed PDF');
  const bytes = new Intl.NumberFormat('en', { style: 'unit', unit: 'byte', unitDisplay: 'long' }).format;
  await input.fill('0');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(prepare).toBeDisabled();
  await input.fill(String(source.length));
  await prepare.click();
  await expect(dialog.getByText(`The original is ${bytes(source.length)}, within the limit of ${bytes(source.length)}.`)).toBeVisible();
  await expect(delivery).toBeDisabled();

  await dialog.getByRole('radio', { name: 'High quality', exact: true }).check();
  const limit = 140_000;
  await unit.selectOption('MB');
  await input.fill('0.1400');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(prepare).toBeDisabled();
  await input.fill('0.140');
  const worker = /\/compression\.worker(?:-[^/]+)?\.js(?:\?.*)?$/u;
  const release = Promise.withResolvers();
  await page.route(worker, async (route) => {
    await release.promise;
    await route.continue().catch(() => {});
  }, { times: 1 });
  try {
    await Promise.all([page.waitForRequest(worker), prepare.click()]);
    await action(dialog, 'Cancel compression').press('Enter');
    await expect(prepare).toBeFocused();
    await expect(input).toHaveValue('0.140');
    await expect(unit).toHaveValue('MB');
    await expect(delivery).toBeDisabled();
  } finally { release.resolve(); }

  await prepare.press('Enter');
  await expect(dialog.getByRole('img', { name: 'Compressed page 3' })).toBeVisible({ timeout: 22_000 });
  const achieved = await download(page, dialog);
  expect(achieved.bytes.length).toBeLessThanOrEqual(limit);
  const copySize = (achieved.bytes.length / 1_000_000) + ' MB';
  await expect(dialog.locator('.compress-result strong').nth(1)).toHaveText(copySize);
  await expect(dialog.locator('.compress-result')).not.toContainText(/KiB|MiB/u);
  const within = dialog.getByText(`The copy is ${copySize} (${bytes(achieved.bytes.length)}), within the limit of 0.14 MB (${bytes(limit)}).`);
  await expect(within).toBeVisible();
  const achievedPdf = await PDFDocument.load(achieved.bytes, { updateMetadata: false });
  expect(images(achievedPdf)[0].dict.lookup(key('Height')).asNumber()).toBeLessThan(2200);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await within.scrollIntoViewIfNeeded();
    await page.screenshot({ path: proof.outputPath('target-achieved.png') });
  }

  await unit.selectOption('B');
  await expect(delivery).toBeDisabled();
  await input.fill('1');
  await prepare.click();
  await expect(dialog.getByRole('img', { name: 'Compressed page 3' })).toBeVisible({ timeout: 22_000 });
  const missed = await download(page, dialog);
  expect(missed.bytes.length).toBeGreaterThan(1);
  expect(missed.bytes.length).toBeLessThanOrEqual(achieved.bytes.length);
  const above = dialog.getByText(`The smallest copy found is ${bytes(missed.bytes.length)}, above the limit of ${bytes(1)}.`);
  await expect(above).toBeVisible();
  for (const copy of [achieved, missed]) {
    const reopened = await PDFDocument.load(copy.bytes, { updateMetadata: false });
    expect(reopened.getPages().map((page) => page.getSize())).toEqual(pdf.getPages().map((page) => page.getSize()));
    expect(reopened.getForm().getTextField('Project name').getText()).toBe('Old value');
  }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await above.scrollIntoViewIfNeeded();
    await page.screenshot({ path: proof.outputPath('target-missed.png') });
    await writeFile(proof.outputPath('target-input.pdf'), source);
    await writeFile(proof.outputPath('target-achieved.pdf'), achieved.bytes);
    await writeFile(proof.outputPath('target-missed.pdf'), missed.bytes);
  }
});

test('compresses an ASCII85 wrapped JPEG in both browser presets and preserves the original JPEG in lossless mode', async ({ page }, proof) => {
  test.setTimeout(65_000);
  const jpeg = Buffer.from((await scanJpeg(page)).split(',')[1], 'base64');
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const stream = PDFRawStream.of(context.obj({ Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB',
    Width: 1690, Height: 2200, BitsPerComponent: 8, Filter: ['ASCII85Decode', 'DCTDecode'] }),
  new TextEncoder().encode(ascii85(jpeg)));
  appendRaster(pdf, pdf.addPage([610, 805]), stream, 586, 761);
  const bytes = await pdf.save();
  await open(page, bytes);
  await (await readerPdfTool(page, 'Compress PDF')).click();
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  for (const [preset, size, threshold] of [['Preserve images', 2200, .81], ['Balanced', 1800, .4]]) {
    await dialog.getByRole('radio', { name: preset, exact: true }).check();
    await action(dialog, 'Prepare preview').click();
    await expect(dialog.getByRole('img', { name: 'Compressed page 1' })).toBeVisible({ timeout: 20_000 });
    const copy = await download(page, dialog);
    expect(copy.bytes.length).toBeLessThan(bytes.length * threshold);
    const [image] = images(await PDFDocument.load(copy.bytes));
    expect(image.dict.lookup(key('Filter'))).toBe(key('DCTDecode'));
    expect(image.dict.lookup(key('Height')).asNumber()).toBe(size);
    if (preset === 'Preserve images') expect(Buffer.from(image.getContents())).toEqual(jpeg);
    if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath(preset + '.pdf'), copy.bytes);
  }
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('wrapped-source.pdf'), bytes);
});

test('compares and compresses a shared scan while preserving document navigation and native PDF content', async ({ page }, evidence) => {
  test.setTimeout(52_000);
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const photo = await pdf.embedJpg(await scanJpeg(page));
  for (const size of [[612, 792], [720, 420]]) {
    const sheet = pdf.addPage(size);
    sheet.drawImage(photo, { x: 12, y: 12, width: size[0] - 24, height: size[1] - 24 });
  }
  pdf.getPage(2).setRotation(degrees(90));
  const context = pdf.context;
  const note = context.register(context.obj({ Type: 'Annot', Subtype: 'Text', Contents: PDFHexString.fromText('交付批注'), Rect: [230, 130, 255, 155] }));
  pdf.getPage(0).node.addAnnot(note);
  const outline = context.register(context.obj({ Type: 'Outlines', Count: 1 }));
  const item = context.register(context.obj({ Parent: outline, Title: PDFHexString.fromText('扫描附件'), Dest: [pdf.getPage(2).ref, key('Fit')] }));
  const directory = context.lookup(outline);
  directory.set(key('First'), item); directory.set(key('Last'), item);
  pdf.catalog.set(key('Outlines'), outline);
  await pdf.attach(new Uint8Array([5, 9, 8]), 'control.dat');
  const bytes = await pdf.save({ updateFieldAppearances: false });
  const network = unexpectedPdfRequests(page, evidence.project.use.baseURL);
  await open(page, bytes);
  const parser = previewParser(page);
  await (await readerPdfTool(page, 'Compress PDF')).click();
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  await expect(dialog.getByRole('radio', { name: 'Balanced' })).toBeChecked();
  await action(dialog, 'Prepare preview').click();
  await expect(dialog.getByRole('img', { name: 'Compressed page 3' })).toBeVisible({ timeout: 18_000 });
  await expect(dialog.getByText('1 image compressed · 1 downsampled')).toBeVisible();
  await dialog.getByRole('slider', { name: 'Original and compressed divider' }).press('End');
  await expect(dialog.getByRole('slider', { name: 'Original and compressed divider' })).toHaveValue('100');
  await action(dialog, 'Zoom detail').click();
  await expect(dialog.getByRole('img', { name: 'Original page 3' })).toBeVisible();
  await action(dialog, 'Previous comparison page').click();
  await expect(dialog.getByRole('img', { name: 'Compressed page 2' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(action(dialog, 'Download compressed PDF')).toBeInViewport();
  const copy = await download(page, dialog);
  expect(copy.name).toBe('local-scan.compressed.pdf');
  expect(copy.bytes.length).toBeLessThan(bytes.length * .40);
  const file = await PDFDocument.load(copy.bytes, { updateMetadata: false });
  expect(images(file)).toHaveLength(1);
  expect(images(file)[0].dict.lookup(key('Height')).asNumber()).toBe(1800);
  expect(file.getPage(2).getRotation().angle).toBe(90);
  expect(file.getForm().getTextField('Project name').getText()).toBe('Old value');
  const reader = getDocument({ data: new Uint8Array(copy.bytes), disableFontFace: true, verbosity: 0 });
  try {
    const document = await reader.promise;
    expect((await document.getOutline())[0].title).toBe('扫描附件');
    const first = await document.getPage(1);
    expect((await first.getTextContent()).items.map((part) => part.str).join(' ')).toContain('Original project label');
    expect((await first.getAnnotations()).some((entry) => entry.contentsObj?.str === '交付批注')).toBe(true);
    const attachments = await document.getAttachments();
    const entry = [...attachments].find(([, file]) => file.filename === 'control.dat');
    expect(entry).toBeDefined();
    expect(await document.getAttachmentContent(entry[0])).toEqual(new Uint8Array([5, 9, 8]));
  } finally { await reader.destroy(); }
  await action(dialog, 'Close').click();
  await action(page, 'Close file').click();
  await expectPreviewReleased(page, parser);
  expect(network).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('compressed.pdf'), copy.bytes);
    await writeFile(evidence.outputPath('compression-source.pdf'), bytes);
  }
});

test('cancels edited PDF compression while its native source is opening', async ({ page, baseURL }, proof) => {
  test.setTimeout(48_000);
  const unexpected = unexpectedPdfRequests(page, baseURL);
  await page.addInitScript(() => {
    const Worker = window.Worker;
    const nativeEditor = /\/(?:assets\/worker-entry-[\w-]+\.js|@embedpdf\/engine\/src\/worker\/worker-entry\.ts)(?:\?|$)/u;
    window.compressionSnapshot = { arm: false, held: false, canceled: false, release: null };
    window.Worker = class extends Worker {
      #nativeEditor;
      #heldJob;

      constructor(url, options) {
        super(url, options);
        this.#nativeEditor = nativeEditor.test(String(url));
        if (!this.#nativeEditor) return;
        this.addEventListener('message', (event) => {
          if (this.#heldJob === undefined || event.data?.jobId !== this.#heldJob || event.data.kind !== 'resolve') return;
          event.stopImmediatePropagation();
          window.compressionSnapshot.held = true;
          window.compressionSnapshot.release = () => {
            this.#heldJob = undefined;
            this.dispatchEvent(new MessageEvent('message', { data: event.data }));
          };
        }, { capture: true });
      }

      postMessage(message, ...transfer) {
        const state = window.compressionSnapshot;
        if (this.#nativeEditor && state.arm && message.kind === 'document.saveBuffer' &&
            message.snapshotByteLimit === undefined) {
          state.arm = false;
          this.#heldJob = message.jobId;
        }
        if (this.#heldJob !== undefined && message.kind === 'abort' && this.#heldJob === message.jobId) state.canceled = true;
        return super.postMessage(message, ...transfer);
      }
    };
  });

  const source = await readFile(new URL('../fixtures/pdf-document-properties/plain-classic.pdf', import.meta.url));
  await open(page, source);
  await action(page, 'Next PDF page').click();
  await action(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor', exact: true });
  await expect(editor.locator('.edit-sheet img')).toBeVisible({ timeout: 18_000 });
  await (await editorPdfTool(page, 'Organize pages')).click();
  await action(editor, 'Page overview').click();
  const overview = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await action(overview, 'Page 2').click();
  await action(overview, 'Rotate right').click();
  await expect(action(overview, 'Undo page operation')).toBeEnabled();
  await action(overview, 'Return to editing').click();
  await action(page, 'Compress PDF').click();

  const dialog = page.getByRole('dialog', { name: 'Compress PDF', exact: true });
  const prepare = action(dialog, 'Prepare preview');
  const cancel = action(dialog, 'Cancel compression');
  const delivery = action(dialog, 'Download compressed PDF');
  await page.evaluate(() => { window.compressionSnapshot.arm = true; });
  await prepare.click();
  try {
    await expect.poll(() => page.evaluate(() => window.compressionSnapshot.held)).toBe(true);
    await cancel.press('Enter');
    await expect(cancel).toHaveCount(0);
    await expect(prepare).toBeFocused();
    await expect(prepare).toBeEnabled();
    await expect(delivery).toBeDisabled();
    expect(await page.evaluate(() => window.compressionSnapshot.canceled)).toBe(true);

    await prepare.click();
    await expect(cancel).toBeVisible();
    await expect(delivery).toBeDisabled();
  } finally {
    await page.evaluate(() => window.compressionSnapshot.release?.());
  }

  await expect(delivery).toBeEnabled({ timeout: 15_000 });
  const output = await download(page, dialog);
  const reopened = await PDFDocument.load(output.bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(reopened.getPages().map((sheet) => sheet.getRotation().angle)).toEqual([0, 90]);
  expect(reopened.getForm().getTextField('Project name').getText()).toBe('Old value');
  await writeFile(proof.outputPath('compressed-after-cancel.pdf'), output.bytes);
  await action(dialog, 'Close').click();
  await action(editor, 'Undo PDF edit').click();
  const [original] = await Promise.all([page.waitForEvent('download'), action(editor, 'Download PDF').click()]);
  expect(await readFile(await original.path())).toEqual(source);
  expect(unexpected).toEqual([]);
});

test('compresses the current edited copy and preserves images with a transparency mask', async ({ page }, evidence) => {
  test.setTimeout(56_000);
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const width = 1520, height = 1660;
  const raw = new Uint8Array(width * height * 3);
  let seed = 71;
  for (let index = 0; index < raw.length; index++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    raw[index] = 220 + (seed >>> 27);
  }
  const context = pdf.context;
  const type = { Type: 'XObject', Subtype: 'Image', BitsPerComponent: 8 };
  const pageThree = pdf.addPage([610, 780]);
  appendRaster(pdf, pageThree, context.flateStream(raw, { ...type, Width: width, Height: height, ColorSpace: 'DeviceRGB' }), 530, 720);
  const mask = context.register(context.flateStream(new Uint8Array(14400).fill(166),
    { ...type, Width: 120, Height: 120, ColorSpace: 'DeviceGray' }));
  const withMask = context.flateStream(new Uint8Array(43200).fill(150),
    { ...type, Width: 120, Height: 120, ColorSpace: 'DeviceRGB', SMask: mask });
  appendRaster(pdf, pageThree, withMask, 130, 120);
  await open(page, await pdf.save());
  await action(page, 'Edit PDF').click();
  await expect(page.locator('.edit-sheet img')).toBeVisible({ timeout: 18_000 });
  await action(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('Compression current edit');
  await action(page, 'Place in the middle').click();
  await expect(page.locator('.edit-sheet').getByRole('button', { name: 'Compression current edit' })).toBeVisible();
  await action(page, 'Compress PDF').click();
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  await page.setViewportSize({ width: 320, height: 480 });
  const smaller = dialog.getByRole('radio', { name: 'Smaller', exact: true });
  const prepare = action(dialog, 'Prepare preview');
  const cancel = action(dialog, 'Cancel compression');
  const workerScript = /\/compression\.worker(?:-[^/]+)?\.js(?:\?.*)?$/u;
  await smaller.check();
  for (const moveFocus of [false, true]) {
    const release = Promise.withResolvers();
    await page.route(workerScript, async (route) => {
      await release.promise;
      await route.continue().catch(() => {});
    }, { times: 1 });
    try {
      await Promise.all([page.waitForRequest(workerScript), prepare.click()]);
      await expect(cancel).toBeVisible();
      if (moveFocus) {
        await cancel.evaluate((control) => {
          const close = control.closest('dialog').querySelector('[aria-label="Close dialog"]');
          control.focus();
          control.click();
          close.focus();
        });
      } else await cancel.press('Enter');
      await expect(cancel).toHaveCount(0);
      await expect(moveFocus ? action(dialog, 'Close dialog') : prepare).toBeFocused();
      await expect(smaller).toBeChecked();
      await expect(action(dialog, 'Download compressed PDF')).toBeDisabled();
    } finally { release.resolve(); }
  }
  await prepare.press('Enter');
  await expect(dialog.getByRole('img', { name: 'Compressed page 3' })).toBeVisible({ timeout: 20_000 });
  const copy = await download(page, dialog);
  expect(copy.name).toBe('local-scan.edited.compressed.pdf');
  const file = await PDFDocument.load(copy.bytes);
  const edited = file.getPage(0).node.Annots().asArray().map((ref) => file.context.lookup(ref))
    .find((note) => note.lookup(key('Contents'))?.decodeText?.() === 'Compression current edit');
  expect(edited?.lookup(key('Subtype'))).toBe(key('FreeText'));
  const raster = images(file);
  expect(raster.some((image) => image.dict.lookup(key('Height')).asNumber() === 1300 && image.dict.lookup(key('Filter')) === key('DCTDecode'))).toBe(true);
  const transparency = raster.find((image) => image.dict.lookup(key('SMask')));
  expect(transparency?.dict.lookup(key('Height')).asNumber()).toBe(120);
  expect(transparency?.dict.lookup(key('SMask')).dict.lookup(key('Height')).asNumber()).toBe(120);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('edited-scan-compressed.pdf'), copy.bytes);
});

test('keeps encrypted, signed and already-packed originals and releases comparison jobs', async ({ page }) => {
  test.setTimeout(52_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const source = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const bytes = await source.save({ updateFieldAppearances: false });
  await open(page, bytes);
  await (await readerPdfTool(page, 'Compress PDF')).click();
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  await dialog.getByRole('radio', { name: 'Preserve images' }).check();
  await action(dialog, 'Prepare preview').click();
  await expect(dialog.getByText(/Image settings cannot shrink text, vector graphics or fonts/)).toBeVisible();
  await expect(action(dialog, 'Download compressed PDF')).toBeDisabled();
  source.context.register(source.context.obj({ Type: 'Sig', ByteRange: [0, 100, 120, 90], Contents: PDFHexString.of('00') }));
  await open(page, await source.save({ updateFieldAppearances: false }));
  await (await readerPdfTool(page, 'Compress PDF')).click();
  await action(dialog, 'Prepare preview').click();
  await expect(dialog.getByText(/This PDF has a digital signature/)).toBeVisible();
  await expect(action(dialog, 'Download compressed PDF')).toBeDisabled();
  await page.goto('./?lang=en');
  const protectedBytes = await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url));
  await page.locator('input[type=file]').first().setInputFiles({ name: 'protected.pdf', mimeType: 'application/pdf', buffer: protectedBytes });
  await page.getByLabel('PDF password', { exact: true }).fill('synthetic-fixture-reader');
  await action(page, 'Unlock').click();
  await expect(await readerPdfTool(page, 'Print PDF')).toHaveAttribute('aria-disabled', 'false');
  await page.keyboard.press('Escape');
  const parser = previewParser(page);
  await (await readerPdfTool(page, 'Compress PDF')).click();
  await action(dialog, 'Prepare preview').click();
  await expect(dialog.getByText(/This file is encrypted/)).toBeVisible();
  await expect(action(dialog, 'Download compressed PDF')).toBeDisabled();
  expect(page.workers().some((worker) => worker.url().includes('compression.worker'))).toBe(false);
  await action(dialog, 'Close').click();
  await action(page, 'Close file').click();
  await expectPreviewReleased(page, parser);
});

test('shows the batch limits before selection and keeps one output per PDF', async ({ page }) => {
  await page.goto('./batch-compress-pdf-en.html');
  const limits = 'Up to 20 files, 134.2 MB each, 268.4 MB total.';
  await expect(page.locator('.tool-local-note')).toContainText(limits);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), action(page, 'Choose PDFs').click()]);
  expect(picker.isMultiple()).toBe(true);
  const document = await PDFDocument.create();
  const sheet = document.addPage([612, 792]);
  sheet.drawText('Archive check');
  const packed = Buffer.from(await document.save());
  const photo = await document.embedJpg(await scanJpeg(page));
  document.addPage([612, 792]).drawImage(photo, { x: 14, y: 20, width: 582, height: 750 });
  const source = Buffer.from(await document.save());
  await picker.setFiles([upload('Original.pdf', packed), upload('Scan.pdf', source)]);
  const dialog = page.getByRole('dialog', { name: 'Compress multiple PDFs' });
  await action(dialog, 'Compress 2 PDFs').click();
  await expect(dialog.getByText(/2 in ZIP/u)).toBeVisible({ timeout: 20_000 });
  const { files } = await zipContents(page, dialog);
  expect([...files.keys()]).toEqual(['Original.pdf', 'Scan.compressed.pdf']);
  expect(files.get('Original.pdf')).toEqual(packed);
  const smaller = files.get('Scan.compressed.pdf');
  expect(smaller.length).toBeLessThan(source.length);
  expect((await PDFDocument.load(smaller)).getPageCount()).toBe(2);
  await dialog.getByRole('checkbox', { name: 'Include kept originals in the ZIP' }).uncheck();
  await expect(dialog.getByText(/1 in ZIP/u)).toBeVisible();
  const selected = await zipContents(page, dialog);
  expect([...selected.files.keys()]).toEqual(['Scan.compressed.pdf']);
  expect(selected.files.get('Scan.compressed.pdf')).toEqual(smaller);
});

test('compresses a batch locally and shows exactly which originals are included in the ZIP', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const network = unexpectedPdfRequests(page, evidence.project.use.baseURL);
  const dialog = await openBatch(page);
  const form = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const packed = Buffer.from(await form.save({ updateFieldAppearances: false }));
  const image = await form.embedJpg(await scanJpeg(page));
  form.addPage([612, 792]).drawImage(image, { x: 14, y: 20, width: 582, height: 750 });
  const source = await form.save({ updateFieldAppearances: false });
  const password = await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url));
  const signed = await readFile(new URL('../fixtures/pdf-certificate-signatures/approved.pdf', import.meta.url));
  await dialog.getByLabel('Choose PDFs', { exact: true }).setInputFiles([
    upload('Scan report.pdf', source), upload('Packed report.pdf', packed),
    upload('Broken report.pdf', '%PDF-1.7\nInvalid'),
    upload('Password copy.pdf', password), upload('Signed approval.pdf', signed),
  ]);
  const drop = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['a,b,c'], 'Wrong format.csv', { type: 'text/csv' }));
    return data;
  });
  await dialog.locator('.batch-intake').dispatchEvent('drop', { dataTransfer: drop });
  await drop.dispose();
  await expect(dialog.getByRole('alert')).toContainText('non-PDF');
  await action(dialog, 'Compress 5 PDFs').click();
  await expect(dialog.getByText('No size reduction', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Password protected', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Digitally signed', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Needs attention', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/4 in ZIP/)).toBeVisible();
  await expect(action(dialog, 'Download ZIP')).toBeInViewport();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('batch-results-narrow.png') });

  await action(dialog, 'Compare Scan report.pdf').click();
  await expect(dialog.getByRole('img', { name: 'Compressed page 3' })).toBeVisible();
  await expect.poll(() => dialog.evaluate((panel) => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  const parser = previewParser(page);
  await action(dialog, 'Close comparison').click();
  await expect(action(dialog, 'Compare Scan report.pdf')).toBeFocused();
  await expectPreviewReleased(page, parser);
  await page.setViewportSize({ width: 320, height: 568 });
  const confirmation = dialog.getByRole('status').filter({ hasText: 'Downloaded to this device.' });
  const result = await zipContents(page, dialog);
  await expect(confirmation).toBeInViewport();
  expect([...result.files.keys()]).toEqual(['Scan report.compressed.pdf', 'Packed report.pdf', 'Password copy.pdf', 'Signed approval.pdf']);
  expect(result.files.get('Packed report.pdf')).toEqual(packed);
  expect(result.files.get('Password copy.pdf')).toEqual(password);
  expect(result.files.get('Signed approval.pdf')).toEqual(signed);
  const scan = result.files.get('Scan report.compressed.pdf');
  expect(scan.length).toBeLessThan(source.length * .45);
  const reopened = await PDFDocument.load(scan, { updateMetadata: false });
  expect(reopened.getPageCount()).toBe(3);
  expect(reopened.getForm().getTextField('Project name').getText()).toBe('Old value');
  const [original] = await Promise.all([page.waitForEvent('download'), action(dialog, 'Download original Signed approval.pdf').click()]);
  expect(await readFile(await original.path())).toEqual(signed);
  await expect(confirmation).toBeInViewport();

  await dialog.getByRole('checkbox', { name: 'Include kept originals in the ZIP' }).uncheck();
  await expect(dialog.getByText(/1 in ZIP/)).toBeVisible();
  expect([...(await zipContents(page, dialog)).files.keys()]).toEqual(['Scan report.compressed.pdf']);
  await dialog.getByRole('radio', { name: 'High quality' }).check();
  await expect(dialog.getByText('Previous settings')).toBeVisible();
  await expect(action(dialog, 'Compress 2 PDFs')).toBeEnabled();
  await action(dialog, 'Close dialog').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(network).toEqual([]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('FellowEra-compressed-pdfs.zip'), result.bytes);
    await writeFile(evidence.outputPath('batch-scan-source.pdf'), source);
  }
});

test('stops the current batch job, keeps completed results and retries an interrupted file', async ({ page }) => {
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    let held = false;
    let failed = false;
    window.Worker = class extends BrowserWorker {
      postMessage(message, transfer) {
        const name = message.action === 'compress' && message.payload.file.name;
        if (name === 'Hold.pdf' && !held) { held = true; return; }
        if (name === 'Retry.pdf' && !failed) { failed = true; throw new Error('Synthetic worker failure'); }
        return super.postMessage(message, transfer);
      }
    };
  });
  const dialog = await openBatch(page);
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const bytes = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
  await dialog.getByLabel('Choose PDFs', { exact: true }).setInputFiles(
    ['First.pdf', 'Hold.pdf', 'Retry.pdf'].map((name) => upload(name, bytes)));
  await action(dialog, 'Compress 3 PDFs').click();
  await expect(dialog.getByText('Processing file 2 of 3')).toBeVisible();
  await expect.poll(() => page.workers().filter(worker => worker.url().includes('compression.worker')).length).toBe(1);
  await action(dialog, 'Stop compression').click();
  await expect(dialog.getByText('Stopped. Finished results are still available.')).toBeVisible();
  await expect.poll(() => page.workers().length).toBe(0);
  expect([...(await zipContents(page, dialog)).files.keys()]).toEqual(['First.compressed.pdf']);
  await action(dialog, 'Compress 2 PDFs').click();
  await expect(action(dialog, 'Retry Retry.pdf')).toBeEnabled();
  await expect(dialog.getByText(/2 in ZIP/)).toBeVisible();
  await action(dialog, 'Retry Retry.pdf').click();
  await expect(dialog.getByText(/3 in ZIP/)).toBeVisible();
  expect([...(await zipContents(page, dialog)).files.keys()]).toEqual(
    ['First.compressed.pdf', 'Hold.compressed.pdf', 'Retry.compressed.pdf']);
  await action(dialog, 'Close dialog').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('adds pasted and dropped PDFs while it checks the previous intake', async ({ page }) => {
  await page.addInitScript(() => {
    const slice = File.prototype.slice;
    File.prototype.slice = function (...range) {
      const header = slice.apply(this, range);
      if (this.name === 'Extensionless scan') {
        const read = header.arrayBuffer.bind(header);
        header.arrayBuffer = async () => {
          await new Promise((resolve) => { window.releaseBatchHeader = resolve; });
          return read();
        };
      }
      return header;
    };
  });
  const dialog = await openBatch(page);
  const bytes = Buffer.from(await editablePdf());
  await dialog.getByLabel('Choose PDFs', { exact: true }).setInputFiles({
    name: 'Extensionless scan', mimeType: 'application/octet-stream', buffer: bytes,
  });
  await expect.poll(() => page.evaluate(() => typeof window.releaseBatchHeader)).toBe('function');
  await dialog.evaluate((element, encoded) => {
    const pdf = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    const paste = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    paste.clipboardData.items.add(new File([pdf], 'Pasted.pdf', { type: 'application/pdf' }));
    element.dispatchEvent(paste);
    const drop = new DataTransfer();
    drop.items.add(new File([pdf], 'Dropped.pdf', { type: 'application/pdf' }));
    drop.items.add(new File(['a,b,c'], 'Wrong format.csv', { type: 'text/csv' }));
    element.querySelector('.batch-intake').dispatchEvent(new DragEvent('drop', { dataTransfer: drop, bubbles: true, cancelable: true }));
  }, bytes.toString('base64'));
  await page.evaluate(() => window.releaseBatchHeader());
  await expect(dialog.locator('.batch-file-description strong')).toHaveText(['Extensionless scan', 'Pasted.pdf', 'Dropped.pdf']);
  await expect(dialog.getByRole('alert')).toContainText('Skipped non-PDF or unreadable files (1).');
});

test('keeps the previous copy through a stopped rerun and a result with no size reduction', async ({ page }, evidence) => {
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    let held = false;
    window.Worker = class extends BrowserWorker {
      postMessage(message, transfer) {
        if (!held && message.action === 'compress' && message.payload.settings.quality === 0) { held = true; return; }
        return super.postMessage(message, transfer);
      }
    };
  });
  const dialog = await openBatch(page);
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const photo = await pdf.embedJpg(await scanJpeg(page));
  pdf.addPage([612, 792]).drawImage(photo, { x: 14, y: 20, width: 582, height: 750 });
  const source = await pdf.save({ updateFieldAppearances: false });
  expect((await optimizePdf(source, { quality: 0 })).status).toBe('same');
  await dialog.getByLabel('Choose PDFs', { exact: true }).setInputFiles(upload('Packed scan.pdf', source));
  await action(dialog, 'Compress 1 PDF').click();
  const first = await zipContents(page, dialog);
  const name = 'Packed scan.compressed.pdf';
  const previous = first.files.get(name);
  expect([...first.files.keys()]).toEqual([name]);
  expect(previous.length).toBeLessThan(source.length);

  await dialog.getByRole('radio', { name: 'Preserve images' }).check();
  await action(dialog, 'Compress 1 PDF').click();
  await expect(dialog.getByText('Processing file 1 of 1')).toBeVisible();
  await action(dialog, 'Stop compression').click();
  await expect(dialog.getByText('Stopped. Finished results are still available.')).toBeVisible();
  expect((await zipContents(page, dialog)).files.get(name)).toEqual(previous);

  await action(dialog, 'Compress 1 PDF').click();
  await expect(action(dialog, 'Stop compression')).toHaveCount(0);
  await expect(dialog.getByText('Previous settings')).toBeVisible();
  await expect(action(dialog, 'Compress 1 PDF')).toHaveCount(0);
  const retained = await zipContents(page, dialog);
  expect([...retained.files.keys()]).toEqual([name]);
  expect(retained.files.get(name)).toEqual(previous);
  const [file] = await Promise.all([page.waitForEvent('download'), action(dialog, 'Download compressed Packed scan.pdf').click()]);
  expect(file.suggestedFilename()).toBe(name);
  expect(await readFile(await file.path())).toEqual(previous);

  await dialog.getByRole('radio', { name: 'Smaller', exact: true }).check();
  await action(dialog, 'Compress 1 PDF').click();
  await expect(dialog.getByText('Previous settings')).toHaveCount(0);
  const updated = (await zipContents(page, dialog)).files.get(name);
  expect(updated.length).toBeLessThan(previous.length);
  const reopened = await PDFDocument.load(updated, { updateMetadata: false });
  expect(reopened.getPageCount()).toBe(3);
  expect(images(reopened)[0].dict.lookup(key('Height')).asNumber()).toBe(1300);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('packed-scan-source.pdf'), source);
    await writeFile(evidence.outputPath('packed-scan-retained.pdf'), previous);
    await writeFile(evidence.outputPath('packed-scan-updated.pdf'), updated);
    await writeFile(evidence.outputPath('packed-scan-retained.zip'), retained.bytes);
  }
});

test('adds the current edited PDF to batch compression and keeps the open editor', async ({ page }) => {
  await open(page, await editablePdf());
  await action(page, 'Edit PDF').click();
  await expect(page.locator('.edit-sheet img')).toBeVisible();
  await action(page, 'Add text').click();
  await page.getByRole('complementary', { name: 'Edit options' }).getByLabel('Text', { exact: true }).fill('Batch working copy');
  await action(page, 'Place in the middle').click();
  await expect(page.locator('.edit-sheet').getByRole('button', { name: 'Batch working copy' })).toBeVisible();
  await action(page, 'Compress PDF').click();
  await action(page.getByRole('dialog', { name: 'Compress PDF', exact: true }), 'Add more PDFs').click();
  const dialog = page.getByRole('dialog', { name: 'Compress multiple PDFs' });
  await expect(dialog.getByText('local-scan.edited.pdf', { exact: true })).toBeVisible();
  await action(dialog, 'Compress 1 PDF').click();
  await expect(action(dialog, 'Download ZIP')).toBeEnabled();
  const result = await zipContents(page, dialog);
  expect(result.files.size).toBe(1);
  const copy = await PDFDocument.load(result.files.values().next().value, { updateMetadata: false });
  const annotation = copy.getPage(0).node.Annots().asArray().map((ref) => copy.context.lookup(ref))
    .find((object) => object.lookup(key('Contents'))?.decodeText?.() === 'Batch working copy');
  expect(annotation?.lookup(key('Subtype'))).toBe(key('FreeText'));
  await action(dialog, 'Close dialog').click();
  await expect(page.locator('.edit-sheet').getByRole('button', { name: 'Batch working copy' })).toBeVisible();
});

test('packs a vector-only drawing in the browser and downloads unchanged drawing commands', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const drawing = Buffer.from(Array.from({ length: 4200 }, (_, i) => (i % 365) + ' 70 m 96 ' + (i % 255) + ' l S\n').join(''));
  pdf.addPage().node.set(key('Contents'), pdf.context.register(pdf.context.stream(drawing)));
  const input = await pdf.save();
  await open(page, input);
  await (await readerPdfTool(page, 'Compress PDF')).click();
  const dialog = page.getByRole('dialog', { name: 'Compress PDF' });
  await action(dialog, 'Prepare preview').click();
  await expect(dialog.getByText('Losslessly packed streams · 1')).toBeVisible();
  const { bytes } = await download(page, dialog);
  expect(bytes.length).toBeLessThan(input.length / 2);
  const output = await PDFDocument.load(bytes);
  const content = output.getPage(0).node.Contents();
  expect(content.dict.lookup(key('Filter'))).toBe(key('FlateDecode'));
  expect(Buffer.from(decodePDFRawStream(content).decode())).toEqual(drawing);
});
