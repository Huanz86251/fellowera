import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { collectPreflightFields } from '../../src/pdf/preflight-fields.js';
import { collectPreflightFigures } from '../../src/pdf/preflight-figures.js';
import { inspectPreflightOrder } from '../../src/pdf/preflight-order.js';
import { collectPreflightTables } from '../../src/pdf/preflight-tables.js';
import { makeControlDescriptionFixture, makeFieldDescriptionFixture, makeFigureDescriptionFixture, makePreflightFixture,
  makeReadingOrderFixture, makeTableHeaderFixture } from '../pdf-preflight-fixture.mjs';
import { readerPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const checks = (page) => page.getByRole('dialog', { name: 'Check PDF delivery', exact: true });
const review = (page) => page.getByRole('dialog', { name: 'Review a PDF page', exact: true });
const tableHeaders = (page) => page.getByRole('dialog', { name: 'Review table headers', exact: true });
const row = (dialog, text) => dialog.locator('.preflight-finding').filter({ has: dialog.page().getByRole('heading', { name: text, exact: true }) });

async function open(page, original, name = 'Dispatch handover') {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(original),
  });
  await expect(page.getByRole('heading', { name, exact: true, level: 1 })).toBeVisible();
}

const cjkFigure = '两根绿柱显示下午的乘客数比上午多。';
const laterFigure = 'The blue bar shows the second station’s weekly total.';
const descriptionField = (page) => review(page).getByLabel('Figure description', { exact: true });

async function figureDownload(control, run, filename) {
  const ready = control.page().waitForEvent('download');
  await control.click();
  const downloaded = await ready;
  const path = run.outputPath(filename);
  await downloaded.saveAs(path);
  const bytes = await readFile(path);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const figures = collectPreflightFigures(pdf, pdf.getPages(), { reviewPages: new Set([1, 2]) });
  return { bytes, pdf, figures };
}

const tableInventory = (pdf) => collectPreflightTables(pdf, pdf.getPages(), { scope: new Set([1, 2]), review: true });

test('repairs table header links on a narrow reader and keeps its page and draft', async ({ page }, run) => {
  test.setTimeout(80_000);
  const source = await makeTableHeaderFixture();
  await writeFile(run.outputPath('table-headers-source.pdf'), source);
  await page.setViewportSize({ width: 320, height: 740 });
  await open(page, source, 'Daily passenger report');
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  const finding = row(checks(page), 'Table headers');
  await expect(finding).toContainText('3 data cells have no identifiable headers');
  await button(finding, 'Review table headers').click();
  const dialog = tableHeaders(page);
  const grid = dialog.getByRole('grid', { name: 'Table cells', exact: true });
  const locate = button(dialog, 'Locate cell · Row 2, column 2');
  await expect(locate).toBeVisible();
  await expect(locate).toHaveAttribute('aria-pressed', 'true');
  const coordinates = await locate.evaluate(({ style }) => [style.left, style.top, style.width, style.height].map(parseFloat));
  const expected = [228 / 550, 133 / 390, 29 / 550, 97 / 390].map((value) => value * 100);
  for (const [index, value] of coordinates.entries()) expect(Math.abs(value - expected[index])).toBeLessThan(0.2);
  await dialog.getByLabel('Page zoom').selectOption('cell');
  await expect(dialog.locator('figcaption')).toContainText('Cell close-up · Page 1');
  await expect(dialog.getByText('1 header link has no matching cell.')).toBeVisible();
  await button(dialog, 'Use first row as column headers').click();
  await button(dialog, 'Use first column as row headers').click();
  await dialog.getByText('Assign specific headers', { exact: true }).click();
  await dialog.getByRole('checkbox', { name: 'Daily totals', exact: true }).check();
  await expect(grid.getByRole('gridcell', { selected: true })).toContainText('00047');
  await dialog.getByRole('checkbox', { name: 'Route 77', exact: true }).check();
  await expect(dialog.getByText('1 header link has no matching cell.')).toHaveCount(0);
  await button(dialog, 'Original').click();
  await expect(dialog.getByText('1 header link has no matching cell.')).toBeVisible();
  await button(dialog, 'Edited').click();
  await expect(dialog.getByText('1 header link has no matching cell.')).toHaveCount(0);

  await dialog.getByLabel('Page with this table').selectOption('2');
  await expect(grid.getByRole('button', { name: /Row 3, column 2 · 00105/u })).toBeVisible();
  const total = grid.getByRole('button', { name: /Row 3, column 3 · 190/u });
  await total.focus();
  await total.press('ArrowLeft');
  await expect(grid.getByRole('button', { name: /Row 3, column 2 · 00105/u })).toBeFocused();
  await button(dialog, 'Back to check results').click();
  const reopen = button(finding, 'Review table headers · 4');
  await expect(reopen).toBeFocused();
  await reopen.click();
  await expect(dialog.getByLabel('Page with this table')).toHaveValue('2');
  await expect(grid.getByRole('gridcell', { selected: true })).toContainText('00105');
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('Table headers verified', { exact: true })).toBeFocused();
  const saved = await figureDownload(button(dialog, 'Download PDF copy'), run, 'table-headers-reader.pdf');
  const inventory = tableInventory(saved.pdf);
  expect(inventory.missing).toBe(0);
  expect(inventory.unresolved).toBe(0);
  expect(inventory.records[0].cells[3].headers.map(({ label }) => label)).toEqual(['period-header', 'route-header']);
  expect(inventory.records[0].cells[5].headers.map(({ label }) => label)).toEqual(['route-header', 'period-header']);
  expect(saved.pdf.getForm().getTextField('Route code').getText()).toBe('00047');
  await button(dialog, 'Open checked copy').click();
  await expect(page.getByRole('heading', { name: 'Daily passenger report.headers', exact: true })).toBeVisible();
});

test('links a header without an ID across pages and keeps the selected cell and older links', async ({ page }, run) => {
  test.setTimeout(80_000);
  const source = await makeTableHeaderFixture({ extraIdentifiers: 65 });
  await writeFile(run.outputPath('linked-headers-source.pdf'), source);
  await page.setViewportSize({ width: 320, height: 740 });
  await open(page, source, 'Linked table headers');
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  const finding = row(checks(page), 'Table headers');
  await button(finding, 'Review table headers').click();
  const dialog = tableHeaders(page);
  const grid = dialog.getByRole('grid', { name: 'Table cells', exact: true });
  await grid.getByRole('button', { name: /Row 2, column 3 · 122/u }).click();
  await dialog.getByText('Assign specific headers', { exact: true }).click();
  await dialog.getByRole('checkbox', { name: 'Route label', exact: true }).check();
  await dialog.getByRole('checkbox', { name: 'Daily totals', exact: true }).check();
  await expect(grid.getByRole('gridcell', { selected: true })).toContainText('122');
  await expect(grid.getByRole('gridcell').filter({ hasText: 'Route label' })).toHaveAttribute('data-linked', 'true');
  await dialog.getByText('Link these headers to more cells', { exact: true }).click();
  await expect(dialog.getByRole('checkbox', { name: '00105', exact: true })).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: '190', exact: true }).check();
  await button(dialog, 'Link 1 selected cell').click();
  await expect(dialog.getByRole('heading', { name: 'Associated headers', exact: true })).toBeFocused();
  await dialog.getByLabel('Page with this table').selectOption('2');
  await grid.getByRole('button', { name: /Row 3, column 3 · 190/u }).click();
  await expect(button(dialog, 'Route label')).toBeVisible();
  await button(dialog, 'Original').click();
  await expect(button(dialog, 'Route label')).toHaveCount(0);
  await button(dialog, 'Edited').click();
  await expect(button(dialog, 'Route label')).toBeVisible();
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('Table headers verified', { exact: true })).toBeFocused();
  const saved = await figureDownload(button(dialog, 'Download PDF copy'), run, 'linked-headers-reader.pdf');
  const { records: [{ cells }] } = tableInventory(saved.pdf);
  expect(cells[0].identityLabel).toBe('FellowEra table header 2');
  expect(cells[4].headers.map(({ key }) => key)).toEqual([cells[0].identity, cells[1].identity]);
  expect(cells[6].headers).toEqual(cells[4].headers);
  expect(cells[5].headers.map(({ label }) => label)).toEqual(['route-header', 'period-header']);
  expect(cells[3].headers.map(({ label }) => label)).toEqual(['missing-header']);
  await button(dialog, 'Open checked copy').click();
  await expect(page.getByRole('heading', { name: 'Linked table headers.headers', exact: true })).toBeVisible();
});

test('applies a table-cell role change through editor history and keeps a typed form answer', async ({ page }, run) => {
  test.setTimeout(90_000);
  const source = await makeTableHeaderFixture();
  await writeFile(run.outputPath('table-headers-editor-source.pdf'), source);
  await open(page, source, 'Editor table');
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Forms').click();
  await page.getByRole('region', { name: 'Fill forms' }).getByRole('textbox', { name: 'Route code', exact: true }).fill('00058');
  await button(editor, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await finder.getByRole('combobox').fill('table header scope');
  await finder.getByRole('option', { name: /Check PDF delivery/u }).click();
  await button(row(checks(page), 'Table headers'), 'Review table headers').click();

  const dialog = tableHeaders(page);
  const grid = dialog.getByRole('grid', { name: 'Table cells', exact: true });
  await grid.getByRole('button', { name: /Row 2, column 3 · 122/u }).click();
  await dialog.getByLabel('Cell role').selectOption({ label: 'Header · specific links' });
  await expect(grid.getByRole('gridcell', { selected: true })).toHaveAttribute('data-header', 'true');
  await grid.getByRole('button', { name: /Row 3, column 3 · 190/u }).click();
  await dialog.getByText('Assign specific headers', { exact: true }).click();
  await dialog.getByRole('checkbox', { name: '122', exact: true }).check();
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('Table headers verified', { exact: true })).toBeFocused();
  await button(dialog, 'Apply to editor').click();
  await expect(dialog).toBeHidden();

  const download = button(editor, 'Download PDF');
  for (const [state, action, expected] of [['applied', null, 'TH'], ['undone', 'Undo PDF edit', 'TD'], ['redone', 'Redo PDF edit', 'TH']]) {
    if (action) await button(editor, action).click();
    const saved = await figureDownload(download, run, 'table-headers-editor-' + state + '.pdf');
    const inventory = tableInventory(saved.pdf);
    expect(inventory.records[0].cells[4].role).toBe(expected);
    const [header, data] = [inventory.records[0].cells[4], inventory.records[0].cells[6]];
    expect(header.scope).toBeNull();
    if (expected === 'TH') expect(data.headers.map(({ key }) => key)).toEqual([header.identity]);
    else expect(data.headers).toBeNull();
    expect(inventory.records[0].cells[5].headers.map(({ label }) => label)).toEqual(['route-header', 'period-header']);
    expect(saved.pdf.getForm().getTextField('Route code').getText()).toBe('00058');
  }
});

test('locates a cropped figure, keeps descriptions across pages and reopens the checked copy on a narrow screen', async ({ page }, run) => {
  test.setTimeout(75_000);
  const source = await makeFigureDescriptionFixture();
  await writeFile(run.outputPath('figure-source.pdf'), source);
  await page.setViewportSize({ width: 320, height: 810 });
  await open(page, source, 'Chart packet');
  const origin = new URL(page.url()).origin;
  const outside = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) outside.push(request.url());
  });
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  const finding = row(checks(page), 'Figure descriptions');
  const first = button(finding, 'Figure descriptions, page 1');
  await first.click();
  const dialog = review(page);
  const outline = dialog.locator('.figure-location');
  await expect(outline).toBeVisible();
  const coordinates = await outline.evaluate(({ style }) => [style.left, style.top, style.width, style.height].map(parseFloat));
  const expected = [341 / 550, 35 / 390, 144 / 550, 123 / 390].map((value) => value * 100);
  for (const [index, value] of coordinates.entries()) expect(Math.abs(value - expected[index])).toBeLessThan(1.4);
  const width = (await outline.boundingBox()).width;
  await dialog.getByLabel('Page zoom').selectOption('figure');
  await expect(dialog.getByText('Figure close-up · Page 1', { exact: true })).toBeVisible();
  await expect.poll(async () => (await outline.boundingBox())?.width).toBeGreaterThan(width * 2);
  await descriptionField(page).fill(cjkFigure);
  await page.screenshot({ path: run.outputPath('figure-close-up-320.png') });

  const pages = dialog.getByLabel('Page with figures');
  await dialog.getByLabel('Page zoom').selectOption('100');
  await pages.selectOption('2');
  await expect(outline).toBeVisible();
  const formPosition = await outline.evaluate(({ style }) => [parseFloat(style.left), parseFloat(style.top)]);
  expect(Math.abs(formPosition[0] - 66 / 480 * 100)).toBeLessThan(1.4);
  expect(Math.abs(formPosition[1] - 164 / 660 * 100)).toBeLessThan(1.4);
  await descriptionField(page).fill(laterFigure);
  await dialog.getByLabel('Figure on this page').selectOption({ label: 'Figure 1 · Uses replacement text' });
  await expect(dialog.getByRole('region', { name: 'Figure descriptions' }).getByText('Station P7', { exact: true })).toBeVisible();
  await expect(descriptionField(page)).toHaveCount(0);
  await button(dialog, 'Back to check results').click();
  await expect(first).toBeFocused();
  await first.click();
  await expect(descriptionField(page)).toHaveValue(cjkFigure);
  await pages.selectOption('2');
  await expect(descriptionField(page)).toHaveValue(laterFigure);

  const engine = /qpdf\.wasm(?:\?|$)/u;
  let release;
  let requestSeen;
  const waitForEngine = new Promise((resolve) => { requestSeen = resolve; });
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(engine, (route) => { requestSeen(); return held.then(() => route.continue()).catch(() => {}); });
  try {
    await button(dialog, 'Check edited copy').click();
    await waitForEngine;
    expect(page.workers().some((worker) => new URL(worker.url()).pathname.split('/').at(-1).startsWith('preflight.worker'))).toBe(true);
    await button(dialog, 'Stop preparation').click();
    await expect(descriptionField(page)).toHaveValue(laterFigure);
    await expect.poll(() => page.workers().some((worker) => new URL(worker.url()).pathname.split('/').at(-1).startsWith('preflight.worker'))).toBe(false);
  } finally {
    release();
    await page.unroute(engine);
  }
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('2 figure descriptions verified', { exact: true })).toBeFocused();
  const delivery = button(dialog, 'Download PDF copy');
  const viewport = dialog.locator('.figure-review-scroll');
  const beforeScroll = await viewport.evaluate((element) => element.scrollTop);
  const view = await viewport.boundingBox();
  await page.mouse.move(view.x + view.width / 2, view.y + view.height - 5);
  await page.mouse.wheel(0, beforeScroll > 40 ? -240 : 240);
  await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).not.toBe(beforeScroll);
  const actionEdges = await delivery.evaluate((element) => {
    const { left, width, top, bottom } = element.getBoundingClientRect();
    return [top + 3, bottom - 3].map((y) => element.contains(document.elementFromPoint(left + width / 2, y)));
  });
  expect(actionEdges).toEqual([true, true]);
  await descriptionField(page).focus();
  await descriptionField(page).scrollIntoViewIfNeeded();
  const input = await descriptionField(page).boundingBox();
  const actions = await dialog.locator('.figure-description-actions').boundingBox();
  expect(input.y + input.height).toBeLessThanOrEqual(actions.y);
  await expect(delivery).toBeInViewport();
  const saved = await figureDownload(delivery, run, 'figure-descriptions.pdf');
  expect(saved.figures.count).toBe(0);
  expect(saved.figures.records.map(({ description }) => description)).toEqual([cjkFigure, 'Earlier regional total', 'Station P7', laterFigure]);
  expect(saved.pdf.getForm().getTextField('Route code').getText()).toBe('00047');
  await page.screenshot({ path: run.outputPath('figure-delivery-320.png') });

  await button(dialog, 'Open checked copy').click();
  await expect(page.getByRole('heading', { name: 'Chart packet.described', exact: true, level: 1 })).toBeVisible();
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  await expect(button(checks(page), 'Review figure descriptions')).toBeVisible();
  await expect(row(checks(page), 'Figure descriptions')).toHaveCount(0);
  await button(checks(page), 'Review figure descriptions').click();
  await review(page).getByLabel('Page with figures').selectOption('1');
  await expect(descriptionField(page)).toHaveValue(cjkFigure);
  await button(review(page), 'Back to check results').click();
  await button(checks(page), 'Close dialog').click();
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(outside).toEqual([]);
});

test('applies a changed figure description through PDF editor history and keeps the native output through undo and redo', async ({ page }, run) => {
  test.setTimeout(65_000);
  const source = await makeFigureDescriptionFixture();
  await open(page, source, 'Chart packet');
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await finder.getByRole('combobox').fill('alt text');
  await finder.getByRole('option', { name: /Check PDF delivery/u }).click();
  await button(checks(page), 'Review figure descriptions').click();
  const dialog = review(page);
  await dialog.getByLabel('Figure on this page').selectOption({ label: 'Figure 2 · Has a description' });
  const replacement = 'The blue bar shows the previous reporting period.';
  await expect(descriptionField(page)).toHaveValue('Earlier regional total');
  await descriptionField(page).fill(replacement);
  await button(dialog, 'Check edited copy').click();
  await button(dialog, 'Apply to editor').click();
  await expect(dialog).toBeHidden();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  const applied = await figureDownload(button(editor, 'Download PDF'), run, 'figure-editor-applied.pdf');
  expect(applied.figures.records[1].description).toBe(replacement);
  await button(editor, 'Undo PDF edit').click();
  await expect(button(editor, 'Redo PDF edit')).toBeEnabled();
  const undone = await figureDownload(button(editor, 'Download PDF'), run, 'figure-editor-undone.pdf');
  expect(undone.bytes).toEqual(Buffer.from(source));
  await button(editor, 'Redo PDF edit').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  const redone = await figureDownload(button(editor, 'Download PDF'), run, 'figure-editor-redone.pdf');
  expect(redone.figures.records[1].description).toBe(replacement);
  expect(redone.pdf.getForm().getTextField('Route code').getText()).toBe('00047');
});

const fieldDescription = (page) => review(page).getByLabel('Field description', { exact: true });
const routeDescription = '请选择路线。请保留显示的路线编号。';
const fieldRecords = (pdf) => collectPreflightFields(pdf, pdf.getPages()).records;
const routeField = (pdf) => fieldRecords(pdf).find(({ name }) => name === 'Dispatch.route');

const orderEditor = (page) => page.getByRole('dialog', { name: 'Edit reading order', exact: true });
const orderedRows = (dialog) => dialog.getByRole('list', { name: 'Items in reading order' }).getByRole('button');
function nativeOrder(pdf) { return inspectPreflightOrder(pdf, pdf.getPages()).groups; }

test('locates tagged regions on rotated pages and keeps two reading groups through narrow preview and download', async ({ page }, run) => {
  test.setTimeout(80_000);
  const source = await makeReadingOrderFixture();
  await writeFile(run.outputPath('reading-order-source.pdf'), source);
  await page.setViewportSize({ width: 320, height: 650 });
  await open(page, source, 'Reading sequence');
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  await button(checks(page), 'Edit reading order').click();
  const dialog = orderEditor(page);
  const rows = orderedRows(dialog);
  const blue = rows.filter({ hasText: 'Earlier regional total' });
  await expect(rows.nth(0)).toContainText('Earlier regional total');
  await button(dialog, 'Locate reading item 2').click();
  await expect(rows.nth(1)).toContainText('Transit report');
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true');
  const marker = dialog.locator('.reading-location');
  await expect(marker).toBeVisible();
  const headingBox = await marker.evaluate(({ style }) => [parseFloat(style.left), parseFloat(style.top)]);
  expect(headingBox[0]).toBeGreaterThan(70);
  expect(headingBox[1]).toBeLessThan(25);
  await button(dialog, 'Move earlier').click();
  await expect(rows.nth(0)).toContainText('Transit report');
  await blue.press('Alt+ArrowDown');
  await expect(rows.nth(2)).toContainText('Earlier regional total');
  await button(dialog, 'Original').click();
  await expect(rows.nth(0)).toContainText('Earlier regional total');
  await expect(button(dialog, 'Move earlier')).toBeDisabled();
  await button(dialog, 'Edited').click();
  await expect(rows.nth(0)).toContainText('Transit report');
  await dialog.getByLabel('Reading group', { exact: true }).selectOption({ label: 'Section · Page 2 · 3 items' });
  await expect(dialog.getByRole('img', { name: 'PDF page 2 preview', exact: true })).toBeVisible();
  await rows.filter({ hasText: 'Source schedule' }).click();
  await button(dialog, 'Move earlier').click();
  await button(dialog, 'Move earlier').click();
  await expect(rows.nth(0)).toContainText('Source schedule');
  await button(dialog, 'Back to check results').click();
  const reopen = button(checks(page), 'Edit reading order · 2');
  await expect(reopen).toBeFocused();
  await reopen.click();
  await expect(rows.nth(0)).toContainText('Source schedule');
  await expect(rows.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('Reading order verified', { exact: true })).toBeFocused();
  const download = button(dialog, 'Download PDF copy');
  expect(await download.evaluate((element) => {
    const { left, width, top, bottom } = element.getBoundingClientRect();
    return [top + 3, bottom - 3].every((y) => element.contains(document.elementFromPoint(left + width / 2, y)));
  })).toBe(true);
  await page.screenshot({ path: run.outputPath('reading-order-320.png') });
  const saved = await figureDownload(download, run, 'reading-order-reader.pdf');
  const [document, section] = nativeOrder(saved.pdf);
  expect(document.members.map(({ role, title }) => [role, title]))
    .toEqual([['H1', ''], ['Figure', ''], ['Figure', 'Earlier regional total'], ['Sect', '']]);
  expect(section.members.map(({ role }) => role)).toEqual(['P', 'Figure', 'Figure']);
  expect(saved.pdf.getForm().getTextField('Route code').getText()).toBe('00047');
  await button(dialog, 'Open checked copy').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Reading sequence.ordered', exact: true })).toBeVisible();
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  await button(checks(page), 'Edit reading order').click();
  await dialog.getByLabel('Reading group', { exact: true }).selectOption({ label: 'Section · Page 2 · 3 items' });
  await expect(rows.nth(0)).toContainText('Source schedule');
});

test('drags native reading tags in the editor and keeps a typed field across undo and redo', async ({ page }, run) => {
  test.setTimeout(85_000);
  const source = await makeReadingOrderFixture();
  await writeFile(run.outputPath('reading-order-editor-source.pdf'), source);
  await open(page, source, 'Editor sequence');
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Forms').click();
  await page.getByRole('region', { name: 'Fill forms' }).getByRole('textbox', { name: 'Route code', exact: true }).fill('00058');
  await button(editor, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await finder.getByRole('combobox').fill('reorder pdf tags');
  await finder.getByRole('option', { name: /Check PDF delivery/u }).click();
  await button(checks(page), 'Edit reading order').click();
  const dialog = orderEditor(page);
  const rows = orderedRows(dialog);
  const heading = rows.filter({ hasText: 'Transit report' });
  await expect(heading).toBeVisible();
  await heading.dragTo(rows.nth(0), { targetPosition: { x: 50, y: 6 } });
  await expect(rows.nth(0)).toContainText('Transit report');
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('Reading order verified', { exact: true })).toBeVisible();
  await button(dialog, 'Apply to editor').click();
  await expect(dialog).toBeHidden();
  const download = button(editor, 'Download PDF');
  const applied = await figureDownload(download, run, 'reading-order-editor-applied.pdf');
  expect(nativeOrder(applied.pdf)[0].members[0].role).toBe('H1');
  expect(applied.pdf.getForm().getTextField('Route code').getText()).toBe('00058');
  await button(editor, 'Undo PDF edit').click();
  const undone = await figureDownload(download, run, 'reading-order-editor-undone.pdf');
  expect(nativeOrder(undone.pdf)[0].members[0].title).toBe('Earlier regional total');
  expect(undone.pdf.getForm().getTextField('Route code').getText()).toBe('00058');
  await button(editor, 'Redo PDF edit').click();
  const redone = await figureDownload(download, run, 'reading-order-editor-redone.pdf');
  expect(nativeOrder(redone.pdf)[0].members[0].role).toBe('H1');
  expect(redone.pdf.getForm().getTextField('Route code').getText()).toBe('00058');
});

test('reviews a repeated field across pages and writes field and figure drafts from a narrow reader', async ({ page }, run) => {
  test.setTimeout(75_000);
  const source = await makeFieldDescriptionFixture();
  await writeFile(run.outputPath('field-source.pdf'), source);
  await page.setViewportSize({ width: 320, height: 650 });
  await open(page, source, 'Field packet');
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  const landing = button(checks(page), 'Form field descriptions, page 1');
  await landing.click();
  const dialog = review(page);
  const location = dialog.locator('.field-location');
  await expect(location).toBeVisible();
  const initial = await location.evaluate(({ style }) => [parseFloat(style.left), parseFloat(style.top)]);
  expect(Math.abs(initial[0] - ((282 - 45) / 550) * 100)).toBeLessThan(1.2);
  expect(Math.abs(initial[1] - ((68 - 30) / 390) * 100)).toBeLessThan(1.2);
  await expect(dialog.getByText('Radio group · 2 placements', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Local placement prompt', { exact: true })).toBeVisible();
  await dialog.getByLabel('Page zoom').selectOption('field');
  await expect(dialog.getByText('Field close-up · Page 1', { exact: true })).toBeVisible();
  await dialog.getByRole('searchbox', { name: 'Find a field' }).fill('Dispatch');
  await fieldDescription(page).fill(routeDescription);
  await dialog.getByLabel('Placement to preview').selectOption('1');
  await expect(dialog.getByText('Field close-up · Page 2', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Regional placement prompt', { exact: true })).toBeVisible();
  await expect(fieldDescription(page)).toHaveValue(routeDescription);
  await button(dialog, 'Back to check results').click();
  await expect(landing).toBeFocused();
  await button(checks(page), 'Review field descriptions · 1').click();
  await expect(dialog.getByRole('searchbox', { name: 'Find a field' })).toHaveValue('Dispatch');
  await expect(dialog.getByLabel('Placement to preview')).toHaveValue('1');
  await button(dialog, 'All fields').click();
  const fieldSelect = dialog.getByLabel('Field to describe');
  await fieldSelect.selectOption({ label: 'Dispatch.contact · Page 2 · Has a description' });
  await expect(dialog.getByRole('region', { name: 'Field descriptions' })
    .getByText('Enter the contact number with leading zeros', { exact: true })).toBeVisible();
  await button(dialog, 'Back to check results').click();
  await button(checks(page), 'Figure descriptions, page 1').click();
  const diagram = 'Green bars compare local route ridership.';
  await descriptionField(page).fill(diagram);
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('2 descriptions verified', { exact: true })).toBeFocused();
  const download = button(dialog, 'Download PDF copy');
  expect(await download.evaluate((element) => {
    const { left, width, top, bottom } = element.getBoundingClientRect();
    return [top + 3, bottom - 3].every((y) => element.contains(document.elementFromPoint(left + width / 2, y)));
  })).toBe(true);
  await page.screenshot({ path: run.outputPath('mixed-descriptions-320.png') });
  const saved = await figureDownload(download, run, 'linked-field-descriptions.pdf');
  expect(saved.figures.records[0].description).toBe(diagram);
  expect(routeField(saved.pdf).description).toBe(routeDescription);
  expect(routeField(saved.pdf).placements).toEqual(routeField(await PDFDocument.load(source)).placements);
  expect(saved.pdf.getForm().getTextField('Route code').getText()).toBe('00047');
  expect(saved.pdf.getForm().getRadioGroup('Dispatch.route').getSelected()).toBe('Local');
  await button(dialog, 'Open checked copy').click();
  await expect(page.getByRole('heading', { name: 'Field packet.described', exact: true, level: 1 })).toBeVisible();
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  await expect(button(checks(page), 'Form field descriptions, page 2')).toBeVisible();
  await expect(button(checks(page), 'Form field descriptions, page 1')).toHaveCount(0);
});

test('applies shared field descriptions through editor history and preserves an entered answer', async ({ page }, run) => {
  test.setTimeout(70_000);
  const source = await makeFieldDescriptionFixture();
  await writeFile(run.outputPath('field-editor-source.pdf'), source);
  await open(page, source, 'Field repairs');
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Forms').click();
  const fill = page.getByRole('region', { name: 'Fill forms' });
  const answer = fill.getByRole('textbox', { name: 'Route code', exact: true });
  await answer.fill('00058');
  await button(editor, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await finder.getByRole('combobox').fill('field description');
  await finder.getByRole('option', { name: /Check PDF delivery/u }).click();
  await button(checks(page), 'Form field descriptions, page 1').click();
  const dialog = review(page);
  await fieldDescription(page).fill(routeDescription);
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('1 field description verified', { exact: true })).toBeVisible();
  await button(dialog, 'Apply to editor').click();
  await expect(dialog).toBeHidden();
  const applied = await figureDownload(button(editor, 'Download PDF'), run, 'field-editor-applied.pdf');
  expect(routeField(applied.pdf).description).toBe(routeDescription);
  expect(applied.pdf.getForm().getTextField('Route code').getText()).toBe('00058');
  await button(editor, 'Undo PDF edit').click();
  const undone = await figureDownload(button(editor, 'Download PDF'), run, 'field-editor-undone.pdf');
  expect(routeField(undone.pdf).description).toBe('');
  expect(undone.pdf.getForm().getTextField('Route code').getText()).toBe('00058');
  await button(editor, 'Redo PDF edit').click();
  const redone = await figureDownload(button(editor, 'Download PDF'), run, 'field-editor-redone.pdf');
  expect(routeField(redone.pdf).description).toBe(routeDescription);
  expect(redone.pdf.getForm().getRadioGroup('Dispatch.route').getSelected()).toBe('Local');
});

const controlDescription = (page) => review(page).getByLabel('Control description', { exact: true });
const widgetRecords = (pdf) => collectPreflightFields(pdf, pdf.getPages()).widgets.records;
const actionDescription = '选择本地服务后进入下一页。 Select local service and continue.';

test('finds and describes both overlapping PDF 2.0 controls on a narrow screen', async ({ page }, run) => {
  test.setTimeout(75_000);
  const bytes = await readFile(new URL('../fixtures/pdf-preflight/8.10.2.3-t01-fail-a.pdf', import.meta.url));
  await page.setViewportSize({ width: 320, height: 650 });
  await open(page, bytes, 'Shared control locations');
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  await expect(checks(page).getByText('PDF/UA-2 · Local check', { exact: true })).toBeVisible();
  const finding = row(checks(page), 'Form control descriptions');
  await expect(finding.getByText('2 controls need their own descriptions.', { exact: true })).toBeVisible();
  const location = button(finding, 'Form control descriptions, page 1');
  await location.click();
  const dialog = review(page);
  const search = dialog.getByRole('searchbox', { name: 'Find a control' });
  const selection = dialog.getByLabel('Control to describe');
  await expect(dialog.locator('.field-location')).toBeVisible();
  await dialog.getByLabel('Page zoom').selectOption('field');
  await expect(dialog.getByText('Control close-up · Page 1', { exact: true })).toBeVisible();
  await search.fill('no such control');
  await expect(selection).toHaveCount(0);
  await search.fill('textbox');
  await expect(selection.locator('option:checked')).toHaveText('textbox · Control 1 · Page 1 · Needs a description');
  await expect(dialog.getByText('Shared field description', { exact: true })).toBeVisible();
  await controlDescription(page).fill('请填写联系人编号。');
  await button(dialog, 'Next control').click();
  await expect(selection.locator('option:checked')).toHaveText('textbox · Control 2 · Page 1 · Needs a description');
  await expect(controlDescription(page)).toHaveValue('');
  await controlDescription(page).fill('Confirm the contact reference.');
  await button(dialog, 'Back to check results').click();
  await expect(location).toBeFocused();
  await location.click();
  await expect(search).toHaveValue('textbox');
  await expect(controlDescription(page)).toHaveValue('Confirm the contact reference.');
  await button(dialog, 'Previous control').click();
  await expect(controlDescription(page)).toHaveValue('请填写联系人编号。');
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('2 control descriptions verified', { exact: true })).toBeFocused();
  const download = button(dialog, 'Download PDF copy');
  expect(await download.evaluate((element) => {
    const { left, width, top, bottom } = element.getBoundingClientRect();
    return [top + 3, bottom - 3].every((y) => element.contains(document.elementFromPoint(left + width / 2, y)));
  })).toBe(true);
  await page.screenshot({ path: run.outputPath('verified-controls-320.png') });
  const saved = await figureDownload(download, run, 'public-control-descriptions.pdf');
  expect(widgetRecords(saved.pdf).map(({ position, description }) => [position, description]))
    .toEqual([[1, '请填写联系人编号。'], [2, 'Confirm the contact reference.']]);
  expect(fieldRecords(saved.pdf)[0].description).toBe('textbox');
  await button(dialog, 'Open checked copy').click();
  await expect(page.getByRole('heading', { name: 'Shared control locations.described', exact: true, level: 1 })).toBeVisible();
  await (await readerPdfTool(page, 'Share PDF')).click();
  await button(page, 'Check PDF delivery').click();
  await expect(row(checks(page), 'Form control labels')).toBeVisible();
  await expect(finding).toHaveCount(0);
});

test('reviews a rotated control action and keeps entered values across description undo and redo', async ({ page }, run) => {
  test.setTimeout(85_000);
  const bytes = await makeControlDescriptionFixture();
  await writeFile(run.outputPath('control-editor-source.pdf'), bytes);
  await open(page, bytes, 'Control action packet');
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Forms').click();
  await page.getByRole('region', { name: 'Fill forms' }).getByRole('textbox', { name: 'Route code', exact: true }).fill('00058');
  await button(editor, 'Find PDF tools').click();
  const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
  await finder.getByRole('combobox').fill('control description');
  await finder.getByRole('option', { name: /Check PDF delivery/u }).click();
  await checks(page).getByLabel('Profile').selectOption('ua2');
  await checks(page).getByLabel('Pages to check').fill('1');
  await button(checks(page), 'Check pages').click();
  const finding = row(checks(page), 'Form control descriptions');
  await expect(finding.getByText('One control needs a description. One has an action. Explain what it does.', { exact: true })).toBeVisible();
  await button(finding, 'Form control descriptions, page 1').click();
  const dialog = review(page);
  const location = dialog.locator('.field-location');
  await expect(location).toBeVisible();
  const point = await location.evaluate(({ style }) => [parseFloat(style.left), parseFloat(style.top)]);
  expect(Math.abs(point[0] - ((282 - 45) / 550) * 100)).toBeLessThan(1.2);
  expect(Math.abs(point[1] - ((68 - 30) / 390) * 100)).toBeLessThan(1.2);
  await expect(dialog.getByText('Explain what happens when this control is used.', { exact: true })).toBeVisible();
  await controlDescription(page).fill(actionDescription);
  await button(dialog, 'Check edited copy').click();
  await expect(dialog.getByText('1 control description verified', { exact: true })).toBeVisible();
  await button(dialog, 'Apply to editor').click();
  await expect(dialog).toBeHidden();
  const apply = button(editor, 'Download PDF');
  const applied = await figureDownload(apply, run, 'control-editor-applied.pdf');
  expect(widgetRecords(applied.pdf).find(({ action }) => action).description).toBe(actionDescription);
  expect(applied.pdf.getForm().getTextField('Route code').getText()).toBe('00058');
  await button(editor, 'Undo PDF edit').click();
  const undone = await figureDownload(apply, run, 'control-editor-undone.pdf');
  expect(widgetRecords(undone.pdf).find(({ action }) => action).description).toBe('');
  expect(undone.pdf.getForm().getTextField('Route code').getText()).toBe('00058');
  await button(editor, 'Redo PDF edit').click();
  const redone = await figureDownload(apply, run, 'control-editor-redone.pdf');
  expect(widgetRecords(redone.pdf).find(({ action }) => action).description).toBe(actionDescription);
  expect(redone.pdf.getForm().getRadioGroup('Dispatch.route').getSelected()).toBe('Local');
});

test('checks archive and accessible delivery locally, keeps scoped findings and opens the declared reading order', async ({ page }, evidence) => {
  const original = await makePreflightFixture();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, original);
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url()) && (new URL(request.url()).origin !== origin || request.method() !== 'GET')) unexpected.push(request.url());
  });
  await button(page, 'Share PDF').click();
  await button(page.getByRole('dialog', { name: 'Share this PDF' }), 'Check PDF delivery').click();
  const dialog = checks(page);
  await expect(dialog.getByText('PDF/UA-1 · Local check')).toBeVisible();
  const order = row(dialog, 'Reading order');
  const openOrder = button(order, 'Open page review');
  await openOrder.click();
  const source = review(page);
  const image = source.getByRole('img', { name: 'PDF page 1 preview' });
  await expect(image).toBeVisible();
  await source.getByLabel('Page zoom').selectOption('150');
  await expect(image).toHaveAttribute('style', 'width: 150%;');
  const writtenOrder = source.getByRole('region', { name: 'Tagged reading order' });
  await expect(writtenOrder).toContainText('First heading in the declared order');
  await expect(writtenOrder).toContainText('Second paragraph in the declared order');
  const orderText = await writtenOrder.innerText();
  expect(orderText.indexOf('First heading')).toBeLessThan(orderText.indexOf('Second paragraph'));
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('tagged-reading-mobile.png') });
  await button(source, 'Back to check results').click();
  await expect(openOrder).toBeFocused();

  await button(dialog, 'Archiving').click();
  await expect(dialog.getByText('PDF/A-2b · Local check')).toBeVisible();
  await expect(row(dialog, 'Embedded fonts')).toContainText('Helvetica');
  await dialog.getByLabel('Pages to check').fill('2');
  await button(dialog, 'Check pages').click();
  await expect(dialog.getByText('Pages checked · 2 (1 of 2)')).toBeVisible();
  const fonts = row(dialog, 'Embedded fonts');
  await expect(fonts).toContainText('Courier');
  await expect(fonts).not.toContainText('Helvetica');
  await expect(button(fonts, 'Embedded fonts, page 1')).toHaveCount(0);
  await button(fonts, 'Embedded fonts, page 2').click();
  await expect(review(page).getByText('Source page 2')).toBeVisible();
  await expect(review(page).getByRole('img', { name: 'PDF page 2 preview' })).toBeVisible();
  await button(review(page), 'Back to check results').click();
  await expect(dialog.getByLabel('Pages to check')).toHaveValue('2');
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);

  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download check results').click()]);
  const output = await readFile(await download.path(), 'utf8');
  expect(output).toContain('PDF/A-2b');
  expect(output).toContain('Pages checked · 2');
  expect(output).toContain('Courier');
  expect(output).not.toContain('Helvetica');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('archive-findings-mobile.png') });
  await button(dialog, 'Close dialog').click();
  const [unchanged] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await unchanged.path())).toEqual(Buffer.from(original));
  await button(page, 'Close file').click();
  await expect.poll(() => page.workers().length).toBe(0);
  expect(unexpected).toEqual([]);
});

test('reports selected PDF/A-1 transparency issues without altering the original PDF', async ({ page }, evidence) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const cases = [
    ['6-4-t02-fail-b', 'Page transparency groups', '3'],
    ['6-4-t04-fail-a', 'Blend modes used for painting', '4'],
    ['6-4-t03-pass-a'],
    ['6-4-t03-pass-b'],
  ];
  const titles = cases.slice(0, 2).map(([, label]) => label);
  for (const [name, label, rule] of cases) {
    const original = await readFile(new URL('../fixtures/pdf-preflight/' + name + '.pdf', import.meta.url));
    await open(page, original, name);
    await (await readerPdfTool(page, 'Share PDF')).click();
    await button(page.getByRole('dialog', { name: 'Share this PDF' }), 'Check PDF delivery').click();
    const dialog = checks(page);
    await expect(dialog.getByText('PDF/A-1b · Local check')).toBeVisible();
    for (const title of titles.filter((title) => title !== label)) await expect(row(dialog, title)).toHaveCount(0);
    if (!label) continue;

    const finding = row(dialog, label);
    await expect(finding).toHaveAttribute('data-state', 'problem');
    await expect(finding.getByRole('link', { name: 'ISO 19005-1 §6.4, rule ' + rule })).toHaveAttribute('href',
      new RegExp('#rule-64-' + rule + '$'));
    const location = button(finding, label + ', page 1');
    await location.click();
    await expect(review(page).getByRole('img', { name: 'PDF page 1 preview' })).toBeVisible();
    await button(review(page), 'Back to check results').click();
    await expect(location).toBeFocused();

    const profile = dialog.getByLabel('Profile');
    for (const choice of ['a2b', 'a3b']) {
      await profile.selectOption(choice);
      await expect(finding).toHaveCount(0);
    }
    await profile.selectOption('a1b');
    await expect(location).toBeVisible();
    const [report] = await Promise.all([page.waitForEvent('download'), button(dialog, 'Download check results').click()]);
    const reportText = await readFile(await report.path(), 'utf8');
    expect(reportText).toContain(label + ' · ');
    expect(reportText).toContain('Pages · 1');
    expect(reportText).toContain('#rule-64-' + rule);
    if (process.env.STRATA_SAVE_EVIDENCE) {
      await page.screenshot({ path: evidence.outputPath(name + '-finding.png') });
      await report.saveAs(evidence.outputPath(name + '-report.txt'));
    }
    await button(dialog, 'Close dialog').click();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
    expect(await readFile(await download.path())).toEqual(original);
  }
});

test('preflights the applied editing copy, cancels an interrupted scan and preserves page edits', async ({ page }) => {
  await open(page, await makePreflightFixture());
  await button(page, 'Edit PDF').click();
  const editor = page.getByRole('region', { name: 'PDF editor' });
  await button(editor, 'Organize pages').click();
  await button(editor, 'Page overview').click();
  const organization = page.getByRole('dialog', { name: 'Page overview', exact: true });
  await button(organization, 'Rotate right').click();
  await expect(button(organization, 'Undo page operation')).toBeEnabled();
  await button(organization, 'Close dialog').click();
  const work = /preflight\.worker(?:[.-]|\?)/;
  let hold;
  let entered;
  const blocked = new Promise((resolve) => { hold = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  await page.route(work, async (route) => { entered(); await blocked; await route.continue().catch(() => {}); });
  try {
    await button(editor, 'Find PDF tools').click();
    const finder = page.getByRole('dialog', { name: 'Find a PDF tool' });
    const search = finder.getByRole('combobox');
    await search.fill('pdf/ua accessibility');
    await expect(finder.getByRole('option', { name: /Check PDF delivery/ })).toBeVisible();
    await search.press('Enter');
    await started;
    await button(checks(page), 'Cancel check').click();
    await expect(checks(page).getByText('Page check cancelled.')).toBeVisible();
    await expect(button(checks(page), 'Check pages')).toBeFocused();
  } finally { hold(); await page.unroute(work); }
  const dialog = checks(page);
  await button(dialog, 'Check pages').click();
  await expect(dialog.getByText('Whole document checked · 2 pages')).toBeVisible();
  await button(row(dialog, 'Reading order'), 'Open page review').click();
  const rendered = review(page).getByRole('img', { name: 'PDF page 1 preview' });
  await expect.poll(() => rendered.evaluate((img) => img.naturalWidth > img.naturalHeight)).toBe(true);
  await button(review(page), 'Back to check results').click();
  await button(dialog, 'Close dialog').click();
  await expect(button(editor, 'Undo PDF edit')).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), button(editor, 'Download PDF').click()]);
  const pdf = await PDFDocument.load(await readFile(await download.path()));
  expect(pdf.getPage(0).getRotation().angle).toBe(90);
  await expect.poll(() => page.workers().filter((worker) => /preflight\.worker/.test(worker.url())).length).toBe(0);
});
