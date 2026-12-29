import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { exportWorksheetPresentation } from '../../src/diagram/presentation.js';
import { planSavedWorksheetSlides, savedWorksheetSlideGrids, savedWorksheetSlideSections } from '../../src/diagram/worksheet-print-slides.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

async function checkLayout(path) {
  const legacy = path.endsWith('.xls');
  const file = new File([await readFile(path)], legacy ? 'print.xls' : 'print.xlsx');
  const reader = await openSheetPreview(file);
  const { printLayout } = await reader.previewWindow(0, { row: 0, column: 0, rows: 8, columns: 5, includePrintLayout: true });
  assert.deepEqual(printLayout.issues, []);
  assert.deepEqual(printLayout.areas, [{ top: 0, bottom: 7, left: 0, right: 4 }]);
  assert.deepEqual(printLayout.titles, { columns: { first: 0, last: 0 }, rows: { first: 0, last: 0 } });
  assert.deepEqual(printLayout.breaks.rows.map(entry => entry.position), [4]);
  const sections = savedWorksheetSlideSections(printLayout.areas, printLayout);
  const snapshots = await reader.previewPrintRanges(0, savedWorksheetSlideGrids(sections), { includeFormatting: true });
  const signal = AbortSignal.timeout(15_000);
  const plan = await planSavedWorksheetSlides(sections, snapshots, reader.sheets[0].name, signal);
  assert.equal(plan.count, 2);
  const slides = await exportWorksheetPresentation(plan, signal);
  await writeFile(path + '.pptx', new Uint8Array(await slides.arrayBuffer()));
  if (!legacy) return (await Workbook.open(file)).book;
}

const [, , input, output] = process.argv;
const book = await checkLayout(input);
if (output) {
  assert.equal(book.find({ query: 'FALSE' }).total, 2);
  book.edit({ row: 1, col: 1, type: 'n', text: '32' });
  await writeFile(output, new Uint8Array(await (await book.save()).arrayBuffer()));
  const reopened = await checkLayout(output);
  assert.deepEqual(reopened.find({ query: 'FALSE' }).matches, [{ row: 3, col: 2, text: 'FALSE' }]);
  assert.equal(reopened.get(1, 2).formula, 'B2>=30');
  assert.equal(reopened.get(1, 3).formula, 'B2*Factor');
} else if (book) {
  // LibreOffice recalculates both formulas when it resaves the edited file.
  assert.equal(book.get(1, 2).raw, '1');
  assert.equal(book.get(1, 3).raw, '64');
}
