import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { stringCell } from '../../src/spreadsheet/cells.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';
import { combineFixture } from '../pdf-combine-fixture.mjs';
import { cameraPhoto } from './photo-fixture.js';

const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const button = (root, name) => root.getByRole('button', { name, exact: true });
const intake = (page) => page.getByRole('dialog', { name: 'Merge PDFs', exact: true });
const review = (page) => page.getByRole('dialog', { name: 'Review combined PDF', exact: true });
const source = (dialog, name) => button(dialog, 'Review source ' + name);
const input = (name, bytes, mimeType) => ({ name, mimeType, buffer: Buffer.from(bytes) });
const bookWorkers = (page) => page.workers().filter((worker) => /\/book\.worker[-.]/u.test(new URL(worker.url()).pathname));

async function registerWorkbook() {
  const rows = [['Outside selected rows'], [], ['Outside column', 'Account', 'Location', 'Total', 'Result', 'Also outside']].map((row) => row.map(stringCell));
  for (let index = 0; index < 27; index++) rows.push([
    stringCell('EXCLUDED-COLUMN'), stringCell(String(41 + index).padStart(5, '0')),
    stringCell(index === 0 ? '北区巡检' : 'District ' + (index + 1)), { type: 'n', raw: '12.5' },
    index === 1 ? null : { type: 'n', raw: '11' }, stringCell('EXCLUDED-RIGHT'),
  ]);
  rows.push([stringCell('EXCLUDED-ROW')]);
  const { blob } = await makeExcel({ name: 'Register.xlsx', sheets: [
    { sheetName: 'Cover', rows: [[stringCell('EXCLUDED-SHEET')]], width: 1 },
    { sheetName: 'Districts', rows, width: 6, layout: { header: true } },
    { sheetName: 'Private', rows: [[stringCell('EXCLUDED-HIDDEN')]], width: 1 },
  ] });
  const reader = new ZipReader(new BlobReader(blob));
  const writer = new ZipWriter(new BlobWriter(blob.type));
  try {
    for (const entry of await reader.getEntries()) {
      let content = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/workbook.xml') content = content.replace('name="Private"', 'name="Private" state="hidden"');
      if (entry.filename === 'xl/styles.xml') content = content.replace('<cellXfs count="5">', '<cellXfs count="6">')
        .replace('</cellXfs>', '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>');
      if (entry.filename === 'xl/worksheets/sheet2.xml') content = content.replace(/(<c r="D4")(?: s="\d+")?/u, '$1 s="5"')
        .replace(/(<c r="E4"[^>]*>)<v>11<\/v>/u, '$1<f>9+2</f><v>11</v>');
      await writer.add(entry.filename, new TextReader(content));
    }
    return new Uint8Array(await (await writer.close()).arrayBuffer());
  } finally { await reader.close(); }
}

async function downloadedPdf(page, evidence) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(review(page), 'Download combined PDF').click()]);
  if (process.env.STRATA_SAVE_EVIDENCE) await download.saveAs(evidence.outputPath('worksheet-packet.pdf'));
  return readFile(await download.path());
}

test('reviews a chosen Excel range and puts its searchable print pages between PDF pages and a photo', async ({ page }, evidence) => {
  await page.goto('./?lang=en');
  const origin = new URL(page.url()).origin, other = [];
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) other.push(request.url());
  });
  const [pdf, book, photo] = await Promise.all([combineFixture('Checklist'), registerWorkbook(), cameraPhoto(page)]);
  await page.getByLabel('Choose a local file').setInputFiles([
    input('Checklist.pdf', pdf, 'application/pdf'), input('Register.xlsx', book, xlsx), input('Receipt.png', photo, 'image/png'),
  ]);
  const dialog = intake(page);
  await expect(source(dialog, 'Checklist.pdf')).toContainText('3 of 3 selected');
  await expect(source(dialog, 'Receipt.png')).toContainText('Photo · 1 page');
  await expect(button(dialog, 'Review combined PDF')).toBeDisabled();
  expect(bookWorkers(page)).toHaveLength(0);
  await source(dialog, 'Register.xlsx').click();
  await dialog.getByRole('combobox', { name: 'Worksheet', exact: true }).selectOption({ label: 'Districts' });
  await expect(dialog.getByRole('option', { name: 'Private', exact: true })).toHaveCount(0);
  const field = dialog.getByLabel('Cell range', { exact: true });
  await field.fill('B3:E39');
  await expect(dialog.getByText('Choose cells within this worksheet.')).toBeVisible();
  await field.fill('B3:E29');
  await expect(dialog.getByRole('cell', { name: '12.50', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: '北区巡检', exact: true })).toBeVisible();
  await dialog.getByLabel('Worksheet orientation').selectOption('landscape');
  await button(dialog, 'Preview worksheet pages').click();
  const preview = dialog.getByRole('region', { name: 'Worksheet print preview' });
  await expect(preview.getByAltText('Created PDF page 1')).toBeVisible();
  await expect(preview).toBeFocused();
  await button(preview, 'Next created page').click();
  await expect(preview.getByAltText('Created PDF page 2')).toBeVisible();
  await dialog.getByLabel('Worksheet placement').selectOption({ label: 'Before a page of Checklist.pdf' });
  await dialog.getByLabel('Before source page').fill('2');
  await expect(dialog.locator('.page-import-assembly-order li')).toHaveText([
    'Page 1Checklist.pdf', 'Pages 2–3Register.xlsxDistricts · B3:E29', 'Pages 4–5Checklist.pdf', 'Page 6Receipt.png',
  ]);
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(evidence.outputPath('worksheet-source.xlsx'), book);
    await writeFile(evidence.outputPath('worksheet-checklist.pdf'), pdf);
    await page.screenshot({ path: evidence.outputPath('worksheet-source-review.png') });
  }
  await button(dialog, 'Review combined PDF').click();
  await expect(review(page).getByText('6 pages from 3 files')).toBeVisible();
  await expect.poll(() => bookWorkers(page).length).toBe(0);
  await button(review(page), 'Next created page').click();
  await expect(review(page).getByText('Register.xlsx · Districts · B3:E29 · Print page 1')).toBeVisible();
  const bytes = await downloadedPdf(page, evidence);
  const task = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
  try {
    const opened = await task.promise;
    expect(await opened.getPageLabels()).toEqual(['A-1', '2', '3', 'A-2', 'A-3', '6']);
    for (const [number, expected] of [[2, ['Account', '00041', '00057', '北区巡检', '12.50', '11']], [3, ['Account', '00058', '00066']]]) {
      const text = (await (await opened.getPage(number)).getTextContent()).items.map((item) => item.str).join(' ');
      for (const value of expected) expect(text).toContain(value);
      expect(text).not.toMatch(/EXCLUDED|00067/);
    }
  } finally { await task.destroy(); }
  const native = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(native.getPage(1).getSize()).toEqual({ width: 842, height: 595 });
  expect(native.getPage(2).getSize()).toEqual({ width: 842, height: 595 });
  expect(native.getForm().getTextField('Record ID').getText()).toBe('00041');
  const link = native.getPage(0).node.Annots().asArray().map((ref) => native.context.lookup(ref))
    .find((annot) => annot.get(PDFName.of('Subtype')) === PDFName.of('Link'));
  const destination = link.lookup(PDFName.of('Dest'));
  expect(destination.get(0).objectNumber).toBe(native.getPage(4).ref.objectNumber);
  await button(review(page), 'Back to files').click();
  await expect(field).toHaveValue('B3:E29');
  await expect(dialog.getByLabel('Before source page')).toHaveValue('2');
  await expect(preview.getByAltText('Created PDF page 1')).toBeVisible();
  await field.fill('B3:E5');
  await expect(preview).toHaveCount(0);
  await expect(button(dialog, 'Review combined PDF')).toBeDisabled();
  await button(dialog, 'Cancel').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(other).toEqual([]);
});

for (const { locale, direction, picker, dialogName, orientation, landscape, repeat, range, bounds, action, region } of [
  { locale: 'pt-br', direction: 'ltr', picker: 'Escolher arquivos para mesclar', dialogName: 'Mesclar PDFs',
    orientation: 'Orientação de impressão da planilha', landscape: 'Paisagem', repeat: 'Repetir a primeira linha em cada página',
    range: 'Intervalo de células', bounds: 'Escolha células dentro desta planilha.',
    action: 'Ver páginas de impressão da planilha', region: 'Prévia de impressão da planilha' },
  { locale: 'ar', direction: 'rtl', picker: 'اختر الملفات المراد دمجها', dialogName: 'دمج ملفات PDF',
    orientation: 'اتجاه طباعة ورقة العمل', landscape: 'أفقي', repeat: 'تكرار الصف الأول في كل صفحة',
    range: 'نطاق الخلايا', bounds: 'اختر خلايا ضمن ورقة العمل هذه.',
    action: 'معاينة صفحات طباعة ورقة العمل', region: 'معاينة طباعة ورقة العمل' },
]) {
  test(`uses the ${locale} worksheet print preview action and focuses the localized region`, async ({ page }) => {
    await page.goto(`./merge-pdf-${locale}.html`);
    await page.getByLabel(picker, { exact: true }).setInputFiles([
      input('Cover.pdf', await combineFixture('Print preview'), 'application/pdf'),
      input('Accounts.csv', 'Account,Total\n00041,12\n', 'text/csv'),
    ]);
    await expect(page.locator('html')).toHaveAttribute('dir', direction);
    const dialog = page.getByRole('dialog', { name: dialogName, exact: true });
    await dialog.locator('button[aria-pressed]').filter({ hasText: 'Accounts.csv' }).click();
    await expect(dialog.getByRole('cell', { name: '00041', exact: true })).toBeVisible();
    await dialog.getByRole('combobox', { name: orientation, exact: true }).selectOption({ label: landscape });
    await dialog.getByRole('checkbox', { name: repeat, exact: true }).uncheck();
    const cellRange = dialog.getByRole('textbox', { name: range, exact: true });
    await cellRange.fill('A1:B20');
    await expect(dialog.getByRole('status').filter({ hasText: bounds })).toBeVisible();
    await expect(button(dialog, action)).toBeDisabled();
    await cellRange.fill('A1:B2');
    await button(dialog, action).click();
    const preview = dialog.getByRole('region', { name: region, exact: true });
    await expect(preview.locator('img').first()).toBeVisible();
    await expect(preview).toBeFocused();
  });
}

test('caps a wide worksheet at the PDF cell limit before requesting a preview', async ({ page }) => {
  await page.goto('./?lang=en');
  const row = Array.from({ length: 24 }, (_, column) => 'Column ' + column).join(',') + '\n';
  await page.getByLabel('Choose a local file').setInputFiles([
    input('Checklist.pdf', await combineFixture('Checklist'), 'application/pdf'),
    input('Wide.csv', row.repeat(501), 'text/csv'),
  ]);
  const dialog = intake(page);
  await source(dialog, 'Wide.csv').click();
  const field = dialog.getByLabel('Cell range', { exact: true });
  const preview = button(dialog, 'Preview worksheet pages');
  await expect(field).toHaveValue('A1:X500');
  await expect(preview).toBeEnabled();
  await field.fill('A1:X501');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText(/12,000 cells/u)).toBeVisible();
  await expect(preview).toBeDisabled();
  await field.fill('A2:X501');
  await expect(preview).toBeEnabled();
});

test('pastes a large worksheet, seeks its last rows on mobile, and retries a canceled print preview', async ({ browser, baseURL }, evidence) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.pauseWorksheet = true;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          this.workbook = /\/book\.worker[-.]/u.test(new URL(url, location.href).pathname);
        }
        postMessage(message, ...args) {
          if (this.workbook && window.pauseWorksheet && message?.action === 'convert') { window.worksheetPaused = true; return; }
          super.postMessage(message, ...args);
        }
      };
    });
    await page.goto('./?lang=en');
    const rows = (function* () {
      for (let index = 1; index <= 25_000; index++) yield [stringCell('Row ' + index), stringCell(String(index).padStart(7, '0'))];
    })();
    const { blob } = await makeExcel({ name: 'Register tail.xlsx', sheetName: 'Stock', width: 2, rows });
    await button(page, 'Merge PDFs').tap();
    const dialog = intake(page);
    await dialog.getByLabel('Add files').setInputFiles(input('Checklist.pdf', await combineFixture('Checklist'), 'application/pdf'));
    await dialog.evaluate((element, { base64, type }) => {
      const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
      event.clipboardData.items.add(new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], 'Register tail.xlsx', { type }));
      element.dispatchEvent(event);
    }, { base64: Buffer.from(await blob.arrayBuffer()).toString('base64'), type: xlsx });
    await source(dialog, 'Register tail.xlsx').tap();
    await expect(dialog.getByText(/25,000 rows × 2 columns/u)).toBeVisible();
    const field = dialog.getByLabel('Cell range', { exact: true });
    await field.fill('A1:B25000');
    await expect(dialog.getByText('Up to 1,000 rows, 24 columns, and 12,000 cells. Wide tables continue on more pages.')).toBeVisible();
    await field.fill('A24994:B25000');
    await dialog.getByLabel('Repeat first row on each page').uncheck();
    await expect(dialog.getByRole('cell', { name: '0024994', exact: true })).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    const start = button(dialog, 'Preview worksheet pages');
    await start.tap();
    await expect.poll(() => page.evaluate(() => window.worksheetPaused === true)).toBe(true);
    const [worker] = bookWorkers(page);
    expect(worker).toBeTruthy();
    const ended = worker.waitForEvent('close');
    await button(dialog, 'Stop preparing worksheet').tap();
    await ended;
    await expect(field).toHaveValue('A24994:B25000');
    await expect(dialog.getByLabel('Repeat first row on each page')).not.toBeChecked();
    await page.evaluate(() => { window.pauseWorksheet = false; });
    await start.tap();
    await expect(dialog.getByRole('region', { name: 'Worksheet print preview' }).getByAltText('Created PDF page 1')).toBeVisible();
    if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('worksheet-mobile-review.png') });
    await button(dialog, 'Review combined PDF').tap();
    await expect(review(page).getByText('4 pages from 2 files')).toBeVisible();
    const bytes = await downloadedPdf(page, evidence);
    const parsed = getDocument({ data: Uint8Array.from(bytes), verbosity: 0 });
    try {
      const last = await (await parsed.promise).getPage(4);
      const text = (await last.getTextContent()).items.map((item) => item.str).join(' ');
      expect(text).toContain('0024994');
      expect(text).toContain('0025000');
      expect(text).not.toContain('0024993');
    } finally { await parsed.destroy(); }
    await button(review(page), 'Close dialog').tap();
    await expect.poll(() => page.workers().length).toBe(0);
  } finally { await context.close(); }
});
