import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultDiagramLayers } from '../src/diagram/layers.js';
import { diagramFile, parseDiagram, withEditedLabel } from '../src/diagram/model.js';
import { planWorksheetFlow, suggestWorkflowColumns, workflowColumns, worksheetSource } from '../src/diagram/worksheet-flow.js';
import { planWorksheetRefresh } from '../src/diagram/worksheet-refresh.js';
import { planWorksheetPlot, plotColumns, suggestPlotColumns } from '../src/diagram/worksheet-plot.js';
import { readPlotSource } from '../src/diagram/worksheet-plot-source.js';
import { hideBiffRows } from './worksheet-biff-rows.mjs';
import { worksheetHeadings } from '../src/diagram/worksheet-range.js';
import { openSheetPreview } from '../src/spreadsheet/sheet-preview.js';

const id = 'a'.repeat(32);
const csv = 'ID,Title,Next,Connector Label,Shape\r\nA,Inspect,"B,C","Yes,No",Decision\r\nB,Proceed,,,Process\r\nC,Return,,,End';

async function workflow(text, includeHidden = false) {
  const book = await openSheetPreview(new File([text], 'Flow.csv'));
  const page = await book.previewWindow(0, { row: 0, column: 0, rows: 1, columns: 5 });
  const [headers] = page.cells;
  const mapping = suggestWorkflowColumns(headers);
  const columns = workflowColumns(mapping);
  const data = await book.projectRows(0, { first: 1, last: 3, columns, limit: 10 });
  const source = worksheetSource(page, book.sheets[0], { top: 0, left: 0, bottom: 3, right: 4 }, headers, mapping, includeHidden);
  return planWorksheetFlow(data, columns, mapping, { identity: { id, source } });
}

test('restores explicit visibility choices and rejects malformed worksheet bindings', async () => {
  const { items } = await workflow(csv, true);
  const saved = JSON.parse(await diagramFile({ objects: items }).text());
  const source = parseDiagram(JSON.stringify(saved)).objects[0].worksheet.source;
  assert.equal(source.includeHidden, true);
  const plot = { sheet: 0, range: source.range, mode: 'line', mapping: { x: 0, y: 1 } };
  const read = (options) => readPlotSource({ plot: { ...plot, ...options } }, () => true).plot;
  assert.equal(read({}).includeHidden, undefined);
  assert.equal(read({ includeHidden: true }).includeHidden, true);
  assert.equal(read({ sourceEncoding: 'windows-1251' }).sourceEncoding, 'windows-1251');
  assert.throws(() => read({ sourceEncoding: 'unknown' }), /Invalid worksheet plot source/u);
  for (const includeHidden of ['false', 1, null]) {
    saved.objects[0].worksheet.source.includeHidden = includeHidden;
    assert.throws(() => parseDiagram(JSON.stringify(saved)), /Invalid worksheet workflow source/u);
    assert.throws(() => read({ includeHidden }), /Invalid worksheet plot source/u);
  }
});

test('parses one Windows newline per connector and preserves an intentionally empty label', async () => {
  for (const separator of ['\r\n', '\n', '\r', ';', ',']) {
    const { issues, items } = await workflow(csv.replace('Yes,No', 'Yes' + separator + 'No'));
    assert.equal(issues, undefined);
    assert.deepEqual(items.filter(item => item.kind === 'edge').map(item => item.label), ['Yes', 'No']);
  }
  const { items } = await workflow(csv.replace('Yes,No', ',No'));
  assert.deepEqual(items.filter(item => item.kind === 'edge').map(item => item.label), ['', 'No']);
  const invalid = await workflow(csv.replace('Yes,No', 'Yes\r\n\r\nNo'));
  assert.equal(invalid.issues[0].code, 'labelCount');
});

test('accepts a worksheet catching up to an edited label or shape before the next revision', async () => {
  const { items } = await workflow(csv);
  const update = (prior, incoming) => planWorksheetRefresh(prior, defaultDiagramLayers, id, incoming);
  for (const [field, before, manual, next] of [
    ['label', 'Proceed', 'Packing', 'Shipped'], ['label', 'Yes', 'Accept', 'Go'], ['shape', 'rounded', 'diamond', 'document'],
  ]) {
    const edited = items.map(item => item[field] !== before ? item :
      field === 'label' ? withEditedLabel(item, manual) : { ...item, shape: manual });
    const change = value => workflow(csv.replace(field === 'label' ? before : 'Process', value));
    const synced = (await change(manual)).items;
    const alignment = update(edited, synced);
    assert.equal(alignment.changed, true, manual);
    assert.deepEqual(alignment.changes, []);
    const saved = parseDiagram(await diagramFile({ objects: alignment.objects }).text()).objects;
    assert.equal(update(saved, synced).changed, false);
    const revised = (await change(next)).items;
    assert.ok(update(saved, revised).objects.some(item => item[field] === next));
    assert.ok(update(edited, revised).objects.some(item => item[field] === manual));
  }
});

test('does not accept the start of an oversized cell as a successor or a numeric sample', async () => {
  const large = '1' + ' '.repeat(4100) + 'x';
  const { issues } = await workflow(csv.replace('B,C', 'B' + ' '.repeat(4100) + ',C').replace('Yes,No', 'Yes'));
  assert.deepEqual(issues, [{ code: 'longCell', row: 1, column: 2 }]);
  const book = await openSheetPreview(new File(['X,Y\n0,3\n1,' + large + '\n'], 'data.csv'));
  const mapping = suggestPlotColumns(['X', 'Y'], 0);
  const columns = plotColumns(mapping);
  const data = await book.projectRows(0, { first: 1, last: 2, columns, limit: 2, includeNumbers: true });
  assert.equal(data.rows[1].numbers[1], null);
  assert.deepEqual(planWorksheetPlot(data, columns, mapping).issues, [{ code: 'longCell', row: 2, column: 1 }]);
});

async function workbook(bookType) {
  const { CFB, utils, write } = await import('xlsx');
  const sheet = utils.aoa_to_sheet([
    ['Title', 'X', 'Signal', 'Signal', 'ID', 'Title'],
    ['Ignore', 1, 100, 7, 'A', 'Pack'], ['Hidden', 2, 101, 999, 'B', 'Rejected'],
    [], ['Ignore', 3, 102, 8, 'C', 'Ship'],
    [null, 4, 103, 92, 'D', 'Hold'],
  ]);
  sheet['!cols'] = [{ hidden: true }, {}, { hidden: true }];
  sheet['!rows'] = [];
  sheet['!rows'][2] = { hidden: true };
  sheet['!merges'] = [utils.decode_range('C6:D6')];
  const data = utils.book_new();
  utils.book_append_sheet(data, sheet, 'Data');
  const bytes = write(data, { type: 'buffer', bookType, cellStyles: true });
  return openSheetPreview(bookType === 'biff8' ? new File([hideBiffRows(CFB, bytes, [2])], 'data.xls') : new File([bytes], 'data.xlsx'));
}

for (const format of ['xlsx', 'biff8']) {
  test(format + ' filters before the projection budget and keeps the physical row and column numbers', async () => {
    const book = await workbook(format);
    const window = await book.previewWindow(0, { row: 0, column: 0, rows: 1, columns: 6, includeMerges: true, visibilityEnd: 4 });
    const range = { first: 1, last: 4, columns: [1, 2, 3], limit: 2, includeNumbers: true };
    const visible = await book.projectRows(0, range);
    assert.equal(visible.overflow, false);
    assert.deepEqual(visible.rows.map(({ row, numbers }) => [row, ...numbers]), [[1, 1, null, 7], [4, 3, null, 8]]);
    assert.equal(window.hasHiddenRows, true);
    assert.equal((await book.previewWindow(0, { row: 0, column: 0, rows: 1, columns: 6, includeMerges: true, visibilityEnd: 1 })).hasHiddenRows, undefined);
    const headers = worksheetHeadings(window, false);
    assert.deepEqual(headers, [null, 'X', null, 'Signal', 'ID', 'Title']);
    assert.deepEqual(worksheetHeadings(window, true), window.cells[0]);
    assert.deepEqual(worksheetHeadings({ ...window, hiddenRows: [0] }, false), []);
    const chart = suggestPlotColumns(headers, 0);
    assert.equal(chart.x, 1);
    assert.equal(chart.y, 3);
    const flow = suggestWorkflowColumns(headers);
    assert.equal(flow.id, 4);
    assert.equal(flow.label, 5);
    const work = await book.projectRows(0, { ...range, includeNumbers: false, columns: [4, 5] });
    assert.deepEqual(work.rows.map(({ values }) => values), [['A', 'Pack'], ['C', 'Ship']]);
    const all = await book.projectRows(0, { ...range, limit: 3, includeHidden: true });
    assert.deepEqual(all.rows.map(({ numbers }) => numbers), [[1,100,7],[2,101,999],[3,102,8]]);
  });

  test(format + ' does not plot a dormant value covered by a merged cell', async () => {
    const book = await workbook(format);
    const masked = await book.previewWindow(0, { row: 5, column: 1, rows: 1, columns: 3, includeMerges: true });
    assert.equal(masked.cells[0][2], '');
    for (const includeHidden of [false, true]) {
      const result = await book.projectRows(0, { first: 5, last: 5, columns: [1, 3], includeHidden, limit: 1, includeNumbers: true });
      assert.deepEqual(result.rows[0].numbers, [4, null]);
      assert.deepEqual(result.rows[0].values, ['4', '']);
    }
  });
}

test('suggests physical X and Y columns across sparse worksheet headers', () => {
  for (const [headers, axes] of [
    [['Weight', '', 'Reading'], [2, 4]], [['Y', 'Weight'], [3, 2]], [['Y', 'X'], [3, 2]],
    [[null, 'X', ''], [3, 4]], [['Y', null], [null, 2]], [['', ''], [2, 3]],
  ]) {
    const { x, y } = suggestPlotColumns(headers, 2);
    assert.deepEqual([x, y], axes);
  }
});

test('keeps distinct category ticks and legends after shortening or Unicode normalization', () => {
  const names = ['Café', 'Cafe\u0301', 'Café (2)', 'Department of Physics Experiment A', 'Department of Physics Experiment B'];
  const rows = names.map((name, i) => ({ row: i + 1, values: [name, String(i), name], numbers: [null, i, null] }));
  const plan = planWorksheetPlot({ rows }, [0, 1, 2], { x: 0, y: 1, series: 2 }, { mode: 'column', scales: { x: 'category' } });
  assert.deepEqual(plan.unitPoints.map(point => point.xText), names);
  assert.equal(new Set(plan.unitPoints.map(point => point.series.normalize())).size, names.length);
  const shortened = plan.items.filter(item => item.kind === 'text' && item.label.startsWith('Department') && item.label.includes('…'));
  assert.equal(new Set(shortened.map(item => item.label)).size, 2);
  assert.ok(shortened.every(item => item.label.length <= 32));
});
