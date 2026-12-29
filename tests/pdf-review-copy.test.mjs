import { reviewSearchText } from '../src/pdf/review-search.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { inspectReviewCopy, makeReviewCopy } from '../src/pdf/review-copy.js';
import { reviewSummaryCopy } from '../src/pdf/review-copy-labels.js';
import { structureParentEntries, tagEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { mixedReviewHandoffPdf, reviewHandoffPdf, reviewPrintGroupPdf } from './pdf-review-copy-fixture.mjs';
import { fixtureReadingTags, taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;
const open = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const save = (pdf) => pdf.save({ updateFieldAppearances: false });
const annots = (page) => (page.node.Annots()?.asArray() ?? []).map((ref) => page.node.context.lookup(ref));
const subtypes = (page) => annots(page).map((item) => item.lookup(name('Subtype')).decodeText());
const selection = (scan, ...kinds) => scan.marks.filter(({ kind }) => kinds.includes(kind)).map(({ id }) => id);

test('fixes a grouped mark and signature, archives thread replies and preserves the other annotations and form fields', async () => {
  const source = await reviewHandoffPdf();
  const scan = await inspectReviewCopy(source);
  assert.deepEqual(scan.marks.map(({ kind }) => kind), ['Highlight', 'Ink', 'Stamp']);
  assert.equal(scan.marks[0].parts, 2);
  assert.equal(scan.marks[0].notes, 3);
  assert.equal(scan.threads, 2);
  const result = await makeReviewCopy(source, { selected: selection(scan, 'Highlight', 'Stamp'), allDiscussions: false, language: 'en' });
  assert.deepEqual([result.fixed, result.painted, result.threads, result.summaryPages], [2, 3, 1, 1]);
  const pdf = await open(result.bytes);
  assert.deepEqual(subtypes(pdf.getPage(0)), Array(4).fill('Widget'));
  assert.deepEqual(subtypes(pdf.getPage(1)), ['Link', 'Text', 'Ink']);
  assert.ok(subtypes(pdf.getPage(2)).every((kind) => kind === 'Widget'));
  assert.equal(pdf.getPage(2).getRotation().angle, 90);
  assert.deepEqual(pdf.getPage(2).getCropBox(), (await open(source)).getPage(2).getCropBox());
  assert.equal(pdf.getForm().getTextField('Applicant').getText(), 'Initial draft');
  assert.equal(annots(pdf.getPage(3))[0].lookup(name('Dest')).get(0), pdf.getPage(0).ref);
  const summary = pdf.getPage(3).node.Contents().asArray().flatMap((ref) => {
    const object = pdf.context.lookup(ref);
    return object instanceof PDFRawStream ? [Buffer.from(decodePDFRawStream(object).decode()).toString('ascii')] : [];
  }).join('\n');
  for (const text of ['Review summary', 'Check layout before approval.', 'Checked the label and kept the link.', 'Resolved']) {
    assert.match(summary, new RegExp(Buffer.from(text).toString('hex'), 'i'));
  }
  assert.equal((await inspectReviewCopy(source)).marks.length, 3);
});

test('can append every readable thread without changing the original annotation references', async () => {
  const source = await reviewHandoffPdf();
  const before = await open(source);
  const result = await makeReviewCopy(source, { selected: [], allDiscussions: true, language: 'en' });
  assert.deepEqual([result.fixed, result.threads, result.summaryPages], [0, 2, 1]);
  const pdf = await open(result.bytes);
  for (let index = 0; index < 3; index += 1) {
    assert.deepEqual(pdf.getPage(index).node.Annots()?.asArray(), before.getPage(index).node.Annots()?.asArray());
  }
  assert.deepEqual(annots(pdf.getPage(3)).map((item) => item.lookup(name('Dest')).get(0)),
    [pdf.getPage(0).ref, pdf.getPage(1).ref]);
  assert.equal(pdf.catalog.has(name('StructTreeRoot')), false);
  assert.equal(pdf.getPage(3).node.has(name('StructParents')), false);
});

test('appends review discussions and their return links to the existing tagged reading order', async () => {
  const original = await open(await taggedPagesPdf('Tagged handoff', { interactive: false, pageCount: 1 }));
  const { context } = original;
  const page = original.getPage(0);
  const sentences = Array.from({ length: 48 }, (_, i) => 'Check gate ' + (i + 1) + '.');
  const note = context.register(context.obj({ Type: 'Annot', Subtype: 'Text', P: page.ref, F: 4,
    Rect: [280, 340, 300, 360], T: PDFString.of('Morgan'), Contents: PDFString.of(sentences.join('\n')) }));
  page.node.addAnnot(note);
  const bytes = await save(original);
  const result = await makeReviewCopy(bytes, { selected: [], allDiscussions: true, language: 'en' });
  assert.equal(result.summaryPages, 2);
  const output = await open(result.bytes);
  const root = tagValue(output.catalog, 'StructTreeRoot');
  const originalRoot = tagValue(original.catalog, 'StructTreeRoot');
  const [sourcePart, part] = tagEntries(tagValue(root, 'K'), 'K');
  assert.equal(sourcePart, tagEntries(tagValue(originalRoot, 'K'), 'K')[0]);
  const summaryPart = output.context.lookup(part);
  assert.equal(tagValue(summaryPart, 'S'), name('Part'));
  assert.equal(tagValue(tagValue(root, 'RoleMap'), 'ReportHeading'), name('H1'));
  const [title] = tagEntries(summaryPart, 'K');
  assert.equal(tagValue(output.context.lookup(title), 'S'), name('H1'));
  const parentTree = structureParentEntries(root);
  assert.equal(parentTree.get(0).toString(), structureParentEntries(originalRoot).get(0).toString());
  for (const summary of output.getPages().slice(1)) {
    const link = annots(summary)[0];
    assert.equal(tagValue(link, 'Dest').get(0), output.getPage(0).ref);
    const owner = output.context.lookup(parentTree.get(tagValue(link, 'StructParent').asNumber()));
    assert.equal(tagValue(owner, 'S'), name('Link'));
    const [marked, object] = tagEntries(owner, 'K');
    assert.equal(tagValue(object, 'Obj'), link);
    assert.equal(tagValue(marked, 'Pg'), summary.node);
    const marks = output.context.lookup(parentTree.get(tagValue(summary.node, 'StructParents').asNumber()));
    assert.equal(marks.lookup(tagValue(marked, 'MCID').asNumber()), owner);
  }
  const reading = (await Promise.all([1, 2, 3].map((page) => fixtureReadingTags(result.bytes, page)))).map(JSON.stringify);
  assert.match(reading[0], /Tagged handoff page 1/u);
  assert.match(reading[1], /Review summary/u);
  assert.match(reading[1], /Check gate 1\./u);
  assert.doesNotMatch(reading[2], /Review summary/u);
  assert.match(reading[2], /Check gate 48\./u);
});

test('rebuilds missing ink and highlighter appearances as native drawing operators with their blend mode', async () => {
  const source = await open(await reviewHandoffPdf());
  annots(source.getPage(0)).find((item) => item.lookup(name('Subtype')) === name('Highlight')).delete(name('AP'));
  const bytes = await save(source);
  const scan = await inspectReviewCopy(bytes);
  assert.deepEqual(scan.marks.filter(({ rebuilt }) => rebuilt).map(({ kind }) => kind), ['Highlight', 'Ink']);
  assert.equal(scan.marks.find(({ kind }) => kind === 'Ink').screenOnly, true);
  const result = await makeReviewCopy(bytes, { selected: selection(scan, 'Ink', 'Highlight'), allDiscussions: false, language: 'en' });
  const pdf = await open(result.bytes);
  const streams = pdf.context.enumerateIndirectObjects().flatMap(([, stream]) => {
    const state = stream instanceof PDFRawStream && stream.dict.lookup(name('Resources'))?.lookup(name('ExtGState'))?.lookup(name('ReviewState'));
    return state ? [{ blend: state.lookup(name('BM')).decodeText(), value: Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii') }] : [];
  });
  assert.ok(streams.some(({ blend, value }) => blend === 'Multiply' && value.includes(' h f')));
  assert.ok(streams.some(({ blend, value }) => blend === 'Normal' && value.includes('48 255 m 64 273 l')));
  assert.ok(!subtypes(pdf.getPage(1)).includes('Ink'));
});

test('keeps complex hidden discussions and signed files off the rewrite path', async () => {
  const pdf = await open(await reviewHandoffPdf());
  const { context } = pdf;
  const root = annots(pdf.getPage(0)).find((entry) => entry.lookup(name('Subtype')) === name('Highlight'));
  const layer = context.register(context.obj({ Type: 'OCG', Name: 'Supplemental material' }));
  pdf.catalog.set(name('OCProperties'), context.obj({ OCGs: [layer], D: { OFF: [layer] } }));
  root.set(name('OC'), layer);
  const bytes = await save(pdf);
  const scan = await inspectReviewCopy(bytes);
  assert.equal(scan.marks[0].reason, 'layer');
  assert.equal(scan.threads, 1);
  await assert.rejects(() => makeReviewCopy(bytes, { selected: selection(scan, 'Highlight'), language: 'en' }), /verified page appearances/);
  const signature = context.register(context.obj({ Type: 'Sig', ByteRange: [0, 8, 50, 10] }));
  pdf.catalog.set(name('Perms'), context.obj({ DocMDP: signature }));
  assert.deepEqual(await inspectReviewCopy(await save(pdf)), { status: 'signed' });
});

test('keeps complete unrenderable threads interactive after explicit review-copy recovery', async (context) => {
  const base = 'https://strata.test/';
  const font = await readFile(new URL('../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  context.mock.method(globalThis, 'fetch', async (file) => {
    assert.equal(String(file), base + 'engines/pdf-edit/NotoSansCJKsc-Regular.otf');
    return new Response(font);
  });
  const source = await mixedReviewHandoffPdf();
  const scan = await inspectReviewCopy(source);
  const affected = selection(scan, 'Highlight');
  const selected = selection(scan, 'Highlight', 'Stamp');
  const settings = { selected, language: 'en', allDiscussions: true };
  assert.deepEqual(await makeReviewCopy(source, settings, { base }),
    { status: 'summary-unsupported', affected, discussions: 2, canContinue: true });
  assert.deepEqual(await makeReviewCopy(source, { ...settings, selected: affected, allDiscussions: false, retainUnsupported: true }, { base }),
    { status: 'summary-unsupported', affected, discussions: 1, canContinue: false });
  const result = await makeReviewCopy(source, { ...settings, retainUnsupported: true }, { base });
  assert.deepEqual([result.status, result.fixed, result.summaryPages, result.threads, result.painted, result.retainedDiscussions],
    ['ready', 1, 1, 1, 1, 2]);
  assert.deepEqual(result.retainedMarks, affected);
  const before = await open(source), pdf = await open(result.bytes);
  for (const index of [0, 1]) {
    assert.deepEqual(pdf.getPage(index).node.Annots().asArray(), before.getPage(index).node.Annots().asArray());
    assert.deepEqual(annots(pdf.getPage(index)).map(String), annots(before.getPage(index)).map(String));
  }
  assert.ok(!subtypes(pdf.getPage(2)).includes('Stamp'));
  assert.deepEqual(pdf.getPage(2).getCropBox(), before.getPage(2).getCropBox());
  assert.equal(annots(pdf.getPage(3))[0].lookup(name('Dest')).get(0), pdf.getPage(2).ref);
  assert.equal(pdf.getForm().getTextField('Applicant').getText(), 'Initial draft');
});

test('uses the document interface language for the native summary title and linked annotation heading', async () => {
  const original = await open(await taggedPagesPdf('Tagged review', { interactive: false, pageCount: 2 }));
  const page = original.getPage(1);
  const note = original.context.register(original.context.obj({ Type: 'Annot', Subtype: 'Text', P: page.ref, F: 4,
    Rect: [280, 340, 300, 360], T: PDFString.of('Morgan'), Contents: PDFString.of('Check the original page.') }));
  page.node.addAnnot(note);
  const { messages } = JSON.parse(await readFile(new URL('../src/app/locales/fr.json', import.meta.url), 'utf8'));
  const copy = reviewSummaryCopy((_, en) => messages[en] ?? en, 'fr');
  const result = await makeReviewCopy(await save(original), { selected: [], allDiscussions: true,
    language: 'en', summaryCopy: copy });
  assert.deepEqual([result.status, result.summaryPages, result.threads], ['ready', 1, 1]);
  const pdf = await open(result.bytes);
  const summary = pdf.getPage(2);
  const streams = summary.node.Contents().asArray().map((ref) => decodePDFRawStream(pdf.context.lookup(ref)).decode());
  const contents = streams.map((stream) => Buffer.from(stream).toString('ascii')).join('\n');
  const title = Buffer.from(messages['Review summary'], 'latin1').toString('hex');
  assert.match(contents, new RegExp(title, 'i'));
  const [link] = annots(summary);
  assert.equal(link.lookup(name('Contents')).decodeText(), 'Page 2 · ' + messages['Sticky note']);
  assert.equal(link.lookup(name('Dest')).get(0), pdf.getPage(1).ref);
});

test('keeps the original discussion in the summary when the optional report font is unavailable', async (context) => {
  const base = 'https://strata.test/';
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), base + 'engines/pdf-edit/NotoSans-Regular.ttf');
    return new Response(null, { status: 404 });
  });
  const source = await reviewHandoffPdf();
  const scan = await inspectReviewCopy(source);
  const settings = { selected: selection(scan, 'Highlight'), allDiscussions: false, language: 'en' };
  const original = await makeReviewCopy(source, settings, { base });
  const { messages } = JSON.parse(await readFile(new URL('../src/app/locales/tr.json', import.meta.url), 'utf8'));
  const candidate = await makeReviewCopy(source, { ...settings,
    summaryCopy: reviewSummaryCopy((_, en) => messages[en] ?? en, 'tr') }, { base });
  assert.deepEqual(candidate, original);
  assert.equal(candidate.threads, 1);
});

test('retains the entire review group when a companion is visible only in print', async () => {
  const source = await reviewPrintGroupPdf();
  const unchanged = source.slice();
  const scan = await inspectReviewCopy(source);
  assert.equal(scan.status, 'ready');
  assert.deepEqual(scan.marks.map(({ page, reason, parts }) => [page, reason, parts]), [
    [1, 'print-only', 1],
    [2, undefined, 1],
    [3, undefined, 2],
  ]);
  const options = (marks) => ({ selected: marks.map(({ id }) => id), allDiscussions: false, language: 'en' });
  await assert.rejects(makeReviewCopy(source, options(scan.marks)), /Only marks with verified page appearances can be fixed/);
  const result = await makeReviewCopy(source, options(scan.marks.filter(({ reason }) => !reason)));
  assert.equal(result.status, 'ready');
  assert.deepEqual([result.fixed, result.painted, result.threads], [2, 3, 0]);
  assert.deepEqual(source, unchanged);

  const [original, delivered] = await Promise.all([open(source), open(result.bytes)]);
  const annotationState = (document, index) => document.getPage(index).node.Annots().asArray().map((ref) => {
    const dict = document.context.lookup(ref);
    const appearance = dict.lookup(name('AP')).lookup(name('N'));
    return { ref: ref.tag, dict: dict.toString(), appearance: appearance.getContents() };
  });
  assert.deepEqual(annotationState(delivered, 0), annotationState(original, 0));
  const firstPage = delivered.getPage(0);
  const [root, companion, witness] = firstPage.node.Annots().asArray();
  assert.equal(delivered.context.lookup(companion).get(name('IRT')), root);
  assert.equal(delivered.context.lookup(companion).lookup(name('F')).asNumber(), 36);
  assert.equal(delivered.context.lookup(witness).lookup(name('F')).asNumber(), 36);
  for (const index of [1, 2]) {
    assert.deepEqual(annotationState(delivered, index), annotationState(original, index).slice(2));
  }
});

test('review filters match Unicode case variants while keeping Turkish distinctions', () => {
  assert.equal(reviewSearchText('Straße\r\nΟΣ', 'de'), reviewSearchText('STRASSE οσ', 'de'));
  assert.equal(reviewSearchText('I', 'tr'), reviewSearchText('ı', 'tr'));
  assert.notEqual(reviewSearchText('I', 'tr'), reviewSearchText('i', 'tr'));
  assert.equal(reviewSearchText('İ', 'tr'), reviewSearchText('i', 'tr'));
  assert.equal(reviewSearchText('Ｒｅｖｉｅｗ', 'en'), 'review');
});
