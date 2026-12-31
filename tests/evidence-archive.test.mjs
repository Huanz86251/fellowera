import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { calculate, replayCarriedCalculation } from '../src/evidence/calculation.js';
import { decodeEvidenceArchive, evidenceInSelection, fitSourceCrops, isEvidenceArchiveName, isSingleEvidenceRevision,
  makeEvidenceArchive, maxOriginalWorkbookFormulaBytes, publicationWorksheetSource } from '../src/evidence/evidence-archive.js';
import { createPublicationDraft } from '../src/evidence/publication-draft.js';
import { describePublicationSource, publicationPdfSource, publicationSource } from '../src/evidence/publication-sources.js';
import { loadWebCapture, readWebCapture } from '../src/evidence/web-evidence.js';
import { readEvidenceTable } from '../src/evidence/workbooks.js';
import { worksheetContent } from '../src/evidence/worksheet-scope.js';
import { Workbook } from '../src/spreadsheet/book.js';
import { stringCell, xmlText } from '../src/spreadsheet/cells.js';
import { makeExcel } from '../src/spreadsheet/ooxml.js';

const revision = 'sha256:' + 'a'.repeat(64);
const rect = [100, 80, 170, 94];
const target = { revision, page: 2, ref: { number: 6, generation: 0 }, quote: 'Find this claim [1]', bounds: rect, rectangles: [rect] };
const note = { id: 'approved-note', label: 'Cited study', text: 'Reviewed study passage', target,
  evidence: { author: 'reviewer', assessment: 'unclear', recordedAt: '2026-11-20T10:00:00Z', citation: { key: 'studyA', page: 4 },
    source: { kind: 'pdf', name: 'Study.pdf', page: 5, quote: 'The located sentence.', revision, privateBytes: [99] } } };

test('keeps a repeated evidence attachment with its original main document across identical PDFs', () => {
  const identity = 'same citation and supporting source';
  const key = JSON.stringify([target.revision, target.page, target.rectangles, identity]);
  const north = { id: 'older-north-record', key, target, identity, manuscript: { main: 'north/paper.tex' } };
  const plainPdf = { id: 'ordinary-pdf-record', key, target, identity };
  const draft = createPublicationDraft([north, plainPdf]);
  draft.attach({ ...north, id: undefined, text: 'North revised its note.' });
  draft.attach({ ...plainPdf, id: undefined, text: 'PDF reader revised its note.' });
  draft.attach({ target, identity, manuscript: { main: 'south/paper.tex' }, text: 'South saved its note.' });
  const [northCopy, plainCopy, southCopy] = draft.snapshot();
  assert.deepEqual([northCopy.id, northCopy.text], [north.id, 'North revised its note.']);
  assert.deepEqual([plainCopy.id, plainCopy.text], [plainPdf.id, 'PDF reader revised its note.']);
  assert.equal(southCopy.manuscript.main, 'south/paper.tex');
  assert.notEqual(southCopy.id, north.id);
  assert.notEqual(southCopy.id, plainPdf.id);
  draft.remove(southCopy.id);
  assert.deepEqual(draft.snapshot(), [northCopy, plainCopy]);
});

test('reopens structured evidence with its printed anchor, omitting undeclared payload fields', async () => {
  const manuscript = new File(['%PDF-1.7'], 'Manuscript.pdf', { type: 'application/pdf' });
  const file = makeEvidenceArchive(manuscript, target, [note], 7);
  assert.ok(isEvidenceArchiveName(file.name));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const archive = decodeEvidenceArchive(bytes, manuscript.size + file.size, file.name);
  assert.equal(archive.version, 1);
  assert.deepEqual(archive.base, { name: 'Manuscript.pdf', byteLength: manuscript.size, revision, pages: 7 });
  assert.equal(archive.records[0].evidence.source.quote, 'The located sentence.');
  assert.equal(archive.records[0].evidence.source.privateBytes, undefined);
  assert.deepEqual(evidenceInSelection(archive, target).map(({ id }) => id), [note.id]);
  assert.deepEqual(evidenceInSelection(archive, { ...target, quote: 'A different claim' }), []);
  assert.deepEqual(evidenceInSelection(archive, { ...target, rectangles: [[200, 80, 270, 94]] }), []);
  assert.throws(() => decodeEvidenceArchive(bytes, manuscript.size));
});

test('keeps a versioned source page region separate from the manuscript claim and validates its geometry', async () => {
  const manuscript = new File(['%PDF-1.7'], 'Manuscript.pdf', { type: 'application/pdf' });
  const sourceRect = [18, 29, 200, 42];
  const sourceRef = { number: 102, generation: 0 };
  const source = { ...publicationPdfSource({ fileName: 'Measured study.pdf', target: { ...target, page: 17,
    bounds: sourceRect, rectangles: [sourceRect], ref: sourceRef, quote: 'Only the selected occurrence.' } }), selectedBy: 'reviewer' };
  const file = makeEvidenceArchive(manuscript, target, [{ ...note, evidence: { ...note.evidence, source } }], 7);
  const archive = decodeEvidenceArchive(new Uint8Array(await file.arrayBuffer()), manuscript.size + file.size);
  assert.equal(archive.records[0].location.page, 2);
  assert.deepEqual(archive.records[0].evidence.source, { kind: 'pdf', name: 'Measured study.pdf', page: 17, revision,
    quote: 'Only the selected occurrence.', selectedBy: 'reviewer', position: { bounds: sourceRect, rectangles: [sourceRect], ref: sourceRef } });
  const encoded = new TextEncoder().encode(JSON.stringify({ ...archive, records: [{ ...archive.records[0], evidence: { ...note.evidence,
    source: { ...source, position: { ...source.position, rectangles: [[18, 29, 18, 42]] } } } }] }));
  assert.throws(() => decodeEvidenceArchive(encoded, manuscript.size + encoded.length), /invalid location or source/u);
  delete archive.records[0].evidence.source.position;
  const unlocated = new TextEncoder().encode(JSON.stringify(archive));
  assert.throws(() => decodeEvidenceArchive(unlocated, manuscript.size + unlocated.length), /invalid location or source/u);
});

test('requires a confirmed current page when granting a record from an earlier revision', () => {
  const previous = { originalIsCurrent: false, records: [{ ...note, location: target }] };
  assert.deepEqual(evidenceInSelection(previous, target), []);
  const moved = { ...previous, currentPages: new Map([[2, 4]]) };
  assert.deepEqual(evidenceInSelection(moved, target), []);
  assert.deepEqual(evidenceInSelection(moved, { ...target, page: 4 }), moved.records);
  assert.deepEqual(evidenceInSelection(moved, { ...target, page: 4, ref: { number: 8, generation: 0 } }), []);
});

test('grants only evidence relocated on the new manuscript while retaining the earlier review', async () => {
  const manuscript = new File(['%PDF-1.7'], 'Edited manuscript.pdf', { type: 'application/pdf' });
  const next = { ...target, revision: 'sha256:' + 'b'.repeat(64), page: 1 };
  const { revision: recordedRevision, ...location } = target;
  const origin = { name: 'Previous manuscript.pdf', revision: recordedRevision, pages: 7, location };
  const file = makeEvidenceArchive(manuscript, next, [
    { ...note, target: next, origin },
    { ...note, id: 'history-only', target, origin, historical: true },
  ], 2);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const archive = decodeEvidenceArchive(bytes, manuscript.size + file.size, file.name);
  assert.equal(archive.version, 2);
  assert.match(file.name, /^strata-evidence-v2-/u);
  assert.throws(() => decodeEvidenceArchive(bytes, manuscript.size + file.size, file.name.replace('-v2-', '-v1-')), /supported/u);
  assert.equal(archive.base.revision, next.revision);
  assert.deepEqual(archive.records.map(({ origin: prior }) => prior), [origin, origin]);
  assert.equal(archive.records[0].location.page, 1);
  assert.equal(archive.records[1].location.page, 2);
  assert.equal(archive.records[1].historical, true);
  assert.deepEqual(evidenceInSelection({ ...archive, originalIsCurrent: true }, next).map(({ id }) => id), [note.id]);
  assert.deepEqual(evidenceInSelection({ ...archive, originalIsCurrent: true }, { ...next, page: 2 }), []);

  const downgraded = new TextEncoder().encode(JSON.stringify({ ...archive, version: 1 }));
  assert.throws(() => decodeEvidenceArchive(downgraded, manuscript.size + downgraded.length), /invalid location/u);
  delete archive.records[1].origin;
  const invalid = new TextEncoder().encode(JSON.stringify(archive));
  assert.throws(() => decodeEvidenceArchive(invalid, manuscript.size + invalid.length), /invalid location/u);
});

test('reopens a recognized scan region only under a covering region in its verified manuscript revision', async () => {
  const manuscript = new File(['%PDF-1.7'], 'Scan.pdf', { type: 'application/pdf' });
  const saved = { ...target, quote: 'Recognized quantity 858', ocr: { language: 'eng', truncated: false, discarded: true } };
  const file = makeEvidenceArchive(manuscript, target, [note, { ...note, id: 'recognized', target: saved }], 7);
  const archive = decodeEvidenceArchive(new Uint8Array(await file.arrayBuffer()), manuscript.size + file.size);
  const reading = archive.records[1].location;
  assert.deepEqual(reading.ocr, { language: 'eng', truncated: false });

  const current = { ...archive, originalIsCurrent: true };
  const selection = { ...target, quote: '', region: true };
  assert.deepEqual(evidenceInSelection(current, selection).map(({ id }) => id), ['recognized']);
  assert.deepEqual(evidenceInSelection(archive, selection), []);
  assert.deepEqual(evidenceInSelection(current, { ...selection, bounds: [101, 80, 170, 94] }), []);
  assert.deepEqual(evidenceInSelection(current, { ...selection, ref: { number: 7, generation: 0 } }), []);
  assert.deepEqual(evidenceInSelection(current, { ...target, quote: saved.quote }), []);

  reading.rectangles = [rect, rect];
  const invalid = new TextEncoder().encode(JSON.stringify(archive));
  assert.throws(() => decodeEvidenceArchive(invalid, manuscript.size + invalid.length), /invalid location/u);
});

test('an accepted international address fits the capture and the reopened PDF evidence archive', async () => {
  const capture = { version: 1, kind: 'web', title: 'River log', excerpt: 'Flood stage', accessedAt: '2026-06-05T06:00:00Z' };
  const prefix = 'https://example.invalid/東京?q=';
  const room = 2048 - new URL(prefix).href.length;
  const input = { ...capture, url: prefix + 'a'.repeat(room) };
  const saved = readWebCapture(input);
  assert.equal(saved.url.length, 2048);
  assert.deepEqual(await loadWebCapture(new File([JSON.stringify(saved)], 'source.json')), saved);
  const source = publicationSource({ capture: saved });
  const paper = new File(['%PDF-1.7'], 'Paper.pdf');
  const archive = makeEvidenceArchive(paper, target, [{ ...note, evidence: { ...note.evidence, source } }], 7);
  const reopened = decodeEvidenceArchive(new Uint8Array(await archive.arrayBuffer()), paper.size + archive.size, archive.name);
  assert.equal(reopened.records[0].evidence.source.url, saved.url);
  for (const url of [input.url + 'b', 'https://example.invalid/' + '日'.repeat(226)]) {
    assert.ok(url.length <= 2048 && new URL(url).href.length > 2048);
    assert.throws(() => readWebCapture({ ...capture, url }), /web address/u);
  }
});

test('UTC normalization keeps web captures inside the supported four-digit year range', () => {
  const capture = { version: 1, kind: 'web', url: 'https://example.invalid/', title: 'A', excerpt: 'B' };
  for (const accessedAt of ['0000-01-01T00:00:00+00:01', '9999-12-31T23:59:00-00:01']) {
    assert.throws(() => readWebCapture({ ...capture, accessedAt }), /access time/u);
  }
  for (const accessedAt of ['0000-01-01T00:01:00+00:01', '9999-12-31T23:58:59-00:01']) {
    const saved = readWebCapture({ ...capture, accessedAt });
    assert.deepEqual(readWebCapture(saved), saved);
  }
});

test('checks the local web capture date before converting the access time to UTC', async () => {
  const load = accessedAt => loadWebCapture(new File([JSON.stringify({
    version: 1, kind: 'web', url: 'https://example.invalid/tides', title: 'Tide log', excerpt: 'High tide', accessedAt,
  })], 'capture.json'));
  for (const stamp of ['2025-02-29T12:00:00Z', '2024-02-30T01:15:00+05:30', '2100-02-29T23:59:00-07:00',
    '2026-04-31T07:15:00+05:30', '2024-02-29T12:00:00', '2024-02-29T23:60:00Z']) {
    await assert.rejects(load(stamp), /access time/u, stamp);
  }
  for (const [stamp, utc] of [
    ['2000-02-29T00:15:00.05+05:30', '2000-02-28T18:45:00.050Z'],
    ['2024-02-29T23:30:00-07:00', '2024-03-01T06:30:00.000Z'],
    ['0099-12-31T23:59:59.999Z', '0099-12-31T23:59:59.999Z'],
  ]) {
    const source = publicationSource({ capture: await load(stamp) });
    assert.equal(source.accessedAt, utc);
    assert.deepEqual(describePublicationSource(source).lines, ['High tide', 'https://example.invalid/tides', utc]);
  }
});

test('copies at most two authorized worksheet rows with physical cell addresses', () => {
  const cells = Array.from({ length: 13 }, (_, index) => ({ text: 'value ' + index }));
  const snapshot = { target: { kind: 'workbook', name: 'Study.xlsx', revision, sheet: { name: 'Data' }, range: 'D38:P42' },
    left: 3, rows: Array.from({ length: 5 }, (_, index) => ({ row: 37 + index, cells })) };
  const source = publicationSource(snapshot);
  assert.equal(source.sourceRows, 5);
  assert.equal(source.sourceColumns, 13);
  assert.equal(source.rows.length, 2);
  assert.equal(source.rows[0].length, 12);
  assert.equal(source.rows[0][0].cell, 'D38');
  assert.equal(source.rows[1][11].cell, 'O39');
});

test('carries verbatim reviewed XLSX expressions and distinguishes cache-only cells', async () => {
  const valid = 'IF(1 < 2,\n  LEN("🧪") + 16, \'[unopened.xlsx]Data\'!D5)';
  const tooLong = 'LEN("' + '界'.repeat(350) + '")';
  const base = 'B2*2';
  const missing = 'SUM(B2:B3)';
  const outside = '"Omitted worksheet row"';
  assert.ok(tooLong.length < maxOriginalWorkbookFormulaBytes && Buffer.byteLength(tooLong) > maxOriginalWorkbookFormulaBytes);
  const numeric = (value) => ({ type: 'n', raw: String(value) });
  const { blob } = await makeExcel({ sheets: [{ sheetName: 'Runs', width: 4, rows: [
    ['ID', 'Amount', 'Shared', 'Other'].map(stringCell),
    [stringCell('0017'), numeric(17), numeric(34), numeric(350)],
    [stringCell('0023'), numeric(23), numeric(46), numeric(40)],
    [stringCell('0049'), numeric(49), numeric(98), numeric(0)],
  ] }] });
  const reader = new ZipReader(new BlobReader(blob));
  const writer = new ZipWriter(new BlobWriter());
  const formulaParts = {
    B2: '<f>' + xmlText(valid) + '</f><v>17</v>',
    C2: '<f t="shared" ref="C2:C3" si="0">' + base + '</f><v>34</v>',
    C3: '<f t="shared" si="0"/><v>46</v>',
    D2: '<f>' + xmlText(tooLong) + '</f><v>350</v>',
    D3: '<f>' + missing + '</f>',
    B4: '<f>' + xmlText(outside) + '</f><v>49</v>',
  };
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      let xml = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/worksheets/sheet1.xml') {
        for (const [cell, body] of Object.entries(formulaParts)) {
          const current = new RegExp('(<c r="' + cell + '"[^>]*>).*?(</c>)', 'su');
          assert.match(xml, current);
          xml = xml.replace(current, (_, start, end) => start + body + end);
        }
      }
      await writer.add(entry.filename, new TextReader(xml));
    }
  } finally { await reader.close(); }
  const workbook = new File([await writer.close()], 'Measured trials.xlsx');
  const digest = 'sha256:' + createHash('sha256').update(Buffer.from(await workbook.arrayBuffer())).digest('hex');
  const { book, info } = await Workbook.open(workbook);
  let snapshot;
  try {
    snapshot = await readEvidenceTable({ info, id: 'trials', documentId: 'workbook-review',
      client: { call(method, args) {
        assert.equal(method, 'readTable');
        return book.readTable(args);
      } } }, 'A2:D4', new AbortController().signal, { header: false });
  } finally { await book.source.reader.close(); }
  assert.equal(snapshot.revision, digest);
  assert.equal(snapshot.rows[0].cells[1].formula, valid);
  assert.equal(snapshot.rows[1].cells[2].formula, '');
  assert.equal(snapshot.rows[1].cells[3].issue, true);
  const source = publicationSource(worksheetContent(snapshot));
  // The revision digest can contain the omitted ID 0049 anywhere in its hex digits.
  // Compare the entire snapshot, including the exact digest and the two approved rows.
  const { rows: publishedRows, ...metadata } = source;
  assert.deepEqual(metadata, { kind: 'workbook', name: 'Measured trials.xlsx', revision: digest,
    sheet: 'Runs', range: 'A2:D4', sourceRows: 3, sourceColumns: 4 });
  assert.deepEqual(publishedRows, [
    [{ cell: 'A2', value: '0017' }, { cell: 'B2', value: '17', originalFormula: valid, usedFormulaCache: true },
      { cell: 'C2', value: '34', originalFormula: base, usedFormulaCache: true },
      { cell: 'D2', value: '350', usedFormulaCache: true }],
    [{ cell: 'A3', value: '0023' }, { cell: 'B3', value: '23' }, { cell: 'C3', value: '46', usedFormulaCache: true },
      { cell: 'D3', value: '', originalFormula: missing }],
  ]);
  assert.deepEqual(publicationWorksheetSource(source), source);
  assert.equal(publicationWorksheetSource({ ...source, rows: [[{ cell: 'E2', value: '2', originalFormula: valid }]] }), null);
  assert.equal(publicationWorksheetSource({ ...source, rows: [[{ cell: 'D2', value: '350', originalFormula: tooLong }]] }), null);
  const translate = (_zh, english) => english;
  const description = describePublicationSource(source, translate);
  assert.ok(description.lines.includes('B2 · Original Excel formula · ' + valid));
  assert.ok(description.lines.includes('D2 · Used a formula cache'));
  assert.ok(!description.lines.some((line) => line.includes(tooLong) || line.startsWith('C3 · Original')));

  const { rows: [first, second] } = calculate({
    version: 1, sources: [{ id: 'trials', keys: ['A'] }],
    inputs: [{ id: 'sample', source: 'trials', column: 'C', acceptCached: true }],
    steps: [], output: 'sample',
  }, [snapshot]);
  first.inputs[0].location.range = 'C2:C2';
  const calculation = publicationSource({ row: first }, null, translate);
  assert.equal(calculation.inputs[0].location.range, 'C2');
  assert.equal(calculation.inputs[0].location.revision, digest);
  assert.equal(calculation.inputs[0].originalFormula, base);
  assert.deepEqual(replayCarriedCalculation(calculation), { status: 'matched', display: '34.00' });
  const cacheOnly = publicationSource({ row: second }, null, translate);
  assert.equal(cacheOnly.inputs[0].location.range, 'C3');
  assert.equal(cacheOnly.inputs[0].usedFormulaCache, true);
  assert.equal(cacheOnly.inputs[0].originalFormula, undefined);
  assert.ok(!describePublicationSource(cacheOnly, translate).lines.some((line) => line.includes('Original Excel formula')));
  const normalizedCalculation = publicationWorksheetSource(calculation);
  assert.deepEqual(normalizedCalculation.inputs[0].location, { name: workbook.name, sheet: 'Runs', range: 'C2', revision: digest });
  first.inputs[0].location.range = 'C2:C3';
  const broader = publicationSource({ row: first }, null, translate).inputs[0];
  assert.equal(broader.originalFormula, undefined);

  const manuscript = new File(['%PDF-1.7'], 'Manuscript.pdf');
  const works = [source, normalizedCalculation, publicationWorksheetSource(cacheOnly)];
  const file = makeEvidenceArchive(manuscript, target,
    works.map((source, id) => ({ ...note, id: 'formula-proof-' + id, evidence: { ...note.evidence, source } })), 7);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const archive = decodeEvidenceArchive(bytes, manuscript.size + file.size, file.name);
  assert.deepEqual(archive.records.map(({ evidence }) => evidence.source), works);
  archive.records[1].evidence.source.inputs[0].location.range = 'C2:C3';
  const fault = new TextEncoder().encode(JSON.stringify(archive));
  assert.throws(() => decodeEvidenceArchive(fault, manuscript.size + fault.length), /invalid location or source/u);
});

test('keeps an older workbook and cache-only calculation evidence record unchanged', async () => {
  const workbook = { kind: 'workbook', name: 'Previous.xlsx', revision, sheet: 'Data', range: 'A1:A1',
    sourceRows: 1, sourceColumns: 1, rows: [[{ cell: 'A1', value: '017' }]] };
  const calc = { kind: 'calculation', name: 'Recorded calculation', key: ['key'],
    result: { exact: '17', display: '17', unit: '', fraction: ['17', '1'] },
    inputs: [{ id: 'stored', value: '17', exact: '17', unit: '', usedFormulaCache: true, location: {
      name: workbook.name, sheet: workbook.sheet, range: workbook.range, revision,
    } }], steps: [] };
  const manuscript = new File(['%PDF-1.7'], 'Manuscript.pdf');
  const { revision: originalRevision, ...location } = target;
  const origin = { name: manuscript.name, revision: originalRevision, pages: 7, location };
  const file = makeEvidenceArchive(manuscript, target, [workbook, calc].map((source, id) =>
    ({ ...note, id: 'old-worksheet-' + id, origin, evidence: { ...note.evidence, source } })), 7);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const archive = decodeEvidenceArchive(bytes, manuscript.size + file.size, file.name);
  assert.equal(archive.version, 2);
  assert.deepEqual(archive.records.map(({ evidence }) => evidence.source), [workbook, calc]);
  const description = describePublicationSource(calc, (_zh, english) => english);
  assert.ok(description.lines.includes('A1:A1 · Used a formula cache'));
  assert.ok(!description.lines.some((line) => line.includes('Original Excel formula')));
});

test('recognizes a single evidence revision and detects later PDF edits', () => {
  const suffix = '\n17 0 obj\nendobj\nstartxref\n481\n%%EOF\n';
  assert.equal(isSingleEvidenceRevision(suffix), true);
  assert.equal(isSingleEvidenceRevision(suffix + '19 0 obj\nendobj\nstartxref\n905\n%%EOF\n'), false);
});

test('keeps an optional bounded crop and recovers the excerpt from an invalid image', async () => {
  const crop = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPkoAAAAASUVORK5CYII=';
  const manuscript = new File(['%PDF-1.7'], 'Manuscript.pdf', { type: 'application/pdf' });
  const source = { ...note.evidence.source, position: { bounds: rect, rectangles: [rect] }, crop };
  const file = makeEvidenceArchive(manuscript, target, [{ ...note, evidence: { ...note.evidence, source } }], 7);
  const data = decodeEvidenceArchive(new Uint8Array(await file.arrayBuffer()), manuscript.size + file.size);
  const excerpt = data.records[0].evidence.source;
  assert.equal(excerpt.crop, crop);
  excerpt.crop = crop.slice(0, 44);
  const damaged = new TextEncoder().encode(JSON.stringify(data));
  const [record] = decodeEvidenceArchive(damaged, damaged.length + manuscript.size).records;
  assert.equal(record.evidence.source.crop, undefined);
  assert.equal(record.evidence.source.quote, source.quote);
});

test('keeps text records when their optional source crops exceed the delivery budget', () => {
  const crop = 'A'.repeat(20 * 1024);
  const entries = Array.from({ length: 7 }, (_, i) => ({ ...note, id: 'source-' + i,
    evidence: { ...note.evidence, source: { ...note.evidence.source, crop } } }));
  const { records } = fitSourceCrops({ records: entries });
  assert.equal(records.filter(({ evidence }) => evidence.source.crop).length, 4);
  assert.deepEqual(records.map(({ id, text }) => [id, text]), entries.map(({ id, text }) => [id, text]));
  assert.equal(entries.at(-1).evidence.source.crop, crop);
});
