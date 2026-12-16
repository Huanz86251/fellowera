import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { read } from 'xlsx';
import guides from '../src/app/guides/sheets.js';
import { Workbook } from '../src/spreadsheet/book.js';

const sample = guides['csv-to-excel'].sample;
const file = new URL('../public/' + sample.file, import.meta.url);
const csv = (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
const open = () => Workbook.open(new File([csv], 'leading-zeros.csv', { type: 'text/csv' }));

test('the CSV viewer and Excel converter show the same sample as the download', () => {
  for (const guide of [guides['csv-viewer'], guides['csv-to-excel']]) {
    assert.equal(guide.sample.file, sample.file);
    assert.equal(guide.sections.find(section => section.example).example + '\n', csv);
  }
});

test('the delivery example distinguishes 0017 from 17 when filtering and exporting', async () => {
  const { book, info } = await open();
  assert.equal(info.header, true);
  assert.equal(info.width, 5);
  assert.equal(book.get(1, 1).raw, 'Flat 2, Mill Lane');
  for (const [value, status] of [['0017', 'Held'], ['17', 'Sent']]) {
    book.query({ header: true, headerRow: 0, filters: [{ col: 0, kind: 'equals', value }] });
    const { blob, written } = await book.convert({ format: 'csv', scope: 'view' });
    assert.equal(written, 2);
    const { book: result } = await Workbook.open(new File([blob], 'matches.csv'));
    assert.equal(result.get(1, 0).raw, value);
    assert.equal(result.get(1, 2).raw, status);
  }
});

test('the sample XLSX keeps both references as text and the quantities ready to add', async () => {
  const { book, info } = await open();
  const { blob } = await book.convert({
    format: 'xlsx', scope: 'sheet', header: info.header, decimal: '.',
    columnTypes: { revision: info.revision, textColumns: [] },
  });
  const workbook = read(await blob.arrayBuffer(), { cellDates: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  assert.deepEqual([sheet.A2.t, sheet.A2.v, sheet.A3.t, sheet.A3.v], ['s', '0017', 's', '17']);
  assert.deepEqual([sheet.D2.t, sheet.D3.t], ['d', 'd']);
  assert.equal(sheet.E2.v + sheet.E3.v, 15);
});
