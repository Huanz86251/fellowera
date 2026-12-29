import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { Workbook } from '../../src/spreadsheet/book.js';

const path = process.argv[2];
const { book, info } = await Workbook.open(new File([await readFile(path)], 'orders.xlsx'));
assert.deepEqual(info.sheets, [{ name: 'Notes', hidden: true }, { name: 'Orders & 比較', hidden: false }]);
assert.equal(info.index, 1);
assert.deepEqual(info.grid.merges, [{ top: 7, bottom: 7, left: 0, right: 2 }]);
assert.equal(book.value({ row: 1, col: 6 }).locked, true);
for (const format of ['csv', 'json', 'jsonl']) {
  const { blob } = await book.convert({ format, scope: 'sheet', header: false });
  await writeFile(path.replace(/\.xlsx$/u, '.' + format), new Uint8Array(await blob.arrayBuffer()));
}

// Clean copies should keep original serials, styles and the source calendar.
const copy = await book.convert({ format: 'xlsx', scope: 'sheet', clean: { distinct: true } });
const { book: reopened } = await Workbook.open(new File([copy.blob], 'copy.xlsx'));
assert.equal(reopened.source.date1904, book.source.date1904);
for (let row = 1; row < 7; row++) {
  for (const [col, kind] of ['date-time', 'date', 'time'].entries()) {
    assert.equal(reopened.get(row, col).raw, book.get(row, col).raw);
    assert.equal(reopened.get(row, col).calendarStyle, kind, 'Calendar style at row ' + (row + 1));
  }
}
assert.equal(reopened.get(8, 0).calendarStyle, undefined);
assert.equal(reopened.get(8, 0).raw, book.get(8, 0).raw);

// Change types in the cell editor, then paste over those same cells before saving.
book.edit({ row: 1, col: 3, type: 's', text: 'Reference' });
book.edit({ row: 1, col: 4, type: 'n', text: '14' });
book.edit({ row: 1, col: 5, type: 's', text: 'Label' });
book.paste({ row: 1, col: 3, text: '20.75\t25.5\tTRUE' });
book.edit({ row: 1, col: 1, type: 'auto', text: '2028-02-29' });
book.edit({ row: 2, col: 4, type: 's', text: '=D2+1' });
book.edit({ row: 3, col: 4, type: 's', text: '_x0041_\r\nCafé & 東京 🧪' });
await writeFile(path.replace(/\.xlsx$/u, '.edited.xlsx'), new Uint8Array(await (await book.save()).arrayBuffer()));
