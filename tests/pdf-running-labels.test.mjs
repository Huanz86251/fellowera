import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument, PDFHexString, PDFName, PDFOperator, PDFOperatorNames, degrees, endMarkedContent } from 'pdf-lib';
import { batchNumberingManifest, defaultBatchNumbering, planBatchNumbers } from '../src/pdf/batch-numbering.js';
import { contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { inspectRunningLabelFile, prepareRunningLabelFile } from '../src/pdf/running-label-file.js';
import { defaultRunningNumberFormat, defaultRunningLabels, maxRunningNumber, runningLabelPages, runningLabelRange, runningLabelSettings, runningLabelText, runningNumber } from '../src/pdf/running-labels.js';
import { readDelimited } from '../src/shared/tabular.js';
import { splitChaptersPdf } from './pdf-page-extract-fixture.mjs';

const asFile = (bytes) => new File([bytes], 'Guide.pdf', { type: 'application/pdf' });
const name = PDFName.of;
const prepare = (file, options) => prepareRunningLabelFile({ file, ...options, signal: new AbortController().signal });
const packet = { ...defaultRunningLabels, slots: ['Service guide', '', '{date}', '', 'Packet {page} of {total}', ''],
  first: 20, padding: 4, total: 8, date: '2026-11-18' };

test('formats both page counters with local digits while retaining padding and Bates identifiers', () => {
  for (const [locale, expected] of Object.entries({ 'ar-EG': '٠١٢', 'fa-IR': '۰۱۲', 'ur-PK': '۰۱۲',
    'hi-IN': '०१२', 'bn-BD': '০১২', 'th-TH': '๐๑๒', 'my-MM': '၀၁၂', 'zh-Hant': '〇一二', 'en-GB': '012' })) {
    const format = defaultRunningNumberFormat(locale);
    const settings = runningLabelSettings({ ...defaultRunningLabels, format, first: 12, padding: 3 });
    assert.equal(runningLabelText(settings, [1], 12)[0].slots[4], 'Page ' + expected + ' of ' + expected);
  }
  assert.equal(runningNumber(12, 'decimal', 4), '0012');
});

test('sets page scopes, counter gaps, dates and decimal, Roman and alphabetic labels', () => {
  const pages = runningLabelPages('6, 3-7, 2', 8, 'odd');
  assert.deepEqual(pages, [3, 5, 7]);
  assert.equal(runningLabelRange([1, 3, 4, 5, 7]), '1, 3-5, 7');
  const labels = runningLabelText(packet, pages, 8);
  assert.deepEqual(labels.map(({ slots }) => slots[4]), ['Packet 0020 of 0008', 'Packet 0021 of 0008', 'Packet 0022 of 0008']);
  assert.equal(labels[0].slots[2], '2026-11-18');
  assert.equal(runningLabelText({ ...packet, count: 'physical' }, pages, 8).at(-1).slots[4], 'Packet 0024 of 0008');
  assert.equal(runningNumber(49, 'roman-upper'), 'XLIX');
  assert.equal(runningNumber(91, 'roman-lower'), 'xci');
  assert.equal(runningNumber(27, 'letter-upper'), 'AA');
  assert.equal(runningNumber(702, 'letter-lower'), 'zz');
  assert.throws(() => runningNumber(4000, 'roman-upper'), /Roman numbers/);
  assert.equal(runningLabelSettings({ ...packet, date: '2026-02-30' }), null);
  assert.equal(runningLabelSettings({ ...packet, slots: ['', '', '', '', '', ''] }), null);
});

test('labels only the selected artwork and keeps native page references, original objects and form values', async () => {
  const bytes = await splitChaptersPdf(), input = asFile(bytes);
  const { status, bytes: numbered, changed, effectiveSize } = await prepare(input, { selected: [3, 4, 5, 6], settings: packet });
  assert.equal(status, 'ready');
  assert.equal(effectiveSize, 11);
  assert.deepEqual(changed, [3, 4, 5, 6]);
  const [before, after] = await Promise.all([PDFDocument.load(bytes), PDFDocument.load(numbered)]);
  assert.deepEqual(after.getPages().map((page) => page.ref.tag), before.getPages().map((page) => page.ref.tag));
  assert.equal(after.catalog.get(name('Outlines')).tag, before.catalog.get(name('Outlines')).tag);
  assert.equal(after.getForm().getTextField('Customer number').getText(), 'REF-000034');
  assert.equal(after.getForm().getFields().length, before.getForm().getFields().length);
  for (const page of [0, 1, 6, 7]) {
    assert.equal(contentText(pageContentStreams(after.getPage(page))), contentText(pageContentStreams(before.getPage(page))));
  }
  assert.equal(after.getPage(4).getRotation().angle, 90);
  assert.deepEqual(after.getPage(4).getCropBox(), before.getPage(4).getCropBox());
  const running = await inspectRunningLabelFile(asFile(numbered));
  assert.deepEqual(running, { status: 'ready', total: 8, labeled: [3, 4, 5, 6], previous: packet, variants: 1 });
  const forms = after.getPage(4).node.Resources().lookup(name('XObject'));
  const shape = forms.lookup(forms.keys().find((key) => key.decodeText().startsWith('StrataRunning-')));
  assert.match(contentText([shape]), /\/Artifact [\s\S]*\/Subtype \/Header[\s\S]*\/Subtype \/Footer/u);
});

test('updates a reopened range, clears old labels outside it and removes a selected subset', async () => {
  const input = asFile(await splitChaptersPdf());
  const numbered = await prepare(input, { selected: [3, 4, 5, 6], settings: packet });
  const settings = { ...packet, first: 7, format: 'roman-upper', total: '', opacity: 65 };
  const updated = await prepare(asFile(numbered.bytes), { selected: [5, 6, 7], settings, clearOutside: true });
  assert.deepEqual(updated.changed, [3, 4, 5, 6, 7]);
  const opened = await inspectRunningLabelFile(asFile(updated.bytes));
  assert.deepEqual(opened.labeled, [5, 6, 7]);
  assert.deepEqual(opened.previous, settings);
  const partial = await prepare(asFile(updated.bytes), { selected: [6, 8], remove: true });
  assert.deepEqual(partial.changed, [6]);
  assert.deepEqual((await inspectRunningLabelFile(asFile(partial.bytes))).labeled, [5, 7]);
  const removed = await prepare(asFile(partial.bytes), { selected: [5, 7], remove: true });
  assert.deepEqual((await inspectRunningLabelFile(asFile(removed.bytes))).labeled, []);
  const result = await PDFDocument.load(removed.bytes);
  assert.equal(result.context.enumerateIndirectObjects().some(([, entry]) => entry.dict?.has(name('StrataRunningLabels'))), false);
});

test('keeps other pagination artifacts and rejects protected sources', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name('Artifact'),
    pdf.context.obj({ Type: 'Pagination', Subtype: 'Header' })]));
  page.drawText('Original caption');
  page.pushOperators(endMarkedContent());
  const input = asFile(await pdf.save());
  const numbered = await prepare(input, { selected: [1], settings: packet });
  const removed = await prepare(asFile(numbered.bytes), { selected: [1], remove: true });
  const restored = await PDFDocument.load(removed.bytes);
  assert.match(contentText(pageContentStreams(restored.getPage(0))), /\/Subtype \/Header[\s\S]*4F726967696E616C/i);
  const locked = asFile(await readFile(new URL('./pdf-password-fixture.pdf', import.meta.url)));
  assert.equal((await inspectRunningLabelFile(locked)).status, 'encrypted');
  const signed = await PDFDocument.load(await input.arrayBuffer());
  signed.context.register(signed.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3] }));
  assert.equal((await inspectRunningLabelFile(input, asFile(await signed.save()))).status, 'signed');
});

test('fits both edges across mixed page sizes using physical units and rejects a visible collision at minimum size', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([650, 600]);
  pdf.addPage([130, 150]).node.set(name('UserUnit'), pdf.context.obj(2));
  const input = asFile(await pdf.save());
  const settings = { ...packet, slots: ['Registration office', '', 'Packet {page}', '', '', ''],
    size: 32, horizontal: 9, vertical: 6 };
  const result = await prepare(input, { selected: [1, 2], settings });
  assert.ok(result.effectiveSize > 6 && result.effectiveSize < 32);
  await assert.rejects(prepare(input, { selected: [1, 2], settings: { ...settings, fit: false } }), /do not fit on page 2/);
  await assert.rejects(prepare(input, { selected: [2], settings: { ...settings, slots: Array(6).fill('wide '.repeat(30)) } }), /do not fit on page 2/);
});

const batchRow = (id, total, range = '', filename = 'Volume ' + id + '.pdf') =>
  ({ id, name: filename, scan: { status: 'ready', total }, range });
const caseNumbers = { ...defaultBatchNumbering, prefix: 'CASE-{date}-', suffix: '-A', first: 50 };

test('plans continuous batch ranges in file order and respects cover overrides and repeated names', () => {
  const options = { ...caseNumbers, skipCovers: true };
  const plan = planBatchNumbers([batchRow(2, 3), batchRow(1, 2, '1, 2'), batchRow(3, 1)], options);
  assert.equal(plan.valid, true);
  assert.equal(plan.pages, 5);
  assert.equal(plan.nextText, 'CASE-{date}-000055-A');
  assert.deepEqual([...plan.entries.values()].map(({ firstText, lastText, selected }) => [firstText, lastText, selected]), [
    ['CASE-{date}-000050-A', 'CASE-{date}-000051-A', [2, 3]],
    ['CASE-{date}-000052-A', 'CASE-{date}-000053-A', [1, 2]],
    ['CASE-{date}-000054-A', 'CASE-{date}-000054-A', [1]],
  ]);
  const duplicates = planBatchNumbers([batchRow(1, 1, '', 'Con.pdf'), batchRow(2, 1, '', 'CON.pdf')], { ...options, rangesInNames: false });
  assert.deepEqual([...duplicates.entries.values()].map(({ name }) => name), ['_Con - numbered.pdf', '_CON - numbered (2).pdf']);
  assert.equal(planBatchNumbers([batchRow(2, 3, '4'), batchRow(1, 2)], options).entries.get(2).error, 'range');
  assert.equal(planBatchNumbers([batchRow(1, 1), { id: 2, scan: { status: 'signed' } }], options).valid, false);
});

test('bounds the sequence and writes a spreadsheet-safe index for the actual batch members', () => {
  const exact = planBatchNumbers([batchRow(1, 2)], { ...caseNumbers, first: maxRunningNumber - 1, padding: 15 });
  assert.equal(exact.entries.get(1).lastText, 'CASE-{date}-999999999999999-A');
  assert.equal(exact.nextText, '');
  assert.equal(planBatchNumbers([batchRow(1, 3)], { ...caseNumbers, first: maxRunningNumber - 1 }).error, 'maximum');
  assert.equal(planBatchNumbers([batchRow(1, 8_000), batchRow(2, 8_000)], caseNumbers).error, 'pages');
  const index = batchNumberingManifest([{ name: 'Numbered.pdf', sourceName: '=SUM(1,2).pdf', total: 8, selected: [2, 4, 5],
    firstText: '-000001', lastText: '+000003', sha256: 'a'.repeat(64) }]);
  assert.match(index, /^\uFEFFOutput file,Source file,Total pages,Numbered pages,/u);
  assert.ok(index.includes('Numbered.pdf,"\'=SUM(1,2).pdf",8,"2, 4-5",\'-000001,\'+000003,' + 'a'.repeat(64)));

  const sourceName = '=SUM(1,2).pdf';
  const duplicates = planBatchNumbers([batchRow(1, 1, '', sourceName), batchRow(2, 1, '', sourceName)],
    { ...caseNumbers, rangesInNames: false });
  assert.equal(duplicates.valid, true);
  const members = [...duplicates.entries.values()].map((entry) => ({ ...entry, sourceName, total: 1, sha256: 'b'.repeat(64) }));
  assert.deepEqual(members.map(({ name }) => name), ['_=SUM(1,2) - numbered.pdf', '_=SUM(1,2) - numbered (2).pdf']);
  const csvRows = [];
  readDelimited(batchNumberingManifest(members), ',', (row) => csvRows.push(row));
  assert.deepEqual(csvRows.slice(1).map((row) => row.slice(0, 2)), members.map(({ name }) => [name, "'" + sourceName]));
});

test('replaces and removes only its batch marks and surfaces an occupied ordinary label position', async () => {
  const input = asFile(await splitChaptersPdf());
  const ordinary = await prepare(input, { selected: [1, 5, 6], settings: packet });
  const headerFile = asFile(ordinary.bytes);
  const occupied = planBatchNumbers([batchRow(1, 8, '5-6')], { ...caseNumbers, position: 4 }).entries.get(1);
  assert.deepEqual(await prepare(headerFile, { selected: occupied.selected, settings: occupied.labels }), {
    status: 'position-occupied', page: 5,
  });
  const plan = planBatchNumbers([batchRow(1, 8, '5-6')], caseNumbers).entries.get(1);
  const first = await prepare(headerFile, { selected: plan.selected, settings: plan.labels });
  assert.equal(first.status, 'ready');
  const scan = await inspectRunningLabelFile(asFile(first.bytes));
  assert.deepEqual(scan.labeled, [1, 5, 6]);
  assert.deepEqual(scan.sequences, [5, 6]);
  const rerun = await prepare(asFile(first.bytes), { selected: [6], settings: { ...plan.labels, first: 500 }, clearOutside: true });
  assert.deepEqual(rerun.changed, [5, 6]);
  const updated = await inspectRunningLabelFile(asFile(rerun.bytes));
  assert.deepEqual(updated.sequences, [6]);
  assert.deepEqual(updated.labeled, [1, 5, 6]);
  const clean = await prepare(asFile(rerun.bytes), { selected: [6], remove: true, sequence: true });
  assert.deepEqual(await inspectRunningLabelFile(asFile(clean.bytes)), await inspectRunningLabelFile(headerFile));
});

test('stops adjacent footer labels only where their saved artwork overlaps on a rotated crop', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([690, 810]).setCropBox(18, 16, 650, 770);
  const rotated = pdf.addPage([420, 260]);
  rotated.setCropBox(30, 25, 380, 220);
  rotated.setRotation(degrees(270));
  rotated.node.set(name('UserUnit'), pdf.context.obj(2));
  const input = asFile(await pdf.save());
  const ordinary = { ...defaultRunningLabels, slots: ['', '', '', 'PROJECT ARCHIVE / APPROVED', '', ''],
    font: 'mono', size: 14 };
  const numbered = (position) => planBatchNumbers([batchRow(1, 2)], {
    ...defaultBatchNumbering, position, font: 'mono', size: 16, prefix: 'CASE-',
  }).entries.get(1).labels;
  const footer = await prepare(input, { selected: [1, 2], settings: ordinary });
  const withFooter = asFile(footer.bytes);
  assert.equal((await prepare(withFooter, { selected: [1], settings: numbered(4) })).status, 'ready');
  const overlap = await prepare(withFooter, { selected: [1, 2], settings: numbered(4) });
  assert.equal(overlap.status, 'position-occupied');
  assert.equal(overlap.page, 2);
  const retry = await prepare(withFooter, { selected: [1, 2], settings: numbered(5) });
  assert.equal(retry.status, 'ready');
  const reopened = await inspectRunningLabelFile(asFile(retry.bytes));
  assert.deepEqual(reopened.labeled, [1, 2]);
  assert.deepEqual(reopened.sequences, [1, 2]);

  const withNumbers = await prepare(input, { selected: [1, 2], settings: numbered(4) });
  const reversed = await prepare(asFile(withNumbers.bytes), { selected: [1, 2], settings: ordinary });
  assert.equal(reversed.status, 'position-occupied');
  assert.equal(reversed.page, 2);
});

test('accepts opposite PDF rectangle corners in either order but rejects empty crop intersections', async () => {
  const pdf = await PDFDocument.create();
  for (const [media, crop] of [
    [[390, 330, 10, 5], [325, 19, 37, 235]],
    [[10, 330, 390, 5], [37, 235, 325, 19]],
    [[390, 5, 10, 330], [325, 235, 37, 19]],
    [[0, 0, 400, 300], [520, 180, 410, 20]],
    [[0, 0, 400, 300], [320, 180, 320, 20]],
  ]) {
    const page = pdf.addPage();
    page.node.set(name('MediaBox'), pdf.context.obj(media));
    page.node.set(name('CropBox'), pdf.context.obj(crop));
  }
  const file = asFile(await pdf.save());
  const updated = await prepare(file, { selected: [1, 2, 3], settings: defaultRunningLabels });
  assert.equal(updated.status, 'ready');
  assert.deepEqual(updated.changed, [1, 2, 3]);
  const original = await PDFDocument.load(updated.bytes);
  const box = original.getPage(0).node.lookup(name('CropBox'));
  assert.deepEqual(box.asArray().map(n => n.asNumber()), [325, 19, 37, 235]);
  for (const invalid of [4, 5]) {
    await assert.rejects(prepare(file, { selected: [invalid], settings: defaultRunningLabels }), /unreadable crop box/u);
  }
});

test('retains editable footer ownership when the hexadecimal settings are line-wrapped', async () => {
  const input = await PDFDocument.create();
  input.addPage();
  const selected = [1];
  const labeled = await prepare(asFile(await input.save()), { selected, settings: defaultRunningLabels });
  const pdf = await PDFDocument.load(labeled.bytes);
  const marker = name('StrataRunningLabels');
  const labelStreams = (doc) => pageContentStreams(doc.getPage(0)).filter(stream => stream.dict.has(marker));
  const [stream] = labelStreams(pdf);
  const settings = stream.dict.lookup(marker).get(name('Settings'));
  const hex = pdf.context.lookup(settings).asString();
  pdf.context.assign(settings, PDFHexString.of(hex.replace(/.{32}/gu, '$&\n')));
  const reopened = asFile(await pdf.save());
  assert.deepEqual((await inspectRunningLabelFile(reopened)).labeled, selected);
  const updated = await prepare(reopened, { selected, settings: { ...defaultRunningLabels, first: 11 } });
  assert.equal(labelStreams(await PDFDocument.load(updated.bytes)).length, 1);
  const removed = await prepare(reopened, { selected, remove: true });
  assert.deepEqual(removed.changed, selected);
  assert.equal(labelStreams(await PDFDocument.load(removed.bytes)).length, 0);
});
