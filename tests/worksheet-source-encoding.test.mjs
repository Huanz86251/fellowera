import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { exportFigure } from '../src/diagram/export.js';
import { newWorkbookAsset, worksheetItem } from '../src/diagram/media.js';
import { diagramDefaults, readDiagramRecord } from '../src/diagram/model.js';
import { openDrawingFile, packDrawingFile } from '../src/diagram/project-file.js';
import { openSheetPreview } from '../src/spreadsheet/sheet-preview.js';
import { createSheetPreviewClient, readWorksheetTableWindow } from '../src/spreadsheet/sheet-preview-client.js';

const nameBytes = Buffer.from('yOLg7e7i', 'base64'); // Иванов in Windows-1251
const western = new TextDecoder('windows-1252').decode(nameBytes);
const memo = 'Ledger memo '.repeat(47);
const selection = { index: 0, row: 1, column: 0, rows: 1, columns: 2 };

function ledger(separator = ',') {
  return new File(['Author', separator, 'Note\r\n', nameBytes, separator, memo, nameBytes, '\r\n'],
    separator === ',' ? 'Ledger.csv' : 'Ledger.tsv');
}

test('keeps the chosen legacy code page per window without changing detection for other reads', async () => {
  for (const file of [ledger(), ledger('\t')]) {
    const russian = await openSheetPreview(file, ['ru']);
    const { sourceEncoding } = await russian.previewWindow(0, selection);
    assert.equal(sourceEncoding, 'windows-1251');
    const shared = await openSheetPreview(file, ['en']);
    const read = (encoding) => shared.previewWindow(0, { ...selection, sourceEncoding: encoding, fullText: true });
    assert.deepEqual((await read(sourceEncoding)).cells, [['Иванов', memo + 'Иванов']]);
    assert.equal((await read()).sourceEncoding, 'windows-1252');
    assert.equal((await read('windows-1252')).cells[0][1], memo + western);
    assert.equal((await read(sourceEncoding)).cells[0][1], memo + 'Иванов');
    assert.equal((await read()).cells[0][1], memo + western);
  }
});

test('prefers valid Unicode and respects a byte-order mark even with a saved legacy code page', async () => {
  const text = 'Author,Note\r\nИванов,東京';
  const range = { ...selection, sourceEncoding: 'windows-1251' };
  for (const bytes of [Buffer.from(text), Buffer.from('\uFEFF' + text), Buffer.from('\uFEFF' + text, 'utf16le')]) {
    const source = await openSheetPreview(new File([bytes], 'Ledger.csv'), ['en']);
    const snapshot = await source.previewWindow(0, range);
    assert.deepEqual(snapshot.cells, [['Иванов', '東京']]);
    assert.equal(snapshot.sourceEncoding, undefined);
  }
  const invalid = await openSheetPreview(new File(['\uFEFF', ledger()], 'Invalid.csv'), ['en']);
  await assert.rejects(invalid.previewWindow(0, range), { issue: 'workbook-source-encoding' });
});

// Run the preview worker serially in this process with an English reader.
async function installPreviewWorker(context) {
  const scope = {};
  class PreviewWorker {
    postMessage(data) {
      if (data.action === 'open') data.payload.languages = ['en'];
      scope.postMessage = (answer) => this.onmessage({ data: answer });
      scope.onmessage({ data });
    }
    terminate() {}
  }
  for (const [key, value] of [['self', scope], ['Worker', PreviewWorker]]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  await import('../src/spreadsheet/sheet-preview.worker.js');
}

test('retains per-table decoders in a portable drawing, its editable exports and worksheet reads', async (context) => {
  await installPreviewWorker(context);
  const signal = AbortSignal.timeout(10_000);
  const file = ledger();
  const asset = newWorkbookAsset(file);
  const objects = [];
  for (const language of ['ru', 'en']) {
    const source = await openSheetPreview(file, [language]);
    const preview = await source.previewWindow(0, selection);
    objects.push(worksheetItem(objects.length + 1, asset, { index: 0, name: 'Ledger' }, preview, [0, objects.length * 100], diagramDefaults));
  }
  const packed = await packDrawingFile('project', [{ name: 'Review', objects }], new Map([[asset.id, asset]]));
  const { entries: [board], assets } = await openDrawingFile(new File([packed], 'Review.strata-diagram'), signal);
  assert.deepEqual(board.objects.map(({ preview }) => preview.sourceEncoding), ['windows-1251', 'windows-1252']);
  assert.equal(assets.size, 1);
  const options = { scope: 'drawing', title: 'Review' };
  const drawio = await exportFigure(board.objects, { ...options, format: 'drawio' }, signal, assets);
  const slides = await exportFigure(board.objects, { ...options, format: 'pptx' }, signal, assets);
  const zip = new ZipReader(new BlobReader(slides));
  try {
    const slide = (await zip.getEntries()).find(({ filename }) => filename === 'ppt/slides/slide1.xml');
    for (const xml of [await drawio.text(), await slide.getData(new TextWriter())]) {
      assert.ok(xml.includes(memo + 'Иванов'));
      assert.ok(xml.includes(memo + western));
    }
  } finally { await zip.close(); }

  const client = createSheetPreviewClient(board.objects[0].preview.sourceEncoding);
  try {
    await client.call('open', { file });
    assert.equal((await readWorksheetTableWindow(client, selection)).cells[0][0], 'Иванов');
    const data = await client.call('project', { index: 0, first: 1, last: 1, columns: [0], limit: 1 });
    assert.deepEqual(data.rows[0].values, ['Иванов']);
    assert.equal((await client.call('range', selection)).cells[0][1], memo + 'Иванов');
    assert.equal((await client.call('range', { ...selection, sourceEncoding: 'windows-1252' })).cells[0][1], memo + western);
  } finally { client.close(); }
});

test('accepts old drawing tables and rejects unknown or malformed encoding names', () => {
  const preview = { row: 0, column: 0, totalRows: 1, totalColumns: 1, cells: [['A']] };
  const item = worksheetItem(1, newWorkbookAsset(ledger()), { index: 0, name: 'Ledger' }, preview, [0, 0], diagramDefaults);
  const record = { format: 'strata-diagram', version: 1, objects: [item] };
  assert.deepEqual(readDiagramRecord(record).objects[0].preview, preview);
  for (const invalid of ['__proto__', 'invalid', 'utf-8', null, ['windows-1251']]) {
    preview.sourceEncoding = invalid;
    assert.throws(() => readDiagramRecord(record), /Invalid worksheet encoding/u);
  }
});
