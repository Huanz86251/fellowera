import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Workbook } from '../../src/spreadsheet/book.js';
import { workbookPdf } from '../../src/pdf/edit/workbook-pdf.js';
import { createPdfWordDocument } from '../../src/pdf/pdf-word-docx.js';

const local = resolve('.local');
await mkdir(local, { recursive: true });
const folder = await mkdtemp(join(local, 'format-'));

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
  await checkWorkbook();
  await checkPdf();
  await checkWord();
} finally {
  await rm(folder, { recursive: true, force: true });
}
