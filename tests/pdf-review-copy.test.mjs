import { reviewSearchText } from '../src/pdf/review-search.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { inspectReviewCopy, makeReviewCopy } from '../src/pdf/review-copy.js';
import { reviewSummaryCopy } from '../src/pdf/review-copy-labels.js';
import { appendReviewSummary, prepareReviewSummary } from '../src/pdf/review-summary.js';
import { fixFormFields, inspectFixedForm } from '../src/pdf/fixed-form.js';
import { inspectScanCorrection } from '../src/pdf/scan-correction.js';
import { structureParentEntries, tagEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { mixedReviewHandoffPdf, reviewHandoffPdf, reviewPrintGroupPdf, wrappedDiscussionPdf } from './pdf-review-copy-fixture.mjs';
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

test('keeps the entire review summary visible when the source pages inherit a rotated crop', async () => {
  const original = await open(await reviewHandoffPdf());
  original.catalog.Pages().set(name('Rotate'), original.context.obj(90));
  original.catalog.Pages().set(name('CropBox'), original.context.obj([60, 110, 510, 630]));
  const source = await save(original);
  const result = await makeReviewCopy(source, { selected: [], allDiscussions: true, language: 'en' });
  const pages = (await open(result.bytes)).getPages();
  const summary = pages.pop();
  assert.equal(summary.getRotation().angle, 0);
  assert.deepEqual(summary.getCropBox(), { x: 0, y: 0, width: 595, height: 842 });
  const geometry = (page) => [page.getRotation().angle, page.getCropBox()];
  assert.deepEqual(pages.map(geometry), original.getPages().map(geometry));
  assert.deepEqual(annots(summary).map((link) => link.lookup(name('Dest')).get(0)), [pages[0].ref, pages[1].ref]);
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

async function summaryCopyFor(locale) {
  const { messages } = JSON.parse(await readFile(new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
  return reviewSummaryCopy((_, en) => messages[en] ?? en, locale);
}

test('localizes discussion labels in the exported summary without rewriting the reviewer’s own words', async () => {
  const original = await open(await reviewHandoffPdf());
  const note = annots(original.getPage(1)).find((entry) => entry.lookup(name('Subtype')) === name('Text'));
  note.delete(name('T'));
  note.set(name('Contents'), PDFString.of('Reply with the word "Resolved".'));
  const source = await save(original);
  for (const [locale, comment, reply, resolved, unnamed] of [
    ['en', 'Comment', 'Reply', 'Resolved', 'Unnamed reviewer'],
    ['fr', 'Commentaire', 'Réponse', 'Résolu', 'Auteur anonyme'],
    ['de', 'Kommentar', 'Antwort', 'Erledigt', 'Anonym'],
    ['und', 'Comment', 'Reply', 'Resolved', 'Unnamed reviewer'],
  ]) {
    const summaryCopy = ['en', 'und'].includes(locale) ? reviewSummaryCopy((_, en) => en, locale) : await summaryCopyFor(locale);
    const result = await makeReviewCopy(source, { selected: [], allDiscussions: true, language: 'en', summaryCopy });
    assert.deepEqual([result.status, result.summaryPages, result.threads], ['ready', 1, 2]);
    const pdf = await open(result.bytes);
    const streams = pdf.getPage(3).node.Contents().asArray().map((ref) => decodePDFRawStream(pdf.context.lookup(ref)).decode());
    const contents = streams.map((stream) => Buffer.from(stream).toString('ascii')).join('\n');
    const lines = [...contents.matchAll(/<([0-9a-f]+)> Tj/gi)].map(([, hex]) => Buffer.from(hex, 'hex').toString('latin1'));
    for (const expected of [comment + ' · Morgan', reply + ' · Lin', resolved, comment + ' · ' + unnamed,
      'Check layout before approval.', 'Checked the label and kept the link.', 'Reply with the word "Resolved".']) {
      assert.ok(lines.includes(expected), locale + ' missing ' + expected);
    }
  }
});

test('localizes every PDF review state and preserves dates, names and quoted statuses', async () => {
  const pdf = await PDFDocument.create();
  const messages = ['accepted', 'rejected', 'cancelled', 'completed', 'none', 'marked', 'unmarked'].map((state) =>
    ({ reply: true, author: 'Lin', date: '2026-01-01', text: 'Accepted', state }));
  const rows = [{ id: 'note', page: pdf.addPage(), kind: 'Text', number: 1, messages }];
  const result = await prepareReviewSummary(pdf, rows, { language: 'en', signal: new AbortController().signal,
    summaryCopy: await summaryCopyFor('fr') });
  const labels = ['Accepté', 'Rejeté', 'Annulé', 'Résolu', 'Rouvert', 'Marqué', 'Non marqué'];
  assert.deepEqual(result.drafts[0].entries, labels.map((label) =>
    ({ byline: 'Réponse · Lin · 2026-01-01', body: label + ' · Accepted' })));
});

test('fits translated bylines to a bundled font and retains the original text limit', async (context) => {
  const base = 'https://strata.test/';
  const font = await readFile(new URL('../public/engines/pdf-edit/NotoSans-Regular.ttf', import.meta.url));
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), base + 'engines/pdf-edit/NotoSans-Regular.ttf');
    return new Response(font);
  });
  const pdf = await PDFDocument.create();
  const settings = { language: 'en', signal: new AbortController().signal, base };
  const row = { id: 'test', page: pdf.addPage(), number: 1, kind: 'Text', messages: [{ reply: true, author: 'Lin', text: 'Original' }] };
  const result = await prepareReviewSummary(pdf, [row], { ...settings, summaryCopy: await summaryCopyFor('ru') });
  const [draft] = result.drafts;
  assert.equal(draft.entries[0].byline, 'Ответ · Lin');
  assert.equal(appendReviewSummary(pdf, result, settings.signal), 1);
  const long = { ...row, messages: Array(1000).fill({ author: 'Lin', text: 'x'.repeat(485) }) };
  const fallback = await prepareReviewSummary(pdf, [long], { ...settings, summaryCopy: await summaryCopyFor('fr') });
  assert.equal(fallback.title, 'Review summary');
  assert.equal(fallback.drafts[0].entries[0].byline, 'Comment · Lin');
  assert.equal(fallback.drafts[0].entries.length, 1000);
});

test('uses independent fonts for a Polish reply label and the original Japanese message', async (context) => {
  const base = 'https://strata.test/';
  const signal = new AbortController().signal;
  const fonts = new Map();
  for (const file of ['NotoSans-Regular.ttf', 'NotoSansCJKsc-Regular.otf']) {
    fonts.set(base + 'engines/pdf-edit/' + file, await readFile(new URL('../public/engines/pdf-edit/' + file, import.meta.url)));
  }
  context.mock.method(globalThis, 'fetch', async (url) => new Response(fonts.get(String(url))));
  const pdf = await PDFDocument.create();
  const rows = [{ id: 'note', page: pdf.addPage(), kind: 'Text', number: 1,
    messages: [{ reply: true, author: 'Lin', text: '元の文章を確認しました。' }] }];
  const result = await prepareReviewSummary(pdf, rows, { language: 'en', signal, base, summaryCopy: await summaryCopyFor('pl') });
  assert.deepEqual(result.drafts[0].entries, [{ byline: 'Odpowiedź · Lin', body: '元の文章を確認しました。' }]);
  assert.equal(appendReviewSummary(pdf, result, signal), 1);
  assert.equal((await open(await save(pdf))).getPageCount(), 2);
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

test('preserves print order when fixing a review mark above a print-only annotation', async () => {
  const pdf = await open(await reviewPrintGroupPdf());
  const page = pdf.getPage(2);
  const [root, , witness] = annots(page);
  witness.set(name('Rect'), root.get(name('Rect')));
  async function fixGroup() {
    const bytes = await save(pdf);
    const scan = await inspectReviewCopy(bytes);
    const group = scan.marks.find(({ page }) => page === 3);
    return makeReviewCopy(bytes, { selected: [group.id], allDiscussions: false, language: 'en' });
  }
  // A later annotation remains on top when the group is painted onto the page.
  assert.equal((await fixGroup()).status, 'ready');
  const entries = page.node.Annots();
  const ref = entries.get(2);
  entries.remove(2);
  entries.insert(0, ref);
  await assert.rejects(fixGroup(), /overlaps an earlier annotation/);
});

test('reads wrapped annotation strings and archives their author, dates and review state', async () => {
  const source = await wrappedDiscussionPdf();
  const scan = await inspectReviewCopy(source);
  const { author, label, snippet, notes } = scan.marks[0];
  assert.deepEqual([author, label, snippet, notes], ['Renée Li', 'Page proof', 'Leave 12 mm clear.', 3]);
  const result = await makeReviewCopy(source, { selected: selection(scan, 'Highlight'), language: 'en' });
  assert.deepEqual([result.status, result.fixed, result.summaryPages], ['ready', 1, 1]);
  const pdf = await open(result.bytes);
  const content = pdf.getPage(3).node.Contents().asArray().map((ref) =>
    Buffer.from(decodePDFRawStream(pdf.context.lookup(ref)).decode()).toString('ascii')).join('\n');
  for (const text of ['Renée Li', 'Leave 12 mm clear.', 'Margin confirmed.', '2026-12-21', '2026-12-22', 'Resolved']) {
    assert.match(content, new RegExp(Buffer.from(text, 'latin1').toString('hex'), 'i'));
  }
});

test('retains marks whose recorded strokes or highlight areas would be clipped by a rebuilt appearance', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  const highlight = [70, 144, 160, 144, 70, 100, 160, 100];
  const line = [74, 104, 156, 140];
  const marks = [
    { Subtype: 'Highlight', QuadPoints: [170, 160, 254, 160, 170, 144, 254, 144] },
    { Subtype: 'Highlight', QuadPoints: [...highlight, 80, 126, 161, 126, 80, 112, 161, 112] },
    { Subtype: 'Ink', InkList: [line, [200, 200, 250, 240]], BS: { W: 8 } },
    { Subtype: 'Ink', InkList: [[74, 104, 157, 140]], Border: [0, 0, 8] },
    { Subtype: 'Highlight', QuadPoints: highlight },
    { Subtype: 'Ink', InkList: [line, [156, 140]], BS: { W: 8 } },
  ];
  for (const mark of marks) {
    const page = pdf.addPage([400, 380]);
    page.setCropBox(5, 50, 270, 260);
    page.node.set(name('Rotate'), context.obj(90));
    page.node.set(name('UserUnit'), context.obj(1.5));
    page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Rect: [160, 144, 70, 100], F: 4, ...mark })));
  }
  const source = await save(pdf);
  const scan = await inspectReviewCopy(source);
  assert.deepEqual(scan.marks.map(({ reason, rebuilt }) => reason || rebuilt),
    ['appearance', 'appearance', 'appearance', 'appearance', true, true]);
  const options = (entries) => ({ selected: entries.map(({ id }) => id), language: 'en' });
  await assert.rejects(makeReviewCopy(source, options(scan.marks)), /verified page appearances/);
  const result = await makeReviewCopy(source, options(scan.marks.slice(4)));
  assert.deepEqual([result.fixed, result.painted], [2, 2]);
  const pages = (await open(result.bytes)).getPages();
  for (const [index, page] of pages.entries()) {
    assert.deepEqual(annots(page).map(String), index < 4 ? annots(pdf.getPage(index)).map(String) : []);
  }
  const correction = await inspectScanCorrection(source);
  assert.deepEqual(correction.pages.map(({ issue }) => issue), [...Array(4).fill('annotation-appearance'), null, null]);
});

test('uses the saved appearance even when old ink coordinates no longer match its position', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  const stream = context.register(context.flateStream('1 0 0 rg -5 -4 10 20 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [-5, -4, 15, 16], Matrix: [0, 1, -1, 0, 15, 27], Resources: {},
  }));
  const page = pdf.addPage([400, 380]);
  page.setMediaBox(-60, -40, 400, 380);
  page.setCropBox(-5, 50, 270, 260);
  page.node.set(name('Rotate'), context.obj(270));
  page.node.set(name('UserUnit'), context.obj(1.5));
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Ink', Rect: [70, 100, 160, 140], F: 4,
    InkList: [[200, 200, 250, 240]], AP: { N: stream } })));
  const source = await save(pdf);
  const scan = await inspectReviewCopy(source);
  assert.equal(scan.marks[0].rebuilt, false);
  const result = await makeReviewCopy(source, { selected: selection(scan, 'Ink'), language: 'en' });
  const reopened = await open(result.bytes);
  const delivered = reopened.getPage(0);
  assert.deepEqual(delivered.getCropBox(), page.getCropBox());
  assert.equal(delivered.getRotation().angle, 270);
  assert.equal(delivered.node.lookup(name('UserUnit')).asNumber(), 1.5);
  assert.deepEqual(annots(delivered), []);
  assert.deepEqual(delivered.node.Resources().lookup(name('XObject')).values(), [stream]);
  assert.deepEqual(reopened.context.lookup(stream).getContents(), context.lookup(stream).getContents());
  const placement = delivered.node.Contents().asArray().map((ref) =>
    Buffer.from(decodePDFRawStream(reopened.context.lookup(ref)).decode()).toString('ascii')).join('\n');
  assert.match(placement, /4\.5 0 0 2 74\.5 56 cm/u);
});

test('keeps a retained mark behind later fields and stamps when its geometry extends beyond its rectangle', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { context } = pdf;
  const page = pdf.addPage([240, 240]);
  const add = (fields) => page.node.addAnnot(context.register(context.obj({ Type: 'Annot', F: 4, ...fields })));
  add({ Subtype: 'Highlight', Rect: [20, 20, 60, 60], C: [1, 1, 0], QuadPoints: [100, 150, 160, 150, 100, 70, 160, 70] });
  const normal = context.register(context.flateStream('0 0 1 rg 0 0 60 80 re f', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 80], Resources: {},
  }));
  for (const Rect of [[100, 70, 160, 150], [65, 70, 90, 150]]) add({ Subtype: 'Stamp', Rect, AP: { N: normal } });
  add({ Subtype: 'Ink', Rect: [20, 160, 80, 225], InkList: [[170, 100, 220, 100]], BS: { W: 4 } });
  const field = pdf.getForm().createTextField('Reference');
  field.addToPage(page, { x: 178, y: 90, width: 35, height: 25 });
  const bytes = await save(pdf);
  const [overlap, gap] = selection(await inspectReviewCopy(bytes), 'Stamp');
  await assert.rejects(makeReviewCopy(bytes, { selected: [overlap], language: 'en' }), /overlaps an earlier annotation/);
  assert.equal((await makeReviewCopy(bytes, { selected: [gap], language: 'en' })).fixed, 1);
  const { fields } = await inspectFixedForm(bytes);
  await assert.rejects(fixFormFields(bytes, [fields[0].id]), /above another annotation/);
});
