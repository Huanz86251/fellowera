import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, degrees, rgb } from 'pdf-lib';
import { buildBookletPdf } from '../../src/pdf/booklet.js';
import { replacePdfPages } from '../../src/pdf/page-replacement.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { workbookPdf } from '../../src/pdf/edit/workbook-pdf.js';
import { createPdfWordDocument } from '../../src/pdf/pdf-word-docx.js';

const local = resolve('.local');
await mkdir(local, { recursive: true });
const workspace = await mkdtemp(join(local, 'format-'));
// Some portable Poppler builds use ../../var/cache for font discovery.
const folder = join(workspace, 'readers', 'files');

function run(program, ...args) {
  return execFileSync(program, args, {
    cwd: folder, timeout: 20000, env: { ...process.env, XDG_CACHE_HOME: folder, LC_ALL: 'C.UTF-8' },
  });
}

async function checkWorkbook() {
  const csv = 'Code,Amount,Date,Notes\r\n00017,19.25,2024-02-29,"Row 1 & Café, ""quoted""\n東京"\r\n'
    + '00023,-7,2025-03-01,=A2+B2\r\n00028,0,2023-09-30,Test\r\n';
  const { book, info } = await Workbook.open(new File([csv], 'Sample.csv'));
  const { blob } = await book.convert({
    format: 'xlsx', scope: 'sheet', header: true,
    columnTypes: { revision: info.revision, textColumns: [0, 3] },
  });
  await writeFile(join(folder, 'sample.xlsx'), new Uint8Array(await blob.arrayBuffer()));
  run('unzip', '-tqq', 'sample.xlsx');
  run(process.env.PYTHON || 'python3', '-I', fileURLToPath(new URL('./check-workbook.py', import.meta.url)));
  console.log('XLSX passed (unzip, openpyxl) — ZIP integrity, text columns, numbers, dates, multiline Unicode.');
}

async function checkPdf() {
  const rows = ['Sample,Reading', ...Array.from({ length: 60 }, (_, id) =>
    'Part' + String(id + 1).padStart(3, '0') + ',' + (id + 0.25))];
  const { book } = await Workbook.open(new File([rows.join('\r\n')], 'Export.csv'));
  const context = await book.convert({ format: 'pdf', scope: 'sheet', header: true });
  const { blob } = await workbookPdf(context, new AbortController().signal);
  await writeFile(join(folder, 'sample.pdf'), new Uint8Array(await blob.arrayBuffer()));
  run('qpdf', '--check', 'sample.pdf');
  const pages = run('pdftotext', '-layout', 'sample.pdf', '-').toString().trim().split('\f');
  assert.equal(pages.length, 3);
  const actual = pages.flatMap((page, index) => {
    const [header, ...data] = page.trim().split(/\n+/u).map(row => row.trim().replace(/\s+/gu, ','));
    assert.equal(header, rows[0]);
    assert(data.length > 0);
    // Render in grayscale as well. A blank page can still contain extractable text.
    const image = run('pdftoppm', '-r', '36', '-gray', '-f', String(index + 1), '-singlefile', 'sample.pdf');
    const prefix = Buffer.from('P5\n298 421\n255\n');
    assert(image.subarray(0, prefix.length).equals(prefix), 'Expected portrait A4 at 36 dpi');
    const pixels = image.subarray(prefix.length);
    assert.equal(pixels.length, 298 * 421);
    assert(pixels.filter(pixel => pixel < 170).length > 50, 'Expected visible marks on page ' + (index + 1));
    return data;
  });
  assert.deepEqual(actual, rows.slice(1));
  console.log('PDF passed (Poppler) — 3 rendered pages, repeated headers, all 60 rows in order.');
}

async function checkWideWorksheet() {
  const code = index => String(index).padStart(2, '0');
  const header = 2;
  async function print(tall) {
    const rows = Array.from({ length: 56 }, (_, row) => Array.from({ length: 16 }, (_, column) => {
      const label = 'R' + code(row) + 'C' + code(column) + 'Code0001';
      return tall && row === 4 && column === 0 ? '"' + label + '\n'.repeat(138) + 'End"' : label;
    }).join(','));
    const { book } = await Workbook.open(new File([rows.join('\r\n')], 'wide.csv'));
    book.query({ headerRow: header });
    const context = await book.convert({ format: 'pdf', scope: 'view', header: true });
    const { blob } = await workbookPdf({ ...context, orientation: 'portrait' }, new AbortController().signal);
    await writeFile(join(folder, 'wide.pdf'), new Uint8Array(await blob.arrayBuffer()));
    const pages = run('pdftotext', '-bbox', 'wide.pdf', '-').toString().match(/<page\b[^>]*>.*?<\/page>/gsu);
    const received = Array.from({ length: 16 }, () => []);
    const unaffected = [];
    for (const page of pages) {
      const cells = [...page.matchAll(/>R(\d\d)C(\d\d)Code0001<\/word>/gu)];
      const columns = new Set(cells.map(cell => Number(cell[2])));
      assert.ok(columns.size);
      for (const column of columns) {
        const printed = cells.filter(cell => Number(cell[2]) === column).map(cell => Number(cell[1]));
        assert.equal(printed.filter(row => row === header).length, 1);
        received[column].push(...printed.filter(row => row !== header));
      }
      if (!columns.has(0)) unaffected.push(page);
    }
    const expected = rows.map((_, index) => index).filter(row => row !== header);
    for (const column of received) assert.deepEqual(column, expected);
    assert.ok(unaffected.length);
    return unaffected;
  }
  // Poppler reports word positions and sizes, independently of the editor's layout calculations.
  const original = await print(false);
  const changed = await print(true);
  assert.equal(changed.length, original.length);
  for (const [index, page] of changed.entries()) assert.ok(page === original[index], 'Unexpected worksheet reflow');
  console.log('Poppler verified wide worksheet geometry, repeated headers and every data cell.');
}

async function checkReplacement(input) {
  // The visible sheets all measure 378 × 576 pt, but donor and receiver use different
  // rotations and origins. Correct placement reproduces the source without resampling.
  const host = await PDFDocument.create();
  const numbers = [6, 5, 4, 3, 2, 1];
  for (const angle of [0, 90, 180, 270, 0, 90]) {
    const [width, height] = angle % 180 ? [576, 378] : [378, 576];
    const page = host.addPage([width + 80, height + 80]);
    page.setMediaBox(-40, -40, width + 80, height + 80);
    page.setCropBox(-13, 23, width, height);
    page.setRotation(degrees(angle));
  }
  const result = await replacePdfPages(await host.save(), {
    targets: numbers.map((_, i) => i),
    sources: [{ file: new File([input], 'original.pdf'), numbers, total: numbers.length }],
  });
  await writeFile(join(folder, 'replaced.pdf'), result.bytes);
  const render = (file, page) => run('pdftoppm', '-cropbox', '-r', '72', '-f', String(page), '-singlefile', file);
  for (const [i, number] of numbers.entries()) {
    assert(render('original.pdf', number).equals(render('replaced.pdf', i + 1)), 'Artwork shifted on page ' + (i + 1));
  }
  const shifted = await PDFDocument.load(result.bytes);
  const geometry = (page) => [page.getRotation().angle, page.getCropBox(), page.getMediaBox()];
  assert.deepEqual(shifted.getPages().map(geometry), host.getPages().map(geometry));
  shifted.getPage(0).setCropBox(-9, 23, 378, 576);
  await writeFile(join(folder, 'shifted.pdf'), await shifted.save());
  assert(!render('shifted.pdf', 1).equals(render('replaced.pdf', 1)), 'Missed a same-size crop offset');
  console.log('PDF replacement passed (Poppler) — six rotated, cropped sheets and a same-size shift control.');
}

async function checkBooklet() {
  // A Letter sheet has two 378 × 576 pt slots. Use integer coordinates so
  // each source can be compared pixel for pixel, with no resampling.
  const source = await PDFDocument.create();
  for (const [index, angle] of [0, 90, 180, 270, 0, 90].entries()) {
    const [width, height] = angle % 180 ? [576, 378] : [378, 576];
    const page = source.addPage([width + 40, height + 30]);
    page.setCropBox(17, 9, width, height);
    page.setRotation(degrees(angle));
    // A distinct background and off-centre mark reveal swaps and rotations.
    page.drawRectangle({ x: 0, y: 0, width: width + 40, height: height + 30, color: rgb(0, 0, 0) });
    page.drawRectangle({ x: 17, y: 9, width, height, color: rgb(0.1 * (index + 1), 0.4, 0.8) });
    page.drawRectangle({ x: 23, y: 24, width: 70, height: 14, color: rgb(1, 1, 1) });
  }
  // Poppler renders a printable link border on a rotated, off-origin sheet only at nonzero width.
  const readLink = () => run('pdftoppm', '-cropbox', '-r', '72', '-gray', '-f', '2', '-singlefile', 'link.pdf');
  await writeFile(join(folder, 'link.pdf'), await source.save());
  const original = readLink();
  const link = source.context.obj({ Type: 'Annot', Subtype: 'Link', F: 4, Rect: [38, 64, 216, 110],
    Border: [0, 0, 2, [3, 2]], C: [1, 0, 0], Dest: [source.getPage(0).ref, 'Fit'] });
  source.getPage(1).node.addAnnot(source.context.register(link));
  const visible = await source.save();
  await writeFile(join(folder, 'link.pdf'), visible);
  assert(!readLink().equals(original), 'Poppler should show the dashed border');
  assert.deepEqual(await buildBookletPdf(visible, { indices: [2] }), { status: 'print-appearance', page: 2 });
  link.set(PDFName.of('Border'), source.context.obj([0, 0, 0, [3, 2]]));
  const input = await source.save();
  await writeFile(join(folder, 'link.pdf'), input);
  assert(readLink().equals(original), 'Zero-width link must leave the artwork unchanged');
  await writeFile(join(folder, 'original.pdf'), input);
  const render = label => run('mutool', 'draw', '-N', '-q', '-r', '72', '-o', label + '-%d.png', label + '.pdf');
  await checkReplacement(input);
  render('original');
  for (const binding of ['left', 'right']) {
    const result = await buildBookletPdf(input, { indices: [1, 2, 3, 4, 5, 6], paper: 'letter', binding });
    assert.equal(result.status, 'ready');
    await writeFile(join(folder, binding + '.pdf'), result.bytes);
    run('qpdf', '--check', binding + '.pdf');
    assert.equal(run('qpdf', '--show-npages', binding + '.pdf').toString().trim(), '4');
    render(binding);
  }
  run(process.env.PYTHON || 'python3', '-I', fileURLToPath(new URL('./check-booklet.py', import.meta.url)));
  console.log('Booklet passed (qpdf, MuPDF, Pillow) — 8 sheet sides, both bindings, rotations, crop boxes and blank slots.');
}

async function checkWord() {
  // Exercise the editable document writer with synthetic PDF extraction results.
  const doc = await createPdfWordDocument({
    filename: 'Inventory.pdf', language: 'en', keepPageBreaks: true,
    pages: [
      { number: 1, mode: 'native', blocks: [
        { kind: 'paragraph', text: 'Stock levels in São Paulo.' },
        { kind: 'table', columns: [0, 0.4, 1], rows: [['Code', 'Location'], ['00007', '東京'], ['00008', 'R&D']] },
      ] },
      { number: 2, mode: 'native', blocks: [{ kind: 'paragraph', text: 'End of inventory.' }] },
    ],
  });
  await writeFile(join(folder, 'sample.docx'), new Uint8Array(doc));
  run('unzip', '-tqq', 'sample.docx');
  const words = [];
  const { blocks } = JSON.parse(run('pandoc', '-f', 'docx', '-t', 'json', 'sample.docx').toString(), (_, value) => {
    if (value?.t === 'Str') words.push(value.c);
    return value;
  });
  assert.equal(blocks.filter(block => block.t === 'Table').length, 1);
  assert.deepEqual(words, ['Stock', 'levels', 'in', 'São', 'Paulo.', 'Code', 'Location',
    '00007', '東京', '00008', 'R&D', 'End', 'of', 'inventory.']);
  console.log('DOCX passed (unzip, Pandoc) — ZIP integrity, editable table, text order across two source pages.');
}

try {
  await mkdir(folder, { recursive: true });
  await checkWorkbook();
  await checkPdf();
  await checkWideWorksheet();
  await checkBooklet();
  await checkWord();
} finally {
  await rm(workspace, { recursive: true, force: true });
}
