import { guardLocalConversions } from './converter-requests.js';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { bookmarkUserUnitPdf } from '../pdf-bookmark-user-unit-fixture.mjs';
import { readRaster } from '../../src/pdf/stream-predictors.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const key = PDFName.of;

async function open(page, baseURL) {
  const monitor = await guardLocalConversions(page, baseURL, /private-record/);
  await page.goto('./pdf-to-pdfa-en.html');
  const panel = page.locator('.pdf-converter');
  await expect(button(panel, 'Choose a PDF')).toBeVisible({ timeout: 15000 });
  return { panel, picker: panel.locator('input[type=file]'), unexpected: await monitor() };
}

async function save(page, panel, path) {
  const download = button(panel, 'Download PDF/A-2b');
  await expect(download).toBeVisible({ timeout: 30000 });
  await expect(panel.getByRole('status')).toContainText('Conversion complete');
  await expect(panel.getByRole('link', { name: 'Preview PDF' })).toHaveAttribute('href', /^blob:/u);
  const pending = page.waitForEvent('download');
  await download.click();
  const result = await pending;
  expect(result.suggestedFilename()).toBe('private-record-pdfa-2b.pdf');
  await result.saveAs(path);
  return PDFDocument.load(await readFile(path), { updateMetadata: false });
}

test('archives the visible page boxes and removes live forms, links, bookmarks and attachments locally', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60000);
  const { panel, unexpected } = await open(page, baseURL);
  await expect(panel).toContainText('Keep the original for bookmarks, links, forms, attachments and digital signatures.');
  await expect(button(panel, '200 dpi')).toHaveAttribute('aria-pressed', 'true');
  const chooser = page.waitForEvent('filechooser');
  await button(panel, 'Choose a PDF').click();
  await (await chooser).setFiles(file('private-record.pdf', await bookmarkUserUnitPdf()));
  await button(panel, '300 dpi').click();
  await button(panel, 'Create PDF/A-2b').click();
  const pdf = await save(page, panel, evidence.outputPath('visual-copy.pdf'));
  expect(pdf.catalog.keys().map(String).sort()).toEqual(['/Metadata', '/OutputIntents', '/Pages', '/Type']);
  const xmp = new TextDecoder().decode(pdf.catalog.lookup(key('Metadata')).getContents());
  expect(xmp).toContain('pdfaid:part="2" pdfaid:conformance="B"');
  const intent = pdf.catalog.lookup(key('OutputIntents')).lookup(0);
  expect(String(intent.get(key('S')))).toBe('/GTS_PDFA1');
  expect(intent.lookup(key('DestOutputProfile')).dict.get(key('N')).asNumber()).toBe(3);
  const sizes = pdf.getPages().map((sheet) => [sheet.getWidth(), sheet.getHeight()]);
  expect(sizes).toEqual([[417, 302], [521.25, 377.5], [400, 526], [400, 526]]);
  for (const sheet of pdf.getPages()) {
    expect(sheet.node.has(key('Annots'))).toBe(false);
    const image = sheet.node.Resources().lookup(key('XObject')).lookup(key('Im'));
    expect(String(image.dict.get(key('Subtype')))).toBe('/Image');
    const width = image.dict.get(key('Width')).asNumber();
    const height = image.dict.get(key('Height')).asNumber();
    expect(width).toBe(Math.ceil(sheet.getWidth() * (300 / 72)));
    expect(height).toBe(Math.ceil(sheet.getHeight() * (300 / 72)));
    const predictor = image.dict.lookup(key('DecodeParms')).get(key('Predictor')).asNumber();
    const pixels = await readRaster(image.getContents(), width, height, 3, predictor, true);
    expect(pixels.some((value) => value < 100)).toBe(true);
  }
  await button(panel, '150 dpi').click();
  await expect(panel.getByRole('link', { name: 'Preview PDF' })).toHaveCount(0);
  await expect(button(panel, 'Download PDF/A-2b')).toHaveCount(0);
  await expect(button(panel, 'Create PDF/A-2b')).toBeVisible();
  expect(unexpected).toEqual([]);
});

async function textAt(path, pageNumber) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const job = getDocument({ data: new Uint8Array(await readFile(path)), useSystemFonts: false });
  try {
    const pdf = await job.promise;
    const page = await pdf.getPage(pageNumber);
    return (await page.getTextContent()).items.map(item => item.str).join(' ');
  } finally { await job.destroy(); }
}

test('keeps embedded text on compatible pages and lets the reader choose a flattened copy', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60000);
  const { panel, picker, unexpected } = await open(page, baseURL);
  const keep = panel.getByRole('checkbox', { name: /Keep text and vectors/ });
  await expect(keep).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: /Use JPEG/ })).not.toBeChecked();
  await expect(panel.getByRole('checkbox', { name: /Add searchable/ })).not.toBeChecked();
  const sample = 'public/latex/sample.pdf';
  await picker.setInputFiles(file('private-record.pdf', await readFile(sample)));
  await button(panel, 'Create PDF/A-2b').click();
  const path = evidence.outputPath('original-text.pdf');
  const pdf = await save(page, panel, path);
  const resources = pdf.getPage(0).node.Resources();
  expect(resources.has(key('Font'))).toBe(true);
  expect(resources.has(key('XObject'))).toBe(false);
  expect(await textAt(path, 1)).toBe(await textAt(sample, 1));
  await expect(panel).toContainText('Pages with original text 1 · Images 0 · OCR 0');
  await keep.uncheck();
  await expect(button(panel, 'Download PDF/A-2b')).toHaveCount(0);
  await button(panel, 'Create PDF/A-2b').click();
  const flat = await save(page, panel, evidence.outputPath('image-only.pdf'));
  expect(flat.getPage(0).node.Resources().has(key('Font'))).toBe(false);
  await expect(panel).toContainText('Pages with original text 0 · Images 1 · OCR 0');
  await expect(panel).toContainText('Pages without searchable text · 1');
  await button(panel, 'Set up OCR for these pages').click();
  await expect(panel.getByRole('checkbox', { name: /Add searchable/ })).toBeChecked();
  await expect(panel.getByRole('combobox', { name: 'Recognition language' })).toBeFocused();
  await expect(button(panel, 'Create PDF/A-2b')).toBeVisible();
  expect(unexpected).toEqual([]);
});

test('preserves printable browser text and web links with opaque graphics and embedded identity fonts', async ({ page, baseURL }, evidence) => {
  test.setTimeout(60000);
  await page.setContent('<h1>Annual survey</h1><p>Results from Québec</p><a href="https://example.org/">See data</a>');
  const source = await page.pdf();
  const { panel, picker, unexpected } = await open(page, baseURL);
  await picker.setInputFiles(file('private-record.pdf', source));
  await button(panel, 'Create PDF/A-2b').click();
  const path = evidence.outputPath('printed.pdf');
  const pdf = await save(page, panel, path);
  await expect(panel).toContainText('Pages with original text 1 · Images 0 · OCR 0');
  expect(await textAt(path, 1)).toContain('Québec');
  const annotation = pdf.getPage(0).node.Annots().lookup(0);
  expect(annotation.lookup(key('A')).get(key('URI')).decodeText()).toBe('https://example.org/');
  expect(unexpected).toEqual([]);
});

test('adds local OCR and JPEG only on flattened pages of a mixed archive', async ({ page, baseURL }, evidence) => {
  test.setTimeout(90000);
  const { panel, picker, unexpected } = await open(page, baseURL);
  const sample = 'public/latex/sample.pdf';
  const source = await PDFDocument.load(await readFile(sample));
  // Standard Helvetica has no embedded font, so page two must be flattened.
  source.addPage([420, 340]).drawText('Receipt 386.45', { x: 60, y: 200, size: 25 });
  await picker.setInputFiles(file('private-record.pdf', await source.save()));
  await panel.getByRole('checkbox', { name: /Use JPEG/ }).check();
  await button(panel, 'Create PDF/A-2b').click();
  await expect(panel).toContainText('Pages without searchable text · 2', { timeout: 30000 });
  await button(panel, 'Set up OCR for these pages').click();
  await button(panel, 'Create PDF/A-2b').click();
  const path = evidence.outputPath('mixed.pdf');
  const pdf = await save(page, panel, path);
  expect(await textAt(path, 1)).toBe(await textAt(sample, 1));
  const image = pdf.getPage(1).node.Resources().lookup(key('XObject')).lookup(key('Im'));
  expect(String(image.dict.get(key('Filter')))).toBe('/DCTDecode');
  expect(await textAt(path, 2)).toMatch(/Receipt\s+386\.45/u);
  await expect(panel).toContainText('Pages with original text 1 · Images 1 · OCR 1');
  await expect(panel).not.toContainText('Pages without searchable text');
  expect(unexpected).toEqual([]);
});

test.describe('phone archive controls', () => {
  test.use({ viewport: { width: 360, height: 790 }, hasTouch: true, isMobile: true });

  test('recovers from protected and oversized pages, cancels work and downloads a new copy', async ({ page, baseURL }, evidence) => {
    test.setTimeout(60000);
    const { panel, picker, unexpected } = await open(page, baseURL);
    const create = button(panel, 'Create PDF/A-2b');
    const download = button(panel, 'Download PDF/A-2b');
    await picker.setInputFiles('tests/pdf-password-fixture.pdf');
    await create.click();
    await expect(panel.getByRole('alert')).toContainText('protected', { timeout: 20000 });
    await expect(download).toHaveCount(0);
    const oversized = await PDFDocument.create();
    oversized.addPage([3000, 3000]);
    await picker.setInputFiles(file('map.pdf', await oversized.save()));
    await create.click();
    await expect(panel.getByRole('alert')).toContainText('too large');
    await expect(download).toHaveCount(0);

    const long = await PDFDocument.create();
    for (let index = 1; index <= 30; index++) long.addPage([612, 792]).drawText('Ledger ' + index, { x: 72, y: 640 });
    await picker.setInputFiles(file('A long record for the December engineering review.pdf', await long.save()));
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await create.click();
    await expect(panel.getByRole('progressbar', { name: /Page \d+ of 30/u })).toBeVisible();
    await button(panel, 'Cancel').tap();
    await expect(create).toBeVisible();
    await expect(download).toHaveCount(0);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await button(panel, 'Remove file').tap();
    await expect(button(panel, 'Choose a PDF')).toBeVisible();

    await picker.setInputFiles(file('private-record.pdf', await bookmarkUserUnitPdf()));
    await button(panel, '150 dpi').tap();
    await create.tap();
    const pdf = await save(page, panel, evidence.outputPath('mobile-copy.pdf'));
    expect(pdf.getPageCount()).toBe(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: evidence.outputPath('mobile-copy.png'), animations: 'disabled' });
    expect(unexpected).toEqual([]);
  });
});
