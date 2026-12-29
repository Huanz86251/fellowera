// Run with read access only to the pinned ExcelJS bundle and synthetic input on stdin.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { json } from 'node:stream/consumers';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const { default: Excel } = await import(pathToFileURL(process.argv[2]));
const { xlsx, names, rows } = await json(process.stdin);
const book = await new Excel.Workbook().xlsx.load(Buffer.from(xlsx, 'base64'));
// ExcelJS can truncate titles to 31 UTF-16 units. A successful open alone is insufficient.
const checkNames = () => assert.deepEqual(book.worksheets.map(sheet => sheet.name), names);
checkNames();
for (const [index, row] of rows.entries()) {
  const sheet = book.worksheets[index];
  assert.ok(sheet.name.length <= 31 && sheet.name.isWellFormed());
  assert.equal(sheet.rowCount, 1);
  assert.equal(sheet.columnCount, row.length);
  for (const [column, text] of row.entries()) {
    const cell = sheet.getCell(1, column + 1);
    assert.ok(text.length <= 32767);
    assert.equal(cell.type, Excel.ValueType.String, cell.address);
    assert.equal(cell.value, text, cell.address);
  }
}

// Negative controls distinguish an invalid title from a loadable but damaged one.
const first = book.worksheets[0];
for (const invalid of ['History', "'Station", "Station'"]) {
  assert.throws(() => { first.name = invalid; }, /name/i);
}
first.name = names[0].slice(0, 30).toWellFormed();
assert.throws(checkNames, { code: 'ERR_ASSERTION' });
console.log('ExcelJS verified', names.length, 'draw.io worksheet titles and', rows.flat().length, 'literal text cells.');
