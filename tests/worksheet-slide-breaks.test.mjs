import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { exportWorksheetPresentation } from '../src/diagram/presentation.js';
import { planSavedWorksheetSlides, savedWorksheetSlideSections } from '../src/diagram/worksheet-print-slides.js';
import { address } from '../src/spreadsheet/cells.js';
import { printGridPosition, printGridSize } from '../src/spreadsheet/print-layout.js';

// Area E5:H8, with manual starts at rows 6 and 8 and columns F and H.
function savedSlides(signal, hidden, title = { first: 0, last: 0 }) {
  const area = { top: 4, bottom: 7, left: 4, right: 7 };
  const breaks = [5, 7].map((position) => ({ position, first: 4, last: 7 }));
  const sections = savedWorksheetSlideSections([area], {
    titles: { rows: title, columns: title }, breaks: { rows: breaks, columns: breaks },
  });
  const { rows, columns } = sections[0].grid;
  const cells = Array.from({ length: printGridSize(rows) }, (_, r) => Array.from({ length: printGridSize(columns) },
    (_, c) => address(printGridPosition(rows, r), printGridPosition(columns, c))));
  return planSavedWorksheetSlides(sections, [{ cells, ...hidden }], 'Orders', signal);
}

test('skips saved breaks leaving only external titles after hiding the first print row and column', async () => {
  const signal = AbortSignal.timeout(5000);
  const plan = await savedSlides(signal, { hiddenRows: [1], hiddenColumns: [1] });
  assert.equal(plan.count, 4);
  const slides = Array.from({ length: plan.count }, (_, i) => plan.slideAt(i));
  assert.deepEqual(slides.map(({ manualRow, manualColumn }) => [manualRow, manualColumn]),
    [[null, ''], [null, 'H'], [8, ''], [8, 'H']]);
  assert.deepEqual(slides[0].table.preview.cells, [['A1', 'F1', 'G1'], ['A6', 'F6', 'G6'], ['A7', 'F7', 'G7']]);
  assert.deepEqual(slides[3].table.preview.cells, [['A1', 'H1'], ['A8', 'H8']]);

  const zip = new ZipReader(new BlobReader(await exportWorksheetPresentation(plan, signal)));
  try {
    const parts = (await zip.getEntries()).filter(({ filename }) => /^ppt\/slides\/slide\d+\.xml$/u.test(filename));
    assert.equal(parts.length, 4);
    for (const [index, entry] of parts.entries()) {
      const xml = await entry.getData(new TextWriter());
      const cells = [...xml.matchAll(/<a:t>([A-Z]\d)<\/a:t>/gu)].map((match) => match[1]);
      assert.deepEqual(cells, slides[index].table.preview.cells.flat());
    }
  } finally { await zip.close(); }
});

test('keeps each visible axis break and rejects print areas with only external titles', async () => {
  const signal = AbortSignal.timeout(5000);
  const rows = await savedSlides(signal, { hiddenColumns: [1] });
  assert.equal(rows.count, 6);
  assert.equal(rows.slideAt(2).manualRow, 6);
  const columns = await savedSlides(signal, { hiddenRows: [1] });
  assert.equal(columns.count, 6);
  assert.equal(columns.slideAt(1).manualColumn, 'F');
  await assert.rejects(savedSlides(signal, { hiddenRows: [1, 2, 3, 4] }), { issue: 'noVisibleCells' });
  await assert.rejects(savedSlides(signal, { hiddenColumns: [1, 2, 3, 4] }), { issue: 'noVisibleCells' });
});

test('retains breaks after repeated titles that include visible cells in the print area', async () => {
  const plan = await savedSlides(AbortSignal.timeout(5000), { hiddenRows: [0], hiddenColumns: [0] }, { first: 3, last: 4 });
  assert.equal(plan.count, 9);
  assert.deepEqual(plan.slideAt(0).table.preview.cells, [['E5']]);
  assert.equal(plan.slideAt(1).manualColumn, 'F');
  assert.equal(plan.slideAt(3).manualRow, 6);
});
