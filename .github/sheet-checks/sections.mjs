import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import process from 'node:process';
import { json } from 'node:stream/consumers';
import { read, write } from 'xlsx';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

const [expected, calendar] = await json(process.stdin);
const count = expected.length;
const path = process.argv[2];
const input = readFileSync(path);
// Calc drops an empty fourth section when resaving to XLS. Keep the original
// format codes for both readers and let Calc supply the displayed labels.
const legacy = write(read(input, { cellNF: true }), { type: 'buffer', bookType: 'biff8' });
const modern = new File([input], basename(path));
const { book } = await Workbook.open(modern);
const grid = expected.map((_, i) => [0, 1].map(col => book.value({ row: i + 1, col }).text));
assert.deepEqual(grid, expected, modern.name + ' grid');
for (const file of [modern, new File([legacy], basename(path, '.xlsx') + '.xls')]) {
  const preview = await openSheetPreview(file);
  const { rows } = await preview.projectRows(0, { first: 1, last: count, columns: [0, 1], dateColumn: 1, includeNumbers: true, limit: count });
  assert.deepEqual(rows.map(row => row.values), expected, file.name + ' labels');
  assert.deepEqual(rows.map(row => row.date), calendar.map(active => active ? Date.UTC(2024, 1, 29) : null), file.name + ' dates');
}
