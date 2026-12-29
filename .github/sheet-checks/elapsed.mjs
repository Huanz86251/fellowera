// Read the same clock times and durations through the grid, preview and both export paths.
import assert from 'node:assert/strict';
import process from 'node:process';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const file = new File(chunks, 'run-times.xlsx');
const { book } = await Workbook.open(file);
const preview = await openSheetPreview(file);
const rows = Number(process.argv[2]);
const { cells } = await preview.previewWindow(0, { row: 1, column: 0, rows, columns: 1 });
const grid = Array.from({ length: rows }, (_, i) => [book.value({ row: i + 1, col: 0 }).text]);
assert.deepEqual(cells, grid, 'Times in the worksheet grid and preview');
async function exportText(format) {
  const { blob } = await book.convert({ format, scope: 'range', range: 'A2:A' + (rows + 1) });
  return blob.text();
}
const csv = await exportText('csv');
const jsonl = await exportText('jsonl');
assert.equal(await book.save(), file, 'Reading elapsed times should preserve the source workbook');
console.log(JSON.stringify({ grid, csv, jsonl }));
