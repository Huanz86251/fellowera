// Project OpenPyXL dates exactly as the plot dialog does, then export each editable chart.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { exportFigure } from '../../src/diagram/export.js';
import { planWorksheetPlot } from '../../src/diagram/worksheet-plot.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const reader = await openSheetPreview(new File(chunks, 'calendar.xlsx'));
const charts = {};
const columns = [0, 1];
for (const [index, { name }] of reader.sheets.entries()) {
  const projection = await reader.projectRows(index, {
    first: 1, last: 3, columns, dateColumn: 0, limit: 3, includeNumbers: true,
  });
  const plot = planWorksheetPlot(projection, columns, { x: 0, y: 1 }, {
    titles: { x: 'Time', y: 'Signal' }, scales: { x: 'date', y: 'linear' },
  });
  assert.deepEqual(plot.issues, [], name);
  const pdf = await exportFigure(plot.items, {
    format: 'pdf', title: name, widthMm: 127,
  }, AbortSignal.timeout(10_000));
  charts[name] = {
    serials: projection.rows.map(row => row.numbers[0]),
    display: projection.rows.map(row => row.values[0]),
    review: plot.unitPoints.map(point => point.xText),
    pdf: Buffer.from(await pdf.arrayBuffer()).toString('base64'),
  };
}
console.log(JSON.stringify(charts));
