// Compare the preview and full editor with the same independently specified cells.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

let checked = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { name, bytes, rows, locale, extension } = JSON.parse(line);
  const file = new File([Buffer.from(bytes, 'base64')], 'input.' + extension);
  const preview = await openSheetPreview(file, [locale]);
  const window = await preview.previewWindow(0, {
    row: 0, column: 0, rows: rows.length, columns: rows[0].length, fullText: true,
  });
  assert.deepEqual(window.cells, rows, name + ' preview');

  async function check(input, stage) {
    const { book, info } = await Workbook.open(input, undefined, [locale]);
    const label = name + ' ' + stage;
    assert.deepEqual([info.height, info.width], [rows.length, rows[0].length], label);
    assert.deepEqual(rows.map((fields, row) => fields.map((_, col) => book.value({ row, col }).text)), rows, label);
    return book;
  }

  const book = await check(file, 'import');
  book.edit({ row: 1, col: 0, text: 'edited' });
  rows[1][0] = 'edited';
  await check(new File([await book.save()], file.name), 'edited save');
  checked++;
}
assert.equal(checked, 284);
console.log('CSV Spectrum, encoded variants, literal headers and quoted notes', checked);
