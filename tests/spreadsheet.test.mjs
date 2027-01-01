import { spawnSync } from 'node:child_process';
import { verifySsfCalendar } from '../tools/ssf-calendar.mjs';
import { calendarCsv, calendarWorkbook, regionalCalendarWorkbook, sampleTimes } from './worksheet-calendar-fixture.mjs';
import { readCalendarText, worksheetDate, worksheetDateSerial } from '../src/spreadsheet/calendar.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { exportRecords } from '../src/data/operations.js';
import { openDocument } from '../src/data/document.js';
import { limits, parseJson } from '../src/data/json.js';
import { delimitedCell, delimitedCellTextLimit, delimitedReader, quotedRecordDelimiter, readDelimited } from '../src/shared/tabular.js';
import { Workbook } from '../src/spreadsheet/book.js';
import { copyWorksheetCell, readWorksheetClipboard, worksheetCellClipboardType } from '../src/spreadsheet/worksheet-clipboard.js';
import { address, coordinates, editedCell, keyOf, maxColumns, maxText } from '../src/spreadsheet/cells.js';
import { readDelimitedPreview } from '../src/spreadsheet/delimited-preview.js';
import { workbookFileFormat, worksheetCsvLayout, worksheetCsvSeparator } from '../src/spreadsheet/format.js';
import { ExcelBook, makeExcel, replaceCells } from '../src/spreadsheet/ooxml.js';
import { worksheetCalendar, worksheetCalendarStyle } from '../src/spreadsheet/calendar.js';
import { legacyPrintLayout, openSheetPreview } from '../src/spreadsheet/sheet-preview.js';
import { validatePrintGrids, worksheetPrintLayout } from '../src/spreadsheet/print-layout.js';
import { worksheetMergedFile, worksheetMergeTitle, worksheetStyledFile, worksheetFormatTitle, worksheetConditionalFile, worksheetDataBarFile, worksheetIconSetFile, worksheetRankedFile } from './diagram-worksheet-export-fixture.mjs';
import { worksheetFormatAt } from '../src/spreadsheet/worksheet-formatting.js';
import { projectWorksheetDataBar } from '../src/spreadsheet/worksheet-data-bars.js';
import { prepareWorksheetConditions } from '../src/spreadsheet/worksheet-conditional-formatting.js';
import { evaluateWorksheetCondition, parseWorksheetCondition, unavailableWorksheetValue, worksheetError }
  from '../src/spreadsheet/worksheet-condition-formula.js';

verifySsfCalendar();

async function zip(parts) {
  const writer = new ZipWriter(new BlobWriter());
  for (const [name, value] of parts) {
    await writer.add(name, typeof value === 'string' ? new TextReader(value) : new BlobReader(new Blob([value])));
  }
  return writer.close();
}
async function entries(blob) {
  const reader = new ZipReader(new BlobReader(blob));
  const map = new Map();
  for await (const entry of reader.getEntriesGenerator()) map.set(entry.filename, await entry.getData(new TextWriter()));
  await reader.close();
  return map;
}
const named = (data, name = 'workbook.xlsx') => new File([data], name);
const string = (raw) => ({ type: 's', raw });

test('recognizes likely delimited headers while retaining physical rows and raw save bytes', async () => {
  for (const [name, separator] of [['orders.csv', ','], ['orders.tsv', '\t']]) {
    const text = [['City', 'Date', 'Quantity'], ['東京', '2026-11-28', '88'], ['Oslo', '2026-11-27', '4']]
      .map(row => row.join(separator)).join('\n');
    const { book, info } = await Workbook.open(named(text, name));
    assert.equal(info.header, true);
    assert.deepEqual(info.columnUnits, [4, 10, 8]);
    book.query({ header: info.header, sort: { col: 2, desc: false } });
    const visible = book.window({ offset: 0, count: 3, left: 0, columns: 3 });
    assert.deepEqual(visible.rows.map(row => row.row), [0, 2, 1]);
    const physical = book.window({ offset: 0, count: 3, left: 0, columns: 3, physical: true });
    assert.deepEqual(physical.rows.map(row => row.row), [0, 1, 2]);
    assert.equal(await (await book.save()).text(), text);
  }

  for (const text of ['Oslo,12\nParis,24\nRome,17', 'City,Country\nOslo,Norway\nParis,France', 'Label,Label\nOslo,2\nLille,4']) {
    assert.equal((await Workbook.open(named(text, 'uncertain.csv'))).info.header, false);
  }
});

test('distinguishes a copied blank from a missing clipboard and protects single-cell formula literals', () => {
  const values = new Map();
  const clipboard = { setData: (type, value) => values.set(type, value), getData: (type) => values.get(type) ?? '' };
  assert.equal(readWorksheetClipboard(clipboard), null);
  for (const text of ['=1+2', '+SUM(B3:B4)', '@cost', ' -A1', '=x\ty', '']) {
    copyWorksheetCell(clipboard, text);
    const plain = values.get('text/plain');
    assert.equal(plain, text ? delimitedCell(text, '\t', true) : '""');
    assert.deepEqual(readWorksheetClipboard(clipboard), { text, singleCell: true });
    values.delete(worksheetCellClipboardType);
    assert.deepEqual(readWorksheetClipboard(clipboard), { text: plain, singleCell: false });
  }
  copyWorksheetCell(clipboard, '-10', false);
  assert.equal(values.get('text/plain'), '-10');
  values.clear();
  values.set(worksheetCellClipboardType, 'null');
  assert.equal(readWorksheetClipboard(clipboard), null);
});

test('projects only the matching draft into clipboard TSV without changing stored worksheet cells', async () => {
  const { book, info } = await Workbook.open(named('Site,Note,ID\nWest,Before,002\nEast,Other,003\n', 'notes.csv'));
  const draft = { row: 1, col: 1, sheet: info.index, dataRevision: info.dataRevision, text: 'Line "1"\r\nSecond\trow' };
  const copied = async (change = {}, options = {}) => (await book.convert({ format: 'tsv', scope: 'range', range: 'B2:C2',
    copyToClipboard: true, clipboardDraft: { ...draft, ...change }, ...options })).blob.text();
  assert.equal(await copied(), '"Line ""1""\r\nSecond\trow"\t002\r\n');
  assert.equal(await copied({ text: '=SUM(A1:A2)' }), "'=SUM(A1:A2)\t002\r\n");
  assert.equal(await copied({ text: '' }), '\t002\r\n');
  assert.equal(await copied({ sheet: 1 }), 'Before\t002\r\n');
  assert.equal(await copied({ dataRevision: 1 }), 'Before\t002\r\n');
  assert.equal(await copied({ col: 0 }), 'Before\t002\r\n');
  assert.equal(await copied({}, { copyToClipboard: false }), 'Before\t002\r\n');
  assert.equal(book.info().canUndo, false);
  assert.equal(book.value(draft).text, 'Before');
  book.paste({ row: 2, col: 1, text: await copied() });
  assert.equal(book.value({ row: 2, col: 1 }).text, draft.text);
  assert.equal(book.value({ row: 2, col: 2 }).text, '002');
});

test('keeps comma paste in one cell and writes deliberate numeric, date and literal clipboard values', async () => {
  const field = ['Code', 'Place', 'Rate', 'Qty', 'Date', 'Text'];
  const { blob } = await makeExcel({ width: field.length, rows: [
    field.map(string), [string('0017'), string('South Dock'), { type: 'n', raw: '0.25' }, { type: 'n', raw: '18' }],
  ] });
  const file = named(blob);
  const { book } = await Workbook.open(file);
  const cell = (col) => book.value({ row: 1, col }).cell;
  book.paste({ row: 1, col: 0, text: '12,345.6' });
  assert.equal(cell(0).raw, '12,345.6');
  assert.equal(cell(1).raw, 'South Dock');
  book.paste({ row: 1, col: 1, text: '北京市, 朝阳区' });
  assert.equal(cell(1).raw, '北京市, 朝阳区');
  assert.equal(cell(2).raw, '0.25');
  book.paste({ row: 1, col: 2, text: '50%\t1.5e3\t2026-12-02\t=SUM(D2:D3)' });
  assert.deepEqual([2, 3, 4, 5].map((col) => [cell(col).type, cell(col).raw]),
    [['n', '0.5'], ['n', '1.5e3'], ['d', '2026-12-02'], ['s', '=SUM(D2:D3)']]);
  book.moveHistory(false);
  assert.deepEqual([cell(2).raw, cell(3).raw, cell(4)], ['0.25', '18', null]);
  book.moveHistory(true);
  book.paste({ row: 1, col: 2, text: '0042', textOnly: true });
  assert.deepEqual([cell(2).type, cell(2).raw], ['s', '0042']);
  book.moveHistory(false);
  book.edit({ row: 1, col: 3, text: '12.345,6', type: 'n', locale: 'de' });
  assert.deepEqual([cell(3).type, cell(3).raw], ['n', '12345.6']);
  const saved = await book.save();
  const xml = (await entries(saved)).get('xl/worksheets/sheet1.xml');
  assert.match(xml, /<c r="E2" t="d"><v>2026-12-02<\/v>/u);
  assert.doesNotMatch(xml, /<f[ >]/u);
  const { book: reopened } = await Workbook.open(named(saved));
  assert.deepEqual([2, 3, 4, 5].map((col) => reopened.value({ row: 1, col }).cell.raw),
    ['0.5', '12345.6', '2026-12-02', '=SUM(D2:D3)']);
});

test('saves decimal percentages exactly and leaves out-of-range rates as text on paste and quick edit', async () => {
  const rates = ['57.1%', '4.1%', '١٢٫٣٪', '１２．３％', '1e-323%', '1E-306%', '0%', '57.1%', '1e-323'];
  const rows = [rates.map((_, i) => i === 7 ? string('code') : { type: 'n', raw: '1' })];
  const { blob } = await makeExcel({ width: rates.length, rows });
  const { book } = await Workbook.open(named(blob));
  book.paste({ row: 0, col: 0, text: rates.join('\t') });
  const cells = source => rates.map((_, col) => {
    const { type, raw } = source.get(0, col);
    return [type, raw];
  });
  const expected = [
    ['n', '0.571'], ['n', '0.041'], ['n', '0.123'], ['n', '0.123'],
    ['s', '1e-323%'], ['s', '1E-306%'], ['n', '0'], ['s', '57.1%'], ['s', '1e-323'],
  ];
  assert.deepEqual(cells(book), expected);
  book.edit({ row: 0, col: 0, text: '1,234E+5%', type: 'auto', locale: 'de' });
  const { book: reopened } = await Workbook.open(named(await book.save()));
  assert.deepEqual(cells(reopened), expected.with(0, ['n', '1234']));
});

test('keeps formulas and clears dependent native caches across sheets after an input edit', async () => {
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Orders', rows: [[string('seed')]], width: 3 },
    { sheetName: 'Archive', rows: [[string('keep')]], width: 2 }] });
  const parts = await entries(blob);
  const orders = 'xl/worksheets/sheet1.xml';
  const archive = 'xl/worksheets/sheet2.xml';
  const array = '<f t="array" ref="B1:B2">A1*{100;101}</f>';
  const shared = '<f t="shared" ref="C1:C3" si="0">A1*10</f>';
  const follower = '<f t="shared" si="0"/>';
  parts.set(orders, parts.get(orders).replace(/<sheetData>[\s\S]*?<\/sheetData>/u, '<sheetData>' +
    '<row r="1"><c r="A1"><v>2</v></c><c r="B1">' + array + '<v>200</v></c><c r="C1">' + shared + '<v>20</v></c></row>' +
    '<row r="2"><c r="B2"><v>202</v></c><c r="C2">' + follower + '<v>0</v></c></row>' +
    '<row r="3"><c r="C3"><v>79</v></c></row></sheetData>'));
  parts.set(archive, parts.get(archive).replace('</row>', '<c r="B1"><f>Orders!A1*2</f><v>4</v></c></row>'));
  const file = named(await zip(parts));
  const { book } = await Workbook.open(file);
  assert.equal(book.get(1, 1).raw, '202');
  const detailed = (range) => book.readTable({ range, detailed: true, header: false }).rows[0].cells[0];
  assert.deepEqual(detailed('B2'), { text: '202', type: 'n', raw: '202', formula: '', issue: false });
  assert.deepEqual(detailed('C3'), { text: '79', type: 'n', raw: '79', formula: null, issue: false });
  assert.equal(book.edit({ row: 0, col: 0, text: '9', type: 'n' }).formulasStale, true);
  const out = await book.convert({ format: 'json', scope: 'sheet', header: false });
  assert.deepEqual(JSON.parse(await out.blob.text()), [[9, null, null], [null, null, null], [null, null, 79]]);
  assert.equal(book.get(1, 1).staleResult, true);
  assert.deepEqual(detailed('B2'), { text: '', type: 'n', raw: '', formula: '', issue: true });
  assert.equal(book.get(2, 2).raw, '79');
  book.moveHistory(false);
  assert.equal(await book.save(), file);
  assert.equal(book.get(0, 1).raw, '200');
  book.moveHistory(true);
  const saved = await entries(await book.save());
  assert.match(saved.get('xl/workbook.xml'), /fullCalcOnLoad="1"/u);
  assert.ok(saved.get(orders).includes(array + '</c>'));
  assert.ok(saved.get(orders).includes(shared + '</c>'));
  assert.ok(saved.get(orders).includes(follower + '</c>'));
  assert.match(saved.get(orders), /<c r="B2"><\/c>.*<c r="C3"><v>79<\/v>/u);
  assert.equal(saved.get(archive), parts.get(archive).replace('<v>4</v>', ''));
});

test('keeps uncached Boolean formulas blank after reopening an edited workbook without hiding genuine FALSE values', async () => {
  const { blob } = await makeExcel({ rows: [[string('Amount')]], width: 5 });
  const parts = await entries(blob);
  parts.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1">' +
    '<c r="A1"><v>25</v></c><c r="B1" t="b"><f>A1&gt;=25</f><v>1</v></c>' +
    '<c r="C1" t="b"><f>A1&lt;20</f><v>0</v></c><c r="D1" t="b"><v>0</v></c><c r="E1" t="b"><v>1</v></c>' +
    '</row></sheetData></worksheet>');
  const { book } = await Workbook.open(named(await zip(parts)));
  const csv = async workbook => (await workbook.convert({ format: 'csv', scope: 'sheet' })).blob.text();
  assert.equal(await csv(book), '25,TRUE,FALSE,FALSE,TRUE\r\n');
  book.edit({ row: 0, col: 0, type: 'n', text: '28' });
  assert.equal(await csv(book), '28,,,FALSE,TRUE\r\n');
  const saved = named(await book.save());
  const { book: reopened } = await Workbook.open(saved);
  assert.equal(await csv(reopened), '28,,,FALSE,TRUE\r\n');
  assert.deepEqual(reopened.find({ query: 'FALSE' }).matches, [{ row: 0, col: 3, text: 'FALSE' }]);
  const row = reopened.readTable({ range: 'B1:C1', detailed: true, header: false }).rows[0];
  assert.deepEqual(row.cells.map(cell => [cell.text, cell.formula, cell.issue]), [['', 'A1>=25', true], ['', 'A1<20', true]]);
  const preview = await ExcelBook.open(saved, { windowed: true });
  const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 1, columns: 5 });
  assert.deepEqual(window.cells[0], ['28', '', '', 'FALSE', 'TRUE']);
});

test('keeps the full array and data table output range when saving removes cached edge values', async () => {
  const { blob } = await makeExcel({ rows: [[string('Amount')]], width: 1 });
  const parts = await entries(blob);
  for (const formula of ['<f t="array" ref="B1:C2">{1,2;3,4}*A1</f>', '<f t="dataTable" ref="B1:C2" r1="A1"/>']) {
    parts.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData>' +
      '<row r="1"><c r="A1"><v>5</v></c><c r="B1">' + formula + '<v>5</v></c><c r="C1"><v>10</v></c></row>' +
      '<row r="2"><c r="B2"><v>15</v></c><c r="C2"><v>20</v></c></row>' +
      '</sheetData></worksheet>');
    const { book } = await Workbook.open(named(await zip(parts)));
    book.edit({ row: 0, col: 0, type: 'n', text: '10' });
    const saved = named(await book.save());
    const { book: reopened } = await Workbook.open(saved);
    assert.deepEqual(reopened.extent(), { height: 2, width: 3 });
    assert.throws(() => reopened.edit({ row: 1, col: 2, type: 'n', text: '7' }), /formula/u);
    const csv = await reopened.convert({ format: 'csv', scope: 'sheet' });
    assert.equal(await csv.blob.text(), '10,,\r\n,,\r\n');
    const preview = await ExcelBook.open(saved, { windowed: true });
    const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 4, columns: 4 });
    assert.deepEqual([window.totalRows, window.totalColumns], [2, 3]);
    assert.deepEqual(window.cells, [['10', '', ''], ['', '', '']]);
  }
});

test('projects a chosen header and combined filters without reordering leading or physical rows', async () => {
  const file = named('Quarter 4,,\nLocation,Units,Status\nNorth,12,Ready\nSouth,8,Ready\nEast,18,Hold\nWest,20,Ready\n', 'routes.csv');
  const { book } = await Workbook.open(file);
  const filters = [{ col: 1, kind: 'between', value: '12', upper: '20' }, { col: 2, kind: 'not-equals', value: 'Hold' }];
  const sort = { col: 1, desc: true };
  const info = book.query({ headerRow: 1, filters, sort });
  assert.deepEqual([info.headerRow, info.headerPosition, info.visible], [1, 1, 4]);
  const positions = (physical = false) => book.window({ offset: 0, count: 6, columnIndices: [0, 2], physical }).rows.map(({ row }) => row);
  assert.deepEqual(positions(), [0, 1, 5, 2]);
  assert.deepEqual(positions(true), [0, 1, 2, 3, 4, 5]);
  const options = { scope: 'view', header: true };
  const csv = await book.convert({ ...options, format: 'csv' });
  assert.equal(await csv.blob.text(), 'Quarter 4,,\r\nLocation,Units,Status\r\nWest,20,Ready\r\nNorth,12,Ready\r\n');
  const json = await book.convert({ ...options, format: 'json' });
  assert.deepEqual(JSON.parse(await json.blob.text()),
    [{ Location: 'West', Units: '20', Status: 'Ready' }, { Location: 'North', Units: '12', Status: 'Ready' }]);
  const pdf = await book.convert({ ...options, format: 'pdf' });
  assert.deepEqual([pdf.header, pdf.headerIndex, pdf.rows[0], pdf.rows[1]],
    [false, 1, ['Quarter 4', '', ''], ['Location', 'Units', 'Status']]);
  assert.deepEqual(book.query({ headerRow: null, filters: [] }).headerRow, null);
  assert.deepEqual(positions(), [0, 1, 2, 3, 4, 5]);
  assert.equal(await book.save(), file);
});

test('exports the visible columns in every current-view format and keeps physical scopes available', async () => {
  const { utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([
    ['Left private', 'Shipment', 'Detail private', null, 'Cleared', 'Right private'],
    ['LEFT-1', '00014', 'HIDDEN-ANCHOR', 12, true, 'RIGHT-1'],
    ['LEFT-2', '00014', 'HIDDEN-DUPLICATE', 12, true, 'RIGHT-2'],
    ['HIDDEN-ROW', 'HIDDEN-ROW', 'HIDDEN-ROW', 999, true, 'HIDDEN-ROW'],
    ['LEFT-5', '00023', 'HIDDEN-LAST', 8, false, 'RIGHT-5'],
  ]);
  sheet['!cols'] = [{ hidden: true }, {}, { hidden: true }, {}, {}, { hidden: true }];
  sheet['!rows'] = [];
  sheet['!rows'][3] = { hidden: true };
  sheet['!merges'] = [utils.decode_range('C2:D2')];
  sheet.D2.z = sheet.D3.z = '0.00';
  const native = utils.book_new();
  utils.book_append_sheet(native, sheet, 'Dispatch');
  const file = named(write(native, { type: 'buffer', bookType: 'xlsx', cellStyles: true }));
  const { book } = await Workbook.open(file);
  book.query({ headerRow: 0, sort: { col: 3, desc: true }, filter: { col: 3, kind: 'above', value: '7' } });
  const view = { scope: 'view', header: true };
  const text = async (format, options = {}) => (await book.convert({ ...view, format, ...options })).blob.text();
  assert.equal(await text('csv', { displayValues: false }), 'Shipment,,Cleared\r\n00014,12,TRUE\r\n00014,12,TRUE\r\n00023,8,FALSE\r\n');
  assert.equal(await text('tsv', { copyToClipboard: true }), 'Shipment\t\tCleared\r\n00014\t12.00\tTRUE\r\n00014\t12.00\tTRUE\r\n00023\t8\tFALSE\r\n');
  const expected = [{ Shipment: '00014', D: 12, Cleared: true }, { Shipment: '00023', D: 8, Cleared: false }];
  assert.deepEqual(JSON.parse(await text('json', { clean: { distinct: true } })), expected);
  assert.deepEqual((await text('jsonl', { openInReader: true })).trimEnd().split('\n').map(JSON.parse),
    [expected[0], ...expected]);

  const xlsx = await book.convert({ ...view, format: 'xlsx' });
  const { book: reopen, info } = await Workbook.open(named(xlsx.blob));
  assert.deepEqual([info.width, info.height, info.grid.hiddenColumns], [3, 4, []]);
  assert.deepEqual([reopen.get(1, 0), reopen.get(1, 1), reopen.get(1, 2)],
    [string('00014'), { type: 'n', raw: '12' }, { type: 'b', raw: '1' }]);

  const { rows, headerIndex, numeric } = await book.convert({ ...view, format: 'pdf' });
  assert.equal(headerIndex, 0);
  assert.deepEqual(rows, [['Shipment', '', 'Cleared'], ['00014', '', 'TRUE'], ['00014', '12.00', 'TRUE'], ['00023', '8', 'FALSE']]);
  assert.deepEqual(numeric, [[false, false, false], [false, false, false], [false, true, false], [false, true, false]]);

  const complete = await text('csv', { scope: 'sheet', displayValues: false });
  assert.match(complete, /HIDDEN-ROW,HIDDEN-ROW,HIDDEN-ROW,999,TRUE,HIDDEN-ROW/u);
  assert.equal(await text('tsv', { scope: 'range', range: 'C2:C3', copyToClipboard: true }),
    'HIDDEN-ANCHOR\r\nHIDDEN-DUPLICATE\r\n');
  assert.equal(await book.save(), file);
});

test('charges projected column limits and handles an all-hidden Current view explicitly', async () => {
  const { blob } = await makeExcel({ width: 25, rows: [[string('Private'), ...Array(23).fill(null), string('Visible')]] });
  const parts = await entries(blob);
  const path = 'xl/worksheets/sheet1.xml';
  const sheet = parts.get(path);
  const openWithHidden = async (last) => {
    parts.set(path, sheet.replace('<sheetData>', `<cols><col min="1" max="${last}" hidden="1"/></cols><sheetData>`));
    return (await Workbook.open(named(await zip(parts)))).book;
  };
  const book = await openWithHidden(1);
  const pdf = await book.convert({ format: 'pdf', scope: 'view' });
  assert.equal(pdf.rows[0].length, 24);
  assert.equal(pdf.rows[0].at(-1), 'Visible');
  await assert.rejects(book.convert({ format: 'pdf', scope: 'sheet' }), { issue: 'sheet-pdf-extent' });

  const allHidden = await openWithHidden(25);
  await assert.rejects(allHidden.convert({ format: 'csv', scope: 'view' }), { issue: 'sheet-view-no-columns' });
  const physical = await allHidden.convert({ format: 'csv', scope: 'range', range: 'A1' });
  assert.equal(await physical.blob.text(), 'Private\r\n');
});

test('uses the first physical row as JSON field names inside an explicit range', async () => {
  const source = 'Device,Code\r\nNorth,00007\r\nSection,Label\r\nSouth,00011\r\nWest,00013\r\n';
  const { book } = await Workbook.open(named(source, 'device-register.csv'));
  book.query({ headerRow: 2, filters: [{ col: 1, kind: 'contains', value: '00' }] });
  const options = { scope: 'range', range: 'A1:B5', header: true };
  const records = [
    { Device: 'North', Code: '00007' }, { Device: 'Section', Code: 'Label' },
    { Device: 'South', Code: '00011' }, { Device: 'West', Code: '00013' },
  ];
  const array = await book.convert({ ...options, format: 'json' });
  assert.equal(array.written, 4);
  assert.deepEqual(JSON.parse(await array.blob.text()), records);
  const lines = await book.convert({ ...options, format: 'jsonl' });
  assert.equal(await lines.blob.text(), records.map((record) => JSON.stringify(record) + '\n').join(''));
  const current = await book.convert({ format: 'json', scope: 'view', header: true });
  assert.deepEqual(JSON.parse(await current.blob.text()), [{ Section: 'South', Label: '00011' }, { Section: 'West', Label: '00013' }]);
  assert.equal(await (await book.save()).text(), source);
});

test('uses the first displayed row as JSON field names when a sorted view has no header', async () => {
  const source = 'Zenith,00981\nAster,00102\nBirch,00203\nCedar,00304\n';
  const { book } = await Workbook.open(named(source, 'sorted-register.csv'));
  book.query({ headerRow: null, sort: { col: 0, desc: false } });
  const records = [{ Aster: 'Birch', '00102': '00203' }, { Aster: 'Cedar', '00102': '00304' }, { Aster: 'Zenith', '00102': '00981' }];
  const array = await book.convert({ format: 'json', scope: 'view', header: true });
  assert.equal(array.written, 3);
  assert.deepEqual(JSON.parse(await array.blob.text()), records);
  const lines = await book.convert({ format: 'jsonl', scope: 'view', header: true });
  assert.equal(await lines.blob.text(), records.map((record) => JSON.stringify(record) + '\n').join(''));
  assert.equal(await (await book.save()).text(), source);
});

test('ignores malformed or duplicate projection names when reading a styled worksheet', async (t) => {
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Receiving', width: 2, layout: {},
    rows: [[string('Id'), string('Lane')], [string('0028'), string('North')]] }] });
  const workbookPath = 'xl/workbook.xml';
  const worksheetPath = 'xl/worksheets/sheet1.xml';
  const original = await entries(blob);
  const workbookXml = original.get(workbookPath);
  assert.doesNotMatch(workbookXml, /<definedNames>/u);
  const projectedName = '_FellowEraProjectedRows';
  const local = "'Receiving'!$A$1:$B$250";
  function entry(reference, name = projectedName, hidden = '1') {
    return '<definedName name="' + name + '" hidden="' + hidden + '" localSheetId="0">' + reference + '</definedName>';
  }
  const definitions = [
    ['other worksheet', entry("'Other'!$A$1:$B$250")],
    ['duplicate producer name', entry(local) + entry(local)],
    ['case and visibility variants of a duplicate producer name', entry(local) + entry(local, projectedName.toLowerCase(), '0')],
    ['oversized reference text', entry(local + 'x'.repeat(8_192))],
    ['worksheet export-size cap', entry("'Receiving'!$A$1:$XFD$1000")],
    ['unrelated name with a bounded right edge', entry("'Receiving'!$A$1:$AAA$2", 'ShippingArea')],
  ];
  for (const [label, value] of definitions) await t.test(label, async () => {
    const parts = new Map(original);
    parts.set(workbookPath, workbookXml.replace('</workbook>', '<definedNames>' + value + '</definedNames></workbook>'));
    parts.set(worksheetPath, parts.get(worksheetPath).replace('<sheetData>',
      '<dimension ref="A1:B250"/><sheetData>').replace('</sheetData>', '<row r="250"><c r="B250" s="1"/></row></sheetData>'));
    const source = named(await zip(parts));
    const { info } = await Workbook.open(source);
    assert.deepEqual([info.height, info.width], [2, 2]);
    const preview = await openSheetPreview(source);
    const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 10, columns: 2 });
    assert.deepEqual([window.totalRows, window.totalColumns], [2, 2]);
  });
});

test('reads direct, inherited indexed and tinted worksheet formatting into the selected grids', async () => {
  const book = await openSheetPreview(named(await worksheetStyledFile()));
  const selection = { row: 0, column: 0, rows: 4, columns: 3, fullText: true, includeMerges: true, includePrintLayout: true };
  const plain = await book.previewWindow(0, selection);
  assert.equal(plain.formats, undefined);
  assert.deepEqual([plain.totalRows, plain.totalColumns], [4, 3]);
  const styled = await book.previewWindow(0, { ...selection, includeFormatting: true });
  assert.deepEqual(styled.cells, [[worksheetFormatTitle, '', ''], ['Amount', '37.50', ''], ['复核 / Revue', '', ''], ['', '', '']]);
  assert.deepEqual(styled.merges, [{ top: 0, bottom: 0, left: 0, right: 1 }]);
  const { formats } = styled;
  assert.equal(formats.indices.length, 12);
  const first = worksheetFormatAt(formats, 0, 0);
  assert.deepEqual(first, { fontFace: 'Arial', fontSize: 14, fill: '#223b56', color: '#ffffff',
    bold: true, italic: false, underline: undefined, strike: false, align: 'center', vertical: 'center' });
  const inherited = worksheetFormatAt(formats, 2, 0);
  assert.deepEqual(inherited, { fontFace: 'Arial', fontSize: 11, fill: '#007c78', color: '#ffffff',
    bold: false, italic: true, underline: 'single', strike: false, align: 'right', vertical: 'bottom' });
  assert.equal(worksheetFormatAt(formats, 3, 2).fill, '#909090');
  assert.equal(worksheetFormatAt(formats, 1, 1), undefined);
  const [printed] = await book.previewPrintRanges(0, [{ rows: [{ first: 2, last: 3 }],
    columns: [{ first: 0, last: 0 }, { first: 2, last: 2 }] }], { includeFormatting: true });
  assert.deepEqual(printed.cells, [['复核 / Revue', ''], ['', '']]);
  assert.equal(printed.formats.indices.length, 4);
  assert.deepEqual(worksheetFormatAt(printed.formats, 0, 0), inherited);
  assert.equal(worksheetFormatAt(printed.formats, 1, 1).fill, '#909090');
});

test('keeps covered cell edge styles, diagonal and explicit cell borders in compact worksheets', async () => {
  const book = await openSheetPreview(named(await worksheetStyledFile({ borders: true })));
  const selection = { row: 0, column: 0, rows: 4, columns: 3, fullText: true, includeMerges: true, includeFormatting: true };
  const { formats, cells } = await book.previewWindow(0, selection);
  assert.equal(cells[0][1], '');
  assert.deepEqual(worksheetFormatAt(formats, 0, 1).borders, {
    top: { style: 'mediumDashed', color: '#ea8300' }, bottom: { style: 'double', color: '#00687f' }, right: { style: 'thick', color: '#17591b' },
  });
  assert.deepEqual(worksheetFormatAt(formats, 2, 0).borders, { top: { style: 'dashed', color: '#c53f2e' } });
  assert.equal(worksheetFormatAt(formats, 2, 1)?.borders, undefined);
  assert.deepEqual(worksheetFormatAt(formats, 3, 2).borders, {
    left: { style: 'dotted', color: '#9a5bcc' }, diagonalUp: { style: 'dashDot', color: '#2251ad' },
  });
  const [clipped] = await book.previewPrintRanges(0, [{ rows: [{ first: 0, last: 3 }], columns: [{ first: 1, last: 2 }] }], { includeFormatting: true });
  assert.deepEqual(clipped.merges, [{ top: 0, bottom: 0, left: 0, right: 0, cropped: true, anchor: false, clippedSides: ['left'] }]);
  assert.equal(worksheetFormatAt(clipped.formats, 0, 0).borders.right.color, '#17591b');
});

test('distinguishes numeric underflow from an explicit zero when editing a cell', () => {
  assert.throws(() => editedCell('1,0e-324', 'n', ','), /finite number/);
  assert.equal(editedCell('0e-400', 'n').raw, '0e-400');
  assert.equal(editedCell('1e-324', 's').raw, '1e-324');
});

test('compares percent literals and references at exact conditional formatting boundaries', () => {
  const values = [12.3, '4.1', 'invalid', unavailableWorksheetValue, '1e-324'];
  const result = source => evaluateWorksheetCondition(parseWorksheetCondition(source),
    { top: 0, left: 0 }, 0, 0, (_, col) => values[col]);
  assert.equal(result('57.1%=0.571'), true);
  assert.equal(result('A1%>0.123'), false);
  assert.equal(result('B1%=0.041'), true);
  assert.equal(result('C1%'), worksheetError);
  assert.equal(result('D1%'), unavailableWorksheetValue);
  for (const expression of ['1e-323%', '1e-324%', '-1e-324%', 'E1%', '1e-300*1e-300', '1e-300/1e300', '0.01^200']) {
    assert.equal(result(expression + '=0'), worksheetError, expression);
  }
  assert.equal(result('0e-400%=0'), true);
  assert.equal(result('IFERROR(1e-324%,42)'), 42);
  assert.equal(result('MOD(1e308,1e-308)'), 1e308 % 1e-308);
  assert.equal(result('MOD(1,10%)=0'), true);
  assert.equal(result('MOD(2,0.2)=0'), true);
  assert.equal(result('MOD(-7,3)'), 2);
  assert.equal(result('MOD(7,-3)'), -2);
  assert.equal(result('MOD(1,0)'), worksheetError);
});

test('evaluates logical operands by reference and preserves pending values and errors', () => {
  const values = [null, 'Pending', 'TRUE', 'false', 0, -2, worksheetError, unavailableWorksheetValue];
  const check = (source, expected) => {
    const formula = parseWorksheetCondition(source);
    assert.ok(formula, source);
    const result = evaluateWorksheetCondition(formula, { top: 0, left: 0 }, 0, 0, (_, col) => values[col]);
    assert.equal(result, expected, source);
  };
  check('IFERROR(AND(A1,B1),"empty")', 'empty');
  check('IFERROR(OR(C1,D1),"empty")', 'empty');
  check('AND(TRUE,A1,B1,D1,F1)', true);
  check('OR(FALSE,C1,E1)', false);
  check('IFERROR(AND("pending",TRUE),9)', 9);
  check('IFERROR(OR(TRUE,"pending"),8)', 8);
  check('AND("TRUE",NOT("false"))', true);
  check('NOT("2")', worksheetError);
  check('IF("",1,2)', worksheetError);
  check('NOT(IFERROR(1/0,""))', worksheetError);
  check('NOT(A1)', true);
  check('IFERROR(IF(B1,1,2),7)', 7);
  check('IF(C1,6,H1)', 6);
  check('IF(D1,H1,5)', 5);
  check('IFERROR(OR(TRUE,G1),4)', 4);
  check('IFERROR(AND(FALSE,H1),3)', unavailableWorksheetValue);
  check('IFERROR(NOT(H1),2)', unavailableWorksheetValue);
});

test('keeps text, blanks and errors distinct in conditional fills for the grid and print preview', async () => {
  const { utils, write } = await import('xlsx');
  const flags = ['Pending', null, true, false, 0, -2, 'TRUE', 'false'];
  const labels = ['Flag', 'Missing', 'Invalid', 'Approved', 'Ready', 'Eligible'];
  const sheet = utils.aoa_to_sheet([labels, ...flags.map(flag => [flag, ...labels.slice(1)])]);
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Approvals');
  const parts = await entries(named(write(book, { type: 'buffer', bookType: 'xlsx' })));
  const styles = 'xl/styles.xml';
  const page = 'xl/worksheets/sheet1.xml';
  parts.set(styles, parts.get(styles).replace(/<tableStyles|<\/styleSheet>/u, next =>
    '<dxfs count="1"><dxf><fill><patternFill><bgColor rgb="FF6244AB"/></patternFill></fill></dxf></dxfs>' + next));
  const formulas = ['NOT($A2)', 'ISERROR(IF($A2,1,2))', 'IFERROR(IF($A2,TRUE,FALSE),FALSE)',
    'AND($A2,TRUE)', 'IFERROR(OR($A2),TRUE)'];
  const rules = formulas.map((formula, i) => {
    const col = String.fromCharCode(66 + i);
    return `<conditionalFormatting sqref="${col}2:${col}9"><cfRule type="expression" dxfId="0" priority="${i + 1}">` +
      `<formula>${formula}</formula></cfRule></conditionalFormatting>`;
  });
  parts.set(page, parts.get(page).replace('</sheetData>', '</sheetData>' + rules.join('')));
  const preview = await openSheetPreview(named(await zip(parts)));
  const grid = await preview.previewWindow(0, { row: 1, column: 1, rows: 8, columns: 5, includeFormatting: true });
  const [print] = await preview.previewPrintRanges(0, [{ rows: [{ first: 1, last: 8 }], columns: [{ first: 1, last: 5 }] }],
    { includeFormatting: true });
  for (const view of [grid, print]) {
    assert.equal(view.conditionalIncomplete, undefined);
    const filled = flags.map((_, row) => labels.slice(1)
      .filter((label, col) => worksheetFormatAt(view.formats, row, col)?.fill === '#6244ab'));
    assert.deepEqual(filled, [
      ['Invalid', 'Ready', 'Eligible'], ['Missing', 'Ready', 'Eligible'],
      ['Approved', 'Ready', 'Eligible'], ['Missing'], ['Missing'], ['Approved', 'Ready', 'Eligible'],
      ['Approved', 'Ready', 'Eligible'], ['Missing', 'Ready', 'Eligible'],
    ]);
  }
});

test('resolves scoped conditional appearances from typed values, priorities and the whole source color scale', async () => {
  const book = await openSheetPreview(named(await worksheetConditionalFile()));
  const review = { row: 1, column: 1, rows: 4, columns: 3, includeFormatting: true };
  const snapshot = await book.previewWindow(0, review);
  const format = (row, column) => worksheetFormatAt(snapshot.formats, row, column);
  assert.equal(snapshot.conditionalIncomplete, undefined);
  assert.deepEqual(snapshot.cells.map((row) => row[0]), ['199.00', '650.00', '1,018.00', '-80.00']);
  assert.deepEqual(snapshot.cells.map((row, index) => format(index, 2).fill), ['#e6f5f1', '#94c4bc', '#3c8f83', '#117567']);
  assert.equal(format(1, 0).fill, '#fce8a6');
  assert.equal(format(1, 0).color, '#673522');
  assert.equal(format(1, 0).bold, true);
  assert.equal(format(1, 0).borders.bottom.color, '#00687f');
  assert.equal(format(2, 0).fill, '#fce8a6');
  assert.equal(format(2, 0).bold, false);
  assert.equal(format(2, 0).borders, undefined);
  assert.equal(format(3, 0).fill, '#e34967');
  assert.equal(format(1, 1).fill, '#6244ab');
  assert.equal(format(0, 1), undefined);
  const [printed] = await book.previewPrintRanges(0, [{ rows: [{ first: 2, last: 2 }], columns: [{ first: 2, last: 3 }] }],
    { includeFormatting: true });
  assert.deepEqual(printed.cells, [['待复核', '48']]);
  assert.equal(worksheetFormatAt(printed.formats, 0, 0).fill, '#6244ab');
  assert.equal(worksheetFormatAt(printed.formats, 0, 1).fill, '#94c4bc');
  const scales = await book.previewWindow(0, { ...review, row: 6, rows: 9, column: 3, columns: 1 });
  assert.deepEqual(scales.cells.map((row, index) => worksheetFormatAt(scales.formats, index, 0)?.fill),
    ['#000000', '#663300', undefined, undefined, '#ffcc99', '#ffffff', undefined, '#11da07', '#11da07']);
  const unsupported = await book.previewWindow(0, { ...review, column: 4, columns: 1 });
  assert.equal(unsupported.conditionalIncomplete, true);
  assert.equal(unsupported.formats, undefined);
  assert.equal((await book.previewWindow(0, { ...review, includeFormatting: false })).conditionalIncomplete, undefined);
});

test('keeps ranked ties, percentage bounds and native average boundaries when cropping a workbook', async () => {
  const book = await openSheetPreview(named(await worksheetRankedFile()));
  const requested = { row: 1, column: 1, rows: 11, columns: 8, includeFormatting: true };
  const view = await book.previewWindow(0, requested);
  assert.equal(view.conditionalIncomplete, undefined);
  const painted = (snapshot, column, length = snapshot.cells.length) => snapshot.cells.slice(0, length)
    .map((_, row) => worksheetFormatAt(snapshot.formats, row, column)?.fill);
  assert.deepEqual(view.cells.slice(0, 5).map(([value]) => value), ['100', '90', '90', '999', '999']);
  assert.deepEqual(painted(view, 0, 5), ['#dec0ff', '#dec0ff', '#dec0ff', undefined, undefined]);
  assert.deepEqual(painted(view, 1).map((fill, index) => fill && index + 2).filter(Boolean), [9, 10]);
  assert.deepEqual(painted(view, 2, 5), [undefined, undefined, '#bdebd4', '#bdebd4', '#bdebd4']);
  assert.equal(worksheetFormatAt(view.formats, 1, 2).italic, true);
  assert.equal(worksheetFormatAt(view.formats, 2, 2).italic, false);
  assert.deepEqual(painted(view, 3, 5), [undefined, undefined, undefined, '#a8dced', '#a8dced']);
  assert.deepEqual(painted(view, 4, 4), ['#a8dced', '#a8dced', undefined, undefined]);
  assert.deepEqual(painted(view, 5, 3), [undefined, undefined, '#bdebd4']);
  assert.deepEqual(painted(view, 6, 3), [undefined, undefined, undefined]);
  assert.deepEqual(painted(view, 7, 3), [undefined, undefined, '#dec0ff']);
  assert.equal(worksheetFormatAt(view.formats, 0, 7).italic, true);
  assert.equal(worksheetFormatAt(view.formats, 2, 7).italic, false);

  const [crop] = await book.previewPrintRanges(0, [{ rows: [{ first: 2, last: 3 }, { first: 8, last: 8 }],
    columns: [{ first: 1, last: 3 }] }], { includeFormatting: true });
  assert.deepEqual(crop.cells, [['90', '90', '3'], ['90', '90', '6'], ['1', '1', '']]);
  assert.deepEqual(painted(crop, 0), ['#dec0ff', '#dec0ff', undefined]);
  assert.deepEqual(painted(crop, 1), [undefined, undefined, '#ffe6aa']);
  assert.deepEqual(painted(crop, 2), [undefined, '#bdebd4', undefined]);
});

test('keeps average and standard deviation fills stable across tiny and large signed populations', () => {
  function matches(values, options) {
    const rule = { type: 'aboveAverage', priority: '1', dxfId: '0', ...options };
    const groups = [{ addresses: `A1:A${values.length}`, rules: [rule] }];
    const grid = { rows: [{ first: 0, last: values.length - 1 }], columns: [{ first: 0, last: 0 }] };
    const conditions = prepareWorksheetConditions({ groups }, { differentials: [{ fill: '#147a28' }] }, [grid]);
    values.forEach((n, i) => conditions.capture(i, 0, n));
    conditions.prepare();
    assert.equal(conditions.incomplete, false);
    return values.map((n, i) => Boolean(conditions.resolve(i, 0, n)?.fill));
  }
  function check(values, options, expected) {
    assert.deepEqual(matches(values, options), expected, String(values));
    assert.deepEqual(matches(values.toReversed(), options), expected.toReversed(), String(values));
  }
  for (const n of [1, 1e-200, 1e155, 9.6e307]) {
    // The mean is zero and the population standard deviation is n * sqrt(2/3).
    check([-n, n, 0], {}, [false, true, false]);
    check([-n, n, 0], { stdDev: '1' }, [false, true, false]);
    check([-n, n, 0], { stdDev: '1', aboveAverage: '0' }, [true, false, false]);
    check([-n, -n, n, n], { stdDev: '1' }, [false, false, true, true]);
    check([n, n, n], {}, [false, false, false]);
    check([n, n, n], { equalAverage: '1' }, [true, true, true]);
  }
  check([0, 1e-200, 2e-200], { stdDev: '1' }, [false, false, true]);
  check([1e-200, 3, 1e155], { stdDev: '1' }, [false, false, true]);
  check([1 - Number.EPSILON, 1, 1 + Number.EPSILON], {}, [false, false, false]);
  check([1 - 1e-12, 1, 1 + 1e-12], {}, [false, false, true]);
});

test('reports a missing numeric cache in a ranked XLSM rule and respects its stop flag', async () => {
  const book = await openSheetPreview(named(await worksheetRankedFile('xlsm'), 'ranked.xlsm'));
  const view = await book.previewWindow(0, { row: 1, column: 9, rows: 1, columns: 1, includeFormatting: true });
  assert.deepEqual(view.cells, [['4']]);
  assert.equal(view.conditionalIncomplete, true);
  assert.equal(view.formats, undefined);
  const local = await book.previewWindow(0, { row: 3, column: 1, rows: 1, columns: 1, includeFormatting: true });
  assert.equal(local.conditionalIncomplete, undefined);
  assert.equal(worksheetFormatAt(local.formats, 0, 0).fill, '#dec0ff');
});

test('joins Excel data bar extensions, reads full source bounds and retains the hidden values in cropped grids', async () => {
  const book = await openSheetPreview(named(await worksheetDataBarFile()));
  const options = { row: 2, column: 1, rows: 3, columns: 4, includeFormatting: true };
  const display = await book.previewWindow(0, options);
  const barAt = (r, c) => worksheetFormatAt(display.formats, r, c)?.dataBar;
  assert.equal(display.conditionalIncomplete, undefined);
  assert.deepEqual(display.cells.map(([variance, amount]) => [variance, amount]), [['-10', '40'], ['0', '60'], ['25', '100']]);
  const { start, end, origin, color, axisColor, gradient, showValue } = barAt(0, 0);
  assert.deepEqual([start, end, origin, color, axisColor, gradient, showValue],
    [.2857, .2143, .2857, '#e34967', '#211c38', false, true]);
  assert.equal(barAt(1, 0).start, barAt(1, 0).end);
  assert.equal(barAt(2, 0).end, .4643);
  assert.deepEqual([barAt(0, 1).start, barAt(0, 1).end, barAt(0, 1).showValue], [1, .75, false]);
  assert.deepEqual([barAt(0, 2).color, barAt(0, 2).gradient, barAt(0, 2).start, barAt(0, 2).end], ['#aa7d11', true, 1, .58]);
  assert.deepEqual([barAt(0, 3).color, barAt(0, 3).outline, barAt(0, 3).start, barAt(0, 3).end],
    ['#579cb8', '#143b56', 1, .6]);
  const [printed] = await book.previewPrintRanges(0, [{ rows: [{ first: 1, last: 1 }], columns: [{ first: 2, last: 2 }] }],
    { includeFormatting: true });
  assert.equal(printed.cells[0][0], '20');
  const hidden = worksheetFormatAt(printed.formats, 0, 0).dataBar;
  assert.equal(hidden.start, hidden.end);
  assert.equal(hidden.showValue, false);
  const nonnumeric = await book.previewWindow(0, { ...options, row: 6, rows: 1 });
  assert.equal(nonnumeric.formats, undefined);
});

test('keeps worksheet fills and data bars finite when a cropped range spans more than Number.MAX_VALUE', async () => {
  const rows = [-9.6e307, -4.8e307, 0, 4.8e307, 9e307, 9.6e307].map(n => [{ type: 'n', raw: String(n) }]);
  const { blob } = await makeExcel({ sheetName: 'Readings', width: 1, rows });
  const parts = await entries(blob);
  const path = 'xl/worksheets/sheet1.xml';
  const bounds = '<cfvo type="min"/><cfvo type="max"/>';
  parts.set(path, parts.get(path).replace('</sheetData>', '</sheetData><conditionalFormatting sqref="A1:A6">' +
    '<cfRule type="colorScale" priority="1"><colorScale>' + bounds +
    '<color rgb="FF000000"/><color rgb="FFFFFFFF"/></colorScale></cfRule>' +
    '<cfRule type="dataBar" priority="2"><dataBar minLength="0" maxLength="100">' + bounds +
    '<color rgb="FF117567"/></dataBar></cfRule></conditionalFormatting>'));
  const reader = await openSheetPreview(named(await zip(parts)));
  const grid = await reader.previewWindow(0, { row: 1, column: 0, rows: 4, columns: 1, includeFormatting: true });
  const [print] = await reader.previewPrintRanges(0, [{ rows: [{ first: 1, last: 4 }], columns: [{ first: 0, last: 0 }] }],
    { includeFormatting: true });
  for (const view of [grid, print]) {
    assert.equal(view.conditionalIncomplete, undefined);
    // Relative positions are 1/4, 1/2, 3/4 and 31/32 of the full range.
    assert.deepEqual(view.cells.map((_, row) => {
      const { fill, dataBar } = worksheetFormatAt(view.formats, row, 0);
      return [fill, dataBar.start, dataBar.end];
    }), [['#3f3f3f', 0, .25], ['#7f7f7f', 0, .5], ['#bfbfbf', 0, .75], ['#f7f7f7', 0, .9688]]);
  }
});

test('classifies cropped icon sets with precise cuts, whole-source percentages and explicit no-icon slots', async () => {
  const book = await openSheetPreview(named(await worksheetIconSetFile()));
  const options = { row: 1, column: 1, rows: 7, columns: 3, includeFormatting: true };
  const view = await book.previewWindow(0, options);
  assert.equal(view.conditionalIncomplete, undefined);
  assert.deepEqual(view.cells, [20, 49, 50, 80, 80.5, 99, 'Pending'].map((score) => Array(3).fill(String(score))));
  const icons = view.cells.map((row, r) => row.map((_, c) => worksheetFormatAt(view.formats, r, c)?.iconSet));
  assert.deepEqual(icons.map((row) => row.map((icon) => icon?.mark)), [
    ['circle-green', 'triangle-down-red', 'flag-red'],
    ['circle-green', 'dash-amber', 'flag-red'],
    ['circle-amber', 'dash-amber', 'none'],
    ['circle-amber', 'triangle-up-green', 'none'],
    ['circle-red', 'triangle-up-green', 'check-green'],
    ['circle-red', 'triangle-up-green', 'check-green'],
    [undefined, undefined, undefined],
  ]);
  assert.deepEqual(icons[0].map(({ showValue, rtl }) => [showValue, rtl]), [[false, true], [true, true], [true, true]]);
  const [crop] = await book.previewPrintRanges(0, [{ rows: [{ first: 3, last: 4 }], columns: [{ first: 2, last: 3 }] }],
    { includeFormatting: true });
  assert.deepEqual(crop.cells, [['50', '50'], ['80', '80']]);
  assert.equal(worksheetFormatAt(crop.formats, 1, 0).iconSet.mark, 'triangle-up-green');
  assert.equal(worksheetFormatAt(crop.formats, 0, 1).iconSet.mark, 'none');
});

test('keeps exact percent icon boundaries distinct from adjacent numbers in grid and print crops', async () => {
  const { utils, write } = await import('xlsx');
  const low = [0.1, 0.29999999999999993, 0.3, 0.30000000000000004, 0.5];
  const high = [0.2, 0.3, 0.4, 0.5999999999999999, 0.6];
  const sheet = utils.aoa_to_sheet(low.map((n, i) => [n, n, high[i], high[i]]));
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Targets');
  const parts = await entries(named(write(book, { type: 'buffer', bookType: 'xlsx' })));
  const path = 'xl/worksheets/sheet1.xml';
  const rules = ['A', 'B', 'C', 'D'].map((col, i) =>
    `<conditionalFormatting sqref="${col}1:${col}5"><cfRule type="iconSet" priority="${i + 1}">` +
    `<iconSet iconSet="3Arrows" reverse="${i === 1 ? 1 : 0}"><cfvo type="percent" val="0"/>` +
    `<cfvo type="percent" val="50" gte="${i === 1 ? 0 : 1}"/><cfvo type="percent" val="100" gte="${i === 3 ? 0 : 1}"/>` +
    '</iconSet></cfRule></conditionalFormatting>');
  parts.set(path, parts.get(path).replace('</sheetData>', '</sheetData>' + rules.join('')));
  const preview = await openSheetPreview(named(await zip(parts)));
  const grid = await preview.previewWindow(0, { row: 1, column: 0, rows: 4, columns: 4, includeFormatting: true });
  const [print] = await preview.previewPrintRanges(0, [{ rows: [{ first: 1, last: 4 }], columns: [{ first: 0, last: 3 }] }],
    { includeFormatting: true });
  const red = 'arrow-down-red', amber = 'arrow-right-amber', green = 'arrow-up-green';
  for (const view of [grid, print]) {
    assert.equal(view.conditionalIncomplete, undefined);
    assert.deepEqual(view.cells.map((row, r) => row.map((_, c) => worksheetFormatAt(view.formats, r, c).iconSet.mark)), [
      [red, green, red, red],
      [amber, green, amber, amber],
      [amber, amber, amber, amber],
      [green, red, green, amber],
    ]);
  }
});

test('resolves percentile ranks and interpolated icon cuts without moving adjacent values', () => {
  function classify(values, percentile, probes) {
    // The first cut includes equality. The second requires a strictly greater value.
    const cuts = ['1', '0'].map(gte => ({ type: 'percentile', val: percentile, gte }));
    const rule = { type: 'iconSet', priority: '1', iconSet: { iconSet: '3Arrows' },
      points: [{ type: 'percentile', val: '0' }, ...cuts] };
    const groups = [{ addresses: `A1:A${values.length}`, rules: [rule] }];
    const grid = { rows: [{ first: 0, last: 0 }], columns: [{ first: 0, last: 0 }] };
    const conditions = prepareWorksheetConditions({ groups }, { differentials: [] }, [grid]);
    values.forEach((n, i) => conditions.capture(i, 0, n));
    conditions.prepare();
    assert.equal(conditions.incomplete, false);
    return probes.map(n => conditions.resolve(0, 0, n).iconSet.mark);
  }
  const expected = ['arrow-down-red', 'arrow-right-amber', 'arrow-up-green'];
  const scores = Array.from({ length: 251 }, (_, i) => 250 - i);
  assert.deepEqual(classify(scores, '64.4', [160.99999999999997, 161, 161.00000000000003]), expected);
  assert.deepEqual(classify([0.1, 0.5], '50', [0.29999999999999993, 0.3, 0.30000000000000004]), expected);
  assert.deepEqual(classify([-1e308, 1e308], '50', [-1e-100, 0, 1e-100]), expected);
});

test('scales data bars with centered, hidden and one-sided axes and preserves equal values', () => {
  const style = { minLength: 0, maxLength: 1, axis: 'automatic', positive: '#117567', negative: '#e34967', axisColor: '#211c38' };
  let paint = projectWorksheetDataBar(style, [-100, -20]);
  assert.deepEqual([paint(-60).start, paint(-60).end, paint(-60).origin], [1, .5, undefined]);
  paint = projectWorksheetDataBar({ ...style, axis: 'middle' }, [-40, 100]);
  assert.deepEqual([paint(-40).end, paint(25).end, paint(25).origin], [.3, .625, .5]);
  paint = projectWorksheetDataBar({ ...style, axis: 'none' }, [-40, 100]);
  assert.deepEqual([paint(-10).start, paint(-10).end, paint(-10).origin], [0, .2143, undefined]);
  paint = projectWorksheetDataBar({ ...style, minLength: .15, maxLength: .85 }, [-40, 100]);
  assert.deepEqual([paint(-40).end, paint(-10).end, paint(25).end, paint(100).end, paint(100).origin], [.075, .225, .55, .925, .35]);
  paint = projectWorksheetDataBar(style, [20, 20]);
  assert.equal(paint(20).end, .5);
});

test('scales both sides of a wide data bar range without moving its zero axis', () => {
  const style = { minLength: 0, maxLength: 1, axis: 'automatic', positive: '#117567', negative: '#e34967' };
  for (const axis of ['automatic', 'none', 'middle']) {
    for (const rtl of [false, true]) {
      const options = { ...style, axis, rtl };
      const normal = projectWorksheetDataBar(options, [-96, 90]);
      const wide = projectWorksheetDataBar(options, [-9.6e307, 9e307]);
      for (const value of [-98, -96, -48, 0, 45, 90, 98]) {
        assert.deepEqual(wide(value * 1e306), normal(value), `${axis} rtl=${rtl} value=${value}`);
      }
    }
  }
});

test('previews a guarded worksheet edit, preserves another cell and shares native undo', async () => {
  const { blob } = await makeExcel({ sheetName: 'Receiving', width: 2, rows: [[string('Quantity'), string('Notes')],
    [{ type: 'n', raw: '858' }, string('Pending')]] });
  const { book } = await Workbook.open(named(blob));
  const change = { row: 1, col: 0, sheet: 0, expected: { type: 'n', raw: '858' }, text: '868', type: 'n' };
  assert.deepEqual(book.previewEdit(change), { before: '858', after: '868' });
  assert.equal(book.value(change).text, '858');
  book.edit({ row: 1, col: 1, text: 'Author note', type: 's' });
  book.edit(change);
  assert.equal(book.value({ row: 1, col: 1 }).text, 'Author note');
  assert.throws(() => book.edit(change), /This cell changed/);
  assert.throws(() => book.previewEdit({ ...change, sheet: 1 }), /source worksheet/);
  book.moveHistory(false);
  assert.equal(book.value(change).text, '858');
  assert.equal(book.value({ row: 1, col: 1 }).text, 'Author note');
});

test('keeps edited Excel number formats aligned with CSV and a native workbook reopen', async () => {
  const { blob } = await makeExcel({ sheets: [
    { sheetName: 'Orders', rows: [['Code', 'Ticket', 'Date', 'Count', 'Reserved'].map(string)], width: 5, layout: {} },
    { sheetName: 'Dispatch', rows: [], width: 2 },
  ] });
  const parts = await entries(blob);
  const workbook = parts.get('xl/workbook.xml');
  parts.set('xl/styles.xml', '<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="00000"/>' +
    '<numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts><cellXfs count="3">' +
    '<xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>');
  const orders = parts.get('xl/worksheets/sheet1.xml');
  parts.set('xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Pending</t></is></c>' +
    '<c r="B1"><f>Orders!D2*2</f><v>16</v></c></row></sheetData></worksheet>');

  for (const [date1904, serial] of [[false, 46350], [true, 44888]]) {
    parts.set('xl/workbook.xml', date1904 ? workbook.replace('<bookViews>', '<workbookPr date1904="1"/><bookViews>') : workbook);
    parts.set('xl/worksheets/sheet1.xml', orders.replace('</sheetData>', '<row r="2"><c r="A2" t="inlineStr"><is><t>000017</t></is></c>' +
      `<c r="B2" s="1"><v>17</v></c><c r="C2" s="2"><v>${serial}</v></c><c r="D2"><v>8</v></c>` +
      '<c r="E2" s="1"/></row></sheetData>'));
    const { book } = await Workbook.open(named(await zip(parts)));
    const edit = (col, text) => ({ row: 1, col, text, type: 'n' });
    const date = edit(2, String(serial + 1));
    assert.deepEqual(book.previewEdit(edit(1, '18')), { before: '00017', after: '00018' });
    assert.deepEqual(book.previewEdit(date), { before: '2026-11-24', after: '2026-11-25' });
    for (const change of [edit(1, '18'), date, edit(3, '9.00'), edit(4, '3')]) book.edit(change);
    book.moveHistory(false);
    assert.equal(book.value({ row: 1, col: 4 }).text, '');
    book.moveHistory(true);
    assert.equal(book.value({ row: 1, col: 4 }).text, '00003');
    assert.deepEqual(book.readTable({ range: 'C2', detailed: true, header: false, calendar: true }).rows[0].cells[0],
      { text: '2026-11-25', type: 'n', issue: false, raw: date.text, calendar: '2026-11-25', formula: null });
    const convert = async (source, format) => (await source.convert({ format, scope: 'range', range: 'A2:E2' })).blob.text();
    const csv = await convert(book, 'csv');
    assert.equal(csv, '000017,00018,2026-11-25,9.00,00003\r\n');
    assert.deepEqual(JSON.parse(await convert(book, 'jsonl')), ['000017', 18, '2026-11-25', 9, 3]);
    const rawCsv = await book.convert({ format: 'csv', scope: 'range', range: 'A2:E2', displayValues: false });
    assert.equal(await rawCsv.blob.text(), `000017,18,${serial + 1},9.00,3\r\n`);

    await book.select({ index: 1 });
    book.edit({ row: 0, col: 0, text: 'Confirmed', type: 's' });
    const { book: reopened } = await Workbook.open(named(await book.save()));
    assert.equal(await convert(reopened, 'csv'), csv);
    await reopened.select({ index: 1 });
    assert.equal(reopened.value({ row: 0, col: 0 }).text, 'Confirmed');
    const formula = reopened.value({ row: 0, col: 1 });
    assert.equal(formula.cell.formula, 'Orders!D2*2');
    assert.equal(formula.text, '');
  }
});

test('inherits authored row and column defaults when materializing a new worksheet cell', async () => {
  const { utils, write } = await import('xlsx');
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet([['Dock', 'Code', 'Status'], ['North', null, 'Open'], ['South', null, 'Ready'],
    ['West', null, 'Waiting'], ['Control', 42, 1.25]]);
  sheet.B5.z = '00000';
  sheet.C5.z = '0.00';
  utils.book_append_sheet(source, sheet, 'Stock');
  const parts = await entries(named(write(source, { type: 'buffer', bookType: 'xlsx' })));
  const path = 'xl/worksheets/sheet1.xml';
  const xml = parts.get(path);
  const columnStyle = /<c r="B5" s="(\d+)"/u.exec(xml)[1];
  const rowStyle = /<c r="C5" s="(\d+)"/u.exec(xml)[1];
  parts.set(path, xml.replace('<sheetData>', '<cols><col min="2" max="2" style="' + columnStyle + '"/></cols><sheetData>')
    .replace('<row r="3">', '<row r="3" s="' + rowStyle + '" customFormat="1">')
    .replace('<c r="C4"', '<c r="B4" s="0"/><c r="C4"'));
  const { book } = await Workbook.open(named(await zip(parts)));
  const expected = ['00017', '17.00', '17'];
  for (const [index, display] of expected.entries()) {
    const edit = { row: index + 1, col: 1, type: 'n', text: '17' };
    assert.deepEqual(book.previewEdit(edit), { before: '', after: display });
    book.edit(edit);
    assert.equal(book.value(edit).text, display);
  }
  const csv = await book.convert({ format: 'csv', scope: 'range', range: 'B2:B4' });
  assert.equal(await csv.blob.text(), expected.join('\r\n') + '\r\n');
  const saved = await book.save();
  const { book: reopened } = await Workbook.open(named(saved));
  assert.deepEqual(expected.map((_, index) => reopened.value({ row: index + 1, col: 1 }).text), expected);
  assert.equal(reopened.value({ row: 4, col: 1 }).text, '00042');
  assert.match((await entries(saved)).get(path), /<c r="B4" s="0" t="n"><v>17<\/v>/u);
});

test('displays short and literal text sections without leaking hidden labels into CSV', async () => {
  const { utils, write } = await import('xlsx');
  const samples = [
    ['0;[Red]0;0;', ''],
    ['0;[Red]0;0;"Archived"', 'Archived'],
    ['0;"Code "@', 'Code A42'],
    ['0;[Red]-0;"Code "@', 'Code A42'],
    ['0;[Red]-0;0;"ID; "@', 'ID; A42'],
    ['0;0;0;[Blue]"Ref"\\;@', 'Ref;A42'],
    ['0;0;0;"@"', '@'],
    ['0;0;0;\\@', '@'],
    ['0.00;"Total"', 'A42'],
    ['0;0;"@"', 'A42'],
    ['0;[Red]-0;0', 'A42'],
  ];
  const sheet = utils.aoa_to_sheet([samples.map(() => 'A42')]);
  samples.forEach(([format], col) => { sheet[address(0, col)].z = format; });
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, 'Codes');
  const expected = samples.map(([, display]) => display);
  for (const bookType of ['xlsx', 'biff8']) {
    const file = named(write(source, { type: 'buffer', bookType }), bookType === 'xlsx' ? 'codes.xlsx' : 'codes.xls');
    const preview = await openSheetPreview(file);
    const range = { row: 0, column: 0, rows: 1, columns: samples.length };
    assert.deepEqual((await preview.previewWindow(0, range)).cells, [expected], bookType);
    if (bookType !== 'xlsx') continue;
    const { book } = await Workbook.open(file);
    const options = { scope: 'range', range: 'A1:K1' };
    // CSV guards formula-like prefixes, including a literal @.
    const csv = `,Archived,Code A42,Code A42,"ID; A42","Ref;A42",'@,'@,A42,A42,A42\r\n`;
    assert.equal(await (await book.convert({ ...options, format: 'csv' })).blob.text(), csv);
    assert.equal(await book.save(), file);
    book.edit({ row: 0, col: 0, type: 's', text: 'B19' });
    const { book: reopened } = await Workbook.open(named(await book.save()));
    for (const current of [book, reopened]) {
      assert.equal(current.value({ row: 0, col: 0 }).text, '');
      const raw = await (await current.convert({ ...options, format: 'jsonl' })).blob.text();
      assert.deepEqual(JSON.parse(raw), ['B19', ...samples.slice(1).map(() => 'A42')]);
    }
  }
});

test('applies explicit Excel text sections to display and CSV while retaining the stored text', async () => {
  const { utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([['Code', 'Part', 'Location', 'Control', 'Escaped', 'Count'],
    ['00017', '0017', 'North', '0017', '0017', 14], ['00042', '0042', 'South', '0042', '0042', 17]]);
  sheet.B1.z = '"Shown "@';
  for (const row of [2, 3]) {
    sheet['B' + row].z = '0;[Red](0);0;"Part "@';
    sheet['C' + row].z = '@" quay"';
    sheet['D' + row].z = '0.00"@"';
    sheet['E' + row].z = '0.0\\@';
    sheet['F' + row].z = '0.00';
  }
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, 'Receiving');
  const file = named(write(source, { type: 'buffer', bookType: 'xlsx' }), 'receiving.xlsx');
  const { book } = await Workbook.open(file);
  assert.equal(await book.save(), file);
  assert.equal(book.value({ row: 0, col: 1 }).text, 'Shown Part');
  const preview = await openSheetPreview(file);
  const options = { row: 1, column: 0, rows: 2, columns: 6 };
  const initial = [['00017', 'Part 0017', 'North quay', '0017', '0017', '14.00'],
    ['00042', 'Part 0042', 'South quay', '0042', '0042', '17.00']];
  assert.deepEqual((await preview.previewWindow(0, options)).cells, initial);
  const edit = { row: 1, col: 1, type: 's', text: '0031' };
  assert.deepEqual(book.previewEdit(edit), { before: 'Part 0017', after: 'Part 0031' });
  book.edit(edit);
  assert.equal(book.value(edit).text, 'Part 0031');
  book.paste({ row: 1, col: 2, text: 'West' });
  assert.equal(book.value({ row: 1, col: 2 }).text, 'West quay');
  assert.equal(book.replace({ col: 1, find: '0031', replacement: '0032' }).count, 1);
  assert.equal(book.value(edit).text, 'Part 0032');
  book.moveHistory(false);
  assert.equal(book.value(edit).text, 'Part 0031');
  book.moveHistory(true);

  const selection = { scope: 'range', range: 'A2:F3' };
  const csv = '00017,Part 0032,West quay,0017,0017,14.00\r\n00042,Part 0042,South quay,0042,0042,17.00\r\n';
  const raw = [['00017', '0032', 'West', '0017', '0017', 14], ['00042', '0042', 'South', '0042', '0042', 17]];
  const { book: reopened } = await Workbook.open(named(await book.save()));
  for (const current of [book, reopened]) {
    assert.equal(await (await current.convert({ ...selection, format: 'csv' })).blob.text(), csv);
    const jsonl = await (await current.convert({ ...selection, format: 'jsonl' })).blob.text();
    assert.deepEqual(jsonl.trimEnd().split('\n').map((line) => JSON.parse(line)), raw);
    const namedRecords = await (await current.convert({ scope: 'sheet', format: 'jsonl', header: true })).blob.text();
    assert.deepEqual(JSON.parse(namedRecords.split('\n')[0]), {
      Code: '00017', Part: '0032', Location: 'West', Control: '0017', Escaped: '0017', Count: 14,
    });
  }
});

test('preserves Japanese era dates in preview and displayed CSV across both Excel date systems', async () => {
  const { utils, write } = await import('xlsx');
  for (const [date1904, offset] of [[false, 0], [true, 1462]]) {
    const serials = [43585, 43586, 46251].map((serial) => serial - offset);
    const sheet = utils.aoa_to_sheet([['Era date', 'Calendar date'], ...serials.map((serial) => [serial, serial])]);
    serials.forEach((_, index) => {
      sheet[address(index + 1, 0)].z = '[$-411]ggge"年"m"月"d"日"';
      sheet[address(index + 1, 1)].z = '[$-411]yyyy"年"m"月"d"日"';
    });
    const source = utils.book_new();
    utils.book_append_sheet(source, sheet, 'Dispatch');
    source.Workbook = { WBProps: { date1904 } };
    const file = named(write(source, { type: 'buffer', bookType: 'xlsx' }), 'japanese-dates.xlsx');
    const { book } = await Workbook.open(file);
    const shown = [['平成31年4月30日', '2019年4月30日'], ['令和1年5月1日', '2019年5月1日'], ['令和8年8月17日', '2026年8月17日']];
    const preview = await openSheetPreview(file);
    assert.deepEqual((await preview.previewWindow(0, { row: 1, column: 0, rows: 3, columns: 2 })).cells, shown);
    const scope = { scope: 'range', range: 'A2:B4' };
    const csv = await book.convert({ ...scope, format: 'csv' });
    assert.equal(await csv.blob.text(), shown.map((row) => row.join(',') + '\r\n').join(''));
    const jsonl = await book.convert({ ...scope, format: 'jsonl' });
    const iso = ['2019-04-30', '2019-05-01', '2026-08-17'];
    assert.deepEqual((await jsonl.blob.text()).trim().split('\n').map((line) => JSON.parse(line)), iso.map((day) => [day, day]));
    assert.deepEqual(serials.map((_, index) => book.get(index + 1, 0).raw), serials.map(String));
    assert.equal(await book.save(), file);
    assert.deepEqual(book.previewEdit({ row: 1, col: 0, type: 'n', text: String(serials[1]) }),
      { before: shown[0][0], after: shown[1][0] });
  }
});

test('formats dotted worksheet dates and keeps the original numeric values in native XLSX', async () => {
  const { utils, write } = await import('xlsx');
  const date = 46251;
  const time = (9 * 3600 + 7 * 60 + 3.125) / 86_400;
  const received = date + time;
  const columns = ['Due date', 'Received at', 'Slot clock', 'Precise timestamp', 'Part'];
  const formats = ['dd.mm.yyyy', 'dd.mm.yyyy hh:mm:ss', 'hh:mm:ss.000', 'dd.mm.yyyy hh:mm:ss.000'];
  const expected = ['17.08.2026', '17.08.2026 09:07:03', '09:07:03.125', '17.08.2026 09:07:03.125', '0017'];
  const sheet = utils.aoa_to_sheet([columns, [date, received, time, received, '0017']]);
  formats.forEach((pattern, col) => { sheet[address(1, col)].z = pattern; });
  const original = utils.book_new();
  utils.book_append_sheet(original, sheet, 'Dispatch');
  const file = named(write(original, { type: 'buffer', bookType: 'xlsx' }), 'dates.xlsx');
  const { book } = await Workbook.open(file);
  const convert = (source, format) => source.convert({ format, scope: 'range', range: 'A2:E2' });
  const csv = await convert(book, 'csv');
  assert.equal(await csv.blob.text(), expected.join(',') + '\r\n');
  assert.deepEqual(JSON.parse(await (await convert(book, 'jsonl')).blob.text()),
    ['2026-08-17', '2026-08-17T09:07:03.125', '09:07:03.125', '2026-08-17T09:07:03.125', '0017']);
  const preview = await openSheetPreview(file);
  assert.deepEqual((await preview.previewWindow(0, { row: 1, column: 0, rows: 1, columns: 5 })).cells[0], expected);

  const raw = formats.map((_, col) => book.get(1, col).raw);
  book.edit({ row: 1, col: 4, type: 's', text: '0042' });
  const downloaded = await book.save();
  const { book: reopened } = await Workbook.open(named(downloaded, 'dates.edited.xlsx'));
  assert.deepEqual(formats.map((_, col) => [reopened.get(1, col).type, reopened.get(1, col).raw]), raw.map((value) => ['n', value]));
  const oldParts = await entries(file);
  const newParts = await entries(downloaded);
  assert.equal(newParts.get('xl/styles.xml'), oldParts.get('xl/styles.xml'));
  assert.equal(reopened.value({ row: 1, col: 4 }).text, '0042');
});

test('keeps both parts of timestamps in structured exports when a date or clock mask hides one', async () => {
  const { utils, write } = await import('xlsx');
  for (const [date1904, day] of [[false, 45351], [true, 43889]]) {
    const noon = day + .5;
    const time = (3600 + .125) / 86400;
    const sheet = utils.aoa_to_sheet([[noon, noon, day, time, noon, day + time, day + .0001 / 86400]]);
    for (const key of ['A1', 'C1', 'E1', 'F1', 'G1']) sheet[key].z = 'yyyy-mm-dd';
    for (const key of ['B1', 'D1']) sheet[key].z = 'hh:mm:ss';
    sheet.E1.f = 'A1';
    const source = utils.book_new();
    source.Workbook = { WBProps: { date1904 } };
    utils.book_append_sheet(source, sheet, 'Events');
    const { book } = await Workbook.open(named(write(source, { type: 'buffer', bookType: 'xlsx' })));
    const convert = async (current, format) => (await current.convert({ format, scope: 'range', range: 'A1:G1' })).blob;
    assert.equal(await (await convert(book, 'csv')).text(),
      '2024-02-29,12:00:00,2024-02-29,01:00:00,2024-02-29,2024-02-29,2024-02-29\r\n');
    const stamp = '2024-02-29T12:00:00';
    const expected = [stamp, stamp, '2024-02-29', '01:00:00.125', stamp, '2024-02-29T01:00:00.125', sheet.G1.v];
    assert.deepEqual(JSON.parse(await (await convert(book, 'json')).text()), [expected]);
    const { book: copy } = await Workbook.open(named(await convert(book, 'xlsx')));
    assert.deepEqual(JSON.parse(await (await convert(copy, 'jsonl')).text()), expected);
    book.edit({ row: 0, col: 0, type: 'n', text: String(day + .25) });
    const { book: reopened } = await Workbook.open(named(await book.save()));
    expected[0] = '2024-02-29T06:00:00';
    expected[4] = null;
    assert.deepEqual(JSON.parse(await (await convert(reopened, 'jsonl')).text()), expected);
  }
});

test('keeps authored French calendar names in display and CSV while retaining raw workbook values', async () => {
  const { utils, write } = await import('xlsx');
  const day = 46098;
  const stamp = day + (13 * 60 + 8) / (24 * 60);
  const cases = [
    ['[$-40C]dddd d mmmm yyyy', day, 'mardi 17 mars 2026'],
    ['[$-409]dddd d mmmm yyyy', day, 'Tuesday 17 March 2026'],
    ['[$-0000040c]"Tuesday March; mm" dddd d mmmm yyyy hh:mm', stamp, 'Tuesday March; mm mardi 17 mars 2026 13:08'],
    ['[$-40C]hh dddd mm yyyy hh:mm', stamp, '13 mardi 03 2026 13:08'],
    ['[$-407]dddd d mmmm yyyy', day, 'Tuesday 17 March 2026'],
    ['[>=1][$-40C]dddd d mmmm yyyy;0', day, 'Tuesday 17 March 2026'],
    ['[$-40C]dddd d mmmm yyyy;0', day, 'Tuesday 17 March 2026'],
  ];
  const names = cases.map((_, col) => 'Date ' + (col + 1)).concat('Note');
  const sheet = utils.aoa_to_sheet([names, cases.map(([, value]) => value).concat('Draft')]);
  cases.forEach(([pattern], col) => { sheet[address(1, col)].z = pattern; });
  const original = utils.book_new();
  utils.book_append_sheet(original, sheet, 'Dispatch');
  const file = named(write(original, { type: 'buffer', bookType: 'xlsx' }), 'dispatch-dates.xlsx');
  const { book } = await Workbook.open(file);
  const expected = cases.map(([, , formatted]) => formatted).concat('Draft');
  const preview = await openSheetPreview(file);
  assert.deepEqual((await preview.previewWindow(0, { row: 1, column: 0, rows: 1, columns: names.length })).cells[0], expected);
  const range = 'A2:' + address(1, cases.length);
  const csv = await book.convert({ format: 'csv', scope: 'range', range });
  const rows = [];
  readDelimited(await csv.blob.text(), ',', (row) => rows.push(row));
  assert.deepEqual(rows, [expected]);
  const json = await book.convert({ format: 'jsonl', scope: 'range', range });
  assert.deepEqual(JSON.parse(await json.blob.text()), ['2026-03-17', '2026-03-17', '2026-03-17T13:08:00', '2026-03-17T13:08:00',
    '2026-03-17', '2026-03-17', '2026-03-17', 'Draft']);
  assert.equal(await book.save(), file);

  book.edit({ row: 1, col: cases.length, type: 's', text: 'Reviewed' });
  const saved = await book.save();
  assert.equal((await entries(saved)).get('xl/styles.xml'), (await entries(file)).get('xl/styles.xml'));
  const { book: reopened } = await Workbook.open(named(saved));
  for (const [index, [, value]] of cases.entries()) {
    const { type, raw } = reopened.get(1, index);
    assert.equal(type, 'n');
    assert.equal(Number(raw), value);
  }
});

test('carries rounded worksheet clocks through noon, midnight and leap day in XLSX and BIFF8', async () => {
  const { utils, write } = await import('xlsx');
  for (const [date1904, day] of [[false, 45351], [true, 43889]]) {
    const overflow = (date1904 ? 2957003 : 2958465) + 86399.6 / 86400;
    const samples = [
      [59.6 / 86400, 'hh:mm:ss', '00:01:00'],
      [59.5 / 86400, 'hh:mm:ss', '00:01:00'],
      [day + 59.5 / 86400, 'hh:mm:ss', '00:01:00'],
      [day + 59.4999 / 86400, 'hh:mm:ss', '00:00:59'],
      [day + 59.9995 / 86400, 'hh:mm:ss.000', '00:01:00.000'],
      [day + 59.6 / 86400, 'hh:mm:ss;[Red]0;0;@', '00:01:00'],
      [day + 86399.6 / 86400, 'yyyy-mm-dd hh:mm:ss;@', '2024-03-01 00:00:00'],
      [day + 86399.6 / 86400, 'yyyy-mm-dd;hh:mm:ss', '2024-02-29'],
      [day + 43199.6 / 86400, '[<=0]0.00;h:mm:ss AM/PM', '12:00:00 PM'],
      [day + 86399.6 / 86400, '[<' + (day + 1) + ']yyyy-mm-dd hh:mm:ss;"Late"', '2024-03-01 00:00:00'],
      [day + 86399.6 / 86400, '[<' + (day + 1) + ']"On time";hh:mm:ss', 'On time'],
      [day + 86399.96 / 86400, '[<0]0;[>50000]0;hh:mm:ss.0', '00:00:00.0'],
      [day + 59.6 / 86400, 'hh:mm:ss" [<1]"', '00:01:00 [<1]'],
      [43199.88 / 86400, 'h:mm:ss AM/PM', '12:00:00 PM'],
      [day + 86399.6 / 86400, 'yyyy-mm-dd hh:mm:ss', '2024-03-01 00:00:00'],
      [day + 86399.9998 / 86400, 'yyyy-mm-dd hh:mm:ss.000', '2024-03-01 00:00:00.000'],
      [59.9993 / 86400, 'hh:mm:ss.000', '00:00:59.999'],
      [day + 86399.6 / 86400, 'yyyy-mm-dd', '2024-02-29'],
      [59.6 / 86400, '0.0000" s"', '0.0007 s'],
      [day + 86399.6 / 86400, 'yyyy-mm-dd" s"', '2024-02-29 s'],
      [day + 86399.6 / 86400, '[$-40C]dddd d mmmm yyyy hh:mm:ss', 'vendredi 1 mars 2024 00:00:00'],
      [1 + 59.6 / 86400, '[h]:mm:ss', '24:01:00'],
      [overflow, 'yyyy-mm-dd hh:mm:ss', String(overflow)],
    ];
    const sheet = utils.aoa_to_sheet(samples.map(([serial]) => [serial]));
    samples.forEach(([, format], row) => { sheet[address(row, 0)].z = format; });
    const source = utils.book_new();
    utils.book_append_sheet(source, sheet, 'Events');
    source.Workbook = { WBProps: { date1904 } };
    const expected = samples.map(([, , text]) => [text]);
    for (const bookType of ['xlsx', 'biff8']) {
      const file = named(write(source, { type: 'buffer', bookType }), bookType === 'xlsx' ? 'ticks.xlsx' : 'ticks.xls');
      const preview = await openSheetPreview(file);
      const range = { row: 0, column: 0, rows: samples.length, columns: 1 };
      assert.deepEqual((await preview.previewWindow(0, range)).cells, expected);
      if (bookType === 'xlsx') {
        const { book } = await Workbook.open(file);
        assert.deepEqual(samples.map((_, row) => [book.value({ row, col: 0 }).text]), expected);
        assert.deepEqual(samples.map((_, row) => Number(book.get(row, 0).raw)), samples.map(([serial]) => serial));
        const { blob } = await book.convert({ format: 'csv', scope: 'range', range: 'A1:A' + samples.length });
        assert.equal(await blob.text(), expected.flat().join('\r\n') + '\r\n');
        assert.equal(await book.save(), file);
      }
    }
  }
});

test('exports and charts only the calendar section selected by the worksheet value', async () => {
  const { utils, write } = await import('xlsx');
  for (const [date1904, day] of [[false, 45351], [true, 43889]]) {
    const mixed = '[>=40000]yyyy-mm-dd;[<1]hh:mm:ss;0.00';
    const samples = [
      [2.5, mixed, '2.50', 2.5],
      [.75, mixed, '18:00:00', '18:00:00'],
      [day, mixed, '2024-02-29', '2024-02-29'],
      [0, '[=0]"Pending";yyyy-mm-dd', 'Pending', 0],
      [0, 'yyyy-mm-dd;[Red]0.00;0.00', '0.00', 0],
      [0, '0.00;[Red]-0.00;hh:mm:ss', '00:00:00', '00:00:00'],
      [2.5, '0.00;[Red]-0.00;hh:mm:ss', '2.50', 2.5],
      [day, '[>=40000]yyyy-mm-dd;[h]:mm:ss', '2024-02-29', '2024-02-29'],
      [day, 'yyyy-mm-dd" [h]"', '2024-02-29 [h]', '2024-02-29'],
      [day, 'yyyy-mm-dd" ; "hh:mm:ss', '2024-02-29 ; 00:00:00', '2024-02-29T00:00:00'],
      [.5, 'hh:mm:ss;yyyy-mm-dd;0.00', '12:00:00', '12:00:00'],
    ];
    const sheet = utils.aoa_to_sheet(samples.map(([value]) => [value]));
    samples.forEach(([, format], row) => { sheet[address(row, 0)].z = format; });
    const source = utils.book_new();
    utils.book_append_sheet(source, sheet, 'Events');
    source.Workbook = { WBProps: { date1904 } };
    const expected = samples.map(([, , , value]) => [value]);
    const scope = { scope: 'range', range: 'A1:A' + samples.length, format: 'jsonl' };
    const records = async book => (await (await book.convert(scope)).blob.text()).trim().split('\n').map(line => JSON.parse(line));
    for (const bookType of ['xlsx', 'biff8']) {
      const file = named(write(source, { type: 'buffer', bookType }), bookType === 'xlsx' ? 'mixed.xlsx' : 'mixed.xls');
      const preview = await openSheetPreview(file);
      const { rows } = await preview.projectRows(0, {
        first: 0, last: samples.length - 1, columns: [0], dateColumn: 0, includeNumbers: true, limit: samples.length,
      });
      assert.deepEqual(rows.map(row => row.values[0]), samples.map(([, , text]) => text));
      assert.deepEqual(rows.map(row => row.date), samples.map(([value]) => value === day ? Date.UTC(2024, 1, 29) : null));
      assert.deepEqual(rows.map(row => row.numbers[0]), samples.map(([value]) => value));
      if (bookType !== 'xlsx') continue;
      const { book } = await Workbook.open(file);
      assert.deepEqual(await records(book), expected);
      assert.equal(await book.save(), file);
      book.edit({ row: 0, col: 0, text: String(day), type: 'n' });
      book.edit({ row: 2, col: 0, text: '2.5', type: 'n' });
      const reopened = await Workbook.open(named(await book.save()));
      for (const current of [book, reopened.book]) {
        assert.deepEqual(await records(current), [expected[2], expected[1], expected[0], ...expected.slice(3)]);
      }
    }
  }
});

test('carries elapsed seconds within positive, conditional and labeled number sections', async () => {
  const { utils, write } = await import('xlsx');
  const elapsed = 1 + 59.8 / 86400;
  const samples = [
    [elapsed, '[h]:mm:ss;[Red]-[h]:mm:ss;"Off"', '24:01:00'],
    [elapsed, '[<2][h]:mm:ss;0.00', '24:01:00'],
    [1 + 86399.6 / 86400, '[<2][h]:mm:ss;"Late"', '48:00:00'],
    [elapsed, '[h]:mm:ss" elapsed"', '24:01:00 elapsed'],
    [42.875 / 86400, '[s].000;@', '42.875'],
    [2.5, '[<2][h]:mm:ss;0.00', '2.50'],
    [0, '[h]:mm:ss;[Red]-[h]:mm:ss;"Off"', 'Off'],
    [0, '[h]:mm:ss;[Red]-[h]:mm:ss;', ''],
  ];
  const sheet = utils.aoa_to_sheet(samples.map(([value]) => [value]));
  samples.forEach(([, format], row) => { sheet[address(row, 0)].z = format; });
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, 'Runs');
  const expected = samples.map(([, , text]) => [text]);
  for (const bookType of ['xlsx', 'biff8']) {
    const file = named(write(source, { type: 'buffer', bookType }), bookType === 'xlsx' ? 'runs.xlsx' : 'runs.xls');
    const preview = await openSheetPreview(file);
    const range = { row: 0, column: 0, rows: samples.length, columns: 1 };
    assert.deepEqual((await preview.previewWindow(0, range)).cells, expected);
    if (bookType !== 'xlsx') continue;
    const { book } = await Workbook.open(file);
    assert.deepEqual(samples.map((_, row) => [book.value({ row, col: 0 }).text]), expected);
    const scope = { scope: 'range', range: 'A1:A' + samples.length };
    const jsonl = await (await book.convert({ ...scope, format: 'jsonl' })).blob.text();
    assert.deepEqual(jsonl.trim().split('\n').map(line => JSON.parse(line)), samples.map(([value]) => [value]));
    assert.equal(await book.save(), file);
  }
});

test('keeps explicit negative elapsed labels and suppression separate from automatic signs in 1904 workbooks', async () => {
  const { utils, write } = await import('xlsx');
  const samples = [
    ['[h]:mm:ss;[Red]-[h]:mm:ss;"Off"', '-12:00:00'],
    ['[h]:mm:ss;[h]:mm:ss;"Off"', '12:00:00'],
    ['[h]:mm:ss;"Early "[h]:mm:ss;"Off"', 'Early 12:00:00'],
    ['[h]:mm:ss;@', '-12:00:00'],
    ['[h]:mm:ss;;"Off"', ''],
    ['[<0]-[h]:mm:ss;[h]:mm:ss', '-12:00:00'],
    ['[h]:mm;[Red]-[h]:mm;"Off"', '-12:00'],
    ['[s].000;[Red]-[s].000;"Off"', '-43200.000'],
  ];
  const sheet = utils.aoa_to_sheet(samples.map(() => [-.5]));
  samples.forEach(([format], row) => { sheet[address(row, 0)].z = format; });
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, 'Runs');
  source.Workbook = { WBProps: { date1904: true } };
  for (const bookType of ['xlsx', 'biff8']) {
    const file = named(write(source, { type: 'buffer', bookType }), bookType === 'xlsx' ? 'runs.xlsx' : 'runs.xls');
    const preview = await openSheetPreview(file);
    const range = { row: 0, column: 0, rows: samples.length, columns: 1 };
    assert.deepEqual((await preview.previewWindow(0, range)).cells, samples.map(([, text]) => [text]));
  }
});

test('formats negative elapsed times in 1904 worksheet displays and keeps their raw numbers', async () => {
  const { utils, write } = await import('xlsx');
  const cases = [
    ['[h]:mm', -.5, '-12:00'],
    ['[h]:mm:ss', -(27 * 3600 + 15 * 60 + 20) / 86400, '-27:15:20'],
    ['[m]:ss', -(97 * 60 + 12) / 86400, '-97:12'],
    ['[m]:ss.000', -(97 * 60 + 12.125) / 86400, '-97:12.125'],
    ['[ss].000', -42.125 / 86400, '-42.125'],
    ['[h]:mm:ss', 1.52425925926, '36:34:56'],
    ['0.0', -.5, '-0.5'],
    ['[h]:mm;', -.5, ''],
    ['hh:mm', -.5, ''],
  ];
  const sheet = utils.aoa_to_sheet([cases.map((_, index) => 'Value ' + (index + 1)), cases.map(([, value]) => value)]);
  cases.forEach(([format], index) => { sheet[address(1, index)].z = format; });
  const original = utils.book_new();
  utils.book_append_sheet(original, sheet, 'Dispatch');
  original.Workbook = { WBProps: { date1904: true } };
  const file = named(write(original, { type: 'buffer', bookType: 'xlsx' }), 'elapsed-1904.xlsx');
  const { book } = await Workbook.open(file);
  const expected = cases.map(([, , formatted]) => formatted);
  assert.deepEqual(expected.map((_, index) => book.value({ row: 1, col: index }).text), expected);
  const preview = await openSheetPreview(file);
  assert.deepEqual((await preview.previewWindow(0, { row: 1, column: 0, rows: 1, columns: cases.length })).cells[0], expected);

  const range = 'A2:' + address(1, cases.length - 1);
  const csv = await book.convert({ format: 'csv', scope: 'range', range });
  assert.equal(await csv.blob.text(), expected.join(',') + '\r\n');
  const jsonl = await book.convert({ format: 'jsonl', scope: 'range', range });
  assert.deepEqual(JSON.parse(await jsonl.blob.text()), cases.map(([, value]) => value));
  assert.equal(await book.save(), file);

  original.Workbook.WBProps.date1904 = false;
  const serial1900 = named(write(original, { type: 'buffer', bookType: 'xlsx' }), 'elapsed-1900.xlsx');
  const { book: otherEpoch } = await Workbook.open(serial1900);
  assert.equal(otherEpoch.value({ row: 1, col: 0 }).text, '');
});

test('carries rounded fractional seconds into authored elapsed hours in previews and CSV', async () => {
  const { utils, write } = await import('xlsx');
  const cases = [
    ['[h]:mm:ss.000', 1.12569444212963, '27:01:00.000'],
    ['[h]:mm:ss.000', 1.166666662037037, '28:00:00.000'],
    ['[h]:mm:ss.000', 0.9999999976851852, '24:00:00.000'],
    ['[h]:mm:ss.000', 1.125694436342592, '27:00:59.999'],
    ['[h]:mm:ss.00', 1.125694398148148, '27:01:00.00'],
    ['[h]:mm:ss.00', 1.125694375, '27:00:59.99'],
    ['[h]:mm:ss.000', 1.125212673611111, '27:00:18.375'],
    ['0.000', 1.125, '1.125'],
  ];
  const values = cases.map(([, serial]) => serial);
  const expected = cases.map(([, , display]) => display);
  const headers = cases.map((_, index) => 'Value ' + (index + 1));
  const sheet = utils.aoa_to_sheet([headers.concat('Parcel'), values.concat('00017')]);
  cases.forEach(([format], col) => { sheet[address(1, col)].z = format; });
  const input = utils.book_new();
  utils.book_append_sheet(input, sheet, 'Arrivals');
  const options = { scope: 'range', range: 'A2:' + address(1, cases.length) };
  for (const date1904 of [false, true]) {
    input.Workbook = { WBProps: { date1904 } };
    const source = named(write(input, { type: 'buffer', bookType: 'xlsx' }), 'elapsed.xlsx');
    const { book } = await Workbook.open(source);
    const preview = await openSheetPreview(source);
    const window = await preview.previewWindow(0, { row: 1, column: 0, rows: 1, columns: headers.length + 1 });
    assert.deepEqual(window.cells[0], expected.concat('00017'));
    const csv = await book.convert({ ...options, format: 'csv' });
    assert.equal(await csv.blob.text(), expected.concat('00017').join(',') + '\r\n');
    const jsonl = await book.convert({ ...options, format: 'jsonl' });
    assert.deepEqual(JSON.parse(await jsonl.blob.text()), values.concat('00017'));
    assert.equal(await book.save(), source);
  }
});

test('rounds signed elapsed seconds once before splitting totals into hours, minutes and fractions', async () => {
  const { utils, write } = await import('xlsx');
  const cases = [
    ['[h]:mm:ss', 59.4998, '0:00:59'],
    ['[h]:mm:ss', 59.5002, '0:01:00'],
    ['[hh]:mm:ss.0', 3599.96, '01:00:00.0'],
    ['[h]:mm:ss.000', 97259.9998, '27:01:00.000'],
    ['[mm]:ss.000', 59.9993, '00:59.999'],
    ['[mm]:ss.000', 59.9998, '01:00.000'],
    ['[m]:ss.00', 100799.9998, '1680:00.00'],
    ['[m]:ss', 3599.8, '60:00'],
    ['[ss].000', 42.4998, '42.500'],
    ['[ss].000', 42.5002, '42.500'],
    ['[s].000', 42.875, '42.875'],
    ['[ss].0', 3.99, '04.0'],
    ['[s].00', 97259.9312, '97259.93'],
    ['[s].000', .0002, '0.000', '0.000'],
    ['[h]:mm:ss.000', .000499, '0:00:00.000', '0:00:00.000'],
    ['[h]:mm:ss.000', .000501, '0:00:00.001'],
  ];
  const values = cases.map(([, seconds]) => seconds / 86400);
  const labels = cases.map(([, , label]) => label);
  const sheet = utils.aoa_to_sheet([cases.map(([format]) => format), values, values.map(value => -value)]);
  cases.forEach(([format], col) => {
    for (const row of [1, 2]) sheet[address(row, col)].z = format;
  });
  const input = utils.book_new();
  utils.book_append_sheet(input, sheet, 'Dispatch');
  for (const date1904 of [false, true]) {
    input.Workbook = { WBProps: { date1904 } };
    const source = named(write(input, { type: 'buffer', bookType: 'xlsx' }), 'dispatch.xlsx');
    const { book } = await Workbook.open(source);
    const expected = [labels, cases.map(([, , label, negative = '-' + label]) => date1904 ? negative : '')];
    const preview = await openSheetPreview(source);
    const window = await preview.previewWindow(0, { row: 1, column: 0, rows: 2, columns: labels.length });
    assert.deepEqual(window.cells, expected);
    for (const row of [1, 2]) assert.deepEqual(labels.map((_, col) => book.value({ row, col }).text), expected[row - 1]);
    const range = { scope: 'range', range: 'A2:' + address(2, labels.length - 1) };
    const csv = await book.convert({ ...range, format: 'csv' });
    assert.equal(await csv.blob.text(), expected.map(row => row.join(',') + '\r\n').join(''));
    const jsonl = await book.convert({ ...range, format: 'jsonl' });
    assert.deepEqual((await jsonl.blob.text()).trim().split('\n').map(row => JSON.parse(row)), [values, values.map(value => -value)]);
    assert.equal(await book.save(), source);
  }
});

test('keeps detailed evidence aligned with the worksheet data revision and physical grid', async () => {
  const { blob } = await makeExcel({ sheetName: 'Measurements', width: 2, rows: [[string('Key'), string('Value')]] });
  const parts = await entries(blob);
  parts.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Key</t></is></c><c r="B1" t="inlineStr"><is><t>Value</t></is></c></row>' +
    '<row r="2"><c r="A2"><v>20</v></c><c r="B2"><f>14/2</f><v>7</v></c></row>' +
    '<row r="3"><c r="A3"><v>5</v></c><c r="B3"><f>A3*2</f></c></row>' +
    '</sheetData></worksheet>');
  const file = named(await zip(parts));
  const { book, info } = await Workbook.open(file);
  const request = { range: 'B2:B3', sheet: 0, dataRevision: info.dataRevision, detailed: true, header: false };
  const source = book.readTable(request);
  assert.equal(source.file, file);
  assert.deepEqual(source.sheet, { index: 0, name: 'Measurements' });
  assert.deepEqual(source.rows.map(({ cells: [cell] }) => [cell.raw, cell.formula, cell.issue]), [
    ['7', '14/2', false], ['', 'A3*2', true],
  ]);
  assert.deepEqual(book.readTable({ range: 'B2:B3' }).rows[0].cells[0], { text: '7', type: 'n', issue: false });
  book.query({ header: true, sort: { col: 0, desc: false } });
  const view = { offset: 0, count: 3, left: 0, columns: 2 };
  assert.deepEqual(book.window(view).rows.map(({ row }) => row), [0, 2, 1]);
  assert.deepEqual(book.window({ ...view, physical: true }).rows.map(({ row }) => row), [0, 1, 2]);
  assert.equal(book.readTable(request).dataRevision, info.dataRevision);
  book.edit({ row: 2, col: 0, text: '6', type: 'n' });
  assert.throws(() => book.readTable(request), /changed/);
  assert.equal(book.readTable({ ...request, range: 'A3', dataRevision: book.info().dataRevision }).rows[0].cells[0].raw, '6');
});

test('preserves an explicitly cached empty formula string in worksheet reads and JSON exports', async () => {
  const { blob } = await makeExcel({ rows: [[string('Results')]], width: 1 });
  const parts = await entries(blob);
  parts.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Results</t></is></c></row>' +
    '<row r="2"><c r="A2" t="str"><f>IF(1=1,"","no")</f><v></v></c>' +
    '<c r="B2" t="str"><f>IF(1=1,"","no")</f></c><c r="C2"><f>2+3</f><v/></c>' +
    '<c r="D2" t="b"><f>1=1</f><v>1</v></c><c r="E2" t="b"><f>1=2</f><v>0</v></c>' +
    '<c r="F2" t="e"><f>1/0</f><v>#DIV/0!</v></c><c r="H2" t="n"><f>2+3</f><v>5</v></c></row>' +
    '</sheetData></worksheet>');
  const { book } = await Workbook.open(named(await zip(parts)));
  const options = { scope: 'range', range: 'A2:H2' };
  const details = book.readTable({ range: options.range, detailed: true, header: false }).rows[0].cells;
  assert.deepEqual(details.map((cell) => cell && [cell.type, cell.raw, cell.issue]), [
    ['s', '', false], ['s', '', true], ['s', '', true], ['b', '1', false], ['b', '0', false],
    ['e', '#DIV/0!', true], null, ['n', '5', false],
  ]);
  assert.equal(details[0].formula, details[1].formula);
  assert.deepEqual(book.readTable({ range: 'A1:H2' }).rows[1].cells[0], { text: '', type: 's', issue: false });
  const expected = ['', null, null, true, false, '#DIV/0!', null, 5];
  const json = await book.convert({ ...options, format: 'json' });
  const jsonl = await book.convert({ ...options, format: 'jsonl' });
  assert.deepEqual(JSON.parse(await json.blob.text()), [expected]);
  assert.deepEqual(JSON.parse(await jsonl.blob.text()), expected);
});

test('preserves an empty shared string used as a stored formula result', async () => {
  const { utils, write } = await import('xlsx');
  const native = utils.book_new();
  const sheet = utils.aoa_to_sheet([['Parcel', 'Review', 'Pending', 'Seen', 'Invalid'], ['00017']]);
  sheet.B2 = { t: 's', f: 'IF(A2="00017","","Hold")', v: '' };
  sheet.C2 = { t: 's', f: 'UPPER(D2)' };
  sheet.D2 = { t: 's', f: 'UPPER("ready")', v: 'READY' };
  sheet.E2 = { t: 's', f: 'B2', v: '' };
  utils.book_append_sheet(native, sheet, 'Receiving');
  const parts = await entries(named(write(native, { type: 'buffer', bookType: 'xlsx', bookSST: true })));
  const path = 'xl/worksheets/sheet1.xml';
  const xml = parts.get(path);
  assert.match(xml, /<c r="B2" t="s"><f>[^<]+<\/f><v>\d+<\/v>/u);
  parts.set(path, xml.replace(/(<c r="E2" t="s"><f>B2<\/f><v>)\d+(<\/v>)/u,
    (_, before, after) => before + '65535' + after));
  const source = named(await zip(parts));
  const { book } = await Workbook.open(source);
  const request = { scope: 'range', range: 'B2:E2' };
  const details = book.readTable({ range: request.range, detailed: true, header: false }).rows[0].cells;
  assert.deepEqual(details.map(({ raw, issue }) => [raw, issue]), [['', false], ['', true], ['READY', false], ['', true]]);
  assert.equal(details[0].formula, sheet.B2.f);
  const expected = ['', null, 'READY', null];
  const jsonl = await book.convert({ ...request, format: 'jsonl' });
  assert.deepEqual(JSON.parse(await jsonl.blob.text()), expected);

  const copy = await book.convert({ ...request, format: 'xlsx' });
  const { book: reopened } = await Workbook.open(named(copy.blob));
  const copied = await reopened.convert({ ...request, range: 'A1:D1', format: 'jsonl' });
  assert.deepEqual(JSON.parse(await copied.blob.text()), expected);
  assert.equal(await book.save(), source);
});

test('keeps uncached formula results null at the bottom and right edges of an XLSX data copy', async () => {
  const { blob } = await makeExcel({ rows: [[string('Part'), string('Cached'), { type: 'n', raw: '17' }]], width: 3 });
  const parts = await entries(blob);
  const sheetPath = 'xl/worksheets/sheet1.xml';
  parts.set(sheetPath, parts.get(sheetPath)
    .replace(/<c r="B1".*?<\/c>/u, '<c r="B1" t="str"><f>IF(1=1,"","no")</f><v/></c>')
    .replace('</sheetData>', '<row r="2"><c r="B2" t="str"><f>IF(1=1,"","no")</f></c>' +
      '<c r="AAA2"><f>2+3</f><v/></c></row></sheetData>'));
  const file = named(await zip(parts), 'cached-results.xlsx');
  const { book } = await Workbook.open(file);
  assert.equal(await book.save(), file);

  for (const [range, height, width, blank, reference] of [
    ['A1:AAA2', 2, 703, 'AAA2', '$AAA$2'],
    ['B1:B2', 2, 1, 'A2', '$A$2'],
    ['A2:AAA2', 1, 703, 'AAA1', '$AAA$1'],
  ]) {
    const selection = { scope: 'range', range };
    const { blob: expected } = await book.convert({ ...selection, format: 'jsonl' });
    const converted = await book.convert({ ...selection, format: 'xlsx' });
    const copy = named(converted.blob, converted.name);
    const output = await entries(copy);
    assert.ok(output.get(sheetPath).includes('<c r="' + blank + '"/>'));
    assert.doesNotMatch(output.get(sheetPath), /<f[ >]/u);
    assert.ok(output.get('xl/workbook.xml').includes('&apos;Sheet1&apos;!$A$1:' + reference));
    const reopened = await Workbook.open(copy);
    assert.deepEqual([reopened.info.height, reopened.info.width], [height, width]);
    assert.equal(reopened.book.get(height - 1, width - 1), null);
    const preview = await openSheetPreview(copy);
    const edge = await preview.previewWindow(0, { row: height - 1, column: width - 1, rows: 1, columns: 1 });
    assert.deepEqual([edge.totalRows, edge.totalColumns, edge.cells], [height, width, [['']]]);
    const { blob: actual } = await reopened.book.convert({ scope: 'sheet', format: 'jsonl' });
    assert.equal(await actual.text(), await expected.text());
  }

  const regular = await book.convert({ scope: 'range', range: 'A1:C1', format: 'xlsx' });
  assert.doesNotMatch((await entries(regular.blob)).get('xl/workbook.xml'), /<definedNames>/u);
});

test('reads padded numeric and boolean worksheet values without trimming literal text', async () => {
  const note = '  Keep  note spacing  ';
  const { blob } = await makeExcel({ sheetName: 'Dispatch', width: 4, rows: [
    [string('Code'), string('Ready'), string('Packages'), string('Note')],
    [string('00017'), { type: 'b', raw: '1' }, { type: 'n', raw: '4' }, string(note)],
    [string('00022'), { type: 'b', raw: '0' }, { type: 'n', raw: '-0.5' }, string('check  stock')],
  ] });
  const parts = await entries(blob);
  const path = 'xl/worksheets/sheet1.xml';
  const xml = parts.get(path)
    .replace('<c r="B2" t="b"><v>1</v>', '<c r="B2" t="b"><v> \t1\n </v>')
    .replace('<c r="B3" t="b"><v>0</v>', '<c r="B3" t="b"><v> \t0\n </v>')
    .replace('<c r="C2" t="n"><v>4</v>', '<c r="C2" t="n"><v> \t4\n </v>')
    .replace('<c r="C3" t="n"><v>-0.5</v>', '<c r="C3"><v> \t-0.5\n </v>');
  assert.notEqual(xml, parts.get(path));
  parts.set(path, xml);
  const file = named(await zip(parts), 'Dispatch.xlsx');
  const { book } = await Workbook.open(file);
  assert.equal(await book.save(), file);
  assert.equal(book.value({ row: 1, col: 1 }).text, 'TRUE');
  assert.equal(book.value({ row: 1, col: 2 }).cell.raw, '4');
  assert.equal(book.value({ row: 1, col: 3 }).text, note);

  const preview = await openSheetPreview(file);
  const { cells } = await preview.previewWindow(0, { row: 1, column: 0, rows: 2, columns: 4, fullText: true });
  assert.deepEqual(cells, [['00017', 'TRUE', '4', note], ['00022', 'FALSE', '-0.5', 'check  stock']]);

  const output = await book.convert({ format: 'jsonl', scope: 'sheet', header: true });
  assert.deepEqual((await output.blob.text()).trimEnd().split('\n').map(JSON.parse), [
    { Code: '00017', Ready: true, Packages: 4, Note: note },
    { Code: '00022', Ready: false, Packages: -0.5, Note: 'check  stock' },
  ]);
});

test('round-trips stored empty inline strings without promoting blank worksheet cells', async () => {
  const columns = ['Part', 'Literal', 'Styled blank', 'Missing', 'No text'];
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Dispatch', width: columns.length, layout: {},
    rows: [columns.map(string), [string('0017'), string('')]] }] });
  const parts = await entries(blob);
  const sheet = 'xl/worksheets/sheet1.xml';
  parts.set(sheet, parts.get(sheet)
    .replace(/(<row r="2"[^>]*>.*?)(<\/row>)/u, '$1<c r="C2" s="3"/><c r="E2" t="inlineStr"/>$2')
    .replace('</sheetData>', '<row r="4"><c r="B4" t="inlineStr"><is><r><t/></r></is></c></row>' +
      '<row r="7"><c r="M7" s="3"/></row></sheetData>'));
  const file = named(await zip(parts));
  const { book, info } = await Workbook.open(file);
  const options = { scope: 'range', range: 'A2:E2' };
  const details = book.readTable({ range: options.range, detailed: true, header: false }).rows[0].cells;
  assert.deepEqual(details.map((cell) => cell && [cell.type, cell.raw]), [['s', '0017'], ['s', ''], null, null, null]);
  assert.equal(details[1].formula, null);
  assert.deepEqual([info.height, info.width], [4, 5]);
  const preview = await openSheetPreview(file);
  const grid = await preview.previewWindow(0, { row: 0, column: 0, rows: 8, columns: 14 });
  assert.deepEqual([grid.totalRows, grid.totalColumns], [4, 5]);

  const json = await book.convert({ ...options, format: 'json' });
  const jsonl = await book.convert({ ...options, format: 'jsonl' });
  const row = ['0017', '', null, null, null];
  assert.deepEqual(JSON.parse(await json.blob.text()), [row]);
  assert.deepEqual(JSON.parse(await jsonl.blob.text()), row);
  const table = await book.convert({ scope: 'range', range: 'A1:E4', format: 'xlsx' });
  const { book: reopened } = await Workbook.open(named(table.blob));
  assert.deepEqual(reopened.readTable({ range: options.range, detailed: true, header: false }).rows[0].cells, details);
  const trailing = reopened.get(3, 1);
  assert.deepEqual([trailing?.type, trailing?.raw], ['s', '']);

  book.query({ filter: { col: 1, kind: 'empty', value: '' } });
  assert.deepEqual(book.window({ offset: 0, count: 8, left: 0, columns: 5 }).rows.map(({ row }) => row), [1, 2, 3]);
  const cleared = book.edit({ row: 1, col: 1, type: 's', text: '' });
  assert.equal(cleared.dirty, true);
  assert.equal(book.get(1, 1), null);
  const { book: clearedCopy } = await Workbook.open(named(await book.save()));
  assert.equal(clearedCopy.get(1, 1), null);
  book.moveHistory(false);
  assert.equal(book.get(1, 1).raw, '');
});

test('keeps worksheet search hits navigable across hidden rows, hidden columns and merges', async () => {
  const { utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([
    ['Find anchor', 'Find covered', 'Find hidden', 'Type'],
    ['Find hidden', null, null, 'A'],
    ['Find visible', null, null, 'B'],
    ...Array.from({ length: 500 }, () => [null, null, 'Find hidden']),
    ['Find last'],
  ]);
  sheet['!cols'] = [{}, {}, { hidden: true }];
  sheet['!rows'] = [{}, { hidden: true }];
  sheet['!merges'] = [utils.decode_range('A1:B1')];
  const native = utils.book_new();
  utils.book_append_sheet(native, sheet, 'Notes');
  const { book } = await Workbook.open(named(write(native, { type: 'buffer', bookType: 'xlsx', cellStyles: true })));
  const search = () => book.find({ query: 'Find' });
  const { matches, total } = search();
  assert.equal(total, 3);
  assert.deepEqual(matches.map(hit => hit.text), ['Find anchor', 'Find visible', 'Find last']);
  assert.deepEqual(matches.map(hit => book.locate(hit).position), [0, 1, 502]);
  assert.equal(book.locate({ row: 0, col: 2 }).position, -1);
  assert.equal(book.locate({ row: 1, col: 0 }).position, -1);
  assert.equal(book.get(0, 1).raw, 'Find covered');
  assert.equal(book.get(0, 2).raw, 'Find hidden');
  // The search UI can reset a temporary filter to reveal matches.
  book.query({ filter: { col: 3, kind: 'empty' } });
  assert.equal(book.locate(matches[1]).position, -1);
  assert.deepEqual(search().matches, matches);
});

test('finds displayed formula results alongside formula text and stored values', async () => {
  const raw = '0.2857142857142857';
  const displayed = '0.285714285714286';
  const { blob } = await makeExcel({ width: 2, rows: [
    [string('Lot ID'), string('Ratio')],
    [string('00307'), { type: 'n', raw }],
    [string('00329'), string(displayed)],
  ] });
  const parts = await entries(blob);
  const sheet = 'xl/worksheets/sheet1.xml';
  parts.set(sheet, parts.get(sheet).replace(`<c r="B2" t="n"><v>${raw}`, `<c r="B2" t="n"><f>2/7</f><v>${raw}`));
  const input = named(await zip(parts));
  const { book } = await Workbook.open(input);
  assert.equal(book.window({ offset: 1, count: 1, left: 1, columns: 1 }).rows[0].cells[0].value, displayed);
  const visibleHits = { total: 2, matches: [
    { row: 1, col: 1, text: displayed }, { row: 2, col: 1, text: displayed },
  ] };
  assert.deepEqual(book.find({ query: displayed }), visibleHits);
  assert.deepEqual(book.find({ query: '0.28571428' }), visibleHits);
  const original = { total: 1, matches: [{ row: 1, col: 1, text: raw }] };
  assert.deepEqual(book.find({ query: raw }), original);
  assert.deepEqual(book.find({ query: '2/7' }), original);
  assert.equal(await book.save(), input);
  book.edit({ row: 1, col: 0, text: '礁堤-007', type: 'auto' });
  assert.deepEqual(book.find({ query: '礁堤-007' }), { total: 1, matches: [{ row: 1, col: 0, text: '礁堤-007' }] });
  assert.deepEqual(book.find({ query: raw }), { total: 0, matches: [] });
  assert.deepEqual(book.find({ query: '2/7' }), { total: 1, matches: [{ row: 1, col: 1, text: '' }] });
});

test('finds and filters case variants across word boundaries without changing worksheet text', async (t) => {
  const values = ['ΑΘΗΝΑΣ', 'κόσμος', 'Straße', 'STRASSE', 'I', 'ı', 'Ｉ', 'Cafe', 'Café'];
  const { blob } = await makeExcel({ width: 1, rows: values.map(value => [string(value)]) });
  for (const source of [named(values.join('\n'), 'labels.csv'), named(blob, 'labels.xlsx')]) await t.test(source.name, async () => {
    const { book } = await Workbook.open(source);
    const find = query => book.find({ query }).matches.map(({ text }) => text);
    assert.deepEqual(find('Σ'), values.slice(0, 2));
    assert.deepEqual(find('strasse'), values.slice(2, 4));
    assert.deepEqual(find('i'), ['I']);
    assert.deepEqual(find('cafe'), ['Cafe']);
    const rows = (kind, value) => {
      book.query({ filter: { col: 0, kind, value } });
      return book.window({ offset: 0, count: values.length, left: 0, columns: 1 }).rows.map(({ row }) => row);
    };
    assert.deepEqual(rows('contains', 'σ'), [0, 1]);
    assert.deepEqual(rows('starts', 'straß'), [2, 3]);
    assert.deepEqual(rows('contains', 'SS'), [2, 3]);
    assert.deepEqual(rows('not-equals', 'straße'), [0, 1, 4, 5, 6, 7, 8]);
    assert.deepEqual(rows('equals', 'straße'), [2, 3]);
    const csv = await book.convert({ format: 'csv', scope: 'view' });
    assert.equal(await csv.blob.text(), 'Straße\r\nSTRASSE\r\n');
    assert.equal(await book.save(), source);
  });
});

test('keeps whole characters at the worksheet search preview boundary', async () => {
  const prefix = 'x'.repeat(139);
  const { book } = await Workbook.open(named([prefix + '👩‍🔬', prefix + 'a\u0301'].join('\n'), 'long.csv'));
  assert.deepEqual(book.find({ query: 'x' }).matches.map(({ text }) => text), [prefix, prefix]);
});

test('matches canonically equivalent worksheet text and keeps the original cell text', async (t) => {
  const composed = 'Café';
  const decomposed = 'Cafe\u0301';
  const values = [composed, decomposed, 'Cafe', 'Ｃａｆé', `${composed} North`, `West ${decomposed}`, '[Other]'];
  const { blob } = await makeExcel({ width: 1, rows: values.map(value => [string(value)]) });
  const sources = [named(values.join('\n'), 'labels.csv'), named(blob, 'labels.xlsx')];
  for (const source of sources) await t.test(source.name, async () => {
    const { book } = await Workbook.open(source);
    const matches = [0, 1, 4, 5].map(row => ({ row, col: 0, text: values[row] }));
    for (const needle of ['CAFÉ', 'CAFE\u0301']) {
      assert.deepEqual(book.find({ query: ` ${needle} ` }), { total: matches.length, matches });
    }
    assert.deepEqual(book.find({ query: '[' }), { total: 1, matches: [{ row: 6, col: 0, text: '[Other]' }] });

    function matchingRows(kind, value = 'CAFÉ') {
      book.query({ filter: { col: 0, kind, value } });
      return book.window({ offset: 0, count: values.length, left: 0, columns: 1 }).rows.map(({ row }) => row);
    }
    assert.deepEqual(matchingRows('not-equals'), [2, 3, 4, 5, 6]);
    assert.deepEqual(matchingRows('starts'), [0, 1, 4]);
    assert.deepEqual(matchingRows('contains'), [0, 1, 4, 5]);
    assert.deepEqual(matchingRows('contains', '['), [6]);
    assert.deepEqual(matchingRows('equals', 'CAFE\u0301'), [0, 1]);
    const csv = await book.convert({ format: 'csv', scope: 'view' });
    assert.equal(await csv.blob.text(), `${composed}\r\n${decomposed}\r\n`);
    assert.equal(await book.save(), source);
  });
});

test('formats workbook calendar dates independently of the device time zone', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import SSF from 'ssf';
    import { worksheetCalendar, worksheetDate } from './src/spreadsheet/calendar.js';
    assert.equal(new Intl.DateTimeFormat().resolvedOptions().timeZone, 'Pacific/Apia');
    for (const [serial, date1904] of [[40907.52425925926, false], [39445.52425925926, true]]) {
      const format = 'dddd, mmm d, yyyy hh:mm:ss';
      const cell = { type: 'n', raw: String(serial), calendarStyle: 'date-time' };
      assert.equal(SSF.format(format, serial, { date1904 }), 'Friday, Dec 30, 2011 12:34:56');
      assert.equal(worksheetCalendar(cell, date1904), '2011-12-30 12:34:56');
      assert.equal(worksheetDate(cell, format, date1904), Date.UTC(2011, 11, 30, 12, 34, 56));
    }
    assert.equal(SSF.format('yyyy-mm-dd', 0), '1900-01-00');
    assert.equal(SSF.format('yyyy-mm-dd', 0, { date1904: true }), '1904-01-01');
    assert.equal(SSF.format('yyyy-mm-dd', 60), '1900-02-29');
    assert.equal(SSF.format('hh:mm:ss', .52425925926), '12:34:56');
    assert.equal(SSF.format('[h]:mm:ss', 1.52425925926), '36:34:56');
  `], { cwd: new URL('..', import.meta.url), env: { ...process.env, TZ: 'Pacific/Apia' }, encoding: 'utf8' });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});

test('projects styled worksheet dates and clock times with the workbook epoch and exact seconds', () => {
  assert.equal(worksheetCalendarStyle('[h]:mm'), undefined);
  assert.equal(worksheetCalendarStyle('mm:ss'), 'time');
  assert.equal(worksheetCalendarStyle(22), 'date-time');
  assert.equal(worksheetCalendar({ raw: '0.5', calendarStyle: 'date-time' }, true), '1904-01-01 12:00:00');
  assert.equal(worksheetCalendar({ raw: '46812', calendarStyle: 'date' }), '2028-02-29');
  assert.equal(worksheetCalendar({ raw: '60', calendarStyle: 'date' }), null);
  assert.equal(worksheetCalendar({ raw: String(.5 + .25 / 86400), calendarStyle: 'time' }), null);
  assert.equal(worksheetCalendar({ raw: '46812' }), undefined);
});

test('marks styled literal identifiers with the Excel text format', async () => {
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Identifiers', width: 2, layout: { columnWidths: [20, 14], header: true },
    rows: [[string('Item'), string('Quantity')], [string('001234567890123456'), { type: 'n', raw: '24' }]] }] });
  const packageParts = await entries(blob);
  assert.match(packageParts.get('xl/worksheets/sheet1.xml'), /<c r="A2" s="3" t="inlineStr"/);
  assert.match(packageParts.get('xl/worksheets/sheet1.xml'), /<c r="B2" s="1" t="n"/);
  assert.match(packageParts.get('xl/styles.xml'), /<xf numFmtId="49"[^>]+applyNumberFormat="1"/);
  const { book } = await Workbook.open(named(blob));
  assert.equal(book.value({ row: 1, col: 0 }).text, '001234567890123456');
});

test('checks the decoded field limit even when a streamed chunk ends on an escaped quote', () => {
  const rows = [];
  const reader = delimitedReader(',', row => rows.push(row));
  const full = 'a'.repeat(delimitedCellTextLimit - 1) + '"';
  reader.write(delimitedCell(full) + '\r\n');
  assert.deepEqual(rows, [[full]]);
  reader.write('"' + 'a'.repeat(delimitedCellTextLimit) + '"');
  assert.throws(() => reader.write('"'), /exceeds the supported size/u);
  assert.equal(rows.length, 1);
});

test('reads delimited records across split quotes, CRLF, and multiline field boundaries', () => {
  const rows = [];
  const reader = delimitedReader(',', (row) => rows.push(row));
  for (const chunk of ['\ufeffA,"has a "', '"quote"""\r', '\nB,"line\r\n', 'two"\r\nC,end']) reader.write(chunk);
  reader.close();
  assert.deepEqual(rows, [['A', 'has a "quote"'], ['B', 'line\r\ntwo'], ['C', 'end']]);
  const text = 'one\r\ntwo';
  assert.equal(readDelimited(text, ',', () => {}, 1), 5);
});

test('keeps a literal leading U+FEFF in edited delimited workbooks', async () => {
  const first = '\uFEFF00017';
  const text = '"' + first + '","North, ""Pier"""\r\n00042,Assigned\r\n';
  for (const mark of ['', '\uFEFF']) {
    const source = named(mark + text, 'dispatch.csv');
    const { book } = await Workbook.open(source);
    assert.equal(book.get(0, 0).raw, first);
    assert.equal(await book.save(), source);
    book.edit({ row: 1, col: 1, type: 's', text: 'Checked' });
    const copy = named(await book.save(), 'dispatch.edited.csv');
    const { book: reopened } = await Workbook.open(copy);
    assert.equal(reopened.get(0, 0).raw, first);
    const preview = await openSheetPreview(copy);
    assert.deepEqual((await preview.previewWindow(0, { row: 0, column: 0, rows: 2, columns: 2 })).cells,
      [[first, 'North, "Pier"'], ['00042', 'Checked']]);
    const bytes = await copy.arrayBuffer();
    assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), '\uFEFF' + text.replace('Assigned', 'Checked'));
  }

  const { book } = await Workbook.open(named('\uFEFF00017,North\r\n00042,South\r\n', 'plain.csv'));
  assert.equal(book.get(0, 0).raw, '00017');
  assert.equal(delimitedCell('\uFEFF=1+1', ',', true), "'\uFEFF=1+1");
});

test('retains first-field data after decoding one transport byte-order mark', async () => {
  const literal = '\uFEFF00017';
  for (const [format, separator, encoding] of [['csv', ',', 'utf-8'], ['csv', ';', 'utf-16le'], ['tsv', '\t', 'utf-16be']]) {
    const encode = (text) => {
      const bytes = Buffer.from('\uFEFF' + text, encoding === 'utf-8' ? 'utf8' : 'utf16le');
      return encoding === 'utf-16be' ? bytes.swap16() : bytes;
    };
    for (const first of [literal, '00017']) {
      const row = first + separator + 'North quay\r\n';
      const file = named(encode(row + '00042' + separator + 'Open\r\n'), 'Parcel.' + format);
      const { book } = await Workbook.open(file);
      assert.equal(book.get(0, 0).raw, first);
      const preview = await openSheetPreview(file);
      assert.deepEqual((await preview.previewWindow(0, { row: 0, column: 0, rows: 2, columns: 2 })).cells,
        [[first, 'North quay'], ['00042', 'Open']]);
      book.edit({ row: 1, col: 1, text: 'Cleared' });
      const copy = await book.save();
      const quoted = first === literal ? '"' + first + '"' : first;
      assert.equal(new TextDecoder(encoding, { ignoreBOM: true }).decode(await copy.arrayBuffer()),
        '\uFEFF' + quoted + separator + 'North quay\r\n00042' + separator + 'Cleared\r\n');
    }
  }
});

test('keeps one-column empty records when saving or exporting a delimited worksheet', async () => {
  const decode = async (blob) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await blob.arrayBuffer());
  const source = '\uFEFFParcel\r\n00017\r\n""\r\n00042\r\n""\r\n00061\r\n""\r\n';
  const edited = source.replace('00042', '00043');
  for (const format of ['csv', 'tsv']) {
    const file = named(source, 'Parcel register.' + format);
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [7, 1]);
    assert.equal(await book.save(), file);
    book.edit({ row: 3, col: 0, type: 's', text: '00043' });
    assert.equal(await decode(await book.save()), edited);
    const complete = await book.convert({ format, scope: 'sheet' });
    assert.equal(await decode(complete.blob), edited);
    const range = await book.convert({ format, scope: 'range', range: 'A2:A5' });
    assert.equal(await decode(range.blob), '\uFEFF00017\r\n""\r\n00043\r\n""\r\n');
    const omitted = await book.convert({ format, scope: 'sheet', clean: { omitEmpty: true } });
    assert.equal(await decode(omitted.blob), '\uFEFFParcel\r\n00017\r\n00043\r\n00061\r\n');
  }
});

test('exports zero records from empty sheets while keeping the first cell editable', async () => {
  const { blob } = await makeExcel({ sheets: [
    { sheetName: 'Intake', width: 1, rows: [] },
    { sheetName: 'Archive', width: 1, rows: [[string('00017')]] },
  ] });
  for (const file of [named(blob), named('', 'empty.csv')]) {
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [1, 1]);
    assert.equal(await book.save(), file);
    for (const [format, text] of [['csv', ''], ['tsv', ''], ['json', '[]\n'], ['jsonl', '']]) {
      const output = await book.convert({ format, scope: 'sheet', header: true });
      assert.equal(output.written, 0);
      assert.equal(await output.blob.text(), text);
    }
    assert.equal(book.query({ filter: { col: 0, kind: 'empty' } }).visible, 1);
    assert.equal((await book.convert({ format: 'csv', scope: 'view' })).written, 0);

    const explicit = await book.convert({ format: 'csv', scope: 'range', range: 'A1' });
    assert.equal(explicit.written, 1);
    assert.equal(await explicit.blob.text(), '""\r\n');

    await assert.rejects(book.convert({ format: 'pdf', scope: 'sheet' }), { issue: 'sheet-pdf-content-limit' });
    const print = await book.convert({ format: 'pdf', scope: 'range', range: 'A1' });
    assert.deepEqual(print.rows, [['']]);

    book.edit({ row: 0, col: 0, text: '00042' });
    const edited = await book.convert({ format: 'csv', scope: 'sheet' });
    assert.equal(await edited.blob.text(), '00042\r\n');
    book.moveHistory(false);
    assert.equal((await book.convert({ format: 'csv', scope: 'sheet' })).written, 0);
  }
});

test('keeps edited CSV separators and literal delimiter characters on readback', async () => {
  const cases = [
    ['Title\nOak\n', 'Cedar, Pine', '"Cedar, Pine"\r\nOak\r\n', 1],
    ['Title\nOak\n', 'Cedar; Pine', '"Cedar; Pine"\r\nOak\r\n', 1],
    ['Title\nOak\n', 'Cedar\tPine', '"Cedar\tPine"\r\nOak\r\n', 1],
    ['Title;Place\nOak;Park\n', 'Cedar, Pine, Birch', '"Cedar, Pine, Birch";Place\r\nOak;Park\r\n', 2],
    ['Title\tPlace\nOak\tPark\n', 'Cedar; Pine; Birch', '"Cedar; Pine; Birch"\tPlace\r\nOak\tPark\r\n', 2],
  ];
  for (const [source, value, expected, width] of cases) {
    const { book } = await Workbook.open(named(source, 'trees.csv'));
    book.edit({ row: 0, col: 0, text: value });
    const copy = named(await book.save(), 'trees.edited.csv');
    assert.equal(await copy.text(), expected);
    const reopened = await Workbook.open(copy);
    assert.equal(reopened.info.width, width);
    assert.equal(reopened.book.value({ row: 0, col: 0 }).text, value);
    const preview = await (await openSheetPreview(copy)).previewWindow(0, { row: 0, column: 0, rows: 1, columns: 1 });
    assert.equal(preview.totalColumns, width);
    assert.deepEqual(preview.cells, [[value]]);
  }
});

test('round-trips semicolon CSV columns after a leading empty record through XLSX', async () => {
  const title = 'Part, batch, supplier, depot, original';
  const file = named('\uFEFF\r\n' + title + ';Quantity;Date;Store\r\n' +
    '0017;12;17.08.2026;"Accueil; atelier"\r\n0042;9;18.08.2026;Ménage', 'dispatch.csv');
  const expected = [['', '', '', ''], [title, 'Quantity', 'Date', 'Store'],
    ['0017', '12', '17.08.2026', 'Accueil; atelier'], ['0042', '9', '18.08.2026', 'Ménage']];
  const { book, info } = await Workbook.open(file);
  assert.deepEqual([info.height, info.width], [4, 4]);
  const preview = await openSheetPreview(file);
  const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 4, columns: 4 });
  assert.deepEqual(window.cells, expected);

  const exported = await book.convert({ format: 'xlsx', scope: 'sheet' });
  const { book: copy, info: reopened } = await Workbook.open(named(exported.blob));
  assert.deepEqual([reopened.height, reopened.width], [4, 4]);
  assert.deepEqual(expected.map((row, index) => row.map((_, col) => copy.value({ row: index, col }).text)), expected);
});

test('reports truncated columns only when the wide record is in the selected preview', async () => {
  const wide = 'a' + ','.repeat(maxColumns) + 'b\r\n';
  for (const line of [1000, 1001]) {
    const file = named('a,b\r\n'.repeat(line - 1) + wide, 'boundary.csv');
    let source;
    await assert.rejects(Workbook.open(file), error => {
      assert.equal(error.issue, 'workbook-column-limit');
      source = error.details.previewSource;
      return true;
    });
    const preview = await readDelimitedPreview(file, 1000, source);
    assert.equal(preview.height, 1000);
    assert.equal(preview.width, line === 1000 ? maxColumns : 2);
    assert.equal(preview.previewColumns, line === 1000 ? maxColumns : undefined);
    const expanded = await readDelimitedPreview(file, 10000, source);
    assert.equal(expanded.previewColumns, maxColumns);
  }
});

test('keeps a wide CSV delimiter and offers a bounded preview instead of changing the rows', async () => {
  const rows = Array.from({ length: 3 }, (_, index) => {
    const fields = Array(maxColumns + 1).fill('');
    fields[0] = ['Auftrag', '00017', '00042'][index];
    fields[1] = ['Betrag, EUR', '18,50', '07,25'][index];
    fields[maxColumns - 1] = 'Vorschau ' + index;
    fields[maxColumns] = 'Original ' + index;
    return fields;
  });
  const source = rows.map((row) => row.join(';')).join('\r\n');
  const utf16 = Buffer.from('\uFEFFsep=;\r\n' + source, 'utf16le');
  for (const input of [source, utf16, Buffer.from(utf16).swap16()]) {
    const file = named(input, 'Auftraege.csv');
    let previewSource;
    await assert.rejects(Workbook.open(file), (error) => {
      assert.equal(error.issue, 'workbook-column-limit');
      previewSource = error.details.previewSource;
      assert.deepEqual([previewSource.separator, previewSource.wide], [';', true]);
      return true;
    });
    const preview = await readDelimitedPreview(file, 1000, previewSource);
    assert.deepEqual([preview.height, preview.width, preview.previewColumns], [3, maxColumns, maxColumns]);
    assert.deepEqual(preview.rows.get(1).slice(0, 2).map(({ raw }) => raw), ['00017', '18,50']);
    assert.equal(preview.rows.get(1).at(-1).raw, 'Vorschau 1');
    assert.equal(preview.rows.get(1)[maxColumns], undefined);
  }

  const exact = rows.map((row) => row.slice(0, maxColumns));
  const original = named(exact.map((row) => row.join(';')).join('\r\n'), 'Auftraege.csv');
  const { book, info } = await Workbook.open(original);
  assert.equal(info.width, maxColumns);
  assert.equal(await book.save(), original);
  const tsv = await book.convert({ scope: 'sheet', format: 'tsv' });
  const received = [];
  readDelimited(await tsv.blob.text(), '\t', (row) => received.push(row));
  assert.deepEqual(received, exact);

  const comma = 'Title' + ';'.repeat(maxColumns) + ',State\r\nItem A,Open\r\nItem B,Closed';
  const plain = await Workbook.open(named(comma, 'notes.csv'));
  assert.equal(plain.info.width, 2);
  assert.equal(plain.book.value({ row: 0, col: 0 }).text, 'Title' + ';'.repeat(maxColumns));
});

test('uses the same complete CSV records in the UTF-8 and UTF-16 worksheet readers', async () => {
  const long = '界'.repeat(40_000);
  const title = 'Part, supplier, depot';
  const input = title + ';Store\r\n0017;A\r\n0042;B\r\n0061;"' + long + '";Final';
  const utf16 = Buffer.from('\uFEFF' + input, 'utf16le');
  for (const content of [input, utf16, Buffer.from(utf16).swap16()]) {
    const file = named(content, 'dispatch.csv');
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [4, 3]);
    assert.equal(book.value({ row: 1, col: 0 }).text, '0017');
    assert.equal(book.value({ row: 3, col: 2 }).text, 'Final');
    const preview = await openSheetPreview(file);
    const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 4, columns: 3, fullText: true });
    assert.deepEqual(window.cells, [[title, 'Store', ''], ['0017', 'A', ''], ['0042', 'B', ''], ['0061', long, 'Final']]);
  }
});

test('uses a confirmed quoted CSV separator and keeps its first field through download and reopen', async () => {
  const text = '"sep=;"\r\nOrder;Warehouse;Status\r\n0017;North pier;Ready\r\n0042;West dock;Stored';
  const utf16 = Buffer.from('\uFEFF' + text, 'utf16le');
  for (const content of [text, utf16, Buffer.from(utf16).swap16()]) {
    const file = named(content, 'dispatch.csv');
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [4, 3]);
    assert.equal(await book.save(), file);
    assert.equal(book.value({ row: 0, col: 0 }).text, 'sep=;');
    const result = await book.convert({ scope: 'range', range: 'A2:C4', format: 'jsonl', header: true });
    assert.deepEqual((await result.blob.text()).trimEnd().split('\n').map(JSON.parse), [
      { Order: '0017', Warehouse: 'North pier', Status: 'Ready' },
      { Order: '0042', Warehouse: 'West dock', Status: 'Stored' },
    ]);
    const range = { row: 0, column: 0, rows: 4, columns: 3 };
    const preview = await openSheetPreview(file);
    assert.deepEqual((await preview.previewWindow(0, range)).cells,
      [['sep=;', '', ''], ['Order', 'Warehouse', 'Status'], ['0017', 'North pier', 'Ready'], ['0042', 'West dock', 'Stored']]);
    book.edit({ row: 2, col: 2, text: 'Checked' });
    const copy = named(await book.save(), 'dispatch.edited.csv');
    const reopened = await Workbook.open(copy);
    assert.deepEqual([reopened.info.height, reopened.info.width], [4, 3]);
    assert.equal(reopened.book.value({ row: 0, col: 0 }).text, 'sep=;');
    assert.deepEqual((await (await openSheetPreview(copy)).previewWindow(0, range)).cells[2], ['0017', 'North pier', 'Checked']);
  }
});

test('saving an unrelated edit keeps a literal sep= and blank second cell as worksheet data', async () => {
  for (const separator of [',', ';', '\t']) {
    const source = '"SeP="' + separator + '\r\none' + separator + 'two\r\nthree' + separator + 'four';
    const { book, info } = await Workbook.open(named(source, 'orders.csv'));
    assert.equal(info.height, 3);
    book.edit({ row: 1, col: 1, text: 'updated' });
    const copy = named(await book.save(), 'edited.csv');
    const reopened = await Workbook.open(copy);
    assert.equal(reopened.info.height, 3);
    assert.equal(reopened.book.value({ row: 0, col: 0 }).text, 'SeP=');
    const preview = await openSheetPreview(copy);
    const range = { row: 0, column: 0, rows: 3, columns: 2 };
    assert.deepEqual((await preview.previewWindow(0, range)).cells, [['SeP=', ''], ['one', 'updated'], ['three', 'four']]);
  }
});

test('CSV range exports distinguish a literal sep= cell from a quoted separator and a nonempty second field', async () => {
  for (const [line, first, second] of [['sep=,', 'sep=', ''], ['"sep=,"', 'sep=,', ''], ['sep=,extra', 'sep=', 'extra']]) {
    const { book } = await Workbook.open(named('Key,Value\n' + line + '\none,two\nthree,four', 'orders.csv'));
    const { blob } = await book.convert({ scope: 'range', range: 'A2:B4', format: 'csv' });
    const copy = await Workbook.open(named(blob, 'selected.csv'));
    assert.equal(copy.info.height, 3);
    assert.equal(copy.book.value({ row: 0, col: 0 }).text, first);
    assert.equal(copy.book.value({ row: 0, col: 1 }).text, second);
  }
});

test('uses an unquoted Excel separator directive outside the worksheet data and preserves it in an edited copy', async () => {
  const text = 'sep=;\r\nDatum;Artikel;Preis\r\n02.12.2026;Kaffee;1.234,50\r\n03.12.2026;Tee;9,90';
  for (const encoding of ['utf-8', 'utf-16le', 'utf-16be']) {
    const data = Buffer.from('\uFEFF' + text, encoding === 'utf-8' ? 'utf8' : 'utf16le');
    const file = named(encoding === 'utf-16be' ? data.swap16() : data, 'waren.csv');
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [3, 3]);
    assert.equal(await book.save(), file);
    const range = { row: 0, column: 0, rows: 3, columns: 3 };
    assert.deepEqual((await (await openSheetPreview(file)).previewWindow(0, range)).cells, [
      ['Datum', 'Artikel', 'Preis'], ['02.12.2026', 'Kaffee', '1.234,50'], ['03.12.2026', 'Tee', '9,90'],
    ]);
    book.edit({ row: 1, col: 1, text: 'Kakao' });
    const copy = await book.save();
    assert.match(new TextDecoder(encoding).decode(await copy.arrayBuffer()), /^sep=;\r\nDatum;Artikel;Preis\r\n02\.12\.2026;Kakao;/u);
    const reopened = await Workbook.open(named(copy, file.name));
    assert.equal(reopened.book.value({ row: 1, col: 1 }).text, 'Kakao');
  }
  for (const literal of ['"sep=;"', 'sep=;continued']) {
    const bytes = new TextEncoder().encode(literal + '\nDatum;Artikel\n10;Kaffee\n11;Tee');
    assert.equal(worksheetCsvLayout(bytes.buffer, 'utf-8', bytes.length).contentOffset, 0);
  }
});

test('keeps a confirmed separator directive outside a CSV whose first logical record crosses the sample', async () => {
  const notes = 'Quoted "stock"; shelf\t2\r\n' + 'M'.repeat(22_000);
  const text = 'sep=;\r\n000041;"' + notes.replaceAll('"', '""') + '";' + 'A'.repeat(22_000) + ';' +
    'B'.repeat(22_000) + ';7,20\r\n000042;Inspection;North;Ready;1.234,50\r\n000043;Seal;West;Filed;9,90';
  for (const input of [text, Buffer.from('\uFEFF' + text, 'utf16le').swap16()]) {
    const file = named(input, 'warehouse.csv');
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [3, 5]);
    assert.equal(await book.save(), file);
    assert.ok(book.get(0, 1).raw === notes);
    const preview = await openSheetPreview(file);
    assert.deepEqual((await preview.previewWindow(0, { row: 0, column: 0, rows: 3, columns: 1 })).cells,
      [['000041'], ['000042'], ['000043']]);
    const selected = await book.convert({ scope: 'range', range: 'A2:E3', format: 'jsonl', header: false });
    assert.deepEqual((await selected.blob.text()).trimEnd().split('\n').map(JSON.parse), [
      ['000042', 'Inspection', 'North', 'Ready', '1.234,50'],
      ['000043', 'Seal', 'West', 'Filed', '9,90'],
    ]);
    book.edit({ row: 1, col: 3, text: 'Checked' });
    const saved = await book.save();
    const encoding = typeof input === 'string' ? 'utf-8' : 'utf-16be';
    assert.match(new TextDecoder(encoding).decode(await saved.arrayBuffer()), /^sep=;\r\n000041;/u);
    const reopened = await Workbook.open(named(saved, file.name));
    assert.equal(reopened.book.get(1, 3).raw, 'Checked');
  }
  const oneColumn = named('sep=;\r\n"' + '港'.repeat(22_000) + '; ordinary cell"\r\n"No outside delimiter;"', 'slips.csv');
  const { book, info } = await Workbook.open(oneColumn);
  assert.equal(info.height, 3);
  assert.equal(book.get(0, 0).raw, 'sep=');
});

test('reopens an edited CSV when its first logical record has known columns before the end of the preview', async () => {
  const file = named('sep=;\r\n000041;Draft;North;7,20\r\n000042;Inspect;East;1.234,50\r\n000043;Seal;West;9,90', 'dispatch.csv');
  const { book } = await Workbook.open(file);
  const note = '港'.repeat(700_000);
  const route = 'Quoted "dispatch"; route\r\n' + '橋'.repeat(700_000);
  book.edit({ row: 0, col: 1, text: note });
  book.edit({ row: 0, col: 2, text: route });
  const saved = named(await book.save(), file.name);
  assert.ok(saved.size > 4_065_536);
  const reopened = await Workbook.open(saved);
  assert.deepEqual([reopened.info.height, reopened.info.width], [3, 4]);
  assert.equal(reopened.book.get(0, 1).raw, note);
  assert.equal(reopened.book.get(0, 2).raw, route);
  const preview = await (await openSheetPreview(saved)).previewWindow(0, { row: 0, column: 0, rows: 3, columns: 1 });
  assert.equal(preview.totalRows, 3);
  assert.deepEqual(preview.cells, [['000041'], ['000042'], ['000043']]);
  const selected = await reopened.book.convert({ scope: 'range', range: 'A2:A3', format: 'jsonl', header: false });
  assert.equal(await selected.blob.text(), '["000042"]\n["000043"]\n');

  reopened.book.edit({ row: 2, col: 3, text: '8,88' });
  const edited = named(await reopened.book.save(), saved.name);
  assert.equal(await edited.slice(0, 10).text(), 'sep=;\r\n');
  const final = await Workbook.open(edited);
  assert.equal(final.book.get(1, 3).raw, '1.234,50');
  assert.equal(final.book.get(2, 3).raw, '8,88');
});

test('opens Excel Unicode Text by content and keeps non-tabular text outside the workbook reader', async () => {
  const text = '编号\t说明\r\n0017\t東京\r\n0042\t蔬菜\r\n';
  const data = Buffer.from('\uFEFF' + text, 'utf16le');
  const file = named(data, 'orders.txt');
  assert.equal(await workbookFileFormat(file), 'tsv');
  assert.equal(await workbookFileFormat(named(Buffer.from(data).swap16(), 'orders.txt')), 'tsv');
  for (const content of [text, Buffer.from('\uFEFFPlain text\r\nTwo lines', 'utf16le'),
    Buffer.from('\uFEFF{"n":\t1}\n{"n":\t2}\n', 'utf16le'), Buffer.from(text, 'utf16le')]) {
    assert.equal(await workbookFileFormat(named(content, 'orders.txt')), undefined);
  }
  const { book, info } = await Workbook.open(file);
  assert.deepEqual([info.format, info.textEncoding], ['tsv', 'utf-16le']);
  assert.equal(await book.save(), file);
  assert.equal(book.value({ row: 1, col: 0 }).text, '0017');
  const range = { row: 0, column: 0, rows: 3, columns: 2 };
  assert.deepEqual((await (await openSheetPreview(file)).previewWindow(0, range)).cells,
    [['编号', '说明'], ['0017', '東京'], ['0042', '蔬菜']]);
  book.edit({ row: 1, col: 1, text: '台北' });
  const copy = Buffer.from(await (await book.save()).arrayBuffer());
  assert.deepEqual(copy.subarray(0, 2), Buffer.from([0xff, 0xfe]));
  assert.equal(copy.toString('utf16le'), '\uFEFF' + text.replace('東京', '台北'));
});

test('opens and reopens Excel Unicode Text whose first record crosses the format sample', async () => {
  const word = 'Protocole\t"Nord"\r\n';
  const note = word + '工'.repeat(32_767 - word.length);
  const quote = (value) => '"' + value.replaceAll('"', '""') + '"';
  const content = [quote(note) + '\t000041', 'Inspect\t000042', 'Release\t000043'].join('\r\n') + '\r\n';
  for (const encoding of ['utf-16le', 'utf-16be']) {
    const bytes = Buffer.from('\uFEFF' + content, 'utf16le');
    if (encoding === 'utf-16be') bytes.swap16();
    const file = named(bytes, 'Gate inspections.txt');
    assert.equal(await workbookFileFormat(file), 'tsv');
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width, info.textEncoding], [3, 2, encoding]);
    assert.equal(book.get(0, 0).raw, note);
    assert.equal(await book.save(), file);
    const view = await (await openSheetPreview(file)).previewWindow(0, { row: 0, column: 1, rows: 3, columns: 1 });
    assert.deepEqual(view.cells, [['000041'], ['000042'], ['000043']]);
    const result = await book.convert({ format: 'jsonl', scope: 'range', range: 'B2:B3', header: false });
    assert.equal(await result.blob.text(), '["000042"]\n["000043"]\n');
    book.edit({ row: 2, col: 0, text: 'Approved' });
    const saved = await book.save();
    const copy = named(saved, file.name);
    const reopened = await Workbook.open(copy);
    assert.equal(reopened.info.textEncoding, encoding);
    assert.equal(reopened.book.get(2, 0).raw, 'Approved');
    assert.equal(reopened.book.get(0, 0).raw, note);
    assert.equal(reopened.book.get(2, 1).raw, '000043');
    book.moveHistory(false);
    assert.equal(await book.save(), file);
  }
});

test('keeps long Unicode prose and JSON lines outside Unicode Text workbook intake', async () => {
  const lines = [
    '"' + '工'.repeat(33_000) + '\tquoted only"\r\nAn ordinary line\r\n',
    ' '.repeat(33_000) + '{\n\t"sample": 410\n}\n',
    ' '.repeat(33_000) + '42\t\r\n43\t\r\n',
  ];
  for (const text of lines) {
    const file = named(Buffer.from('\uFEFF' + text, 'utf16le'), 'Station notes.txt');
    assert.equal(await workbookFileFormat(file), undefined);
  }
});

test('keeps short quoted CSV notes together when punctuation in the heading suggests the wrong separator', async () => {
  const note = 'North "A"\r\nSouth 🧪';
  const mixed = 'North, East\nSouth, West';
  for (const [text, expected] of [
    ['Notes; station; bay,Count\r\n2,"North ""A""\r\nSouth 🧪"\r\n', [['Notes; station; bay', 'Count'], ['2', note]]],
    ['Count, site, floor;Note\r\n2;"' + mixed + '"', [['Count, site, floor', 'Note'], ['2', mixed]]],
    ['Site, floor, bay;Count\r\n"North\rSouth";2\r\n', [['Site, floor, bay', 'Count'], ['North\rSouth', '2']]],
    ['Site,a\tb\tc,"North; East\rSouth; West"\r\n17,"a,b,c","North; East\rSouth; West"\r\n',
      [['Site', 'a\tb\tc', 'North; East\rSouth; West'], ['17', 'a,b,c', 'North; East\rSouth; West']]],
  ]) {
    const input = named('\uFEFF' + text, 'stations.csv');
    const { book, info } = await Workbook.open(input);
    assert.deepEqual([info.height, info.width], [expected.length, expected[0].length]);
    const preview = await openSheetPreview(input);
    const range = { row: 0, column: 0, rows: 3, columns: 3, fullText: true };
    assert.deepEqual((await preview.previewWindow(0, range)).cells, expected);
    assert.equal(await book.save(), input);
    const { blob } = await book.convert({ scope: 'sheet', format: 'xlsx' });
    const copy = await openSheetPreview(named(blob));
    assert.deepEqual((await copy.previewWindow(0, range)).cells, expected);
  }
});

test('keeps a single quoted CSV record intact despite competing punctuation in another cell', async () => {
  const tail = 'Z'.repeat(65_536);
  for (const [text, separator, rows] of [
    ['"A,B",a;b;c\r\n', ',', [['A,B', 'a;b;c']]],
    ['a;b;c,"A,B"', ',', [['a;b;c', 'A,B']]],
    ['"A;B";a,b,c', ';', [['A;B', 'a,b,c']]],
    ['"A\tB"\ta,b,c', '\t', [['A\tB', 'a,b,c']]],
    ['"A, ""B""\nC",a;b;c\r\n"D,E",' + tail, ',', [['A, "B"\nC', 'a;b;c'], ['D,E', tail]]],
  ]) {
    assert.equal(quotedRecordDelimiter(text), separator);
    const input = named(text, 'record.csv');
    const { book, info } = await Workbook.open(input);
    assert.deepEqual([info.height, info.width], [rows.length, 2]);
    const preview = await openSheetPreview(input);
    const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 3, columns: 4, fullText: true });
    assert.deepEqual(window.cells, rows);
    assert.equal(book.value({ row: 0, col: 1 }).text, rows[0][1]);
  }
  assert.equal(quotedRecordDelimiter('"A,B",a;b;c', false), undefined);
  assert.equal(quotedRecordDelimiter('"A,B",a;b;"unfinished'), undefined);
  assert.equal(quotedRecordDelimiter('ID\tAlbany,"NY",Boston,"MA"'), undefined);
});

test('preserves literal quotes in tabular text when punctuation also forms a regular grid', async () => {
  for (const mark of [',', ';']) {
    const header = 'ID\tCode\tCity' + mark + 'State\n';
    const rows = '01\tUS\tAlbany' + mark + 'NY\n';
    const quoted = '02\tUS\tBoston' + mark + '"MA"';
    for (const content of [header + rows + quoted, header + rows.repeat(7) + quoted + '\n03\tCA\tToronto']) {
      const { book, info } = await Workbook.open(named(content, 'locations.csv'));
      assert.equal(info.width, 3);
      assert.equal(book.value({ row: content.includes('Toronto') ? 8 : 2, col: 2 }).text, 'Boston' + mark + '"MA"');
    }
  }
  // A quote beyond the first eight records cannot outweigh a later inconsistent row.
  assert.equal(quotedRecordDelimiter('ID,City\n' + '01,Albany\n'.repeat(7) + '02,"Boston"\n03'), undefined);
  assert.equal(quotedRecordDelimiter('ID,City\n' + '01,Albany\n'.repeat(7) + '02,"Boston"'), ',');
  assert.equal(quotedRecordDelimiter('ID,"North\tSouth"\n02,"East\tWest"'), ',');
});

test('uses complete quoted CSV records before a truncated multiline note in a 64 KiB sample', async () => {
  const heading = 'Category, group, city;Note';
  const long = 'First\r\n' + 'x'.repeat(65_536) + ' end';
  const content = heading + '\r\n0017;"North, East\r\nSouth, West"\r\n0023;"' + long + '"';
  assert.equal(quotedRecordDelimiter(content), ';');
  assert.equal(quotedRecordDelimiter(content.slice(0, 65_536), false), ';');
  assert.equal(quotedRecordDelimiter('Site;Note\r\n1;North\r\n2;"partial', false), undefined);
  assert.equal(quotedRecordDelimiter('Site;Note\r\n1;"North"\r\n2;"missing end'), undefined);
  assert.equal(quotedRecordDelimiter('\uFEFF"Item, city"\tNote\r1\t"North\rSouth"'), '\t');
  assert.equal(quotedRecordDelimiter('Site;Note\n1;"North";"East",dock'), undefined);
  const input = named(content, 'notes.csv');
  const { book, info } = await Workbook.open(input);
  assert.deepEqual([info.height, info.width], [3, 2]);
  assert.equal(book.value({ row: 2, col: 1 }).text, long);
  const preview = await openSheetPreview(input);
  const range = { row: 0, column: 0, rows: 3, columns: 2, fullText: true };
  const window = await preview.previewWindow(0, range);
  assert.deepEqual([window.totalRows, window.totalColumns], [3, 2]);
  assert.deepEqual(window.cells[1], ['0017', 'North, East\r\nSouth, West']);
});

test('finishes a quoted CSV record before choosing competing punctuation at the sample boundary', async () => {
  const note = 'A "quoted" stop\r\n' + '港'.repeat(22_000) + ', east';
  const place = 'City; district; dock ' + 'A'.repeat(11_000);
  const line = place + ',"' + note.replaceAll('"', '""') + '"\r\nSouth,Open\r\n';
  const wide = Buffer.from('\uFEFF' + line, 'utf16le');
  const expected = [[place, note], ['South', 'Open']];
  for (const data of [line, wide, Buffer.from(wide).swap16()]) {
    const source = named(data, 'shipping.csv');
    const { book, info } = await Workbook.open(source);
    assert.deepEqual([info.height, info.width], [2, 2]);
    assert.equal(book.value({ row: 0, col: 1 }).text, note);
    const preview = await openSheetPreview(source);
    const range = { row: 0, column: 0, rows: 3, columns: 3, fullText: true };
    assert.deepEqual((await preview.previewWindow(0, range)).cells, expected);
    const { blob } = await book.convert({ format: 'xlsx', scope: 'sheet' });
    const saved = await openSheetPreview(named(blob));
    assert.deepEqual((await saved.previewWindow(0, range)).cells, expected);
  }
});

test('does not infer tab columns from lines inside a clipped CSV quote', async () => {
  const note = 'Office\tNumber\r\nChair\t51\r\nDesk\t16\r\n' + '港'.repeat(22_000);
  const file = new File(['Area;Block;Zone,"' + note + '"\r\nB,ok\r\n'], 'office.csv');
  const { book, info } = await Workbook.open(file);
  assert.deepEqual([info.height, info.width], [2, 2]);
  assert.equal(book.value({ row: 0, col: 1 }).text, note);
  const preview = await openSheetPreview(file);
  const range = { row: 0, column: 0, rows: 4, columns: 4, fullText: true };
  assert.deepEqual((await preview.previewWindow(0, range)).cells, [['Area;Block;Zone', note], ['B', 'ok']]);
});

test('checks a clipped quote after several equally plausible CSV rows', async () => {
  const rows = [['A,B,C', 'Label 0'], ['A,B,C', 'Label 1'], ['W,E,N', 'X'.repeat(65_536) + '\r\nDelivery'], ['X', 'Y']];
  const text = 'A,B,C;Label 0\r\nA,B,C;Label 1\r\nW,E,N;"' + rows[2][1] + '"\r\nX;Y\r\n';
  const file = new File([text], 'deliveries.csv');
  const { book, info } = await Workbook.open(file);
  assert.deepEqual([info.height, info.width], [4, 2]);
  assert.equal(book.value({ row: 2, col: 1 }).text, rows[2][1]);
  const preview = await openSheetPreview(file);
  const range = { row: 0, column: 0, rows: 4, columns: 4, fullText: true };
  assert.deepEqual((await preview.previewWindow(0, range)).cells, rows);
});

test('compares complete CSV rows when an unquoted field crosses the preview boundary', async () => {
  const long = 'X'.repeat(65_536);
  for (const separator of [',', ';', '\t']) {
    const other = separator === ',' ? ';' : ',';
    const label = ['Area', 'Block', 'Zone'].join(other);
    for (const rows of [
      [['ID', long + label], ['1', 'dock'], ['2', 'yard']],
      [[label, 'Note'], ['1', long], ['2', 'yard']],
      [[label, 'Note'], ['1', 'dock'], [long, 'yard']],
    ]) {
      const text = rows.map(row => row.join(separator)).join('\r\n');
      const source = new File([text], 'shipping.csv');
      const { book, info } = await Workbook.open(source);
      assert.deepEqual([info.height, info.width], [3, 2]);
      const preview = await openSheetPreview(source);
      const range = { row: 0, column: 0, rows: 3, columns: 3, fullText: true };
      assert.deepEqual((await preview.previewWindow(0, range)).cells, rows);
      assert.equal(book.value({ row: 2, col: 1 }).text, 'yard');
    }
  }
});

test('keeps plausible, ambiguous and incomplete CSV separator guesses', () => {
  const detect = (text, unread = 0) => {
    const bytes = new TextEncoder().encode(text);
    return worksheetCsvSeparator(bytes.buffer, 'utf-8', bytes.length + unread);
  };
  const source = 'Part, supplier, depot;Store\n0017;A\n0042;B';
  assert.equal(detect(source), ';');
  assert.equal(detect(source, 1), ',');
  assert.equal(detect('Part, supplier, depot;Store\tShelf\n0017;A\tW\n0042;B\tE'), ',');
  assert.equal(detect('Order,Zone,Ticket;slot\n0017,Hill,Gate;1\n0032,East;2\n0053,West,Gate;3'), ',');
  assert.equal(detect('Route; note,Code,Parcel\nNorth; quay,0017\nWest; pier,0099\nSouth; basin,0042'), ',');
  assert.equal(detect('Name, city, country;Count\n2;"North\nSouth"', 1), ',');
  assert.equal(detect('Name, city, country;Count\n2;North\nSouth\n'), ',');
  assert.equal(detect('Name, city, country;Count\n2,"fault"extra;North\n'), ',');
  assert.equal(detect('Name, city, country;Count\n2;"North, East, Dock\nSouth, West, Bay"\n'), ';');
  assert.equal(detect('Name, city, country;Count\n2;"North";"East",dock\n'), ',');
  const declared = '"sep=;"\nOrder;Qty\n0017;4';
  assert.equal(detect(declared), ';');
  assert.equal(detect(declared, 1), ',');
  assert.equal(detect('\n' + declared), ',');
  assert.equal(detect('"sep=;"\nOrder,Qty\n0017,4'), ',');
  assert.equal(detect('"sep=;"\nOrder,Warehouse;Qty\n0017,West;4'), ',');
  assert.equal(detect('"sep=\t"\nOrder\tQty\n0017\t4'), '\t');
});

test('opens long first CSV fields without losing later columns in the worksheet or TSV', async () => {
  const first = 'M'.repeat(65_536);
  const ragged = `${first};000041\nInspection;000042;Open\nReady\n`;
  const mixed = 'M'.repeat(65_534) + '"Inspection";\t,\r\nA second line';
  const quoted = '"' + mixed.replaceAll('"', '""') + '"';
  const rows = [[mixed, '000041'], ['Inspection', '000042'], ['Ready', '000043']];
  const content = `${quoted};000041\r\nInspection;000042\r\nReady;000043\r\n`;
  const utf16 = Buffer.from('\uFEFF' + content, 'utf16le');
  const cases = [
    ['plain', `${first};000041\nInspection;000042\nReady;000043\n`,
      [[first, '000041'], ['Inspection', '000042'], ['Ready', '000043']]],
    ['quoted', content, rows],
    ['UTF-16 LE', utf16, rows],
    ['UTF-16 BE', Buffer.from(utf16).swap16(), rows],
    ['legacy encoding', Buffer.concat([Buffer.from(`${first};000041\n`), Buffer.from([0xc4, 0xe3]),
      Buffer.from(';000042\nReady;000043\n')]), [[first, '000041'], ['你', '000042'], ['Ready', '000043']]],
    ['comma', `${quoted},000041\r\nInspection,000042\r\nReady,000043\r\n`, rows],
    ['tab', `${quoted}\t000041\r\nInspection\t000042\r\nReady\t000043\r\n`, rows],
    ['ragged', ragged, [[first, '000041', ''], ['Inspection', '000042', 'Open'], ['Ready', '', '']]],
    ['single column', `${quoted}\r\nInspection\r\nReady\r\n`, [[mixed], ['Inspection'], ['Ready']]],
  ];
  for (const [name, input, expected] of cases) {
    const file = named(input, name + '.csv');
    const [height, width] = [expected.length, expected[0].length];
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [height, width], name);
    assert.ok(book.value({ row: 0, col: 0 }).text === expected[0][0], name);
    assert.deepEqual([1, 2].map((row) => expected[row].map((_, col) => book.value({ row, col }).text)), expected.slice(1), name);
    assert.equal(await book.save(), file, name);
    const preview = await openSheetPreview(file);
    const window = await preview.previewWindow(0, { row: 0, column: 0, rows: height, columns: width, fullText: true });
    assert.deepEqual([window.totalRows, window.totalColumns], [height, width], name);
    assert.ok(window.cells[0][0] === expected[0][0], name);
    assert.deepEqual(window.cells.slice(1), expected.slice(1), name);
    const exported = await book.convert({ format: 'tsv', scope: 'sheet', header: false });
    const { book: reopened, info: dimensions } = await Workbook.open(named(exported.blob, 'dispatch.tsv'));
    assert.deepEqual([dimensions.height, dimensions.width], [height, width], name);
    for (const [row, values] of expected.entries()) {
      assert.ok(values.every((value, col) => reopened.value({ row, col }).text === value), name);
    }
    if (name === 'plain') assert.ok(await exported.blob.text() === `${first}\t000041\r\nInspection\t000042\r\nReady\t000043\r\n`);
  }
});

test('converts a TSV table to CSV and reopens its literal semicolons in their own cell', async () => {
  const { book } = await Workbook.open(named('Cedar; Pine; Birch\tPark\nOak\tGarden\n', 'trees.tsv'));
  const unchanged = await book.convert({ format: 'tsv', scope: 'sheet' });
  assert.equal(await unchanged.blob.text(), 'Cedar; Pine; Birch\tPark\r\nOak\tGarden\r\n');
  const csv = await book.convert({ format: 'csv', scope: 'sheet' });
  assert.equal(await csv.blob.text(), '"Cedar; Pine; Birch",Park\r\nOak,Garden\r\n');
  const reopened = await Workbook.open(named(csv.blob, csv.name));
  assert.equal(reopened.info.width, 2);
  assert.equal(reopened.book.value({ row: 0, col: 0 }).text, 'Cedar; Pine; Birch');
  assert.equal(reopened.book.value({ row: 0, col: 1 }).text, 'Park');
});

test('streams a worksheet window, retrieves only needed shared strings, and reports distant cells', async () => {
  const longCell = '付款记录及复核签收，'.repeat(65) + '最后一笔';
  const range = { row: 850006, column: 9, rows: 16, columns: 10 };
  const { blob } = await makeExcel({ rows: [[string('First')]], width: 1 });
  const parts = await entries(blob);
  parts.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c></row>' +
    '<row r="850007"><c r="J850007" t="s"><v>1</v></c><c r="K850007"><v>42</v></c><c r="L850007" t="s"><v>2</v></c></row></sheetData></worksheet>');
  parts.set('xl/sharedStrings.xml', '<sst><si><t>Unneeded</t></si><si><r><t>后段</t></r><r><t>内容</t></r></si><si><t>' + longCell + '</t></si></sst>');
  parts.set('xl/_rels/workbook.xml.rels', parts.get('xl/_rels/workbook.xml.rels')
    .replace('</Relationships>', '<Relationship Id="rIdStrings" Type="urn:rel/sharedStrings" Target="sharedStrings.xml"/></Relationships>'));
  const book = await openSheetPreview(named(await zip(parts)));
  const preview = await book.previewWindow(0, range);
  assert.deepEqual(preview, { row: 850006, column: 9, totalRows: 850007, totalColumns: 12, cells: [['后段内容', '42', longCell.slice(0, 512)]] });
  assert.deepEqual((await book.previewWindow(0, { ...range, fullText: true })).cells, [['后段内容', '42', longCell]]);
  const csv = await openSheetPreview(named('\ufeffName,Amount,Note\r\n"Something, Inc.",0042,"' + longCell + '\n多行"\r\n', 'purchases.csv'));
  const csvRange = { row: 1, column: 0, rows: 4, columns: 3 };
  assert.deepEqual((await csv.previewWindow(0, csvRange)).cells, [['Something, Inc.', '0042', longCell.slice(0, 512)]]);
  assert.deepEqual((await csv.previewWindow(0, { ...csvRange, fullText: true })).cells, [['Something, Inc.', '0042', longCell + '\n多行']]);
});

test('decodes Excel escape sequences inside each rich text element before joining runs', async () => {
  const { blob } = await makeExcel({ rows: [['Inline', 'Shared'].map(string)], width: 2 });
  const parts = await entries(blob);
  const literal = '<r><t>Unit _x00</t></r><r><rPr><b/></rPr><t>41_</t></r><rPh sb="0" eb="4"><t>Guide</t></rPh>';
  const escaped = '<r><t>Actual _x<![CDATA[000D_]]></t></r><r><t xml:space="preserve"> control</t></r>';
  const worksheet = 'xl/worksheets/sheet1.xml';
  const rows = [literal, escaped].map((value, index) => {
    const row = index + 2;
    return `<row r="${row}"><c r="A${row}" t="inlineStr"><is>${value}</is></c><c r="B${row}" t="s"><v>${index}</v></c></row>`;
  }).join('');
  parts.set(worksheet, parts.get(worksheet).replace('</sheetData>', rows + '</sheetData>'));
  parts.set('xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<si>' + literal + '</si><si>' + escaped + '</si></sst>');
  const relationships = 'xl/_rels/workbook.xml.rels';
  parts.set(relationships, parts.get(relationships).replace('</Relationships>',
    '<Relationship Id="sharedStrings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" ' +
    'Target="sharedStrings.xml"/></Relationships>'));
  parts.set('[Content_Types].xml', parts.get('[Content_Types].xml').replace('</Types>',
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'));
  const file = named(await zip(parts));
  const expected = [['Unit _x0041_', 'Unit _x0041_'], ['Actual \r control', 'Actual \r control']];
  const { book } = await Workbook.open(file);
  assert.deepEqual(expected.map((_, index) => [book.get(index + 1, 0).raw, book.get(index + 1, 1).raw]), expected);
  const preview = await openSheetPreview(file);
  assert.deepEqual((await preview.previewWindow(0, { row: 1, column: 0, rows: 2, columns: 2 })).cells, expected);
  const result = await book.convert({ format: 'jsonl', scope: 'range', range: 'A2:B3' });
  assert.deepEqual((await result.blob.text()).trimEnd().split('\n').map((line) => JSON.parse(line)), expected);
  assert.equal(await book.save(), file);
});

test('preserves indexed empty shared strings and keeps missing indexes blank in worksheet exports', async () => {
  const { blob } = await makeExcel({ rows: [['Part', 'Location', 'Note', 'Zone', 'Dangling', 'Literal'].map(string)], width: 6 });
  const parts = await entries(blob);
  const sheet = 'xl/worksheets/sheet1.xml';
  parts.set(sheet, parts.get(sheet).replace('</sheetData>', '<row r="2"><c r="A2" t="s"><v>0</v></c>' +
    '<c r="B2" t="s"/><c r="C2" t="s"><v/></c><c r="D2" t="s"><v> \t </v></c>' +
    '<c r="E2" t="s"><v>9</v></c><c r="F2" t="s"><v>1</v></c></row>' +
    '<row r="3"><c r="A3" t="s"><v>1e0</v></c><c r="C3" t="s"><v>0x1</v></c></row>' +
    '<row r="4"><c r="B4" t="s"><v>1</v></c></row><row r="5"><c r="F5" s="3"/></row></sheetData>'));
  parts.set('xl/sharedStrings.xml', '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>0017</t></si><si><t/></si></sst>');
  const relationships = 'xl/_rels/workbook.xml.rels';
  parts.set(relationships, parts.get(relationships).replace('</Relationships>',
    '<Relationship Id="sharedStrings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" ' +
    'Target="sharedStrings.xml"/></Relationships>'));
  parts.set('[Content_Types].xml', parts.get('[Content_Types].xml').replace('</Types>',
    '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'));
  const source = named(await zip(parts));
  const { book, info } = await Workbook.open(source);
  assert.deepEqual([info.height, info.width], [4, 6]);
  const row = book.readTable({ range: 'A2:F2', detailed: true, header: false }).rows[0].cells;
  assert.deepEqual(row.map((cell) => cell && [cell.type, cell.raw]), [['s', '0017'], null, null, null, null, ['s', '']]);
  const jsonl = await book.convert({ format: 'jsonl', scope: 'range', range: 'A2:F4' });
  assert.deepEqual((await jsonl.blob.text()).trimEnd().split('\n').map((line) => JSON.parse(line)), [
    ['0017', null, null, null, null, ''], [null, null, null, null, null, null], [null, '', null, null, null, null],
  ]);
  const { blob: table } = await book.convert({ format: 'xlsx', scope: 'sheet' });
  const { book: reopened } = await Workbook.open(named(table));
  assert.deepEqual(reopened.readTable({ range: 'A2:F2', detailed: true, header: false }).rows[0].cells, row);
  assert.equal(reopened.get(3, 1)?.raw, '');
  const { blob: csv } = await book.convert({ format: 'csv', scope: 'range', range: 'A1:D2' });
  assert.equal(await csv.text(), 'Part,Location,Note,Zone\r\n0017,,,\r\n');
  const preview = await openSheetPreview(source);
  assert.deepEqual((await preview.previewWindow(0, { row: 0, column: 0, rows: 2, columns: 4 })).cells[1], ['0017', '', '', '']);
});

test('preserves ISO date and time types in XLSX table copies without coercing text', async () => {
  const dates = ['2027-01-08', '06:40:24.125', '2027-01-08T06:40:24.125'];
  const { blob } = await makeExcel({ width: 4, rows: [
    ['Date', 'Time', 'Timestamp', 'Literal'].map(string),
    [...dates.map((raw) => ({ type: 'd', raw })), string(dates[2])],
  ] });
  const { book } = await Workbook.open(named(blob));
  const output = await book.convert({ format: 'xlsx', scope: 'sheet' });
  const parts = await entries(output.blob);
  const sheet = parts.get('xl/worksheets/sheet1.xml');
  const expectedDates = dates.map((date, index) => '<c r="' + address(1, index) + '" t="d"><v>' + date + '</v></c>').join('');
  assert.ok(sheet.includes(expectedDates), sheet);
  assert.ok(sheet.includes('<c r="D2" t="inlineStr"><is><t xml:space="preserve">' + dates[2] + '</t></is></c>'));
  const csv = await book.convert({ format: 'csv', scope: 'range', range: 'A2:D2' });
  assert.equal(await csv.blob.text(), [...dates, dates[2]].join(',') + '\r\n');
});

test('uses the current Excel value types for paste and quick edit, including after undo and reopen', async () => {
  const { blob } = await makeExcel({ width: 3, rows: [[{ type: 'n', raw: '4' }, string('Code'), { type: 'b', raw: '0' }]] });
  const { book } = await Workbook.open(named(blob));
  const values = (source) => [0, 1, 2].map((col) => source.get(0, col));
  const initial = values(book);
  book.edit({ row: 0, col: 0, type: 's', text: 'Reference' });
  book.edit({ row: 0, col: 1, type: 'n', text: '14' });
  book.edit({ row: 0, col: 2, type: 's', text: 'Label' });
  const converted = values(book);
  const { book: reopened } = await Workbook.open(named(await book.save()));
  const paste = { row: 0, col: 0, text: '20.75\t25.5\tTRUE' };
  for (const current of [book, reopened]) {
    current.paste(paste);
    assert.deepEqual(values(current), [string('20.75'), { type: 'n', raw: '25.5' }, string('TRUE')]);
    current.moveHistory(false);
    assert.deepEqual(values(current), converted);
    current.edit({ row: 0, col: 0, type: 'auto', text: '2028-02-29' });
    assert.equal(current.value({ row: 0, col: 0 }).isoDate, undefined);
    current.edit({ row: 0, col: 1, type: 'auto', text: '7.5' });
    assert.deepEqual(current.get(0, 1), { type: 'n', raw: '7.5' });
  }
  while (book.info().canUndo) book.moveHistory(false);
  assert.deepEqual(values(book), initial);
  book.paste(paste);
  assert.deepEqual(values(book), [{ type: 'n', raw: '20.75' }, string('25.5'), { type: 'b', raw: '1' }]);
});

test('keeps ISO calendar types through automatic edits, paste and deliberate text conversion', async () => {
  const original = ['2027-01-08', '06:40:24.125', '2027-01-08T06:40:24.1250001'];
  const updated = ['2028-02-29', '16:20:30.750', '2028-02-29T16:20:30.750'];
  const path = 'xl/worksheets/sheet1.xml';
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Inventory', width: 5, layout: {}, rows: [
    ['Date', 'Time', 'Timestamp', 'Literal', 'New date'].map(string),
    [...original.map((raw) => ({ type: 'd', raw })), string(original[0])],
  ] }] });
  const parts = await entries(blob);
  parts.set(path, parts.get(path).replace('</row></sheetData>', '<c r="F2"><f>1+1</f><v>2</v></c></row></sheetData>'));
  const source = named(await zip(parts));
  const { book } = await Workbook.open(source);
  const edit = (col, text, type = 'auto') => book.edit({ row: 1, col, text, type });
  edit(0, original[0]);
  edit(2, original[2]);
  edit(2, original[2], 'd');
  assert.equal(await book.save(), source);
  assert.equal(book.value({ row: 1, col: 5 }).text, '2');

  edit(0, updated[0]);
  book.paste({ row: 1, col: 1, text: [...updated.slice(1), updated[0], updated[0]].join('\t') });
  const saved = await book.save();
  const native = (await entries(saved)).get(path);
  assert.ok(native.includes(`<c r="A2" s="1" t="d"><v>${updated[0]}</v></c>`), native);
  assert.ok(native.includes('<c r="F2"><f>1+1</f></c>'));
  const table = await book.convert({ format: 'xlsx', scope: 'range', range: 'A2:E2' });
  const tableXml = (await entries(table.blob)).get(path);
  for (const [col, raw] of [...updated, updated[0], updated[0]].entries()) {
    const cell = `<c r="${address(0, col)}"`;
    assert.ok(tableXml.includes(col === 3 ? `${cell} t="inlineStr"><is><t xml:space="preserve">${raw}` :
      `${cell} t="d"><v>${raw}</v></c>`), tableXml);
  }

  const reopenedSource = named(saved);
  const { book: reopened } = await Workbook.open(reopenedSource);
  assert.equal(reopened.value({ row: 1, col: 1 }).isoDate, true);
  assert.throws(() => reopened.edit({ row: 1, col: 1, text: '24:59:00', type: 'd' }), { issue: 'sheet-date-time' });
  reopened.edit({ row: 1, col: 1, text: updated[1], type: 'd' });
  assert.equal(await reopened.save(), reopenedSource);

  assert.equal(book.replace({ find: updated[0], replacement: 'Reviewed', col: null }).count, 1);
  assert.deepEqual([0, 2, 3, 4].map((col) => book.value({ row: 1, col }).text),
    [updated[0], updated[2], 'Reviewed', updated[0]]);
  book.moveHistory(false);

  for (const col of [0, 4]) {
    edit(col, updated[0], 's');
    assert.equal(book.value({ row: 1, col }).isoDate, undefined);
    const explicit = (await entries(await book.save())).get(path);
    assert.match(explicit, new RegExp(`<c r="${address(1, col)}"[^>]* t="inlineStr"><is><t xml:space="preserve">${updated[0]}`));
    edit(col, '2028-03-01');
    assert.equal(book.value({ row: 1, col }).isoDate, undefined);
  }
  const textCopy = (await entries(await book.save())).get(path);
  for (const col of [0, 4]) assert.match(textCopy, new RegExp(`<c r="${address(1, col)}"[^>]* t="inlineStr"><is><t xml:space="preserve">2028-03-01`));
});

test('reads scoped print names and manual worksheet breaks with disjoint full-text delivery cells', async () => {
  const title = "Orchard, L'Abbaye";
  const ref = "'Orchard, L''Abbaye'!";
  const long = '保存的标题先于实际数据。'.repeat(50);
  const { blob } = await makeExcel({ sheetName: title, rows: [[string('First')]], width: 1 });
  const parts = await entries(blob);
  parts.set('xl/workbook.xml', parts.get('xl/workbook.xml')
    .replace('<sheets>', '<sheets><sheet name="Chart" sheetId="4" r:id="rIdChart"/>')
    .replace('</workbook>', '<definedNames>' +
      '<definedName name="_xlnm.Print_Area" localSheetId="0">Chart!$A$1:$A$1</definedName>' +
      `<definedName name="_xlnm.Print_Area" localSheetId="1">${ref}$F$10:$H$12,${ref}$F$90:$H$90</definedName>` +
      `<definedName name="_xlnm.Print_Titles" localSheetId="1">${ref}$2:$3,${ref}$B:$C</definedName>` +
      '</definedNames></workbook>'));
  parts.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="2">' +
    `<c r="B2" t="inlineStr"><is><t>${long}</t></is></c></row><row r="10"><c r="F10"><v>13</v></c></row>` +
    '</sheetData><rowBreaks><brk id="10" min="5" max="7" man="true"/><brk id="11" min="5" max="7"/></rowBreaks>' +
    '<colBreaks><brk id="6" min="9" max="11" man="1"/></colBreaks></worksheet>');
  const book = await openSheetPreview(named(await zip(parts)));
  const range = { row: 0, column: 0, rows: 8, columns: 8 };
  assert.equal((await book.previewWindow(0, range)).printLayout, undefined);
  const { printLayout } = await book.previewWindow(0, { ...range, includePrintLayout: true });
  assert.deepEqual(printLayout, {
    areas: [{ top: 9, bottom: 11, left: 5, right: 7 }, { top: 89, bottom: 89, left: 5, right: 7 }],
    titles: { rows: { first: 1, last: 2 }, columns: { first: 1, last: 2 } },
    breaks: { rows: [{ position: 10, first: 5, last: 7 }], columns: [{ position: 6, first: 9, last: 11 }] }, issues: [],
  });
  const columns = [{ first: 1, last: 2 }, { first: 5, last: 7 }];
  const grids = [
    { rows: [{ first: 1, last: 2 }, { first: 9, last: 11 }], columns },
    { rows: [{ first: 89, last: 89 }], columns },
  ];
  validatePrintGrids(grids);
  const [first, blank] = await book.previewPrintRanges(0, grids);
  assert.deepEqual(first.cells[0], [long, '', '', '', '']);
  assert.deepEqual(first.cells[2], ['', '', '13', '', '']);
  assert.deepEqual(blank.cells, [['', '', '', '', '']]);
  assert.throws(() => validatePrintGrids([{ rows: [{ first: 0, last: 1_048_575 }], columns }]), /1\.5 million/);
  assert.deepEqual(worksheetPrintLayout(title, { areas: '[Remote.xlsx]One!A1:C6', titles: 'OFFSET($A$1,1,2,3,4)' }, { rows: [], columns: [] }),
    { areas: [], titles: {}, breaks: { rows: [], columns: [] }, issues: ['areas', 'titles'] });
});

test('accepts equivalent legacy Calc print names and rejects conflicts and nonliteral definitions', () => {
  const sheet = "Tests, O'Brien", name = "'Tests, O''Brien'!";
  const area = { Sheet: 1, Name: '_xlnm.Print_Area', Ref: name + '$C$3:$F$6' };
  const columns = name + '$A$1:$B$65536', rows = name + '$1:$2';
  const titles = { Sheet: 1, Name: '_xlnm.Print_Titles', Ref: '(' + columns + ',' + rows + ')' };
  const breaks = { rows: [], columns: [] };
  const read = extra => legacyPrintLayout(sheet, 1, [area, titles, ...extra], breaks);
  assert.deepEqual(read([area, titles, { ...titles, Sheet: 0, Ref: 'Cover!$1:$3' }, { ...titles, Ref: rows + ',' + columns }]), {
    areas: [{ top: 2, bottom: 5, left: 2, right: 5 }],
    titles: { rows: { first: 0, last: 1 }, columns: { first: 0, last: 1 } }, breaks, issues: [],
  });
  assert.deepEqual(read([{ ...titles, Ref: name + '$1:$3' }, titles]).issues, ['titles']);
  assert.deepEqual(read([{ ...area, Ref: name + '$C$3:$F$7' }]).issues, ['areas']);
  for (const Ref of ['(Cover!$1:$2)', 'OFFSET(A1,1,0)', '(' + rows + ')+(' + columns + ')']) {
    assert.deepEqual(legacyPrintLayout(sheet, 1, [{ ...titles, Ref }], breaks).issues, ['titles']);
  }
});

test('keeps hidden and very hidden tabs out of the default worksheet selection across Excel generations', async () => {
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  const names = ['Internal', 'Public', 'Archive'];
  for (const name of names) utils.book_append_sheet(workbook, utils.aoa_to_sheet([[name]]), name);
  workbook.Workbook = { Sheets: [1, 0, 2].map((Hidden) => ({ Hidden })) };
  for (const bookType of ['xlsx', 'biff8', 'biff5']) {
    const bytes = write(workbook, { type: 'buffer', bookType });
    const book = await openSheetPreview(named(bytes, bookType === 'xlsx' ? 'tabs.xlsx' : 'tabs.xls'));
    assert.deepEqual(book.sheets.map(({ name, hidden }) => [name, hidden]),
      [['Internal', true], ['Public', false], ['Archive', true]], bookType);
    // A user can still explicitly choose any tab by its original index.
    for (const [index, name] of names.entries()) {
      const page = await book.previewWindow(index, { row: 0, column: 0, rows: 1, columns: 1 });
      assert.equal(page.cells[0][0], name);
    }
  }
});

test('projects hidden BIFF8 rows and columns onto selected and disjoint slide ranges without requiring styled slides', async () => {
  const { CFB, utils, write } = await import('xlsx');
  const { biffWorkbookDirectory, biffWorksheetRecords } = await import('../src/spreadsheet/biff-workbook.js');
  const sheet = utils.aoa_to_sheet(Array.from({ length: 6 }, (_, row) => Array.from({ length: 6 }, (_, col) => address(row, col))));
  sheet['!cols'] = [{ width: 11, level: 1 }, { hidden: true }, { width: 15 }, { hidden: true }];
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, 'Orders');
  const bytes = write(workbook, { bookType: 'biff8', type: 'buffer' });
  // SheetJS writes COLINFO but not ROW. Insert two BIFF8 ROW records just after DIMENSIONS.
  const binary = biffWorkbookDirectory(CFB, bytes).biff8;
  const dimensions = Array.from(biffWorksheetRecords(binary, 0)).find(record => record.type === 0x0200);
  const offset = dimensions.data + dimensions.length;
  const hiddenRow = row => {
    const record = Buffer.alloc(20);
    const words = [0x0208, 16, row, 0, 6, 255, 0, 0, 0x0120, 0];
    words.forEach((word, index) => record.writeUInt16LE(word, index * 2));
    return record;
  };
  const container = CFB.read(bytes, { type: 'buffer' });
  const stream = CFB.find(container, 'Workbook');
  stream.content = Buffer.concat([stream.content.subarray(0, offset), hiddenRow(1), hiddenRow(4), stream.content.subarray(offset)]);
  stream.size = stream.content.length;
  const book = await openSheetPreview(named(CFB.write(container, { type: 'buffer' }), 'orders.xls'));
  const range = { row: 1, column: 1, rows: 5, columns: 5 };
  const raw = await book.previewWindow(0, range);
  assert.equal(raw.hiddenRows, undefined);
  assert.equal(raw.hiddenColumns, undefined);
  assert.equal(raw.cells[0][0], 'B2');
  for (const includeFormatting of [false, true]) {
    const selected = await book.previewWindow(0, { ...range, includeMerges: true, includeFormatting });
    assert.deepEqual(selected.cells, raw.cells);
    assert.deepEqual(selected.hiddenRows, [0, 3]);
    assert.deepEqual(selected.hiddenColumns, [0, 2]);
    const [print, visible] = await book.previewPrintRanges(0, [
      { rows: [{ first: 0, last: 0 }, { first: 3, last: 5 }], columns: [{ first: 0, last: 1 }, { first: 3, last: 5 }] },
      { rows: [{ first: 2, last: 3 }], columns: [{ first: 4, last: 5 }] },
    ], { includeFormatting });
    assert.equal(print.cells[2][2], 'D5');
    assert.deepEqual(print.hiddenRows, [2]);
    assert.deepEqual(print.hiddenColumns, [1, 2]);
    assert.equal(visible.hiddenRows, undefined);
    assert.equal(visible.hiddenColumns, undefined);
  }
});

test('projects XLSX and BIFF8 merges without exposing covered cells or crossing skipped worksheet tracks', async () => {
  for (const [type, extension] of [['xlsx', 'xlsx'], ['biff8', 'xls']]) {
    const book = await openSheetPreview(named(worksheetMergedFile(type), 'merge.' + extension));
    const range = { row: 0, column: 0, rows: 7, columns: 10, fullText: true };
    const raw = await book.previewWindow(0, range);
    assert.equal(raw.totalRows, 7);
    assert.equal(raw.totalColumns, 10);
    assert.equal(raw.cells[0][1], 'HIDDEN-B1');
    const merged = await book.previewWindow(0, { ...range, includeMerges: true });
    assert.deepEqual(merged.merges, [{ top: 0, bottom: 1, left: 0, right: 3 }, { top: 2, bottom: 4, left: 0, right: 0 },
      { top: 5, bottom: 6, left: 7, right: 9 }]);
    assert.deepEqual(merged.cells[0].slice(0, 4), [worksheetMergeTitle, '', '', '']);
    assert.ok(merged.cells.flat().every((value) => !value.startsWith('HIDDEN')));
    const columns = [{ first: 0, last: 0 }, { first: 2, last: 3 }];
    const [parts, clipped] = await book.previewPrintRanges(0, [
      { rows: [{ first: 0, last: 1 }], columns },
      { rows: [{ first: 1, last: 2 }], columns: [{ first: 2, last: 3 }] },
    ]);
    assert.deepEqual(parts.merges, [{ top: 0, bottom: 1, left: 0, right: 0, cropped: true },
      { top: 0, bottom: 1, left: 1, right: 2, cropped: true, anchor: false }]);
    assert.deepEqual(parts.cells, [[worksheetMergeTitle, '', ''], ['', '', '']]);
    assert.deepEqual(clipped.cells, [['', ''], ['C3', 'D3']]);
    assert.equal(clipped.merges[0].anchor, false);
  }
});

test('exports the visible worksheet values to PDF when stored cells are covered by merges', async () => {
  const { utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([
    ['Parcel', 'Route / 路线', 'Cases'],
    ['Dock North / 北码头', 'RETIRED-0099', 17],
    ['00042', 'East lane', 11],
    ['RETIRED-0200', 'South lane', 0],
  ]);
  sheet['!merges'] = [utils.decode_range('A2:B2'), utils.decode_range('A3:A4')];
  sheet.C2.z = '00000';
  sheet.C3 = { t: 'n', v: 11, z: '0.00', f: 'SUM(5,6)', F: 'C3' };
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, 'Handoff');
  const source = named(write(workbook, { type: 'buffer', bookType: 'xlsx', bookSST: true }), 'dock.xlsx');
  const { book } = await Workbook.open(source);
  const options = { format: 'pdf', scope: 'range', range: 'A1:C4', header: true };
  const preview = await openSheetPreview(source);
  const visible = await preview.previewWindow(0, { row: 0, column: 0, rows: 4, columns: 3, includeMerges: true });
  const output = await book.convert(options);
  assert.deepEqual(output.rows, [
    ['Parcel', 'Route / 路线', 'Cases'],
    ['Dock North / 北码头', '', '00017'],
    ['00042', 'East lane', '11.00'],
    ['', 'South lane', '0'],
  ]);
  assert.deepEqual(output.rows, visible.cells);
  assert.equal(output.header, true);
  const clipped = await book.convert({ ...options, range: 'B2:C4', header: false });
  assert.deepEqual(clipped.rows, [['', '00017'], ['East lane', '11.00'], ['South lane', '0']]);
  assert.equal(clipped.header, false);
  assert.equal(book.value({ row: 2, col: 2 }).locked, true);
  assert.equal(book.value({ row: 2, col: 2 }).cell.formula, 'SUM(5,6)');
  const data = await book.convert({ ...options, format: 'jsonl', header: false, range: 'B2:C2' });
  assert.deepEqual(JSON.parse(await data.blob.text()), ['RETIRED-0099', 17]);
  assert.equal(await book.save(), source);
});

test('includes the full authored merge extent in workbook range exports', async () => {
  const { blob } = await makeExcel({ sheets: [
    { sheetName: 'Intake', width: 3, rows: [[string('Parcel'), string('Route')], [string('00017'), string('North'), string('Loading window')]] },
    { sheetName: 'Archive', width: 1, rows: [[string('00042')]] },
  ] });
  const parts = await entries(blob);
  const sheet = 'xl/worksheets/sheet1.xml';
  const archive = 'xl/worksheets/sheet2.xml';
  parts.set(sheet, parts.get(sheet).replace('</sheetData>',
    '</sheetData><mergeCells count="1"><mergeCell ref="C2:E4"/></mergeCells>'));
  parts.set(archive, parts.get(archive).replace('</row>', '<c r="B1"><f>3+6</f><v>9</v></c></row>'));
  const source = named(await zip(parts));
  const { book, info } = await Workbook.open(source);
  const preview = await openSheetPreview(source);
  const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 4, columns: 5, includeMerges: true });
  assert.deepEqual([window.totalRows, window.totalColumns], [4, 5]);
  assert.deepEqual([info.height, info.width], [4, 5]);
  assert.equal(book.value({ row: 1, col: 2 }).locked, false);
  assert.equal(book.value({ row: 3, col: 4 }).locked, true);
  assert.throws(() => book.edit({ row: 3, col: 4, text: 'Covered' }), /merged cell/u);
  await assert.rejects(book.convert({ format: 'csv', scope: 'range', range: 'A1:F4' }), { issue: 'sheet-range-extent' });
  await assert.rejects(book.convert({ format: 'csv', scope: 'range', range: 'A1:E5' }), { issue: 'sheet-range-extent' });
  const exported = await book.convert({ format: 'csv', scope: 'range', range: 'A1:E4' });
  const rows = [];
  readDelimited(await exported.blob.text(), ',', (row) => rows.push(row));
  assert.deepEqual(rows, [
    ['Parcel', 'Route', '', '', ''], ['00017', 'North', 'Loading window', '', ''],
    ['', '', '', '', ''], ['', '', '', '', ''],
  ]);
  assert.equal(await (await book.convert({ format: 'csv', scope: 'sheet' })).blob.text(), await exported.blob.text());
  assert.equal(await book.save(), source);
  book.edit({ row: 1, col: 1, text: 'South' });
  const edited = await book.save();
  const saved = await entries(edited);
  assert.match(saved.get(sheet), /<mergeCell ref="C2:E4"\/>/u);
  assert.equal(saved.get(archive), parts.get(archive).replace('<v>9</v>', ''));
  const { book: reopened } = await Workbook.open(named(edited));
  assert.equal(reopened.value({ row: 1, col: 1 }).text, 'South');
  await reopened.select({ index: 1 });
  assert.equal(reopened.value({ row: 0, col: 0 }).text, '00042');
  assert.equal(reopened.value({ row: 0, col: 1 }).cell.formula, '3+6');
  assert.equal(reopened.value({ row: 0, col: 1 }).text, '');
});

test('checks the physical JSONL record limit only when opening a worksheet export in the reader', async () => {
  const fields = Array.from({ length: 100 }, (_, index) => 'Note ' + (index + 1));
  const size = Buffer.byteLength(JSON.stringify(Object.fromEntries(fields.map((name) => [name, '']))) + '\n');
  const length = limits.lineBytes - size - 3 * 28_000 * (fields.length - 1);
  const exact = '港'.repeat(Math.floor(length / 3)) + 'x'.repeat(length % 3);
  const longer = exact + 'x';
  const common = fields.slice(1).map(() => string('港'.repeat(28_000)));
  const { blob } = await makeExcel({ width: fields.length, rows: [fields.map(string), [...common, string(exact)], [...common, string(longer)]] });
  const file = named(blob, 'excerpts.xlsx');
  const { book } = await Workbook.open(file);
  const options = { format: 'jsonl', scope: 'range', header: true };
  const accepted = await book.convert({ ...options, range: 'A1:' + address(1, fields.length - 1), openInReader: true });
  assert.equal(accepted.blob.size, limits.lineBytes);
  const opened = await openDocument(named(accepted.blob, accepted.name), 'lines');
  assert.equal((await opened.describe({ ref: { row: 0, path: [] } })).node.kind, 'object');
  const whole = { ...options, range: 'A1:' + address(2, fields.length - 1) };
  await assert.rejects(book.convert({ ...whole, openInReader: true }), { issue: 'sheet-jsonl-open-line-size' });
  const downloaded = await book.convert(whole);
  assert.equal(downloaded.blob.size, 2 * limits.lineBytes + 1);
  const last = fields.at(-1);
  assert.deepEqual((await downloaded.blob.text()).trimEnd().split('\n').map((line) => JSON.parse(line)[last]), [exact, longer]);
  const alternative = await book.convert({ ...whole, format: 'json', openInReader: true });
  assert.deepEqual(JSON.parse(await alternative.blob.text()).map((row) => row[last]), [exact, longer]);
  assert.equal(await book.save(), file);
});

test('keeps oversized JSON downloads available and checks the actual reader opening byte limit', async () => {
  const value = '港'.repeat(32_000);
  const recordOverhead = Buffer.byteLength(',\n{"Notes":""}');
  const fullRecord = Buffer.byteLength(value) + recordOverhead;
  const available = limits.jsonBytes - 3 - recordOverhead;
  const repeat = Math.floor(available / fullRecord);
  const tail = available % fullRecord;
  const last = '港'.repeat(Math.floor(tail / 3)) + 'x'.repeat(tail % 3);
  const rows = [[string('Notes')], ...Array.from({ length: repeat }, () => [string(value)]), [string(last)]];
  const { blob } = await makeExcel({ width: 1, rows });
  const { book } = await Workbook.open(named(blob, 'review.xlsx'));
  const options = { format: 'json', scope: 'sheet', header: true };

  const exact = await book.convert({ ...options, openInReader: true });
  assert.equal(exact.blob.size, limits.jsonBytes);
  book.edit({ row: rows.length - 1, col: 0, type: 's', text: last + 'y' });
  await assert.rejects(book.convert({ ...options, openInReader: true }), { issue: 'sheet-json-open-size' });
  const downloaded = await book.convert(options);
  assert.equal(downloaded.blob.size, limits.jsonBytes + 1);
  assert.equal(JSON.parse(await downloaded.blob.text()).at(-1).Notes, last + 'y');
  const records = await book.convert({ ...options, format: 'jsonl', openInReader: true });
  assert.equal(records.written, rows.length - 1);
  assert.equal(JSON.parse((await records.blob.text()).trimEnd().split('\n').at(-1)).Notes, last + 'y');
});

test('opens and exports the visible worksheet at the saved workbook tab position', async (t) => {
  const { blob } = await makeExcel({ sheets: [
    { sheetName: 'Dispatch', rows: [[string('Code')], [string('00017')]], width: 1 },
    { sheetName: 'Archive', rows: [[string('Seal')], [string('00172')]], width: 1 },
  ] });
  const workbookPath = 'xl/workbook.xml';
  const linksPath = 'xl/_rels/workbook.xml.rels';
  const parts = await entries(blob);
  const workbook = parts.get(workbookPath)
    .replace('<sheets>', '<sheets><sheet name="Chart" sheetId="3" r:id="rId3"/>');
  const link = '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/>';
  parts.set(linksPath, parts.get(linksPath).replace('</Relationships>', link + '</Relationships>'));
  parts.set('xl/chartsheets/sheet1.xml', '<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"/></sheetViews></chartsheet>');

  const cases = [
    ['saved active sheet', 'activeTab="2" firstSheet="0"', 1],
    ['chart tab', 'activeTab="0"', 0],
    ['hidden sheet', 'activeTab="2"', 0],
    ['missing sheet part', 'activeTab="2"', 0],
    ['invalid sheet XML', 'activeTab="2"', 0],
    ['out of range', 'activeTab="4294967295"', 0],
    ['malformed index', 'activeTab="2e0"', 0],
    ['scroll-only position', 'firstSheet="2"', 0],
  ];
  for (const [label, view, expected] of cases) await t.test(label, async () => {
    const input = new Map(parts);
    let xml = workbook.replace('<sheets>', '<bookViews><workbookView ' + view + '/></bookViews><sheets>');
    if (label === 'hidden sheet') xml = xml.replace('<sheet name="Archive"', '<sheet state="veryHidden" name="Archive"');
    if (label === 'missing sheet part') input.delete('xl/worksheets/sheet2.xml');
    if (label === 'invalid sheet XML') input.set('xl/worksheets/sheet2.xml', '<worksheet');
    input.set(workbookPath, xml);
    const file = named(await zip(input), 'dispatch.xlsx');
    const { book, info } = await Workbook.open(file);
    assert.equal(info.index, expected);
    assert.equal(info.skipped, 1);
    const copy = await book.convert({ format: 'jsonl', scope: 'sheet', header: true });
    assert.equal(copy.name, expected ? 'dispatch-Archive.jsonl' : 'dispatch-Dispatch.jsonl');
    assert.deepEqual(JSON.parse(await copy.blob.text()), expected ? { Seal: '00172' } : { Code: '00017' });
    assert.equal(await book.save(), file);
  });

  const active = new Map(parts);
  active.set(workbookPath, workbook.replace('<sheets>', '<bookViews><workbookView activeTab="2"/></bookViews><sheets>'));
  await t.test('keeps the native error when the first visible worksheet also fails', async () => {
    const input = new Map(active);
    input.set('xl/worksheets/sheet2.xml', '<worksheet');
    input.set('xl/worksheets/sheet1.xml', '<worksheet><first></worksheet>');
    const file = named(await zip(input));
    const codec = await ExcelBook.open(file);
    const original = await codec.load(0).then(() => null, (error) => error);
    assert.ok(original instanceof Error);
    await assert.rejects(Workbook.open(file), { name: original.name, message: original.message });
  });
  await t.test('does not fall back after a canceled worksheet load', async (t) => {
    const file = named(await zip(active));
    const stop = new DOMException('Canceled', 'AbortError');
    const original = ExcelBook.prototype.load;
    const load = t.mock.method(ExcelBook.prototype, 'load', function (index) {
      if (index === 1) throw stop;
      return original.call(this, index);
    });
    await assert.rejects(Workbook.open(file), (error) => error === stop);
    assert.deepEqual(load.mock.calls.map(({ arguments: args }) => args), [[1]]);
  });
});

test('preserves unrelated workbook parts, formula ranges, and cell formats while applying sparse edits', async () => {
  const { blob } = await makeExcel({ rows: [[string('First')]], width: 2 });
  const original = await entries(blob);
  original.set('xl/workbook.xml', original.get('xl/workbook.xml')
    .replace('</sheets>', '<sheet name="Keep sheet" sheetId="2" r:id="rId2"/></sheets>'));
  original.set('xl/_rels/workbook.xml.rels', original.get('xl/_rels/workbook.xml.rels').replace('</Relationships>',
    '<Relationship Id="rId2" Type="urn:rel/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="urn:rel/styles" Target="styles.xml"/></Relationships>'));
  original.set('xl/styles.xml', '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="2"/></cellXfs></styleSheet>');
  original.set('xl/drawings/preserved.xml', '<drawing><content>Should remain as supplied</content></drawing>');
  original.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>2</v></c><c r="C1" t="n"><f t="array" ref="C1:C2">A1+1</f><v>3</v></c></row>' +
    '<row r="2"><c r="A2" t="inlineStr"><is><t>保留</t></is></c><c r="C2" t="n"><v>3</v></c></row></sheetData></worksheet>');
  original.set('xl/worksheets/sheet2.xml', '<worksheet><!-- format --><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>另一个工作表</t></is></c></row></sheetData></worksheet>');
  const file = named(await zip(original));
  const { book } = await Workbook.open(file);
  assert.equal(book.info().total, 2);
  assert.equal(book.value({ row: 0, col: 0 }).text, '2.00');
  assert.equal(book.value({ row: 0, col: 2 }).cell.formula, 'A1+1');
  assert.throws(() => book.edit({ row: 1, col: 2, text: '5', type: 'n' }), /formula/);
  book.edit({ row: 0, col: 0, text: '17.5', type: 'n' });
  book.edit({ row: 0, col: 1, text: '0017 & _x0041_', type: 's' });
  const edited = await book.save();
  const after = await entries(edited);
  for (const key of ['xl/styles.xml', 'xl/drawings/preserved.xml', 'xl/worksheets/sheet2.xml']) assert.equal(after.get(key), original.get(key));
  assert.match(after.get('xl/workbook.xml'), /fullCalcOnLoad="1"/);
  assert.match(after.get('xl/worksheets/sheet1.xml'), /<c r="A1" s="1" t="n"><v>17.5<\/v>/);
  assert.match(after.get('xl/worksheets/sheet1.xml'), /<f t="array" ref="C1:C2">A1\+1<\/f>/);
  const copy = await Workbook.open(named(edited));
  assert.equal(copy.book.value({ row: 0, col: 0 }).text, '17.50');
  assert.equal(copy.book.value({ row: 0, col: 1 }).text, '0017 & _x0041_');
  await copy.book.select({ index: 1 });
  assert.equal(copy.book.value({ row: 0, col: 0 }).text, '另一个工作表');
});

test('changes only XML declarations when saving existing worksheet text about encodings', async (t) => {
  const note = 'Supplier XML uses encoding="UTF-16" for the dispatch record.';
  const { blob } = await makeExcel({ width: 2, rows: [[string(note), { type: 'n', raw: '4' }]] });
  const original = await entries(blob);
  const sheetPath = 'xl/worksheets/sheet1.xml';
  const workbookPath = 'xl/workbook.xml';
  const body = (xml) => xml.replace(/^<\?xml[^?]*\?>/u, '');
  const sheet = body(original.get(sheetPath)).replace('encoding=&quot;UTF-16&quot;', 'encoding="UTF-16"');
  assert.ok(sheet.includes(note));
  for (const encoding of ['utf-8', 'utf-16le', 'utf-16be']) await t.test(encoding, async () => {
    const parts = new Map(original);
    parts.set(sheetPath, sheet);
    if (encoding !== 'utf-8') {
      for (const entry of [sheetPath, workbookPath]) {
        const declared = '<?xml version="1.0"\n encoding = \'UTF-16\' standalone="yes"?>' + body(parts.get(entry));
        const bytes = Buffer.from('\uFEFF' + declared, 'utf16le');
        parts.set(entry, encoding === 'utf-16le' ? bytes : bytes.swap16());
      }
    }
    const source = named(await zip(parts), 'Dispatch.xlsx');
    const { book } = await Workbook.open(source);
    assert.equal(await book.save(), source);
    assert.equal(book.value({ row: 0, col: 0 }).text, note);
    book.edit({ row: 0, col: 1, type: 'n', text: '41' });

    const saved = await book.save();
    const copied = await Workbook.open(named(saved));
    assert.equal(copied.book.value({ row: 0, col: 0 }).text, note);
    assert.deepEqual(copied.book.value({ row: 0, col: 1 }).cell, { type: 'n', raw: '41' });
    if (encoding !== 'utf-8') {
      const written = await entries(saved);
      for (const entry of [sheetPath, workbookPath]) {
        assert.match(written.get(entry), /^<\?xml version="1\.0"\n encoding="UTF-8" standalone="yes"\?>/u);
      }
    }
  });
});

test('patches prefixed XML and empty existing rows in address order', () => {
  const source = '<x:worksheet xmlns:x="urn:sheet"><x:sheetData><x:row r="4"/><x:row r="8"><x:c r="B8"><x:v>4</x:v></x:c></x:row></x:sheetData></x:worksheet>';
  const result = replaceCells(source, new Map([[keyOf(7, 0), string('A8')], [keyOf(3, 2), string('C4')], [keyOf(1, 0), string('A2')]]));
  assert.match(result, /<x:row r="2"><x:c r="A2"/);
  assert.match(result, /<x:row r="4"><x:c r="C4"/);
  assert.ok(result.indexOf('r="A8"') < result.indexOf('r="B8"'));
  assert.equal(address(1_048_575, 16_383), 'XFD1048576');
  assert.deepEqual(coordinates('$XFD$1048576'), { row: 1_048_575, col: 16_383 });
  assert.equal(coordinates('XFE1'), null);
});

test('inserts new worksheet cells in the row namespace before extension metadata', () => {
  const extension = '<s:extLst><s:ext uri="urn:sample"><info xmlns="urn:sample">Keep</info></s:ext></s:extLst>';
  const row = '<s:row xmlns:s="urn:sheet" xmlns=""';
  const source = '<worksheet xmlns="urn:sheet"><sheetData>' +
    row + ' r="1"><s:c r="B1"><s:v>11</s:v></s:c>' + extension + '</s:row>' +
    row + ' r="2"/><row r="3"><extLst/></row></sheetData></worksheet>';
  const result = replaceCells(source, new Map([
    [keyOf(0, 0), string('North')], [keyOf(0, 2), string('East')],
    [keyOf(1, 0), string('South')], [keyOf(2, 0), string('West')],
  ]));
  assert.match(result, /<s:c r="A1".*<s:t xml:space="preserve">North<\/s:t>.*<s:c r="B1">/u);
  assert.ok(result.includes('</s:is></s:c>' + extension + '</s:row>'));
  assert.match(result, /<s:c r="C1".*<s:t xml:space="preserve">East<\/s:t>/u);
  assert.match(result, /<s:c r="A2".*<s:t xml:space="preserve">South<\/s:t>/u);
  assert.match(result, /<c r="A3".*<t xml:space="preserve">West<\/t>.*<\/c><extLst\/><\/row>/u);
});

test('keeps neighboring implicit cell positions when a stored value is cleared', async () => {
  const { blob } = await makeExcel({ sheetName: 'Dispatch', width: 4, rows: [
    ['Part', 'Temporary hold', 'Warehouse', 'Quantity'].map(string),
    [string('0017'), { type: 'n', raw: '12' }, string('Dock West'), { type: 'n', raw: '42' }],
  ] });
  const parts = await entries(blob);
  const sheet = 'xl/worksheets/sheet1.xml';
  parts.set(sheet, parts.get(sheet).replace(/ r="[BCD]2"/gu, ''));
  const { book } = await Workbook.open(named(await zip(parts)));
  assert.equal(book.get(1, 1)?.raw, '12');
  book.edit({ row: 1, col: 1, type: 's', text: '' });

  const saved = await book.save();
  const { book: reopened } = await Workbook.open(named(saved));
  const values = [0, 1, 2, 3].map((col) => reopened.get(1, col)?.raw ?? null);
  assert.deepEqual(values, ['0017', null, 'Dock West', '42']);
  assert.match((await entries(saved)).get(sheet), /<c r="B2"\/>/u);
});

test('extends a stored worksheet dimension to edited cells while preserving the old worksheet parts', () => {
  const oldCell = '<x:c r="C3" s="2"><x:f>B2+1</x:f><x:v>8</x:v></x:c>';
  const dimension = "<x:dimension ref = 'B2:C3' />";
  const source = '<x:worksheet xmlns:x="urn:sheet">' + dimension + '<x:sheetData>' +
    '<x:row r="2"><x:c r="B2" s="1"><x:v>7</x:v></x:c></x:row>' +
    '<x:row r="3">' + oldCell + '</x:row></x:sheetData></x:worksheet>';
  const edits = new Map([[keyOf(0, 0), string('Header')], [keyOf(4, 3), string('Last')]]);
  const result = replaceCells(source, edits);
  assert.ok(result.includes("<x:dimension ref = 'A1:D5' />"));
  assert.ok(result.includes(oldCell));
  assert.match(result, /<x:c r="B2" s="1"><x:v>7<\/x:v>/);
  assert.match(result, /<x:c r="A1" t="inlineStr">/);
  assert.match(result, /<x:c r="D5" t="inlineStr">/);

  const clearAndEdit = new Map([[keyOf(0, 0), null], [keyOf(1, 1), string('Changed')]]);
  assert.ok(replaceCells(source, clearAndEdit).includes(dimension));
  const without = replaceCells(source.replace(dimension, ''), edits);
  assert.doesNotMatch(without, /dimension/u);
  const malformed = replaceCells(source.replace('B2:C3', 'unknown'), edits);
  assert.ok(malformed.includes("<x:dimension ref = 'unknown' />"));
  assert.match(malformed, /<x:c r="A1" t="inlineStr">/);
});

test('keeps leading zeros and multiline values, sorts a scoped view and cleans exported copies', async () => {
  const file = named('Name,Code\r\n"B, 林",001\r\n"A\n间",012\r\n"A\n间",012\r\n,\r\n', 'values.csv');
  const { book } = await Workbook.open(file);
  assert.equal(book.value({ row: 1, col: 1 }).text, '001');
  const info = book.query({ header: true, filter: { col: 1, kind: 'starts', value: '01' }, sort: { col: 0, desc: false } });
  assert.equal(info.visible, 3);
  const result = await book.convert({ format: 'jsonl', scope: 'view', header: true, clean: { distinct: true, keepHeader: true } });
  assert.deepEqual(JSON.parse(await result.blob.text()), { Name: 'A\n间', Code: '012' });
  const excel = await book.convert({ format: 'xlsx', scope: 'view', header: true, clean: { distinct: true, keepHeader: true } });
  assert.equal(excel.name, 'values.xlsx');
  const xlsx = await entries(excel.blob);
  assert.match(xlsx.get('xl/worksheets/sheet1.xml'), /<c r="A2" s="3" t="inlineStr">/u);
  assert.match(xlsx.get('xl/styles.xml'), /wrapText="1"/u);
  assert.equal((await Workbook.open(named(excel.blob, excel.name))).book.get(1, 1).raw, '012');
  assert.equal(await book.save(), file);
  book.paste({ row: 1, col: 0, text: '=TEXT()\t009\n海棠\t010' });
  assert.match(await (await book.save()).text(), /'=TEXT\(\),009/);
  book.moveHistory(false);
  assert.equal(book.value({ row: 1, col: 0 }).text, 'B, 林');
  assert.throws(() => readDelimited('"unfinished', ',', () => {}), /missing/);
});

test('previews and converts only safe values in selected CSV columns', async () => {
  const file = named('Code,Amount,Date,Formula,Reference,Note\r\n0017,"1.234,50",2026-11-27,=1+1,123456789012345678,"Two\nlines"\r\n0018,-5,2026-11-28,+SUM(),001234,456\r\n', 'prices.csv');
  const { book } = await Workbook.open(file);
  const options = { format: 'xlsx', scope: 'sheet', header: true, decimal: ',', numberColumns: [0, 1, 2, 3, 4] };
  assert.deepEqual(book.previewNumbers(options).slice(0, 5), [
    { address: 'A2', text: '0017', number: null }, { address: 'B2', text: '1.234,50', number: '1234.5' },
    { address: 'C2', text: '2026-11-27', number: null }, { address: 'D2', text: '=1+1', number: null },
    { address: 'E2', text: '123456789012345678', number: null },
  ]);
  const copy = await book.convert(options);
  const converted = (await Workbook.open(named(copy.blob, copy.name))).book;
  assert.equal(copy.name, 'prices.xlsx');
  assert.equal(converted.get(0, 1).raw, 'Amount');
  assert.deepEqual(converted.get(1, 1), { type: 'n', raw: '1234.5' });
  assert.deepEqual(converted.get(2, 1), { type: 'n', raw: '-5' });
  for (const [col, value] of [[0, '0017'], [2, '2026-11-27'], [3, '=1+1'], [4, '123456789012345678'], [5, 'Two\nlines']]) {
    const cell = converted.get(1, col);
    assert.equal(cell.type, 's');
    assert.equal(cell.raw, value);
    assert.equal(cell.formula, undefined);
  }
  assert.deepEqual(converted.get(2, 5), string('456'));
  assert.deepEqual(book.get(1, 1), string('1.234,50'));
  const range = await book.convert({ ...options, scope: 'range', range: 'B2:C2' });
  assert.deepEqual((await Workbook.open(named(range.blob, range.name))).book.get(0, 0), { type: 'n', raw: '1234.5' });
  assert.equal(await book.save(), file);
});

test('previews only complete safe CSV columns and makes typed Excel copies after text overrides', async () => {
  const text = 'Order,Date,Customer,Quantity,Amount,Identifier,Formula,Large id,Status,Leap date,Ordinal,Footnote\r\n' +
    'SO-000001,2026-02-02,客户1,2,3.70,0017,=1+1,1234567890123456789,4,2024-02-29,①,¹\r\n' +
    'SO-000002,2026-03-01,客户2,-8,7.40,42,@SUM(),00042,ready,2026-02-29,②,²\r\n';
  const source = named(text, 'orders.csv');
  const { book, info } = await Workbook.open(source);
  assert.equal(info.header, true);
  const options = { scope: 'sheet', format: 'xlsx', header: true, decimal: '.', revision: info.revision };
  assert.deepEqual(book.previewColumnTypes(options), [
    { col: 1, type: 'd', label: 'Date', example: '2026-02-02' },
    { col: 3, type: 'n', label: 'Quantity', example: '2' },
    { col: 4, type: 'n', label: 'Amount', example: '3.70' },
  ]);
  const { blob } = await book.convert({ ...options, columnTypes: { revision: info.revision, textColumns: [3] } });
  const parts = await entries(blob);
  const sheet = parts.get('xl/worksheets/sheet1.xml');
  assert.match(sheet, /<c r="B2" s="\d+" t="n"><v>46055<\/v><\/c>/u);
  assert.match(sheet, /<cols><col min="2" max="2" width="16" customWidth="1"\/><\/cols>/u);
  assert.match(parts.get('xl/styles.xml'), /formatCode="yyyy-mm-dd"/u);
  assert.match(sheet, /<c r="E2" t="n"><v>3.7<\/v><\/c>/u);
  assert.doesNotMatch(sheet, /<f>/u);
  const { book: copy } = await Workbook.open(named(blob, 'orders.xlsx'));
  assert.deepEqual([0, 3, 5, 6, 7, 8, 9, 10, 11].map(col => copy.get(1, col)), [
    string('SO-000001'), string('2'), string('0017'), string('=1+1'), string('1234567890123456789'), string('4'), string('2024-02-29'), string('①'), string('¹'),
  ]);
  assert.equal(await (await book.save()).text(), text);
  const { blob: plain } = await book.convert(options);
  assert.match((await entries(plain)).get('xl/worksheets/sheet1.xml'), /<c r="E2" t="inlineStr"/u);

  const update = book.query({ header: true, filter: { col: 8, kind: 'contains', value: 'ready' } });
  await assert.rejects(book.convert({ ...options, columnTypes: { revision: info.revision, textColumns: [] } }), /worksheet changed/iu);
  assert.deepEqual(book.previewColumnTypes({ ...options, scope: 'range', range: 'D2:E2', header: false, revision: update.revision }), [
    { col: 3, type: 'n', example: '2' }, { col: 4, type: 'n', example: '3.70' },
  ]);
  assert.deepEqual(book.previewColumnTypes({ ...options, scope: 'view', revision: update.revision }).map(({ col }) => col), [1, 3, 4]);
});

test('uses the selected CSV header for Excel type preview and export', async () => {
  const file = named('Import,Total,Day\r\nEarlier,11,2026-10-01\r\nStation ID,Amount,Collected\r\n' +
    '00107,245.50,2026-11-30\r\n00111,253,2026-12-02\r\n', 'water-ledger.csv');
  const { book, info } = await Workbook.open(file);
  const options = { scope: 'range', range: 'A3:C5', format: 'xlsx', header: true, decimal: '.', revision: info.revision };
  assert.deepEqual(book.previewColumnTypes(options), [
    { col: 1, type: 'n', label: 'Amount', example: '245.50' },
    { col: 2, type: 'd', label: 'Collected', example: '2026-11-30' },
  ]);
  const copy = await book.convert({ ...options, columnTypes: { revision: info.revision, textColumns: [] } });
  const { book: loaded } = await Workbook.open(named(copy.blob));
  assert.equal(copy.written, 3);
  assert.deepEqual([0, 1, 2].map((column) => loaded.get(0, column)?.raw), ['Station ID', 'Amount', 'Collected']);
  assert.deepEqual(loaded.get(1, 0), string('00107'));
  assert.deepEqual(loaded.get(1, 1), { type: 'n', raw: '245.5' });
  assert.deepEqual([loaded.get(1, 2).calendarStyle, loaded.get(1, 2).display], ['date', '2026-11-30']);
  assert.equal(await book.save(), file);
});

test('makes well-supported dates, currencies and percentages numeric while preserving ambiguous dates and identifiers', async () => {
  const source = named('Date,Slash,CN,Day First,Month First,Money,Percent,手机,Postal code,Ambiguous,Mixed dates,Contact number\r\n' +
    '2026-03-01,2026/3/1,2026年3月1日,01/03/2026,03/01/2026,"¥1,012.50",3%,13812345678,00117,01/03/2026,13/03/2026,13812345678\r\n' +
    '2026-03-15,2026/3/15,2026年3月15日,15/03/2026,03/15/2026,"¥1,037.50",7.12%,13912345678,00119,02/03/2026,03/15/2026,13912345678\r\n',
    'forms.csv');
  const { book, info } = await Workbook.open(source);
  const options = { scope: 'sheet', format: 'xlsx', header: true, decimal: '.', revision: info.revision };
  const columns = book.previewColumnTypes(options);
  assert.deepEqual(columns.map(({ col, type, numberKind, slashOrder }) => [col, numberKind ?? slashOrder ?? type]),
    [[0, 'd'], [1, 'd'], [2, 'd'], [3, 'dmy'], [4, 'mdy'], [5, 'currency'], [6, 'percent']]);
  assert.deepEqual(book.previewColumnTypes({ ...options, scope: 'range', range: 'H2:I3', header: false }), []);
  const { blob } = await book.convert({ ...options, columnTypes: { revision: info.revision, textColumns: [] } });
  const { book: copy } = await Workbook.open(named(blob));
  for (let column = 0; column < 5; column++) {
    const cell = copy.get(1, column);
    assert.deepEqual([cell.type, cell.raw, cell.calendarStyle, cell.display], ['n', '46082', 'date', '2026-03-01']);
  }
  assert.deepEqual([copy.get(1, 5).type, copy.get(1, 5).raw, copy.get(1, 5).display], ['n', '1012.5', '¥1,012.50']);
  assert.deepEqual([copy.get(1, 6).type, copy.get(1, 6).raw, copy.get(1, 6).display], ['n', '0.03', '3.00%']);
  assert.equal(copy.get(2, 6).raw, '0.0712');
  assert.deepEqual([7, 8, 9, 10, 11].map(col => copy.get(1, col)), [
    string('13812345678'), string('00117'), string('01/03/2026'), string('13/03/2026'), string('13812345678'),
  ]);
  assert.equal(await book.save(), source);
});

test('rounds fixed decimal masks on import, edit and reload without rewriting identifiers or scientific notation', async () => {
  const columnFormats = ['0.00', '#,##0.00', '0.00%', '0.0000%', '0.00', '00000', '0.00E+00'];
  const original = ['1.005', '-12342.675', '0.01005', '0.0000005', '1e22', '17', '2.5e4'];
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Rates', width: original.length, columnFormats,
    rows: [original.map(raw => ({ type: 'n', raw }))] }] });
  const { book } = await Workbook.open(named(blob));
  const shown = sheet => original.map((_, col) => sheet.value({ row: 0, col }).text);
  const values = ['1.01', '-12,342.68', '1.01%', '0.0001%', '10000000000000000000000.00', '00017', '2.50E+04'];
  assert.deepEqual(shown(book), values);
  const change = { row: 0, col: 0, text: '2.675', type: 'n' };
  assert.deepEqual(book.previewEdit(change), { before: '1.01', after: '2.68' });
  book.edit(change);
  const { book: reloaded } = await Workbook.open(named(await book.save()));
  assert.deepEqual(shown(reloaded), ['2.68', ...values.slice(1)]);
  assert.equal(reloaded.get(0, 0).raw, '2.675');
});

test('keeps typed CSV currency ties and tiny percentages in the authored formats', async () => {
  const { read, write } = await import('xlsx');
  const source = named('Price,Rate\r\n$1.005,0.0000000000001%\r\n-$2.675,-0.0000001%\r\n', 'prices.csv');
  const { book, info } = await Workbook.open(source);
  const { blob } = await book.convert({ scope: 'sheet', format: 'xlsx', header: true, decimal: '.',
    columnTypes: { revision: info.revision, textColumns: [] } });
  const expected = [['$1.01', '0.0000000000001%'], ['-$2.68', '-0.0000001%']];
  const legacy = write(read(await blob.bytes(), { cellNF: true }), { type: 'buffer', bookType: 'biff8' });
  for (const file of [named(blob), named(legacy, 'prices.xls')]) {
    const preview = await openSheetPreview(file);
    const { cells } = await preview.previewWindow(0, { row: 1, column: 0, rows: 2, columns: 2 });
    assert.deepEqual(cells, expected, file.name);
  }
  const { book: reopened } = await Workbook.open(named(blob));
  const range = { scope: 'range', range: 'A2:B3' };
  const csv = await reopened.convert({ ...range, format: 'csv' });
  assert.equal(await csv.blob.text(), '$1.01,0.0000000000001%\r\n-$2.68,-0.0000001%\r\n');
  const json = await reopened.convert({ ...range, format: 'json' });
  assert.deepEqual(JSON.parse(await json.blob.text()), [[1.005, 1e-15], [-2.675, -1e-9]]);
});

test('writes dates around the Excel 1900 leap boundary without inventing February 29', async () => {
  const serial = (raw) => worksheetDateSerial(readCalendarText(raw));
  assert.equal(serial('1900-01-01'), '1');
  assert.equal(serial('1900-02-28'), '59');
  assert.equal(serial('1900-02-29'), null);
  assert.equal(serial('1900-03-01'), '61');
  assert.equal(serial('1899-12-31'), null);
  const { book, info } = await Workbook.open(named('Date\n1900-02-28\n1900-03-01\n', 'calendar.csv'));
  const { blob } = await book.convert({ format: 'xlsx', scope: 'sheet', header: true,
    columnTypes: { revision: info.revision, textColumns: [] } });
  const worksheet = (await entries(blob)).get('xl/worksheets/sheet1.xml');
  assert.match(worksheet, /<c r="A2" s="\d+" t="d"><v>1900-02-28<\/v><\/c>/u);
  assert.match(worksheet, /<c r="A3" s="\d+" t="n"><v>61<\/v><\/c>/u);
});

test('opens XLSM and an XLSX with a VBA relationship read-only and returns exact original bytes', async () => {
  const { blob } = await makeExcel({ rows: [[string('Order'), string('Status')], [string('0017'), string('Ready')]], width: 2 });
  const parts = await entries(blob);
  const path = 'xl/_rels/workbook.xml.rels';
  parts.set(path, parts.get(path).replace('</Relationships>', '<Relationship Id="macro" ' +
    'Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/></Relationships>'));
  parts.set('xl/vbaProject.bin', 'Synthetic opaque part.');
  for (const source of [named(blob, 'dispatch.xlsm'), named(await zip(parts), 'dispatch.xlsx')]) {
    const { book, info } = await Workbook.open(source);
    assert.equal(info.protectedSheet, true);
    assert.equal(book.value({ row: 1, col: 1 }).text, 'Ready');
    assert.throws(() => book.edit({ row: 1, col: 1, type: 's', text: 'Checked' }), { issue: 'workbook-protected' });
    assert.equal(await book.save(), source);
  }
});

test('saves an edited XLSX on one logical CPU without needing the ZIP starvation timer', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    Object.defineProperty(globalThis, 'navigator', { value: { hardwareConcurrency: 1 } });
    const { configure } = await import('@zip.js/zip.js');
    // Keep the fallback beyond this test's lifetime. The two ends of the
    // compressed stream must make progress together, even on a small device.
    configure({ workerStarvationTimeout: 60_000 });
    const { Workbook } = await import('./src/spreadsheet/book.js');
    const { makeExcel } = await import('./src/spreadsheet/ooxml.js');
    const cells = ['0017', 'London', 'Retained'].map(raw => ({ type: 's', raw }));
    const original = await makeExcel({ width: 3, rows: [cells] });
    const file = blob => new File([blob], 'uk-orders.xlsx');
    const { book } = await Workbook.open(file(original.blob));
    book.edit({ row: 0, col: 1, type: 's', text: 'Leeds' });
    const reopened = await Workbook.open(file(await book.save()));
    assert.deepEqual([0, 1, 2].map(col => reopened.book.get(0, col).raw), ['0017', 'Leeds', 'Retained']);
  `], { cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 15_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});

test('keeps an entirely empty right edge through XLSX export without inventing rows or values', async () => {
  const cases = [
    ['csv', 'Code,City,\r\n0017,"Leeds, UK",\r\n0042,Bath,\r\n', 3, 3, 'C3'],
    ['csv', 'Code;Quote;;;\n0017;"blue; ""tea""";;;\n0042;Bath', 3, 5, 'E3'],
    ['tsv', 'Code\tCity\t\t\n0017\t"Leeds\nUK"\t\t\n0042\tBath', 3, 4, 'D3'],
    ['csv', 'A,B,\n1,2,\n,,\n', 3, 3, 'C3'],
    ['csv', 'Code,City,Right\n0017,Bath,\n0042,Leeds,', 3, 3, null],
    ['csv', 'Code,,City\n0017,,Bath\n0042,,', 3, 3, null],
    ['csv', 'A,B\n1,2\n3', 3, 2, null],
  ];
  for (const [format, content, height, width, marker] of cases) {
    const file = named(content, 'uk-orders.' + format);
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [height, width], content);
    const options = { scope: 'sheet', displayValues: false };
    const original = await book.convert({ ...options, format: 'csv' });
    const copy = await book.convert({ ...options, format: 'xlsx' });
    const parts = await entries(copy.blob);
    const sheet = parts.get('xl/worksheets/sheet1.xml');
    const rows = [...sheet.matchAll(/<row r="(\d+)"/gu)].map((m) => m[1]);
    assert.equal(new Set(rows).size, rows.length);
    assert.equal(copy.written, height);
    if (marker) {
      assert.deepEqual([...sheet.matchAll(/<c r="(\w+)"\/>/gu)].map((m) => m[1]), [marker]);
      assert.ok(parts.get('xl/workbook.xml').includes('_FellowEraProjectedRows'));
    } else {
      assert.doesNotMatch(parts.get('xl/workbook.xml'), /<definedNames>/u);
    }
    const output = named(copy.blob, copy.name);
    const reopened = await Workbook.open(output);
    assert.deepEqual([reopened.info.height, reopened.info.width], [height, width]);
    assert.equal(reopened.book.get(height - 1, width - 1), null);
    const preview = await openSheetPreview(output);
    const cell = await preview.previewWindow(0, { row: height - 1, column: width - 1, rows: 1, columns: 1 });
    assert.deepEqual([cell.totalRows, cell.totalColumns, cell.cells], [height, width, [['']]]);
    const roundTrip = await reopened.book.convert({ ...options, format: 'csv' });
    assert.equal(await roundTrip.blob.text(), await original.blob.text());
    assert.equal(await book.save(), file);
  }
});

test('preserves the selected width after row cleanup and across a worksheet stream boundary', async () => {
  const long = 'L'.repeat(24000);
  const file = named('Item,Label,\r\n91,' + long + ',\r\n91,' + long + ',\r\n92,' + long + ',\r\n93,' + long + ',\r\n,,\r\n', 'long.csv');
  const { book } = await Workbook.open(file);
  const copy = await book.convert({ format: 'xlsx', scope: 'range', range: 'B2:C6', clean: { omitEmpty: true, distinct: true } });
  assert.equal(copy.written, 1);
  const reopened = await Workbook.open(named(copy.blob));
  assert.deepEqual([reopened.info.height, reopened.info.width], [1, 2]);
  const all = await book.convert({ format: 'xlsx', scope: 'sheet', clean: { omitEmpty: true } });
  assert.equal(all.written, 5);
  const result = await Workbook.open(named(all.blob));
  assert.deepEqual([result.info.height, result.info.width], [5, 3]);
  assert.equal(result.book.get(4, 1).raw, long);
  const empty = await book.convert({ format: 'xlsx', scope: 'range', range: 'C1:C6', clean: { omitEmpty: true } });
  assert.equal(empty.written, 0);
  const parts = await entries(empty.blob);
  assert.doesNotMatch(parts.get('xl/worksheets/sheet1.xml'), /<row\b/u);
  assert.doesNotMatch(parts.get('xl/workbook.xml'), /<definedNames>/u);
});

test('retains explicit trailing CSV and TSV rows in Excel data copies', async () => {
  for (const [format, separator, width] of [['csv', ',', 33], ['tsv', '\t', 2]]) {
    const titles = ['Code', 'Station', ...Array.from({ length: width - 2 }, (_, i) => 'Field ' + (i + 3))];
    const rows = [titles, ['00017', 'North'], [], ['00042', 'West'], [], []];
    const text = rows.map((row) => Array.from({ length: width }, (_, col) => row[col] ?? '').join(separator) + '\r\n').join('');
    const file = named(text, 'dispatch.' + format);
    const { book, info } = await Workbook.open(file);
    assert.deepEqual([info.height, info.width], [6, width]);
    assert.equal(await book.save(), file);

    for (const [options, columns, expected] of [
      [{ scope: 'sheet' }, width, ['Code', '00017', null, '00042', null, null]],
      [{ scope: 'sheet', clean: { omitEmpty: true } }, width, ['Code', '00017', '00042']],
      [{ scope: 'range', range: 'A2:B5' }, 2, ['00017', null, '00042', null]],
      [{ scope: 'range', range: 'A6' }, 1, [null]],
    ]) {
      const copy = await book.convert({ ...options, format: 'xlsx' });
      assert.equal(copy.name, 'dispatch.xlsx');
      assert.equal(copy.written, expected.length);
      const exported = named(copy.blob, copy.name);
      const reopened = await Workbook.open(exported);
      assert.deepEqual([reopened.info.height, reopened.info.width], [expected.length, columns]);
      assert.deepEqual(expected.map((_, row) => reopened.book.get(row, 0)),
        expected.map((value) => value === null ? null : string(value)));

      const preview = await openSheetPreview(exported);
      const window = await preview.previewWindow(0, { row: 0, column: 0, rows: expected.length, columns: 1 });
      assert.deepEqual([window.totalRows, window.totalColumns], [expected.length, columns]);
      assert.deepEqual(window.cells, expected.map((value) => [value ?? '']));
    }
  }
});

test('keeps the full projected XLSX view and blank range in native data copies', async () => {
  const { blob } = await makeExcel({ width: 3, rows: [
    ['Dock', 'Quantity', 'Computed'].map(string),
    [string('North'), { type: 'n', raw: '9' }], [],
    [string('South'), { type: 'n', raw: '1' }], [],
    [string('East'), { type: 'n', raw: '3' }],
  ] });
  const parts = await entries(blob);
  const path = 'xl/worksheets/sheet1.xml';
  parts.set(path, parts.get(path).replace(/(<row r="4">[^]*?)(<\/row>)/u, '$1<c r="C4"><f>B4*2</f></c>$2'));
  const source = named(await zip(parts));
  const { book } = await Workbook.open(source);
  book.query({ headerRow: 0, sort: { col: 1, desc: true } });
  const copy = await book.convert({ format: 'xlsx', scope: 'view', header: true });
  const out = named(copy.blob);
  const reopened = await Workbook.open(out);
  assert.equal(copy.written, 6);
  assert.deepEqual([reopened.info.height, reopened.info.width], [6, 3]);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((row) => reopened.book.get(row, 0)?.raw),
    ['Dock', 'North', 'East', 'South', undefined, undefined]);
  const outParts = await entries(out);
  assert.match(outParts.get(path), /<row r="4">[^]*?<c r="C4"\/>/u);
  assert.match(outParts.get(path), /<row r="6"><c r="C6"\/><\/row>/u);

  const blank = await book.convert({ format: 'xlsx', scope: 'range', range: 'B3:C3' });
  const blankParts = await entries(blank.blob);
  assert.match(blankParts.get(path), /<row r="1"><c r="B1"\/><\/row>/u);
  const blankPreview = await openSheetPreview(named(blank.blob));
  const window = await blankPreview.previewWindow(0, { row: 0, column: 0, rows: 1, columns: 2 });
  assert.deepEqual([window.totalRows, window.totalColumns], [1, 2]);
  assert.deepEqual(window.cells, [['', '']]);

  const cleaned = await book.convert({ format: 'xlsx', scope: 'view', header: true, clean: { omitEmpty: true } });
  assert.equal(cleaned.written, 4);
  assert.equal((await Workbook.open(named(cleaned.blob))).info.height, 4);
  assert.equal(await book.save(), source);
});

test('shortens long delimited export names while preserving valid native workbook names', async () => {
  const contents = 'Code,Name\r\n0017,North\r\n';
  const options = { format: 'xlsx', scope: 'sheet' };
  const shortStem = 'Relevé du quai'.normalize('NFD');
  const { book: short } = await Workbook.open(named(contents, shortStem + '.csv'));
  const shortCopy = await short.convert(options);
  assert.equal(shortCopy.name, shortStem + '.xlsx');
  const parts = await entries(shortCopy.blob);

  const stem = 'Relevé détaillé — Équipe été — Débit côtier — Série étalonnage — Sète — ' +
    'Observations et relevés des marées du quai — Rapport final';
  for (const sourceStem of [stem, stem.normalize('NFD')]) {
    const file = named(contents, sourceStem + '.csv');
    const { book } = await Workbook.open(file);
    const copy = await book.convert(options);
    assert.equal(copy.name, sourceStem + '.xlsx');
    assert.deepEqual(await entries(copy.blob), parts);
    assert.equal(await book.save(), file);
  }

  const tsv = named('Code\tName\r\n0017\tNorth\r\n', '港' + '𐐷'.repeat(62) + '.tsv');
  const { book: delimited } = await Workbook.open(tsv);
  assert.equal((await delimited.convert(options)).name, '港' + '𐐷'.repeat(58) + '.xlsx');
  const copiedTsv = await delimited.convert({ ...options, format: 'tsv' });
  assert.equal(copiedTsv.name, '港' + '𐐷'.repeat(56) + '-table.tsv');
  assert.equal(await copiedTsv.blob.text(), await tsv.text());

  const workbookStem = '審査'.repeat(39);
  const { book: workbook } = await Workbook.open(named(shortCopy.blob, workbookStem + '.xlsx'));
  assert.equal((await workbook.convert(options)).name, workbookStem + '-Sheet1.xlsx');
});

test('retains the worksheet name and extension when adding them exceeds the filename limit', async () => {
  const { blob } = await makeExcel({ width: 1, rows: [[string('Station')]] });
  const prefix = 'a'.repeat(227);
  const file = named(blob, prefix + '🇨🇦' + 'a'.repeat(15) + '.xlsx');
  const { book } = await Workbook.open(file);
  for (const format of ['xlsx', 'csv', 'tsv', 'pdf', 'json', 'jsonl']) {
    const copy = await book.convert({ scope: 'sheet', format });
    assert.equal(copy.name, prefix + '-Sheet1.' + format);
  }
  assert.equal(await book.save(), file);
});

test('keeps the UTF-8 marker on long legacy CSV and TSV copies', async () => {
  for (const format of ['csv', 'tsv']) {
    const text = 'Station' + (format === 'csv' ? ',' : '\t') + 'CaféNord';
    const file = named(Buffer.from(text, 'latin1'), 'é'.repeat(125) + '.' + format);
    const { book } = await Workbook.open(file);
    const { name, blob } = await book.utf8Copy({ encoding: 'windows-1252' });
    assert.equal(name, 'é'.repeat(115) + '.utf8.' + format);
    assert.equal(await blob.text(), text);
  }
});

test('keeps the sheet suffix of converted CSV filenames on grapheme boundaries', async () => {
  const prefix = 'a'.repeat(69);
  for (const [tail, kept] of [['😀', ''], ['q\u0307', ''], ['ab', 'a']]) {
    const stem = prefix + tail;
    const { book } = await Workbook.open(named('Code,Name\r\n0017,North\r\n', stem + '.csv'));
    const copy = await book.convert({ format: 'tsv', scope: 'sheet' });
    assert.equal(copy.name, stem + '-' + prefix + kept + '.tsv');
    assert.equal(await copy.blob.text(), 'Code\tName\r\n0017\tNorth\r\n');
  }
});

test('deduplicates filtered CSV and TSV records by their exported text', async (t) => {
  const { utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([
    ['Station', 'Reading'], ['North', 0.5], ['North', 0.5], ['North', 0.5], ['South', 0.5],
  ]);
  sheet.B3.z = sheet.B4.z = 'hh:mm';
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, 'Dispatch');
  const { book } = await Workbook.open(named(write(workbook, { type: 'buffer', bookType: 'xlsx' })));
  assert.deepEqual([1, 2, 3].map((row) => book.value({ row, col: 1 }).text), ['0.5', '12:00', '12:00']);
  const view = book.query({ header: true, filter: { col: 0, kind: 'equals', value: 'North' } });
  assert.equal(view.visible, 4);

  for (const [format, separator] of [['csv', ','], ['tsv', '\t']]) await t.test(format, async () => {
    const result = await book.convert({ format, scope: 'view', clean: { distinct: true, keepHeader: true } });
    const rows = [['Station', 'Reading'], ['North', '0.5'], ['North', '12:00']];
    assert.equal(await result.blob.text(), rows.map((row) => row.join(separator) + '\r\n').join(''));
  });
});

test('exports large uncleaned delimited ranges and retains typed values and sorted view order', async () => {
  const { utils, write } = await import('xlsx');
  const height = 20_001;
  const records = Array.from({ length: height }, (_, row) => row ? [row] : ['Rank', 'Share', 'Code', 'Cached']);
  records[1] = [1, 0.125, '00001'];
  records[90] = [];
  const worksheet = utils.aoa_to_sheet(records);
  worksheet.B2.z = '0.00%';
  worksheet.D2 = { t: 'n', v: 2, f: 'A2*2' };
  worksheet.DV20001 = { t: 's', v: '最後' };
  worksheet['!ref'] = 'A1:DV20001';
  const native = utils.book_new();
  utils.book_append_sheet(native, worksheet, 'Dispatch');
  const { book } = await Workbook.open(named(write(native, { type: 'buffer', bookType: 'xlsx' })));
  const range = { format: 'csv', scope: 'range', range: 'B1:DV20001' };
  const checkRows = async (result, separator, width, height, positions) => {
    const sampled = [];
    let count = 0;
    readDelimited(await result.blob.text(), separator, (row, index) => {
      assert.equal(row.length, width);
      if (positions.includes(index)) sampled.push(row);
      count++;
    });
    assert.equal(count, height);
    assert.equal(result.written, height);
    return sampled;
  };

  const raw = await book.convert({ ...range, displayValues: false });
  const [first, blank, last] = await checkRows(raw, ',', 125, height, [1, 90, height - 1]);
  assert.deepEqual(first.slice(0, 3), ['0.125', '00001', '2']);
  assert.ok(blank.every((value) => value === ''));
  assert.equal(last.at(-1), '最後');
  const [formatted] = await checkRows(await book.convert(range), ',', 125, height, [1]);
  assert.equal(formatted[0], '12.50%');

  const view = book.query({ header: true, sort: { col: 0, desc: true }, filter: { col: 0, kind: 'above', value: '1' } });
  const ordered = await book.convert({ format: 'tsv', scope: 'view', displayValues: false });
  const [header, highest, lowest] = await checkRows(ordered, '\t', 126, view.visible, [0, 1, view.visible - 1]);
  assert.equal(header[0], 'Rank');
  assert.equal(highest[0], '20000');
  assert.equal(highest.at(-1), '最後');
  assert.equal(lowest[0], '2');

  book.edit({ row: 1, col: 2, text: '' });
  book.edit({ row: 1, col: 5, text: 'Inserted' });
  const [changed] = await checkRows(await book.convert({ ...range, displayValues: false }), ',', 125, height, [1]);
  assert.deepEqual(changed.slice(0, 5), ['0.125', '', '', '', 'Inserted']);
  for (const option of [{ copyToClipboard: true }, { clean: { distinct: true } }, { clean: { omitEmpty: true } }]) {
    await assert.rejects(book.convert({ ...range, ...option }), /2\.5 million/u);
  }
});

test('keeps worksheet column names distinct when protecting a marked header in CSV and TSV', async () => {
  const raw = ['+Tax', "'+Tax", "'+TAX_2", '+Tax_3', '=Cost, net', "'=Cost, net", 'Item'];
  const safe = ["'+Tax", "'+Tax", "'+TAX_2", "'+Tax_3", "'=Cost, net", "'=Cost, net", 'Item'];
  const headers = ["'+Tax_4", "'+Tax", "'+TAX_2", "'+Tax_3", "'=Cost, net_2", "'=Cost, net", 'Item'];
  const { blob } = await makeExcel({ width: raw.length, rows: [['Title'], raw, raw].map(row => row.map(string)) });
  const { book } = await Workbook.open(named(blob));
  book.query({ header: true, headerRow: 1 });
  for (const [format, separator] of [['csv', ','], ['tsv', '\t']]) {
    for (const header of [true, false]) {
      const result = await book.convert({ format, scope: 'sheet', header, clean: { keepHeader: header } });
      const rows = [];
      readDelimited(await result.blob.text(), separator, row => rows.push(row));
      assert.equal(rows[0][0], 'Title');
      assert.deepEqual(rows[1], header ? headers : safe);
      assert.deepEqual(rows[2], safe);
    }
    const copy = await book.convert({ format, scope: 'range', range: 'A3:G3', header: true });
    readDelimited(await copy.blob.text(), separator, row => assert.deepEqual(row, safe));
  }
  assert.deepEqual(raw.map((_, col) => book.get(1, col).raw), raw);
});

test('writes sparse current-view delimiters at visible positions around hidden columns', async () => {
  const { blob } = await makeExcel({ width: 1, rows: [[string('Hidden left')]] });
  const parts = await entries(blob);
  const path = 'xl/worksheets/sheet1.xml';
  const inline = (ref, value) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const hidden = [1, 5, 16384].map((column) => `<col min="${column}" max="${column}" hidden="1"/>`).join('');
  parts.set(path, parts.get(path).replace('<sheetData>', `<cols>${hidden}</cols><sheetData>`)
    .replace('</row>', inline('B1', 'Left station') + inline('E1', 'Hidden middle') + inline('G1', 'Right station') + '</row>')
    .replace('</sheetData>', `<row r="153"><c r="XFC153"><v>32</v></c>${inline('XFD153', 'Hidden right')}</row></sheetData>`));
  const { book } = await Workbook.open(named(await zip(parts)));
  book.edit({ row: 0, col: 4, text: 'Hidden edit' });
  book.edit({ row: 152, col: 5, text: 'Visible edit' });
  const result = await book.convert({ format: 'tsv', scope: 'view', displayValues: false });
  const wire = await result.blob.text();
  assert.doesNotMatch(wire, /Hidden/u);
  readDelimited(wire, '\t', (row, index) => {
    assert.equal(row.length, 16_381);
    if (index === 0) assert.deepEqual(row.slice(0, 5), ['Left station', '', '', '', 'Right station']);
    if (index === 1) assert.ok(row.every((value) => value === ''));
    if (index === 152) {
      assert.deepEqual(row.slice(0, 5), ['', '', '', 'Visible edit', '']);
      assert.equal(row.at(-1), '32');
    }
  });
  assert.equal(result.written, 153);

  book.edit({ row: 0, col: 3, text: "'+Tax" });
  book.edit({ row: 0, col: 5, text: '+Tax' });
  const csv = await book.convert({ format: 'csv', scope: 'view', header: true });
  const [first] = (await csv.blob.text()).split('\r\n', 1);
  assert.deepEqual(first.split(',').slice(0, 5), ['Left station', '', "'+Tax", "'+Tax_2", 'Right station']);
});

test('replaces visible worksheet columns unless a physical column is explicitly selected', async () => {
  const { blob } = await makeExcel({ width: 4, rows: [
    ['Reference', 'Dispatch note', 'Hidden audit', 'Disposition'],
    ['000021', 'Pending', 'Pending', 'Ready'],
    ['000044', 'Pending', 'Pending', 'Hold'],
    ['000053', 'Pending', 'Pending', 'Ready'],
    ['9007199254740993', 'Pending', 'Pending', 'Ready'],
  ].map((row) => row.map(string)) });
  const parts = await entries(blob);
  const path = 'xl/worksheets/sheet1.xml';
  parts.set(path, parts.get(path).replace('<sheetData>', '<cols><col min="3" max="3" hidden="1"/></cols><sheetData>')
    .replace('<row r="5">', '<row r="5" hidden="1">'));
  const original = named(await zip(parts), 'dispatch.xlsx');
  const { book } = await Workbook.open(original);
  const view = { headerRow: 0, filter: { col: 3, kind: 'equals', value: 'Ready' } };
  assert.equal(book.query(view).visible, 3);

  const options = { find: 'Pending', replacement: 'Confirmed' };
  assert.equal(book.replace({ ...options, col: null }).count, 2);
  const csv = await book.convert({ format: 'csv', scope: 'view', header: true });
  assert.equal(await csv.blob.text(), 'Reference,Dispatch note,Disposition\r\n000021,Confirmed,Ready\r\n000053,Confirmed,Ready\r\n');
  const { book: working, info } = await Workbook.open(named(await book.save(), 'dispatch.xlsx'));
  assert.deepEqual(info.grid.hiddenColumns, [[2, 2]]);
  assert.deepEqual(info.grid.hiddenRows, [[4, 4]]);
  assert.deepEqual([1, 2, 3, 4].map((row) => [working.get(row, 1).raw, working.get(row, 2).raw]), [
    ['Confirmed', 'Pending'], ['Pending', 'Pending'], ['Confirmed', 'Pending'], ['Pending', 'Pending'],
  ]);
  assert.equal(book.moveHistory(false).dirty, false);
  assert.equal(await book.save(), original);

  assert.equal(book.replace({ ...options, col: 2 }).count, 2);
  assert.deepEqual([1, 3].map((row) => [book.get(row, 1).raw, book.get(row, 2).raw]), [
    ['Pending', 'Confirmed'], ['Pending', 'Confirmed'],
  ]);
  book.moveHistory(false);
  const empty = book.query({ ...view, filter: { ...view.filter, value: 'Unlisted' } });
  assert.equal(empty.visible, 1);
  assert.equal(book.replace({ ...options, col: null }).count, 0);
  assert.equal(await book.save(), original);
});

test('checks the delimited export byte ceiling before writing empty ranges', async () => {
  const { blob } = await makeExcel({ width: 1, rows: [[string('First')]] });
  const parts = await entries(blob);
  const path = 'xl/worksheets/sheet1.xml';
  parts.set(path, parts.get(path).replace('</sheetData>',
    '<row r="12001"><c r="XFD12001" t="inlineStr"><is><t>Last</t></is></c></row></sheetData>'));
  const { book, info } = await Workbook.open(named(await zip(parts)));
  assert.deepEqual([info.height, info.width], [12_001, 16_384]);
  await assert.rejects(book.convert({ format: 'csv', scope: 'sheet' }, () => assert.fail('Refuse before serializing any rows.')), /160 MiB/u);
});

test('cleans CSV rows that serialize alike and keeps their distinct XLSX cell types', async () => {
  const { blob } = await makeExcel({ width: 2, rows: [
    [string('00017'), { type: 'n', raw: '5' }],
    [string('00017'), string('5')],
  ] });
  const { book } = await Workbook.open(named(blob, 'Typed rows.xlsx'));
  const options = { scope: 'sheet', clean: { distinct: true } };
  const csv = await book.convert({ ...options, format: 'csv' });
  assert.equal(await csv.blob.text(), '00017,5\r\n');

  const xlsx = await book.convert({ ...options, format: 'xlsx' });
  const { book: reopened } = await Workbook.open(named(xlsx.blob));
  const jsonl = await reopened.convert({ scope: 'sheet', format: 'jsonl' });
  assert.deepEqual((await jsonl.blob.text()).trimEnd().split('\n').map(JSON.parse), [['00017', 5], ['00017', '5']]);
});

test('keeps native ISO dates, literal text and distinct numeric tokens while cleaning XLSX rows', async () => {
  const raw = '2026-11-30';
  const date = { type: 'd', raw };
  const literal = string(raw);
  const reading = { type: 'n', raw: '9007199254740992' };
  const laterReading = { type: 'n', raw: '9007199254740993' };
  const first = string('00017');
  const second = string('00018');
  const { blob } = await makeExcel({ width: 3, rows: [
    [first, date, reading], [first, literal, reading], [first, date, reading],
    [second, literal, reading], [second, date, reading], [first, date, laterReading], [first, date, laterReading],
  ] });
  const { book } = await Workbook.open(named(blob));
  const options = { scope: 'sheet', clean: { distinct: true } };
  const xlsx = await book.convert({ ...options, format: 'xlsx' });
  const { book: reopened } = await Workbook.open(named(xlsx.blob));
  assert.equal(xlsx.written, 5);
  assert.deepEqual(Array.from({ length: xlsx.written }, (_, row) => [
    reopened.get(row, 0).raw, reopened.value({ row, col: 1 }).isoDate === true, reopened.get(row, 2).raw,
  ]), [
    ['00017', true, reading.raw], ['00017', false, reading.raw], ['00018', false, reading.raw],
    ['00018', true, reading.raw], ['00017', true, laterReading.raw],
  ]);
  const csv = await book.convert({ ...options, format: 'csv', displayValues: false });
  assert.equal(await csv.blob.text(), `00017,${raw},${reading.raw}\r\n00018,${raw},${reading.raw}\r\n00017,${raw},${laterReading.raw}\r\n`);
});

for (const [date1904, lastDay] of [[false, 2958465], [true, 2957003]]) {
  test(`preserves calendar overflow as a number in the ${date1904 ? 1904 : 1900} date system`, async () => {
    const { utils, write } = await import('xlsx');
    const samples = [
      ['Last day', lastDay, 'yyyy-mm-dd', '9999-12-31'],
      ['Last noon', lastDay + .5, 'yyyy-mm-dd hh:mm:ss', '9999-12-31 12:00:00'],
      ['Next day', lastDay + 1, 'yyyy-mm-dd', String(lastDay + 1)],
      ['Overflow', 2994626, 'm/d/yy', '2994626'],
      ['Hidden positive', 2994626, ';yyyy-mm-dd;', ''],
      ['Hidden zero', 0, 'yyyy-mm-dd;yyyy-mm-dd;', ''],
      ['Conditional suppression', 2994626, '[>=2994626]"";yyyy-mm-dd', ''],
      ['Last millisecond', lastDay + 86_399_999 / 86_400_000, 'yyyy-mm-dd hh:mm:ss.000', '9999-12-31 23:59:59.999'],
      ['Ordinary number', 2994626, '0.00', '2994626.00'],
    ];
    const sheet = utils.aoa_to_sheet(samples.map(([label, serial]) => [label, serial]));
    for (const [row, [, , format]] of samples.entries()) sheet[address(row, 1)].z = format;
    const workbook = utils.book_new();
    workbook.Workbook = { WBProps: { date1904 } };
    utils.book_append_sheet(workbook, sheet, 'Dates');
    const file = named(write(workbook, { type: 'buffer', bookType: 'xlsx' }));
    const { book } = await Workbook.open(file);
    const expected = samples.map((sample) => sample[3]);
    assert.deepEqual(samples.map((_, row) => book.value({ row, col: 1 }).text), expected);
    const preview = await openSheetPreview(file);
    const { rows } = await preview.projectRows(0, {
      first: 0, last: samples.length - 1, columns: [1], dateColumn: 1, includeNumbers: true, limit: samples.length,
    });
    assert.deepEqual(rows.map((row) => row.values[0]), expected);
    assert.equal(rows[1].date, Date.UTC(9999, 11, 31, 12));
    assert.equal(rows[2].date, null);
    assert.equal(rows[2].numbers[0], lastDay + 1);
    const csv = await book.convert({ format: 'csv', scope: 'sheet', header: false });
    assert.ok((await csv.blob.text()).includes('Overflow,2994626\r\n'));
  });
}

test('keeps values hidden by Excel number formats when removing empty rows from raw exports', async () => {
  const { utils, write } = await import('xlsx');
  const source = utils.aoa_to_sheet([['entry'], [0], [1122], ['A007'], [' '], [], ['END']]);
  source.A2.z = '0;-0;;@';
  source.A3.z = ';;;';
  source.A4.z = '0;0;0;';
  const file = utils.book_new();
  utils.book_append_sheet(file, source, 'Register');
  const { book } = await Workbook.open(named(write(file, { type: 'buffer', bookType: 'xlsx' })));
  const options = { scope: 'sheet', clean: { omitEmpty: true } };
  const expected = [['entry'], [0], [1122], ['A007'], ['END']];
  const json = await book.convert({ ...options, format: 'json' });
  assert.deepEqual(JSON.parse(await json.blob.text()), expected);
  const lines = await book.convert({ ...options, format: 'jsonl' });
  assert.deepEqual((await lines.blob.text()).trim().split('\n').map(JSON.parse), expected);
  const copy = await book.convert({ ...options, format: 'xlsx' });
  const reopened = await Workbook.open(named(copy.blob));
  assert.deepEqual(JSON.parse(await (await reopened.book.convert({ scope: 'sheet', format: 'json' })).blob.text()), expected);
  for (const format of ['csv', 'tsv']) {
    const raw = await book.convert({ ...options, format, displayValues: false });
    assert.equal(await raw.blob.text(), 'entry\r\n0\r\n1122\r\nA007\r\nEND\r\n');
    const displayed = await book.convert({ ...options, format, displayValues: true });
    assert.equal(await displayed.blob.text(), 'entry\r\nEND\r\n');
  }
  assert.deepEqual((await book.convert({ ...options, format: 'pdf' })).rows, [['entry'], ['END']]);
});

test('keeps dates and ordinary numbers distinct when cleaning Excel, JSON and PDF copies', async () => {
  const { utils, write } = await import('xlsx');
  for (const [date1904, serial] of [[false, 46359], [true, 44897]]) {
    const variants = [
      ['date', 'yyyy-mm-dd', serial, '2026-12-03'],
      ['time', 'hh:mm:ss.000', .5, '12:00:00.000'],
      ['date-time', 'yyyy-mm-dd hh:mm:ss.000', serial + .5, '2026-12-03 12:00:00.000'],
    ];
    const numericValues = [
      ['Elapsed hours', '[h]:mm:ss', 1.125],
      ['Unconfirmed sub-millisecond clock', 'hh:mm:ss.000', .5 + .0001 / 86400],
    ];
    if (!date1904) numericValues.push(['Reserved day', 'yyyy-mm-dd', 60]);
    const groups = [...variants, ...numericValues];
    const values = groups.flatMap(([kind, , raw]) => [[kind, raw], [kind, raw], [kind, raw]]);
    const sheet = utils.aoa_to_sheet(values);
    for (const [index, [, format]] of groups.entries()) {
      sheet[address(index * 3, 1)].z = format;
      sheet[address(index * 3 + 2, 1)].z = format;
    }
    const workbook = utils.book_new();
    workbook.Workbook = { WBProps: { date1904 } };
    utils.book_append_sheet(workbook, sheet, 'Measurements');
    const original = named(write(workbook, { type: 'buffer', bookType: 'xlsx' }), 'Calendar source.xlsx');
    const { book } = await Workbook.open(original);
    const options = { scope: 'sheet', clean: { distinct: true } };
    const copy = await book.convert({ format: 'xlsx', ...options });
    assert.equal(copy.written, 6 + numericValues.length);
    const { book: reopened } = await Workbook.open(named(copy.blob, 'Calendar copy.xlsx'));
    assert.equal(reopened.source.date1904, date1904);
    for (const [index, [kind, , serial, text]] of variants.entries()) {
      const calendar = reopened.value({ row: index * 2, col: 1 });
      const scalar = reopened.value({ row: index * 2 + 1, col: 1 });
      assert.deepEqual([calendar.cell.type, calendar.cell.raw, calendar.cell.calendarStyle, calendar.text],
        ['n', String(serial), kind, text]);
      assert.deepEqual([scalar.cell.type, scalar.cell.raw, scalar.cell.calendarStyle, scalar.text],
        ['n', String(serial), undefined, String(serial)]);
    }
    for (const [index, [, , serial]] of numericValues.entries()) {
      const { cell } = reopened.value({ row: 6 + index, col: 1 });
      assert.deepEqual([cell.type, Number(cell.raw), cell.calendarStyle], ['n', serial, undefined]);
    }
    const rawCsv = await book.convert({ format: 'csv', displayValues: false, ...options });
    assert.equal((await rawCsv.blob.text()).trim().split('\r\n').length, groups.length);
    const range = { ...options, scope: 'range', range: 'A1:B9' };
    const expected = variants.flatMap(([kind, , value, text]) => [[kind, text.replace(' ', 'T').replace('.000', '')], [kind, value]]);
    const json = await book.convert({ ...range, format: 'json' });
    assert.deepEqual(JSON.parse(await json.blob.text()), expected);
    const pdf = await book.convert({ ...range, format: 'pdf' });
    assert.deepEqual(pdf.rows, variants.flatMap(([kind, , value, text]) => [[kind, text], [kind, String(value)]]));
    assert.equal(pdf.numeric.length, pdf.rows.length);
    assert.equal((await book.convert({ ...range, format: 'tsv', displayValues: true })).written, 6);
    assert.equal((await book.convert({ ...range, format: 'json', clean: {} })).written, 9);
    book.query({ filter: { col: 0, kind: 'starts', value: 'date' } });
    const lines = await book.convert({ ...options, scope: 'view', format: 'jsonl' });
    assert.deepEqual((await lines.blob.text()).trimEnd().split('\n').map(JSON.parse), expected.filter(([kind]) => kind.startsWith('date')));
    const whole = await book.save();
    assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), new Uint8Array(await original.arrayBuffer()));
  }
});

test('cleans XLSX rows after typing values and keeps a later selected header as text', async () => {
  const source = named([
    ',,,', ',,,', 'Station ID,Sample date,2026,State', ',,,',
    '00047,2026-11-30,2.50,Checked', '00047,2026/11/30,2.5,Checked', '00047,2026-11-30,2.5,Checked',
    '00047,2026-11-30,3,Checked', '00048,2026-12-01,2.5,Checked', '',
  ].join('\r\n'), 'Readings.csv');
  const { book } = await Workbook.open(source);
  const { revision } = book.query({ header: true, headerRow: 2 });
  const options = { format: 'xlsx', scope: 'view', header: true, decimal: '.', clean: { distinct: true, omitEmpty: true, keepHeader: true } };
  const columnTypes = { revision, textColumns: [] };
  assert.deepEqual(book.previewColumnTypes({ ...options, revision }).map(({ col, type }) => [col, type]), [[1, 'd'], [2, 'n']]);

  const typed = await book.convert({ ...options, columnTypes });
  const { book: typedBook } = await Workbook.open(named(typed.blob));
  assert.equal(typed.written, 4);
  assert.deepEqual(typedBook.get(0, 2), string('2026'));
  assert.deepEqual([1, 2, 3].map((row) => [typedBook.get(row, 0).raw, typedBook.get(row, 1).display, typedBook.get(row, 2).raw]), [
    ['00047', '2026-11-30', '2.5'], ['00047', '2026-11-30', '3'], ['00048', '2026-12-01', '2.5'],
  ]);
  assert.equal(typedBook.get(1, 1).calendarStyle, 'date');
  assert.equal(typedBook.get(1, 2).type, 'n');

  const plain = await book.convert(options);
  const { book: plainBook } = await Workbook.open(named(plain.blob));
  assert.equal(plain.written, 6);
  assert.deepEqual(plainBook.get(1, 2), string('2.50'));
  assert.deepEqual(plainBook.get(2, 2), string('2.5'));

  const manualOptions = { ...options, scope: 'range', range: 'A3:D9', numberColumns: [2] };
  assert.deepEqual(book.previewNumbers(manualOptions)[0], { address: 'C5', text: '2.50', number: '2.5' });
  const manual = await book.convert(manualOptions);
  const { book: manualBook } = await Workbook.open(named(manual.blob));
  assert.equal(manual.written, 5);
  assert.deepEqual(manualBook.get(0, 2), string('2026'));
  assert.deepEqual(manualBook.get(1, 1), string('2026-11-30'));
  assert.deepEqual(manualBook.get(2, 1), string('2026/11/30'));
  assert.deepEqual(manualBook.get(1, 2), { type: 'n', raw: '2.5' });

  assert.equal(await book.save(), source);
});

test('keeps a stored empty string and a missing formula result distinct when cleaning exported rows', async () => {
  const { blob } = await makeExcel({ width: 1, rows: [
    [string('Uncalculated')], [string('Cached')], [string('')], [{ type: 'n', raw: '5' }],
  ] });
  const parts = await entries(blob);
  const path = 'xl/worksheets/sheet1.xml';
  parts.set(path, parts.get(path)
    .replace(/<c r="A1".*?<\/c>/u, '<c r="A1"><f>2+3</f><v/></c>')
    .replace(/<c r="A2".*?<\/c>/u, '<c r="A2" t="str"><f>IF(1=1,"","no")</f><v/></c>'));
  const { book } = await Workbook.open(named(await zip(parts)));
  const readRows = async (output) => (await output.blob.text()).trimEnd().split('\n').map(JSON.parse);
  const allRows = await book.convert({ scope: 'sheet', format: 'jsonl' });
  assert.deepEqual(await readRows(allRows), [[null], [''], [''], [5]]);

  const selection = { scope: 'sheet', clean: { distinct: true } };
  const jsonl = await book.convert({ ...selection, format: 'jsonl' });
  const expected = [[null], [''], [5]];
  assert.deepEqual(await readRows(jsonl), expected);

  const xlsx = await book.convert({ ...selection, format: 'xlsx' });
  const { book: reopened } = await Workbook.open(named(xlsx.blob));
  assert.deepEqual(await readRows(await reopened.convert({ scope: 'sheet', format: 'jsonl' })), expected);
});

test('keeps authored worksheet fields when generating JSON names for duplicate and blank headers', async () => {
  const { blob } = await makeExcel({ sheetName: 'Receiving', width: 8, rows: [
    [string('Unrelated sheet heading')],
    [null, null, string('Order'), string('Order'), string(' Order_2 '), null, string('F'), string('Order_3')],
    [null, null, string('00041'), string('Awaiting'), string('West lane'), string('Turnaround'), { type: 'n', raw: '14' }, string('Mon')],
    [null, null, string('00073'), string('Approved'), string('North lane'), string('Inspection'), { type: 'n', raw: '21' }, string('Wed')],
  ] });
  const { book } = await Workbook.open(named(blob, 'Receiving.xlsx'));
  const scope = { scope: 'range', range: 'C2:H4' };
  const expected = [
    { Order: '00041', Order_4: 'Awaiting', Order_2: 'West lane', F_2: 'Turnaround', F: 14, Order_3: 'Mon' },
    { Order: '00073', Order_4: 'Approved', Order_2: 'North lane', F_2: 'Inspection', F: 21, Order_3: 'Wed' },
  ];
  for (const format of ['json', 'jsonl']) {
    const output = await book.convert({ ...scope, format, header: true });
    const content = await output.blob.text();
    const rows = format === 'json' ? JSON.parse(content) : content.trimEnd().split('\n').map(JSON.parse);
    assert.deepEqual(rows, expected);
  }
  const positional = await book.convert({ ...scope, format: 'json' });
  assert.deepEqual(JSON.parse(await positional.blob.text())[0], ['Order', 'Order', ' Order_2 ', null, 'F', 'Order_3']);
});

test('filters numeric worksheet values before rounding and keeps exact text in the exported view', async () => {
  const source = 'Station,Reading\r\n' +
    'lower,9007199254740991\r\nthreshold,9.007199254740992e15\r\n' +
    'integer,9007199254740993\r\nfraction,9007199254740992.00000000001\r\n' +
    'negative,-9007199254740992.00000000001\r\nnegative threshold,-9.007199254740992e15\r\n' +
    'tiny,2e-400\r\ntiny threshold,1e-400\r\nnegative tiny,-2e-400\r\n' +
    'zero,-.0\r\nnot numeric,id-2\r\n';
  const { book } = await Workbook.open(named(source, 'telemetry.csv'));
  for (const [kind, value, expected] of [
    ['above', '+0009007199254740992.', [['integer', '9007199254740993'], ['fraction', '9007199254740992.00000000001']]],
    ['below', '-9007199254740992', [['negative', '-9007199254740992.00000000001']]],
    ['below', '-1e-400', [['negative', '-9007199254740992.00000000001'], ['negative threshold', '-9.007199254740992e15'], ['negative tiny', '-2e-400']]],
    ['above', '.0', [['lower', '9007199254740991'], ['threshold', '9.007199254740992e15'],
      ['integer', '9007199254740993'], ['fraction', '9007199254740992.00000000001'], ['tiny', '2e-400'], ['tiny threshold', '1e-400']]],
  ]) {
    book.query({ header: true, filter: { col: 1, kind, value } });
    const jsonl = await book.convert({ format: 'jsonl', scope: 'view', header: true });
    const rows = (await jsonl.blob.text()).trimEnd().split('\n').filter(Boolean).map((row) => Object.values(JSON.parse(row)));
    assert.deepEqual(rows, expected);
  }
});

test('filters canonical and localized CSV decimals without rewriting the cells', async () => {
  const source = 'Device;Reading\r\n00017;12,75\r\n00019;10,500000000000000001\r\n00021;14.50\r\n' +
    '00023;10,50\r\n00024;9,50\r\n00026;1.234,50\r\n00027;invalid\r\n00029;';
  const { book } = await Workbook.open(named(source, 'local-readings.csv'));
  const filter = { col: 1, kind: 'above', value: '10.50' };
  book.query({ headerRow: 0, filter, decimal: ',' });
  const localized = await book.convert({ format: 'jsonl', scope: 'view', header: true });
  assert.equal(await localized.blob.text(), ['{"Device":"00017","Reading":"12,75"}',
    '{"Device":"00019","Reading":"10,500000000000000001"}',
    '{"Device":"00021","Reading":"14.50"}'].join('\n') + '\n');
  book.query({ headerRow: 0, filter, decimal: '.' });
  const canonical = await book.convert({ format: 'jsonl', scope: 'view', header: true });
  assert.equal(await canonical.blob.text(), '{"Device":"00021","Reading":"14.50"}\n');
  assert.equal(await (await book.save()).text(), source);
});

test('keeps safe signed decimals in filtered CSV and TSV downloads after reopening', async () => {
  const source = named('Reference;Disposition;Net kg;Follow-up;Crate\r\n' +
    '000017;Ready;-0.00;=-1+4;Zero dot\r\n' +
    '9007199254740993;Ready;-0,00;-1+4;Zero comma\r\n' +
    ';Ready;-42.00;+5*2;Negative dot\r\n' +
    '"Porte ""Est"";\r\nPortique";Ready;-12,50;@SUM(A1);Negative comma\r\n' +
    '+000041;Ready;+21.50;"\tGuide";Positive dot\r\n' +
    '-9007199254740993;Ready;+18,75;;Positive comma\r\n' +
    '121;Ready;-2.5e0;;Scientific dot\r\n' +
    '122;Ready;-.5;;Leading point\r\n' +
    '123;Ready;-6.;;Trailing point\r\n' +
    '124;Ready;-2,5e-1;;Scientific comma\r\n' +
    '125;Ready;+2e-3;;Positive exponent\r\n' +
    '118;Ready;2; -1+2;Formula-like guard\r\n' +
    '126;Ready;-1e-400;;Unrepresentable\r\n' +
    '127;Ready;0;-①;Compatibility guard\r\n' +
    '118;Hold;-8.70;;Old\r\n', 'shipments.csv');
  const { book } = await Workbook.open(source);
  const view = { headerRow: 0, decimal: ',', filter: { col: 1, kind: 'equals', value: 'Ready' } };
  assert.equal(book.query(view).visible, 15);
  const options = { scope: 'view', header: true, displayValues: false, decimal: '.' };

  for (const format of ['csv', 'tsv']) {
    const downloaded = await book.convert({ ...options, format });
    const { book: reopened, info } = await Workbook.open(named(downloaded.blob, downloaded.name));
    assert.deepEqual([info.height, info.width], [15, 5]);
    const data = Array.from({ length: info.height - 1 }, (_, row) =>
      [0, 2, 3].map((column) => reopened.get(row + 1, column)?.raw ?? ''));
    assert.deepEqual(data.map((row) => row[1]), [
      '-0.00', '-0,00', '-42.00', '-12,50', '+21.50', '+18,75', '-2.5e0', '-.5', '-6.', '-2,5e-1', '+2e-3', '2',
      "'-1e-400", '0',
    ]);
    assert.deepEqual(data.slice(0, 6).map((row) => row[0]),
      ['000017', '9007199254740993', '', 'Porte "Est";\r\nPortique', "'+000041", "'-9007199254740993"]);
    assert.deepEqual(data.slice(0, 6).map((row) => row[2]), ["'=-1+4", "'-1+4", "'+5*2", "'@SUM(A1)", "'\tGuide", '']);
    assert.equal(data[11][2], "' -1+2");
    assert.equal(data[13][2], "'-①");
    for (const [predicate, expected] of [
      [{ kind: 'below', value: '0' }, ['Negative dot', 'Negative comma', 'Scientific dot', 'Leading point', 'Trailing point', 'Scientific comma']],
      [{ kind: 'between', value: '0', upper: '0' }, ['Zero dot', 'Zero comma', 'Compatibility guard']],
    ]) {
      const filtered = reopened.query({ ...view, filters: [view.filter, { col: 2, ...predicate }] });
      const rows = reopened.window({ offset: 1, count: expected.length, left: 4, columns: 1 }).rows;
      assert.equal(filtered.visible, expected.length + 1);
      assert.deepEqual(rows.map(({ cells }) => cells[0].value), expected);
    }
  }
  const clipboard = await book.convert({ ...options, format: 'tsv', copyToClipboard: true });
  assert.match(await clipboard.blob.text(), /\t'-42\.00\t'\+5\*2\tNegative dot\r\n/u);
  assert.equal(await book.save(), source);
});

test('uses displayed Excel formula values for text filters and delimited exports', async () => {
  const raw = '0.14285714285714285';
  const displayed = '0.142857142857143';
  const date = '2027-01-08';
  const { blob } = await makeExcel({ width: 3, rows: [
    ['Sample ID', 'Survey date', 'Ratio'].map(string),
    [string('00017'), { type: 'd', raw: date }, { type: 'n', raw }],
    [string('00042'), string(date), string(displayed)],
    [string('00064'), { type: 'd', raw: date }, { type: 'n', raw: '0.2857142857142857' }],
  ] });
  const parts = await entries(blob);
  const sheet = 'xl/worksheets/sheet1.xml';
  parts.set(sheet, parts.get(sheet).replace(`<c r="C2" t="n"><v>${raw}`, `<c r="C2" t="n"><f>1/7</f><v>${raw}`));
  const input = named(await zip(parts));
  const { book } = await Workbook.open(input);
  const area = { offset: 0, count: 4, left: 0, columns: 3 };
  assert.equal(book.value({ row: 1, col: 2 }).cell.formula, '1/7');
  assert.equal(book.window(area).rows[1].cells[2].value, displayed);
  book.query({ header: true, filter: { col: 2, kind: 'equals', value: displayed } });
  assert.deepEqual(book.window(area).rows.map(({ row }) => row), [0, 1, 2]);
  const options = { scope: 'view', displayValues: true };
  const csv = await book.convert({ ...options, format: 'csv' });
  assert.equal(await csv.blob.text(), `Sample ID,Survey date,Ratio\r\n00017,${date},${displayed}\r\n00042,${date},${displayed}\r\n`);
  const tsv = await book.convert({ ...options, format: 'tsv' });
  assert.equal(await tsv.blob.text(), `Sample ID\tSurvey date\tRatio\r\n00017\t${date}\t${displayed}\r\n00042\t${date}\t${displayed}\r\n`);
  book.query({ header: true, filter: { col: 2, kind: 'below', value: displayed } });
  assert.deepEqual(book.window(area).rows.map(({ row }) => row), [0, 1]);
  const exact = await book.convert({ ...options, format: 'csv', displayValues: false });
  assert.equal(await exact.blob.text(), `Sample ID,Survey date,Ratio\r\n00017,${date},${raw}\r\n`);
  assert.equal(await book.save(), input);
});

test('sorts precise worksheet numbers and keeps equal values stable in exported views', async () => {
  const readings = [
    ['First equal', '-9007199254740993'], ['Less negative', '-9007199254740992'],
    ['Second equal', '-9.007199254740993e15'], ['Origin', '0'],
  ];
  const { blob } = await makeExcel({ width: 2, rows: [
    [string('Label'), string('Reading')], ...readings.map(([label, raw]) => [string(label), { type: 'n', raw }]),
    [string('Unset'), null],
  ] });
  const { book } = await Workbook.open(named(blob, 'Readings.xlsx'));
  for (const [desc, order] of [
    [false, [0, 2, 1, 3]], [true, [3, 1, 0, 2]],
  ]) {
    book.query({ header: true, sort: { col: 1, desc } });
    const copy = await book.convert({ format: 'jsonl', scope: 'view', header: true });
    const records = (await copy.blob.text()).trimEnd().split('\n').map(parseJson);
    assert.deepEqual(records.slice(0, -1).map(({ Label, Reading }) => [Label, String(Reading)]), order.map((index) => readings[index]));
    assert.deepEqual(records.at(-1), { Label: 'Unset', Reading: null });
  }
});

test('sorts mixed worksheet values consistently in both directions and keeps blanks last', async () => {
  const number = (raw) => ({ type: 'n', raw });
  const { blob } = await makeExcel({ width: 2, rows: [
    [string('Label'), string('Reading')],
    [string('High'), number('1.5')],
    [string('Text seven'), string('1.7 planned')],
    [string('Low'), number('1.14')],
    [string('First blank'), null],
    [string('Text fourteen'), string('1.14 planned')],
    [string('Equal low'), number('1.140')],
    [string('Second blank'), null],
    [string('Excluded'), number('-1')],
  ] });
  const { book } = await Workbook.open(named(blob, 'Mixed readings.xlsx'));
  const filter = { col: 0, kind: 'not-equals', value: 'Excluded' };
  for (const [desc, order] of [
    [false, ['Low', 'Equal low', 'High', 'Text seven', 'Text fourteen', 'First blank', 'Second blank']],
    [true, ['Text fourteen', 'Text seven', 'High', 'Low', 'Equal low', 'First blank', 'Second blank']],
  ]) {
    book.query({ header: true, filter, sort: { col: 1, desc } });
    const copy = await book.convert({ format: 'jsonl', scope: 'view', header: true });
    const records = (await copy.blob.text()).trimEnd().split('\n').map(parseJson);
    assert.deepEqual(records.map(({ Label }) => Label), order);
    assert.deepEqual(records.slice(-2).map(({ Reading }) => Reading), [null, null]);
  }
});

test('preserves signed decimals and scientific notation in worksheet downloads', async () => {
  const literals = ['2028-02-29', '02/03/2028', '9007199254740993123', '000017', '-25.50', '+00042', '-1e-04', ''];
  const protectedText = ['=TEXT()', '+Draft note', '-Pending', '@warehouse', ' -25.50', '-25.50 ', '-１２'];
  for (const [format, separator] of [['csv', ','], ['tsv', '\t']]) {
    const source = named([...literals, ...protectedText, 'Awaiting confirmation'].join(separator) + '\r\n', 'ledger.' + format);
    const { book } = await Workbook.open(source);
    assert.equal(await book.save(), source);
    assert.equal(book.value({ row: 0, col: 4 }).cell.type, 's');
    book.edit({ row: 0, col: literals.length + protectedText.length, text: 'Confirmed by reader' });
    const saved = await book.save();
    const expected = [...literals, ...protectedText.map((value) => "'" + value), 'Confirmed by reader'];
    const rows = [];
    readDelimited(await saved.text(), separator, (row) => rows.push(row));
    assert.deepEqual(rows, [expected]);
    const { book: reopened } = await Workbook.open(named(saved, source.name));
    assert.deepEqual(expected.map((_, col) => reopened.value({ row: 0, col }).text), expected);

    const exported = await book.convert({ format, scope: 'sheet' });
    const converted = [];
    readDelimited(await exported.blob.text(), separator, (row) => converted.push(row));
    assert.deepEqual(converted[0].slice(4, 8), ['-25.50', "'+00042", '-1e-04', '']);
    assert.deepEqual(converted[0].slice(literals.length), expected.slice(literals.length));

    const copied = await book.convert({ format, scope: 'sheet', copyToClipboard: true });
    const copiedRows = [];
    readDelimited(await copied.blob.text(), separator, (row) => copiedRows.push(row));
    assert.deepEqual(copiedRows[0].slice(4, 8), ["'-25.50", "'+00042", "'-1e-04", '']);
    assert.deepEqual(copiedRows[0].slice(literals.length), expected.slice(literals.length));
  }
});

test('downloads all rows of an edited sparse CSV beyond the rectangular export budget', async () => {
  const height = 50_001;
  const width = 50;
  const header = 'Identifier' + ','.repeat(width - 1) + '\r\n';
  const first = '0000001,West' + ','.repeat(width - 2) + '\r\n';
  const remaining = ('0000002' + ','.repeat(width - 1) + '\r\n').repeat(height - 3);
  const last = '0050000,+45' + ','.repeat(width - 2) + '検収済み\r\n';
  const source = new File([header, first, remaining, last], 'dispatch.csv');
  const { book, info } = await Workbook.open(source);
  assert.deepEqual([info.height, info.width], [height, width]);

  book.query({ filters: [{ col: 1, kind: 'equals', value: 'West' }] });
  assert.equal(book.info().visible, 1);
  book.edit({ row: 1, col: 1, text: 'South, "dock"\r\n返送' });
  assert.equal(book.info().visible, 0);
  const saved = Buffer.from(await (await book.save()).arrayBuffer());
  const changed = '0000001,"South, ""dock""\r\n返送"' + ','.repeat(width - 2) + '\r\n';
  assert.ok(saved.equals(Buffer.from('\uFEFF' + header + changed + remaining + last)));

  book.moveHistory(false);
  assert.equal(await book.save(), source);
});

test('checks the delimited copy byte ceiling before expanding a sparse source', async () => {
  const width = 16_000;
  const height = 10_487;
  const source = new File(['first' + ','.repeat(width - 1) + '\r\n', 'r\r\n'.repeat(height - 1)], 'dispatch.csv');
  const { book, info } = await Workbook.open(source);
  assert.deepEqual([info.height, info.width], [height, width]);
  book.edit({ row: 1, col: 0, text: 'New value' });

  await assert.rejects(book.save(() => assert.fail('Refuse before serializing any rows.')), /160 MiB/u);
  assert.equal(book.value({ row: 1, col: 0 }).text, 'New value');
  book.moveHistory(false);
  assert.equal(await book.save(), source);
});

test('edits, pastes and replaces long CSV and TSV fields while preserving their original bytes on undo', async () => {
  const original = 'Zürich, "Dock"\r\n' + '港'.repeat(35_000) + ' needle 𐐷';
  const changed = original.replace('needle', 'thread');
  const quote = (text) => '"' + text.replaceAll('"', '""') + '"';
  for (const [format, separator] of [['csv', ','], ['tsv', '\t']]) {
    const input = ['Dispatch' + separator + 'Notes', '00017' + separator + quote(original), '00018' + separator + 'Control'].join('\r\n');
    const source = named(format === 'tsv' ? Buffer.from('\uFEFF' + input, 'utf16le') : input, 'dispatch.' + format);
    const { book } = await Workbook.open(source);
    const edit = { row: 1, col: 1, text: changed };
    assert.deepEqual(book.previewEdit(edit), { before: original, after: changed });
    for (const apply of [() => book.edit(edit), () => book.paste({ ...edit, text: quote(changed) }),
      () => book.replace({ col: 1, find: 'needle', replacement: 'thread' })]) {
      apply();
      assert.equal(book.value(edit).text, changed);
      const { book: reopened } = await Workbook.open(named(await book.save(), source.name));
      assert.equal(reopened.value(edit).text, changed);
      assert.equal(reopened.value({ row: 2, col: 0 }).text, '00018');
      book.moveHistory(false);
      assert.equal(await book.save(), source);
    }
    await assert.rejects(book.convert({ format: 'xlsx', scope: 'sheet' }), { issue: 'sheet-xlsx-cell-text-limit' });
  }
});

test('enforces the delimited field limit and the Excel cell limit through their respective edits', async () => {
  const limit = 1_000_000;
  const at = { row: 0, col: 0 };
  const boundary = 'x'.repeat(limit - 2) + '𐐷';
  const delimited = named('Original,Retain\r\n', 'notes.csv');
  const { book } = await Workbook.open(delimited);
  book.edit({ ...at, text: boundary });
  const { book: reopened } = await Workbook.open(named(await book.save(), delimited.name));
  assert.ok(reopened.value(at).text === boundary);
  const longIssue = { issue: 'sheet-cell-limit', details: { limit } };
  assert.throws(() => book.edit({ ...at, text: boundary + '!' }), longIssue);
  assert.throws(() => book.replace({ col: 0, find: 'x', replacement: 'xx' }), longIssue);
  assert.throws(() => book.edit({ ...at, text: '=' + boundary.slice(1) }),
    { issue: 'sheet-cell-limit', details: { limit: limit - 1 } });
  assert.throws(() => book.paste({ ...at, text: boundary + '!' }), { issue: 'sheet-paste-size' });
  assert.ok(book.value(at).text === boundary);
  book.moveHistory(false);
  assert.equal(await book.save(), delimited);

  const protectedText = '=' + boundary.slice(1);
  const protectedSource = named(protectedText + ',Retain\r\n', 'notes.csv');
  const { book: protectedBook } = await Workbook.open(protectedSource);
  assert.ok(protectedBook.value(at).text === protectedText);
  protectedBook.edit({ row: 0, col: 1, text: 'Changed' });
  await assert.rejects(protectedBook.save(), { issue: 'sheet-cell-limit', details: { limit: limit - 1 } });
  protectedBook.moveHistory(false);
  assert.equal(await protectedBook.save(), protectedSource);
  const shortened = '=' + boundary.slice(2);
  protectedBook.edit({ ...at, text: shortened });
  const { book: protectedReopen } = await Workbook.open(named(await protectedBook.save(), protectedSource.name));
  assert.ok(protectedReopen.value(at).text === "'" + shortened);

  const { blob } = await makeExcel({ width: 1, rows: [[string('Original')]] });
  const { book: excel } = await Workbook.open(named(blob));
  const excelBoundary = 'x'.repeat(maxText);
  excel.edit({ ...at, text: excelBoundary });
  const excelIssue = { issue: 'sheet-cell-limit', details: { limit: maxText } };
  assert.throws(() => excel.edit({ ...at, text: excelBoundary + '!' }), excelIssue);
  assert.throws(() => excel.paste({ ...at, text: excelBoundary + '!' }), excelIssue);
  assert.throws(() => excel.replace({ col: 0, find: 'x', replacement: 'xx' }), excelIssue);
  assert.equal(excel.value(at).text, excelBoundary);
});

test('refuses delimited replacements beyond the copy byte budget before changing any cells', async () => {
  const raw = 'x'.repeat(244);
  const source = named((raw + '\r\n').repeat(170), 'notes.csv');
  const { book } = await Workbook.open(source);
  assert.throws(() => book.replace({ col: 0, find: 'x', replacement: 'y'.repeat(4096) }), /160 MiB/u);
  assert.equal(book.info().dirty, false);
  assert.equal(book.info().canUndo, false);
  assert.equal(book.value({ row: 169, col: 0 }).text, raw);
  assert.equal(await book.save(), source);
});

test('opens a final Windows-1252 field after both strict decoders fail and keeps the original bytes', async () => {
  for (const [name, separator] of [['orders.csv', ';'], ['orders.tsv', '\t']]) {
    const input = 'Code' + separator + 'Branch\r\n0017' + separator + 'Café\r\n';
    const bytes = Buffer.from(input, 'latin1');
    const file = named(bytes, name);
    const { book, info } = await Workbook.open(file);
    assert.equal(info.textEncoding, 'windows-1252');
    assert.equal(info.encodingExamples['windows-1252'], '0017' + separator + 'Café');
    assert.equal(book.value({ row: 1, col: 1 }).text, 'Café');
    assert.deepEqual(Buffer.from(await (await book.save()).arrayBuffer()), bytes);
    const corrected = await book.utf8Copy({ encoding: 'windows-1252' });
    assert.deepEqual(Buffer.from(await corrected.blob.arrayBuffer()), Buffer.from('\uFEFF' + input));
    const preview = await openSheetPreview(file);
    assert.deepEqual((await preview.previewWindow(0, { row: 1, column: 0, rows: 1, columns: 2 })).cells, [['0017', 'Café']]);
    assert.deepEqual((await preview.projectRows(0, { first: 1, last: 1, columns: [0, 1], limit: 1 })).rows,
      [{ row: 1, values: ['0017', 'Café'] }]);
    book.edit({ row: 0, col: 1, text: 'Location' });
    const edited = await book.save();
    const reopened = await Workbook.open(named(edited, name));
    assert.equal(reopened.info.textEncoding, 'utf-8');
    assert.equal(reopened.book.value({ row: 1, col: 1 }).text, 'Café');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  }
});

test('retains the chosen Windows-1252 decoder in a bounded over-width worksheet preview', async () => {
  const file = named(Buffer.from('Code;Branch;' + ';'.repeat(maxColumns) + '\r\n0017;Café\r\n', 'latin1'), 'wide.csv');
  let source;
  await assert.rejects(Workbook.open(file), error => {
    assert.equal(error.issue, 'workbook-column-limit');
    source = error.details.previewSource;
    assert.deepEqual([source.encoding, source.separator], ['windows-1252', ';']);
    return true;
  });
  const preview = await readDelimitedPreview(file, 1000, source);
  assert.equal(preview.rows.get(1)[1].raw, 'Café');
});

test('never treats a malformed Unicode signature as a legacy worksheet', async () => {
  for (const bytes of [[0xef, 0xbb, 0xbf, 0x41, 0x2c, 0xe9], [0xff, 0xfe, 0x41]]) {
    const file = named(Uint8Array.from(bytes), 'broken.csv');
    await assert.rejects(Workbook.open(file), { issue: 'workbook-source-encoding' });
    const preview = await openSheetPreview(file);
    await assert.rejects(preview.previewWindow(0, { row: 0, column: 0, rows: 1, columns: 2 }), { issue: 'workbook-source-encoding' });
  }
});

test('opens a strictly decoded UTF-8 copy of legacy source bytes independently of edits', async () => {
  const latin = 'Code;Station;Qty\r\n00017;"CaféNord; West";4\r\n00042;East;8';
  const bytes = Buffer.from(latin, 'latin1');
  const source = named(bytes, 'Dispatch.CSV');
  const { book, info } = await Workbook.open(source);
  assert.equal(info.textEncoding, 'gb18030');
  assert.match(info.encodingExamples['windows-1252'], /CaféNord/u);
  assert.doesNotMatch(info.encodingExamples.gb18030, /CaféNord/u);
  assert.equal(await book.save(), source);
  book.edit({ row: 1, col: 2, text: '41' });

  await assert.rejects(book.utf8Copy({ encoding: 'utf-8' }), /Choose a supported encoding/);
  const unchangedEncoding = await book.utf8Copy({ encoding: 'gb18030' });
  assert.deepEqual(Buffer.from(await unchangedEncoding.blob.arrayBuffer()),
    Buffer.from('\uFEFF' + new TextDecoder('gb18030', { fatal: true }).decode(bytes)));
  const result = await book.utf8Copy({ encoding: 'windows-1252' });
  assert.equal(result.name, 'Dispatch.utf8.csv');
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()), Buffer.from('\uFEFF' + latin));
  assert.deepEqual(Buffer.from(await source.arrayBuffer()), bytes);
  assert.equal(book.value({ row: 1, col: 2 }).text, '41');
  assert.equal(book.info().dirty, true);

  const corrected = await Workbook.open(named(result.blob, result.name));
  assert.equal(corrected.info.textEncoding, 'utf-8');
  await assert.rejects(corrected.book.utf8Copy({ encoding: 'windows-1252' }), /Choose a supported encoding/);
  assert.deepEqual([corrected.info.width, corrected.info.height], [3, 3]);
  assert.equal(corrected.book.value({ row: 1, col: 0 }).text, '00017');
  assert.equal(corrected.book.value({ row: 1, col: 1 }).text, 'CaféNord; West');
  assert.equal(corrected.book.value({ row: 1, col: 2 }).text, '4');
});

test('opens and saves BOMless UTF-16 TSV with consistent byte order in both worksheet readers', async () => {
  const rows = [['Code', 'Station', 'Quantity'], ['00017', 'Greythorn', '4'], ['00042', 'Ridge East', '8']];
  const original = rows.map((row) => row.join('\t')).join('\r\n') + '\r\n';
  for (const bigEndian of [false, true]) {
    const bytes = (text) => {
      const data = Buffer.from(text, 'utf16le');
      return bigEndian ? data.swap16() : data;
    };
    const source = named(bytes(original), 'dispatch.tsv');
    const { book } = await Workbook.open(source);
    assert.equal(await book.save(), source);
    assert.deepEqual(book.value({ row: 1, col: 0 }).cell, { type: 's', raw: '00017' });
    const view = await openSheetPreview(source);
    const range = { row: 0, column: 0, rows: 3, columns: 3, fullText: true };
    assert.deepEqual((await view.previewWindow(0, range)).cells, rows);
    book.edit({ row: 2, col: 2, text: '9' });
    const stable = await book.save();
    assert.deepEqual(Buffer.from(await stable.arrayBuffer()), bytes(original.replace('\t8\r\n', '\t9\r\n')));
    assert.equal((await Workbook.open(named(stable, 'reopened.tsv'))).book.value({ row: 2, col: 2 }).text, '9');

    const long = '界'.repeat(32_767);
    book.edit({ row: 0, col: 1, text: long });
    const marked = await book.save();
    const expected = bytes('\uFEFF' + original.replace('Station', long).replace('\t8\r\n', '\t9\r\n'));
    assert.deepEqual(Buffer.from(await marked.arrayBuffer()), expected);
    assert.equal((await Workbook.open(named(marked, 'marked.tsv'))).book.value({ row: 0, col: 1 }).text, long);
    const projected = await openSheetPreview(named(marked, 'marked.tsv'));
    assert.equal((await projected.previewWindow(0, range)).cells[0][1], long);
  }
});

test('reads complete short BOMless TSV without a final newline in either UTF-16 byte order', async () => {
  const bytes = Buffer.from('A\tB\nC\tD', 'utf16le');
  for (const content of [bytes, Buffer.from(bytes).swap16()]) {
    const input = named(content, 'tiny.tsv');
    const { book, info } = await Workbook.open(input);
    assert.deepEqual([info.height, info.width], [2, 2]);
    assert.equal(book.value({ row: 1, col: 1 }).text, 'D');
    assert.equal(await book.save(), input);
    const view = await openSheetPreview(input);
    assert.deepEqual((await view.previewWindow(0, { row: 0, column: 0, rows: 2, columns: 2 })).cells, [['A', 'B'], ['C', 'D']]);
  }
});

test('keeps literal UTF-8 NULs and rejects conflicting TSV byte-order evidence in both readers', async () => {
  const file = named('Code\tNote\r\n00017\tRidge\0East\r\n', 'literal.tsv');
  const { book } = await Workbook.open(file);
  assert.equal(book.value({ row: 1, col: 1 }).text, 'Ridge\0East');
  const preview = await openSheetPreview(file);
  assert.deepEqual((await preview.previewWindow(0, { row: 1, column: 0, rows: 1, columns: 2 })).cells, [['00017', 'Ridge\0East']]);

  const paired = Buffer.from('Code\tStation\r\n00017\tGreythorn\r\n00042\tRidge East\r\n', 'utf16le');
  const ambiguous = named(Buffer.concat([paired, Buffer.from(paired).swap16()]), 'ambiguous.tsv');
  await assert.rejects(Workbook.open(ambiguous), { issue: 'workbook-tsv-encoding' });
  await assert.rejects(openSheetPreview(ambiguous), { issue: 'workbook-tsv-encoding' });
});

test('keeps BOM-marked UTF-16 byte order in edited delimited copies', async () => {
  for (const { format, separator, bigEndian } of [
    { format: 'tsv', separator: '\t', bigEndian: false },
    { format: 'csv', separator: ',', bigEndian: true },
  ]) {
    const unicode = (text) => {
      const bytes = Buffer.from('\uFEFF' + text, 'utf16le');
      return bigEndian ? bytes.swap16() : bytes;
    };
    const header = ['Part', 'Location', 'Notes'].join(separator);
    const original = ['0017', 'München', 'Réception 受付'].join(separator);
    const file = named(unicode(`${header}\n${original}\n`), `dispatch.${format}`);
    const { book } = await Workbook.open(file);
    assert.equal(await book.save(), file);
    assert.equal(book.get(1, 1).raw, 'München');

    const edit = { row: 1, col: 1, type: 's', text: 'Zürich – 支店 🌐' };
    book.edit(edit);
    const expected = `${header}\r\n${['0017', edit.text, 'Réception 受付'].join(separator)}\r\n`;
    const saved = await book.save();
    assert.deepEqual(Buffer.from(await saved.arrayBuffer()), unicode(expected));
    const { book: reopened } = await Workbook.open(named(saved, file.name));
    assert.deepEqual([0, 1, 2].map((col) => reopened.get(1, col).raw), ['0017', edit.text, 'Réception 受付']);

    const converted = await book.convert({ format, scope: 'sheet' });
    assert.deepEqual(Buffer.from(await converted.blob.arrayBuffer()), Buffer.from('\uFEFF' + expected));
  }
});

test('preserves inactive protection markers and denies edits when a workbook or sheet lock is enabled', async () => {
  const { blob } = await makeExcel({ rows: [[string('Original value')]], width: 1 });
  const parts = await entries(blob);
  const workbook = 'xl/workbook.xml';
  const sheet = 'xl/worksheets/sheet1.xml';
  const originalWorkbook = parts.get(workbook);
  const originalSheet = parts.get(sheet);
  for (const [workbookMarker, sheetMarker, locked] of [
    ['<workbookProtection/>', '<sheetProtection/>', false],
    ['<workbookProtection lockStructure="0" lockWindows="false"/>', '<sheetProtection sheet="0" formatCells="1"/>', false],
    ['<workbookProtection lockStructure="1"/>', '', true],
    ['<workbookProtection lockRevision="true"/>', '', true],
    ['<workbookProtection lockWindows="on"/>', '', true],
    ['<workbookProtection/>', '<sheetProtection sheet="1"/>', true],
    ['', '<sheetProtection objects="true"/>', true],
  ]) {
    parts.set(workbook, originalWorkbook.replace('<sheets>', workbookMarker + '<sheets>'));
    parts.set(sheet, originalSheet.replace('</sheetData>', '</sheetData>' + sheetMarker));
    const { book } = await Workbook.open(named(await zip(parts)));
    const change = { row: 0, col: 0, text: 'Revised value' };
    assert.equal(book.info().protectedSheet, locked);
    if (locked) {
      assert.throws(() => book.paste(change), /protected/);
      continue;
    }
    book.paste(change);
    const copy = await entries(await book.save());
    assert.ok(copy.get(workbook).includes(workbookMarker));
    assert.ok(copy.get(sheet).includes(sheetMarker));
    const reopened = await Workbook.open(named(await zip(copy)));
    assert.equal(reopened.book.value(change).text, change.text);
  }
  await assert.rejects(ExcelBook.open(named('bad input')), /Format|zip|End/iu);
});

test('exports nested JSON fields and keeps long numeric tokens as Excel text', async () => {
  const rows = [
    { state: 'valid', value: parseJson('{"meta":{"id":12345678901234567890},"n":2.5,"active":true}') },
    { state: 'invalid' },
  ];
  const result = await exportRecords(rows, 'xlsx', [{ path: ['meta', 'id'], label: 'Identifier' },
    { path: ['n'], label: 'Total' }, { path: ['active'], label: 'Active' }], () => {}, () => {});
  assert.equal(result.written, 1);
  assert.equal(result.skipped, 1);
  const { book } = await Workbook.open(named(result.blob));
  assert.deepEqual(book.value({ row: 1, col: 0 }).cell, string('12345678901234567890'));
  assert.deepEqual(book.value({ row: 1, col: 1 }).cell, { type: 'n', raw: '2.5' });
  assert.equal(book.value({ row: 1, col: 2 }).text, 'TRUE');
});

for (const bookSST of [true, false]) {
  test(`preserves literal uppercase X codes in ${bookSST ? 'shared' : 'plain'} worksheet strings`, async () => {
    const { read, utils, write } = await import('xlsx');
    // Match XlsxWriter's literal part numbers and the quoting used by older FellowEra exports.
    const stored = ['Unit_X0041_Spare', 'AA_XBEeF_Z', 'A_XD800_Z', '_x005F_X0041_', '_x005f_x0041_', 'A_x000d_B', 'A_x000D_B'];
    const expected = ['Unit_X0041_Spare', 'AA_XBEeF_Z', 'A_XD800_Z', '_X0041_', '_x0041_', 'A\rB', 'A\rB'];
    const source = utils.book_new();
    utils.book_append_sheet(source, utils.aoa_to_sheet([stored]), 'Parts');
    const file = new File([write(source, { type: 'buffer', bookType: 'xlsx', bookSST })], 'parts.xlsx');
    const preview = await openSheetPreview(file);
    const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 1, columns: stored.length });
    assert.deepEqual(window.cells, [expected]);

    const { book } = await Workbook.open(file);
    const values = sheet => stored.map((_, column) => sheet.get(0, column).raw);
    assert.deepEqual(values(book), expected);
    const copy = await book.convert({ format: 'xlsx', scope: 'sheet' });
    assert.deepEqual(values((await Workbook.open(new File([copy.blob], 'copy.xlsx'))).book), expected);
    // SheetJS also treats uppercase X as an escape. The writer must still quote it.
    const check = read(await copy.blob.arrayBuffer(), { type: 'array' });
    assert.equal(check.Sheets[check.SheetNames[0]].A1.v, expected[0]);

    book.edit({ row: 0, col: 0, type: 's', text: 'Revised_X0042_Part' });
    const saved = new File([await book.save()], 'edited.xlsx');
    assert.deepEqual(values((await Workbook.open(saved)).book), ['Revised_X0042_Part', ...expected.slice(1)]);
  });
}

test('preserves overlapping literal Excel escapes and actual control characters in XLSX text', async () => {
  const fields = ['part', 'memo', 'detail'];
  const values = [
    ['0042', 'handoff _x005F_x000D_', 'North & East\r\nSouth'],
    ['0017', '_x000A_x000D_x0009_', 'Zone 😀 _x000D_ ends'],
    ['0098', '_x000D__x000A_', 'Owner\rCarry\u0007'],
    ['0073', '_x000D\r', '_x0007\u0007'],
    ['0086', '_X005F\u0007', '_x0009\t'],
  ];
  const rows = values.map((row) => ({ state: 'valid',
    value: parseJson(JSON.stringify(Object.fromEntries(fields.map((key, col) => [key, row[col]])))) }));
  const { blob } = await exportRecords(rows, 'xlsx', fields.map((label) => ({ path: [label], label })), () => {}, () => {});
  const { book } = await Workbook.open(named(blob));
  assert.deepEqual(values.map((row, index) => row.map((_, col) => book.get(index + 1, col)?.raw)), values);
  const edit = { row: 1, col: 1, type: 's', text: 'Edited _X000D_x0009_ plus _x005F\u0007' };
  book.edit(edit);
  const { book: reopened } = await Workbook.open(named(await book.save()));
  assert.equal(reopened.value(edit).text, edit.text);
  assert.equal(reopened.get(1, 2).raw, values[0][2]);
});

test('projects only selected workbook columns across sparse ranges without losing source row numbers', async () => {
  const { blob } = await makeExcel({ rows: [[string('Preview')]], width: 1 });
  const parts = await entries(blob);
  parts.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData>' +
    '<row r="11"><c r="B11" t="inlineStr"><is><t>0010</t></is></c><c r="C11"><v>72</v></c></row>' +
    '<row r="20"><c r="G20"><v>8</v></c></row>' +
    '<row r="850007"><c r="B850007" t="inlineStr"><is><t>0020</t></is></c><c r="D850007" t="inlineStr"><is><t>复核</t></is></c></row>' +
    '</sheetData></worksheet>');
  const excel = await openSheetPreview(named(await zip(parts), 'workflow.xlsm'));
  const range = { first: 1, last: 900000, columns: [1, 3], limit: 2 };
  assert.deepEqual(await excel.projectRows(0, range), { rows: [
    { row: 10, values: ['0010', ''] }, { row: 850006, values: ['0020', '复核'] },
  ], overflow: false });
  assert.equal((await excel.projectRows(0, { ...range, limit: 1 })).overflow, true);
  const csv = await openSheetPreview(named('Id,Label,Next\r\n0001,Open,"0002,0003"\r\n, ,\r\n0002,Close,\r\n', 'workflow.csv'));
  assert.deepEqual(await csv.projectRows(0, { first: 1, last: 4, columns: [2, 0], limit: 2 }), { rows: [
    { row: 1, values: ['0002,0003', '0001'] }, { row: 3, values: ['', '0002'] },
  ], overflow: false });
});

test('projects unrounded numeric cells beside their display strings and keeps gaps and literal IDs', async () => {
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Values', rows: [[string('Preview')]], width: 3, layout: {} }] });
  const parts = await entries(blob);
  parts.set('xl/styles.xml', '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="3"/><xf numFmtId="10"/></cellXfs></styleSheet>');
  parts.set('xl/worksheets/sheet1.xml', '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="inlineStr"><is><t>0010</t></is></c><c r="B1" s="1"><v>123456.789</v></c><c r="C1" s="2"><v>0.1234567</v></c></row>' +
    '<row r="3"><c r="A3" t="inlineStr"><is><t>0011</t></is></c><c r="C3" t="e"><v>#N/A</v></c></row>' +
    '</sheetData></worksheet>');
  const excel = await openSheetPreview(named(await zip(parts)));
  const range = { first: 0, last: 2, columns: [2, 0, 1], limit: 2, includeNumbers: true };
  assert.deepEqual(await excel.projectRows(0, range), { overflow: false, rows: [
    { row: 0, values: ['12.35%', '0010', '123,457'], numbers: [.1234567, null, 123456.789] },
    { row: 2, values: ['#N/A', '0011', ''], numbers: [null, null, null] },
  ] });
  const csv = await openSheetPreview(named('Trace,Value\nB,0\nA,-2.5e-3\nB,\nA,1e309\n', 'sample.csv'));
  assert.deepEqual((await csv.projectRows(0, { ...range, first: 1, last: 4, columns: [1, 0], limit: 4 })).rows, [
    { row: 1, values: ['0', 'B'], numbers: [0, null] },
    { row: 2, values: ['-2.5e-3', 'A'], numbers: [-.0025, null] },
    { row: 3, values: ['', 'B'], numbers: [null, null] },
    { row: 4, values: ['1e309', 'A'], numbers: [null, null] },
  ]);
  const { utils, write } = await import('xlsx');
  const legacyBook = utils.book_new();
  const legacySheet = utils.aoa_to_sheet([['0010', 123456.789]]);
  legacySheet.B1.z = '#,##0';
  utils.book_append_sheet(legacyBook, legacySheet, 'Values');
  const legacy = await openSheetPreview(named(write(legacyBook, { bookType: 'biff8', type: 'array' }), 'source.xls'));
  assert.deepEqual((await legacy.projectRows(0, { ...range, columns: [0, 1] })).rows, [
    { row: 0, values: ['0010', '123,457'], numbers: [null, 123456.789] },
  ]);
});


test('projects the same calendar times from both Excel epochs, legacy workbooks and year-month-day text', async () => {
  const files = [calendarWorkbook(), calendarWorkbook(true), calendarWorkbook(false, true), calendarWorkbook(true, true),
    await regionalCalendarWorkbook(), new File([calendarCsv], 'time.csv')];
  const range = { first: 1, last: 5, columns: [1, 0], dateColumn: 0, limit: 16, includeNumbers: true };
  for (const file of files) {
    const reader = await openSheetPreview(file);
    const { rows } = await reader.projectRows(0, range);
    assert.deepEqual(rows.map(({ date }) => date), [...sampleTimes.map(Date.parse), null, null], file.name);
    assert.deepEqual(rows.map(({ numbers: [value] }) => value), [4, 7, 5, 9, 8]);
    const earlier = await reader.projectRows(0, { ...range, dateColumn: undefined });
    assert.equal(Object.hasOwn(earlier.rows[0], 'date'), false);
  }
  assert.equal(readCalendarText('01/02/2024'), null);
  assert.equal(readCalendarText('2024-02-30'), null);
  assert.equal(readCalendarText('2024-01-03T01:30:00.125-07:00'), Date.parse('2024-01-03T08:30:00.125Z'));
  assert.equal(worksheetDate({ type: 'n', raw: 60 }, 14), null);
  assert.equal(worksheetDate({ type: 'n', raw: 45293 }, 52), null);
  assert.equal(worksheetDate({ type: 'n', raw: 45293 }, 31), Date.parse('2024-01-02T00:00:00Z'));
  assert.equal(worksheetDate({ type: 'n', raw: 0 }, 14, true), Date.parse('1904-01-01T00:00:00Z'));
});

test('uses local Excel code pages consistently for grid, worksheet previews and explicit UTF-8 copies', async () => {
  const fixtures = [
    ['ja', 'shift_jis', '東京（本社）', 'k4yLnoFplnuO0IFq'],
    ['ja', 'shift_jis', '予算（円）', 'l1yOWoFpiX6Bag=='],
    ['ja', 'shift_jis', '東京、京都、大阪。', 'k4yLnoFBi56Tc4FBkeWN44FC'],
    ['ja', 'shift_jis', '売上：￥５００', 'lISP44FGgY+CVIJPgk8='],
    ['ja', 'shift_jis', '山田太郎', 'jlKTY5G+mFk='],
    ['ko-KR', 'euc-kr', '홍길동', 'yKux5rW/'],
    ['zh-Hant', 'big5', '職員編號', 'wr6t+71zuLk='],
    ['zh-TW', 'big5', '職員編號', 'wr6t+71zuLk='],
    ['ru', 'windows-1251', 'Иванов', 'yOLg7e7i'],
    ['th', 'windows-874', 'สมชาย', 'ysGq0sI='],
    ['tr', 'windows-1254', 'İstanbul', '3XN0YW5idWw='],
    ['zh-CN', 'gb18030', '仓库', 'sta/4g=='],
    ['en', 'windows-1252', 'München', 'TfxuY2hlbg=='],
    ['ar', 'windows-1256', 'السلام', 'x+HT4cfj'],
    ['he', 'windows-1255', 'שלום', '+ezl7Q=='],
    ['pl', 'windows-1250', 'Łódź', 'o/Nknw=='],
    ['el', 'windows-1253', 'Αθήνα', 'weje7eE='],
    ['uk', 'windows-1251', 'Київ', 'yui/4g=='],
    ['lt', 'windows-1257', 'Vilnių', 'Vmlsbmn4'],
    ['vi', 'windows-1258', 'Đà', '0OA='],
  ];
  for (const [locale, encoding, name, base64] of fixtures) {
    for (const [suffix, separator] of [['csv', ','], ['tsv', '\t']]) {
      const prefix = 'id' + separator + 'name\r\n0001' + separator;
      const file = named(Buffer.concat([Buffer.from(prefix), Buffer.from(base64, 'base64')]), 'members.' + suffix);
      const languages = [locale, 'en-US'];
      const { book, info } = await Workbook.open(file, undefined, languages);
      assert.equal(info.textEncoding, encoding, locale);
      assert.equal(book.value({ row: 1, col: 1 }).text, name);
      assert.ok(info.encodingExamples[encoding].includes(name));
      assert.equal(await book.save(), file);
      const { blob } = await book.utf8Copy({ encoding });
      assert.equal(await blob.text(), prefix + name);
      const preview = await openSheetPreview(file, languages);
      const page = await preview.previewWindow(0, { row: 1, column: 0, rows: 1, columns: 2 });
      assert.deepEqual(page.cells, [['0001', name]]);
    }
  }
});

test('legacy encoding previews include late non-ASCII fields and manual choices without overriding valid Unicode', async () => {
  const prefix = 'id,name\n' + '1,North\n'.repeat(1000) + '2,';
  const file = named(Buffer.concat([Buffer.from(prefix), Buffer.from('u7PFxMLAz7o=', 'base64')]), 'members.csv');
  const { book, info } = await Workbook.open(file, undefined, ['en']);
  assert.ok(info.encodingExamples['euc-jp'].includes('山田太郎'));
  assert.equal(await (await book.utf8Copy({ encoding: 'euc-jp' })).blob.text(), prefix + '山田太郎');
  for (const bom of ['', '\uFEFF']) {
    const csv = named(Buffer.from(bom + prefix + '山田太郎'), 'names.csv');
    const opened = await Workbook.open(csv, undefined, ['ja', 'zh-TW']);
    assert.equal(opened.info.textEncoding, 'utf-8');
    assert.equal(opened.book.value({ row: 1001, col: 1 }).text, '山田太郎');
  }
});

test('recognizes millisecond timestamps serialized to 16 significant digits without rounding sub-milliseconds', () => {
  // 12:34:56.800001 is close to, but distinct from, the serialized whole millisecond.
  assert.equal(worksheetCalendar({ raw: '45351.52426851853', calendarStyle: 'date-time' }, false, true), null);
  for (const [raw, date1904, expected] of [
    ['45351.52426847223', false, '2024-02-29 12:34:56.796'],
    ['43889.52426847223', true, '2024-02-29 12:34:56.796'],
    ['1313471.934570312', true, '5500-02-28 22:25:46.875'],
  ]) {
    const cell = { raw, calendarStyle: 'date-time' };
    assert.equal(worksheetCalendar(cell, date1904, true), expected);
    assert.equal(worksheetCalendar(cell, date1904), null);
    const fraction = String(Number(raw) + .25 / 86_400_000);
    assert.equal(worksheetCalendar({ ...cell, raw: fraction }, date1904, true), null);
  }
});

test('reads BOMless UTF-16 TSV when most worksheet text is outside ASCII', async () => {
  const rows = [['名称', '数量'], ['東京', '一'], ['大阪', '二']];
  const text = rows.map(row => row.join('\t')).join('\n');
  const range = { row: 0, column: 0, rows: 3, columns: 2 };
  for (const encoding of ['utf-16le', 'utf-16be']) {
    const bytes = Buffer.from(text, 'utf16le');
    const input = named(encoding === 'utf-16le' ? bytes : bytes.swap16(), 'regional.tsv');
    const { book, info } = await Workbook.open(input);
    assert.deepEqual([info.textEncoding, info.height, info.width], [encoding, 3, 2]);
    assert.deepEqual((await (await openSheetPreview(input)).previewWindow(0, range)).cells, rows);
    assert.equal(await book.save(), input);
    book.edit({ row: 2, col: 0, text: '京都' });
    const saved = await book.save();
    const reopened = await Workbook.open(named(saved, 'edited.tsv'));
    assert.equal(reopened.info.textEncoding, encoding);
    assert.equal(reopened.book.get(2, 0).raw, '京都');
    assert.equal(reopened.book.get(1, 1).raw, '一');
  }
});

test('paired NULs after delimiters alone do not override valid UTF-8 worksheet text', async () => {
  for (const [text, b1, a2] of [
    ['AB\t\0CD\n\0EF\t\0GH\n\0', '\0CD', '\0EF'],
    ['\0A\t\0\0B\n\0\0C\t\0\0D', '\0\0B', '\0\0C'],
  ]) {
    const { book, info } = await Workbook.open(named(text, 'literal.tsv'));
    assert.equal(info.textEncoding, 'utf-8');
    assert.equal(book.get(0, 1).raw, b1);
    assert.equal(book.get(1, 0).raw, a2);
  }
});

test('incomplete or inconsistent UTF-16 grids with non-ASCII labels still need an explicit encoding', async () => {
  const text = '名称\t数量\n東京\t一\n大阪\t二';
  for (const bytes of [Buffer.from(text, 'utf16le').subarray(0, -1),
    Buffer.from(text + '\ud800', 'utf16le'), Buffer.from(text + '\t二', 'utf16le')]) {
    const file = named(bytes, 'damaged.tsv');
    await assert.rejects(Workbook.open(file), { issue: 'workbook-tsv-encoding' });
    await assert.rejects(openSheetPreview(file), { issue: 'workbook-tsv-encoding' });
  }
});

test('keeps international dialing prefixes in contact columns without disabling numeric exports', async () => {
  const headers = ['Phone 1 - Value', 'Telefonnummer', 'رقم الهاتف', 'PhoneNumber', 'Телефон', 'Phone charges', 'Calls'];
  const rows = [headers, ...[0, 1].map(n => [...Array(5).fill('+1202555011' + n), '+10.50', '12'])];
  const file = named(rows.map(row => row.join(',')).join('\r\n'), 'contacts.csv');
  const { book, info } = await Workbook.open(file);
  const opts = { scope: 'sheet', header: true, decimal: '.', revision: info.revision };
  assert.deepEqual(book.previewColumnTypes(opts).map(c => c.col), [5, 6]);
  assert.deepEqual(book.previewColumnTypes({ ...opts, scope: 'range', header: false, range: 'A2:E3' }), []);
  const { blob } = await book.convert({ ...opts, format: 'xlsx', columnTypes: { revision: info.revision, textColumns: [] } });
  const { book: saved } = await Workbook.open(named(blob));
  for (let col = 0; col < 5; col++) assert.deepEqual(saved.get(1, col), string(rows[1][col]));
  assert.deepEqual(saved.get(1, 5), { type: 'n', raw: '10.5' });
  assert.deepEqual(saved.get(1, 6), { type: 'n', raw: '12' });
  assert.equal(await book.save(), file);
});

test('clips Excel column previews at visible character boundaries and preserves the full source headings', async () => {
  const stem = 'A'.repeat(79);
  const labels = [stem + '👩🏽‍🔬 rate', stem + 'e\u0301 total'];
  const { book, info } = await Workbook.open(named(labels.join(';') + '\n3;4,25\n5;6,75', 'amounts.csv'));
  const { columns, suggestion } = book.previewColumnTypes({
    scope: 'sheet', header: true, decimal: '.', revision: info.revision, suggestDecimal: true,
  });
  assert.equal(columns[0].label, stem);
  assert.equal(suggestion.label, stem);
  assert.deepEqual([0, 1].map(col => book.get(0, col).raw), labels);
});

test('clears inline array and data table results on save without turning missing values into empty strings in copies', async () => {
  const { blob } = await makeExcel({ rows: [[string('Source')]], width: 1 });
  const parts = await entries(blob);
  const sheet = 'xl/worksheets/sheet1.xml';
  const data = async workbook => (await (await workbook.convert({ format: 'jsonl', scope: 'sheet' })).blob.text())
    .trim().split('\n').map(line => JSON.parse(line));
  for (const formula of ['<f t="array" ref="B1:B2">A1:A2&amp;"-store"</f>', '<f t="dataTable" ref="B1:B2" r1="A1"/>']) {
    parts.set(sheet, '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Central</t></is></c>' +
      '<c r="B1" t="str">' + formula + '<v>Central-store</v></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>West</t></is></c>' +
      '<c r="B2" t="inlineStr"><is><t>West-store</t></is></c>' +
      '<c r="C2" t="inlineStr"><is><t>manual</t></is></c><c r="D2" t="inlineStr"><is><t/></is></c></row>' +
      '</sheetData></worksheet>');
    const source = named(await zip(parts));
    const { book } = await Workbook.open(source);
    assert.equal(book.get(1, 1).raw, 'West-store');
    assert.equal(await book.save(), source);
    book.edit({ row: 1, col: 0, text: 'East', type: 's' });
    const expected = [['Central', null, null, null], ['East', null, 'manual', '']];
    assert.deepEqual(await data(book), expected);
    const saved = await book.save();
    assert.ok((await entries(saved)).get(sheet).includes(formula));
    const copy = await book.convert({ format: 'xlsx', scope: 'sheet' });
    for (const file of [saved, copy.blob]) {
      const reopened = await Workbook.open(named(file));
      assert.deepEqual(await data(reopened.book), expected);
    }
  }
});
