import assert from 'node:assert/strict';
import test from 'node:test';
import { utils, write } from 'xlsx';
import { figureScene } from '../src/diagram/scene.js';
import { planWorksheetPlot } from '../src/diagram/worksheet-plot.js';
import { openSheetPreview } from '../src/spreadsheet/sheet-preview.js';

const columns = [0, 1, 2];
const byGroup = { x: 0, y: 1, series: 2 };
const categorical = { mode: 'column', scales: { x: 'category' } };

async function measurements(type) {
  const sheet = utils.aoa_to_sheet([['Time', 'Signal', 'Group'], [1, 10, 2.01], [1, 11, 2.02], [2, 12, 2.01], [2, 13, 2.02]]);
  for (const cell of ['C2', 'C3', 'C4', 'C5']) sheet[cell].z = '0.0';
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, 'Levels');
  const file = new File([write(book, { type: 'buffer', bookType: type })], type === 'xlsx' ? 'levels.xlsx' : 'levels.xls');
  const reader = await openSheetPreview(file);
  const data = await reader.projectRows(0, { columns, first: 1, last: 4, limit: 4, includeNumbers: true });
  assert.deepEqual(data.rows.map(({ values }) => values[2]), Array(4).fill('2.0'));
  return data;
}

for (const type of ['xlsx', 'biff8']) {
  test(type + ' plots distinct group numbers that round to one caption without joining their lines', async () => {
    const data = await measurements(type);
    const plot = planWorksheetPlot(data, columns, byGroup);
    assert.deepEqual(plot.issues, []);
    assert.deepEqual(plot.unitPoints.map(({ series, y }) => [series, y]), [['2.01', 10], ['2.01', 12], ['2.02', 11], ['2.02', 13]]);
    assert.deepEqual(plot.items.filter(item => item.weight === 2.4).map(item => item.contours[0].commands.length), [2, 2]);
    const labels = figureScene(plot.items).flatMap(item => item.labels.map(label => label.value));
    for (const name of ['2.01', '2.02']) assert.ok(labels.includes(name));
    const stacked = planWorksheetPlot(data, columns, byGroup, { layout: 'stacked' });
    assert.ok(stacked.items.some(item => item.label === '2.01 · Y'));
    assert.ok(stacked.items.some(item => item.label === '2.02 · Y'));
  });

  test(type + ' separates rounded categories and still rejects a true duplicate in the same series', async () => {
    const { rows } = await measurements(type);
    const mapping = { x: 2, y: 1 };
    const plot = planWorksheetPlot({ rows: rows.slice(0, 2) }, columns, mapping, categorical);
    assert.deepEqual(plot.issues, []);
    assert.deepEqual(plot.unitPoints.map(({ x, xText }) => [x, xText]), [[0, '2.01'], [1, '2.02']]);
    assert.ok(plot.unitPoints[0].plotX < plot.unitPoints[1].plotX);
    for (const label of ['2.01', '2.02']) assert.ok(plot.items.some(item => item.label === label));
    const repeated = planWorksheetPlot({ rows: rows.slice(0, 3) }, columns, mapping, categorical);
    assert.deepEqual(repeated.issues, [{ code: 'duplicateColumn', row: 3, column: 2 }]);
    const single = planWorksheetPlot({ rows: [rows[0], rows[2]] }, columns, byGroup);
    assert.deepEqual(single.unitPoints.map(point => point.series), ['2.0', '2.0']);
  });
}

test('keeps the original spelling of numeric CSV group and category labels', async () => {
  const csv = 'Time,Signal,Group\n1,10,001\n1,11,1\n1,12,1.0\n';
  const reader = await openSheetPreview(new File([csv], 'codes.csv'));
  const data = await reader.projectRows(0, { columns, first: 1, last: 3, limit: 3, includeNumbers: true });
  const expected = ['001', '1', '1.0'];
  const groups = planWorksheetPlot(data, columns, byGroup);
  assert.deepEqual(groups.unitPoints.map(point => point.series), expected);
  const categories = planWorksheetPlot(data, columns, { x: 2, y: 1 }, categorical);
  assert.deepEqual(categories.unitPoints.map(point => point.xText), expected);
});

test('keeps spaces inside quoted CSV keys while distinguishing the printed captions', async () => {
  const csv = 'Time,Signal,Group\n1,10,"A"\n1,11," A"\n1,12,"A (2)"\n2,13," A"';
  const reader = await openSheetPreview(new File([csv], 'codes.csv'));
  const data = await reader.projectRows(0, { columns, first: 1, last: 4, limit: 4, includeNumbers: true });
  const groups = planWorksheetPlot(data, columns, byGroup);
  assert.equal(groups.series, 3);
  assert.deepEqual(groups.unitPoints.map(point => [point.series, point.y]), [['A', 10], ['A (3)', 11], ['A (3)', 13], ['A (2)', 12]]);
  const categories = planWorksheetPlot({ rows: data.rows.slice(0, 3) }, columns, { x: 2, y: 1 }, categorical);
  assert.deepEqual(categories.issues, []);
  assert.deepEqual(categories.unitPoints.map(point => point.xText), ['A', ' A', 'A (2)']);
  for (const label of ['A', 'A (3)', 'A (2)']) assert.ok(categories.items.some(item => item.label === label));
});

test('keeps units and literal names distinct even when a literal matches a generated caption', () => {
  const rows = [[2.01, '2.0 V'], [2.02, '2.0 V'], [null, '2.0 V [2.01]'], [null, '2.0 V']].map(([key, text], i) =>
    ({ row: i + 1, values: ['1', String(i), text], numbers: [1, i, key] }));
  const plot = planWorksheetPlot({ rows }, columns, byGroup, { mode: 'column' });
  assert.deepEqual(plot.issues, []);
  const labels = plot.unitPoints.map(point => point.series);
  assert.equal(new Set(labels).size, 4);
  assert.deepEqual(labels.slice(2), ['2.0 V [2.01]', '2.0 V']);
  assert.match(labels[0], /2\.0 V.*2\.01/u);
  assert.match(labels[1], /2\.0 V.*2\.02/u);
  for (const name of labels) assert.ok(plot.items.some(item => item.label === name));
});

test('fits the distinguishing numbers into chart labels and keeps the original series length limit', () => {
  const input = label => [2.01, 2.02].map((key, i) =>
    ({ row: i + 1, values: ['1', String(i), label], numbers: [1, i, key] }));
  const caption = '2.0 V at the output of the second sensor';
  assert.equal(caption.length, 40);
  const rows = input(caption);
  const series = planWorksheetPlot({ rows }, columns, byGroup);
  const categories = planWorksheetPlot({ rows }, columns, { x: 2, y: 1 }, categorical);
  for (const [plot, field, limit] of [[series, 'series', 40], [categories, 'xText', 32]]) {
    assert.deepEqual(plot.issues, []);
    for (const [index, point] of plot.unitPoints.entries()) {
      const name = point[field];
      assert.ok(name.length <= limit && name.includes('2.0 V') && name.includes(String(rows[index].numbers[2])));
      assert.ok(plot.items.some(item => item.label === name));
    }
  }
  const tooLong = planWorksheetPlot({ rows: input(caption + '!') }, columns, byGroup);
  assert.deepEqual(tooLong.issues.map(issue => issue.code), ['longSeries', 'longSeries', 'empty']);
});
