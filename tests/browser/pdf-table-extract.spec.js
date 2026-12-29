import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Workbook } from '../../src/spreadsheet/book.js';
import { wordCjkListScanPdf } from '../pdf-list-layout-fixture.mjs';
import { mixedTablePdf, rotatedBorderlessTablePdf, scanTablePdf, shadedInvoicePdf, stockRows, stockTablePdf, suggestedTablesPdf } from '../pdf-table-fixture.mjs';
import { editorPdfTool, readerPdfTool } from './pdf-reader-tool.js';

const action = (root, name) => root.getByRole('button', { name, exact: true });
const excel = (page) => page.getByRole('dialog', { name: 'PDF to Excel', exact: true });
const evidence = process.env.STRATA_TABLE_EXTRACT_EVIDENCE;

async function open(page, bytes, name) {
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: bytes });
  await expect(page.locator('.pdf-sheet canvas').first()).toBeVisible();
}

async function tableTool(page, launch) {
  await (launch ?? await readerPdfTool(page, 'PDF to Excel')).click();
  await expect(excel(page).getByRole('img', { name: /for selection and review/ })).toBeVisible();
  return excel(page);
}

async function workbook(page, panel, path) {
  const [download] = await Promise.all([page.waitForEvent('download'), action(panel, 'Download Excel').click()]);
  expect(download.suggestedFilename()).toMatch(/-tables\.xlsx$/);
  const bytes = await readFile(await download.path());
  if (evidence) await writeFile(join(evidence, path), bytes);
  return (await Workbook.open(new File([bytes], download.suggestedFilename()))).book;
}

async function extract(panel) {
  await action(panel, 'Extract and review').click();
  await expect(panel.getByRole('heading', { name: 'Review the extracted cells' })).toBeVisible({ timeout: 38_000 });
}

async function drawArea(page, panel, left, top, right, bottom) {
  const { x, y, width, height } = await panel.locator('.table-source-paper').boundingBox();
  await page.mouse.move(x + left * width, y + top * height);
  await page.mouse.down();
  await page.mouse.move(x + right * width, y + bottom * height, { steps: 12 });
  await page.mouse.up();
}

const cell = (panel, address) => panel.getByRole('textbox', { name: 'Cell ' + address, exact: true });
const worksheetCell = (page, address) => page.locator('[data-cell="' + address + '"]');

for (const { locale, tag, viewport, touch } of [
  { locale: 'ja', tag: 'ja', viewport: { width: 390, height: 820 }, touch: true },
  { locale: 'pt-br', tag: 'pt-BR', viewport: { width: 1120, height: 850 }, touch: false },
  { locale: 'ar', tag: 'ar', viewport: { width: 390, height: 840 }, touch: true },
  { locale: 'fr', tag: 'fr', viewport: { width: 1120, height: 850 }, touch: false },
  { locale: 'zh-hant', tag: 'zh-Hant', viewport: { width: 390, height: 820 }, touch: true },
]) {
  test('localizes PDF to Excel intake, review and download in ' + locale, async ({ browser, baseURL }, proof) => {
    test.setTimeout(75_000);
    const copy = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const tr = (key, values = {}) => {
      const message = copy.messages[key];
      expect(message, key).toBeTruthy();
      return message.replace(/\{([a-z]+)\}/gu, (_, name) => values[name]);
    };
    const context = await browser.newContext({ baseURL, locale: tag, viewport, hasTouch: touch, isMobile: touch });
    try {
      const page = await context.newPage();
      const activate = (control) => touch ? control.tap() : control.click();
      await page.goto('./pdf-to-excel-' + locale + '.html');
      await expect(page.locator('html')).toHaveAttribute('lang', tag);
      if (locale === 'ar') await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.getByRole('heading', { name: copy.tools['pdf-to-excel'][0], level: 1, exact: true })).toBeVisible();
      const input = await stockTablePdf(page.url(), { returns: 'open-sides' });
      await page.getByLabel(tr('Choose PDF'), { exact: true }).setInputFiles({
        name: 'inventory-selected.pdf', mimeType: 'application/pdf', buffer: input,
      });

      const panel = page.getByRole('dialog', { name: tr('PDF to Excel'), exact: true });
      await expect(panel.getByRole('heading', { name: tr('Choose pages and table area'), exact: true })).toBeVisible({ timeout: 15_000 });
      const pages = panel.getByRole('textbox', { name: tr('Pages to extract'), exact: true });
      const prepare = action(panel, tr('Extract and review'));
      await expect(panel.getByText(tr('Use ranges such as 1–3, 6. Select up to {count} pages at a time.', { count: 2 }))).toBeVisible();
      await pages.fill('0');
      await activate(prepare);
      await expect(panel.getByText(tr('Enter valid pages, up to {count} at a time.', { count: 2 }), { exact: true })).toBeVisible();
      await pages.fill('1–2');
      await expect(panel.getByRole('checkbox', { name: tr('Apply the next selection to this page only'), exact: true })).toBeVisible();
      await pages.fill('2');
      await expect(panel.getByRole('combobox', { name: tr('Preview page'), exact: true })).toHaveValue('2');
      await expect(panel.getByRole('img', { name: tr('PDF page {page} for selection and review', { page: 2 }), exact: true })).toBeVisible();
      const recognition = panel.getByRole('combobox', { name: tr('Scan recognition'), exact: true });
      await recognition.selectOption({ label: tr('Selectable text only') });
      if (evidence) await panel.screenshot({ path: proof.outputPath('localized-page-selection.png') });
      await activate(prepare);

      await expect(panel.getByRole('heading', { name: tr('Review the extracted cells'), exact: true })).toBeVisible();
      await expect(panel.locator('.table-result-info strong')).toHaveText(tr('{rows} rows · {columns} columns', { rows: 4, columns: 5 }));
      await expect(panel.getByRole('textbox', { name: tr('Cell {address}', { address: 'A2' }), exact: true })).toHaveValue('00008');
      const code = panel.getByRole('checkbox', { name: tr('Export column {column} as numbers', { column: 'A' }), exact: true });
      const quantity = panel.getByRole('checkbox', { name: tr('Export column {column} as numbers', { column: 'C' }), exact: true });
      if (touch) {
        const lastColumn = panel.getByRole('checkbox', { name: tr('Export column {column} as numbers', { column: 'E' }), exact: true });
        const target = lastColumn.locator('..');
        await target.scrollIntoViewIfNeeded();
        const box = await target.boundingBox();
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 11);
        await expect(lastColumn).toBeChecked();
        await target.tap();
        await expect(lastColumn).not.toBeChecked();
      }
      await expect(quantity.locator('..')).toHaveText(tr('Number'));
      await expect(code).not.toBeChecked();
      await expect(quantity).toBeChecked();
      await activate(quantity);
      await expect(quantity).not.toBeChecked();
      await activate(quantity);
      await expect(quantity).toBeChecked();
      await expect(panel.getByRole('combobox', { name: tr('Decimal separator'), exact: true })).toHaveValue('.');
      await expect(panel.getByRole('checkbox', { name: tr('First row is a header'), exact: true })).toBeChecked();
      await expect(panel.locator('.table-extract-footer [aria-live]')).toHaveText(
        tr('{count} rows', { count: 4 }) + ' · ' + tr('{count} sheet', { count: 1 }));
      const size = await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth]);
      expect(size).toEqual([viewport.width, viewport.width]);
      if (evidence) await panel.screenshot({ path: proof.outputPath('localized-export-review.png') });

      async function downloadWorkbook(label) {
        const [download] = await Promise.all([page.waitForEvent('download'), activate(action(panel, tr('Download Excel')))]);
        expect(download.suggestedFilename()).toBe('inventory-selected-tables.xlsx');
        await expect(page.getByText(tr('Downloaded the Excel workbook.'), { exact: true })).toBeVisible();
        const bytes = await readFile(await download.path());
        if (evidence) await writeFile(join(evidence, locale + '-inventory-' + label + '.xlsx'), bytes);
        return (await Workbook.open(new File([bytes], download.suggestedFilename()))).book;
      }

      const book = await downloadWorkbook('selected');
      expect(book.sheets.map(({ name }) => name)).toEqual([tr('Extracted table')]);
      expect(book.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '00008' });
      expect(book.value({ row: 2, col: 0 }).cell).toMatchObject({ type: 's', raw: '00501' });
      expect(book.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 'n', raw: '32' });
      expect(book.value({ row: 2, col: 2 }).cell).toMatchObject({ type: 'n', raw: '0' });

      await activate(action(panel, tr('Adjust selection')));
      await pages.fill('1–2');
      await activate(prepare);
      const layout = panel.getByRole('combobox', { name: tr('Worksheet layout'), exact: true });
      await expect(layout).toHaveValue('table');
      await panel.getByRole('combobox', { name: tr('Preview page'), exact: true }).selectOption('1');
      await expect(panel.getByRole('option', { name: tr('Table {table}', { table: 2 }), exact: true })).toHaveCount(1);
      await panel.getByRole('combobox', { name: tr('Preview page'), exact: true }).selectOption('2');
      const guides = panel.getByText(tr('Adjust column guides'), { exact: true });
      await activate(guides);
      await expect(panel.getByRole('spinbutton', { name: tr('Guide {guide} (%)', { guide: 1 }), exact: true })).toBeVisible();
      await expect(action(panel, tr('Remove guide {guide}', { guide: 1 }))).toBeVisible();
      await activate(guides);
      await layout.selectOption('page');
      await expect(quantity).toBeChecked();
      const perPage = await downloadWorkbook('by-page');
      expect(perPage.sheets.map(({ name }) => name)).toEqual([1, 2].map((page) => tr('Page {page}', { page })));
      expect(perPage.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '00007' });
      await perPage.select({ index: 1 });
      expect(perPage.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 'n', raw: '32' });

      await layout.selectOption('table');
      await expect(quantity).toBeChecked();
      const perTable = await downloadWorkbook('by-table');
      expect(perTable.sheets.map(({ name }) => name)).toEqual(
        [[1, 1], [1, 2], [2, 1]].map(([page, table]) => tr('Page {page} · Table {table}', { page, table })));
      await perTable.select({ index: 1 });
      expect(perTable.value({ row: 1, col: 0 }).text).toBe('R-0042');
      await perTable.select({ index: 2 });
      expect(perTable.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '00008' });
      expect(perTable.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 'n', raw: '32' });
    } finally { await context.close(); }
  });
}

test('keeps a shaded invoice header separate and exports all 16 rows with safe number defaults', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('./?lang=en');
  const input = await shadedInvoicePdf();
  await open(page, input, 'Shaded invoice.pdf');
  const panel = await tableTool(page);
  await extract(panel);
  await expect(panel.getByText('16 rows · 5 columns', { exact: true })).toBeVisible();
  await expect(cell(panel, 'A1')).toHaveValue('SKU');
  await expect(cell(panel, 'A2')).toHaveValue('0101');
  await expect(cell(panel, 'E16')).toHaveValue('187.50');
  await cell(panel, 'E16').focus();
  await expect(cell(panel, 'E16')).toBeFocused();
  await action(panel, 'Zoom to table').click();
  const checkPreview = () => expect.poll(() => panel.locator('.table-active-cell').evaluate((highlight) => {
    const bounds = highlight.closest('.table-source-scroll').getBoundingClientRect();
    const rect = highlight.getBoundingClientRect();
    return rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  })).toBe(true);
  await checkPreview();
  await page.setViewportSize({ width: 700, height: 320 });
  await checkPreview();
  await page.setViewportSize({ width: 320, height: 700 });
  await checkPreview();
  const number = (column) => panel.getByLabel('Export column ' + column + ' as numbers');
  await expect(number('A')).not.toBeChecked();
  for (const column of ['C', 'D', 'E']) await expect(number(column)).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const result = await workbook(page, panel, 'shaded-invoice.xlsx');
  expect(result.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '0101' });
  expect(result.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 'n', raw: '1' });
  expect(result.value({ row: 1, col: 3 }).cell).toMatchObject({ type: 'n', raw: '12.5' });
  expect(result.value({ row: 15, col: 4 }).cell).toMatchObject({ type: 'n', raw: '187.5' });
  if (evidence) await writeFile(join(evidence, 'shaded-invoice.pdf'), input);
});

test('recovers short scanned table labels and retains blank cells on a rotated crop', async ({ page }, proof) => {
  await page.goto('./?lang=en');
  const requests = [];
  page.on('request', (request) => { if (/^https?:/u.test(request.url())) requests.push(request); });
  const input = await wordCjkListScanPdf(page, { extendedGrid: true });
  if (evidence) await writeFile(join(evidence, 'scan-cell-crop.pdf'), input);
  await open(page, Buffer.from(input), 'Rotated equipment checklist.pdf');
  const panel = await tableTool(page);
  await panel.getByLabel('Pages to extract').fill('4');
  await panel.getByLabel('Recognition language').selectOption('chi_sim+eng');
  await extract(panel);
  await expect(panel.getByText('7 rows · 2 columns', { exact: true })).toBeVisible();
  for (const [address, value] of Object.entries({ A2: '1.', A3: '2.', A4: '3.', A5: '', A6: '', A7: '003' })) {
    await expect(cell(panel, address)).toHaveValue(value);
  }
  await expect(cell(panel, 'B2')).toHaveValue(/检查记录\s*00047/u);
  await expect(cell(panel, 'B3')).toHaveValue(/测量值\s*12\.50/u);
  await expect(cell(panel, 'B3')).toHaveAttribute('title', 'Check this recognition result against the PDF.');
  await expect(panel.locator('.table-export-settings')).toContainText(/cells? to check against the scan/u);
  await expect(cell(panel, 'B5')).toHaveValue('等待复核');
  if (evidence) await panel.screenshot({ path: proof.outputPath('scan-cell-review.png') });
  const book = await workbook(page, panel, 'scan-cell-crop.xlsx');
  expect([1, 2, 3, 4, 5, 6].map((row) => book.value({ row, col: 0 }).cell?.raw ?? '')).toEqual(['1.', '2.', '3.', '', '', '003']);
  expect(book.value({ row: 6, col: 0 }).cell.type).toBe('s');
  expect(book.value({ row: 2, col: 1 }).cell).toMatchObject({ type: 's', raw: '测量值 12.50' });
  expect(book.value({ row: 4, col: 1 }).cell).toMatchObject({ type: 's', raw: '等待复核' });
  await action(panel, 'Close dialog').click();
  await action(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests.every((request) => new URL(request.url()).origin === new URL(page.url()).origin && request.method() === 'GET')).toBe(true);
});

test('finds unread ink on the rotated scan and leaves genuine blanks empty in Excel', async ({ page }, proof) => {
  await page.goto('./?lang=en');
  const input = await wordCjkListScanPdf(page, { extendedGrid: true, interruptedDivider: true });
  await open(page, Buffer.from(input), 'Faint equipment checklist.pdf');
  const panel = await tableTool(page);
  await panel.getByLabel('Pages to extract').fill('4');
  await panel.getByLabel('Recognition language').selectOption('chi_sim+eng');
  await extract(panel);

  const unread = cell(panel, 'A2');
  await expect(unread).toHaveValue('');
  await expect(unread).toHaveAttribute('placeholder', 'Check scan');
  const measurement = await cell(panel, 'B3').inputValue();
  const neighboringText = await cell(panel, 'B4').inputValue();
  expect(measurement).toMatch(/12\.50/u);
  for (const address of ['A5', 'A6']) {
    await expect(cell(panel, address)).toHaveValue('');
    await expect(cell(panel, address)).not.toHaveAttribute('placeholder');
  }
  await action(panel, 'Next cell to check').click();
  await expect(unread).toBeFocused();
  const mark = panel.locator('.table-active-ink');
  await expect(mark).toBeVisible();
  const bounds = await mark.evaluate((node) => [node.style.left, node.style.top, node.style.width].map(parseFloat));
  expect(bounds[0]).toBeGreaterThan(10);
  expect(bounds[0]).toBeLessThan(12);
  expect(bounds[1]).toBeGreaterThan(18);
  expect(bounds[1]).toBeLessThan(21);
  expect(bounds[2]).toBeLessThan(4);
  if (evidence) {
    await writeFile(join(evidence, 'unread-ink.pdf'), input);
    await panel.screenshot({ path: proof.outputPath('unread-ink-excel.png') });
  }

  await action(panel, 'Keep blank').click();
  await expect(unread).toBeFocused();
  await expect(unread).not.toHaveAttribute('placeholder');
  const blank = await workbook(page, panel, 'unread-ink-kept-blank.xlsx');
  expect(blank.value({ row: 1, col: 0 }).cell?.raw ?? '').toBe('');

  await panel.getByText('Adjust column guides', { exact: true }).click();
  await action(panel, 'Restore detection').click();
  await action(panel, 'Next cell to check').click();
  await expect(unread).toBeFocused();
  await unread.fill('1.');
  await expect(unread).not.toHaveAttribute('placeholder');
  const corrected = await workbook(page, panel, 'unread-ink-corrected.xlsx');
  expect([1, 2, 3, 4, 5, 6].map((row) => corrected.value({ row, col: 0 }).cell?.raw ?? '')).toEqual(['1.', '2.', '3.', '', '', '003']);
  expect(corrected.value({ row: 1, col: 1 }).cell.raw).toMatch(/检查记录\s*00047/u);
  expect(corrected.value({ row: 2, col: 1 }).cell.raw).toBe(measurement);
  expect(corrected.value({ row: 3, col: 1 }).cell?.raw ?? '').toBe(neighboringText);
  await action(panel, 'Close dialog').click();
  await action(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('reviews missed scan glyphs before writing them into Excel', async ({ page }, proof) => {
  await page.goto('./?lang=en');
  const input = await wordCjkListScanPdf(page, { extendedGrid: true, interruptedDivider: true, missedGlyph: true });
  await open(page, Buffer.from(input), 'Checklist with a missed glyph.pdf');
  const panel = await tableTool(page, await readerPdfTool(page, 'PDF to Excel'));
  await panel.getByLabel('Pages to extract').fill('4');
  await panel.getByLabel('Recognition language').selectOption('chi_sim+eng');
  await extract(panel);

  const missingGlyph = '留原件\n留待归档', suggested = '保留原件\n留待归档';
  const wrapped = cell(panel, 'B4');
  const original = await wrapped.inputValue();
  expect([missingGlyph, '件\n相\n留待归档']).toContain(original);
  const neighbor = await cell(panel, 'B3').inputValue();
  expect(neighbor).toMatch(/12\.50/u);
  const highlighted = original === missingGlyph ? '保' : '保留原件';
  await wrapped.focus();
  const suggestion = panel.getByRole('group', { name: 'Suggested cell text' });
  await expect(suggestion.locator('mark')).toHaveText(highlighted);
  await expect(suggestion.locator('p')).toHaveJSProperty('textContent', suggested);
  await action(panel, 'Show on PDF').click();
  await expect(panel.locator('.table-active-ink')).toBeInViewport({ ratio: .9 });
  if (evidence) {
    await writeFile(join(evidence, 'missed-glyph.pdf'), input);
    await panel.screenshot({ path: proof.outputPath('missed-glyph-excel.png') });
  }

  await action(panel, 'Keep text').click();
  await expect(wrapped).toBeFocused();
  await expect(wrapped).toHaveValue(original);
  await expect(suggestion).toHaveCount(0);
  const before = await workbook(page, panel, 'missed-glyph-kept.xlsx');
  expect(before.value({ row: 3, col: 1 }).cell.raw).toBe(original);

  await panel.getByText('Adjust column guides', { exact: true }).click();
  await action(panel, 'Restore detection').click();
  await wrapped.focus();
  await expect(suggestion.locator('mark')).toHaveText(highlighted);
  await action(panel, 'Use suggested text').click();
  await expect(wrapped).toBeFocused();
  await expect(wrapped).toHaveValue(suggested);
  await expect(suggestion).toHaveCount(0);
  await expect(cell(panel, 'A5')).not.toHaveAttribute('placeholder');
  await expect(cell(panel, 'A6')).not.toHaveAttribute('placeholder');
  const after = await workbook(page, panel, 'missed-glyph-adopted.xlsx');
  expect(after.value({ row: 3, col: 1 }).cell.raw).toBe(suggested);
  expect(after.value({ row: 2, col: 1 }).cell.raw).toBe(neighbor);
  expect(after.value({ row: 6, col: 0 }).cell.raw).toBe('003');
  await action(panel, 'Close dialog').click();
  await action(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

async function editWorksheetCell(page, address, value) {
  await worksheetCell(page, address).dblclick();
  await page.getByLabel('Cell value').fill(value);
  await action(page, 'Apply cell edit').click();
  await expect(worksheetCell(page, address)).toHaveText(value);
}

test('reviews ruled tables across pages and exports editable XLSX values with local requests only', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push([request.url(), request.method()]); });
  await page.goto('./?lang=en');
  const input = await stockTablePdf(page.url());
  await open(page, input, 'Stock control.pdf');
  const panel = await tableTool(page);
  await panel.getByLabel('Pages to extract').fill('1–2');
  await extract(panel);
  await expect(panel.getByText('4 rows · 5 columns', { exact: true })).toBeVisible();
  await expect(panel.getByText('Grid lines detected · PDF text')).toBeVisible();
  await expect(cell(panel, 'B2')).toHaveValue(stockRows[0][1][1]);
  await expect(cell(panel, 'D3')).toHaveValue('');
  await expect(cell(panel, 'B4')).toHaveValue('备用卡扣');
  await action(panel, 'Zoom to table').click();
  await expect(action(panel, 'Show full page')).toHaveAttribute('aria-pressed', 'true');
  for (const name of ['A', 'C', 'D', 'E']) await panel.getByLabel('Export column ' + name + ' as numbers').check();
  await cell(panel, 'B3').fill('Café seal · checked');
  await panel.getByLabel('Preview page').selectOption('2');
  await expect(cell(panel, 'B2')).toHaveValue(stockRows[1][1][1]);
  await panel.getByLabel('Preview page').selectOption('1');
  await expect(cell(panel, 'B3')).toHaveValue('Café seal · checked');
  await expect(panel.getByText('7 rows · 1 sheet', { exact: true })).toBeVisible();
  if (evidence) {
    await writeFile(join(evidence, 'stock-source.pdf'), input);
    await action(panel, 'Zoom to table').click();
    await page.screenshot({ path: join(evidence, 'stock-review.png'), animations: 'disabled' });
  }
  const combined = await workbook(page, panel, 'stock-combined.xlsx');
  expect(combined.info().total).toBe(1);
  const value = (row, col) => combined.value({ row, col }).cell;
  expect(value(1, 0)).toMatchObject({ type: 's', raw: '00007' });
  expect(value(1, 4)).toMatchObject({ type: 's', raw: '001234567890123456' });
  expect(value(2, 4)).toMatchObject({ type: 's', raw: '=2+3' });
  expect(value(3, 2)).toMatchObject({ type: 'n', raw: '-4' });
  expect(value(4, 0)).toMatchObject({ type: 's', raw: '00008' });
  expect(value(2, 3)).toBeNull();
  await panel.getByLabel('Worksheet layout').selectOption('page');
  await panel.getByLabel('Export column C as numbers').uncheck();
  await panel.getByLabel('Preview page').selectOption('2');
  await expect(panel.getByLabel('Export column C as numbers')).toBeChecked();
  const separate = await workbook(page, panel, 'stock-by-page.xlsx');
  expect(separate.info().total).toBe(2);
  expect(separate.value({ row: 1, col: 2 }).cell.type).toBe('s');
  await separate.select({ index: 1 });
  expect(separate.value({ row: 0, col: 0 }).text).toBe('Item code');
  expect(separate.value({ row: 1, col: 0 }).text).toBe('00008');
  expect(separate.value({ row: 1, col: 2 }).cell.type).toBe('n');

  const range = panel.getByLabel('Pages to extract');
  await panel.getByLabel('Preview page').selectOption('1');
  await action(panel, 'Adjust selection').click();
  await range.fill('0');
  await action(panel, 'Extract and review').click();
  await expect(panel.getByRole('alert')).toHaveText('Enter valid pages, up to 2 at a time.');
  await action(panel, 'Back').press('Enter');
  await expect(panel.getByRole('heading', { name: 'Review the extracted cells' })).toBeFocused();
  await expect(panel.getByLabel('Preview page')).toHaveValue('1');
  await expect(panel.getByLabel('Worksheet layout')).toHaveValue('page');
  await expect(cell(panel, 'B3')).toHaveValue('Café seal · checked');
  await expect(panel.getByLabel('Export column C as numbers')).not.toBeChecked();
  const recovered = await workbook(page, panel, 'stock-restored-review.xlsx');
  expect(recovered.info().total).toBe(2);
  expect(recovered.value({ row: 2, col: 1 }).text).toBe('Café seal · checked');
  expect(recovered.value({ row: 1, col: 2 }).cell.type).toBe('s');

  await action(panel, 'Adjust selection').click();
  await expect(range).toHaveValue('1–2');
  await range.fill('2');
  await extract(panel);
  await expect(panel.getByLabel('Preview page')).toHaveValue('2');
  await expect(cell(panel, 'A2')).toHaveValue('00008');
  await expect(panel.getByLabel('Export column C as numbers')).toBeChecked();
  const replaced = await workbook(page, panel, 'stock-reselected-page.xlsx');
  expect(replaced.info().total).toBe(1);
  expect(replaced.value({ row: 1, col: 0 }).text).toBe('00008');
  expect(replaced.value({ row: 1, col: 2 }).cell.type).toBe('n');

  await action(panel, 'Close dialog').click();
  await action(page, 'Close file').click();
  await open(page, await rotatedBorderlessTablePdf(), 'New source.pdf');
  const next = await tableTool(page);
  await expect(action(next, 'Back')).toHaveCount(0);
  await action(next, 'Close dialog').click();
  await action(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests.every(([url, method]) => new URL(url).origin === new URL(page.url()).origin && method === 'GET')).toBe(true);
});

test('draws an accurate region on a rotated CropBox and adjusts borderless columns', async ({ page }) => {
  await page.goto('./?lang=en');
  const input = await rotatedBorderlessTablePdf();
  await open(page, input, 'Rotated list.pdf');
  const panel = await tableTool(page);
  await drawArea(page, panel, .07, .20, .96, .68);
  await expect(panel.getByText('Area selected. Drag to redraw it.')).toBeVisible();
  await extract(panel);
  await expect(panel.getByText('Aligned by text position · PDF text')).toBeVisible();
  await expect(cell(panel, 'A2')).toHaveValue('0042');
  await expect(cell(panel, 'B2')).toHaveValue('Valve housing\nOutdoor rated');
  await expect(cell(panel, 'C4')).toHaveValue('6');
  await panel.getByText('Adjust column guides', { exact: true }).click();
  await panel.getByLabel('Guide 1 (%)', { exact: true }).fill('22');
  await action(panel, 'Apply guides').click();
  await expect(cell(panel, 'C4')).toHaveValue('6');
  await action(panel, 'Add row').click();
  await cell(panel, 'B5').fill('Manual row');
  await action(panel, 'Remove row 5').click();
  await expect(cell(panel, 'B5')).toHaveCount(0);
  const result = await workbook(page, panel, 'rotated-borderless.xlsx');
  expect(result.value({ row: 1, col: 1 }).text).toBe('Valve housing\nOutdoor rated');
  if (evidence) await writeFile(join(evidence, 'rotated-borderless-source.pdf'), input);
});

async function expectScanWorkersClosed(page) {
  // OCR closes immediately. The shared PDF parser has a 15-second idle lease.
  await expect.poll(() => page.workers().some(worker => /table-rules|engines\/ocr/.test(worker.url()))).toBe(false);
  await expect.poll(() => page.workers().length, { timeout: 20_000 }).toBe(0);
}

test('cancels local scan recognition, retries, and marks an empty page before export', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('./?lang=en');
  const input = await scanTablePdf(page);
  await open(page, input, 'Scanned table.pdf');
  const panel = await tableTool(page);
  await panel.getByLabel('Pages to extract').fill('1–2');
  let releaseModel;
  const modelGate = new Promise(resolve => { releaseModel = resolve; });
  await page.route('**/eng.traineddata.gz', async route => { await modelGate; await route.continue().catch(() => {}); });
  try {
    await action(panel, 'Extract and review').click();
    await expect(panel.getByText('Recognizing page 1…')).toBeVisible();
    await expect(panel.locator('.download-file')).toContainText('eng.traineddata.gz');
    await action(panel, 'Cancel extraction').click();
  } finally { releaseModel(); await page.unroute('**/eng.traineddata.gz'); }
  await expect.poll(() => page.workers().some((worker) => /table-rules|engines\/ocr/.test(worker.url()))).toBe(false);
  await extract(panel);
  await expect(panel.getByText('Grid lines detected · Scanned text')).toBeVisible();
  await expect(cell(panel, 'B2')).toHaveValue('Valve housing');
  await expect(cell(panel, 'C3')).toHaveValue('16');
  await expect(panel.getByText('One page has no extracted data and will be skipped.')).toBeVisible();
  await panel.getByLabel('Preview page').selectOption('2');
  await expect(panel.getByText('No text was found in this area.', { exact: false })).toBeVisible();
  const output = await workbook(page, panel, 'scan.xlsx');
  expect(output.value({ row: 2, col: 1 }).text).toBe('Service seal');
  if (evidence) await writeFile(join(evidence, 'scan-source.pdf'), input);
  await action(panel, 'Close dialog').click();
  await action(page, 'Close file').click();
  await expectScanWorkersClosed(page);
});

test('localizes PDF table scan progress and skipped pages in Traditional Chinese', async ({ page }, proof) => {
  test.setTimeout(90_000);
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/zh-hant.json', import.meta.url), 'utf8'));
  const tr = (key, values = {}) => messages[key].replace(/\{([a-z]+)\}/gu, (_, name) => values[name]);
  await page.goto('./pdf-to-excel-zh-hant.html');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hant');
  const input = await scanTablePdf(page);
  await page.getByLabel(tr('Choose PDF'), { exact: true }).setInputFiles({ name: 'scanned-table.pdf', mimeType: 'application/pdf', buffer: input });
  const panel = page.getByRole('dialog', { name: tr('PDF to Excel'), exact: true });
  await panel.getByRole('textbox', { name: tr('Pages to extract'), exact: true }).fill('1–2');
  // Keep the actual download in flight long enough to inspect its localized page label.
  const pattern = '**/chi_tra.traineddata.gz';
  let releaseModel;
  const modelGate = new Promise(resolve => { releaseModel = resolve; });
  await page.route(pattern, async route => { await modelGate; await route.continue(); }, { times: 1 });
  try {
    await action(panel, tr('Extract and review')).click();
    await expect(panel.locator('.download-file')).toContainText('chi_tra.traineddata.gz');
    const status = tr('Recognizing page {page}…', { page: 1 });
    await expect(panel.getByText(status, { exact: true })).toBeVisible();
    await expect(panel.getByRole('progressbar', { name: status, exact: true })).toBeVisible();
    await expect(action(panel, tr('Cancel extraction'))).toBeEnabled();
  } finally { releaseModel(); }
  await expect(panel.getByRole('heading', { name: tr('Review the extracted cells'), exact: true })).toBeVisible({ timeout: 38_000 });
  await expect(panel.getByText(tr('Grid lines detected') + ' · ' + tr('Scanned text'), { exact: true })).toBeVisible();
  await expect(panel.getByText(tr('One page has no extracted data and will be skipped.'), { exact: true })).toBeVisible();
  await expect(panel.getByRole('textbox', { name: tr('Cell {address}', { address: 'B2' }), exact: true })).toHaveValue('Valve housing');
  if (evidence) await panel.screenshot({ path: proof.outputPath('scan-review-traditional-chinese.png') });
  const [download] = await Promise.all([page.waitForEvent('download'), action(panel, tr('Download Excel')).click()]);
  const bytes = await readFile(await download.path());
  const { book } = await Workbook.open(new File([bytes], download.suggestedFilename()));
  expect(book.value({ row: 2, col: 1 }).text).toBe('Service seal');
  if (evidence) await writeFile(join(evidence, 'scan-traditional-chinese.xlsx'), bytes);
});

test('opens the current edited copy from the PDF editor', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, await stockTablePdf(page.url()), 'Stock working copy.pdf');
  await action(page, 'Edit PDF').click();
  await expect(page.locator('.edit-sheet img')).toBeVisible({ timeout: 16_000 });
  await action(page, 'Organize pages').click();
  await action(page, 'Delete this page').click();
  await expect(page.getByRole('button', { name: 'Page 2', exact: true })).toHaveCount(0);
  const panel = await tableTool(page, await editorPdfTool(page, 'PDF to Excel'));
  await extract(panel);
  await expect(cell(panel, 'A2')).toHaveValue('00008');
  const result = await workbook(page, panel, 'editor-current.xlsx');
  expect(result.value({ row: 1, col: 0 }).text).toBe('00008');
  await action(panel, 'Open in spreadsheet').click();
  await expect(worksheetCell(page, 'A2')).toHaveText('00008');
  await editWorksheetCell(page, 'B3', 'Checked in workbook');
  await action(page, 'Back to PDF').focus();
  await page.keyboard.press('Control+z');
  await expect(worksheetCell(page, 'B3')).toHaveText('Mounting plate');
  await action(page, 'Back to PDF').click();
  await expect(cell(panel, 'A2')).toHaveValue('00008');
  await action(panel, 'Close dialog').click();
  await expect(action(page, 'Undo PDF edit')).toBeEnabled();
  await expect(action(page, 'Page 2')).toHaveCount(0);
  await action(page, 'Undo PDF edit').click();
  await expect(action(page, 'Page 2')).toBeVisible();
});

test('opens the reviewed workbook locally and keeps both versions through round trips on a narrow screen', async ({ page }, info) => {
  const downloads = [];
  const requests = [];
  page.on('download', (item) => downloads.push(item.suggestedFilename()));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push([request.url(), request.method()]); });
  await open(page, await stockTablePdf(page.url()), 'Stock handoff.pdf');
  const panel = await tableTool(page, await readerPdfTool(page, 'PDF to Excel'));
  await panel.getByLabel('Pages to extract').fill('1-2');
  await extract(panel);
  await cell(panel, 'B3').fill('Café seal · review');
  await panel.getByLabel('Export column C as numbers').check();
  await panel.getByLabel('Preview page').selectOption('2');
  await action(panel, 'Open in spreadsheet').click();
  await expect(action(page, 'Back to PDF')).toBeFocused();
  await expect(panel).not.toBeVisible();
  await expect(worksheetCell(page, 'A2')).toHaveText('00007');
  expect(downloads).toEqual([]);
  await editWorksheetCell(page, 'B3', 'Café seal · counted');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: info.outputPath('workbook-mobile.png') });

  await action(page, 'Back to PDF').click();
  await expect(action(panel, 'Return to workbook')).toBeFocused();
  await expect(panel.getByLabel('Preview page')).toHaveValue('2');
  await panel.getByLabel('Preview page').selectOption('1');
  await expect(cell(panel, 'B3')).toHaveValue('Café seal · review');
  await expect(panel.getByLabel('Export column C as numbers')).toBeChecked();
  await action(panel, 'Return to workbook').click();
  await expect(worksheetCell(page, 'B3')).toHaveText('Café seal · counted');
  await expect(action(page, 'Undo edit')).toBeEnabled();

  await action(page, 'Close workbook').click();
  const confirm = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
  await expect(confirm).toContainText('Stock handoff-tables.xlsx');
  await action(confirm, 'Keep editing').click();
  await expect(worksheetCell(page, 'B3')).toHaveText('Café seal · counted');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Other.json', mimeType: 'application/json', buffer: Buffer.from('{"other":true}'),
  });
  await expect(confirm).toContainText('Stock handoff-tables.xlsx');
  await action(confirm, 'Keep editing').click();
  await expect(worksheetCell(page, 'B3')).toHaveText('Café seal · counted');
  const [item] = await Promise.all([page.waitForEvent('download'), action(page, 'Download copy').click()]);
  const buffer = await readFile(await item.path());
  expect(downloads).toEqual(['Stock handoff-tables.edited.xlsx']);
  const { book } = await Workbook.open(new File([buffer], item.suggestedFilename()));
  expect(book.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '00007' });
  expect(book.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 'n', raw: '12' });
  expect(book.value({ row: 2, col: 4 }).cell).toMatchObject({ type: 's', raw: '=2+3' });
  expect(book.value({ row: 2, col: 1 }).text).toBe('Café seal · counted');
  expect(book.value({ row: 4, col: 0 }).text).toBe('00008');
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(info.outputPath('linked-edited.xlsx'), buffer);
  // The browser can cancel a requested download. Only a confirmed write clears the draft.
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  await action(page, 'Close workbook').click();
  await expect(confirm).toContainText('Stock handoff-tables.xlsx');
  await action(confirm, 'Discard changes').click();
  await expect(cell(panel, 'B3')).toHaveValue('Café seal · review');
  await expect(action(panel, 'Open in spreadsheet')).toBeEnabled();
  await action(panel, 'Close dialog').click();
  await action(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(requests.every(([url, method]) => new URL(url).origin === new URL(page.url()).origin && method === 'GET')).toBe(true);
});

test('can retry a failed workbook worker and releases a canceled handoff', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, await stockTablePdf(page.url()), 'Retry handoff.pdf');
  const panel = await tableTool(page);
  await extract(panel);
  await cell(panel, 'B2').fill('Ready to retry');
  const worker = /book\.worker(?:[.-]|\?)/;
  await page.route(worker, (route) => route.abort(), { times: 1 });
  await action(panel, 'Open in spreadsheet').click();
  await expect(panel.getByRole('alert')).toContainText('Could not open the workbook');
  await expect(cell(panel, 'B2')).toHaveValue('Ready to retry');
  await expect(action(panel, 'Download Excel')).toBeEnabled();
  await action(panel, 'Open in spreadsheet').click();
  await expect(worksheetCell(page, 'B2')).toHaveText('Ready to retry');
  await action(page, 'Close workbook').click();
  await expect(panel).toBeVisible();

  let entered, release;
  const started = new Promise((resolve) => { entered = resolve; });
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(worker, async (route) => { entered(); await held; await route.continue().catch(() => {}); });
  try {
    await action(panel, 'Open in spreadsheet').click();
    await started;
    await action(panel, 'Cancel opening workbook').click();
    await expect(panel).toBeVisible();
    await expect(cell(panel, 'B2')).toHaveValue('Ready to retry');
    await expect(action(panel, 'Open in spreadsheet')).toBeFocused();
    await expect(action(page, 'Back to PDF')).toHaveCount(0);
  } finally {
    release();
    await page.unroute(worker);
  }
  await action(panel, 'Open in spreadsheet').click();
  await expect(worksheetCell(page, 'B2')).toHaveText('Ready to retry');
});

test('finds two tables on a page and preserves independent edits and choices through worksheet layouts', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  await open(page, await stockTablePdf(page.url(), { returns: 'open-sides' }), 'Inventory and returns.pdf');
  const panel = await tableTool(page, await readerPdfTool(page, 'PDF to Excel'));
  await panel.getByLabel('Pages to extract').fill('1-2');
  await extract(panel);
  const table = panel.getByLabel('Table to review');
  const layout = panel.getByLabel('Worksheet layout');
  await expect(layout).toHaveValue('table');
  await expect(panel.locator('.table-selection')).toHaveCount(2);
  await expect(cell(panel, 'A2')).toHaveValue('00007');
  await table.selectOption('1:2');
  await expect(cell(panel, 'A2')).toHaveValue('R-0042');
  await cell(panel, 'B2').fill('Return checked');
  await panel.getByLabel('Export column C as numbers').check();
  await panel.getByLabel('Preview page').selectOption('2');
  await expect(cell(panel, 'A2')).toHaveValue('00008');
  await panel.getByLabel('Export column C as numbers').uncheck();
  await panel.getByLabel('Preview page').selectOption('1');
  await expect(table).toHaveValue('1:2');
  await expect(cell(panel, 'B2')).toHaveValue('Return checked');
  await expect(panel.getByText('11 rows · 3 sheets', { exact: true })).toBeVisible();
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: info.outputPath('multiple-tables-mobile.png') });
  const split = await workbook(page, panel, 'all-tables.xlsx');
  expect(split.sheets.map(({ name }) => name)).toEqual(['Page 1 · Table 1', 'Page 1 · Table 2', 'Page 2 · Table 1']);
  expect(split.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '00007' });
  await split.select({ index: 1 });
  expect(split.value({ row: 1, col: 1 }).text).toBe('Return checked');
  expect(split.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 'n', raw: '3' });
  await split.select({ index: 2 });
  expect(split.value({ row: 1, col: 2 }).cell).toMatchObject({ type: 's', raw: '32' });
  await layout.selectOption('page');
  await expect(panel.getByText('The combined tables have different columns or headers.', { exact: false })).toBeVisible();
  const perPage = await workbook(page, panel, 'two-page-sheets.xlsx');
  expect(perPage.sheets.map(({ name }) => name)).toEqual(['Page 1', 'Page 2']);
  expect(perPage.value({ row: 4, col: 0 }).text).toBe('Return code');
  expect(perPage.value({ row: 5, col: 1 }).text).toBe('Return checked');
  await layout.selectOption('combined');
  await expect(panel.getByText('10 rows · 1 sheet', { exact: true })).toBeVisible();
  await layout.selectOption('table');
  await panel.getByLabel('Include this table').uncheck();
  await expect(panel.getByText('8 rows · 2 sheets', { exact: true })).toBeVisible();
  await expect(cell(panel, 'B2')).toHaveValue('Return checked');
  await panel.getByLabel('Include this table').check();
  await action(panel, 'Open in spreadsheet').click();
  await expect(worksheetCell(page, 'A2')).toHaveText('00007');
  await action(page, 'Back to PDF').click();
  await expect(table).toHaveValue('1:2');
  await expect(cell(panel, 'B2')).toHaveValue('Return checked');
  expect(await panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
});

test('suggests borderless areas with distinct bounds and exports their literal identifiers to Excel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./?lang=en');
  await open(page, await suggestedTablesPdf(), 'Handover tables.pdf');
  const panel = await tableTool(page, await readerPdfTool(page, 'PDF to Excel'));
  await panel.getByLabel('Pages to extract').fill('1-2');
  await extract(panel);
  const tables = panel.getByLabel('Table to review');
  await expect(panel.getByLabel('Worksheet layout')).toHaveValue('table');
  await expect(tables.locator('option')).toHaveCount(2);
  await expect(panel.getByText('Area suggested from text alignment', { exact: false })).toBeVisible();
  await expect(cell(panel, 'A2')).toHaveValue('0042');
  await expect(cell(panel, 'B4')).toHaveValue('Tube holder\nOutdoor rated');
  await tables.selectOption('1:2');
  await expect(cell(panel, 'A1')).toHaveValue('Status');
  await expect(cell(panel, 'B5')).toHaveValue('West crew');
  await panel.getByLabel('Preview page').selectOption('2');
  await expect(tables.locator('option')).toHaveCount(2);
  await expect(cell(panel, 'A2')).toHaveValue('0007');
  await tables.selectOption('2:2');
  await expect(cell(panel, 'A2')).toHaveValue('0091');
  const out = await workbook(page, panel, 'suggested-tables.xlsx');
  expect(out.sheets.map(({ name }) => name)).toEqual(['Page 1 · Table 1', 'Page 1 · Table 2', 'Page 2 · Table 1', 'Page 2 · Table 2']);
  expect(out.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '0042' });
  expect(out.value({ row: 3, col: 1 }).text).toBe('Tube holder\nOutdoor rated');
  await out.select({ index: 3 });
  expect(out.value({ row: 1, col: 0 }).cell).toMatchObject({ type: 's', raw: '0091' });
  await action(panel, 'Adjust selection').click();
  await panel.getByLabel('Suggest separate borderless tables').uncheck();
  await panel.getByLabel('Preview page').selectOption('1');
  await extract(panel);
  await expect(panel.getByLabel('Table to review')).toHaveCount(0);
  await expect(panel.getByText('Aligned by text position', { exact: false })).toBeVisible();
});

test('draws multiple manual areas with a borderless table and a separate choice for another page', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, await stockTablePdf(page.url(), { returns: 'borderless' }), 'Mixed layouts.pdf');
  const panel = await tableTool(page, await readerPdfTool(page, 'PDF to Excel'));
  await panel.getByLabel('Pages to extract').fill('1-2');
  await drawArea(page, panel, .07, .15, .933, .35);
  await action(panel, 'Add table area').click();
  await expect(action(panel, 'Extract and review')).toBeDisabled();
  await drawArea(page, panel, .067, .438, .933, .57);
  await expect(panel.getByLabel('Selected area')).toHaveValue('1');
  await action(panel, 'Add table area').click();
  await action(panel, 'Cancel adding area').click();
  await expect(panel.locator('.table-selection')).toHaveCount(2);
  await panel.getByLabel('Preview page').selectOption('2');
  await panel.getByLabel('Apply the next selection to this page only').check();
  await panel.getByLabel('Selected area').selectOption('1');
  await action(panel, 'Remove selected area').click();
  await expect(panel.locator('.table-selection')).toHaveCount(1);
  await panel.getByLabel('Preview page').selectOption('1');
  await expect(panel.locator('.table-selection')).toHaveCount(2);
  await extract(panel);
  await panel.getByLabel('Table to review').selectOption('1:2');
  await expect(cell(panel, 'A2')).toHaveValue('R-0042');
  await expect(cell(panel, 'B2')).toHaveValue('Wrong size');
  await expect(panel.getByText('Aligned by text position · PDF text')).toBeVisible();
  await expect(panel.getByText('11 rows · 3 sheets', { exact: true })).toBeVisible();
  await panel.getByLabel('Preview page').selectOption('2');
  await expect(panel.getByLabel('Table to review')).toHaveCount(0);
  await expect(cell(panel, 'A2')).toHaveValue('00008');
});

test('recognizes a scanned table on a page that also contains a native table', async ({ page }) => {
  await page.goto('./?lang=en');
  await open(page, await mixedTablePdf(page, page.url()), 'Native and scanned tables.pdf');
  const panel = await tableTool(page);
  await extract(panel);
  await expect(cell(panel, 'A2')).toHaveValue('00007');
  await expect(panel.getByText('Grid lines detected · PDF text')).toBeVisible();
  await panel.getByLabel('Table to review').selectOption('1:2');
  await expect(panel.getByText('Grid lines detected · Scanned text')).toBeVisible();
  await expect(cell(panel, 'B2')).toHaveValue('Valve housing');
  await expect(cell(panel, 'C3')).toHaveValue('16');
  await expect(panel.getByText('7 rows · 2 sheets', { exact: true })).toBeVisible();
  await action(panel, 'Close dialog').click();
  await action(page, 'Close file').click();
  await expectScanWorkersClosed(page);
});

test('keeps horizontal scrolling in the grid on a 390 px touch viewport', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=zh');
    await open(page, await stockTablePdf(page.url()), 'Stock mobile.pdf');
    await (await readerPdfTool(page, 'PDF 转 Excel', { touch: true, chinese: true })).tap();
    const panel = page.getByRole('dialog', { name: 'PDF 转 Excel' });
    await action(panel, '提取并核对').tap();
    await action(panel, '放大表格区域').tap();
    await panel.getByRole('textbox', { name: '单元格 B4', exact: true }).fill('备用卡扣 · 已核对');
    const widths = await panel.evaluate((element) => {
      const grid = element.querySelector('.table-cell-scroll');
      return { dialog: element.scrollWidth - element.clientWidth, cells: grid.scrollWidth - grid.clientWidth };
    });
    expect(widths.dialog).toBeLessThanOrEqual(1);
    expect(widths.cells).toBeGreaterThan(200);
    if (evidence) await page.screenshot({ path: join(evidence, 'stock-mobile.png'), animations: 'disabled' });
    const [download] = await Promise.all([page.waitForEvent('download'), action(panel, '下载 Excel').tap()]);
    const output = await readFile(await download.path());
    const { book } = await Workbook.open(new File([output], download.suggestedFilename()));
    expect(book.value({ row: 3, col: 1 }).text).toBe('备用卡扣 · 已核对');
  } finally { await context.close(); }
});
