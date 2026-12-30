// Independent dialect check for fields crossing the 64 KiB preview boundary.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { clipboardTable } from '../../src/latex/clipboardTable.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

const samples = [];
const encode = text => Buffer.from(text).toString('base64');
const compare = (text, separator, rows, label) => samples.push({ text, separator, rows, label });
for (const separator of [',', ';', '\t']) {
  const punctuation = separator === ',' ? ';' : ',';
  for (const [symbol, length] of [['x', 65_536], ['港', 22_000]]) {
    const place = ['City', 'District', 'Entrance'].join(punctuation);
    const long = symbol.repeat(length);
    for (const [header, prefix, plain = false] of [[true, false], [false, false], [true, true], [true, false, true]]) {
      const note = plain ? long : 'Dock "9"\r\n' + (prefix ? '' : long) + separator + 'end';
      const start = header ? place + separator + 'Note\r\n' : '';
      const first = prefix ? place + long : header ? 'West' : place;
      const field = plain ? note : '"' + note.replaceAll('"', '""') + '"';
      const text = start + first + separator + field + '\r\nEast' + separator + 'Clear\r\n';
      const file = new File([text], 'shipping.csv');
      const { book, info } = await Workbook.open(file);
      const preview = await openSheetPreview(file);
      const window = await preview.previewWindow(0, { row: 0, column: 0, rows: 4, columns: 4, fullText: true });
      const label = JSON.stringify({ separator, symbol, header, prefix, plain });
      const rows = [[first, note], ['East', 'Clear']];
      if (header) rows.unshift([place, 'Note']);
      assert.deepEqual([info.height, info.width], [rows.length, 2], label + ' size');
      assert.deepEqual(window.cells, rows, label + ' preview');
      assert.deepEqual(clipboardTable({ text }, true), rows, label + ' clipboard');
      const values = rows.map((row, r) => row.map((_field, c) => book.value({ row: r, col: c }).text));
      compare(text, separator, values, label + ' import');
      book.edit({ row: rows.length - 1, col: 1, text: 'Open' });
      rows.at(-1)[1] = 'Open';
      compare(await (await book.save()).text(), separator, rows, label + ' edited save');
    }
  }
}

const output = execFileSync('java', ['-cp', process.argv[2] ?? '/usr/share/java/commons-csv.jar',
  fileURLToPath(new URL('LongNotes.java', import.meta.url))], {
  input: samples.map(({ text, separator }) => separator + encode(text) + '\n').join(''),
  timeout: 30000, encoding: 'utf8', maxBuffer: 6 * 1024 * 1024,
});
const results = output.trimEnd().split(/\r?\n/u);
assert.equal(results.length, samples.length);
for (const [index, { rows, label }] of samples.entries()) {
  assert.ok(results[index] === rows.map(row => row.map(encode).join(',')).join(';'), label);
}
console.log('Apache Commons CSV checked', samples.length, 'imports and edited copies with long notes.');
