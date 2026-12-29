import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';
import { worksheetFormatAt } from '../../src/spreadsheet/worksheet-formatting.js';

async function icons(file) {
  const reader = await openSheetPreview(file);
  const grid = await reader.previewWindow(0, { row: 2, column: 0, rows: 4, columns: 6, includeFormatting: true });
  const [print] = await reader.previewPrintRanges(0, [{ rows: [{ first: 2, last: 5 }], columns: [{ first: 0, last: 5 }] }],
    { includeFormatting: true });
  return [grid, print].map(view => {
    assert.equal(view.conditionalIncomplete, undefined);
    return view.cells[0].map((_, col) => view.cells.map((_, row) => {
      const icon = worksheetFormatAt(view.formats, row, col).iconSet;
      assert.equal(icon.showValue, false);
      return icon.mark;
    }));
  });
}

const [, , original, edited] = process.argv;
const input = new File([await readFile(original)], 'sales.xlsx');
const before = await icons(input);
const { book } = await Workbook.open(input);
book.edit({ row: 1, col: 0, type: 'n', text: '0.7' });
const updated = new File([await book.save()], 'edited.xlsx');
await writeFile(edited, await updated.bytes());
console.log(JSON.stringify([before, await icons(updated)]));
