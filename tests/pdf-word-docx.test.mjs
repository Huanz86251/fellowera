import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { PDFDocument } from 'pdf-lib';
import { createPdfWordDocument } from '../src/pdf/pdf-word-docx.js';
import { makeWordList } from '../src/pdf/pdf-word-lists.js';
import { readingLayout } from '../src/pdf/layout.js';
import { joinLayoutWordListPages, recoverLayoutWordLists } from '../src/pdf/pdf-word-list-layout.js';
import { refineScanParagraphs, scanWordLayout } from '../src/pdf/pdf-word-scan-layout.js';
import { wordTableFragments } from '../src/pdf/pdf-word-tables.js';
import { addWordCellMerge, removeWordMergeRow, wordCellParts, wordReviewedCells } from '../src/pdf/pdf-word-table-model.js';
import { resolveWordLinks } from '../src/pdf/pdf-word-links.js';
import { readTaggedTableStructure } from '../src/pdf/preflight-tables.js';
import { readPreflightOrder } from '../src/pdf/preflight-order.js';
import { readTaggedWordLists } from '../src/pdf/preflight-word-lists.js';
import { editTableCell, tableGrid } from '../src/pdf/table-grid.js';
import { replacementPng } from './pdf-image-edit-fixture.mjs';
import { wordTaggedListPdf, wordTaggedTablePdf } from './pdf-word-tagged-fixture.mjs';

async function contents(model) {
  const bytes = await createPdfWordDocument({ filename: 'Report.pdf', language: 'en', ...model });
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)));
  try {
    const entries = await reader.getEntries();
    const part = (name) => entries.find(({ filename }) => filename === name).getData(new TextWriter());
    assert.match(await part('docProps/core.xml'), /<dc:creator>FellowEra<\/dc:creator>/);
    return { document: await part('word/document.xml'), links: await part('word/_rels/document.xml.rels'),
      styles: await part('word/styles.xml'), numbering: await part('word/numbering.xml'),
      files: entries.map(({ filename }) => filename) };
  } finally { await reader.close(); }
}

test('preserves literal list placeholders without disabling native Word numbering', async () => {
  const literal = 'CURRENT {source-list-1-0} {{default-bullet-numbering-0}} {value}';
  const list = makeWordList('terms', [
    { label: '5.', body: [{ kind: 'paragraph', text: literal }] },
    { label: '6.', body: [{ kind: 'paragraph', text: 'CURRENT' }] },
  ], 'Decimal');
  const { document, numbering } = await contents({ pages: [{ number: 1, blocks: [
    list, { kind: 'table', columns: [0, 1], rows: [[literal]] },
  ] }] });
  const text = [...document.matchAll(/<w:t [^>]*>([^<]*)<\/w:t>/gu)].map(([, value]) => value).join('');
  assert.equal(text, literal + 'CURRENT' + literal);
  assert.equal(document.match(/<w:numId w:val="\d+"\/>/gu)?.length, 2);
  assert.match(numbering, /<w:startOverride w:val="5"\/>/u);
});

test('retains pasted line breaks in reviewed Word cells and linked paragraphs', async () => {
  const text = 'Lot1\vLot2\fLot3\u0085Lot4\u2028Lot5\u2029Lot6\r\nLot7\rLot8\nLot9';
  const cells = editTableCell([[{ text: 'Replace' }]], 0, 0, text);
  const { document } = await contents({ pages: [{ number: 1, blocks: [
    { kind: 'paragraph', parts: [{ text: 'Open\u2028Notes', link: { href: 'https://example.org/' } }] },
    { kind: 'table', columns: [0, 1], cells: wordReviewedCells({ cells }, [], false) },
  ] }] });
  assert.equal(document.match(/<w:br\/>/gu)?.length, 9);
  assert.deepEqual([...document.matchAll(/<w:t [^>]*>([^<]*)<\/w:t>/gu)].map(([, label]) => label),
    ['Open', 'Notes', 'Lot1', 'Lot2', 'Lot3', 'Lot4', 'Lot5', 'Lot6', 'Lot7', 'Lot8', 'Lot9']);
  assert.equal(cells[0][0].text, text);
});

test('writes editable titles, multiline CJK cells, local bookmarks and safe links', async () => {
  const { document, links } = await contents({ pages: [{ number: 1, mode: 'native', blocks: [
    { kind: 'heading', text: 'Inspection A & B', fontSize: 24 },
    { kind: 'paragraph', parts: [{ text: 'Check details', link: { href: 'https://example.com/check?a=1&b=2' } },
      { text: 'Scan notes', link: { page: 3 } }, { text: 'Unsafe label', link: { href: 'javascript:example()' } }] },
    { kind: 'table', columns: [0, .3, 1], rows: [['Reference', 'Location'], ['00007', '城北泵站\n一楼']] },
    { kind: 'table', columns: [0, .3, 1], rows: [['Code', 'Purpose'], ['A-01', 'Service spares']] },
  ] }, { number: 3, mode: 'ocr', blocks: [{ kind: 'paragraph', text: '检验结果已通过' }] }] });
  assert.match(document, /w:val="Title"/u);
  assert.match(document, /Inspection A &amp; B/u);
  assert.match(document, /<w:tbl>/u);
  assert.match(document, /<\/w:tbl><w:p>.*?<\/w:p><w:tbl>/u);
  assert.match(document, /<w:tblHeader\/>/u);
  assert.match(document, /<w:br\/><w:t xml:space="preserve">一楼/u);
  assert.match(document, /00007/u);
  assert.match(document, /w:anchor="source_page_3"/u);
  assert.match(document, /w:name="source_page_3"/u);
  assert.match(document, /Text recognized from PDF page 3/u);
  assert.match(document, /检验结果已通过/u);
  assert.match(links, /https:\/\/example\.com\/check\?a=1&amp;b=2/u);
  assert.doesNotMatch(links, /javascript:/u);
});

test('packages a picture as an independent drawing and preserves chosen source breaks', async () => {
  const result = await contents({ keepPageBreaks: true, pages: [{ number: 2, mode: 'native', blocks: [{ kind: 'paragraph', text: 'Text before the page image.' }] },
    { number: 5, mode: 'image', blocks: [{ kind: 'image', width: 420, height: 590, data: replacementPng }] }] });
  assert.match(result.document, /<w:br w:type="page"\/>/u);
  assert.match(result.document, /<w:drawing>/u);
  assert.match(result.document, /Image from PDF page 5/u);
  assert.equal(result.files.filter((name) => /word\/media\/.+\.png$/u.test(name)).length, 1);
});

test('uses Word outline headings for every equally sized source chapter', async () => {
  const pages = Array.from({ length: 9 }, (_, index) => ({ number: index + 1, mode: 'native', blocks: [
    { kind: 'heading', fontSize: 18, text: `Chapter ${index + 1} - page ${index + 1}` },
    { kind: 'paragraph', text: `Chapter body ${index + 1}.` },
  ] }));
  const styles = (document) => [...document.matchAll(/<w:pStyle w:val="([^"]+)"\/>/gu)].map(([, style]) => style);
  const chapters = await contents({ pages });
  assert.deepEqual(styles(chapters.document), Array(9).fill('Heading1'));
  const cover = { number: 1, mode: 'native', blocks: [{ kind: 'heading', fontSize: 30, text: 'Annual report' }] };
  const report = await contents({ pages: [cover, ...pages.map((page) => ({ ...page, number: page.number + 1 }))] });
  assert.deepEqual(styles(report.document), ['Title', ...Array(9).fill('Heading1')]);
});

test('keeps selected source breaks and internal links to the retained empty Word pages', async () => {
  const omitted = (number) => ({ number, mode: 'omitted', notices: ['noText'], blocks: [] });
  const pages = [omitted(2), { number: 3, mode: 'native', blocks: [
    { kind: 'heading', text: 'Dispatch manifest', fontSize: 24 },
    { kind: 'paragraph', parts: [{ text: 'Reserved signature page', link: { page: 6 } },
      { text: 'Delivery checklist', link: { page: 8 } }, { text: 'Unselected prior page', link: { page: 4 } },
      { text: 'Manifest reference', link: { href: 'https://example.org/manifest' } }] },
  ] },
    omitted(6), omitted(7), { number: 8, mode: 'native', blocks: [{ kind: 'paragraph', text: 'Delivery checklist' }] }, omitted(10)];
  const linkPages = (xml, key) => [...xml.matchAll(new RegExp(`w:${key}="source_page_([0-9]+)"`, 'gu'))].map(([, page]) => Number(page));
  const withBreaks = await contents({ keepPageBreaks: true, pages });
  assert.equal([...withBreaks.document.matchAll(/<w:br w:type="page"\/>/gu)].length, pages.length - 1);
  assert.match(withBreaks.document, /w:val="Title"/u);
  assert.match(withBreaks.document, /Dispatch manifest/u);
  assert.match(withBreaks.document, /Delivery checklist/u);
  assert.match(withBreaks.document, /<w:p><w:bookmarkStart w:name="source_page_10"[^>]*\/><w:bookmarkEnd[^>]*\/><\/w:p><w:sectPr>/u);
  assert.deepEqual(linkPages(withBreaks.document, 'name'), [2, 3, 6, 7, 8, 10]);
  assert.deepEqual(linkPages(withBreaks.document, 'anchor'), [6, 8]);
  assert.match(withBreaks.links, /https:\/\/example\.org\/manifest/u);
  assert.equal(withBreaks.files.filter((name) => /^word\/media\/.+\.(?:png|jpg)$/u.test(name)).length, 0);

  const reflow = await contents({ keepPageBreaks: false, pages });
  assert.doesNotMatch(reflow.document, /<w:br w:type="page"\/>/u);
  assert.match(reflow.document, /w:val="Title"/u);
  assert.deepEqual(linkPages(reflow.document, 'name'), [3, 8]);
  assert.deepEqual(linkPages(reflow.document, 'anchor'), [8]);
  assert.match(reflow.links, /https:\/\/example\.org\/manifest/u);
  await assert.rejects(contents({ keepPageBreaks: true, pages: [omitted(2)] }), /no content to write to Word/u);
});

test('preserves anchored merges, blank cells and literal text in an editable Word table', async () => {
  const cell = (column, text, options) => ({ column, text, colSpan: 1, rowSpan: 1, ...options });
  const header = (column, text, options) => cell(column, text, { header: true, scope: 'Column', ...options });
  const { document, links } = await contents({ pages: [{ number: 1, mode: 'native', blocks: [
    { kind: 'paragraph', text: 'Before the table.' },
    { kind: 'table', columns: [0, .4, .7, 1], cells: [
      [header(0, 'Area'), header(1, 'Readings', { colSpan: 2 })],
      [cell(0, 'North quay', { header: true, scope: 'Row', rowSpan: 2 }), cell(1, '00047'), cell(2, '7.2')],
      [cell(1, '00105', { parts: [{ text: '00105', link: { href: 'https://example.org/inspection' } }] }), cell(2, '')],
    ] },
    { kind: 'paragraph', text: 'After the table.' },
  ] }] });
  assert.match(document, /<w:tblHeader\/>/u);
  assert.match(document, /<w:gridSpan w:val="2"\/>/u);
  assert.match(document, /<w:tcMar><w:left w:type="dxa" w:w="75"\/><w:right w:type="dxa" w:w="75"\/><\/w:tcMar>/u);
  assert.match(document, /<w:vMerge w:val="restart"\/>/u);
  assert.match(document, /<w:vMerge w:val="continue"\/>/u);
  assert.match(document, /00105[\s\S]*?<\/w:tc><w:tc>[\s\S]*?<w:t xml:space="preserve"><\/w:t><\/w:r><\/w:p><\/w:tc>/u);
  assert.match(document, /Before the table\.[\s\S]*<w:tbl>[\s\S]*00047[\s\S]*<\/w:tbl>[\s\S]*After the table\./u);
  assert.match(links, /https:\/\/example\.org\/inspection/u);
});

test('reads a verified tag grid and preserves selection when a table spans physical pages', async () => {
  const pdf = await PDFDocument.load(await wordTaggedTablePdf());
  const { records, partial } = readTaggedTableStructure(pdf, new Set([1]));
  assert.equal(partial, false);
  assert.equal(records.length, 1);
  const table = records[0];
  assert.equal(table.columns, 3);
  assert.equal(table.rowCount, 4);
  assert.equal(table.cells.find((cell) => cell.row === 0 && cell.column === 1).colSpan, 2);
  assert.equal(table.cells.find((cell) => cell.row === 1 && cell.column === 0).declaredWidth, 181);
  assert.deepEqual(table.cells.find((cell) => cell.row === 2 && cell.column === 2).places.flatMap(({ marks }) => marks), []);
  assert.deepEqual(readTaggedTableStructure(pdf, new Set([2])).records, []);
  const spanning = { ...table, pages: [1, 2], cells: table.cells.map((cell) => cell.row >= 2 ? {
    ...cell, page: 2, layoutPage: 2, places: cell.places.map((part) => ({ ...part, page: 2 })),
  } : cell) };
  const { pages, incomplete } = wordTableFragments([spanning], new Set([2]));
  assert.deepEqual([...pages.keys()], [2]);
  assert.equal(incomplete.size, 0);
  const fragment = pages.get(2)[0];
  const continuation = fragment.cells.find((cell) => cell.row === 0 && cell.column === 0);
  assert.equal(continuation.rowSpan, 1);
  assert.deepEqual(continuation.marks, []);
  assert.equal(fragment.rowCount, 2);
});

test('projects selected list items through verified page marks, inherited numbering and a nested source link', async () => {
  const pdf = await PDFDocument.load(await wordTaggedListPdf());
  const order = readPreflightOrder(pdf, pdf.getPages());
  const selected = readTaggedWordLists(order, new Set([2, 3]));
  assert.deepEqual([...selected.keys()], [2, 3]);
  const [second] = selected.get(2);
  const [third, literal, bullet] = selected.get(3);
  assert.equal(second.id, third.id);
  assert.equal(second.scheme, 'UpperRoman');
  assert.deepEqual(second.items.map(({ page }) => page), [2]);
  const child = second.items[0].parts[1];
  assert.equal(child.scheme, 'LowerAlpha');
  assert.equal(child.items[1].parts[0].marks[0].role, 'Link');
  assert.equal(child.items[1].parts[0].rectangles.length, 1);
  assert.equal(literal.scheme, 'Decimal');
  assert.equal(bullet.scheme, 'Disc');
});

test('places a full-width table after two reading columns and retains link runs', () => {
  const part = (str, x, y, link) => ({ str, transform: [11, 0, 0, 11, x, y], width: 96, link });
  const link = { href: 'https://example.com' };
  const rows = Array.from({ length: 6 }, (_, i) => [part('Left paragraph ' + i, 40, 700 - i * 27),
    part('Right paragraph ' + i, 330, 700 - i * 27, i === 5 ? link : undefined)]).flat();
  const table = { kind: 'table', rows: [['Reference', 'Value']] };
  const result = readingLayout(rows, 595, undefined, { retainRuns: true, insertions: [{ x: 36, right: 550, y: 490, block: table }] });
  assert.equal(result.blocks.at(-1), table);
  assert.equal(result.blocks[5].text, 'Left paragraph 5');
  assert.equal(result.blocks[6].text, 'Right paragraph 0');
  assert.equal(result.blocks[11].parts[0].link, link);
});

test('requires confirmed OCR marks outside table bounds and uses printed dot height to recover bullets', () => {
  function line(label, text, baseline, confidence = 96, above = 10, markerHeight = 9) {
    return [{ text: label, x: 32, y: baseline - above, width: label === '.' ? 3 : 8,
      height: markerHeight, baseline, lineHeight: 12, confidence },
    { text, x: 58, y: baseline - 9, width: 113, height: 9, baseline, lineHeight: 12, confidence: 95 }];
  }
  const words = [
    ...line('1.', 'Read the permit', 60),
    ...line('2.', 'Low confidence label', 82, 38),
    ...line('.', 'Check the alarm', 126, 68, 6, 3),
    ...line('.', 'Check the gauge', 148, 72, 6, 3),
    ...line('.', 'Period at the baseline', 193, 97, 3, 3),
    ...line('.', 'Another baseline period', 215, 95, 3, 3),
    ...line('3.', 'Table record three', 258),
    ...line('4.', 'Table record four', 280),
  ];
  const reserved = [{ x: 24, y: 239, width: 220, height: 60 }];
  const { blocks } = scanWordLayout(words, { width: 420, height: 510 }, 1, { reserved });
  const lists = blocks.filter(({ kind }) => kind === 'list');
  assert.deepEqual(lists.map(({ format, marker, items }) => [format, marker, items.map(({ body }) => body[0].text)]),
    [['bullet', '•', ['Check the alarm', 'Check the gauge']]]);
  const ordinary = blocks.filter(({ kind }) => kind !== 'list').map(({ text }) => text).join('\n');
  for (const phrase of ['1. Read the permit', '2. Low confidence label', '. Period at the baseline',
    '. Another baseline period', '3. Table record three', '4. Table record four']) assert(ordinary.includes(phrase), ordinary);
});

test('uses opening punctuation only within the measured scanned list indent', () => {
  const item = (number, text, bodyX) => {
    const baseline = 55 + number * 22;
    const geometry = { baseline, y: baseline - 10, height: 10, lineHeight: 12, confidence: 94 };
    return [{ ...geometry, x: 32, width: 8, text: number + '、' }, { ...geometry, x: bodyX, width: 120, text }];
  };
  const lists = (text, x) => scanWordLayout([
    ...item(1, '检查记录', 58), ...item(2, text, x), ...item(3, '填写报告', 58),
  ], { width: 420, height: 510 }, 1).blocks.filter(({ kind }) => kind === 'list');
  assert.deepEqual(lists('“核对编号”', 64)[0].items.map(({ body }) => body[0].text), ['检查记录', '“核对编号”', '填写报告']);
  assert.deepEqual(lists('核对编号', 64), []);
  assert.deepEqual(lists('“核对编号”', 70), []);
});

test('refines a complete scan into literal checklist paragraphs and keeps wrapped words in place', () => {
  const line = (baseline, size, fragments) => fragments.map(([text, x, width]) =>
    ({ text, x, width, y: baseline - size * .8, height: size * .8, baseline, lineHeight: size, confidence: 95 }));
  const words = [
    ...line(48, 20, [['设备检查清单', 32, 120]]),
    ...line(100, 12, [['1、', 32, 11], ['检查入库数量，确认记录。', 59, 145]]),
    ...line(118, 12, [['2.', 32, 11], ['核对批次编号，', 59, 80]]),
    ...line(132, 12, [['保留原件。', 59, 62]]),
    ...line(150, 12, [['3、', 32, 11], ['填写结果。', 59, 68]]),
    ...line(198, 12, [['批次 00047。测量值 12.50。', 32, 160]]),
    ...line(238, 12, [['One sentence wraps across', 32, 145]]),
    ...line(254, 12, [['two visual lines.', 56, 100]]),
  ];
  const expected = [
    ['heading', '设备检查清单'],
    ['paragraph', '1、检查入库数量，确认记录。'],
    ['paragraph', '2. 核对批次编号，保留原件。'],
    ['paragraph', '3、填写结果。'],
    ['paragraph', '批次 00047。测量值 12.50。'],
    ['paragraph', 'One sentence wraps across two visual lines.'],
  ];
  const original = [
    { text: expected[0][1] },
    { text: '1、检查入库数量，确认记录。 2. 核对批次编号，保留原件。 3、填写结果。批次 00047。测量值 12.50。' },
    { text: expected[5][1] },
  ];
  for (const inferLists of [true, false]) {
    const { blocks, truncated } = scanWordLayout(words, { width: 420, height: 510 }, 1,
      { inferLists, literalParagraphs: true });
    assert.equal(truncated, false);
    const refined = refineScanParagraphs(original, blocks);
    assert.deepEqual(refined.map(({ kind, text }) => [kind, text]), expected);
    assert.equal(refineScanParagraphs(original, blocks.toReversed()), original);
    assert.equal(refineScanParagraphs(original, [...blocks.slice(0, 4),
      { text: '批次 47。测量值 12.50。' }, ...blocks.slice(5)]), original);
    assert.equal(refineScanParagraphs(original, [{ text: blocks[0].text + blocks[1].text }, ...blocks.slice(2)]), original);

    const prose = [original[2]];
    const proseLayout = scanWordLayout(words.slice(-2), { width: 420, height: 510 }, 1,
      { inferLists, literalParagraphs: true }).blocks;
    assert.equal(proseLayout.length, 2);
    assert.equal(refineScanParagraphs(prose, proseLayout), prose);
  }
});

test('keeps independent visual columns, rejects attached section numbers and reconciles page list identities', () => {
  const run = (str, x, y, width) => ({ str, width, transform: [12, 0, 0, 12, x, y] });
  const columns = Array.from({ length: 6 }, (_, index) => {
    const y = 720 - index * 21;
    return [run(`${index + 1}.`, 53, y, 8), run(`First lane ${index}`, 79, y, 83),
      run(`${index + 5}.`, 327, y, 9), run(`Second lane ${index}`, 354, y, 94)];
  }).flat();
  const options = (page) => ({ retainRuns: true, transformLines: (lines, body) => recoverLayoutWordLists(lines, body, page) });
  const grouped = readingLayout(columns, 612, undefined, options(1)).blocks;
  assert.equal(grouped.length, 2);
  assert.deepEqual(grouped.map(({ items }) => [items[0].label, items.length]), [['1.', 6], ['5.', 6]]);
  assert(grouped[0].items.every(({ body }) => body[0].text.startsWith('First lane')));
  assert(grouped[1].items.every(({ body }) => body[0].text.startsWith('Second lane')));

  const ordinary = Array.from({ length: 14 }, (_, index) => run(`${index + 1}. Section heading`, 53, 720 - index * 21, 102));
  const baseline = readingLayout(ordinary, 612, undefined, { retainRuns: true });
  assert.deepEqual(readingLayout(ordinary, 612, undefined, options(2)).blocks, baseline.blocks);

  const following = [run('7.', 53, 720, 8), run('Continues on the second page', 79, 720, 151),
    run('8.', 53, 699, 8), run('Keeps the original ordinal', 79, 699, 141)];
  const next = readingLayout(following, 612, undefined, options(2)).blocks;
  const joined = joinLayoutWordListPages([{ number: 1, blocks: [grouped[0]] }, { number: 2, blocks: next }]);
  assert.equal(joined[1].blocks[0].id, joined[0].blocks[0].id);
  assert.equal(joinLayoutWordListPages(joined.slice(1))[0].blocks[0].id, next[0].id);
  const skipped = joinLayoutWordListPages([joined[0], { ...joined[1], number: 3 }]);
  assert.equal(skipped[1].blocks[0].id, next[0].id);
});

test('uses source runs to keep unique cell links through editing without relinking ambiguous text', () => {
  const site = { href: 'https://example.org' }, page = { page: 2 };
  const run = (text, x, width, link) => ({ text, x, y: 6, width, height: 10, link });
  const grid = tableGrid({ area: { x: 0, y: 0, width: 100, height: 24 }, runs: [
    run('Check', 3, 22, site), run('before', 30, 26), run('Restart', 62, 31, page),
  ] }, [], { retainRuns: true });
  const [row] = grid.cells;
  const linked = (cell) => wordCellParts(cell, ({ text, link }) => link ? [{ start: 0, end: text.length, link }] : undefined);
  assert.deepEqual(linked(row[0]), [{ text: 'Check', link: site }, { text: ' before ' }, { text: 'Restart', link: page }]);
  const moved = editTableCell(grid.cells, 0, 0, 'Restart after Check');
  assert.deepEqual(linked(moved[0][0]), [{ text: 'Restart', link: page }, { text: ' after ' }, { text: 'Check', link: site }]);
  const ambiguous = editTableCell(moved, 0, 0, 'Check, then Check');
  assert.equal(linked(ambiguous[0][0]), undefined);
  assert.deepEqual(linked(editTableCell(ambiguous, 0, 0, 'Check before Restart')[0][0]), linked(row[0]));
});

test('plans rectangular merges and keeps neighboring ranges aligned after row removal', () => {
  const block = (top, left, bottom, right) => ({ top, left, bottom, right });
  const heading = block(0, 1, 0, 2);
  const quay = block(1, 0, 3, 0);
  const others = addWordCellMerge([heading], quay, 5, 3);
  assert.deepEqual(others, [heading, quay]);
  assert.equal(addWordCellMerge(others, block(0, 0, 1, 1), 5, 3), null);
  assert.equal(addWordCellMerge(others, heading, 5, 3), null);
  assert.equal(addWordCellMerge(others, block(3, 1, 3, 1), 5, 3), null);
  assert.equal(addWordCellMerge(others, block(3, 1, 5, 2), 5, 3), null);
  assert.equal(addWordCellMerge(others, block(4, 1, 3, 2), 5, 3), null);
  assert.deepEqual(addWordCellMerge(others, block(0, 0, 3, 2), 5, 3), [block(0, 0, 3, 2)]);
  assert.deepEqual(removeWordMergeRow(others, 0), [block(0, 0, 2, 0)]);
  assert.deepEqual(removeWordMergeRow(others, 1), [heading, block(1, 0, 2, 0)]);
  assert.deepEqual(removeWordMergeRow([block(1, 0, 2, 0)], 2), []);
});

test('keeps linked source cell pieces inside a native Word row and column span', async () => {
  const outer = { href: 'https://example.org/outer' }, inside = { page: 2 };
  const cell = (text, link) => ({ text, ...(link && { sourceRuns: [{ run: { text, link }, offset: 0 }] }) });
  const grid = { columns: [.30, .75], cells: [
    [cell('Code'), cell('Location'), cell('Total')],
    [cell('0042'), cell('记录', inside), cell('14')],
    [cell('Draft', outer), cell('Draft', inside), cell('')],
  ] };
  const merges = addWordCellMerge([], { top: 1, left: 0, bottom: 2, right: 1 }, 3, 3);
  const partsForCell = (value) => wordCellParts(value, ({ text, link }) => [{ start: 0, end: text.length, link }]);
  const cells = wordReviewedCells(grid, merges, true, partsForCell);
  assert.deepEqual(cells[1][0].parts, [{ text: '0042' }, { text: ' ' }, { text: '记录', link: inside },
    { text: '\n' }, { text: 'Draft', link: outer }, { text: ' ' }, { text: 'Draft', link: inside }]);
  assert.equal(cells[1][0].text, '0042 记录\nDraft Draft');
  assert.equal(cells[2][0].column, 2);
  assert.equal(cells[2][0].text, '');
  const restored = wordReviewedCells(grid, [], true, partsForCell);
  assert.equal(restored[2].length, 3);
  assert.equal(restored[2][0].parts[0].link, outer);
  assert.equal(restored[2][1].parts[0].link, inside);
  const { document, links } = await contents({ pages: [
    { number: 1, mode: 'native', blocks: [{ kind: 'table', columns: [0, ...grid.columns, 1], cells }] },
    { number: 2, mode: 'native', blocks: [{ kind: 'paragraph', text: 'Inspection destination' }] },
  ] });
  assert.equal((document.match(/<w:gridSpan w:val="2"\/>/gu) ?? []).length, 2);
  assert.match(document, /<w:vMerge w:val="restart"\/>/u);
  assert.match(document, /<w:vMerge w:val="continue"\/>/u);
  assert.equal((document.match(/w:anchor="source_page_2"/gu) ?? []).length, 2);
  assert.match(links, /https:\/\/example\.org\/outer/u);
});

test('links the measured substring of a nearly covered text run and rejects a mismatched glyph sequence', async () => {
  const str = 'XPublic schedule';
  const item = { str, width: str.length * 5, dir: 'ltr', transform: [10, 0, 0, 10, 10, 90] };
  const view = { height: 200, userUnit: 1, transform: [1, 0, 0, -1, 0, 200], convertToViewportPoint: (x, y) => [x, 200 - y] };
  const link = { href: 'https://example.org/schedule' };
  const glyphs = [...str].flatMap((value, i) => value === ' ' ? [] : [{ value, origin: [10 + i * 5, 90], bounds: [11 + i * 5, 90, 14 + i * 5, 98] }]);
  const region = { target: link, boxes: [{ left: 15, top: 101, width: item.width - 5, height: 11 }] };
  const matches = await resolveWordLinks(view, [item], [region], async () => glyphs);
  assert.deepEqual(matches.get(item), [{ start: 1, end: str.length, link }]);
  assert.equal((await resolveWordLinks(view, [item], [region], async () => glyphs.slice(1))).size, 0);
  const entire = { target: link, boxes: [{ ...region.boxes[0], left: 10, width: item.width }] };
  const full = await resolveWordLinks(view, [item], [entire], () => assert.fail('Whole text links do not start the glyph reader'));
  assert.deepEqual(full.get(item), [{ start: 0, end: str.length, link }]);
});

test('keeps connected scripts, decimal order and language metadata in both Word body and table text', async () => {
  const fragment = (str, x, y, width, dir = 'rtl') => ({ str, width, dir, transform: [12, 0, 0, 12, x, y] });
  const layout = readingLayout([
    fragment('۱', 0, 45, 6, 'ltr'), fragment('۲٫۵', 6, 45, 15), fragment('د', 25, 45, 5),
    fragment('م', 30, 49, 5), fragment('آ', 35, 46, 5), fragment('در', 40, 45, 10),
  ], 120, undefined, { retainRuns: true });
  assert.equal(layout.text, 'درآمد ۱۲٫۵');
  const scanned = scanWordLayout([
    { text: 'حالة', x: 100, baseline: 10, height: 12, width: 27 },
    { text: 'الكتاب', x: 60, baseline: 10, height: 12, width: 30 },
  ], { width: 160, height: 50 }, 1);
  assert.equal(scanned.blocks[0].text, 'حالة الكتاب');
  const { document, styles } = await contents({ pages: [{ number: 1, mode: 'native', blocks: [
    ...layout.blocks, ...scanned.blocks,
    { kind: 'paragraph', parts: [{ text: 'रा' }, { text: 'जस्व' }] },
    { kind: 'paragraph', parts: [{ text: '收' }, { text: '入' }] },
    { kind: 'table', columns: [0, .5, 1], rows: [['Office', 'Amount'], ['مكتب PDF', '000127']] },
  ] }] });
  assert.match(document, /<w:bidi\/>/u);
  assert.match(document, /<w:rtl\/>/u);
  assert.match(document, /w:bidi="fa-IR"/u);
  assert.match(document, /w:val="hi-IN"/u);
  assert.match(document, /w:eastAsia="zh"/u);
  const defaults = styles.match(/<w:docDefaults>.*?<\/w:docDefaults>/u)[0];
  assert.match(defaults, /w:ascii="Arial"/u);
  assert.match(defaults, /w:eastAsia="Microsoft YaHei"/u);
  assert.match(document, /收入/u);
  assert.match(document, /राजस्व/u);
  assert.match(document, /<w:tc>[\s\S]*?<w:bidi\/>[\s\S]*?مكتب /u);
  const latin = document.match(/<w:r>[^]*?<\/w:r>/gu).find((run) => run.includes('PDF'));
  assert.doesNotMatch(latin, /w:rtl/u);
});

test('keeps top-to-bottom Japanese runs contiguous and leaves ordinary horizontal rows in order', () => {
  const upright = [...'図書館は月曜日に開館します。'].map((str, i) => ({
    str, width: 12, dir: 'ltr', transform: [12, 0, 0, 12, i < 8 ? 80 : 58, 140 - (i % 8) * 12],
  }));
  const layout = readingLayout(upright, 200, undefined, { retainRuns: true });
  assert.equal(layout.text, '図書館は月曜日に開館します。');
  assert.equal(layout.blocks[0].parts.map((part) => part.text).join(''), layout.text);
  const horizontal = upright.slice(0, 8).map((item, i) => ({ ...item, transform: [12, 0, 0, 12, i * 12, 150] }));
  assert.equal(readingLayout(horizontal.reverse(), 200).text, '図書館は月曜日に');
});
