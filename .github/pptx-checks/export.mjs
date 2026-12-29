import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { boxItem, diagramDefaults, edgeItem, throughPort } from '../../src/diagram/model.js';
import { exportPresentationDeck, exportWorksheetPresentation } from '../../src/diagram/presentation.js';
import { figureBounds, figureScene } from '../../src/diagram/scene.js';
import { planWorksheetSlides } from '../../src/diagram/worksheet-slides.js';
import { planSavedWorksheetSlides, savedWorksheetSlideGrids, savedWorksheetSlideSections } from '../../src/diagram/worksheet-print-slides.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';
import { worksheetRankedFile } from '../../tests/diagram-worksheet-export-fixture.mjs';
import { replacementPng } from '../../tests/pdf-image-edit-fixture.mjs';

const signal = AbortSignal.timeout(15000);
const folder = process.argv[2];
function box(id, x, y, shape = 'rectangle', label = '') {
  return boxItem(id, 'shape', shape, { x, y, width: 190, height: 88 }, diagramDefaults, label);
}

function page(id, name, objects) {
  const scene = figureScene(objects);
  return { id, name, objects, scene, box: figureBounds(scene) };
}

const first = 'a'.repeat(32);
const second = 'b'.repeat(32);
const start = { ...box(1, 10, 10, 'rectangle', 'R&D\u2028OK'), bold: true, italic: true, underline: true, targetPageId: second };
const end = box(2, 295, 10, 'ellipse', 'שלום');
const edge = { ...edgeItem(3, [[200, 54], [295, 54]], diagramDefaults, [start, end], 12, true, 'vertical'),
  from: throughPort(start, 'right'), to: throughPort(end, 'left') };
const photo = { ...box(4, 15, 190), kind: 'image', asset: 'sample', targetPageId: second };
const pictures = new Map([['sample', new Blob([replacementPng], { type: 'image/png' })]]);
const table = { ...box(5, 225, 158), width: 360, height: 170, kind: 'table', label: 'Survey <data>',
  preview: { row: 0, column: 0, totalRows: 3, totalColumns: 3,
    cells: [['Approval', '', 'A'], ['', '', 'B\vC'], ['درود', 'نتائج', '002']],
    merges: [{ top: 0, bottom: 1, left: 0, right: 1 }] } };
const pages = [
  page(first, 'Overview', [start, end, edge, photo, table]),
  page(second, '詳細', [{ ...photo, targetPageId: first }, box(6, 234, 120, 'rectangle', '=20/4')]),
];
const deck = await exportPresentationDeck(pages, { title: 'Sales & 図', slideSize: 'drawing' }, pictures, signal);
await writeFile(join(folder, 'diagram.pptx'), new Uint8Array(await deck.arrayBuffer()));

// Print a second band with the first row repeated, keeping the sheet cells editable.
const plan = await planWorksheetSlides({ row: 3, column: 1, cells: [
  ['Region', 'Units', 'Total'], ['East', '02\u202903', '12'], ['West', '05', '30'], ['North', '01', '6'],
] }, { name: 'Résumé', repeatRows: 1, repeatColumns: 0, rowBreaks: [3] }, signal);
const sheet = await exportWorksheetPresentation(plan, signal);
await writeFile(join(folder, 'worksheet.pptx'), new Uint8Array(await sheet.arrayBuffer()));

// Use the same hidden ranking row as the mobile worksheet preview.
const reader = await openSheetPreview(new File([await worksheetRankedFile()], 'ranked.xlsx'));
const { printLayout } = await reader.previewWindow(0, { row: 0, column: 0, rows: 12, columns: 5, includePrintLayout: true });
const sections = savedWorksheetSlideSections(printLayout.areas, printLayout);
const snapshots = await reader.previewPrintRanges(0, savedWorksheetSlideGrids(sections), { includeFormatting: true });
const ranking = await planSavedWorksheetSlides(sections, snapshots, reader.sheets[0].name, signal);
const ranked = await exportWorksheetPresentation(ranking, signal);
await writeFile(join(folder, 'ranked.pptx'), new Uint8Array(await ranked.arrayBuffer()));
