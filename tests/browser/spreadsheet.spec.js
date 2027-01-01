import { expectCandidateKeys } from './composition-keys.js';
import { readerPdfTool } from './pdf-reader-tool.js';
import { delayClipboardPermission } from '../fixtures/clipboard-permission.mjs';
import { shadedInvoicePdf } from '../pdf-table-fixture.mjs';
import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { excelRangePdfSectionId } from '../../src/app/tool-pages.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';
import { worksheetCellClipboardType } from '../../src/spreadsheet/worksheet-clipboard.js';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const text = (raw) => ({ type: 's', raw });
const number = (raw) => ({ type: 'n', raw });
const cell = (page, address) => page.locator('[data-cell="' + address + '"]');
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function open(page, name, buffer, mimeType = mime, lang = 'en') {
  await page.goto('./?lang=' + lang);
  await page.getByLabel(lang === 'en' ? 'Choose a local file' : '选择本地文件').setInputFiles({ name, mimeType, buffer });
  await expect(cell(page, 'A1')).toBeVisible();
}

test('counts single rows and columns independently on imported sheets', async ({ page }) => {
  for (const [csv, size] of [
    ['"Port, OR",A;B;C', '1 row · 2 columns'],
    ['Port\r\nSalem', '2 rows · 1 column'],
    ['Port', '1 row · 1 column'],
  ]) {
    await open(page, 'locations.csv', Buffer.from(csv + '\r\n'), 'text/csv');
    await expect(page.locator('.sheet-status')).toContainText(size);
  }
});

async function download(page, name) {
  const [event] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return { name: event.suggestedFilename(), buffer: await readFile(await event.path()) };
}

async function confirmDiscard(page) {
  const prompt = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await button(prompt, 'Discard changes').click();
}

async function worksheetWithHiddenColumns(allHidden = false) {
  const { utils, write } = await import('xlsx');
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([
    ['Specimen', 'Hidden note', null, 'Reading', 'Hidden tail'],
    ['0007', 'INTERNAL-LIME', 'West', 7.25, 'PRIVATE-TAIL-1'],
    ['0540', 'INTERNAL-ROW', 'East', 95, 'PRIVATE-TAIL-2'],
    ['0012', 'INTERNAL-IRIS', 'South', 12.5, 'PRIVATE-TAIL-3'],
  ]);
  sheet['!cols'] = Array.from({ length: 5 }, (_, index) => ({ hidden: allHidden || index === 1 || index === 4 }));
  sheet['!rows'] = [{}, {}, { hidden: true }];
  utils.book_append_sheet(book, sheet, 'Specimens');
  return write(book, { bookType: 'xlsx', type: 'buffer', cellStyles: true });
}

for (const format of ['csv', 'xlsx']) test(`finds and filters canonical Unicode text in a German ${format.toUpperCase()} worksheet`, async ({ page }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/de.json', import.meta.url), 'utf8'));
  const composed = 'Café';
  const decomposed = 'Cafe\u0301';
  const rows = [[composed, 'A-01'], [decomposed, 'A-02'], ['Cafe', 'A-03'], ['Ｃａｆé', 'A-04'], ['Straße', 'A-05'], ['ΑΘΗΝΑΣ', 'A-06']];
  const excel = format === 'xlsx';
  let buffer = Buffer.from(rows.map(row => row.join(',')).join('\n'));
  if (excel) {
    const { blob } = await makeExcel({ sheetName: 'Labels', width: 2, rows: rows.map(row => row.map(text)) });
    buffer = Buffer.from(await blob.arrayBuffer());
  }
  await page.goto(excel ? './excel-viewer-de.html' : './csv-viewer-de.html');
  await page.getByLabel(messages[excel ? 'Choose Excel file' : 'Choose CSV or TSV file'], { exact: true })
    .setInputFiles({ name: `labels.${format}`, mimeType: excel ? mime : 'text/csv', buffer });
  await expect(cell(page, 'A1')).toHaveText(composed);

  const search = page.getByRole('searchbox', { name: messages['Find in this sheet'], exact: true });
  for (const [query, address, original] of [['STRASSE', 'A5', 'Straße'], ['Σ', 'A6', 'ΑΘΗΝΑΣ']]) {
    await search.fill(query);
    await search.press('Enter');
    await expect(cell(page, address)).toHaveAttribute('aria-selected', 'true');
    await expect(cell(page, address)).toHaveText(original);
  }
  await search.fill('CAFE\u0301');
  await search.press('Enter');
  await expect(cell(page, 'A1')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('1 / 2', { exact: true })).toBeVisible();
  await button(page, messages['Next match']).click();
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'A2')).toHaveText(decomposed);

  await button(page, messages.Filter).click();
  const filter = page.getByRole('dialog', { name: messages['Filter worksheet'], exact: true });
  await filter.getByLabel(messages.Condition).selectOption('equals');
  await filter.getByLabel(messages['Match value'], { exact: true }).fill('CAFÉ');
  await button(filter, messages['Apply filter']).click();
  await expect(cell(page, 'A1')).toHaveText(composed);
  await expect(cell(page, 'A2')).toHaveText(decomposed);
  await expect(cell(page, 'A3')).toHaveCount(0);
  await expect(cell(page, 'A4')).toHaveCount(0);

  await button(page, messages['Export table']).click();
  const dialog = page.getByRole('dialog', { name: messages['Export table'], exact: true });
  await dialog.getByLabel(messages['Output format']).selectOption('csv');
  const output = await download(page, messages['Download export']);
  expect(output.buffer.toString('utf8')).toBe(`\uFEFF${composed},A-01\r\n${decomposed},A-02\r\n`);
  const notice = messages['Download requested for {name}. Check your browser downloads.'];
  await expect(page.locator('.toast[role="status"]')).toHaveText(notice.replace('{name}', output.name));
});

async function startCandidateEdit(page) {
  await open(page, 'survey.csv', Buffer.from('Location,Code\nPier,02\nHarbor,03\n'), 'text/csv');
  await cell(page, 'A2').click();
  const grid = page.getByRole('grid');
  await expect(grid).toBeFocused();
  return grid;
}

async function startComposition(page) {
  const grid = await startCandidateEdit(page);
  await expectCandidateKeys(grid, { key: 'Process' });
  const field = page.getByRole('textbox', { name: 'Edit cell A2', exact: true });
  await expect(field).toBeFocused();
  return { grid, field };
}

for (const key of ['Enter', 'Escape']) test(`keeps the worksheet draft through the input method's final ${key}`, { tag: '@input-compat' }, async ({ page }) => {
  const { grid, field } = await startComposition(page);
  await field.fill('北港');
  await expectCandidateKeys(field, { key });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('北港');
  await field.press(key);
  await expect(field).toHaveCount(0);
  await expect(cell(page, 'A2')).toHaveText(key === 'Enter' ? '北港' : 'Pier');
  await expect(grid).toBeFocused();
  await expectCandidateKeys(grid, { key: 'Process' });
  await field.press('Enter');
  await expect(grid).toBeFocused();
  await expect(cell(page, 'A2')).toHaveText(key === 'Enter' ? '北港' : 'Pier');
});

test('protects a live worksheet composition when key events omit their IME flags', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Uses the Chromium input method protocol.');
  const { field } = await startComposition(page);
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'みなと', selectionStart: 3, selectionEnd: 3 });
  await expect(field).toHaveValue('みなと');
  await field.dispatchEvent('keydown', { key: 'Escape' });
  await field.dispatchEvent('keydown', { key: 'Enter' });
  await expect(field).toHaveValue('みなと');
  await ime.send('Input.insertText', { text: '港' });
  await expect(field).toHaveValue('港');
  await field.press('Enter');
  await expect(cell(page, 'A2')).toHaveText('港');
  const copy = await download(page, 'Download copy');
  expect(copy.buffer.toString('utf8')).toContain('港,02');
});

test('preserves a worksheet cell when an input method cancels its first candidate', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Uses the Chromium input method protocol.');
  const { grid, field } = await startComposition(page);
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'みなと', selectionStart: 3, selectionEnd: 3 });
  await expect(field).toHaveValue('みなと');
  await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await cell(page, 'A3').click();
  await expect(cell(page, 'A3')).toHaveAttribute('aria-selected', 'true');
  await grid.press('Delete');
  await page.getByRole('textbox', { name: 'Edit cell A3', exact: true }).press('Enter');
  await expect(cell(page, 'A3')).toHaveText('');
  const copy = await download(page, 'Download copy');
  expect(copy.buffer.toString('utf8')).toContain('Pier,02\r\n,03');
});

test('keeps input method keys from moving, opening or clearing worksheet cells', { tag: '@input-compat' }, async ({ page }) => {
  const grid = await startCandidateEdit(page);
  await expectCandidateKeys(grid, { key: 'ArrowDown' }, { key: 'Enter' }, { key: 'F2' }, { key: 'Delete' });
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(grid).toBeFocused();
  await grid.press('ArrowDown');
  await expect(cell(page, 'A3')).toHaveAttribute('aria-selected', 'true');
  await grid.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Cell A3' })).toBeVisible();
});

test('keeps input method arrows from resizing worksheet columns', { tag: '@input-compat' }, async ({ page }) => {
  const grid = await startCandidateEdit(page);
  const divider = grid.getByRole('separator', { name: 'A', exact: true });
  await divider.focus();
  const width = Number(await divider.getAttribute('aria-valuenow'));
  await expectCandidateKeys(divider, { key: 'ArrowRight' });
  await expect(divider).toHaveAttribute('aria-valuenow', String(width));
  await divider.press('ArrowRight');
  await expect(divider).toHaveAttribute('aria-valuenow', String(width + 8));
});

test('moves between visible Excel matches without stopping on hidden cells or covered values', async ({ page }) => {
  const { utils, write } = await import('xlsx');
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([
    ['Station', 'Notes', 'Internal'], ['Site A', 'Site covered', 'Site hidden'],
    ['Site hidden row'], ['Site B'], ['Site C'],
  ]);
  sheet['!cols'] = [{}, {}, { hidden: true }];
  sheet['!rows'] = [{}, {}, { hidden: true }];
  sheet['!merges'] = [utils.decode_range('A2:B2')];
  utils.book_append_sheet(book, sheet, 'Stations');
  const buffer = write(book, { type: 'buffer', bookType: 'xlsx', cellStyles: true });
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'Survey.xlsx', mimeType: mime, buffer });
  await expect(cell(page, 'A2')).toHaveText('Site A');
  const search = page.getByRole('searchbox', { name: 'Find in this sheet', exact: true });
  await search.fill('Site');
  for (const [index, address] of ['A2', 'A4', 'A5', 'A2'].entries()) {
    await search.press('Enter');
    await expect(page.locator('.sheet-results').getByRole('status')).toHaveText(`${index % 3 + 1} / 3`);
    await expect(cell(page, address)).toHaveAttribute('aria-selected', 'true');
  }
});

for (const language of ['en', 'ja']) test(`keeps keyboard search and results on the current ${language} worksheet query`, async ({ page }) => {
  const messages = language === 'ja' ? JSON.parse(await readFile(new URL('../../src/app/locales/ja.json', import.meta.url), 'utf8')).messages : {};
  const label = (key) => messages[key] ?? key;
  const first = language === 'ja' ? '北港' : 'North harbour';
  const second = language === 'ja' ? '青い灯台' : 'Blue beacon';
  await page.goto(`./csv-viewer-${language}.html`);
  await page.getByLabel(label('Choose CSV or TSV file'), { exact: true }).setInputFiles({
    name: 'survey.csv', mimeType: 'text/csv', buffer: Buffer.from(`Place,Code\n${first},01\n${first},02\n${second},03\n${second},04\n`),
  });
  await expect(cell(page, 'A2')).toHaveText(first);
  const search = page.getByRole('searchbox', { name: label('Find in this sheet'), exact: true });
  const result = page.locator('.sheet-results').getByRole('status');
  await cell(page, 'A1').click();
  await page.keyboard.press('Control+f');
  await expect(search).toBeFocused();
  await search.fill(first);
  await page.keyboard.press('Enter');
  await expect(result).toHaveText('1 / 2');
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(search).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(result).toHaveText('2 / 2');
  await expect(cell(page, 'A3')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Shift+Enter');
  await expect(result).toHaveText('1 / 2');
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(search).toBeFocused();

  await search.fill(second);
  await expect(button(page, label('Next match'))).toHaveCount(0);
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(cell(page, 'A4')).toHaveAttribute('aria-selected', 'true');
  const next = button(page, label('Next match'));
  await next.click();
  await expect(cell(page, 'A5')).toHaveAttribute('aria-selected', 'true');
  await expect(next).toBeFocused();

  await cell(page, 'A5').click();
  await page.keyboard.press('x');
  const editor = page.getByRole('textbox', { name: label('Edit cell {cell}').replace('{cell}', 'A5'), exact: true });
  await editor.fill(language === 'ja' ? '補正済み' : 'Survey correction');
  await editor.press('Enter');
  await expect(editor).toHaveCount(0);
  await expect(button(page, label('Next match'))).toHaveCount(0);
  await page.keyboard.press('Control+f');
  await expect(search).toHaveValue(second);
  await page.keyboard.press('Enter');
  await expect(result).toHaveText('1 / 1');
  await expect(cell(page, 'A4')).toHaveAttribute('aria-selected', 'true');
  await button(page, label('Clear find results')).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
});

test.describe('table export when the browser declines saving', () => {
  test.use({ acceptDownloads: false });

  test('reports the table download request when saving is declined', async ({ page }) => {
    await open(page, 'labels.csv', Buffer.from('Site,Level\nNorth,3\n'), 'text/csv');
    await button(page, 'Export table').click();
    const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
    await dialog.getByLabel('Output format').selectOption('csv');
    const [output] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download export').click()]);
    expect(await output.failure()).not.toBeNull();
    await expect(page.locator('.toast[role="status"]')).toHaveText(
      `Download requested for ${output.suggestedFilename()}. Check your browser downloads.`);
    await expect(dialog).toBeHidden();
    await expect(button(page, 'Export table')).toBeFocused();
  });
});

test('carries the last second of leap day in a worksheet display and its CSV download', async ({ page }, proof) => {
  const { utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([['Time', 'Run'], [43889 + 86399.6 / 86400, 'R104'], [43889 + 86399.4 / 86400, 'R105']]);
  sheet.B2.z = '0;0;0;';
  sheet.B3.z = '0;0;0;"Archived"';
  sheet.A2.z = sheet.A3.z = 'yyyy-mm-dd hh:mm:ss;@';
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, 'Readings');
  workbook.Workbook = { WBProps: { date1904: true } };
  const input = write(workbook, { type: 'buffer', bookType: 'xlsx' });
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'Readings.xlsx', input);
  const labels = ['2024-03-01 00:00:00', '2024-02-29 23:59:59'];
  await expect(cell(page, 'A2')).toHaveText(labels[0]);
  await expect(cell(page, 'A3')).toHaveText(labels[1]);
  await expect(cell(page, 'B2')).toHaveText('');
  await expect(cell(page, 'B3')).toHaveText('Archived');
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  async function exportTimes(mode) {
    await button(page, 'Export table').click();
    await dialog.getByLabel('Output format').selectOption('csv');
    await dialog.getByLabel('Cell values').selectOption(mode);
    const { buffer } = await download(page, 'Download export');
    await expect(dialog).toBeHidden();
    return buffer;
  }
  const displayed = await exportTimes('display');
  expect(displayed.toString('utf8')).toBe('\uFEFFTime,Run\r\n' + labels[0] + ',\r\n' + labels[1] + ',Archived\r\n');
  const raw = await exportTimes('raw');
  expect(raw.toString('utf8')).toBe('\uFEFFTime,Run\r\n' + sheet.A2.v + ',R104\r\n' + sheet.A3.v + ',R105\r\n');
  await writeFile(proof.outputPath('readings.xlsx'), input);
  await writeFile(proof.outputPath('readings.csv'), displayed);
});

test('manual number conversion honours a header inside a selected CSV range', async ({ page }) => {
  const input = Buffer.from('Campaign,Metric\r\nYear,2026\r\nWest,12.50\r\nNorth,4\r\n');
  await open(page, 'sales.csv', input, 'text/csv');
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  for (const header of [true, false]) {
    await button(page, 'Export table').click();
    await dialog.getByLabel('Export scope').selectOption('range');
    await dialog.getByLabel('Range address').fill('A2:B4');
    await dialog.getByText('Convert selected columns to numbers', { exact: true }).click();
    await dialog.getByLabel('First row is a header').setChecked(header);
    await dialog.getByPlaceholder('B, D').fill('B');
    const preview = dialog.getByRole('list', { name: 'Preview' });
    await expect(preview).toContainText('B3');
    const shown = await preview.textContent();
    const { buffer } = await download(page, 'Download export');
    const { book } = await Workbook.open(new File([buffer], 'sales.xlsx'));
    expect(book.get(0, 1)).toEqual(header ? text('2026') : number('2026'));
    expect(book.get(1, 1)).toEqual(number('12.5'));
    expect(shown.includes('B2')).toBe(!header);
  }
  expect((await download(page, 'Download copy')).buffer).toEqual(input);
});

test('keeps keyboard focus in the numeric filter after a rejected threshold', async ({ page }) => {
  await open(page, 'Values.csv', Buffer.from('Value,Site\n12,Alpha\n27,Bravo\n'), 'text/csv');
  await button(page, 'Filter').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Condition', exact: true }).selectOption('above');
  const field = dialog.getByRole('textbox', { name: 'Match value' });
  await field.fill('20x');
  await field.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Choose a valid column and number');
  await expect(field).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(field).toHaveValue('20');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(cell(page, 'A2')).toHaveCount(0);
  await expect(cell(page, 'A3')).toHaveText('27');
});

async function holdWorksheetAction(page, action) {
  await page.addInitScript((blocked) => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      postMessage(message, ...args) {
        if (message?.action !== blocked) return super.postMessage(message, ...args);
        window.worksheetRequests = (window.worksheetRequests ?? 0) + 1;
        if (window.releaseQueries) return super.postMessage(message, ...args);
        window.finishSheetAction = (success) => {
          delete window.finishSheetAction;
          if (success) return super.postMessage(message, ...args);
          const error = { name: 'Error', message: 'Worksheet update rejected' };
          this.dispatchEvent(new MessageEvent('message', { data: { id: message.id, error } }));
        };
      }
    };
  }, action);
}

for (const action of ['locate', 'find', 'query']) test('preserves a newer cell address during worksheet ' + action, async ({ page }) => {
  await holdWorksheetAction(page, action);
  await open(page, 'Stations.csv', Buffer.from('Station,Code\nAlpha,01\nBravo,02\n'), 'text/csv');
  const address = page.getByRole('textbox', { name: 'Go to cell address' });
  const go = button(page, 'Go');
  const search = page.getByRole('searchbox', { name: 'Find in this sheet' });
  await cell(page, 'A1').click();
  if (action === 'locate') {
    await address.fill('A2');
    await address.press('Enter');
  } else if (action === 'find') {
    await search.fill('Alpha');
    await search.press('Enter');
  } else {
    await page.getByRole('checkbox', { name: 'First row is a header' }).click();
  }
  await expect(go).toBeDisabled();
  await address.fill('B3');
  await page.evaluate(() => window.finishSheetAction(true));
  await expect(go).toBeEnabled();
  await expect(address).toHaveValue('B3');
  await expect(address).toBeFocused();
  await page.keyboard.press('Enter');
  if (action === 'locate') {
    await expect(go).toBeDisabled();
    await page.evaluate(() => window.finishSheetAction(true));
  }
  await expect(cell(page, 'B3')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('grid')).toBeFocused();
});

test('keeps the search input focused when a previous address lookup completes', async ({ page }) => {
  await holdWorksheetAction(page, 'locate');
  await open(page, 'Sites.csv', Buffer.from('Site,Code\nAlpha,01\nBravo,02\n'), 'text/csv');
  const address = page.getByRole('textbox', { name: 'Go to cell address' });
  const search = page.getByRole('searchbox', { name: 'Find in this sheet' });
  await cell(page, 'A1').click();
  await address.fill('A2');
  await address.press('Enter');
  await expect(button(page, 'Go')).toBeDisabled();
  await search.fill('Br');
  await page.evaluate(() => window.finishSheetAction(true));
  await expect(button(page, 'Go')).toBeEnabled();
  await expect(search).toBeFocused();
  await page.keyboard.type('avo');
  await expect(search).toHaveValue('Bravo');
});

test('retains the next worksheet search and address typed while a tab opens', async ({ page }) => {
  const { utils, write } = await import('xlsx');
  const book = utils.book_new();
  for (const name of ['March', 'April']) {
    utils.book_append_sheet(book, utils.aoa_to_sheet([['Month', 'Number'], [name, 5]]), name);
  }
  await holdWorksheetAction(page, 'sheet');
  await open(page, 'Months.xlsx', write(book, { type: 'buffer', bookType: 'xlsx' }));
  const search = page.getByRole('searchbox', { name: 'Find in this sheet' });
  const address = page.getByRole('textbox', { name: 'Go to cell address' });
  const tabs = page.locator('.sheet-tabs');
  await search.fill('March');
  await button(tabs, 'April').click();
  await expect(button(page, 'Go')).toBeDisabled();
  await address.fill('B2');
  await search.fill('April');
  await page.evaluate(() => window.finishSheetAction(true));
  await expect(cell(page, 'A2')).toHaveText('April');
  await expect(address).toHaveValue('B2');
  await expect(search).toHaveValue('April');
  await page.keyboard.press('Enter');
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(address).toHaveValue('A2');
  await button(tabs, 'March').click();
  await expect(button(page, 'Go')).toBeDisabled();
  await page.evaluate(() => window.finishSheetAction(true));
  await expect(cell(page, 'A2')).toHaveText('March');
  await expect(search).toHaveValue('');
  await expect(address).toHaveValue('A1');

  // A fresh submission applies to the opening tab even if the text was already there.
  await search.fill('April');
  await button(tabs, 'April').click();
  await expect(button(page, 'Go')).toBeDisabled();
  await button(page, 'Find').click();
  await page.evaluate(() => window.finishSheetAction(true));
  await expect(cell(page, 'A2')).toHaveText('April');
  await expect(search).toHaveValue('April');
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
});

async function searchFilteredWorksheet(page, action) {
  await holdWorksheetAction(page, action);
  await open(page, 'Sites.csv', Buffer.from('Site,Code\nAlpha,01\nBravo,02\n'), 'text/csv');
  await button(page, 'Filter').click();
  await page.getByRole('textbox', { name: 'Match value' }).fill('Alpha');
  await button(page, 'Apply filter').click();
  if (action === 'query') {
    await page.waitForFunction(() => window.finishSheetAction !== undefined);
    await page.evaluate(() => window.finishSheetAction(true));
  }
  await expect(cell(page, 'A3')).toHaveCount(0);
  const search = page.getByRole('searchbox', { name: 'Find in this sheet' });
  await search.fill('Bravo');
  await search.press('Enter');
  await page.waitForFunction(() => window.finishSheetAction !== undefined);
  return search;
}

for (const failure of [false, true]) test(failure
  ? 'a failed worksheet lookup restores the filter before the next search'
  : 'a superseded worksheet search leaves the active filter intact', async ({ page }) => {
  const search = await searchFilteredWorksheet(page, failure ? 'locate' : 'query');
  if (failure) {
    // Succeed at locating the filtered-out row, fail the lookup after clearing.
    await page.evaluate(() => window.finishSheetAction(true));
    await page.waitForFunction(() => window.finishSheetAction !== undefined);
  } else await search.fill('Another query');
  await page.evaluate(success => { window.releaseQueries = true; window.finishSheetAction(success); }, !failure);
  await expect(button(page, 'Go')).toBeEnabled();
  if (failure) await expect(page.getByText('The worksheet could not be edited.')).toBeVisible();
  await expect(search).toHaveValue(failure ? 'Bravo' : 'Another query');
  await expect(button(page, 'Clear filter')).toBeVisible();
  await expect(cell(page, 'A2')).toHaveText('Alpha');
  await expect(cell(page, 'A3')).toHaveCount(0);
  await search.fill('Bravo');
  await search.press('Enter');
  await expect(cell(page, 'A3')).toHaveAttribute('aria-selected', 'true');
  await expect(button(page, 'Clear filter')).toHaveCount(0);
});

test('a rejected filter restore keeps the worksheet and Current view export in sync', async ({ page }) => {
  const search = await searchFilteredWorksheet(page, 'query');
  await search.fill('Another query');
  await page.evaluate(() => window.finishSheetAction(true));
  await page.waitForFunction(() => window.finishSheetAction !== undefined);
  await page.evaluate(() => window.finishSheetAction(false));
  await expect(button(page, 'Go')).toBeEnabled();
  await expect(page.getByText('The worksheet could not be edited.')).toBeVisible();
  await expect(search).toHaveValue('Another query');
  await expect(button(page, 'Clear filter')).toHaveCount(0);
  await expect(cell(page, 'A2')).toHaveText('Alpha');
  await expect(cell(page, 'A3')).toHaveText('Bravo');
  await button(page, 'Export table').click();
  const dialog = page.getByRole('dialog', { name: 'Export table' });
  await dialog.getByLabel('Output format').selectOption('csv');
  await expect(dialog.getByLabel('Export scope')).toHaveValue('view');
  const csv = (await download(page, 'Download export')).buffer.toString('utf8');
  expect(csv).toBe('\uFEFFSite,Code\r\nAlpha,01\r\nBravo,02\r\n');
});

test('a failed superseded worksheet lookup leaves the next search free of stale errors', async ({ page }) => {
  const search = await searchFilteredWorksheet(page, 'locate');
  await page.evaluate(() => window.finishSheetAction(true));
  await page.waitForFunction(() => window.finishSheetAction !== undefined);
  await search.fill('Alpha');
  await search.press('Enter');
  await page.evaluate(() => { window.releaseQueries = true; window.finishSheetAction(false); });
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(button(page, 'Clear filter')).toBeVisible();
  await expect(cell(page, 'A3')).toHaveCount(0);
  await expect(page.getByText('The worksheet could not be edited.')).toHaveCount(0);
});

for (const edited of [false, true]) test(edited
  ? 'editing a new search submitted during a slow find cancels it until the next submission'
  : 'a new search submitted during a slow find runs once with the latest text', async ({ page }) => {
  await holdWorksheetAction(page, 'find');
  await open(page, 'Sites.csv', Buffer.from('Site,Code\nAlpha,01\nBravo,02\nCharlie,03\n'), 'text/csv');
  const search = page.getByRole('searchbox', { name: 'Find in this sheet' });
  await search.fill('Alpha');
  await search.press('Enter');
  await expect(button(page, 'Go')).toBeDisabled();
  for (const word of ['Bravo', 'Charlie']) {
    await search.fill(word);
    await search.press('Enter');
  }
  const address = page.getByRole('textbox', { name: 'Go to cell address' });
  if (edited) await search.fill('Bravo');
  else await address.fill('B2');
  await page.evaluate(() => { window.releaseQueries = true; window.finishSheetAction(true); });
  await expect(button(page, 'Go')).toBeEnabled();
  if (edited) {
    await expect(search).toHaveValue('Bravo');
    expect(await page.evaluate(() => window.worksheetRequests)).toBe(1);
    await search.press('Enter');
  }
  await expect(cell(page, edited ? 'A3' : 'A4')).toHaveAttribute('aria-selected', 'true');
  await expect(edited ? search : address).toBeFocused();
  await expect(address).toHaveValue(edited ? 'A3' : 'B2');
  expect(await page.evaluate(() => window.worksheetRequests)).toBe(2);
});

for (const [action, inputLabel, submitLabel] of [
  ['query', 'Match value', 'Apply filter'],
  ['replace', 'Replace with', 'Replace in current view'],
  ['edit', 'Cell value', 'Apply cell edit'],
]) test('protects the worksheet draft while applying ' + action + ' and keeps it on failure', async ({ page }) => {
  await holdWorksheetAction(page, action);
  await open(page, 'Sites.csv', Buffer.from('Site,Code\nAlpha,01\nBravo,02\n'), 'text/csv');
  if (action === 'edit') await cell(page, 'A2').dblclick();
  else await button(page, action === 'query' ? 'Filter' : 'Replace').click();
  const dialog = page.getByRole('dialog');
  if (action === 'replace') await dialog.getByLabel('Find text', { exact: true }).fill('Alpha');
  const field = dialog.getByRole('textbox', { name: inputLabel, exact: true });
  const value = action === 'query' ? 'Alpha' : 'Delta';
  await field.fill(value);
  const submit = button(dialog, submitLabel);
  if (action === 'edit') await submit.click();
  else await field.press('Enter');
  await expect(submit).toBeDisabled();
  await expect(field).toBeDisabled();
  await expect(button(dialog, 'Cancel')).toBeDisabled();
  await expect(button(dialog, 'Close dialog')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.finishSheetAction(false));
  await expect(field).toBeEnabled();
  await expect(field).toHaveValue(value);
  if (action !== 'edit') await expect(field).toBeFocused();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await submit.click();
  await expect(submit).toBeDisabled();
  await page.evaluate(() => window.finishSheetAction(true));
  await expect(dialog).toBeHidden();
  await expect(cell(page, 'A2')).toHaveText(value);
  if (action === 'query') await expect(cell(page, 'A3')).toHaveCount(0);
});

test('shows the requested worksheet header while the worker is pending and restores the committed flag on failure',
  { tag: '@input-compat' }, async ({ page }) => {
    await holdWorksheetAction(page, 'query');
    const { blob } = await makeExcel({ width: 2, rows: [
      ['Site', 'Code'], ['Alpha', '01'], ['Bravo', '02'],
    ].map(row => row.map(text)) });
    await open(page, 'Register.xlsx', Buffer.from(await blob.arrayBuffer()));
    const toggle = page.getByRole('checkbox', { name: 'First row is a header' });
    const pinned = page.locator('.sheet-data-header');
    const exportButton = button(page, 'Export table');
    await expect(toggle).not.toBeChecked();
    let committed = false;
    for (const success of [false, true, false, true]) {
      await toggle.click();
      await expect(toggle).toBeDisabled();
      await expect(exportButton).toBeDisabled();
      await expect(toggle).toBeChecked({ checked: !committed });
      await expect(pinned).toHaveCount(Number(committed));
      await page.evaluate((accept) => window.finishSheetAction(accept), success);
      if (success) committed = !committed;
      await expect(toggle).toBeEnabled();
      await expect(exportButton).toBeEnabled();
      await expect(toggle).toBeChecked({ checked: committed });
      await expect(pinned).toHaveCount(Number(committed));
    }
  });

test('keeps a calendar date and its serial number in cleaned JSON Lines and PDF downloads', { tag: '@file-compat' }, async ({ page }) => {
  const { utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([['Reading'], [45351], [45351], [45351]]);
  sheet.A2.z = sheet.A4.z = 'yyyy-mm-dd';
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, 'Readings');
  await open(page, 'readings.xlsx', write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  await page.getByRole('checkbox', { name: 'First row is a header' }).check();
  async function clean(format) {
    await button(page, 'Export table').click();
    const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
    await dialog.getByLabel('Output format').selectOption(format);
    await dialog.getByText('Clean exported data', { exact: true }).click();
    await dialog.getByLabel('Remove duplicate rows').check();
    return (await download(page, 'Download export')).buffer;
  }
  const lines = (await clean('jsonl')).toString('utf8').trim().split('\n').map(JSON.parse);
  expect(lines).toEqual([{ Reading: '2024-02-29' }, { Reading: 45351 }]);
  const loading = getDocument({ data: new Uint8Array(await clean('pdf')), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    expect(items.map(item => item.str).join(' ').match(/2024-02-29|45351/gu)).toEqual(['2024-02-29', '45351']);
  } finally { await loading.destroy(); }
});

test('keeps distinct worksheet timestamps in a JSON Lines download under a date mask', async ({ page }) => {
  const { utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([['Reading'], [45351.25], [45351.5]]);
  sheet.A2.z = sheet.A3.z = 'yyyy-mm-dd';
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, 'Readings');
  await open(page, 'readings.xlsx', write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  for (const address of ['A2', 'A3']) await expect(cell(page, address)).toHaveText('2024-02-29');
  await page.getByRole('checkbox', { name: 'First row is a header' }).check();
  await button(page, 'Export table').click();
  await page.getByLabel('Output format').selectOption('jsonl');
  const { buffer } = await download(page, 'Download export');
  const rows = buffer.toString('utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(rows).toEqual([{ Reading: '2024-02-29T06:00:00' }, { Reading: '2024-02-29T12:00:00' }]);
});

test('exports only visible Excel columns from Current view and keeps physical scopes', async ({ page }, proof) => {
  test.setTimeout(65_000);
  const input = await worksheetWithHiddenColumns();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'Specimens.xlsx', mimeType: mime, buffer: input });
  await expect(cell(page, 'A2')).toHaveText('0007');
  await expect(cell(page, 'C4')).toHaveText('South');
  await expect(cell(page, 'D2')).toHaveText('7.25');
  for (const hidden of ['B2', 'E2', 'A3']) await expect(cell(page, hidden)).toHaveCount(0);
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });

  async function exportTable(format, { scope = 'view', range, name = 'view' } = {}) {
    await button(page, 'Export table').click();
    await dialog.getByLabel('Output format').selectOption(format);
    await dialog.getByLabel('Export scope').selectOption(scope);
    if (range) await dialog.getByLabel('Range address').fill(range);
    if (format === 'json' || format === 'jsonl') await dialog.getByLabel('Use the first row as field names').check();
    if (format === 'pdf') await dialog.getByLabel('Repeat the first row as headers').check();
    const output = await download(page, 'Download export');
    await expect(dialog).toBeHidden();
    await writeFile(proof.outputPath(name + '.' + format), output.buffer);
    return output.buffer;
  }

  const view = [['Specimen', '', 'Reading'], ['0007', 'West', '7.25'], ['0012', 'South', '12.5']];
  for (const [format, separator] of [['csv', ','], ['tsv', '\t']]) {
    expect((await exportTable(format)).toString('utf8')).toBe('\uFEFF' + view.map((row) => row.join(separator) + '\r\n').join(''));
  }
  const { read, utils } = await import('xlsx');
  const workbook = read(await exportTable('xlsx'));
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  expect(utils.sheet_to_json(sheet, { header: 1, defval: null })).toEqual([
    ['Specimen', null, 'Reading'], ['0007', 'West', 7.25], ['0012', 'South', 12.5],
  ]);
  const expectedRecords = [{ Specimen: '0007', C: 'West', Reading: 7.25 }, { Specimen: '0012', C: 'South', Reading: 12.5 }];
  expect(JSON.parse((await exportTable('json')).toString('utf8'))).toEqual(expectedRecords);
  expect((await exportTable('jsonl')).toString('utf8').trim().split('\n').map(JSON.parse)).toEqual(expectedRecords);

  const loading = getDocument({ data: new Uint8Array(await exportTable('pdf')), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const text = items.map((item) => item.str).join(' ');
    for (const value of ['Specimen', 'Reading', '0007', 'West', '7.25', '0012', 'South', '12.5']) expect(text).toContain(value);
    expect(text).not.toMatch(/Hidden|INTERNAL|PRIVATE|0540/u);
  } finally { await loading.destroy(); }

  const entire = (await exportTable('csv', { scope: 'sheet', name: 'entire' })).toString('utf8');
  expect(entire).toContain('0540,INTERNAL-ROW,East,95,PRIVATE-TAIL-2');
  const physical = await exportTable('csv', { scope: 'range', range: 'B2:B4', name: 'explicit' });
  expect(physical.toString('utf8')).toBe('\uFEFFINTERNAL-LIME\r\nINTERNAL-ROW\r\nINTERNAL-IRIS\r\n');
  const original = (await download(page, 'Download copy')).buffer;
  expect(original).toEqual(input);
  await writeFile(proof.outputPath('source.xlsx'), input);
  await writeFile(proof.outputPath('original.xlsx'), original);
});

test('explains an all-hidden Excel Current view and permits an explicit range', async ({ page }, proof) => {
  const input = await worksheetWithHiddenColumns(true);
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/fr.json', import.meta.url), 'utf8'));
  await page.goto('./excel-viewer-fr.html');
  await page.getByLabel(messages['Choose Excel file'], { exact: true }).setInputFiles({ name: 'Tous masqués.xlsx', mimeType: mime, buffer: input });
  await button(page, messages['Export table']).click();
  const dialog = page.getByRole('dialog', { name: messages['Export table'], exact: true });
  await dialog.getByLabel(messages['Output format']).selectOption('csv');
  const scope = dialog.getByLabel(messages['Export scope']);
  await scope.selectOption('view');
  await button(dialog, messages['Download export']).click();
  const warning = messages['No columns are visible. Choose a different export scope.'];
  expect(warning).toBeTruthy();
  await expect(dialog.getByRole('alert')).toHaveText(warning);
  await scope.selectOption('range');
  await dialog.getByLabel(messages['Range address']).fill('B2:B2');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  const physical = await download(page, messages['Download export']);
  expect(physical.buffer.toString('utf8')).toBe('\uFEFFINTERNAL-LIME\r\n');
  await writeFile(proof.outputPath('explicit-all-hidden.csv'), physical.buffer);
  expect((await download(page, messages['Download copy'])).buffer).toEqual(input);
});

test('reopens converted currency and very small percentages without dropping cents or showing broken exponents', async ({ page }, proof) => {
  await page.goto('./csv-to-excel-en.html');
  const buffer = Buffer.from('Item,Amount,Rate\r\nA,$1.005,0.0000000000001%\r\nB,-$2.675,-0.0000001%\r\n');
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({ name: 'prices.csv', mimeType: 'text/csv', buffer });
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  await dialog.getByLabel('First row is a header').check();
  await expect(dialog.getByLabel('Type for column B')).toHaveValue('n');
  await expect(dialog.getByLabel('Type for column C')).toHaveValue('n');
  const copy = await download(page, 'Download export');
  await open(page, copy.name, copy.buffer);
  await expect(cell(page, 'B2')).toHaveText('$1.01');
  await expect(cell(page, 'B3')).toHaveText('-$2.68');
  await expect(cell(page, 'C2')).toHaveText('0.0000000000001%');
  await expect(cell(page, 'C3')).toHaveText('-0.0000001%');
  await button(page, 'Export table').click();
  await page.getByLabel('Output format').selectOption('pdf');
  const saved = await download(page, 'Download export');
  const loading = getDocument({ data: new Uint8Array(saved.buffer), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const text = items.map(item => item.str).join('').replaceAll(/\s/gu, '');
    for (const value of ['$1.01', '-$2.68', '0.0000000000001%', '-0.0000001%']) expect(text).toContain(value);
  } finally { await loading.destroy(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await writeFile(proof.outputPath('prices.xlsx'), copy.buffer);
    await writeFile(proof.outputPath('prices.pdf'), saved.buffer);
  }
});

test('converts a reviewed CSV to Excel dates and numbers with a narrow-screen text override', async ({ page }, proof) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('./csv-to-excel-en.html');
  const first = ['SO-000001', '2026-02-02', '客户1', '2', '3.70', '7.40', '0017', '1234567890123456789', '=1+1'];
  const rows = [['Order', 'Date', 'Customer', 'Quantity', 'Unit price', 'Total', 'Code', 'External id', 'Note'], first];
  for (let row = 2; row <= 1000; row++) {
    rows.push(['SO-' + String(row).padStart(6, '0'), '2026-03-04', '客户' + row,
      '3', '2.35', '7.05', '0042', '1234567890123456789', '@SUM()']);
  }
  const buffer = Buffer.from(rows.map(row => row.join(',')).join('\r\n'));
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({ name: 'orders-1000.csv', mimeType: 'text/csv', buffer });
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  await expect(dialog.getByLabel('First row is a header')).toBeChecked();
  await expect(dialog.getByLabel('Type for column B')).toHaveValue('d');
  await expect(dialog.getByLabel('Type for column D')).toHaveValue('n');
  await expect(dialog.getByLabel('Type for column E')).toHaveValue('n');
  await expect(dialog.getByLabel('Type for column F')).toHaveValue('n');
  await expect(dialog.getByLabel('Type for column G')).toHaveCount(0);
  await expect(dialog.getByText('Other columns stay as text.')).toBeVisible();
  const scope = dialog.getByLabel('Export scope');
  await scope.selectOption('range');
  await dialog.getByLabel('Range address').fill('A1:J1001');
  await expect(dialog.getByRole('alert')).toHaveText('The selected range is outside this worksheet.');
  await expect(button(dialog, 'Download export')).toBeDisabled();
  await scope.selectOption('view');
  await dialog.getByLabel('Type for column E').selectOption('s');
  expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  const copy = await download(page, 'Download export');
  expect(copy.name).toBe('orders-1000.xlsx');
  const { read } = await import('xlsx');
  const workbook = read(copy.buffer, { cellDates: true, cellNF: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  expect(sheet.B2.v.toISOString()).toBe('2026-02-02T00:00:00.000Z');
  expect(sheet.B2.z.toLowerCase()).toBe('yyyy-mm-dd');
  expect(sheet.D2).toMatchObject({ t: 'n', v: 2 });
  expect(sheet.F2).toMatchObject({ t: 'n', v: 7.4 });
  for (const [address, raw] of [['A2', first[0]], ['C2', first[2]], ['E2', first[4]], ['G2', first[6]], ['H2', first[7]], ['I2', first[8]]]) {
    expect(sheet[address]).toMatchObject({ t: 's', v: raw });
    expect(sheet[address].f).toBeUndefined();
  }
  expect(sheet['!ref']).toBe('A1:I1001');
  await writeFile(proof.outputPath(copy.name), copy.buffer);
  await expect(button(page, 'Export table')).toBeFocused();
  await page.getByLabel('Go to cell address').fill('H2');
  await button(page, 'Go').click();
  await expect(cell(page, 'H2')).toHaveAttribute('title', first[7]);
});

test('cleans exported Excel rows without dropping native dates or text', async ({ page }, proof) => {
  const day = '2026-12-11';
  const source = { type: 'd', raw: day };
  const heading = ['Date', 'Station ID', 'Status'];
  const { blob } = await makeExcel({ sheetName: 'Field audit', width: 3, rows: [
    heading.map(text),
    [source, text('00047'), text('Checked')],
    [text(day), text('00047'), text('Checked')],
    [source, text('00047'), text('Checked')],
    [source, text('00047'), text('Released')],
    [text(day), text('00048'), text('Checked')],
    [source, text('00048'), text('Checked')],
  ] });
  const bytes = Buffer.from(await blob.arrayBuffer());
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'Field audit.xlsx', mimeType: mime, buffer: bytes });
  await expect(cell(page, 'B7')).toHaveText('00048');

  async function exportClean(format) {
    await button(page, 'Export table').click();
    const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
    await dialog.getByLabel('Output format').selectOption(format);
    await dialog.getByLabel('Export scope').selectOption('range');
    await dialog.getByLabel('Range address').fill('A1:C7');
    if (format === 'csv') await dialog.getByLabel('Cell values').selectOption('raw');
    await dialog.getByText('Clean exported data', { exact: true }).click();
    await dialog.getByLabel('Remove duplicate rows').check();
    const saved = await download(page, 'Download export');
    await expect(dialog).toBeHidden();
    await writeFile(proof.outputPath('field-audit-clean.' + format), saved.buffer);
    return saved.buffer;
  }

  const { read, utils } = await import('xlsx');
  const cleaned = read(await exportClean('xlsx'), { cellDates: true });
  const sheet = cleaned.Sheets[cleaned.SheetNames[0]];
  // Dates in these worksheets have no time zone. Keep the UTC midnight
  // value returned by read() when converting the cells to JavaScript rows.
  const nativeDay = new Date(day + 'T00:00:00.000Z');
  expect(utils.sheet_to_json(sheet, { header: 1, raw: true, UTC: true })).toEqual([
    heading,
    [nativeDay, '00047', 'Checked'],
    [day, '00047', 'Checked'],
    [nativeDay, '00047', 'Released'],
    [day, '00048', 'Checked'],
    [nativeDay, '00048', 'Checked'],
  ]);
  const csv = await exportClean('csv');
  expect(csv.toString('utf8').replace(/^\uFEFF/u, '')).toBe([
    heading.join(','),
    day + ',00047,Checked',
    day + ',00047,Released',
    day + ',00048,Checked',
  ].join('\r\n') + '\r\n');
  expect((await download(page, 'Download copy')).buffer).toEqual(bytes);
});

test('cleans converted CSV duplicates after typing the selected Excel range', async ({ page }, proof) => {
  const rows = [
    ['Inspection preamble', '', '', ''],
    ['Station ID', 'Sample date', 'Recorded weight', 'State'],
    ['', '', '', ''],
    ['00047', '2026-11-30', '2.50', 'Checked'],
    ['00047', '2026/11/30', '2.5', 'Checked'],
    ['00047', '2026-11-30', '2.50', 'Checked'],
    ['00047', '2026-11-30', '3.0', 'Checked'],
    ['00048', '2026-12-01', '2.5', 'Checked'],
  ];
  const original = Buffer.from(rows.map((row) => row.join(',')).join('\r\n') + '\r\n');
  await page.goto('./csv-to-excel-en.html');
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({
    name: 'Inspection intake.csv', mimeType: 'text/csv', buffer: original,
  });
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  const { read, utils } = await import('xlsx');
  async function saveTyped(enabled, output) {
    const suggested = dialog.getByLabel('Suggest number and date types');
    await suggested.setChecked(enabled);
    await dialog.getByLabel('Export scope').selectOption('range');
    await dialog.getByLabel('Range address').fill('A2:D8');
    const header = dialog.getByLabel('First row is a header');
    if (enabled) {
      await header.check();
      await expect(dialog.getByLabel('Type for column B')).toHaveValue('d');
      await expect(dialog.getByLabel('Type for column C')).toHaveValue('n');
    }
    await dialog.getByText('Clean exported data', { exact: true }).click();
    await dialog.getByLabel('Remove empty rows').check();
    await dialog.getByLabel('Remove duplicate rows').check();
    const saved = await download(page, 'Download export');
    await expect(dialog).toBeHidden();
    await writeFile(proof.outputPath(output), saved.buffer);
    const workbook = read(saved.buffer, { cellDates: true });
    return utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, raw: true, UTC: true });
  }

  const novelDay = new Date('2026-11-30T00:00:00.000Z');
  expect(await saveTyped(true, 'intake-clean-typed.xlsx')).toEqual([
    rows[1],
    ['00047', novelDay, 2.5, 'Checked'],
    ['00047', novelDay, 3, 'Checked'],
    ['00048', new Date('2026-12-01T00:00:00.000Z'), 2.5, 'Checked'],
  ]);

  await button(page, 'Export table').click();
  expect(await saveTyped(false, 'intake-clean-text.xlsx')).toEqual([rows[1], rows[3], rows[4], rows[6], rows[7]]);
  expect((await download(page, 'Download copy')).buffer).toEqual(original);
});

test('fits sampled Excel dates and IDs and labels only formulas without a saved result', async ({ page }, proof) => {
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  const rows = [['Date', 'ID', 'Adjustment', 'Formula', 'Saved formula', 'Available text']];
  for (let row = 0; row < 300; row++) {
    rows.push([46024 + row, 'SO-' + (10002 + row), -0.07000000000000002, row + 2, 2 * row, row === 180 ? 'W'.repeat(60) : 'Client ' + row]);
  }
  const sheet = utils.aoa_to_sheet(rows);
  for (let row = 2; row <= 301; row++) sheet['A' + row].z = 'yyyy-mm-dd';
  sheet.D2 = { t: 'n', f: 'C2*2' };
  sheet.E2.f = 'D3*0';
  utils.book_append_sheet(workbook, sheet, 'Orders');
  const original = write(workbook, { type: 'buffer', bookType: 'xlsx' });
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'orders-300.xlsx', mimeType: mime, buffer: original });
  await expect(cell(page, 'A2')).toHaveText('2026-01-02');
  await expect(cell(page, 'B2')).toHaveText('SO-10002');
  await expect(cell(page, 'C2')).toHaveText('-0.07');
  await expect(cell(page, 'C2')).toHaveAttribute('title', '-0.07000000000000002');
  await expect(cell(page, 'D2')).toHaveText('Result not saved');
  await expect(cell(page, 'E2')).toHaveText('0');
  const readMetrics = () => page.locator('[data-cell="A2"], [data-cell="B2"], [data-cell="C2"], [data-cell="D2"]').evaluateAll(nodes =>
    nodes.map(node => ({ address: node.dataset.cell, width: node.clientWidth, content: node.scrollWidth })));
  const metrics = [];
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 1080 });
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(readMetrics).toEqual(expect.arrayContaining(
      ['A2', 'B2', 'C2', 'D2'].map(address => expect.objectContaining({ address }))));
    const measured = await readMetrics();
    expect(measured.filter(item => item.content > item.width + 1)).toEqual([]);
    metrics.push({ width, cells: measured });
  }
  await writeFile(proof.outputPath('worksheet-cell-widths.json'), JSON.stringify(metrics, null, 2));
  const dateWidth = page.getByRole('separator', { name: 'A', exact: true });
  const longWidth = page.getByRole('separator', { name: 'F', exact: true });
  await expect(longWidth).toHaveAttribute('aria-valuenow', '320');
  const fitted = await dateWidth.getAttribute('aria-valuenow');
  await dateWidth.press('ArrowLeft');
  expect(await dateWidth.getAttribute('aria-valuenow')).toBe(String(Number(fitted) - 8));
  await dateWidth.press('Home');
  await expect(dateWidth).toHaveAttribute('aria-valuenow', fitted);
  await dateWidth.press('ArrowLeft');
  await dateWidth.dblclick();
  await expect(dateWidth).toHaveAttribute('aria-valuenow', fitted);
  await cell(page, 'C2').click();
  await expect(page.locator('.cell-formula')).toContainText('-0.07000000000000002');
  await cell(page, 'D2').click();
  await expect(page.locator('.cell-formula')).toContainText('=C2*2');
  const copy = await download(page, 'Download copy');
  expect(copy.buffer).toEqual(original);
  await writeFile(proof.outputPath(copy.name), copy.buffer);
});

test('keeps native Excel dates through quick edits and paste after reopen', async ({ page, context, baseURL }, proof) => {
  const { ZipReader, BlobReader, TextWriter } = await import('@zip.js/zip.js');
  const original = '2026-12-11';
  const edited = '2026-12-12';
  const pasted = '2026-12-13';
  const { blob } = await makeExcel({ sheetName: 'Readings', width: 3, rows: [
    [text('Inspection date'), text('Reference code'), text('Station')],
    [{ type: 'd', raw: original }, text(original), text('North pier')],
  ] });
  async function verifyTypes(buffer, expected) {
    const archive = new ZipReader(new BlobReader(new Blob([buffer])));
    try {
      const parts = await archive.getEntries();
      const sheet = await parts.find(({ filename }) => filename === 'xl/worksheets/sheet1.xml').getData(new TextWriter());
      expect(sheet).toContain(`<c r="A2" t="d"><v>${expected}</v></c>`);
      expect(sheet).toContain(`<c r="B2" t="inlineStr"><is><t xml:space="preserve">${expected}</t></is></c>`);
      expect(sheet).toContain('North pier');
    } finally { await archive.close(); }
  }
  async function quickEdit(target, value) {
    await cell(page, target).click();
    await page.keyboard.press('2');
    const editor = page.getByRole('textbox', { name: 'Edit cell ' + target, exact: true });
    await editor.fill(value);
    await editor.press('Enter');
    await expect(editor).toHaveCount(0);
    await expect(cell(page, target)).toHaveText(value);
  }

  await open(page, 'ISO readings.xlsx', Buffer.from(await blob.arrayBuffer()));
  await quickEdit('A2', edited);
  await quickEdit('B2', edited);
  const first = await download(page, 'Download copy');
  await writeFile(proof.outputPath('edited-date.xlsx'), first.buffer);
  await verifyTypes(first.buffer, edited);

  const reopened = await context.newPage();
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
    await open(reopened, first.name, first.buffer);
    await cell(reopened, 'A2').click();
    await reopened.evaluate((value) => navigator.clipboard.writeText(`${value}\t${value}`), pasted);
    await reopened.keyboard.press('ControlOrMeta+v');
    await expect(cell(reopened, 'A2')).toHaveText(pasted);
    await expect(cell(reopened, 'B2')).toHaveText(pasted);
    const second = await download(reopened, 'Download copy');
    await writeFile(proof.outputPath('pasted-date.xlsx'), second.buffer);
    await verifyTypes(second.buffer, pasted);

    const dialog = reopened.getByRole('dialog', { name: 'Cell A2', exact: true });
    const kind = dialog.getByLabel('Value type');
    await cell(reopened, 'A2').dblclick();
    await expect(kind).toHaveValue('d');
    await button(dialog, 'Apply cell edit').click();
    await expect(dialog).toBeHidden();
    const unchanged = await download(reopened, 'Download copy');
    expect(unchanged.buffer).toEqual(second.buffer);

    await cell(reopened, 'A2').dblclick();
    const value = dialog.getByLabel('Cell value');
    await value.fill('2027-02-29');
    await button(dialog, 'Apply cell edit').click();
    await expect(dialog.getByRole('alert')).toHaveText('Invalid date or time');
    await expect(value).toHaveValue('2027-02-29');

    await value.fill(pasted);
    await kind.selectOption('s');
    await button(dialog, 'Apply cell edit').click();
    await expect(dialog).toBeHidden();
    const converted = await download(reopened, 'Download copy');
    await writeFile(proof.outputPath('converted-date-text.xlsx'), converted.buffer);
    const { book } = await Workbook.open(new File([converted.buffer], converted.name, { type: mime }));
    expect(book.get(1, 0)).toEqual(text(pasted));
    expect(book.get(1, 1)).toEqual(text(pasted));
  } finally { await reopened.close(); }
});

test('opens XLSX, edits a typed cell, undoes and downloads a reopened workbook', async ({ page }) => {
  const { blob } = await makeExcel({ sheetName: 'Stock', width: 3, rows: [[text('Item'), text('Quantity'), text('Code')],
    [text('扁柏'), number('12'), text('0042')], [text('Rose'), number('7'), text('0099')]] });
  await open(page, 'Inventory.xlsx', Buffer.from(await blob.arrayBuffer()));
  await expect(cell(page, 'C2')).toHaveText('0042');
  await button(page, 'Export table').click();
  const exportDialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  await expect(exportDialog).toContainText('To keep the workbook’s worksheets, formulas and formatting, use Download copy above.');
  await button(exportDialog, 'Cancel').click();
  await cell(page, 'B2').dblclick();
  await page.getByLabel('Cell value').fill('29');
  await button(page, 'Apply cell edit').click();
  await expect(cell(page, 'B2')).toHaveText('29');
  await button(page, 'Undo edit').click();
  await expect(cell(page, 'B2')).toHaveText('12');
  await button(page, 'Redo edit').click();
  await expect(cell(page, 'B2')).toHaveText('29');
  const copy = await download(page, 'Download copy');
  expect(copy.name).toBe('Inventory.edited.xlsx');
  const { book } = await Workbook.open(new File([copy.buffer], copy.name));
  expect(book.value({ row: 1, col: 1 }).cell).toMatchObject({ type: 'n', raw: '29' });
  expect(book.value({ row: 1, col: 2 }).text).toBe('0042');
  expect(book.sheets[0].name).toBe('Stock');
  await button(page, 'Close file').click();
  await confirmDiscard(page);
  await expect(button(page, 'Choose a file')).toBeVisible();
});

test('returns worksheet opener focus after canceling a replacement and keeps the selected draft range', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.addEventListener('message', (event) => {
          if (this.replacementId === undefined || event.data?.id !== this.replacementId || !event.data.value) return;
          this.replacementId = undefined;
          event.stopImmediatePropagation();
          window.preparedReplacement = event.data.value.name;
          window.releaseReplacement = () => this.dispatchEvent(new MessageEvent('message', { data: event.data }));
        });
      }
      postMessage(message, ...args) {
        if (message?.action === 'open' && message.payload?.file?.name === 'Replacement.xlsx') this.replacementId = message.id;
        return super.postMessage(message, ...args);
      }
    };
  });
  const { blob } = await makeExcel({ width: 3, rows: [
    ['Code', 'Gate', 'Note'], ['00012', 'keep', 'Original'], ['00013', 'archive', 'Filtered out'], ['00014', 'keep', 'Before edit'],
  ].map((row) => row.map(text)) });
  const bytes = Buffer.from(await blob.arrayBuffer());
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'Kept workbook.xlsx', mimeType: mime, buffer: bytes });
  await button(page, 'Filter').click();
  const filter = page.getByRole('dialog', { name: 'Filter worksheet', exact: true });
  await filter.getByLabel('Keep a header row').check();
  await filter.getByLabel('Column (such as B)').fill('B');
  await filter.getByLabel('Match value').fill('keep');
  await button(filter, 'Apply filter').click();
  await cell(page, 'C4').dblclick();
  await page.getByLabel('Cell value').fill('Kept café 茶');
  await button(page, 'Apply cell edit').click();
  await cell(page, 'A2').click();
  await cell(page, 'C4').click({ modifiers: ['Shift'] });

  const opener = button(page, 'Open file');
  const choosers = [];
  page.on('filechooser', (chooser) => choosers.push(chooser));
  await opener.press('Enter');
  await expect.poll(() => choosers.length).toBe(1);
  await choosers[0].setFiles({ name: 'Replacement.xlsx', mimeType: mime, buffer: bytes });
  await expect.poll(() => page.evaluate(() => window.preparedReplacement)).toBe('Replacement.xlsx');
  const cancel = button(page, 'Cancel opening file');
  await expect(cancel).toBeVisible();
  await cancel.press('Enter');
  await expect(opener).toBeFocused();
  await page.evaluate(() => window.releaseReplacement());
  await expect(opener).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Kept workbook', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Replacement', exact: true })).toHaveCount(0);
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await expect(cell(page, 'A3')).toHaveCount(0);
  await expect(cell(page, 'C4')).toHaveText('Kept café 茶');

  await expect(opener).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => choosers.length).toBe(2);
  await choosers[1].setFiles([]);
  await button(page, 'Export table').click();
  const exporter = page.getByRole('dialog', { name: 'Export table', exact: true });
  await expect(exporter.getByLabel('Export scope')).toHaveValue('range');
  await expect(exporter.getByLabel('Range address')).toHaveValue('A2:C4');
  await exporter.getByLabel('Output format').selectOption('csv');
  expect((await download(page, 'Download export')).buffer.toString('utf8')).toBe(
    '\uFEFF00012,keep,Original\r\n00013,archive,Filtered out\r\n00014,keep,Kept café 茶\r\n');
});

test('keeps an overlong Excel value when retrying the export as JSONL', async ({ page }) => {
  const note = 'x'.repeat(32_768);
  const source = Buffer.from(`Seal,Note\r\n00172,${note}\r\n`);
  await open(page, 'Archive.csv', source, 'text/csv');
  await button(page, 'Export table').click();
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  const format = dialog.getByLabel('Output format');
  await format.selectOption('xlsx');
  const primary = button(dialog, 'Download export');
  await primary.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'An Excel cell can contain up to 32,767 characters. Export CSV or JSONL to keep longer values.');
  await expect(format).toHaveValue('xlsx');
  await format.selectOption('jsonl');
  await dialog.getByLabel('Use the first row as field names').check();
  const copy = await download(page, 'Download export');
  expect(copy.name).toMatch(/\.jsonl$/u);
  expect(JSON.parse(copy.buffer.toString('utf8'))).toEqual({ Seal: '00172', Note: note });
});

test('keeps a multiline note together when its closing quote falls outside the CSV sample', async ({ page }) => {
  const note = 'A'.repeat(65_536) + ', west\r\nDock 7';
  const source = Buffer.from('North; district; pier,"' + note + '"\r\nSouth,Open\r\n');
  await open(page, 'Shipping.csv', source, 'text/csv');
  await expect(page.locator('.sheet-status')).toContainText('2 rows · 2 columns');
  await expect(cell(page, 'B2')).toContainText('Open');
  await cell(page, 'B1').dblclick();
  const dialog = page.getByRole('dialog', { name: 'Cell B1', exact: true });
  expect(await dialog.getByRole('textbox').inputValue()).toBe(note.replace('\r\n', '\n'));
});

test('edits a long CSV cell and downloads the complete value through undo and redo', async ({ page }) => {
  const note = 'Begin, "quoted"\r\n' + '文'.repeat(36_000) + '\nEnd';
  const visible = note.replace('\r\n', '\n');
  const quoted = '"' + note.replaceAll('"', '""') + '"';
  const source = Buffer.from(`Seal,Note\r\n00172,${quoted}\r\n`);
  await open(page, 'Long notes.csv', source, 'text/csv');
  await cell(page, 'B2').dblclick();
  const dialog = page.getByRole('dialog', { name: 'Cell B2', exact: true });
  const field = dialog.getByRole('textbox');
  await expect(field).toHaveValue(visible);
  await field.press('Control+End');
  await field.press('x');
  await expect(field).toHaveValue(visible + 'x');
  await button(dialog, 'Apply cell edit').click();
  await expect(dialog).toBeHidden();

  const first = await download(page, 'Download copy');
  const { book } = await Workbook.open(new File([first.buffer], first.name));
  expect(book.value({ row: 1, col: 1 }).text).toBe(note + 'x');
  expect(book.value({ row: 1, col: 0 }).text).toBe('00172');
  await button(page, 'Undo edit').click();
  expect((await download(page, 'Download copy')).buffer).toEqual(source);
  await button(page, 'Redo edit').click();
  expect((await download(page, 'Download copy')).buffer).toEqual(first.buffer);

  await cell(page, 'B2').dblclick();
  await field.fill('x'.repeat(1_000_001));
  expect(await field.evaluate((element) => element.value.length)).toBe(1_000_001);
  await expect(dialog.getByRole('alert')).toContainText('A cell can hold up to 1,000,000 characters.');
  await expect(button(dialog, 'Apply cell edit')).toBeDisabled();
  await button(dialog, 'Cancel').click();
  expect((await download(page, 'Download copy')).buffer).toEqual(first.buffer);
});

test('keeps an over-limit XLSX edit visible while the user corrects it', async ({ page }) => {
  const note = 'V'.repeat(32_767);
  const { blob } = await makeExcel({ sheetName: 'Notes', width: 1, rows: [[text('Note')], [text(note)]] });
  await open(page, 'Limit.xlsx', Buffer.from(await blob.arrayBuffer()));
  await cell(page, 'A2').dblclick();
  const dialog = page.getByRole('dialog', { name: 'Cell A2', exact: true });
  const field = dialog.getByRole('textbox');
  const apply = button(dialog, 'Apply cell edit');
  await field.press('Control+End');
  await field.press('x');
  await expect(field).toHaveValue(note + 'x');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('alert')).toContainText('A cell can hold up to 32,767 characters.');
  await expect(apply).toBeDisabled();
  await field.press('Backspace');
  await expect(apply).toBeEnabled();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await apply.click();
  await expect(dialog).toBeHidden();
  expect((await download(page, 'Download copy')).buffer).toEqual(Buffer.from(await blob.arrayBuffer()));
});

for (const format of ['CSV', 'XLSX']) test(`protects an unapplied ${format} cell edit on reload`, async ({ page }) => {
  const original = 'Before café';
  const draft = 'Unapplied café draft';
  let buffer = Buffer.from('Note\r\n' + original + '\r\n');
  if (format === 'XLSX') {
    const { blob } = await makeExcel({ width: 1, rows: [[text('Note')], [text(original)]] });
    buffer = Buffer.from(await blob.arrayBuffer());
  }
  const picker = page.getByLabel('Choose a local file', { exact: true });
  const dialog = page.getByRole('dialog', { name: 'Cell A2', exact: true });
  const field = dialog.getByRole('textbox');
  const target = cell(page, 'A2');
  async function load() {
    await picker.setInputFiles({ name: `Draft.${format.toLowerCase()}`, mimeType: format === 'CSV' ? 'text/csv' : mime, buffer });
    await expect(target).toHaveText(original);
  }
  async function edit() {
    await target.dblclick();
    await expect(field).toHaveValue(original);
  }
  async function reload(decision = 'accept') {
    const prompts = [];
    const respond = async (prompt) => {
      prompts.push(prompt.type());
      if (decision === 'dismiss') await prompt.dismiss();
      else await prompt.accept();
    };
    page.on('dialog', respond);
    try { await page.reload({ waitUntil: 'domcontentloaded', timeout: 8_000 }); }
    catch (error) {
      if (decision !== 'dismiss' || !prompts.includes('beforeunload')) throw error;
    } finally { page.off('dialog', respond); }
    return prompts;
  }

  await page.goto('./?lang=en');
  await load();
  await edit();
  expect(await reload()).toEqual([]);

  await load();
  await edit();
  await field.fill(draft);
  expect(await reload('dismiss')).toEqual(['beforeunload']);
  await expect(field).toHaveValue(draft);
  await field.fill(original);
  expect(await reload()).toEqual([]);

  await load();
  await edit();
  await field.fill(draft);
  await button(dialog, 'Cancel').click();
  await expect(target).toHaveText(original);
  expect(await reload()).toEqual([]);

  await load();
  if (format === 'CSV') {
    await target.click();
    await page.keyboard.press('x');
    const inline = page.getByRole('textbox', { name: 'Edit cell A2', exact: true });
    await expect(inline).toHaveValue('x');
    expect(await reload('dismiss')).toEqual(['beforeunload']);
    await expect(inline).toHaveValue('x');
    await inline.press('Escape');
    await expect(inline).toHaveCount(0);
  }
  await edit();
  await field.fill(draft);
  expect(await reload()).toEqual(['beforeunload']);
  await expect(picker).toBeAttached();
  await expect(target).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('fellowera:document-refresh'))).toBeNull();
});

for (const format of ['csv', 'xlsx']) test(`includes an active ${format.toUpperCase()} cell edit in Download copy`, async ({ page }, proof) => {
  const oldNote = 'North berth';
  const newNote = 'North pier · 測量';
  const rows = [['Location', 'Code'], [oldNote, '00047'], ['South berth', '00120']];
  let source = Buffer.from(rows.map((row) => row.join(',')).join('\r\n') + '\r\n');
  if (format === 'xlsx') {
    const { blob } = await makeExcel({ sheetName: 'Readings', width: 2, rows: rows.map((row) => row.map(text)) });
    source = Buffer.from(await blob.arrayBuffer());
  }
  await page.goto(format === 'xlsx' ? './excel-viewer-en.html' : './csv-viewer-en.html');
  await page.getByLabel(format === 'xlsx' ? 'Choose Excel file' : 'Choose CSV or TSV file', { exact: true }).setInputFiles({
    name: 'Harbor readings.' + format, mimeType: format === 'xlsx' ? mime : 'text/csv', buffer: source,
  });
  const target = cell(page, 'A2');
  await expect(target).toHaveText(oldNote);
  await target.click();
  await page.keyboard.press('x');
  const editor = page.getByRole('textbox', { name: 'Edit cell A2', exact: true });
  await editor.fill(newNote);

  const save = button(page, 'Download copy');
  const [copy] = await Promise.all([page.waitForEvent('download'), format === 'xlsx' ? save.press('Enter') : save.click()]);
  const output = await readFile(await copy.path());
  await writeFile(proof.outputPath('inline-edited.' + format), output);
  const { book } = await Workbook.open(new File([output], copy.suggestedFilename()));
  expect(book.value({ row: 1, col: 0 }).text).toBe(newNote);
  expect(book.value({ row: 1, col: 1 }).text).toBe('00047');
  expect(book.value({ row: 2, col: 0 }).text).toBe('South berth');
  expect(copy.suggestedFilename()).toBe('Harbor readings.edited.' + format);
  await expect(editor).toHaveCount(0);
  await expect(target).toHaveText(newNote);

  const undo = button(page, 'Undo edit');
  await undo.click();
  await expect(target).toHaveText(oldNote);
  await expect(undo).toBeDisabled();
  const undone = await download(page, 'Download copy');
  expect(undone.buffer).toEqual(source);

  await target.click();
  await page.keyboard.press('x');
  await editor.fill('Abandoned edit');
  await editor.press('Escape');
  await expect(editor).toHaveCount(0);
  expect((await download(page, 'Download copy')).buffer).toEqual(source);

  await target.click();
  await page.keyboard.press('x');
  await editor.fill('Earlier inline draft');
  const formula = page.locator('.cell-formula');
  const dialog = page.getByRole('dialog', { name: 'Cell A2', exact: true });
  await formula.click();
  await button(dialog, 'Cancel').click();
  await expect(editor).toHaveValue('Earlier inline draft');
  await formula.click();
  await dialog.getByLabel('Cell value').fill('Newer confirmed edit');
  await button(dialog, 'Apply cell edit').click();
  await expect(dialog).toBeHidden();
  await expect(editor).toHaveCount(0);
  const latest = await download(page, 'Download copy');
  const { book: latestBook } = await Workbook.open(new File([latest.buffer], latest.name));
  expect(latestBook.value({ row: 1, col: 0 }).text).toBe('Newer confirmed edit');
});

for (const locale of ['en-GB', 'ja-JP']) test.describe(`XLSX draft when changing sheets in ${locale}`, () => {
  test.use({ locale, timezoneId: locale === 'en-GB' ? 'Europe/London' : 'Asia/Tokyo' });

  test('saves the active entry before switching worksheet tabs and retains invalid input for correction', async ({ page }, proof) => {
    test.setTimeout(45_000);
    const isJapanese = locale === 'ja-JP';
    const language = isJapanese ? 'ja' : 'en';
    const messages = isJapanese ? JSON.parse(await readFile(new URL('../../src/app/locales/ja.json', import.meta.url), 'utf8')).messages : {};
    const label = (key) => messages[key] ?? key;
    const { read, utils, write } = await import('xlsx');
    const workbook = utils.book_new();
    const originalTab = 'Survey UK';
    const otherTab = '灯台台帳';
    const place = 'North Harbour · 北港';
    const revised = 'Survey cleared · 検査済み';
    const survey = utils.aoa_to_sheet([
      ['Place', 'Finding', 'Count', 'Score'],
      [place, 'Check pending', 7, { t: 'n', v: 14, f: 'C2*2', z: '0.00' }],
      [place, 'Neighbour unchanged', 9, { t: 'n', v: 18, f: 'C3*2' }],
    ]);
    const register = utils.aoa_to_sheet([
      ['Station', 'Reference', 'Count', 'Total'], ['青灯台', '00142', 5, { t: 'n', v: 12, f: "'Survey UK'!C2+C2" }],
    ]);
    utils.book_append_sheet(workbook, survey, originalTab);
    utils.book_append_sheet(workbook, register, otherTab);
    const input = write(workbook, { bookType: 'xlsx', type: 'buffer' });
    await writeFile(proof.outputPath('source.xlsx'), input);
    async function openSurvey(tab, buffer) {
      await tab.goto(`./excel-viewer-${language}.html`);
      await tab.getByLabel(label('Choose Excel file'), { exact: true })
        .setInputFiles({ name: 'Harbour registers.xlsx', mimeType: mime, buffer });
      await expect(cell(tab, 'A2')).toHaveText(place);
    }
    await openSurvey(page, input);
    expect(await page.evaluate(() => navigator.language)).toBe(locale);
    const search = page.getByRole('searchbox', { name: label('Find in this sheet'), exact: true });
    await cell(page, 'A1').click();
    await page.keyboard.press('Control+f');
    await expect(search).toBeFocused();
    await search.fill(isJapanese ? '北港' : 'North Harbour');
    await page.keyboard.press('Enter');
    await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(cell(page, 'A3')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Shift+Enter');
    await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');

    await cell(page, 'B2').click();
    await page.keyboard.press('x');
    const editor = page.getByRole('textbox', { name: label('Edit cell {cell}').replace('{cell}', 'B2'), exact: true });
    const tabs = page.locator('.sheet-tabs');
    const original = button(tabs, originalTab);
    const other = button(tabs, otherTab);
    if (!isJapanese) {
      const oversized = 'x'.repeat(32_768);
      await editor.fill(oversized);
      await other.click();
      await expect(page.getByRole('alert')).toContainText('A cell can hold up to 32,767 characters.');
      await expect(original).toHaveAttribute('aria-current', 'true');
      await expect(editor).toHaveValue(oversized);
      await expect(editor).toBeFocused();
      await expect(button(page, 'Undo edit')).toBeDisabled();
    }
    await editor.fill(revised);
    await other.click();
    await expect(other).toHaveAttribute('aria-current', 'true');
    await expect(cell(page, 'B2')).toHaveText('00142');
    const saved = await download(page, label('Download copy'));
    await writeFile(proof.outputPath('saved.xlsx'), saved.buffer);
    const native = read(saved.buffer, { cellNF: true, sheetStubs: true });
    expect(native.SheetNames).toEqual([originalTab, otherTab]);
    expect(native.Sheets[originalTab].B2.v).toBe(revised);
    expect(native.Sheets[originalTab].B3.v).toBe('Neighbour unchanged');
    expect(native.Sheets[originalTab].D2.f).toBe('C2*2');
    expect(native.Sheets[originalTab].D2.z).toBe('0.00');
    expect(native.Sheets[otherTab].B2.v).toBe('00142');
    expect(native.Sheets[otherTab].D2.f).toBe("'Survey UK'!C2+C2");

    await button(page, label('Undo edit')).click();
    await expect(other).toHaveAttribute('aria-current', 'true');
    const undone = await download(page, label('Download copy'));
    expect(undone.buffer).toEqual(input);
    await writeFile(proof.outputPath('undone.xlsx'), undone.buffer);
    await button(page, label('Redo edit')).click();
    await original.click();
    await expect(cell(page, 'B2')).toHaveText(revised);
    const redone = await download(page, label('Download copy'));
    await writeFile(proof.outputPath('redone.xlsx'), redone.buffer);

    await button(page, label('Export table')).click();
    const exporter = page.getByRole('dialog', { name: label('Export table'), exact: true });
    await exporter.getByRole('combobox', { name: label('Output format'), exact: true }).selectOption('csv');
    await exporter.getByRole('combobox', { name: label('Export scope'), exact: true }).selectOption('range');
    await exporter.getByRole('textbox', { name: label('Range address'), exact: true }).fill('A2:B2');
    const exported = await download(page, label('Download export'));
    expect(exported.buffer.toString('utf8')).toBe(`\uFEFF${place},${revised}\r\n`);
    await writeFile(proof.outputPath('range.csv'), exported.buffer);

    const context = page.context();
    await page.close();
    const reopened = await context.newPage();
    await openSurvey(reopened, redone.buffer);
    await expect(cell(reopened, 'B2')).toHaveText(revised);
    await button(reopened.locator('.sheet-tabs'), otherTab).click();
    await expect(cell(reopened, 'B2')).toHaveText('00142');
  });
});

for (const language of ['en', 'ja']) test(`keeps an active Excel cell draft when finding and stepping between ${language} matches`, async ({ page }, proof) => {
  const messages = language === 'ja' ? JSON.parse(await readFile(new URL('../../src/app/locales/ja.json', import.meta.url), 'utf8')).messages : {};
  const label = (key) => messages[key] ?? key;
  const beacon = language === 'ja' ? '灯台' : 'Beacon';
  const quartz = language === 'ja' ? '石英' : 'Quartz';
  const labels = ['Locations', 'Quartz pending · 石英', 'Quartz keeper · 石英', 'Beacon destination · 灯台', 'Quartz qualifier · 石英'];
  const firstDraft = 'Îlot · 計測済み';
  const { blob } = await makeExcel({ sheetName: 'Harbour survey', width: 2, rows: labels.map((value, row) =>
    [text(value), row === 1 ? text('0014') : null]) });
  const source = Buffer.from(await blob.arrayBuffer());
  await writeFile(proof.outputPath('source.xlsx'), source);
  async function openSurvey(tab, buffer) {
    await tab.goto(`./excel-viewer-${language}.html`);
    await tab.getByLabel(label('Choose Excel file'), { exact: true }).setInputFiles({ name: 'Harbour survey.xlsx', mimeType: mime, buffer });
  }
  await openSurvey(page, source);
  await expect(cell(page, 'A2')).toHaveText(labels[1]);
  const search = page.getByRole('searchbox', { name: label('Find in this sheet'), exact: true });
  const result = page.locator('.sheet-results').getByRole('status');
  async function edit(address, value) {
    await cell(page, address).click();
    await page.keyboard.press('x');
    const editor = page.getByRole('textbox', { name: label('Edit cell {cell}').replace('{cell}', address), exact: true });
    await editor.fill(value);
    return editor;
  }

  const draft = await edit('A2', firstDraft);
  await search.fill(beacon);
  await expect(draft).toHaveValue(firstDraft);
  await button(page, label('Find')).click();
  await expect(cell(page, 'A4')).toHaveAttribute('aria-selected', 'true');
  const first = await download(page, label('Download copy'));
  await writeFile(proof.outputPath('first-find.xlsx'), first.buffer);
  const { book: firstBook } = await Workbook.open(new File([first.buffer], first.name));
  expect(firstBook.value({ row: 1, col: 0 }).text).toBe(firstDraft);
  await expect(cell(page, 'A2')).toHaveText(firstDraft);

  const oversized = 'x'.repeat(32_768);
  const invalid = await edit('A2', oversized);
  await search.fill(quartz);
  await button(page, label('Find')).click();
  await expect(page.getByRole('alert')).toContainText(language === 'ja' ? '32,767' : 'A cell can hold up to 32,767 characters.');
  await expect(invalid).toHaveValue(oversized);
  await expect(invalid).toBeFocused();
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(result).toHaveCount(0);
  await invalid.fill('Quartz revised · 石英');
  await button(page, label('Find')).click();
  await expect(result).toHaveText('1 / 3');
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');

  await edit('A3', 'Reviewed elsewhere');
  await button(page, label('Next match')).click();
  await expect(cell(page, 'A5')).toHaveAttribute('aria-selected', 'true');
  await expect(result).toHaveText('2 / 2');
  await button(page, label('Previous match')).click();
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  const final = await download(page, label('Download copy'));
  await writeFile(proof.outputPath('final-find.xlsx'), final.buffer);
  const { book: finalBook } = await Workbook.open(new File([final.buffer], final.name));
  expect(finalBook.value({ row: 1, col: 0 }).text).toBe('Quartz revised · 石英');
  expect(finalBook.value({ row: 2, col: 0 }).text).toBe('Reviewed elsewhere');
  expect(finalBook.value({ row: 3, col: 0 }).text).toBe(labels[3]);
  expect(finalBook.value({ row: 1, col: 1 }).text).toBe('0014');

  const context = page.context();
  await page.close();
  const reopened = await context.newPage();
  await openSurvey(reopened, final.buffer);
  await expect(cell(reopened, 'A2')).toHaveText('Quartz revised · 石英');
  await expect(cell(reopened, 'A3')).toHaveText('Reviewed elsewhere');
  await expect(cell(reopened, 'B2')).toHaveText('0014');
});

test('keeps pending cell edits when moving by click or address and exporting a sorted worksheet', async ({ page }) => {
  await open(page, 'Survey.csv', Buffer.from('Site,Note\nWest,Pending\nEast,Complete\n'), 'text/csv');
  async function edit(at, value) {
    await cell(page, at).click();
    await page.keyboard.press('x');
    await page.getByRole('textbox', { name: 'Edit cell ' + at, exact: true }).fill(value);
  }

  await edit('B2', 'Checked');
  await cell(page, 'A3').click();
  await expect(cell(page, 'A3')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'B2')).toHaveText('Checked');

  await edit('B3', 'Reviewed');
  const address = page.getByLabel('Go to cell address');
  await address.fill('A2');
  await address.press('Enter');
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'B3')).toHaveText('Reviewed');

  const header = page.getByLabel('First row is a header');
  await header.click();
  await expect(header).toBeChecked();
  await edit('A2', 'South');
  await button(page, 'Sort column A').click();
  await expect(cell(page, 'A2')).toHaveText('South');
  await expect(page.locator('[data-cell="A3"], [data-cell="A2"]')).toHaveText(['East', 'South']);
  await edit('A2', 'Bay');
  await cell(page, 'A3').dblclick();
  const dialog = page.getByRole('dialog', { name: 'Cell A3', exact: true });
  await expect(dialog.getByLabel('Cell value')).toHaveValue('East');
  await button(dialog, 'Cancel').click();
  await expect(page.locator('[data-cell="A3"], [data-cell="A2"]')).toHaveText(['Bay', 'East']);
  await edit('B2', 'Verified');
  await button(page, 'Export table').click();
  await page.getByLabel('Output format').selectOption('csv');
  const table = await download(page, 'Download export');
  expect(table.buffer.toString('utf8')).toBe('\uFEFFSite,Note\r\nBay,Verified\r\nEast,Reviewed\r\n');
});

test('keeps horizontal selection on the edited record after sorting, undo and redo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'Stations.csv', Buffer.from('Site,State\nAlpha,Open\nBravo,Closed\nDelta,Pending\n'), 'text/csv');
  await page.getByLabel('First row is a header').check();
  await button(page, 'Sort column A').click();
  await cell(page, 'A2').click();
  await page.keyboard.press('x');
  const editor = page.getByLabel('Edit cell A2', { exact: true });
  await editor.fill('Zulu');
  await editor.press('Enter');
  const grid = page.getByRole('grid');
  const address = page.getByLabel('Go to cell address');
  const sites = page.locator('[data-cell^="A"]');
  await expect(sites).toHaveText(['Site', 'Bravo', 'Delta', 'Zulu']);
  await expect(grid).toBeFocused();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(address).toHaveValue('B2');
  await button(page, 'Export table').click();
  await expect(page.getByLabel('Range address')).toHaveValue('A2:B2');
  await page.getByLabel('Output format').selectOption('csv');
  expect((await download(page, 'Download export')).buffer.toString('utf8')).toBe('\uFEFFZulu,Open\r\n');

  await cell(page, 'A2').click();
  await button(page, 'Undo edit').click();
  await expect(sites).toHaveText(['Site', 'Alpha', 'Bravo', 'Delta']);
  await grid.press('ArrowRight');
  await expect(address).toHaveValue('B2');
  await button(page, 'Redo edit').click();
  await expect(sites).toHaveText(['Site', 'Bravo', 'Delta', 'Zulu']);
  await grid.press('ArrowLeft');
  await expect(address).toHaveValue('A2');
});

test('clears the active cell when an edit hides it from the filtered view', async ({ page }) => {
  await open(page, 'Receipts.csv', Buffer.from('Item,State,Count\nAlpha,keep,12\nBravo,keep,34\nDelta,hide,56\n'), 'text/csv');
  await button(page, 'Filter').click();
  await page.getByLabel('Keep a header row').check();
  await page.getByLabel('Column (such as B)').fill('B');
  await page.getByLabel('Match value').fill('keep');
  await button(page, 'Apply filter').click();
  await cell(page, 'A2').click();
  await cell(page, 'B2').click({ modifiers: ['Shift'] });
  await page.keyboard.press('x');
  const editor = page.getByLabel('Edit cell B2', { exact: true });
  await editor.fill('archived');
  await editor.press('Enter');
  await expect(cell(page, 'B2')).toHaveCount(0);
  await expect(cell(page, 'B3')).toHaveText('keep');
  await expect(page.locator('.cell-formula')).toBeDisabled();
  await expect(page.locator('.sheet-status')).not.toContainText('A2:B2');
  await page.keyboard.press('F2');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await gridClipboard(page, 'paste', { 'text/plain': 'unintended' })).handled).toBe(false);
  await button(page, 'Export table').click();
  await expect(page.getByLabel('Export scope')).toHaveValue('view');
  await page.getByLabel('Output format').selectOption('csv');
  expect((await download(page, 'Download export')).buffer.toString('utf8')).toBe('\uFEFFItem,State,Count\r\nBravo,keep,34\r\n');

  // Opening the export dialog commits an inline edit. A surviving range
  // should still be offered once its endpoints have been checked.
  await cell(page, 'A3').click();
  await cell(page, 'B3').click({ modifiers: ['Shift'] });
  await page.keyboard.press('x');
  await page.getByLabel('Edit cell B3', { exact: true }).fill('keep updated');
  await button(page, 'Export table').click();
  await expect(page.getByLabel('Range address')).toHaveValue('A3:B3');
  await page.getByLabel('Output format').selectOption('csv');
  expect((await download(page, 'Download export')).buffer.toString('utf8')).toBe('\uFEFFBravo,keep updated\r\n');
  await button(page, 'Clear filter').click();
  await expect(cell(page, 'B2')).toHaveText('archived');
});

test('drops selection, filters and sort when undo removes their pasted column', async ({ page }) => {
  await open(page, 'Register.csv', Buffer.from('Site,Code\nAlpha,01\nBravo,02\nDelta,03\n'), 'text/csv');
  await cell(page, 'B2').click();
  await gridClipboard(page, 'paste', { 'text/plain': '01\tkeep\n02\thide\n03\tkeep' });
  await expect(cell(page, 'C2')).toHaveText('keep');
  await button(page, 'Filter').click();
  await page.getByLabel('Keep a header row').check();
  await page.getByLabel('Column (such as B)').fill('C');
  await page.getByLabel('Match value').fill('keep');
  await button(page, 'Apply filter').click();
  await button(page, 'Sort column C').click();
  await expect(cell(page, 'C3')).toHaveCount(0);
  await cell(page, 'C2').click();
  await button(page, 'Undo edit').click();
  await expect(cell(page, 'A3')).toHaveText('Bravo');
  await expect(cell(page, 'C2')).toHaveCount(0);
  await expect(page.locator('.cell-formula')).toBeDisabled();
  await expect(button(page, 'Clear filter')).toHaveCount(0);
  await expect(button(page, 'Clear sort')).toHaveCount(0);
  await button(page, 'Redo edit').click();
  await expect(cell(page, 'C3')).toHaveText('hide');
  await expect(button(page, 'Filter')).toHaveAttribute('aria-pressed', 'false');
  await expect(button(page, 'Clear sort')).toHaveCount(0);

  // A selection on a surviving column moves back into physical order.
  await button(page, 'Sort column C').click();
  await expect(page.locator('[data-cell^="A"]')).toHaveText(['Site', 'Bravo', 'Alpha', 'Delta']);
  await cell(page, 'A2').click();
  await button(page, 'Undo edit').click();
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('grid').press('ArrowRight');
  await expect(page.getByLabel('Go to cell address')).toHaveValue('B2');
});

test('keeps the current row when redo overtakes a pending undo position lookup', { tag: '@input-compat' }, async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          if (!window.holdPosition || !Number.isInteger(event.data.value?.position)) return;
          event.stopImmediatePropagation();
          window.holdPosition = false;
          window.releasePosition = () => this.dispatchEvent(new MessageEvent('message', { data: event.data }));
        });
      }
    };
  });
  await open(page, 'Register.csv', Buffer.from('Site,Code\nAlpha,01\nBravo,02\n'), 'text/csv');
  await page.getByLabel('First row is a header').check();
  await cell(page, 'B2').click();
  await gridClipboard(page, 'paste', { 'text/plain': '01\tzulu\n02\talpha' });
  await button(page, 'Sort column C').click();
  const sites = page.locator('[data-cell^="A"]');
  await expect(sites).toHaveText(['Site', 'Bravo', 'Alpha']);
  await cell(page, 'A2').click();
  await page.evaluate(() => { window.holdPosition = true; });
  await button(page, 'Undo edit').click();
  await expect.poll(() => page.evaluate(() => Boolean(window.releasePosition))).toBe(true);
  await button(page, 'Redo edit').click();
  await expect(cell(page, 'C2')).toHaveText('zulu');
  await expect(sites).toHaveText(['Site', 'Alpha', 'Bravo']);
  await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => window.releasePosition());
  await page.getByRole('grid').press('Shift+ArrowRight');
  await expect(page.locator('.sheet-status')).toContainText('A2:B2');
});

test('tracks the selected header when undo and redo remove and restore its row', async ({ page }) => {
  await open(page, 'Stations.csv', Buffer.from('Site,Code\nAlpha,01\nBravo,02\n'), 'text/csv');
  await cell(page, 'A3').click();
  await gridClipboard(page, 'paste', { 'text/plain': 'Bravo\t02\nPort\tZone\nDelta\tSouth' });
  await expect(cell(page, 'A4')).toHaveText('Port');
  await button(page, 'Filter').click();
  await page.getByLabel('Keep a header row').check();
  await page.getByLabel('Header row number').fill('4');
  await page.getByLabel('Column (such as B)').fill('A');
  await page.getByLabel('Match value').fill('a');
  await button(page, 'Apply filter').click();
  const header = page.getByLabel('Row 4 is the header');
  await expect(header).toBeChecked();
  await button(page, 'Undo edit').click();
  await expect(cell(page, 'A4')).toHaveCount(0);
  await expect(page.getByLabel('First row is a header')).not.toBeChecked();
  await button(page, 'Export table').click();
  await page.getByLabel('Output format').selectOption('json');
  await expect(page.getByLabel('Use the first row as field names')).not.toBeChecked();
  await button(page, 'Cancel').click();
  await button(page, 'Redo edit').click();
  await expect(header).toBeChecked();
  await expect(cell(page, 'A4')).toHaveText('Port');
});

async function openWideWorksheets(page) {
  const sheets = ['Readings', 'Samples'].map(sheetName => ({
    sheetName, width: 36, layout: { header: true },
    rows: Array.from({ length: 60 }, (_, row) =>
      Array.from({ length: 36 }, (_, col) => text(sheetName + ' ' + (row + 1) + '-' + (col + 1)))),
  }));
  const { blob } = await makeExcel({ sheets });
  await open(page, 'Measurements.xlsx', Buffer.from(await blob.arrayBuffer()));
  return page.getByRole('grid', { name: 'Worksheet cells' });
}

test('opens a wide worksheet at its first column after editing a distant cell on another tab', async ({ page }) => {
  const grid = await openWideWorksheets(page);
  const address = page.getByLabel('Go to cell address');
  await address.fill('AJ60');
  await address.press('Enter');
  await expect(cell(page, 'AJ60')).toBeInViewport();
  await expect(cell(page, 'AJ1')).toBeInViewport();
  await expect(cell(page, 'A1')).not.toBeInViewport();
  await page.keyboard.press('x');
  await page.getByLabel('Edit cell AJ60').fill('Verified');
  await button(page, 'Samples').click();
  await expect(button(page, 'Samples')).toHaveAttribute('aria-current', 'true');
  await expect(address).toHaveValue('A1');
  expect(await grid.evaluate(box => [box.scrollLeft, box.scrollTop])).toEqual([0, 0]);
  await expect(cell(page, 'A1')).toHaveText('Samples 1-1');
  await expect(cell(page, 'A2')).toBeInViewport();
  await button(page, 'Readings').click();
  await expect(cell(page, 'A1')).toHaveText('Readings 1-1');
  await address.fill('AJ60');
  await address.press('Enter');
  await expect(cell(page, 'AJ60')).toHaveText('Verified');
});

test('keeps the same columns and row section when editing a frozen header on a later page', async ({ page }) => {
  const headers = Array.from({ length: 36 }, (_, i) => text('Sample ' + i));
  const rows = [headers, ...Array(9999).fill([]), headers.map((_, i) => number(String(i)))];
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Readings', rows, width: 36, layout: { header: true } }] });
  await open(page, 'Tall and wide.xlsx', Buffer.from(await blob.arrayBuffer()));
  const address = page.getByLabel('Go to cell address');
  await address.fill('AJ1');
  await address.press('Enter');
  await expect(cell(page, 'AJ1')).toBeInViewport();
  await button(page, 'Next 10,000 rows').click();
  await expect(cell(page, 'AJ10001')).toBeInViewport();
  await cell(page, 'AJ1').click();
  await page.keyboard.press('x');
  const editor = page.getByLabel('Edit cell AJ1');
  await expect(editor).toBeFocused();
  await expect(cell(page, 'AJ10001')).toBeInViewport();
  await editor.press('Escape');
  await expect(cell(page, 'AJ1')).toHaveText('Sample 35');
});

test('reveals the selected cell when typing behind the row labels in a wide worksheet', async ({ page }) => {
  const grid = await openWideWorksheets(page);
  await cell(page, 'A2').click();
  await grid.evaluate(box => { box.scrollLeft = box.querySelector('[data-cell="A2"]').offsetWidth; });
  await expect(cell(page, 'A2')).toBeAttached();
  await expect(grid).toBeFocused();
  await page.keyboard.press('x');
  const editor = page.getByLabel('Edit cell A2');
  await expect(editor).toHaveValue('x');
  await expect.poll(() => grid.evaluate(box => box.scrollLeft)).toBe(0);
  await expect(editor).toBeFocused();
  await editor.press('Escape');
  await expect(cell(page, 'A2')).toHaveText('Readings 2-1');
});

test('reveals an invalid draft still mounted behind the frozen rows when switching worksheets', async ({ page }) => {
  const grid = await openWideWorksheets(page);
  await cell(page, 'A2').click();
  await page.keyboard.press('x');
  const editor = page.getByLabel('Edit cell A2');
  const invalid = 'x'.repeat(32_768);
  await editor.fill(invalid);
  const visible = () => editor.evaluate(input => {
    const box = input.getBoundingClientRect();
    return input.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === input;
  });
  await expect.poll(visible).toBe(true);
  await grid.evaluate(box => { box.scrollTop = box.querySelector('[data-cell="A2"]').offsetHeight; });
  await expect.poll(visible).toBe(false);
  await button(page, 'Samples').click();
  await expect(page.getByRole('alert')).toContainText('A cell can hold up to 32,767 characters.');
  await expect(button(page, 'Readings')).toHaveAttribute('aria-current', 'true');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(invalid);
  await expect.poll(visible).toBe(true);
  // A larger scroll unmounts the virtual column entirely.
  await grid.evaluate(box => { box.scrollLeft = box.scrollWidth; });
  await expect(editor).toHaveCount(0);
  await button(page, 'Samples').click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(invalid);
  await expect.poll(visible).toBe(true);
  await editor.fill('Corrected');
  await button(page, 'Samples').click();
  await expect(cell(page, 'A1')).toHaveText('Samples 1-1');
  await button(page, 'Readings').click();
  await expect(cell(page, 'A2')).toHaveText('Corrected');
});

test('blocks selection and export until an invalid inline Excel draft is corrected', async ({ page }) => {
  const { blob } = await makeExcel({ width: 1, rows: [[text('Note')], [text('Before')], [text('Other')]] });
  await open(page, 'Survey.xlsx', Buffer.from(await blob.arrayBuffer()));
  await cell(page, 'A2').click();
  await page.keyboard.press('x');
  const editor = page.getByRole('textbox', { name: 'Edit cell A2', exact: true });
  const invalid = 'x'.repeat(32_768);
  await editor.fill(invalid);
  for (const target of [cell(page, 'A3'), button(page, 'Export table')]) {
    await target.click();
    await expect(page.getByRole('alert')).toContainText('A cell can hold up to 32,767 characters.');
    await expect(editor).toHaveValue(invalid);
    await expect(editor).toBeFocused();
    await expect(cell(page, 'A2')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await editor.fill('Corrected');
  await cell(page, 'A3').click();
  await expect(cell(page, 'A3')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'A2')).toHaveText('Corrected');
  await button(page, 'Undo edit').click();
  await expect(cell(page, 'A2')).toHaveText('Before');
});

test('keeps an invalid inline Excel cell available to correct before downloading', async ({ page }, proof) => {
  const { blob } = await makeExcel({ width: 1, rows: [[text('Note')], [text('Before')]] });
  await open(page, 'Retry.xlsx', Buffer.from(await blob.arrayBuffer()));
  const target = cell(page, 'A2');
  await target.click();
  await page.keyboard.press('x');
  const editor = page.getByRole('textbox', { name: 'Edit cell A2', exact: true });
  const invalid = 'x'.repeat(32_768);
  await editor.fill(invalid);

  const downloaded = [];
  page.on('download', (file) => downloaded.push(file.suggestedFilename()));
  await button(page, 'Download copy').click();
  await expect(page.getByRole('alert')).toContainText('A cell can hold up to 32,767 characters.');
  await expect(editor).toHaveValue(invalid);
  await expect(editor).toBeFocused();
  await expect(button(page, 'Undo edit')).toBeDisabled();
  expect(downloaded).toEqual([]);

  await editor.fill('Corrected');
  const corrected = await download(page, 'Download copy');
  await writeFile(proof.outputPath('inline-retried.xlsx'), corrected.buffer);
  const { book } = await Workbook.open(new File([corrected.buffer], corrected.name));
  expect(book.value({ row: 1, col: 0 }).text).toBe('Corrected');
  expect(corrected.name).toBe('Retry.edited.xlsx');
  expect(downloaded).toEqual([corrected.name]);
});

test('announces workbook undo and redo on another sheet without leaving the current sheet', async ({ page }) => {
  const inventory = 'Inventory – محطة';
  const { blob } = await makeExcel({ sheets: [
    { sheetName: 'Receiving', width: 2, rows: [['Code', 'Note'], ['007', 'Awaiting seals']].map((row) => row.map(text)) },
    { sheetName: inventory, width: 2, rows: [['Code', 'Note'], ['040', 'Count crib']].map((row) => row.map(text)) },
  ] });
  await open(page, 'Harbour.xlsx', Buffer.from(await blob.arrayBuffer()));
  async function edit(note) {
    await cell(page, 'B2').dblclick();
    await page.getByLabel('Cell value').fill(note);
    await button(page, 'Apply cell edit').click();
    await expect(cell(page, 'B2')).toHaveText(note);
  }
  const receiving = button(page, 'Receiving');
  const other = button(page, inventory);
  const status = page.locator('.sheet-status').getByRole('status');
  const dirty = page.getByText('Unsaved changes', { exact: true });
  await edit('Seals confirmed');
  await other.click();
  await expect(cell(page, 'B2')).toHaveText('Count crib');
  await edit('Count signed off');
  await receiving.click();
  await expect(cell(page, 'B2')).toHaveText('Seals confirmed');

  await page.keyboard.press('Control+z');
  await expect(status).toHaveText('Undid an edit on ' + inventory + '.');
  await expect(status.locator('bdi')).toHaveText(inventory);
  await expect(status).toBeInViewport();
  await expect(receiving).toHaveAttribute('aria-current', 'true');
  await expect(cell(page, 'B2')).toHaveText('Seals confirmed');
  await expect(dirty).toBeVisible();

  await page.keyboard.press('Control+z');
  await expect(cell(page, 'B2')).toHaveText('Awaiting seals');
  await expect(dirty).toHaveCount(0);
  await expect(status).toBeEmpty();
  await page.keyboard.press('Control+Shift+z');
  await expect(cell(page, 'B2')).toHaveText('Seals confirmed');
  await expect(status).toBeEmpty();

  await page.keyboard.press('Control+Shift+z');
  await expect(status).toHaveText('Redid an edit on ' + inventory + '.');
  await expect(receiving).toHaveAttribute('aria-current', 'true');
  await expect(dirty).toBeVisible();
  await other.click();
  await expect(cell(page, 'B2')).toHaveText('Count signed off');
  await expect(status).toBeEmpty();
});

test('keeps an unchanged native Excel error and allows explicit conversion to text', async ({ page }) => {
  const { blob } = await makeExcel({ sheetName: 'Dispatch', width: 2, rows: [
    [text('Reading'), text('Note')], [{ type: 'e', raw: '#N/A' }, text('Pending')],
  ] });
  await open(page, 'Dispatch.xlsx', Buffer.from(await blob.arrayBuffer()));
  const editor = page.getByRole('dialog', { name: 'Cell A2', exact: true });
  const kind = editor.getByLabel('Value type');
  const field = editor.getByLabel('Cell value');
  await expect(cell(page, 'A2')).toHaveClass(/type-e/u);
  await cell(page, 'A2').click();
  await page.keyboard.press('x');
  const draft = page.getByRole('textbox', { name: 'Edit cell A2', exact: true });
  await draft.fill('Earlier inline draft');
  await page.locator('.cell-formula').click();
  await expect(kind).toHaveValue('e');
  await button(editor, 'Apply cell edit').click();
  await expect(editor).toBeHidden();
  await expect(draft).toHaveCount(0);
  await expect(cell(page, 'A2')).toHaveClass(/type-e/u);
  expect((await download(page, 'Download copy')).buffer).toEqual(Buffer.from(await blob.arrayBuffer()));

  await cell(page, 'A2').dblclick();
  await field.fill('Replaced reading');
  await expect(kind).toHaveValue('s');
  await kind.selectOption('e');
  await expect(field).toHaveValue('#N/A');
  await kind.selectOption('s');
  await button(editor, 'Apply cell edit').click();
  await expect(cell(page, 'A2')).toHaveClass(/type-s/u);
  const output = await download(page, 'Download copy');
  const { book } = await Workbook.open(new File([output.buffer], output.name, { type: mime }));
  expect(book.get(1, 0)).toEqual(text('#N/A'));
});

test('invalidates old formula results across sheets and restores the original workbook on undo', async ({ page }) => {
  const { read, utils, write } = await import('xlsx');
  const { ZipReader, BlobReader, TextWriter } = await import('@zip.js/zip.js');
  const source = utils.book_new();
  utils.book_append_sheet(source, utils.aoa_to_sheet([['Item', 'Pieces'], ['Cedar box', 8]]), 'Orders');
  const dispatch = utils.aoa_to_sheet([['Total'], [16]]);
  dispatch.A2.f = 'Orders!B2*2';
  utils.book_append_sheet(source, dispatch, 'Dispatch');
  const buffer = write(source, { type: 'buffer', bookType: 'xlsx' });
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'orders.xlsx', mimeType: mime, buffer });
  await expect(cell(page, 'B2')).toHaveText('8');
  await cell(page, 'B2').click();
  await page.locator('.cell-formula').click();
  await page.getByRole('dialog', { name: 'Cell B2', exact: true }).locator('textarea').fill('9');
  await button(page, 'Apply cell edit').click();
  await expect(cell(page, 'B2')).toHaveText('9');
  await button(page, 'Dispatch').click();
  await expect(cell(page, 'A2')).toHaveText('Result needs recalculation');
  await expect(page.locator('.spreadsheet')).toContainText(/recalculat|out of date|outdated|stale/iu);

  await button(page, 'Export table').click();
  const exporter = page.getByRole('dialog', { name: 'Export table', exact: true });
  await exporter.getByLabel('Output format').selectOption('csv');
  await expect(exporter).toContainText(/recalculat|out of date|outdated|stale/iu);
  await exporter.getByLabel('Export scope').selectOption('range');
  await exporter.getByLabel('Range address').fill('A2');
  const csv = await download(page, 'Download export');
  expect(csv.buffer.toString('utf8')).toBe('\uFEFF""\r\n');

  const copy = await download(page, 'Download copy');
  const saved = read(copy.buffer);
  expect(saved.SheetNames).toEqual(['Orders', 'Dispatch']);
  expect(saved.Sheets.Orders.B2).toMatchObject({ t: 'n', v: 9 });
  const archive = new ZipReader(new BlobReader(new Blob([copy.buffer])));
  try {
    const entries = await archive.getEntries();
    const xml = async (name) => entries.find((entry) => entry.filename === name).getData(new TextWriter());
    const sheet = await xml('xl/worksheets/sheet2.xml');
    const formula = /<c\b(?=[^>]*\br="A2")[^>]*>[\s\S]*?<\/c>/u.exec(sheet)[0];
    expect(formula).toContain('<f>Orders!B2*2</f>');
    expect(formula).not.toMatch(/<v[^>]*>16<\/v>/u);
    expect(await xml('xl/workbook.xml')).toMatch(/fullCalcOnLoad="1"/u);
  } finally { await archive.close(); }

  await button(page, 'Undo edit').click();
  await expect(cell(page, 'A2')).toHaveText('16');
  const restored = await download(page, 'Download copy');
  expect(restored.buffer).toEqual(buffer);
  await button(page, 'Redo edit').click();
  await expect(cell(page, 'A2')).toHaveText('Result needs recalculation');
});

test('keeps edits before the stored worksheet range in the downloaded XLSX', async ({ page }) => {
  const { read, utils, write } = await import('xlsx');
  const source = utils.book_new();
  utils.book_append_sheet(source, { B2: { t: 's', v: 'Oak' }, '!ref': 'B2:B2' }, 'Inventory');
  const buffer = write(source, { type: 'buffer', bookType: 'xlsx' });
  expect(read(buffer).Sheets.Inventory['!ref']).toBe('B2');
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'inventory.xlsx', mimeType: mime, buffer });
  await expect(cell(page, 'B2')).toHaveText('Oak');
  await cell(page, 'A1').dblclick();
  await page.getByLabel('Cell value').fill('New header');
  await button(page, 'Apply cell edit').click();
  await expect(cell(page, 'A1')).toHaveText('New header');
  const copy = await download(page, 'Download copy');
  expect(copy.name).toBe('inventory.edited.xlsx');
  const sheet = read(copy.buffer).Sheets.Inventory;
  expect(sheet['!ref']).toBe('A1:B2');
  const rows = utils.sheet_to_json(sheet, { header: 1, defval: null });
  expect(rows).toEqual([['New header', null], [null, 'Oak']]);
});

test('reopens an edited single-column CSV with a literal comma in its first cell', async ({ page }) => {
  const route = './csv-viewer-en.html';
  await page.goto(route);
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({
    name: 'trees.csv', mimeType: 'text/csv', buffer: Buffer.from('Title\nOak\n'),
  });
  await cell(page, 'A1').dblclick();
  await page.getByLabel('Cell value').fill('Cedar, Pine');
  await button(page, 'Apply cell edit').click();
  await expect(cell(page, 'A1')).toHaveText('Cedar, Pine');
  const copy = await download(page, 'Download copy');
  expect(copy.name).toBe('trees.edited.csv');
  await expect(button(page, 'Download copy')).toBeEnabled();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
  await picker.setFiles({ name: copy.name, mimeType: 'text/csv', buffer: copy.buffer });
  await confirmDiscard(page);
  await expect(page.getByRole('heading', { name: 'trees.edited', exact: true })).toBeVisible();
  await expect(cell(page, 'A1')).toHaveText('Cedar, Pine');
  await expect(cell(page, 'A2')).toHaveText('Oak');
  await expect(page.getByRole('grid', { name: 'Worksheet cells' })).toHaveAttribute('aria-colcount', '2');
  expect(copy.buffer.toString('utf8')).toBe('\uFEFF"Cedar, Pine"\r\nOak\r\n');
  await expect(page).toHaveURL(new URL(route, page.url()).href);
});

test('opens a Windows-1252 CSV ending in an accented letter without replacing the original', async ({ page }) => {
  const bytes = Buffer.from('Code;Branch\r\n0017;Café\r\n', 'latin1');
  await open(page, 'Branches.csv', bytes, 'text/csv');
  await expect(cell(page, 'B2')).toHaveText('Café');
  await expect(page.getByRole('status').filter({ hasText: 'Windows-1252' })).toBeVisible();
  expect((await download(page, 'Download copy')).buffer).toEqual(bytes);
  await button(page, 'Open UTF-8 copy').click();
  const copy = page.getByRole('dialog', { name: 'Open UTF-8 copy' });
  await expect(copy.getByLabel('Original file encoding')).toHaveValue('windows-1252');
  await expect(copy.locator('.sheet-encoding-example')).toContainText('Café');
  await button(copy, 'Open UTF-8 copy').click();
  await expect(page.getByRole('heading', { name: 'Branches.utf8', exact: true })).toBeVisible();
  expect((await download(page, 'Download copy')).buffer).toEqual(Buffer.from('\uFEFFCode;Branch\r\n0017;Café\r\n'));
});

test('corrects ambiguous Windows-1252 text in the CSV converter before the first Excel download', async ({ page }) => {
  await page.goto('./csv-to-excel-en.html');
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({
    name: 'Branches.csv', mimeType: 'text/csv', buffer: Buffer.from('Code;Branch\r\n0017;München\r\n', 'latin1'),
  });
  const exporter = page.getByRole('dialog', { name: 'Export table' });
  const copy = page.getByRole('dialog', { name: 'Open UTF-8 copy' });
  await expect(exporter).toContainText('Windows-1252');
  await exporter.getByLabel('Export scope').selectOption('view');
  await button(exporter, 'Open UTF-8 copy').click();
  await button(copy, 'Cancel').click();
  await expect(exporter.getByLabel('Export scope')).toHaveValue('view');
  await button(exporter, 'Open UTF-8 copy').click();
  await copy.getByLabel('Original file encoding').selectOption('gb18030');
  await expect(copy.locator('.sheet-encoding-example')).not.toContainText('München');
  await copy.getByLabel('Original file encoding').selectOption('windows-1252');
  await expect(copy.locator('.sheet-encoding-example')).toContainText('München');
  await button(copy, 'Open UTF-8 copy').click();
  await expect(exporter).toBeVisible();
  await expect(exporter.getByLabel('Output format')).toHaveValue('xlsx');
  await expect(button(exporter, 'Open UTF-8 copy')).toHaveCount(0);
  const result = await download(page, 'Download export');
  const { book } = await Workbook.open(new File([result.buffer], result.name));
  expect(book.value({ row: 1, col: 0 }).text).toBe('0017');
  expect(book.value({ row: 1, col: 1 }).text).toBe('München');
});

test('shows the encoding used for a legacy CSV and keeps its unedited download byte-exact', async ({ page }) => {
  const message = 'GB18030';
  const legacy = Buffer.concat([Buffer.from('Code,Station\r\n00017,'), Buffer.from([0xb2, 0xd6, 0xbf, 0xe2]), Buffer.from('\r\n')]);
  await open(page, 'Station legacy.csv', legacy, 'text/csv');
  const notice = page.getByRole('status').filter({ hasText: message });
  await expect(notice).toBeVisible();
  await expect(cell(page, 'B2')).toHaveText('仓库');
  const original = await download(page, 'Download copy');
  expect(original.buffer).toEqual(legacy);

  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
  const utf8 = Buffer.from('Code,Station\r\n00017,仓库\r\n');
  await picker.setFiles({ name: 'Station UTF-8.csv', mimeType: 'text/csv', buffer: utf8 });
  await expect(page.getByRole('heading', { name: 'Station UTF-8', exact: true })).toBeVisible();
  await expect(cell(page, 'B2')).toHaveText('仓库');
  await expect(notice).toHaveCount(0);
});

test('names the actual worksheet clipboard format for keyboard copying', async ({ page, context }) => {
  const source = 'Code,Volume\n0088,3\n0121,5\n';
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page, 'Volume.csv', Buffer.from(source), 'text/csv');
  const launch = button(page, 'Export table');
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  const format = dialog.getByLabel('Output format');
  await launch.press('Enter');
  await format.selectOption('csv');
  await dialog.getByLabel('Export scope').selectOption('sheet');
  const copyTsv = button(dialog, 'Copy (TSV)');
  await expect(copyTsv).toBeVisible();
  await copyTsv.press('Enter');
  await expect(dialog).toBeHidden();
  const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
  expect(await readClipboard()).toBe('Code\tVolume\r\n0088\t3\r\n0121\t5\r\n');

  await launch.press('Enter');
  await format.selectOption('jsonl');
  await dialog.getByRole('checkbox', { name: 'Use the first row as field names', exact: true }).check();
  const copyJsonl = button(dialog, 'Copy (JSONL)');
  await expect(copyJsonl).toBeVisible();
  await copyJsonl.press('Enter');
  await expect(dialog).toBeHidden();
  expect((await readClipboard()).trimEnd().split('\n').map((row) => JSON.parse(row)).map(({ Code }) => Code)).toEqual(['0088', '0121']);
});

test('returns focus to an out-of-range worksheet export address for keyboard retry', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const issues = window.rangeExportIssues = [];
    window.Worker = class extends NativeWorker {
      constructor(source, options) {
        super(source, options);
        const filename = new URL(source, location.href).pathname.split('/').at(-1);
        if (!filename.startsWith('book.worker')) return;
        const delivered = new Set();
        this.addEventListener('message', (event) => {
          const { data } = event;
          if (data.error?.issue !== 'sheet-range-extent' || delivered.has(data.id)) return;
          event.stopImmediatePropagation();
          delivered.add(data.id);
          issues.push(() => this.dispatchEvent(new MessageEvent('message', { data })));
        });
      }
    };
  });
  const { blob } = await makeExcel({ sheetName: 'Routes', width: 3,
    rows: [[text('Item'), text('Status'), text('Code')], [text('North'), text('Active'), text('0028')]] });
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'Routes.xlsx', mimeType: mime,
    buffer: Buffer.from(await blob.arrayBuffer()) });
  await expect(cell(page, 'C2')).toHaveText('0028');
  await button(page, 'Export table').click();
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  const format = dialog.getByLabel('Output format');
  const scope = dialog.getByLabel('Export scope');
  const range = dialog.getByLabel('Range address');
  const header = dialog.getByLabel('Use the first row as field names');
  const cleanup = dialog.getByText('Clean exported data', { exact: true });
  const omitEmpty = dialog.getByLabel('Remove empty rows');
  const distinct = dialog.getByLabel('Remove duplicate rows');
  const primary = button(dialog, 'Download export');
  const error = dialog.getByRole('alert').filter({ hasText: 'The selected range is outside this worksheet.' });
  await format.selectOption('json');
  await scope.selectOption('range');
  await range.fill('A1:C2000');
  await header.check();
  await cleanup.click();
  await omitEmpty.check();

  async function submit(attempt) {
    await primary.press('Enter');
    await page.waitForFunction((index) => window.rangeExportIssues.length > index, attempt);
  }
  const deliver = (attempt) => page.evaluate((index) => window.rangeExportIssues[index](), attempt);
  await submit(0);
  const settings = [format, scope, range, header, omitEmpty, distinct];
  for (const setting of settings) await expect(setting).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await cleanup.focus();
  await deliver(0);
  await expect(error).toBeVisible();
  await expect(primary).toBeEnabled();
  for (const setting of settings) await expect(setting).toBeEnabled();
  await expect(format).toHaveValue('json');
  await expect(scope).toHaveValue('range');
  await expect(range).toHaveValue('A1:C2000');
  await expect(header).toBeChecked();
  await expect(omitEmpty).toBeChecked();
  await expect(distinct).not.toBeChecked();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(cleanup).toBeFocused();

  await format.selectOption('xlsx');
  await expect(error).toHaveCount(0);
  await expect(range).toHaveValue('A1:C2000');
  await submit(1);
  await deliver(1);
  await expect(error).toBeVisible();
  await expect(range).toBeFocused();
  await expect(range).toHaveValue('A1:C2000');
  await expect(format).toHaveValue('xlsx');
  await expect(scope).toHaveValue('range');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('A1:C2');
  await expect(error).toHaveCount(0);
  const [saved] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  if (process.env.STRATA_SAVE_EVIDENCE) await saved.saveAs(testInfo.outputPath('corrected-range.xlsx'));
  const workbook = await Workbook.open(new File([await readFile(await saved.path())], saved.suggestedFilename()));
  expect(workbook.book.value({ row: 1, col: 2 }).text).toBe('0028');
  await expect(dialog).toHaveCount(0);
});

for (const format of ['csv', 'tsv']) {
  test('explains the full ' + format.toUpperCase() + ' copy and reads back the selected-range export', async ({ page }) => {
    const separator = format === 'csv' ? ',' : '\t';
    const mimeType = format === 'csv' ? 'text/csv' : 'text/tab-separated-values';
    const source = [['Adjustment', 'Note'], ['-7.500', 'Pending'], ['+00103', 'Retained row']];
    const delimited = (rows) => '\uFEFF' + rows.map((row) => row.join(separator)).join('\r\n') + '\r\n';
    await page.goto('./csv-viewer-en.html');
    await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({
      name: 'adjustments.' + format, mimeType, buffer: Buffer.from(delimited(source)),
    });
    await cell(page, 'B2').dblclick();
    await page.getByLabel('Cell value').fill('Reviewed');
    await button(page, 'Apply cell edit').click();
    await expect(cell(page, 'B2')).toHaveText('Reviewed');

    await button(page, 'Export table').click();
    const exporter = page.getByRole('dialog', { name: 'Export table', exact: true });
    const description = 'Download copy saves the entire file in ' + format.toUpperCase() + '. Choose the format and scope for this export.';
    await expect(exporter).toContainText(description);
    await exporter.getByLabel('Output format').selectOption(format === 'csv' ? 'tsv' : 'csv');
    await expect(exporter).toContainText(description);
    await expect(exporter).not.toContainText('Exports use the formula results saved in the workbook.');
    await exporter.getByLabel('Output format').selectOption(format);
    await exporter.getByLabel('Export scope').selectOption('range');
    await exporter.getByLabel('Range address').fill('A2:B2');
    const exported = await download(page, 'Download export');
    expect(exported.buffer.toString('utf8')).toBe(delimited([['-7.500', 'Reviewed']]));
    const { book: exportedBook } = await Workbook.open(new File([exported.buffer], exported.name));
    expect(exportedBook.value({ row: 0, col: 0 }).text).toBe('-7.500');

    const copy = await download(page, 'Download copy');
    expect(copy.name).toBe('adjustments.edited.' + format);
    expect(copy.buffer.toString('utf8')).toBe(delimited([source[0], ['-7.500', 'Reviewed'], source[2]]));
    await expect(button(page, 'Download copy')).toBeEnabled();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
    await picker.setFiles({ name: copy.name, mimeType, buffer: copy.buffer });
    await confirmDiscard(page);
    await expect(page.getByRole('heading', { name: 'adjustments.edited', exact: true })).toBeVisible();
    await expect(cell(page, 'A2')).toHaveText('-7.500');
    await expect(cell(page, 'B2')).toHaveText('Reviewed');
    await expect(cell(page, 'A3')).toHaveText('+00103');
  });
}

test('keeps recognized CSV headers visible during sort and scroll and fits twelve ordinary columns', async ({ page }) => {
  const names = ['Order', 'Date', 'Customer', 'City', 'Product', 'Qty', 'Price', 'Total', 'Status', 'Channel', 'Payment', 'Region'];
  const rows = Array.from({ length: 1000 }, (_, i) =>
    ['O' + (i + 1), '2026-11-28', 'River Co', 'Oslo', 'Tea', 1000 - i, '12.50', '125.00', 'Paid', 'Web', 'Card', 'North']);
  const original = Buffer.from([names, ...rows].map(row => row.join(',')).join('\n') + '\n');
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, 'orders.csv', original, 'text/csv');
  const grid = page.getByRole('grid', { name: 'Worksheet cells' });
  const header = page.getByRole('checkbox', { name: 'First row is a header' });
  await expect(header).toBeChecked();
  for (const label of names) await expect(grid.getByRole('columnheader', { name: label, exact: true })).toBeInViewport();
  await button(grid, 'Sort column F').click();
  await expect(cell(page, 'A1001')).toHaveText('O1000');
  await expect(grid.locator('.sheet-row:not(.sheet-data-header)').first()).toContainText('O1000');
  const frozen = grid.getByRole('columnheader', { name: 'Qty', exact: true });
  const top = (await frozen.boundingBox()).y;
  await grid.evaluate(element => { element.scrollTop = 750; });
  await expect.poll(async () => (await frozen.boundingBox()).y).toBeCloseTo(top, 0);

  const divider = grid.getByRole('separator', { name: 'A', exact: true });
  const originalWidth = Number(await divider.getAttribute('aria-valuenow'));
  const box = await divider.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2);
  await page.mouse.up();
  await expect(divider).toHaveAttribute('aria-valuenow', String(originalWidth + 40));
  await divider.dblclick();
  await expect(divider).toHaveAttribute('aria-valuenow', String(originalWidth));
  await page.getByLabel('Go to cell address').fill('A1001');
  await button(page, 'Go').click();
  await expect(grid).toBeFocused();
  await divider.focus();
  await divider.press('ArrowRight');
  await divider.press('ArrowRight');
  await expect(divider).toBeFocused();
  await expect(divider).toHaveAttribute('aria-valuenow', String(originalWidth + 16));
  await divider.press('Home');
  await expect(divider).toHaveAttribute('aria-valuenow', String(originalWidth));

  await header.click();
  await expect(frozen).toHaveCount(0);
  await expect(header).not.toBeChecked();
  expect((await download(page, 'Download copy')).buffer).toEqual(original);
});

test('renders past forty narrow worksheet columns in one wide viewport', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 1080 });
  const table = [
    Array.from({ length: 50 }, (_, col) => 'H' + col),
    Array.from({ length: 50 }, (_, col) => col),
  ].map(row => row.join(',')).join('\n');
  await open(page, 'wide.csv', Buffer.from(table), 'text/csv');
  // Exercise the shared grid in a wider container than the public workspace uses by default.
  await page.addStyleTag({ content: '.workspace { max-width: none; }' });
  await expect(cell(page, 'AX1')).toHaveText('H49');
  await expect(cell(page, 'AX2')).toHaveText('49');
  await expect(cell(page, 'AX2')).toBeInViewport();
});

test('offers JSONL in the same spreadsheet dialog when a JSON copy is above the opening limit', async ({ page }, proof) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const note = '港'.repeat(30_000);
  const rows = [[text('Dispatch ID'), text('Notes')], ...Array.from({ length: 560 }, (_, index) =>
    [text(String(index + 1).padStart(6, '0')), text(note + (index + 1))])];
  const { blob } = await makeExcel({ width: 2, rows });
  await page.goto('./excel-viewer-en.html');
  await page.getByLabel('Choose Excel file', { exact: true }).setInputFiles({ name: 'dispatch.xlsx', mimeType: mime,
    buffer: Buffer.from(await blob.arrayBuffer()) });
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  const range = dialog.getByLabel('Range address');
  const header = dialog.getByLabel('Use the first row as field names');

  async function tryLargeJson() {
    await button(page, 'Export table').click();
    await dialog.getByLabel('Output format').selectOption('json');
    await dialog.getByLabel('Export scope').selectOption('range');
    await range.fill('A1:B561');
    await header.check();
    await dialog.getByRole('button', { name: /^Open in /u }).press('Enter');
    await expect(dialog.getByRole('alert')).toContainText('This JSON copy exceeds the 50.3 MB opening limit.');
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(range).toHaveValue('A1:B561');
    await expect(header).toBeChecked();
    await expect(button(dialog, 'Open as JSONL')).toBeFocused();
  }

  await tryLargeJson();
  const json = await download(page, 'Download export');
  expect(json.name).toMatch(/\.json$/u);
  expect(json.buffer.length).toBeGreaterThan(48 * 1024 * 1024);
  const array = JSON.parse(json.buffer.toString('utf8'));
  expect(array).toHaveLength(560);
  expect(array.at(-1)).toEqual({ 'Dispatch ID': '000560', Notes: note + '560' });
  await expect(dialog).toHaveCount(0);

  await tryLargeJson();
  await button(dialog, 'Open as JSONL').click();
  await expect(dialog).toHaveCount(0, { timeout: 30_000 });
  const jsonl = await download(page, 'Download copy');
  expect(jsonl.name).toMatch(/\.jsonl$/u);
  const records = jsonl.buffer.toString('utf8').trimEnd().split('\n');
  expect(records).toHaveLength(array.length);
  expect(JSON.parse(records[0])).toEqual(array[0]);
  expect(JSON.parse(records.at(-1))).toEqual(array.at(-1));
  await proof.attach('export readback', { body: JSON.stringify({ jsonBytes: json.buffer.length,
    jsonlBytes: jsonl.buffer.length, rows: records.length, first: array[0]['Dispatch ID'], last: array.at(-1)['Dispatch ID'] }),
  contentType: 'application/json' });
});

test('keeps filtered CSV export scope distinct from a physical range and the whole file', async ({ page }) => {
  const rows = [['Code', 'State', 'Note'], ['00017', 'keep', '東京'], ['00018', 'archive', 'Hidden row'], ['00019', 'keep', 'دبي']];
  for (let number = 20; number < 260; number++) {
    rows.push([String(number).padStart(5, '0'), number % 2 ? 'keep' : 'archive', 'Row ' + number]);
  }
  const original = Buffer.from(rows.map((row) => row.join(';')).join('\r\n') + '\r\n');
  const matching = rows.filter((row, index) => index === 0 || row[1] === 'keep');
  const expectedCsv = (values) => '\uFEFF' + values.map((row) => row.join(',')).join('\r\n') + '\r\n';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./csv-viewer-en.html');
  await expect(page.locator('.tool-instructions')).toContainText('choose “Current view” in “Export table”');
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({ name: 'dispatch.csv', mimeType: 'text/csv', buffer: original });
  await button(page, 'Filter').click();
  await page.getByLabel('Column (such as B)').fill('B');
  await page.getByLabel('Match value').fill('keep');
  await page.getByLabel('Keep a header row').check();
  await button(page, 'Apply filter').click();
  await expect(button(page, 'Clear filter')).toHaveText('1 filter condition');
  await expect(cell(page, 'A1')).toHaveText('Code');
  await expect(cell(page, 'A3')).toHaveCount(0);
  await expect(cell(page, 'A' + rows.length)).toHaveCount(0);
  expect((await download(page, 'Download copy')).buffer).toEqual(original);

  const exportScope = async () => {
    await button(page, 'Export table').click();
    const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
    await dialog.getByLabel('Output format').selectOption('csv');
    return dialog.getByLabel('Export scope');
  };
  await expect(await exportScope()).toHaveValue('view');
  expect((await download(page, 'Download export')).buffer.toString('utf8')).toBe(expectedCsv(matching));

  const complete = await exportScope();
  await complete.selectOption('sheet');
  expect((await download(page, 'Download export')).buffer.toString('utf8')).toBe(expectedCsv(rows));

  await cell(page, 'A2').click();
  await cell(page, 'C4').click({ modifiers: ['Shift'] });
  await expect(await exportScope()).toHaveValue('range');
  await expect(page.getByLabel('Range address')).toHaveValue('A2:C4');
  expect((await download(page, 'Download export')).buffer.toString('utf8')).toBe(expectedCsv(rows.slice(1, 4)));
  await expect(await exportScope()).toHaveValue('range');
  await page.getByLabel('Output format').selectOption('jsonl');
  await expect(page.getByLabel('Use the first row as field names')).not.toBeChecked();
  const rangeJsonl = (await download(page, 'Download export')).buffer.toString('utf8').trim().split('\n').map(JSON.parse);
  expect(rangeJsonl).toEqual(rows.slice(1, 4));
});

test('exports all requested rows with JSON field names from the chosen range start', async ({ page }) => {
  const original = Buffer.from('Device,Code\r\nNorth,00007\r\nSection,Label\r\nSouth,00011\r\nWest,00013\r\n');
  await page.goto('./csv-viewer-en.html');
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({
    name: 'device-register.csv', mimeType: 'text/csv', buffer: original,
  });
  await button(page, 'Filter').click();
  await page.getByLabel('Keep a header row').check();
  await page.getByLabel('Header row number').fill('3');
  await page.getByLabel('Column (such as B)').fill('B');
  await page.getByLabel('Match value').fill('00');
  await button(page, 'Apply filter').click();
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  const records = [
    { Device: 'North', Code: '00007' }, { Device: 'Section', Code: 'Label' },
    { Device: 'South', Code: '00011' }, { Device: 'West', Code: '00013' },
  ];
  for (const format of ['json', 'jsonl']) {
    await button(page, 'Export table').click();
    await dialog.getByLabel('Output format').selectOption(format);
    await dialog.getByLabel('Export scope').selectOption('range');
    await dialog.getByLabel('Range address').fill('A1:B5');
    const header = dialog.getByLabel('Use the first row as field names');
    await expect(header).not.toBeChecked();
    await header.check();
    const result = await download(page, 'Download export');
    if (format === 'json') expect(JSON.parse(result.buffer.toString('utf8'))).toEqual(records);
    else expect(result.buffer.toString('utf8')).toBe(records.map((record) => JSON.stringify(record) + '\n').join(''));
  }
  expect((await download(page, 'Download copy')).buffer).toEqual(original);
});

test('finds comma decimals with the Polish numeric filter and exports their original text', async ({ page }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/pl.json', import.meta.url), 'utf8'));
  const original = Buffer.from('Device;Reading\r\n00017;12,75\r\n00019;10,500000000000000001\r\n' +
    '00021;14.50\r\n00023;10,50\r\n00029;9,50');
  await page.goto('./csv-viewer-pl.html');
  await page.getByLabel(messages['Choose CSV or TSV file'], { exact: true }).setInputFiles({
    name: 'local-readings.csv', mimeType: 'text/csv', buffer: original,
  });
  await button(page, messages.Filter).click();
  const filter = page.getByRole('dialog', { name: messages['Filter worksheet'], exact: true });
  await filter.getByLabel(messages['Keep a header row'], { exact: true }).check();
  await filter.getByLabel(messages['Column (such as B)'], { exact: true }).fill('B');
  await filter.locator('select').filter({ has: page.locator('option[value="above"]') }).selectOption('above');
  await filter.getByLabel(messages['Match value'], { exact: true }).fill('10,50');
  await button(page, messages['Apply filter']).click();
  await expect(cell(page, 'A2')).toHaveText('00017');
  await expect(cell(page, 'A3')).toHaveText('00019');
  await expect(cell(page, 'A5')).toHaveCount(0);
  await button(page, messages['Export table']).click();
  const exporter = page.getByRole('dialog', { name: messages['Export table'], exact: true });
  await exporter.getByLabel(messages['Output format']).selectOption('jsonl');
  const result = await download(page, messages['Download export']);
  expect(result.buffer.toString('utf8')).toBe(['{"Device":"00017","Reading":"12,75"}',
    '{"Device":"00019","Reading":"10,500000000000000001"}',
    '{"Device":"00021","Reading":"14.50"}'].join('\n') + '\n');
  expect((await download(page, messages['Download copy'])).buffer).toEqual(original);
});

test('filters, finds a late cell, and exports spreadsheet rows to JSONL', async ({ page }) => {
  const records = ['Name,Code', ...Array.from({ length: 12_505 }, (_, i) => 'Row ' + (i + 1) + ',' + (i === 12_498 ? 'TARGET-008' : 'REGULAR'))];
  await open(page, 'large.csv', Buffer.from(records.join('\n')), 'text/csv');
  const header = page.getByRole('checkbox', { name: 'First row is a header' });
  await expect(header).not.toBeChecked();
  await header.click();
  await expect(header).toBeChecked();
  expect(await page.locator('.sheet-cell').count()).toBeLessThan(200);
  await page.getByLabel('Find in this sheet').fill('TARGET-008');
  await button(page, 'Find').click();
  await expect(cell(page, 'B12500')).toHaveText('TARGET-008');
  await expect(page.getByRole('columnheader', { name: 'Code', exact: true })).toBeInViewport();
  await button(page, 'Filter').click();
  await page.getByLabel('Column (such as B)').fill('B');
  await page.getByLabel('Match value').fill('TARGET');
  await page.getByLabel('Keep a header row').check();
  await button(page, 'Apply filter').click();
  await expect(page.locator('.sheet-status')).toContainText('2 / 12,506 rows');
  await expect(cell(page, 'B12500')).toHaveText('TARGET-008');
  await button(page, 'Export table').click();
  await page.getByLabel('Output format').selectOption('jsonl');
  const saved = await download(page, 'Download export');
  expect(JSON.parse(saved.buffer.toString('utf8'))).toEqual({ Name: 'Row 12499', Code: 'TARGET-008' });
});

test('retains signed numbers when downloading and reopening a filtered CSV', async ({ page }, proof) => {
  const rows = [
    'Reference,Disposition,Net kg,Notes',
    '000017,Ready,-42.00,-1+4',
    '9007199254740993,Ready,-2.5e0,Confirmed',
    ',Ready,-.5,"East \"\"Door\"\"\r\nLower dock"',
    '000021,Hold,8.5,Hold',
  ];
  const original = Buffer.from(rows.join('\r\n') + '\r\n');
  const status = page.locator('.sheet-status');
  const filter = page.getByRole('dialog', { name: 'Filter worksheet', exact: true });
  const exporter = page.getByRole('dialog', { name: 'Export table', exact: true });

  async function filterNegative() {
    await button(page, 'Filter').click();
    await filter.getByLabel('Keep a header row').check();
    await filter.getByLabel('Column (such as B)').fill('C');
    await filter.getByRole('combobox', { name: /^Condition/u }).selectOption('below');
    await filter.getByLabel('Match value').fill('0');
    await button(filter, 'Apply filter').click();
  }

  await open(page, 'Dock measurements.csv', original, 'text/csv');
  await filterNegative();
  await expect(status).toContainText('4 / 5 rows');
  await button(page, 'Export table').click();
  await exporter.getByLabel('Output format').selectOption('csv');
  await exporter.getByLabel('Export scope').selectOption('view');
  const result = await download(page, 'Download export');
  await expect(exporter).toBeHidden();
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(proof.outputPath('filtered-dock.csv'), result.buffer);

  await open(page, result.name, result.buffer, 'text/csv');
  await filterNegative();
  await expect(status).toContainText('4 rows · 4 columns');
  await expect(cell(page, 'A2')).toHaveText('000017');
  await expect(cell(page, 'A3')).toHaveText('9007199254740993');
  await expect(cell(page, 'A4')).toBeEmpty();
  await expect(cell(page, 'C2')).toHaveText('-42.00');
  await expect(cell(page, 'C3')).toHaveText('-2.5e0');
  await expect(cell(page, 'C4')).toHaveText('-.5');
  const { book } = await Workbook.open(new File([result.buffer], result.name));
  expect(book.get(1, 3).raw).toBe("'-1+4");
  expect(book.get(3, 3).raw).toBe('East "Door"\r\nLower dock');
});

test('pastes table cells on a narrow layout and exports a CSV as Excel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('./?lang=en');
  await page.evaluate(() => {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    event.clipboardData.setData('text/plain', 'Name\tCode\r\n本机\t007\r\n');
    document.body.dispatchEvent(event);
  });
  await expect(cell(page, 'A2')).toHaveText('本机');
  const width = await page.evaluate(() => ({ screen: innerWidth, scroll: document.documentElement.scrollWidth }));
  expect(width.scroll).toBeLessThanOrEqual(width.screen);
  await button(page, 'Export table').click();
  const saved = await download(page, 'Download export');
  const { book } = await Workbook.open(new File([saved.buffer], saved.name));
  expect(book.value({ row: 1, col: 1 }).text).toBe('007');
});

test('copies the entire selected worksheet range with the keyboard and pastes it into a second file', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  await open(page, 'stock.csv', Buffer.from('Item,Code\nPacking,000014\nReceiving,000082\n'), 'text/csv');
  await cell(page, 'A2').click();
  await cell(page, 'B3').click({ modifiers: ['Shift'] });
  await expect(page.locator('[role="gridcell"][aria-selected="true"]')).toHaveCount(4);
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'))
    .toBe('Packing\t000014\nReceiving\t000082\n');

  const destination = await context.newPage();
  await open(destination, 'destination.csv', Buffer.from('Item,Code\nOld,000001\nOld,000002\n'), 'text/csv');
  await cell(destination, 'A2').click();
  await destination.keyboard.press('ControlOrMeta+v');
  await expect(cell(destination, 'A2')).toHaveText('Packing');
  await expect(cell(destination, 'B2')).toHaveText('000014');
  await expect(cell(destination, 'A3')).toHaveText('Receiving');
  await expect(cell(destination, 'B3')).toHaveText('000082');
  await destination.close();
});

async function gridClipboard(page, action, values = {}) {
  return page.getByRole('grid').evaluate((grid, { action, values, type }) => {
    grid.focus();
    const event = new ClipboardEvent(action, { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    // Firefox creates its own clipboard store for a synthetic event.
    const data = event.clipboardData;
    for (const [key, value] of Object.entries(values)) data.setData(key, value);
    grid.dispatchEvent(event);
    return { handled: event.defaultPrevented, plain: data.getData('text/plain'), cell: data.getData(type) };
  }, { action, values, type: worksheetCellClipboardType });
}

for (const change of ['undo', 'copy', 'cut']) test('a delayed worksheet copy cannot retry after a newer ' + change, async ({ page }) => {
  await open(page, 'Camps.csv', Buffer.from('Place,Code\nPier,0004\n'), 'text/csv');
  await cell(page, 'A2').click();
  if (change === 'undo') {
    await page.keyboard.press('x');
    const editor = page.getByRole('textbox', { name: 'Edit cell A2' });
    await editor.fill('Harbour');
    await editor.press('Enter');
    await expect(cell(page, 'A2')).toHaveText('Harbour');
    await cell(page, 'A2').click();
  }
  await cell(page, 'B2').click({ modifiers: ['Shift'] });
  const deny = await delayClipboardPermission(page, () => gridClipboard(page, 'copy'));
  if (change === 'undo') {
    await button(page, 'Undo edit').click();
    await expect(cell(page, 'A2')).toHaveText('Pier');
  } else {
    const search = page.getByRole('searchbox', { name: 'Find in this sheet' });
    await search.fill('Later text');
    await search.selectText();
    await search.press(change === 'copy' ? 'Control+c' : 'Control+x');
    await expect(search).toHaveValue(change === 'copy' ? 'Later text' : '');
  }
  expect(await deny()).toBe(0);
  await expect(page.getByText('Copied the selected cells.', { exact: true })).toHaveCount(0);
});

test('delayed clipboard permission retries the active range but never a closed worksheet', async ({ page }) => {
  await open(page, 'labels.csv', Buffer.from('Place,Code\nPier,0004\n'), 'text/csv');
  await cell(page, 'A2').click();
  await cell(page, 'B2').click({ modifiers: ['Shift'] });
  const copy = () => gridClipboard(page, 'copy');
  const denyActive = await delayClipboardPermission(page, copy);
  expect(await denyActive()).toBe(1);
  await expect(page.getByText('Copied the selected cells.', { exact: true })).toBeVisible();
  const denyClosed = await delayClipboardPermission(page, copy);
  await button(page, 'Close file').click();
  await expect(page.getByRole('grid')).toHaveCount(0);
  expect(await denyClosed()).toBe(0);
  await expect(page.getByText('Copied the selected cells.', { exact: true })).toHaveCount(0);
});

test('delayed clipboard permission does not retry a hidden workbook after returning to PDF', async ({ page }) => {
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({
    name: 'Invoice.pdf', mimeType: 'application/pdf', buffer: await shadedInvoicePdf(),
  });
  await (await readerPdfTool(page, 'PDF to Excel')).click();
  const extraction = page.getByRole('dialog', { name: 'PDF to Excel', exact: true });
  await button(extraction, 'Extract and review').click();
  await button(extraction, 'Open in spreadsheet').click();
  await cell(page, 'A2').click();
  await cell(page, 'B2').click({ modifiers: ['Shift'] });
  const deny = await delayClipboardPermission(page, () => gridClipboard(page, 'copy'));
  await button(page, 'Back to PDF').click();
  await expect(extraction).toBeVisible();
  expect(await deny()).toBe(0);
  await expect(page.getByText('Copied the selected cells.', { exact: true })).toHaveCount(0);
});

test('pastes explicit blanks and formula-like worksheet text without affecting neighbors or creating formulas', async ({ page }) => {
  const { blob } = await makeExcel({ width: 3, rows: [
    [text('Source'), text('Target'), text('Keep')], [text('=1+2'), text('Before'), number('-7')],
    [null, text('Erase me'), text('Keep me')],
  ] });
  await open(page, 'notes.xlsx', Buffer.from(await blob.arrayBuffer()));
  const formula = page.locator('.cell-formula-value bdi').first();
  await cell(page, 'A2').click();
  await expect(formula).toHaveText('=1+2');
  const literal = await gridClipboard(page, 'copy');
  expect(literal.plain).toBe("'=1+2");
  await cell(page, 'B2').click();
  await gridClipboard(page, 'paste', { 'text/plain': literal.plain, [worksheetCellClipboardType]: literal.cell });
  await expect(cell(page, 'B2')).toHaveText('=1+2');
  await cell(page, 'C2').click();
  await expect(formula).toHaveText('-7');
  expect((await gridClipboard(page, 'copy')).plain).toBe('-7');
  await cell(page, 'A3').click();
  await expect(page.locator('.cell-formula')).toHaveAttribute('title', '');
  await expect(formula).toHaveText('Empty cell');
  const blank = await gridClipboard(page, 'copy');
  expect(blank.plain).toBe('""');
  await cell(page, 'B3').click();
  expect((await gridClipboard(page, 'paste')).handled).toBe(false);
  await gridClipboard(page, 'paste', { 'text/plain': blank.plain });
  await expect(cell(page, 'B3')).toHaveText('');
  const saved = await download(page, 'Download copy');
  const { book } = await Workbook.open(new File([saved.buffer], saved.name));
  expect(book.get(1, 1)).toEqual(text('=1+2'));
  expect(book.get(2, 1)).toBeNull();
  expect(book.get(2, 2)).toEqual(text('Keep me'));
});

test('keeps a live worksheet draft through grid copy, expanded editing, paste and undo', async ({ page }) => {
  await open(page, 'survey.csv', Buffer.from('Place,Code\nBefore,0004\nOther,0005\n'), 'text/csv');
  await cell(page, 'A2').click();
  await expect(page.locator('.cell-formula-value bdi').first()).toHaveText('Before');
  await page.keyboard.press('x');
  const edit = page.getByRole('textbox', { name: 'Edit cell A2', exact: true });
  const draft = 'New "harbor"';
  await edit.fill(draft);
  const copied = await gridClipboard(page, 'copy');
  expect(copied).toEqual({ handled: true, plain: draft, cell: JSON.stringify(draft) });
  await page.locator('.cell-formula').click();
  const dialog = page.getByRole('dialog', { name: 'Cell A2', exact: true });
  await expect(dialog.getByLabel('Cell value')).toHaveValue(draft);
  await button(dialog, 'Cancel').click();
  await expect(edit).toHaveValue(draft);
  await expect(button(page, 'Undo edit')).toBeDisabled();

  await gridClipboard(page, 'paste', { 'text/plain': '"First\nSecond"\t0050\r\n' });
  await expect(cell(page, 'A2')).toHaveText('First\nSecond');
  await expect(cell(page, 'B2')).toHaveText('0050');
  await button(page, 'Undo edit').click();
  await expect(cell(page, 'A2')).toHaveText(draft);
  await expect(cell(page, 'B2')).toHaveText('0004');
  await button(page, 'Undo edit').click();
  await expect(cell(page, 'A2')).toHaveText('Before');
});

test('copies a pending worksheet range as TSV without committing or losing the draft', async ({ page }) => {
  await open(page, 'survey.csv', Buffer.from('Place,Code\n"Pier, West",0004\nOther,0005\n'), 'text/csv');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async text => { window.copiedTsv = text; },
    } });
  });
  await cell(page, 'A2').click();
  await cell(page, 'B2').click({ modifiers: ['Shift'] });
  await page.keyboard.press('x');
  const edit = page.getByRole('textbox', { name: 'Edit cell B2', exact: true });
  await edit.fill('New "label"');
  await gridClipboard(page, 'copy');
  await expect.poll(() => page.evaluate(() => window.copiedTsv)).toBe('Pier, West\t"New ""label"""\r\n');
  await expect(edit).toHaveValue('New "label"');
  await edit.press('Escape');
  await expect(cell(page, 'B2')).toHaveText('0004');
  await expect(button(page, 'Undo edit')).toBeDisabled();
});

test('stops grid paste at an invalid worksheet draft and preserves the clipboard destination', async ({ page }) => {
  const { blob } = await makeExcel({ width: 2, rows: [[text('Note'), text('Code')], [text('Before'), text('004')]] });
  await open(page, 'Survey.xlsx', Buffer.from(await blob.arrayBuffer()));
  await cell(page, 'A2').click();
  await page.keyboard.press('x');
  const edit = page.getByRole('textbox', { name: 'Edit cell A2', exact: true });
  const invalid = 'x'.repeat(32_768);
  await edit.fill(invalid);
  await gridClipboard(page, 'paste', { 'text/plain': 'New\tChanged' });
  await expect(page.getByRole('alert')).toContainText('A cell can hold up to 32,767 characters.');
  await expect(edit).toHaveValue(invalid);
  await expect(edit).toBeFocused();
  await expect(cell(page, 'B2')).toHaveText('004');
  await edit.press('Escape');
  await expect(cell(page, 'A2')).toHaveText('Before');
  await expect(button(page, 'Undo edit')).toBeDisabled();
});

test('copies a single multiline worksheet cell without pasting over its neighbors', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const note = 'Line "one"\nLine two\tfrom a notebook';
  const plain = '"Line ""one""\nLine two\tfrom a notebook"';
  const { blob } = await makeExcel({ width: 3, rows: [
    [text('Code'), text('Notes'), text('Check')],
    [text('00017'), text(note), text('Ready')],
    [text('00018'), text('First destination'), text('Keep right')],
    [text('00019'), text('Keep below'), text('Keep diagonal')],
    [text('00020'), text('Second destination'), text('Keep next to fallback')],
    [text('00021'), text('Keep below fallback'), text('Keep diagonal to fallback')],
  ] });
  await open(page, 'Notes.xlsx', Buffer.from(await blob.arrayBuffer()));
  const readText = () => page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'));
  const selectedText = page.locator('.cell-formula-value bdi').first();
  await cell(page, 'A2').click();
  await expect(selectedText).toHaveText('00017');
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(readText).toBe('00017');

  await cell(page, 'B2').click();
  await expect(selectedText).toContainText('Line "one"');
  const formats = await page.evaluate((type) => {
    const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    const data = event.clipboardData;
    return { plain: data.getData('text/plain'), cell: JSON.parse(data.getData(type) || 'null') };
  }, worksheetCellClipboardType);
  expect(formats).toEqual({ plain, cell: note });
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(readText).toBe(plain);
  await cell(page, 'B3').click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(cell(page, 'B3')).toHaveText(note);

  await cell(page, 'B5').click();
  await page.evaluate((value) => {
    const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    event.clipboardData.setData('text/plain', value);
    document.activeElement.dispatchEvent(event);
  }, formats.plain);
  await expect(cell(page, 'B5')).toHaveText(note);
  const saved = await download(page, 'Download copy');
  const { book } = await Workbook.open(new File([saved.buffer], saved.name));
  expect(book.value({ row: 1, col: 1 }).text).toBe(note);
  expect(book.value({ row: 2, col: 1 }).text.replaceAll('\r\n', '\n')).toBe(note);
  expect(book.value({ row: 4, col: 1 }).text).toBe(note);
  expect([2, 3, 4, 5].map((row) => book.value({ row, col: 2 }).text)).toEqual([
    'Keep right', 'Keep diagonal', 'Keep next to fallback', 'Keep diagonal to fallback',
  ]);
  expect([3, 5].map((row) => book.value({ row, col: 1 }).text)).toEqual(['Keep below', 'Keep below fallback']);
});

test('pastes a comma from the clipboard into one Excel cell and leaves the neighbor intact', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const { blob } = await makeExcel({ sheetName: 'Warehouse', width: 3, rows: [
    [text('Location'), text('Keep'), text('Control')],
    [text('Old address'), text('DO-NOT-CHANGE'), text('0042')],
  ] });
  await open(page, 'Warehouse.xlsx', Buffer.from(await blob.arrayBuffer()));
  await page.evaluate(() => navigator.clipboard.writeText('北京市, 朝阳区'));
  await cell(page, 'A2').click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(cell(page, 'A2')).toHaveText('北京市, 朝阳区');
  await expect(cell(page, 'B2')).toHaveText('DO-NOT-CHANGE');
  const copy = await download(page, 'Download copy');
  const { book } = await Workbook.open(new File([copy.buffer], copy.name));
  expect(book.value({ row: 1, col: 0 }).text).toBe('北京市, 朝阳区');
  expect(book.value({ row: 1, col: 1 }).text).toBe('DO-NOT-CHANGE');
  expect(book.value({ row: 1, col: 2 }).text).toBe('0042');
});

test('pastes a copied worksheet column with commas without replacing neighboring cells', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  await open(page, 'selection.csv', Buffer.from('Name,ID\r\n"North, Annex",00901\r\n"南, Bay",00902\r\n'), 'text/csv');
  await cell(page, 'A2').click();
  await cell(page, 'A3').click({ modifiers: ['Shift'] });
  await expect(page.locator('[role="gridcell"][aria-selected="true"]')).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+c');
  await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n'))
    .toBe('"North, Annex"\n"南, Bay"\n');

  const destination = await context.newPage();
  await open(destination, 'receiver.csv', Buffer.from('Name,ID\r\nOld,00017\r\nOlder,00018\r\n'), 'text/csv');
  await cell(destination, 'A2').click();
  await destination.keyboard.press('ControlOrMeta+v');
  await expect(cell(destination, 'A2')).toHaveText('North, Annex');
  await expect(cell(destination, 'B2')).toHaveText('00017');
  await expect(cell(destination, 'A3')).toHaveText('南, Bay');
  await expect(cell(destination, 'B3')).toHaveText('00018');
  const saved = await download(destination, 'Download copy');
  expect(saved.buffer.toString('utf8')).toBe('\uFEFFName,ID\r\n"North, Annex",00017\r\n"南, Bay",00018\r\n');
});

test('exports a worksheet range to a two-page PDF with repeated CJK headers', async ({ page }, testInfo) => {
  const rows = ['物品,Quantity', ...Array.from({ length: 31 }, (_, i) => '扁柏 ' + (i + 1) + ',' + (i + 12))];
  await open(page, 'Stock.csv', Buffer.from(rows.join('\n')), 'text/csv');
  await button(page, 'Export table').click();
  await page.getByLabel('Output format').selectOption('pdf');
  await page.getByLabel('Repeat the first row as headers').check();
  const saved = await download(page, 'Download export');
  expect((await PDFDocument.load(saved.buffer)).getPageCount()).toBe(2);
  const loading = getDocument({ data: new Uint8Array(saved.buffer), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await loading.promise;
    for (const index of [1, 2]) {
      const text = (await (await pdf.getPage(index)).getTextContent()).items.map((part) => part.str).join(' ');
      expect(text).toContain('物品');
      expect(text).toContain(index === 1 ? '扁柏 25' : '扁柏 31');
    }
  } finally { await loading.destroy(); }
  if (process.env.STRATA_SAVE_EVIDENCE) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(testInfo.outputPath('worksheet.pdf'), saved.buffer);
  }
});

test('opens a Chinese read-only CSV prefix after the cell limit and downloads the original bytes', async ({ page }) => {
  const source = Buffer.from('ID,Area,Qty,Status\r\nSTART,EARLY,1,A\r\n' + 'a,b,1,c\r\n'.repeat(997) +
    'PREFIX,CAP-1000,1,C\r\nAFTER,HIDDEN-1001,1,D\r\n' + 'v,w,2,z\r\n'.repeat(399_000));
  await page.goto('./csv-viewer.html');
  await page.getByLabel('选择 CSV 或 TSV 文件').setInputFiles({ name: 'capacity.csv', mimeType: 'text/csv', buffer: source });
  const dialog = page.getByRole('dialog', { name: '打开只读预览', exact: true });
  await expect(dialog).toBeVisible({ timeout: 20000 });
  await expect(dialog).toContainText('1,500,000 个非空单元格');
  await dialog.getByLabel('预览行数').selectOption('1000');
  await button(dialog, '预览').click();
  await expect(page.getByText('只读预览 · 已打开前 1,000 行', { exact: true })).toBeVisible();
  await expect(cell(page, 'A2')).toHaveText('START');
  await page.getByLabel('转到单元格地址').fill('B1000');
  await button(page, '转到').click();
  await expect(cell(page, 'B1000')).toHaveText('CAP-1000');
  await expect(cell(page, 'B1001')).toHaveCount(0);
  await expect(button(page, '导出表格')).toBeDisabled();
  const [original] = await Promise.all([page.waitForEvent('download'), page.locator('.download-copy').click()]);
  expect(original.suggestedFilename()).toBe('capacity.csv');
  expect(await readFile(await original.path())).toEqual(source);
});

test('explains the worksheet PDF cell limit in German and retries without changing the workbook', async ({ page }) => {
  const { blob } = await makeExcel({ sheetName: 'Nachweis', width: 2, rows: [
    [text('Code'), text('Kommentar')], [text('0017'), text('X'.repeat(161))],
  ] });
  const original = Buffer.from(await blob.arrayBuffer());
  await page.goto('./excel-viewer-de.html');
  const guideTitle = 'Einen Zellbereich als PDF exportieren';
  await page.getByRole('link', { name: guideTitle, exact: true }).press('Enter');
  await expect(page.getByRole('region', { name: guideTitle })).toContainText('B2:C3');
  expect(new URL(page.url()).hash).toBe('#' + excelRangePdfSectionId);
  await page.getByLabel('Excel-Datei auswählen', { exact: true }).setInputFiles({
    name: 'Tageslauf.xlsx', mimeType: mime, buffer: original,
  });
  await expect(cell(page, 'A2')).toHaveText('0017');
  await button(page, 'Tabelle exportieren').click();
  const exporter = page.getByRole('dialog', { name: 'Tabelle exportieren', exact: true });
  const format = exporter.getByLabel('Ausgabeformat');
  const scope = exporter.getByLabel('Exportbereich');
  await format.selectOption('pdf');
  await scope.selectOption('sheet');
  const downloads = [];
  page.on('download', (file) => downloads.push(file.suggestedFilename()));
  await button(exporter, 'Export herunterladen').press('Enter');
  await expect(exporter.getByRole('alert')).toHaveText(
    'Wählen Sie für den PDF-Export einen Bereich mit mindestens einer Zeile und höchstens 160 Zeichen pro Zelle.');
  expect(downloads).toHaveLength(0);
  await expect(format).toHaveValue('pdf');
  await expect(scope).toHaveValue('sheet');

  await scope.selectOption('range');
  await exporter.getByLabel('Bereichsadresse').fill('A1:A2');
  const saved = await download(page, 'Export herunterladen');
  expect(saved.name).toBe('Tageslauf-Nachweis.pdf');
  const loading = getDocument({ data: new Uint8Array(saved.buffer), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await loading.promise;
    expect(pdf.numPages).toBe(1);
    const { items } = await (await pdf.getPage(1)).getTextContent();
    expect(items.map(({ str }) => str).join(' ').trim().split(/\s+/u)).toEqual(['Code', '0017']);
  } finally { await loading.destroy(); }
  const copy = await download(page, 'Kopie herunterladen');
  expect(copy.buffer).toEqual(original);
});

test('full-width punctuation does not turn a Japanese branch name into unrelated characters', async ({ page }) => {
  await page.goto('./csv-to-excel-ja.html');
  await page.getByLabel('CSV または TSV を選択', { exact: true }).setInputFiles({
    name: 'branches.csv', mimeType: 'text/csv', buffer: Buffer.from('aWQsZGF0YQ0KMDAwMSyTjIuegWmWe47QgWo=', 'base64'),
  });
  await expect(page.getByRole('dialog', { name: '表をエクスポート' })).toContainText('Shift_JIS');
  await expect(cell(page, 'A2')).toHaveText('0001');
  await expect(cell(page, 'B2')).toHaveText('東京（本社）');
});

test('opens Japanese Excel CSV in Shift_JIS and previews alternate encodings before export', async ({ page }) => {
  await page.goto('./csv-to-excel-ja.html');
  await page.getByLabel('CSV または TSV を選択', { exact: true }).setInputFiles({
    name: '社員一覧.csv', mimeType: 'text/csv', buffer: Buffer.from('joGWvCyVlI+QLIvginoKjlKTY5G+mFkskY2WsSwxNTAw', 'base64'),
  });
  const exporter = page.getByRole('dialog', { name: '表をエクスポート' });
  await expect(exporter).toContainText('Shift_JIS');
  await expect(cell(page, 'A2')).toHaveText('山田太郎');
  await button(exporter, 'UTF-8 のコピーを開く').click();
  const copy = page.getByRole('dialog', { name: 'UTF-8 のコピーを開く' });
  const encoding = copy.getByLabel('元のファイルの文字コード');
  await expect(encoding).toHaveValue('shift_jis');
  await expect(copy.locator('.sheet-encoding-example')).toContainText('氏名,部署,金額');
  await encoding.selectOption('windows-1252');
  await expect(copy.locator('.sheet-encoding-example')).not.toContainText('氏名,部署,金額');
});

test('keeps contact numbers intact when exporting a multilingual CSV on a phone', { tag: '@file-compat' }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto('./csv-to-excel-en.html');
  const text = 'Phone 1 - Value,Telefonnummer,رقم الهاتف,Calls\r\n' +
    '+12025550111,+12025550112,+12025550113,12\r\n+12025550114,+12025550115,+12025550116,10';
  await page.getByLabel('Choose CSV or TSV file', { exact: true }).setInputFiles({
    name: 'contacts.csv', mimeType: 'text/csv', buffer: Buffer.from(text),
  });
  const dialog = page.getByRole('dialog', { name: 'Export table', exact: true });
  await expect(dialog.getByLabel('First row is a header')).toBeChecked();
  await expect(dialog.getByLabel('Type for column D')).toHaveValue('n');
  await expect(dialog.getByLabel(/^Type for column [ABC]$/u)).toHaveCount(0);
  const copy = await download(page, 'Download export');
  const { read } = await import('xlsx');
  const workbook = read(copy.buffer);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  for (const [i, col] of ['A', 'B', 'C'].entries()) {
    expect(sheet[col + '2']).toMatchObject({ t: 's', v: '+1202555011' + (i + 1) });
  }
  expect(sheet.D2).toMatchObject({ t: 'n', v: 12 });
});
