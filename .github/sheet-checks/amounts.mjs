// Compare the generated workbook with the JDK's decimal reader, including small percentages.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

const symbols = ['$', '€', '£', '¥', '₹'];
const labels = ['USD', 'EUR', 'GBP', 'JPY', 'INR', 'Rate'];
const examples = [
  ['1.005', '0.0000000000001'], ['-2.675', '-0.0000001'], ['1.004', '0.000001'],
  ['-1.004', '7'], ['-0.004', '-12.50'], ['0', '0'], ['0.125', '12.3456789012345'],
  ['19.995', '100'], ['-19.995', '-100'], ['12345.675', '1.23456789012345'],
  ['999999999999.995', '999999999999.995'], ['-100.005', '0.00000000000005'],
];
const csv = rows => rows.map(row => row.map(value => value.includes(',') ? '"' + value + '"' : value).join(',') + '\r\n').join('');
const input = examples.map(([amount, rate]) => [
  ...symbols.map(symbol => amount.startsWith('-') ? '-' + symbol + amount.slice(1) : symbol + amount), rate + '%',
]);
const source = new File([csv([labels, ...input])], 'prices.csv');
const { book, info } = await Workbook.open(source);
const options = { scope: 'sheet', format: 'xlsx', header: true, decimal: '.', revision: info.revision };
assert.deepEqual(book.previewColumnTypes(options).map(column => column.numberKind), [...symbols.map(() => 'currency'), 'percent']);
const { blob } = await book.convert({ ...options, columnTypes: { revision: info.revision, textColumns: [] } });
async function readAmounts(source, ...args) {
  const output = execFileSync('java', ['-Dfile.encoding=UTF-8', fileURLToPath(new URL('Amounts.java', import.meta.url)), ...args], {
    input: await source.bytes(), encoding: 'utf8', timeout: 30000,
  });
  return output.trimEnd().split(/\r?\n/u).map(line => line.split('\t'));
}

const entries = await readAmounts(blob);
assert.equal(entries.length, examples.length * labels.length);
const file = new File([blob], 'prices.xlsx');
const { book: reopened } = await Workbook.open(file);
const preview = await openSheetPreview(file);
const { cells } = await preview.previewWindow(0, { row: 1, column: 0, rows: examples.length, columns: labels.length });
const raw = examples.map(([amount, rate]) => [...symbols.map(() => Number(amount)), Number(rate + 'e-2')]);
const expected = examples.map((_, row) => labels.map((_label, col) => {
  const [address, value, display] = entries[row * labels.length + col];
  assert.equal(address, 'ABCDEF'[col] + (row + 2));
  assert.equal(Number(value), raw[row][col], address);
  assert.equal(reopened.get(row + 1, col).type, 'n', address);
  assert.equal(Number(reopened.get(row + 1, col).raw), raw[row][col], address);
  return display;
}));
const grid = examples.map((_, row) => labels.map((_label, col) => reopened.gridValue(row + 1, col).value));
const downloaded = format => reopened.convert({ format, scope: 'sheet', header: false });
const json = JSON.parse(await (await downloaded('json')).blob.text());
assert.deepEqual(json, [labels, ...raw]);
assert.deepEqual(grid, expected, 'Worksheet grid');
assert.deepEqual(cells, expected, 'Read-only preview');
assert.deepEqual((await downloaded('pdf')).rows, [labels, ...expected], 'PDF input rows');
assert.equal(await (await downloaded('csv')).blob.text(), csv([labels, ...expected]));
console.log('OpenJDK verified', entries.length, 'currency and percentage cells in XLSX, preview, grid, PDF input, CSV and JSON.');

// Fixed masks on workbooks that did not come through the CSV converter.
const formats = ['0.00', '#,##0.00', '0.00%', '0.0000%'];
const values = ['1.005', '-2.675', '0.01005', '0.0000005', '0.000000005', '-0.0000005', '1e22', '0'];
const rows = values.map(value => formats.map(() => ({ type: 'n', raw: value })));
const fixed = await makeExcel({ sheets: [{ sheetName: 'Rates', rows, width: formats.length, columnFormats: formats }] });
const plain = await readAmounts(fixed.blob, 'plain');
assert.equal(plain.length, values.length * formats.length);
const { book: rates } = await Workbook.open(new File([fixed.blob], 'rates.xlsx'));
for (const [index, [address, value, display]] of plain.entries()) {
  const row = Math.floor(index / formats.length);
  const column = index % formats.length;
  assert.equal(address, 'ABCD'[column] + (row + 1));
  assert.equal(Number(value), Number(values[row]), address);
  assert.equal(rates.gridValue(row, column).value, display, address);
}
console.log('OpenJDK verified', plain.length, 'fixed decimal cells, including decimal ties and large values.');
