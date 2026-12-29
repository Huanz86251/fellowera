import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { pageTables } from '../../src/pdf/edit/table-data.js';
import { pageTableTask } from '../../src/pdf/edit/page-table-file.js';
import { placedTableTags, placedTableTree } from '../../src/pdf/edit/page-table-tags.js';
import { preflightTableAttributes } from '../../src/pdf/preflight-table-attributes.js';
import { pageTablePdf } from '../pdf-page-table-fixture.mjs';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const canvas = (page) => page.locator('.edit-sheet');
const panel = (page) => page.getByRole('region', { name: 'Tables on this page', exact: true });
const mark = (page) => button(canvas(page), 'Table');
const cell = (root, row, column) => root.getByRole('textbox', { name: 'Row ' + row + ' column ' + column, exact: true });
const managed = (pdf) => pageTables(pdf.getPage(1));
const readingTable = (pdf, table) => placedTableTags(placedTableTree(pdf), pdf.getPage(1), table.formRef, table.form.dict);
const readingRoles = (table) => table.rows.map(({ cells }) => cells.map(({ role, tag, mcid }) => [role, preflightTableAttributes(tag).scope, mcid]));

async function open(page, bytes, edit, language = 'en') {
  await page.goto('./?lang=' + language);
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Equipment inventory.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  if (edit) {
    await button(page, 'Edit PDF').click();
    await expect(canvas(page).locator('img')).toBeVisible({ timeout: 16_000 });
  }
}

async function pageTwo(page) {
  const rail = page.getByRole('complementary', { name: 'Edit page navigation' });
  if (!await rail.isVisible()) await button(page, 'Open page list').click();
  await button(rail, 'Page 2').click();
  await expect(canvas(page).getByRole('img', { name: 'Preview of page 2', exact: true })).toBeVisible();
}

async function place(page) {
  await expect(page.getByRole('heading', { name: 'Place the table', exact: true })).toBeVisible({ timeout: 20_000 });
  const bounds = await canvas(page).boundingBox();
  await page.mouse.move(bounds.x + bounds.width * .18, bounds.y + bounds.height * .22);
  await expect(canvas(page).locator('.edit-drag-box img')).toBeVisible();
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .79, bounds.y + bounds.height * .58, { steps: 10 });
  await page.mouse.up();
  await expect(mark(page)).toBeVisible({ timeout: 20_000 });
}

async function save(page, path) {
  const pending = page.waitForEvent('download');
  await button(page, 'Download PDF').click();
  const event = await pending;
  await event.saveAs(path);
  return readFile(path);
}

async function launchTables(page) {
  await button(page, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill('edit placed tables');
  await finder.getByRole('combobox').press('Enter');
  await expect(panel(page)).toBeVisible({ timeout: 16_000 });
}

test('localizes multiple placed table labels and editable cells in Arabic', async ({ page }) => {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
  const text = (key, values = {}) => messages[key].replace(/\{([a-z]+)\}/gu, (_, name) => values[name]);
  const number = new Intl.NumberFormat('ar').format;
  const design = (value) => ({ rows: [['Item', 'Count'], [value, '00017']], header: true, color: '#e4f0e8', fontSize: 11 });
  const add = (bytes, x, value) => pageTableTask(bytes, { pageIndex: 0, change: { action: 'place',
    rect: { x, y: 360, width: 130, height: 80 }, design: design(value) } });
  const first = await add(await pageTablePdf(), 50, 'Maple');
  const second = await add(first.bytes, 255, 'Cedar');
  await open(page, second.bytes, false, 'ar');
  await button(page, text('Find PDF tools')).click();
  const finder = page.getByRole('dialog', { name: text('Find a PDF tool'), exact: true });
  await finder.getByRole('combobox').fill(text('Edit placed tables'));
  await finder.getByRole('combobox').press('Enter');
  const tables = page.getByRole('region', { name: text('Tables on this page'), exact: true });
  for (const index of [1, 2]) {
    await expect(button(canvas(page), text('Table {table}', { table: number(index) }))).toBeVisible();
  }
  await button(tables, text('Table {table}', { table: number(2) }) + ' · ' + number(2) + ' × ' + number(2)).click();
  await button(tables, text('Edit cells')).click();
  const edit = page.getByRole('dialog', { name: text('Edit PDF table'), exact: true });
  await expect(edit.getByRole('textbox', { name: text('Row {row} column {column}', { row: number(2), column: number(1) }) })).toHaveValue('Cedar');
  await expect(button(edit, text('Remove row {row}', { row: number(2) }))).toBeEnabled();
  await expect(button(edit, text('Remove column {column}', { column: number(1) }))).toBeEnabled();
});

test('reopens a native rotated table, edits the grid, moves and resizes it and saves exact cell values', async ({ page }, evidence) => {
  test.setTimeout(75_000);
  const source = await pageTablePdf({ tagged: true });
  await writeFile(evidence.outputPath('source.pdf'), source);
  await open(page, source, false);
  await button(page, 'Fill form').click();
  await page.getByRole('textbox', { name: 'Control number', exact: true }).fill('00019');
  await pageTwo(page);
  await (await editorPdfTool(page, 'Add table')).click();
  const create = page.getByRole('dialog', { name: 'Insert a table in PDF', exact: true });
  await cell(create, 1, 1).fill('Material');
  await cell(create, 1, 2).fill('库存');
  await cell(create, 2, 1).fill('Cedar');
  await cell(create, 2, 2).fill('0009\n直送');
  await cell(create, 3, 1).fill('Original row');
  await create.getByRole('checkbox', { name: 'Header column', exact: true }).check();
  await button(create, 'Place table').click();
  await place(page);
  await expect(page.getByText('Form entries pending', { exact: true })).toBeVisible();
  const first = await save(page, evidence.outputPath('placed.pdf'));
  const placed = await PDFDocument.load(first);
  const [firstTable] = managed(placed);
  expect(firstTable.spec.rows[1]).toEqual(['Cedar', '0009\n直送', '']);
  const initialTags = readingTable(placed, firstTable);
  expect(readingRoles(initialTags)).toEqual([
    [['TH', 'Both', 0], ['TH', 'Column', 1], ['TH', 'Column', undefined]],
    [['TH', 'Row', 3], ['TD', null, 4], ['TD', null, undefined]],
    [['TH', 'Row', 6], ['TD', null, undefined], ['TD', null, undefined]],
  ]);

  await open(page, first, false);
  await launchTables(page);
  await pageTwo(page);
  await button(panel(page), 'Table 1 · 3 × 3').click();
  await mark(page).dblclick();
  const edit = page.getByRole('dialog', { name: 'Edit PDF table', exact: true });
  await expect(cell(edit, 2, 2)).toHaveValue('0009\n直送');
  await expect(edit.getByRole('checkbox', { name: 'Header column', exact: true })).toBeChecked();
  await cell(edit, 2, 1).fill('冷杉');
  await button(edit, 'Add row').click();
  await cell(edit, 4, 1).fill('Warranty 289');
  await page.screenshot({ path: evidence.outputPath('edit-cells.png'), animations: 'disabled' });
  await button(edit, 'Save table').click();
  await expect(edit).toBeHidden({ timeout: 17_000 });
  await expect(button(panel(page), 'Table 1 · 4 × 3')).toBeVisible();
  const before = await mark(page).boundingBox();
  await page.mouse.move(before.x + before.width * .4, before.y + before.height * .6);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width * .4 + 28, before.y + before.height * .6 + 22, { steps: 9 });
  await page.mouse.up();
  await expect.poll(async () => (await mark(page).boundingBox())?.x ?? 0).toBeGreaterThan(before.x + 12);
  const resizer = button(canvas(page), 'Resize table from bottom right');
  await expect(resizer).toBeVisible();
  const smaller = await mark(page).boundingBox();
  await resizer.focus();
  await resizer.press('Shift+ArrowRight');
  await expect.poll(async () => (await mark(page).boundingBox())?.width ?? 0).toBeGreaterThan(smaller.width + 2);
  await button(page, 'Undo PDF edit').click();
  await expect.poll(async () => (await mark(page).boundingBox())?.width ?? 0).toBeCloseTo(smaller.width, 0);
  await button(page, 'Redo PDF edit').click();
  await expect.poll(async () => (await mark(page).boundingBox())?.width ?? 0).toBeGreaterThan(smaller.width + 2);

  const bytes = await save(page, evidence.outputPath('changed.pdf'));
  const pdf = await PDFDocument.load(bytes);
  const [table] = managed(pdf);
  expect(table.spec.rows[1]).toEqual(['冷杉', '0009\n直送', '']);
  expect(table.spec.rows[3][0]).toBe('Warranty 289');
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  expect(pdf.getPage(1).node.Annots().size()).toBe(1);
  expect(pdf.getForm().getTextField('Control number').getText()).toBe('00019');
  const nextTags = readingTable(pdf, table);
  expect(nextTags.ref.toString()).toBe(initialTags.ref.toString());
  expect(nextTags.rows[1].cells[0].ref.toString()).toBe(initialTags.rows[1].cells[0].ref.toString());
  expect(readingRoles(nextTags)[3][0]).toEqual(['TH', 'Row', 9]);
  expect(pdf.context.lookup(firstTable.formRef)).toBeUndefined();
  await button(page, 'Back to reading').click();
  await button(page, 'Reading').click();
  const words = page.getByRole('article');
  await expect(words).toContainText('冷杉');
  await expect(words).toContainText('0009');
  await expect(words).toContainText('Warranty 289');
});

test('erases table text and its editable source data and restores both with undo', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  await open(page, await pageTablePdf({ tagged: true }), true);
  await pageTwo(page);
  await (await editorPdfTool(page, 'Add table')).click();
  const create = page.getByRole('dialog', { name: 'Insert a table in PDF', exact: true });
  await cell(create, 1, 1).fill('Archive record');
  await cell(create, 2, 1).fill('Temporary 92651');
  await button(create, 'Place table').click();
  await place(page);
  const tableBox = await mark(page).boundingBox();
  const prior = await PDFDocument.load(await save(page, evidence.outputPath('before-erase.pdf')));
  const [original] = managed(prior);
  const reading = readingTable(prior, original);
  await (await editorPdfTool(page, 'Remove watermarks and clean up')).click();
  await button(page, 'Draw an area to erase').click();
  await page.mouse.move(tableBox.x - 4, tableBox.y - 4);
  await page.mouse.down();
  await page.mouse.move(tableBox.x + tableBox.width + 4, tableBox.y + tableBox.height + 4, { steps: 12 });
  await page.mouse.up();
  const confirm = page.getByRole('dialog', { name: 'Erase this region?', exact: true });
  await button(confirm, 'Erase and fill white').click();
  await expect(page.getByText('The selected region has been cleared.')).toBeVisible({ timeout: 18_000 });
  const erased = await save(page, evidence.outputPath('erased.pdf'));
  const after = await PDFDocument.load(erased);
  expect(managed(after)).toHaveLength(0);
  expect(placedTableTree(after).parents.get(reading.key)).toBeUndefined();
  expect(after.context.lookup(original.formRef)).toBeUndefined();
  expect(after.context.lookup(reading.ref)).toBeUndefined();
  expect(after.catalog.lookup(PDFName.of('StructTreeRoot'))).toBeDefined();
  await button(page, 'Undo PDF edit').click();
  await launchTables(page);
  await button(panel(page), 'Table 1 · 3 × 3').click();
  await button(panel(page), 'Edit cells').click();
  const dialog = page.getByRole('dialog', { name: 'Edit PDF table', exact: true });
  await expect(cell(dialog, 2, 1)).toHaveValue('Temporary 92651');
  await button(dialog, 'Cancel').click();
  await open(page, erased, false);
  await button(page, 'Reading').click();
  await page.getByRole('textbox', { name: 'Jump to page', exact: true }).fill('2');
  await page.getByRole('textbox', { name: 'Jump to page', exact: true }).press('Enter');
  await expect(page.getByRole('article')).toContainText('Inventory before delivery');
  await expect(page.getByRole('article')).not.toContainText('Temporary 92651');
});

test('pastes a multiline table and saves it through touch targets at 390 pixels', async ({ browser, baseURL }, evidence) => {
  const source = await pageTableTask(await pageTablePdf(), { pageIndex: 1, change: { action: 'place',
    rect: { x: 85, y: 80, width: 150, height: 280 }, design: { rows: [['Name', 'Count'], ['Desk', '7']],
      header: true, color: '#e4f0e8', fontSize: 13 } } });
  const page = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await open(page, source.bytes, false);
    await launchTables(page);
    await pageTwo(page);
    await button(panel(page), 'Table 1 · 2 × 2').tap();
    await button(panel(page), 'Edit cells').tap();
    const dialog = page.getByRole('dialog', { name: 'Edit PDF table' });
    await button(dialog, 'Paste table').tap();
    await dialog.getByRole('textbox', { name: 'Paste cells here' }).evaluate((control) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', '物品\t数量\n"直送\n第二行"\t00038');
      control.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    await expect(cell(dialog, 2, 1)).toHaveValue('直送\n第二行');
    await expect(cell(dialog, 2, 2)).toHaveValue('00038');
    const commit = button(dialog, 'Save table');
    await commit.scrollIntoViewIfNeeded();
    expect(await commit.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height - 2));
    })).toBe(true);
    await page.screenshot({ path: evidence.outputPath('touch-table.png'), animations: 'disabled' });
    await commit.tap();
    await expect(dialog).toBeHidden({ timeout: 16_000 });
    const output = await save(page, evidence.outputPath('touch.pdf'));
    expect(managed(await PDFDocument.load(output))[0].spec.rows).toEqual([['物品', '数量'], ['直送\n第二行', '00038']]);
  } finally { await page.close(); }
});

test('keeps a quoted multiline cell when a pasted CSV heading contains extra punctuation', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  await open(page, await pageTablePdf({ tagged: true }), true);
  await pageTwo(page);
  await (await editorPdfTool(page, 'Add table')).click();
  const dialog = page.getByRole('dialog', { name: 'Insert a table in PDF', exact: true });
  async function paste(text) {
    await button(dialog, 'Paste table').click();
    await dialog.getByRole('textbox', { name: 'Paste cells here' }).evaluate((control, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      control.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, text);
  }
  await paste('ID\tCode\tCity,State\n01\tUS\tAlbany,"NY"\n02\tUS\tBoston,MA');
  await expect(cell(dialog, 2, 3)).toHaveValue('Albany,"NY"');
  await paste('"North, East",a;b;c');
  await expect(cell(dialog, 1, 1)).toHaveValue('North, East');
  await expect(cell(dialog, 1, 2)).toHaveValue('a;b;c');
  await paste('Office; city; district,Note\r\n0017,"North\nSouth"');
  await expect(cell(dialog, 2, 2)).toHaveValue('North\nSouth');
  await expect(dialog.getByRole('textbox', { name: /^Row [0-9]+ column [0-9]+$/ })).toHaveCount(4);
  await button(dialog, 'Place table').click();
  await place(page);
  const output = await save(page, evidence.outputPath('pasted.pdf'));
  expect(managed(await PDFDocument.load(output))[0].spec.rows).toEqual([
    ['Office; city; district', 'Note'], ['0017', 'North\nSouth'],
  ]);
});
