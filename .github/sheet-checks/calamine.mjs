// Read python-calamine's published Excel fixtures without running third-party code.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { Workbook } from '../../src/spreadsheet/book.js';

async function open(name, sheet) {
  const data = await readFile(join(process.argv[2], name));
  const { book } = await Workbook.open(new File([data], name));
  if (sheet) {
    const index = book.info().sheets.findIndex(item => item.name === sheet);
    assert.notEqual(index, -1, sheet);
    await book.select({ index });
  }
  return book;
}

for (const [name, sheet, col, offset, codes] of [
  ['errors.xlsx', 'Feuil1', 0, 0, ['#DIV/0!', '#NAME?', '#VALUE!', '#NULL!', '#REF!', '#NUM!', '#N/A']],
  ['new_error_values.xlsx', 'Cached', 1, 1,
    ['#SPILL!', '#CALC!', '#FIELD!', '#BLOCKED!', '#CONNECT!', '#BUSY!', '#UNKNOWN!', '#PYTHON!', '#GETTING_DATA']],
]) {
  const book = await open(name, sheet);
  const { blob } = await book.convert({ format: 'csv', scope: 'sheet', header: false });
  const rows = (await blob.text()).split('\r\n');
  for (const [index, code] of codes.entries()) {
    const row = offset + index;
    const value = book.value({ row, col });
    assert.equal(value.cell.type, 'e', code);
    assert.equal(value.text, code);
    assert.equal(rows[row].split(',')[col], code);
  }
}

// Issue 139 uses a calendar style on a serial past Excel's last calendar year.
const dates = await open('issue139.xlsx');
assert.equal(dates.value({ row: 1, col: 0 }).text, '2994626');
for (const options of [{}, { displayValues: false }]) {
  const { blob } = await dates.convert({ format: 'csv', scope: 'sheet', header: false, ...options });
  assert.equal(await blob.text(), 'date\r\n2994626\r\n');
}
console.log('Calamine workbooks: 16 cached error values and date overflow verified in the grid and CSV.');
