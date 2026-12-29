import process from 'node:process';
import { createPdfWordDocument } from '../../src/pdf/pdf-word-docx.js';
import { makeWordList } from '../../src/pdf/pdf-word-lists.js';
import { wordReviewedCells } from '../../src/pdf/pdf-word-table-model.js';
import { replacementPng } from '../../tests/pdf-image-edit-fixture.mjs';

const grid = { cells: [
  ['Reference', 'Station', 'Total'],
  ['00042', '東京', '14'],
  ['Closed', '', ''],
].map(row => row.map(text => ({ text }))) };
const cells = wordReviewedCells(grid, [{ top: 1, left: 0, bottom: 2, right: 1 }], true);
const list = makeWordList('steps', [
  { label: '5.', body: [{ kind: 'paragraph', text: 'Keep {source-list-1-0} and {{default-bullet-numbering-0}}' }] },
  { label: '6.', body: [{ kind: 'paragraph', text: 'Check the totals.' }] },
], 'Decimal');

const pages = [
  { number: 1, mode: 'native', blocks: [
    { kind: 'heading', text: 'Inspection & repair', fontSize: 28 },
    { kind: 'heading', text: 'Readings', fontSize: 18 },
    { kind: 'paragraph', parts: [
      { text: 'Details', link: { href: 'https://example.org/inspect?a=2&b=3#notes' } },
      { text: ' results', link: { page: 4 } },
      { text: ' unselected', link: { page: 2 } },
      { text: ' plain', link: { href: 'javascript:void(0)' } },
    ] },
    { kind: 'paragraph', text: 'مكتب PDF ۱۲٫۵' },
    list,
    { kind: 'table', columns: [0, 0.3, 0.7, 1], cells },
  ] },
  { number: 3, mode: 'omitted', blocks: [] },
  { number: 4, mode: 'ocr', blocks: [
    { kind: 'paragraph', text: ' Café <δ>\r\nApproved 🧪 ' },
    { kind: 'paragraph', text: 'Batch41\vBatch42\u2028Batch43\u2029Batch44' },
    { kind: 'image', data: replacementPng, width: 48, height: 36 },
  ] },
];
function headerPages() {
  const header = (column, text, rowSpan = 1, colSpan = 1) => ({
    column, text, rowSpan, colSpan, header: true, scope: 'Column',
  });
  const rows = Array.from({ length: 63 }, (_, i) =>
    ['R' + String(i).padStart(3, '0'), String(i), String(i + 1)]
      .map((text, column) => ({ column, text, rowSpan: 1, colSpan: 1 })));
  const table = { kind: 'table', columns: [0, .3, .6, 1], cells: [
    [header(0, 'Station', 2), header(1, 'Readings', 1, 2)],
    [header(1, 'From'), header(2, 'To')],
    ...rows,
  ] };
  return [{ number: 1, mode: 'native', blocks: [table] }];
}

const document = await createPdfWordDocument({ filename: 'Report & 図.PDF', language: 'en', keepPageBreaks: true,
  pages: process.argv.includes('--headers') ? headerPages() : pages });
process.stdout.write(new Uint8Array(document));
