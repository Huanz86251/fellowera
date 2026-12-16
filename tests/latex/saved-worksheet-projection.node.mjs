import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { utils, write } from 'xlsx';
import { inspectSavedWorksheet, projectSavedWorksheet } from '../../scripts/latex-saved-worksheet.mjs';
import { maxSavedWorksheetEvidenceBytes } from '../../src/latex/savedWorksheetEvidence.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const error = code => ({ code: 'worksheet-evidence-' + code });
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function workbook(sheets) {
  const book = utils.book_new();
  for (const { name, data } of sheets) utils.book_append_sheet(book, data, name);
  book.Workbook = { Sheets: sheets.map(({ name, hidden }) => ({ name, Hidden: hidden ?? 0 })) };
  return Buffer.from(write(book, { type: 'buffer', bookType: 'xlsx', compression: true, bookSST: true }));
}

function worksheet(values) {
  return workbook([{ name: 'Trials', data: values }]);
}

function fixture() {
  const data = utils.aoa_to_sheet([[], ['OUTSIDE RANGE', 6.375, 2.5, 3.875, '0017'], [null, 199.25]]);
  data.B2.f = 'SUM(C2:D2)';
  data.B3.f = '1+2';
  return workbook([
    { name: 'Sealed sheet', data: utils.aoa_to_sheet([['HIDDEN SHEET CONTENT']]), hidden: 2 },
    { name: 'Trials', data },
    { name: 'Comparison', data: utils.aoa_to_sheet([['OTHER WORKSHEET CONTENT']]) },
  ]);
}

function packageWith(bytes, addenda) {
  return zipSync({ ...unzipSync(bytes), ...addenda });
}

function revisePart(bytes, path, update) {
  const parts = unzipSync(bytes);
  const before = decoder.decode(parts[path]);
  const after = update(before);
  assert.notEqual(after, before);
  parts[path] = encoder.encode(after);
  return zipSync(parts);
}

test('inspects visible physical tabs and returns only the exact requested worksheet cells', async () => {
  const bytes = fixture();
  const fileDigest = digest(bytes);
  const inspection = await inspectSavedWorksheet(bytes);
  assert.deepEqual(inspection, { sha256: fileDigest, sheets: [{ index: 1, name: 'Trials' }, { index: 2, name: 'Comparison' }] });
  await assert.rejects(() => projectSavedWorksheet(bytes, { sheetIndex: 0, range: 'A1' }), error('unavailable'));
  const values = await projectSavedWorksheet(bytes, { sheetIndex: 1, range: 'B2:E3' });
  assert.deepEqual(values, { sha256: fileDigest, sheet: { index: 1, name: 'Trials' }, range: 'B2:E3', cells: [
    { address: 'B2', value: '6.375', type: 'n', formula: 'SUM(C2:D2)', cacheStatus: 'present' },
    { address: 'C2', value: '2.5', type: 'n' }, { address: 'D2', value: '3.875', type: 'n' },
    { address: 'E2', value: '0017', type: 's' },
    { address: 'B3', value: '199.25', type: 'n', formula: '1+2', cacheStatus: 'present' },
    { address: 'C3' }, { address: 'D3' }, { address: 'E3' },
  ] });
  assert.doesNotMatch(JSON.stringify(values), /OUTSIDE RANGE|HIDDEN SHEET CONTENT|OTHER WORKSHEET CONTENT/u);
  assert.deepEqual(await projectSavedWorksheet(bytes, { sheetIndex: 1, range: 'B2:E3' }), values);
});

test('withholds nested, cross-sheet, external, named and opaque formula caches', async () => {
  const data = utils.aoa_to_sheet([[], [733, 612, 613, 614, 615, 616, 9.25, 5, 4.25, 999]]);
  data.B2.f = 'SUM(C2)';
  data.C2.f = 'Comparison!A1';
  data.D2.f = 'SUM(A2)';
  data.E2.f = 'INDIRECT("Comparison!A1")';
  data.F2.f = '[outside.xlsx]Trial!B2';
  data.G2.f = 'H2+I2';
  data.J2.f = 'PrivateMeasure';
  const bytes = workbook([{ name: 'Trials', data }, { name: 'Comparison', data: utils.aoa_to_sheet([[8765]]) }]);
  const { cells } = await projectSavedWorksheet(bytes, { sheetIndex: 0, range: 'B2:J2' });
  for (const address of ['B2', 'C2', 'D2', 'E2', 'F2', 'J2']) {
    assert.deepEqual(cells.find(cell => cell.address === address), { address, cacheStatus: 'withheld' });
  }
  assert.deepEqual(cells.find(cell => cell.address === 'G2'), { address: 'G2', value: '9.25', type: 'n',
    formula: 'H2+I2', cacheStatus: 'present' });
  assert.doesNotMatch(JSON.stringify(cells), /Comparison|733|612|613|614|615|616|999|8765|PrivateMeasure|outside\.xlsx/u);
});

test('withholds a selected array follower and formula that would consume its cached value', async () => {
  const data = utils.aoa_to_sheet([[400, 401, 402, 8]]);
  data.A1.f = 'Comparison!A1:A2';
  data.A1.F = 'A1:B1';
  data.C1.f = 'SUM(B1)';
  const bytes = workbook([{ name: 'Trials', data }, { name: 'Comparison', data: utils.aoa_to_sheet([[700], [800]]) }]);
  const xml = decoder.decode(unzipSync(bytes)['xl/worksheets/sheet1.xml']);
  assert.match(xml, /<f t="array" ref="A1:B1">/u);
  const { cells } = await projectSavedWorksheet(bytes, { sheetIndex: 0, range: 'B1:D1' });
  assert.deepEqual(cells, [{ address: 'B1', cacheStatus: 'withheld' }, { address: 'C1', cacheStatus: 'withheld' },
    { address: 'D1', value: '8', type: 'n' }]);
});

test('keeps a missing cache distinct from empty and missing cells', async () => {
  const data = utils.aoa_to_sheet([[6.5, null, '']]);
  data.A1.f = '1+2';
  const original = worksheet(data);
  const bytes = revisePart(original, 'xl/worksheets/sheet1.xml', xml => xml.replace('<v>6.5</v>', ''));
  const { cells } = await projectSavedWorksheet(bytes, { sheetIndex: 0, range: 'A1:C1' });
  assert.deepEqual(cells[0], { address: 'A1', formula: '1+2', cacheStatus: 'missing' });
  assert.deepEqual(cells[1], { address: 'B1' });
  assert.deepEqual(cells[2], { address: 'C1', value: '', type: 's' });
});

test('bounds the compressed package, expanded entries and package total before reading cells', async () => {
  const bytes = fixture();
  await assert.rejects(() => inspectSavedWorksheet(Buffer.alloc(maxSavedWorksheetEvidenceBytes + 1)), error('size'));
  const large = packageWith(bytes, { 'large.xml': new Uint8Array(4 * 1024 * 1024 + 1) });
  assert.ok(large.byteLength < maxSavedWorksheetEvidenceBytes);
  await assert.rejects(() => inspectSavedWorksheet(large), error('size'));
  const total = new Uint8Array(3 * 1024 * 1024);
  await assert.rejects(() => inspectSavedWorksheet(packageWith(bytes, { 'one.xml': total, 'two.xml': total, 'three.xml': total })), error('size'));
  const parts = Object.fromEntries(Array.from({ length: 129 }, (_, index) => [`part${index}.xml`, new Uint8Array([88])]));
  await assert.rejects(() => inspectSavedWorksheet(packageWith(bytes, parts)), error('size'));
});

test('refuses a selected worksheet whose actual size exceeds its ZIP declaration', async () => {
  const bytes = Buffer.from(packageWith(worksheet(utils.aoa_to_sheet([[42]])), {}));
  const name = 'xl/worksheets/sheet1.xml';
  const localName = bytes.indexOf(name);
  const centralName = bytes.indexOf(name, localName + name.length);
  assert.equal(bytes.readUInt32LE(localName - 30), 0x04034b50);
  assert.equal(bytes.readUInt32LE(centralName - 46), 0x02014b50);
  const actual = bytes.readUInt32LE(localName - 8);
  assert.equal(bytes.readUInt32LE(centralName - 22), actual);
  bytes.writeUInt32LE(actual - 1, localName - 8);
  bytes.writeUInt32LE(actual - 1, centralName - 22);
  assert.equal((await inspectSavedWorksheet(bytes)).sheets[0].name, 'Trials');
  await assert.rejects(() => projectSavedWorksheet(bytes, { sheetIndex: 0, range: 'A1' }), error('unavailable'));
});

test('rejects duplicate ZIP paths and case aliases, and refuses ambiguous worksheet names', async () => {
  const bytes = fixture();
  await assert.rejects(() => inspectSavedWorksheet(packageWith(bytes, { 'XL/workbook.xml': new Uint8Array([88]) })), error('unavailable'));
  const memberA = 'test/a.xml';
  const memberB = 'test/b.xml';
  const duplicate = Buffer.from(packageWith(bytes, { [memberA]: new Uint8Array([88]), [memberB]: new Uint8Array([89]) }));
  let matches = 0;
  for (let offset = duplicate.indexOf(memberB); offset >= 0; offset = duplicate.indexOf(memberB, offset + memberB.length)) {
    duplicate.write(memberA, offset, 'utf8');
    matches++;
  }
  assert.equal(matches, 2);
  await assert.rejects(() => projectSavedWorksheet(duplicate, { sheetIndex: 1, range: 'B2:D2' }), error('unavailable'));
  const ambiguousSheets = revisePart(bytes, 'xl/workbook.xml', xml => xml.replace('name="Comparison"', 'name="TRIALS"'));
  await assert.rejects(() => inspectSavedWorksheet(ambiguousSheets), error('unavailable'));
});

test('validates the exact A1 spelling and caps both individual values and the combined projection', async () => {
  const bytes = fixture();
  for (const range of ['b2:d2', 'D2:B2', 'B2:B2', 'XFE1', 'A1048577', 'B2, D2']) {
    await assert.rejects(() => projectSavedWorksheet(bytes, { sheetIndex: 1, range }), error('input'));
  }
  await assert.rejects(() => projectSavedWorksheet(bytes, { sheetIndex: 1, range: 'A1:A3' }), error('size'));
  await assert.rejects(() => projectSavedWorksheet(bytes, { sheetIndex: 1, range: 'A1:M2' }), error('size'));
  await assert.rejects(() => projectSavedWorksheet(worksheet(utils.aoa_to_sheet([['水'.repeat(171)]])),
    { sheetIndex: 0, range: 'A1' }), error('size'));
  const longer = 'evidence '.repeat(55);
  const rows = Array.from({ length: 2 }, () => Array(12).fill(longer));
  await assert.rejects(() => projectSavedWorksheet(worksheet(utils.aoa_to_sheet(rows)), { sheetIndex: 0, range: 'A1:L2' }), error('size'));
});

test('caps the scanned worksheet even for a one-cell evidence request', async () => {
  const data = utils.aoa_to_sheet(Array.from({ length: 25_001 }, () => [5]));
  const bytes = worksheet(data);
  assert.ok(bytes.byteLength < maxSavedWorksheetEvidenceBytes);
  assert.equal((await inspectSavedWorksheet(bytes)).sheets[0].name, 'Trials');
  await assert.rejects(() => projectSavedWorksheet(bytes, { sheetIndex: 0, range: 'A1' }), error('size'));
});

test('bounds concurrent parsers, preserves cancellation and takes an immutable byte copy', async () => {
  const bytes = fixture();
  const sha256 = digest(bytes);
  const first = inspectSavedWorksheet(bytes);
  const canceled = new AbortController();
  const second = inspectSavedWorksheet(bytes, { signal: canceled.signal });
  const rejected = assert.rejects(second, { name: 'AbortError' });
  await assert.rejects(() => inspectSavedWorksheet(bytes), error('busy'));
  bytes.fill(0);
  canceled.abort();
  await rejected;
  assert.equal((await first).sha256, sha256);
  assert.ok((await inspectSavedWorksheet(fixture())).sheets.length > 0);
});
