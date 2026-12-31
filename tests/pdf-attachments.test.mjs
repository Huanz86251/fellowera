import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { attachmentObjectTask, associatedAttachmentObjects, readAssociatedAttachment, setAttachmentMetadata } from '../src/pdf/attachment-objects.js';
import { attachmentLimits, attachmentName, attachmentPreviewType, filterPdfAttachments, makeAttachmentArchive,
  projectPdfAttachments, resolveDocumentAttachmentNames, stagePdfAttachments } from '../src/pdf/pdf-attachments.js';
import { attachmentFixture, attachmentText } from './pdf-attachments-fixture.mjs';

const name = PDFName.of;
const text = (dictionary, key) => dictionary.lookup(name(key)).decodeText();
const utf8 = (value) => PDFHexString.of(Buffer.from('\ufeff' + value).toString('hex'));

test('stages safe Unicode names with deterministic collisions and bounded inputs', () => {
  assert.equal(attachmentName('../C:/field/drawing.pdf'), 'drawing.pdf');
  assert.equal(attachmentName('CON.csv'), '_CON.csv');
  assert.equal(attachmentName('周报\u202e.txt'), '周报_.txt');
  assert.ok(Buffer.byteLength(attachmentName('测'.repeat(200) + '.txt')) <= 196);
  const prefix = 'a'.repeat(191);
  assert.equal(attachmentName(prefix + 'q\u0307.csv'), prefix + '.csv');
  assert.equal(attachmentName('q' + '\u0307'.repeat(100) + '.csv'), 'attachment.csv');
  const rows = [{ kind: 'document', name: '仪表读数.txt', ref: { key: 'legacy-record' } }];
  const files = ['仪表读数.txt', '仪表读数.txt', 'LEGACY-RECORD'].map((name) => ({ file: { name, size: 13 } }));
  assert.deepEqual(stagePdfAttachments(files, rows, false).map(({ name }) => name), ['仪表读数 (2).txt', '仪表读数 (3).txt', 'LEGACY-RECORD (2)']);
  assert.equal(stagePdfAttachments(files.slice(0, 1), rows, true)[0].name, '仪表读数.txt');
  assert.throws(() => stagePdfAttachments([{ file: { name: 'x', size: attachmentLimits.file + 1 } }], [], false), /64 MiB/);
  assert.throws(() => stagePdfAttachments(Array(3).fill({ file: { name: 'x', size: attachmentLimits.file } }), [], false), /160 MiB/);
  assert.throws(() => stagePdfAttachments(Array(33).fill({ file: { name: 'x', size: 1 } }), [], false), /32 files/);
});

test('attachment collision checks match case variants across existing references and the new batch', () => {
  const existing = [{ kind: 'document', name: 'Straße.csv', ref: { key: 'Σ.txt' } }];
  const files = ['STRASSE.csv', 'ς.TXT', 'σ.txt', 'ı.pdf', 'i.pdf'].map(name => ({ file: { name, size: 1 } }));
  assert.deepEqual(stagePdfAttachments(files, existing, false).map(row => row.name),
    ['STRASSE (2).csv', 'ς (2).TXT', 'σ (3).txt', 'ı.pdf', 'i.pdf']);
});

test('matches multilingual attachment names and descriptions without changing the file selected', () => {
  const rows = [
    { kind: 'document', name: 'Straße.txt', description: 'τέλος' },
    { kind: 'pin', name: 'STRASSE.txt', description: 'ΤΈΛΟΣ' },
    { kind: 'document', name: 'ıstanbul.txt' },
  ];
  assert.deepEqual(filterPdfAttachments(rows, 'ＳＴＲＡＳＳＥ τέλοσ', ''), rows.slice(0, 2));
  assert.deepEqual(filterPdfAttachments(rows, 'strasse ΤΈΛΟΣ', 'document'), [rows[0]]);
  assert.equal(rows[0].name, 'Straße.txt');
  assert.deepEqual(filterPdfAttachments(rows, 'istanbul', ''), []);
  assert.deepEqual(filterPdfAttachments(rows, 'τελος', ''), []);
});

test('projects native page pins through the displayed crop and filters by words and location', () => {
  const page = { ref: { kind: 'objectNumber', objectNumber: 15 }, index: 1,
    pdfCropBox: { left: 39, bottom: 75, right: 446, top: 576 } };
  const pin = { subtype: 'file-attachment', ref: { kind: 'objectNumber', page: page.ref, objectNumber: 16 }, page: page.ref,
    rect: { x: 111, y: 324, width: 20, height: 20 }, nm: 'pin-1', file: { name: 'Note.txt', description: 'North panel log' } };
  const rows = projectPdfAttachments([{ name: 'Report.txt', ref: { kind: 'key', key: 'different key' } }], [pin, { subtype: 'text' }], [page]);
  assert.deepEqual(rows.map(({ kind }) => kind), ['document', 'pin']);
  assert.equal(rows[0].key, 'document:different key');
  assert.equal(rows[1].page, 2);
  assert.equal(rows[1].annotationName, 'pin-1');
  assert.deepEqual(rows[1].rectangle, [150, 232, 170, 252]);
  assert.deepEqual(filterPdfAttachments(rows, 'ｎｏｒｔｈ 2', 'pin'), [rows[1]]);
  assert.deepEqual(filterPdfAttachments(rows, 'north', 'document'), []);
});

test('recovers a corroborated legacy Unicode filename without replacing declared attachment aliases', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const { context } = pdf;
  const recoveredName = 'Łódź – stan.pdf';
  const asciiFirst = 'Field note Łódź.txt';
  const renamed = 'Odczyt Łódź.pdf';
  const distinctKey = 'Łódź – distinct key.pdf';
  const explicitUnicode = 'þÿ Oryginał Łódź.pdf';
  const fileNames = [
    { key: recoveredName, legacy: PDFHexString.fromText(recoveredName) },
    { key: asciiFirst, legacy: PDFHexString.fromText(asciiFirst) },
    { key: 'Alias index.pdf', legacy: PDFString.of('Rescan.pdf') },
    { key: distinctKey, legacy: PDFHexString.fromText('Łódź – intended label.pdf') },
    { key: 'Explicit index.pdf', legacy: PDFString.of('legacy.pdf'), unicode: PDFHexString.fromText(explicitUnicode) },
    { key: 'Member.txt', legacy: PDFHexString.of('FEFFD8010041002E007400780074') },
  ].map((fixture, index) => ({ ...fixture, bytes: new TextEncoder().encode('Payload ' + index) }));
  const slots = fileNames.map(({ key, legacy, unicode, bytes }) => {
    const file = context.register(context.flateStream(bytes, { Type: 'EmbeddedFile', Params: { Size: bytes.length } }));
    const spec = context.register(context.obj({ Type: 'Filespec', F: legacy, UF: unicode, EF: { F: file } }));
    const encoded = /[^\x20-\x7e]/u.test(key) ? PDFHexString.fromText(key) : PDFString.of(key);
    return [encoded, spec];
  }).sort(([left], [right]) => Buffer.compare(left.asBytes(), right.asBytes()));
  pdf.catalog.set(name('Names'), context.obj({ EmbeddedFiles: { Names: slots.flat() } }));
  const file = new File([await pdf.save({ useObjectStreams: false })], 'Attachment names.pdf');
  const engine = localEngine({});
  try {
    const doc = await engine.open({ kind: 'bytes', bytes: new Uint8Array(await file.arrayBuffer()) });
    const { attachments } = await doc.attachments.list();
    const native = projectPdfAttachments(attachments, [], []);
    const nativeRow = (key) => native.find(({ ref }) => ref.key === key);
    assert.equal(nativeRow(recoveredName).name, '\u00fe\u00ff\u0001A');
    assert.equal(nativeRow(asciiFirst).name, '\u00fe\u00ff');
    assert.equal(nativeRow('Alias index.pdf').name, 'Rescan.pdf');
    assert.equal(nativeRow('Explicit index.pdf').name, explicitUnicode);
    assert.notEqual(nativeRow(distinctKey).name, distinctKey);
    const { rows: associated, documentNames } = await attachmentObjectTask('list', { file });
    assert.deepEqual(associated, []);
    assert.deepEqual(new Set(documentNames.map(({ key }) => key)), new Set([recoveredName, asciiFirst]));
    const pending = resolveDocumentAttachmentNames(native, undefined, true);
    assert.ok(pending.every(({ name }) => !name.startsWith('\u00fe\u00ff')));
    assert.ok(pending.includes(nativeRow('Alias index.pdf')));
    const resolved = resolveDocumentAttachmentNames(native, documentNames, false);
    const get = (key) => resolved.find(({ ref }) => ref.key === key);
    const target = get(recoveredName);
    assert.equal(target.name, recoveredName);
    assert.equal(target.key, nativeRow(recoveredName).key);
    assert.equal(target.ref, nativeRow(recoveredName).ref);
    assert.equal(get(asciiFirst).name, asciiFirst);
    for (const key of [distinctKey, 'Alias index.pdf', 'Explicit index.pdf', 'Member.txt']) assert.equal(get(key), nativeRow(key));
    const ambiguous = [...native, nativeRow(recoveredName)];
    assert.deepEqual(resolveDocumentAttachmentNames(ambiguous, documentNames, false).filter(({ ref }) => ref.key === recoveredName),
      [nativeRow(recoveredName), nativeRow(recoveredName)]);
    const expected = fileNames[0].bytes;
    assert.deepEqual(await doc.attachments.download(target.ref), expected);
    const { signal } = new AbortController();
    const zip = await makeAttachmentArchive([target], ({ ref }) => doc.attachments.download(ref), signal);
    const zipReader = new ZipReader(new BlobReader(zip));
    try {
      const [member] = await zipReader.getEntries();
      assert.equal(member.filename, recoveredName);
      assert.deepEqual(await member.getData(new Uint8ArrayWriter()), expected);
    } finally { await zipReader.close(); }
    const changes = { name: renamed, description: 'Verified attachment metadata' };
    await assert.rejects(attachmentObjectTask('metadata', { file, target: nativeRow(recoveredName), changes }), /changed/);
    const { bytes } = await attachmentObjectTask('metadata', { file, target, changes });
    const candidate = await engine.open({ kind: 'bytes', bytes });
    const saved = (await candidate.attachments.list()).attachments.find(({ ref }) => ref.key === recoveredName);
    assert.ok(saved);
    assert.equal(saved.name, renamed);
    assert.equal(saved.description, changes.description);
    assert.deepEqual(await candidate.attachments.download(saved.ref), expected);
    await candidate.close();
    await doc.close();
  } finally { await engine.destroy(); }
});

test('reads a shared associated file once and caps decoded output', async () => {
  const document = new Blob([await attachmentFixture()]);
  const pdf = await PDFDocument.load(await document.arrayBuffer());
  const items = associatedAttachmentObjects(pdf);
  assert.deepEqual(items.map(({ row }) => [row.name, row.relationship, row.pages]), [['核对说明.txt', 'Supplement', [2]]]);
  assert.equal(new TextDecoder().decode(await readAssociatedAttachment(items[0].stream)), attachmentText.associated);
  await assert.rejects(readAssociatedAttachment(items[0].stream, 15), /after decoding/);
  const { rows } = await attachmentObjectTask('list', { file: document });
  assert.deepEqual(rows, items.map(({ row }) => row));
  const { bytes } = await attachmentObjectTask('read', { file: document, target: rows[0] });
  assert.equal(new TextDecoder().decode(bytes), attachmentText.associated);
});

test('lists associated filenames and descriptions in PDF 2.0 UTF-8 and spaced hexadecimal strings', async () => {
  const pdf = await PDFDocument.load(await attachmentFixture(), { updateMetadata: false });
  const spec = pdf.catalog.lookup(name('AF')).lookup(1);
  spec.set(name('UF'), utf8('Café 東京.txt'));
  spec.set(name('Desc'), PDFHexString.of('FEFF 0052 00E9 0073 0075 006D 00E9'));
  const list = async () => {
    const file = new Blob([await pdf.save({ useObjectStreams: false })]);
    const { rows } = await attachmentObjectTask('list', { file });
    return rows.map(({ name, description }) => [name, description]);
  };
  pdf.catalog.set(name('Version'), name('2.0'));
  assert.deepEqual(await list(), [['Café 東京.txt', 'Résumé']]);
  spec.set(name('UF'), PDFHexString.of('efbbbfc328'));
  spec.set(name('Desc'), utf8('Café'));
  assert.deepEqual(await list(), [['ï»¿Ã(', 'Café']]);
  pdf.catalog.delete(name('Version'));
  assert.deepEqual(await list(), [['ï»¿Ã(', 'ï»¿CafÃ©']]);
});

test('edits PDF 2.0 UTF-8 document and pin names returned by the native reader', async () => {
  const pdf = await PDFDocument.load(await attachmentFixture(), { updateMetadata: false });
  pdf.catalog.set(name('Version'), name('2.0'));
  const entries = pdf.catalog.lookup(name('Names')).lookup(name('EmbeddedFiles')).lookup(name('Names'));
  entries.set(0, utf8('gauge–Å'));
  entries.lookup(1).set(name('UF'), utf8('Łódź 記録.txt'));
  // This writer put the same UTF-8 name in the name tree and the older byte-string field.
  entries.set(2, utf8('résumé.csv'));
  entries.lookup(3).delete(name('UF'));
  entries.lookup(3).set(name('F'), utf8('résumé.csv'));
  const unresolved = { kind: 'document', name: 'ï»¿rÃ©sumÃ©.csv', ref: { key: 'résumé.csv' } };
  assert.throws(() => setAttachmentMetadata(pdf, unresolved, { name: 'wrong.csv' }), /changed/);
  const pin = pdf.getPage(1).node.Annots().lookup(0);
  pin.set(name('NM'), utf8('north–Δ'));
  pin.lookup(name('FS')).set(name('UF'), utf8('Málaga 檢查.txt'));
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  async function read(bytes) {
    const doc = await engine.open({ kind: 'bytes', bytes });
    try {
      const { attachments } = await doc.attachments.list();
      const { annotations } = await doc.annotations.list();
      const { pages } = await doc.pages.list();
      const { documentNames } = await attachmentObjectTask('list', { file: new Blob([bytes]) });
      return resolveDocumentAttachmentNames(projectPdfAttachments(attachments, annotations, pages), documentNames, false);
    } finally { await doc.close(); }
  }
  try {
    let bytes = await pdf.save({ useObjectStreams: false });
    for (const [kind, name, renamed] of [
      ['document', 'Łódź 記録.txt', 'Readings.txt'], ['pin', 'Málaga 檢查.txt', 'Inspection.txt'],
      ['document', 'résumé.csv', 'Pressure.csv'],
    ]) {
      const target = (await read(bytes)).find(row => row.kind === kind && row.name === name);
      assert.ok(target);
      const changes = { name: renamed, description: 'Checked' };
      const saved = await attachmentObjectTask('metadata', { file: new Blob([bytes]), target, changes });
      bytes = saved.bytes;
      await assert.rejects(attachmentObjectTask('metadata', { file: new Blob([bytes]), target, changes }), /changed/);
    }
    const rows = await read(bytes);
    assert.equal(rows.find(row => row.ref.key === 'gauge–Å').name, 'Readings.txt');
    assert.equal(rows.find(row => row.ref.key === 'résumé.csv').name, 'Pressure.csv');
    assert.equal(rows.find(row => row.annotationName === 'north–Δ').name, 'Inspection.txt');
  } finally { await engine.destroy(); }
});

test('clears an empty embedded-file index while keeping named destinations and other attachment owners', async () => {
  const original = await attachmentFixture();
  const { bytes: kept } = await attachmentObjectTask('clear-empty-embedded-files', { file: new Blob([original]) });
  assert.equal(kept, undefined);

  const pdf = await PDFDocument.load(original);
  const { context, catalog } = pdf;
  const names = catalog.lookup(name('Names'), PDFDict);
  const embedded = names.lookup(name('EmbeddedFiles'), PDFDict);
  embedded.set(name('Names'), context.obj([]));
  const destination = PDFString.of('inspection-page');
  names.set(name('Dests'), context.obj({ Names: [destination, [pdf.getPage(1).ref, 'Fit']] }));
  const { bytes } = await attachmentObjectTask('clear-empty-embedded-files', { file: new Blob([await pdf.save()]) });
  const reopened = await PDFDocument.load(bytes);
  const index = reopened.catalog.lookup(name('Names'), PDFDict);
  assert.equal(index.has(name('EmbeddedFiles')), false);
  const targets = index.lookup(name('Dests'), PDFDict).lookup(name('Names'), PDFArray);
  assert.equal(targets.lookup(0, PDFString).decodeText(), destination.decodeText());
  assert.equal(targets.lookup(1, PDFArray).get(0).tag, reopened.getPage(1).ref.tag);
  assert.equal(reopened.getPage(1).node.Annots().size(), pdf.getPage(1).node.Annots().size());
  assert.equal(reopened.catalog.lookup(name('AF'), PDFArray).size(), pdf.catalog.lookup(name('AF'), PDFArray).size());
});

test('clears only the empty legacy attachment branch and keeps the existing destinations and associations', async () => {
  const pdf = await PDFDocument.load(await attachmentFixture({ nested: true }), { updateMetadata: false });
  const names = pdf.catalog.lookup(name('Names'), PDFDict);
  const tree = names.lookup(name('EmbeddedFiles'), PDFDict);
  const run = async () => attachmentObjectTask('clear-legacy-empty-kids', {
    file: new Blob([await pdf.save({ updateFieldAppearances: false })]),
  });
  assert.deepEqual(await run(), {});
  tree.set(name('Kids'), pdf.context.obj([]));
  tree.set(name('UnexpectedData'), name('Keep'));
  assert.deepEqual(await run(), {});
  tree.delete(name('UnexpectedData'));
  const { bytes } = await run();
  const edited = await PDFDocument.load(bytes, { updateMetadata: false });
  const remaining = edited.catalog.lookup(name('Names'), PDFDict);
  assert.equal(remaining.has(name('EmbeddedFiles')), false);
  assert.equal(remaining.get(name('Dests')).tag, names.get(name('Dests')).tag);
  assert.equal(edited.getPage(0).node.Annots().size(), pdf.getPage(0).node.Annots().size());
  assert.equal(String(edited.catalog.lookup(name('AF'))), String(pdf.catalog.lookup(name('AF'))));
  assert.equal(String(edited.getPage(1).node.lookup(name('AF'))), String(pdf.getPage(1).node.lookup(name('AF'))));
  assert.equal(edited.getForm().getTextField('Retained ID').getText(), 'G-007');

  tree.delete(name('Kids'));
  tree.set(name('Names'), pdf.context.obj([]));
  assert.deepEqual(await run(), {});
  names.delete(name('EmbeddedFiles'));
  assert.deepEqual(await run(), {});
});

test('clears only the complete branched file index and keeps its old default path for ordinary flat entries', async () => {
  const nested = new Blob([await attachmentFixture({ nested: true })]);
  const flat = new Blob([await attachmentFixture()]);
  const keys = ['gauge-records', 'table-readings'];
  const remove = (file, target) => attachmentObjectTask('remove-nested-embedded-files', { file, target });
  assert.deepEqual(await remove(flat, keys), {});
  for (const incomplete of [keys.slice(0, 1), [...keys, keys[0]], [keys[0], 'a different file']]) {
    assert.deepEqual(await remove(nested, incomplete), {});
  }
  const shared = await PDFDocument.load(await nested.arrayBuffer());
  const index = shared.catalog.lookup(name('Names')).lookup(name('EmbeddedFiles'));
  const leaf = index.lookup(name('Kids')).lookup(0, PDFDict);
  leaf.set(name('AF'), shared.catalog.get(name('AF')));
  assert.deepEqual(await remove(new Blob([await shared.save()]), keys), {});
});

test('keeps page links and independently associated bytes when clearing a nested name tree with a page pin', async () => {
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const source = await attachmentFixture({ nested: true });
  const pinName = 'inspection-pin';
  const open = (bytes) => engine.open({ kind: 'bytes', bytes });
  const nativeRows = async (doc) => (await doc.attachments.list()).attachments;
  const pinned = async (doc) => (await doc.annotations.list()).annotations.find(({ nm }) => nm === pinName);
  const withDocument = async (bytes, action) => {
    const doc = await open(bytes);
    try { return await action(doc); } finally { await doc.close(); }
  };
  async function verifyContent(bytes) {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const [first, second] = pdf.getPages();
    const names = pdf.catalog.lookup(name('Names'));
    assert.equal(names.has(name('EmbeddedFiles')), false);
    const destinations = names.lookup(name('Dests'), PDFDict).lookup(name('Names'), PDFArray);
    assert.equal(destinations.lookup(0).decodeText(), 'north-station');
    assert.equal(destinations.lookup(1, PDFArray).get(0).tag, second.ref.tag);
    const links = (page) => page.node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
      .filter((annot) => annot.lookup(name('Subtype')) === name('Link'));
    assert.equal(text(links(first)[0], 'Dest'), 'north-station');
    assert.equal(text(links(second)[0].lookup(name('A')), 'URI'), 'https://example.invalid/station-manual');
    assert.equal(pdf.getForm().getTextField('Retained ID').getText(), 'G-007');
    assert.equal(second.getRotation().angle, 90);
    const items = associatedAttachmentObjects(pdf);
    const decoder = new TextDecoder();
    const titles = await Promise.all(items.map(async ({ row, stream }) =>
      [row.name, decoder.decode(await readAssociatedAttachment(stream))]));
    assert.deepEqual(new Map(titles), new Map([['核对说明.txt', attachmentText.associated], ['仪表读数.txt', attachmentText.gauge],
      ['现场备注.txt', attachmentText.pin]]));
  }
  try {
    const prepared = await withDocument(source, async (current) => {
      const rows = await nativeRows(current);
      const pin = await pinned(current);
      assert.equal(rows.length, 2);
      const snapshot = await current.download({ mode: 'rewrite', snapshotByteLimit: 128 * 1024 * 1024 });
      const { bytes } = await attachmentObjectTask('remove-nested-embedded-files', {
        file: new Blob([snapshot]), target: rows.map(({ ref }) => ref.key),
      });
      assert.ok(bytes);
      return withDocument(bytes, async (next) => {
        assert.equal((await nativeRows(next)).length, 0);
        assert.ok(await pinned(next));
        await next.apply({ ops: [{ type: 'annotations.delete', ref: pin.ref }] });
        assert.equal(await pinned(next), undefined);
        const saved = await next.download({ mode: 'rewrite' });
        await verifyContent(saved);
        // The caller retains this native document for one whole-copy undo, including the page pin.
        assert.equal((await nativeRows(current)).length, 2);
        assert.ok(await pinned(current));
        return saved;
      });
    });
    await withDocument(prepared, async (next) => {
      assert.equal((await nativeRows(next)).length, 0);
      assert.equal(await pinned(next), undefined);
      const file = new Blob(['Current inspection\\n'], { type: 'text/plain' });
      await next.apply({ ops: [{ type: 'attachments.create', file: { name: 'current.txt' }, resources: { file } }] });
      const added = await next.download({ mode: 'rewrite' });
      await withDocument(added, async (reopened) => {
        const [row] = await nativeRows(reopened);
        assert.equal(row.ref.key, 'current.txt');
        assert.equal(new TextDecoder().decode(await reopened.attachments.download(row.ref)), await file.text());
        const removed = await reopened.apply({ ops: [{ type: 'attachments.delete', ref: row.ref }] });
        assert.equal((await nativeRows(reopened)).length, 0);
        const reversed = await reopened.apply({ undoOf: removed.meta.opId });
        assert.equal((await nativeRows(reopened)).length, 1);
        await reopened.apply({ undoOf: reversed.meta.opId });
        assert.equal((await nativeRows(reopened)).length, 0);
      });
    });
  } finally { await engine.destroy(); }
});

test('updates details while keeping the native key, shared file specification and existing payload', async () => {
  const pdf = await PDFDocument.load(await attachmentFixture(), { updateMetadata: false });
  const names = pdf.catalog.lookup(name('Names'), PDFDict).lookup(name('EmbeddedFiles'), PDFDict).lookup(name('Names'), PDFArray);
  const key = names.lookup(0);
  const fileSpec = names.get(1);
  const spec = names.lookup(1, PDFDict);
  const embedded = spec.get(name('EF'));
  const target = { kind: 'document', name: '仪表读数.txt', ref: { key: 'gauge-records' } };
  setAttachmentMetadata(pdf, target, { name: '设备数据.txt', description: '新说明' });
  assert.equal(names.lookup(0), key);
  assert.equal(names.get(1), fileSpec);
  assert.equal(pdf.catalog.lookup(name('AF'), PDFArray).get(0), fileSpec);
  assert.equal(spec.get(name('EF')), embedded);
  assert.equal(text(spec, 'F'), '设备数据.txt');
  assert.equal(text(spec, 'UF'), '设备数据.txt');
  assert.equal(text(spec, 'Desc'), '新说明');
  assert.throws(() => setAttachmentMetadata(pdf, target, { name: 'stale.txt' }), /changed/);
  setAttachmentMetadata(pdf, { kind: 'pin', name: '现场备注.txt', page: 2, annotationName: 'inspection-pin', ref: {} },
    { name: '现场备注.txt', description: '' });
  const pin = pdf.getPage(1).node.Annots().lookup(0, PDFDict);
  assert.equal(pin.lookup(name('NM'), PDFString).decodeText(), 'inspection-pin');
  assert.equal(pin.lookup(name('FS'), PDFDict).has(name('Desc')), false);
});

test('creates a flat ZIP and only recognizes inert preview types', async () => {
  const rows = [{ name: 'folder/测量.txt', value: 'First' }, { name: '测量.txt', value: 'Second' }];
  const signal = new AbortController().signal;
  const progress = [];
  const zip = await makeAttachmentArchive(rows, (row) => {
    progress.push(row.value);
    return new TextEncoder().encode(row.value);
  }, signal, (completed) => progress.push(completed));
  assert.deepEqual(progress, ['First', 1, 'Second', 2]);
  const reader = new ZipReader(new BlobReader(zip), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    assert.deepEqual(entries.map(({ filename }) => filename), ['测量.txt', '测量 (2).txt']);
    assert.equal(new TextDecoder().decode(await entries[1].getData(new Uint8ArrayWriter())), 'Second');
  } finally { await reader.close(); }
  assert.equal(attachmentPreviewType('example.svg', new Uint8Array()), null);
  assert.equal(attachmentPreviewType('example.html', new Uint8Array()), null);
  assert.equal(attachmentPreviewType('example.xml', new Uint8Array()), 'text/plain');
  assert.equal(attachmentPreviewType('misnamed.data', new Uint8Array([37, 80, 68, 70, 45])), 'application/pdf');
});
