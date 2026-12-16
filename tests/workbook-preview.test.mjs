import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maxRows, worksheetCellTextLimit } from '../src/spreadsheet/cells.js';
import { Workbook } from '../src/spreadsheet/book.js';
import { readDelimitedPreview } from '../src/spreadsheet/delimited-preview.js';
import { worksheetPdfLimits } from '../src/spreadsheet/format.js';

test('opens a bounded read-only CSV preview and downloads the byte-exact original after a view change', async () => {
  const head = 'id,code,note,flag\r\n' + 'item,007,first,on\r\n'.repeat(998) +
    'last,0009,"one, two\r\nthree",on\r\n';
  const input = Buffer.from('\uFEFF' + head + 'tail,4,5,6\n'.repeat(399_000));
  const file = new File([input], 'inventory.CSV', { type: 'text/csv' });
  const previous = globalThis.self;
  const replies = new Map();
  let id = 0;
  globalThis.self = { postMessage(message) {
    if (!message.progress) replies.get(message.id)(message);
  } };
  function call(action, payload) {
    return new Promise((resolve) => {
      const next = ++id;
      replies.set(next, (value) => { replies.delete(next); resolve(value); });
      globalThis.self.onmessage({ data: { id: next, action, payload } });
    });
  }
  try {
    await import('../src/spreadsheet/book.worker.js');
    const failure = await call('open', { file });
    assert.equal(failure.error.issue, 'workbook-cell-limit');
    assert.deepEqual(failure.error.details.previewSource, {
      encoding: 'utf-8', separator: ',', writeBom: true, contentOffset: 0,
    });
    const opened = await call('openPreview', { file, format: 'csv', rows: 1000, source: failure.error.details.previewSource });
    assert.deepEqual(opened.value.preview, { rows: 1000, requestedRows: 1000 });
    assert.equal(opened.value.height, 1000);
    assert.equal(opened.value.size, input.length);
    assert.equal((await call('value', { row: 999, col: 1 })).value.text, '0009');
    assert.equal((await call('value', { row: 999, col: 2 })).value.text, 'one, two\r\nthree');
    assert.equal((await call('query', { header: true })).value.preview.rows, 1000);
    assert.equal((await call('paste', { row: 1, col: 1, text: 'should remain read-only' })).error.issue, 'workbook-preview-readonly');
    assert.equal((await call('convert', { format: 'csv', scope: 'all' })).error.issue, 'workbook-preview-readonly');
    const copied = await call('convert', { format: 'tsv', scope: 'range', range: 'A1000:B1000', copyToClipboard: true });
    assert.equal(await copied.value.blob.text(), 'last\t0009\r\n');
    const saved = (await call('export')).value;
    assert.deepEqual(Buffer.from(await saved.arrayBuffer()), input);
  } finally {
    if (previous === undefined) delete globalThis.self;
    else globalThis.self = previous;
  }
});

test('uses the decoded dialect and finishes a quoted UTF-16 row across chunk boundaries', async () => {
  const complete = '終端🚀\r\n' + '字'.repeat(68_000) + '\n最後';
  const text = '\uFEFFsep=;\r\ncode;description\r\n001;"' + complete + '"\r\n' + '002;rest\r\n'.repeat(1800);
  const file = new File([Buffer.from(text, 'utf16le')], 'dispatch.csv');
  const sheet = await readDelimitedPreview(file, 1000, {
    encoding: 'utf-16le', separator: ';', writeBom: true, contentOffset: 'sep=;\r\n'.length,
  });
  assert.equal(sheet.height, 1000);
  assert.equal(sheet.width, 2);
  assert.equal(sheet.rows.get(0)[0].raw, 'code');
  assert.equal(sheet.rows.get(1)[0].raw, '001');
  assert.equal(sheet.rows.get(1)[1].raw, complete);
  assert.equal(sheet.rows.get(999)[1].raw, 'rest');
});

test('reports row, paste, cell and PDF range limits through explicit diagnostic identifiers', async () => {
  const file = new File(['1,,\n'.repeat(maxRows + 1)], 'physical-rows.csv');
  await assert.rejects(Workbook.open(file), (error) =>
    error.issue === 'workbook-row-limit' && error.details.previewSource.encoding === 'utf-8');
  const bytes = 'one,two\n'.repeat(worksheetPdfLimits.rows + 1);
  const { book } = await Workbook.open(new File([bytes], 'worksheet.csv'));
  assert.throws(() => book.paste({ row: maxRows - 1, col: 0, text: 'one\ntwo' }), { issue: 'sheet-paste-extent' });
  assert.throws(() => book.paste({ row: 0, col: 0, text: 'a'.repeat(1_000_001) }), { issue: 'sheet-paste-size' });
  const limit = worksheetCellTextLimit('csv');
  assert.throws(() => book.edit({ row: 1, col: 0, type: 's', text: 'X'.repeat(limit + 1) }), { issue: 'sheet-cell-limit', details: { limit } });
  await assert.rejects(book.convert({ format: 'pdf', scope: 'range', range: 'A1:B' + (worksheetPdfLimits.rows + 1) }),
    { issue: 'sheet-pdf-extent' });
});
