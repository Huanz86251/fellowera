import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { degrees, PDFDocument, PDFHexString, PDFName, PDFString, decodePDFRawStream } from 'pdf-lib';
import { correctTerminalCrossReference } from '../src/pdf/terminal-cross-reference.js';
import { inspectPdfProperties, verifyPdfOpeningRecovery, writePdfPropertiesCopy } from '../src/pdf/document-properties.js';
import { propertySettings } from '../src/pdf/document-properties-settings.js';
import { recoverPdfOpeningCopy } from '../src/pdf/reader-recovery.js';
import { readPdfXmp, writePdfXmpTitle } from '../src/pdf/pdf-xmp.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { QpdfCrossReferenceOffsetError, QpdfObjectCountWarning, qpdfObjectEdits } from '../src/pdf/qpdf-json.js';
import { pageContentStreams, contentText } from '../src/pdf/content-stream.js';
import { appendPdfRevision } from '../src/pdf/edit/incremental-revision.js';
import { writeRotationRevision } from '../src/pdf/edit/rotation-revision.js';
import { embeddedFileOffsetFixture } from './pdf-embedded-file-xref-fixture.mjs';
import { makeFigureDescriptionFixture, makePreflightFixture, sampleClaims } from './pdf-preflight-fixture.mjs';
import { openingViewFixture } from './pdf-opening-view-fixture.mjs';

const key = PDFName.of;
const title = '交付清单 & <Version> 📄';
const legacy = 'Old title';
const alternative = '<rdf:li xml:lang="fr">Consignes de livraison</rdf:li>';
const defaultTitle = '<rdf:li xml:lang="x-default">Dispatch handover</rdf:li>';
const engine = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const load = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const xrefFixture = (name) => readFile(new URL('fixtures/pdf-document-properties/' + name + '.pdf', import.meta.url));

async function specimen({ version = '1.4', xml = sampleClaims().replace(defaultTitle, alternative + defaultTitle),
  noInfo = false } = {}) {
  const pdf = await load(await makePreflightFixture());
  pdf.setTitle(legacy);
  pdf.setAuthor('Records team');
  const { catalog, context } = pdf;
  if (noInfo) context.trailerInfo.Info = undefined;
  if (xml === null) catalog.delete(key('Metadata'));
  else catalog.set(key('Metadata'), context.register(context.flateStream(Buffer.from(xml), { Type: 'Metadata', Subtype: 'XML' })));
  catalog.set(key('ViewerPreferences'), context.register(context.obj({ DisplayDocTitle: false, FitWindow: true })));
  const structure = catalog.lookup(key('StructTreeRoot'));
  structure.lookup(key('K')).lookup(0).set(key('Lang'), PDFString.of('fr'));
  await pdf.attach('A preserved attachment', 'appendix.txt', { mimeType: 'text/plain' });
  const bytes = await pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
  bytes.set(new TextEncoder().encode('%PDF-' + version), 0);
  return bytes;
}

test('validates translated titles and canonicalizes language code changes independently', () => {
  assert.deepEqual(propertySettings({ title, language: 'zh-hant-tw', displayTitle: false }), {
    settings: { title, language: 'zh-Hant-TW', displayTitle: false },
  });
  assert.equal(propertySettings({ title: 'Bad\0title' }).issue, 'title');
  assert.equal(propertySettings({ title: '\uD800' }).issue, 'title');
  assert.equal(propertySettings({ language: 'Selected language' }).issue, 'language');
  assert.equal(propertySettings({ language: '' }).issue, 'language');
  assert.equal(propertySettings({ openingTarget: { page: 5, type: 'FitR', values: [5, 0, 3, 1] } }).issue, 'openingTarget');
  assert.equal(propertySettings({ openingTarget: { page: 5, type: 'XYZ', values: [null, 0, '1.2'] } }).issue, 'openingTarget');
  assert.equal(propertySettings({ openingPanel: '/UseAttachments' }).issue, 'openingPanel');
  assert.equal(propertySettings({ openingLayout: 'bad' }).issue, 'openingLayout');
});

test('reads same-spelling legacy and name-tree destinations and retains the original target when changing the layout', async () => {
  const legacyInput = await openingViewFixture({ action: 'name', layout: 'OneColumn', panel: 'UseOutlines' });
  const modernInput = await openingViewFixture({ action: 'string' });
  assert.deepEqual((await inspectPdfProperties(legacyInput)).openingTarget, { page: 2, type: 'Fit', values: [] });
  const modernTarget = { page: 5, type: 'FitR', values: [180, 270, 610, 725] };
  assert.deepEqual((await inspectPdfProperties(modernInput)).openingTarget, modernTarget);
  const reopened = await writePdfPropertiesCopy(await openQpdf(engine), modernInput, { openingLayout: 'TwoPageRight', openingPanel: 'UseOutlines' });
  const result = await load(reopened.bytes);
  assert.equal(result.catalog.lookup(key('OpenAction')).lookup(key('D')).constructor, PDFString);
  assert.deepEqual(reopened.after.openingTarget, modernTarget);
  assert.equal(reopened.after.openingLayout, 'TwoPageRight');
  assert.equal(reopened.after.openingPanel, 'UseOutlines');
  assert.equal(result.catalog.lookup(key('ViewerPreferences')).lookup(key('FitWindow')).asBoolean(), true);
});

test('writes a native opening location on a rotated crop and preserves independent objects and existing defaults', async () => {
  const input = await openingViewFixture({ action: 'external', panel: 'UseOC' });
  const starting = await inspectPdfProperties(input);
  assert.equal(starting.openingAction, 'other');
  const languageOnly = await writePdfPropertiesCopy(await openQpdf(engine), input, { language: 'fr' });
  assert.equal((await load(languageOnly.bytes)).catalog.lookup(key('OpenAction')).lookup(key('S')).decodeText(), 'URI');
  const openingTarget = { page: 5, type: 'XYZ', values: [249, 400, 1.65] };
  const prepared = await writePdfPropertiesCopy(await openQpdf(engine), input, { openingTarget, openingPanel: null });
  const output = await load(prepared.bytes);
  assert.equal(output.catalog.lookup(key('OpenAction')).get(0), output.getPage(4).ref);
  assert.equal(output.getPage(4).getRotation().angle, 90);
  assert.deepEqual(output.getPage(4).getCropBox(), { x: 64, y: 80, width: 742, height: 906 });
  assert.equal(output.getForm().getTextField('dispatch-id').getText(), '00041');
  assert.equal(output.catalog.has(key('Outlines')), true);
  assert.deepEqual(prepared.after.openingTarget, openingTarget);
  assert.equal(prepared.after.openingPanel, null);
  const cleared = await writePdfPropertiesCopy(await openQpdf(engine), prepared.bytes, { openingTarget: null });
  assert.equal((await load(cleared.bytes)).catalog.has(key('OpenAction')), false);
  assert.equal(cleared.after.openingAction, 'default');
});

test('updates active title fields on an editable PDF 1.4 and retains localized titles, tags, attachments and original page streams', async () => {
  const input = await specimen();
  const original = await load(input);
  const before = await inspectPdfProperties(input);
  assert.equal(before.title, 'Dispatch handover');
  assert.equal(before.legacyTitle, legacy);
  const result = await writePdfPropertiesCopy(await openQpdf(engine), input,
    { title, language: 'zh-Hant-TW', displayTitle: true });
  assert.equal(result.status, 'ready');
  assert.deepEqual(
    [result.after.title, result.after.legacyTitle, result.after.language, result.after.displayTitle, result.after.effectiveVersion],
    [title, title, 'zh-Hant-TW', true, '1.4']);
  const copy = await load(result.bytes);
  const xmp = readPdfXmp(copy.catalog);
  assert.equal(xmp.xml, readPdfXmp(original.catalog).xml.replace('Dispatch handover', '交付清单 &amp; &lt;Version&gt; 📄'));
  assert.equal(copy.getAuthor(), 'Records team');
  assert.equal(copy.catalog.lookup(key('ViewerPreferences')).lookup(key('FitWindow')).asBoolean(), true);
  const tag = copy.catalog.lookup(key('StructTreeRoot')).lookup(key('K')).lookup(0).lookup(key('Lang'));
  assert.equal(tag.decodeText(), 'fr');
  const entries = copy.catalog.lookup(key('Names')).lookup(key('EmbeddedFiles')).lookup(key('Names'));
  assert.equal(entries.lookup(0).decodeText(), 'appendix.txt');
  assert.deepEqual(copy.getPages().map((page) => contentText(pageContentStreams(page))),
    original.getPages().map((page) => contentText(pageContentStreams(page))));
  assert.equal((await inspectPdfProperties(input)).legacyTitle, legacy);
});

test('a figure with its own PDF/A-4 claim cannot remove a PDF 1.4 document title', async () => {
  const figure = '<rdf:Description rdf:about="#figure" xmlns:a="http://www.aiim.org/pdfa/ns/id/" a:part="4">' +
    '<a:rev>2020</a:rev></rdf:Description>';
  const xml = sampleClaims().replace('<rdf:Description', figure + '<rdf:Description');
  const input = await specimen({ xml });
  const result = await writePdfPropertiesCopy(await openQpdf(engine), input, { title: 'Revised handover' });
  const copy = await load(result.bytes);
  assert.equal(copy.getTitle(), 'Revised handover');
  const metadata = readPdfXmp(copy.catalog);
  assert.equal(metadata.xml, xml.replace('Dispatch handover', 'Revised handover'));
  assert.deepEqual(metadata.profiles.archive, { part: ['2'], conformance: ['B'] });
});

test('does not insert a document title into an RDF graph scoped to another file', async () => {
  const xml = sampleClaims().replace('<x:xmpmeta', '<x:xmpmeta xml:base="figure.pdf"');
  const input = await specimen({ xml });
  const before = await inspectPdfProperties(input);
  assert.equal(before.title, '');
  assert.equal(before.titleEditable, false);
  const result = await writePdfPropertiesCopy(await openQpdf(engine), input, { language: 'en' });
  assert.equal(readPdfXmp((await load(result.bytes)).catalog).xml, xml);
});

test('updates a single inherited XMP default title and preserves language overrides', async () => {
  const xml = sampleClaims().replace('<rdf:Alt>', '<rdf:Alt xml:lang="x-default">')
    .replace(defaultTitle, '<rdf:li>Dispatch handover</rdf:li>' + alternative + '<rdf:li xml:lang="">Unspecified</rdf:li>');
  const input = await specimen({ xml });
  const before = await inspectPdfProperties(input);
  assert.equal(before.title, 'Dispatch handover');
  const result = await writePdfPropertiesCopy(await openQpdf(engine), input, { title: 'Field report' });
  assert.equal(readPdfXmp((await load(result.bytes)).catalog).xml, xml.replace('Dispatch handover', 'Field report'));
});

test('creates a missing default title while preserving the non-default XMP title on PDF/A-4', async () => {
  const xml = sampleClaims().replace(defaultTitle, alternative).replace('a:part="2" a:conformance="B"', 'a:part="4"');
  const input = await specimen({ version: '2.0', xml, noInfo: true });
  const before = await inspectPdfProperties(input);
  assert.equal(before.title, '');
  assert.equal(before.alternativeTitle, 'Consignes de livraison');
  const result = await writePdfPropertiesCopy(await openQpdf(engine), input, { title });
  const copy = await load(result.bytes);
  assert.equal(result.after.title, title);
  assert.equal(result.after.language, before.language);
  assert.equal(result.after.displayTitle, false);
  assert.equal(copy.context.trailerInfo.Info, undefined);
  const xmp = readPdfXmp(copy.catalog);
  assert.match(xmp.xml, /<rdf:li xml:lang="fr">Consignes de livraison<\/rdf:li>/);
  assert.deepEqual(xmp.profiles.archive, { part: ['4'] });
});

test('creates XMP when absent without assuming a PDF 2.0 Info title', async () => {
  const input = await specimen({ version: '2.0', xml: null, noInfo: true });
  const result = await writePdfPropertiesCopy(await openQpdf(engine), input, { title });
  assert.equal(result.after.title, title);
  assert.equal(result.after.legacyTitle, '');
  assert.equal((await load(result.bytes)).context.trailerInfo.Info, undefined);
});

function nativeUtf8(value, literal = false) {
  const bytes = Buffer.from('\uFEFF' + value);
  return literal ? PDFString.of(Array.from(bytes, (byte) => '\\' + byte.toString(8).padStart(3, '0')).join('')) :
    PDFHexString.of(bytes.toString('hex'));
}

async function nativeTextSpecimen({ version = 'header', catalogVersion, language, infoTitle }) {
  const pdf = await load(await xrefFixture('plain-classic'));
  pdf.catalog.set(key('Lang'), language);
  if (infoTitle) {
    pdf.catalog.delete(key('Metadata'));
    pdf.context.lookup(pdf.context.trailerInfo.Info).set(key('Title'), infoTitle);
  } else {
    pdf.context.trailerInfo.Info = undefined;
    const metadata = pdf.context.stream(writePdfXmpTitle({ state: 'missing' }, 'Original dispatch register'), {
      Type: 'Metadata', Subtype: 'XML',
    });
    pdf.catalog.set(key('Metadata'), pdf.context.register(metadata));
  }
  const declaredVersion = catalogVersion ?? (version === 'catalog' ? key('2.0') : undefined);
  if (declaredVersion) pdf.catalog.set(key('Version'), declaredVersion);
  const bytes = Buffer.from(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
  if (version === 'header') bytes.write('%PDF-2.0', 0, 'ascii');
  return bytes;
}

test('retains a UTF-8 PDF 2.0 language when editing only the title', async () => {
  const qpdf = await openQpdf(engine);
  for (const version of ['header', 'catalog']) {
    for (const literal of [false, true]) {
      const input = await nativeTextSpecimen({ version, language: nativeUtf8('fr-CA', literal) });
      const source = Buffer.from(input);
      assert.equal(qpdfObjectEdits(qpdf, input).passesStrictCheck(), true);
      const before = await inspectPdfProperties(input);
      assert.equal(before.effectiveVersion, '2.0');
      assert.equal(before.language, 'fr-CA');
      assert.equal(before.title, 'Original dispatch register');
      const output = await writePdfPropertiesCopy(qpdf, input, { title });
      assert.equal(output.after.title, title);
      assert.equal(output.after.language, 'fr-CA');
      assert.equal((await load(output.bytes)).context.trailerInfo.Info, undefined);
      assert.deepEqual(Buffer.from(output.bytes).subarray(0, 8), input.subarray(0, 8));
      assert.equal(qpdfObjectEdits(qpdf, output.bytes).passesStrictCheck(), true);
      assert.deepEqual(input, source);
    }
  }
});

test('reads a native UTF-8 Info title in PDF 2.0 while retaining earlier PDF text encodings', async () => {
  const original = 'Résumé · 工程新版 🧰';
  for (const literal of [false, true]) {
    const input = await nativeTextSpecimen({ language: PDFString.of('fr-CA'), infoTitle: nativeUtf8(original, literal) });
    assert.equal((await inspectPdfProperties(input)).legacyTitle, original);
  }
  const older = await nativeTextSpecimen({ version: 'legacy', language: nativeUtf8('fr-CA'), infoTitle: PDFHexString.fromText(original) });
  const before = await inspectPdfProperties(older);
  assert.equal(before.effectiveVersion, '1.7');
  assert.equal(before.language, 'ï»¿fr-CA');
  assert.equal(before.legacyTitle, original);
});

test('uses the effective PDF version for text strings and ignores invalid catalog declarations', async () => {
  const language = nativeUtf8('fr-CA');
  const lowerCatalog = await nativeTextSpecimen({ catalogVersion: key('1.7'), language });
  const current = await inspectPdfProperties(lowerCatalog);
  assert.equal(current.effectiveVersion, '2.0');
  assert.equal(current.language, 'fr-CA');
  for (const catalogVersion of [PDFString.of('2.0'), key('2.0-invalid')]) {
    const input = await nativeTextSpecimen({ version: 'legacy', catalogVersion, language });
    const older = await inspectPdfProperties(input);
    assert.equal(older.effectiveVersion, '1.7');
    assert.equal(older.language, 'ï»¿fr-CA');
  }
});

test('keeps readback refusal for a malformed UTF-8 PDF 2.0 language on a title-only edit', async () => {
  const input = await nativeTextSpecimen({ language: PDFHexString.of('efbbbfc328') });
  const qpdf = await openQpdf(engine);
  await assert.rejects(writePdfPropertiesCopy(qpdf, input, { title }), /did not pass the readback check/u);
  const languageFix = await writePdfPropertiesCopy(qpdf, input, { language: 'fr-CA' });
  assert.equal(languageFix.after.language, 'fr-CA');
  assert.equal(languageFix.after.title, 'Original dispatch register');
});

test('allows a language-only repair while retaining a malformed XMP packet', async () => {
  const xml = '<broken title="Title"/';
  const input = await specimen({ xml });
  assert.equal((await inspectPdfProperties(input)).titleEditable, false);
  const result = await writePdfPropertiesCopy(await openQpdf(engine), input, { language: 'es' });
  const source = (await load(input)).catalog.lookup(key('Metadata'));
  const saved = (await load(result.bytes)).catalog.lookup(key('Metadata'));
  assert.equal(contentText([source]), contentText([saved]));
  assert.equal(result.after.language, 'es');
  await assert.rejects(writePdfPropertiesCopy(null, input, { title }), /could not be updated safely/);
});

test('updates properties on a prior revision with the verified surplus xref-entry warning', async () => {
  const original = Buffer.from(await specimen({ version: '1.7' }));
  const trailer = original.toString('latin1', original.lastIndexOf('trailer'));
  const root = trailer.match(/\/Root (\d+ 0 R)/u)[1];
  const info = Number(trailer.match(/\/Info (\d+) 0 R/u)[1]);
  const next = Number(trailer.match(/\/Size (\d+)/u)[1]);
  const previous = Number(trailer.match(/startxref\s+(\d+)/u)[1]);
  const revision = Buffer.from(`\n${info} 0 obj\n<< /Title (Previously saved title) /Author (Records team) >>\nendobj\n`);
  const offset = original.length + revision.length;
  const xrefEntry = Buffer.alloc(6);
  xrefEntry[0] = 1;
  xrefEntry.writeUInt32BE(original.length + 1, 1);
  // A producer may include the offset-stream object in Size but omit its entry from Index.
  const header = Buffer.from(`${next} 0 obj\n<< /Type /XRef /Size ${next + 1} /Root ${root} /Info ${info} 0 R /Prev ${previous} ` +
    `/Index [${info} 1] /W [1 4 1] /Length ${xrefEntry.length} >>\nstream\n`);
  const tail = Buffer.from(`\nendstream\nendobj\nstartxref\n${offset}\n%%EOF\n`);
  const input = Buffer.concat([original, revision, header, xrefEntry, tail]);
  const opened = await inspectPdfProperties(input);
  assert.equal(opened.legacyTitle, 'Previously saved title');
  const qpdf = await openQpdf(engine);
  assert.throws(() => qpdfObjectEdits(qpdf, input).read('trailer'), QpdfObjectCountWarning);

  const badOffset = Buffer.from(input);
  const marker = Buffer.from('startxref\n' + offset);
  badOffset.write(String(offset - 64), badOffset.lastIndexOf(marker) + 'startxref\n'.length, 'ascii');
  await assert.rejects(writePdfPropertiesCopy(await openQpdf(engine), badOffset, { title }), /structure could not be written/u);

  const openingTarget = { page: 2, type: 'Fit', values: [] };
  const result = await writePdfPropertiesCopy(qpdf, input, { title, openingTarget });
  assert.equal(result.status, 'ready');
  assert.equal(result.after.title, title);
  assert.equal(result.after.legacyTitle, title);
  assert.equal(result.after.pages, opened.pages);
  assert.deepEqual(result.after.openingTarget, openingTarget);
  assert.equal((await load(result.bytes)).getAuthor(), 'Records team');
  qpdf.FS.writeFile('/properties-result.pdf', result.bytes);
  assert.equal(qpdf.callMain(['/properties-result.pdf', '--suppress-recovery', '--check']), 0);
  assert.equal(await inspectPdfProperties(input).then(({ legacyTitle }) => legacyTitle), 'Previously saved title');
});

test('prepares a properties copy from a displaced terminal classic cross-reference offset', async () => {
  const input = await xrefFixture('offset-plain-classic');
  const original = Buffer.from(input);
  const control = await xrefFixture('plain-classic');
  const before = await inspectPdfProperties(input);
  assert.match(before.legacyTitle, /Matched PDF capability receipt/);
  const qpdf = await openQpdf(engine);
  assert.throws(() => qpdfObjectEdits(qpdf, input).read('trailer'), (error) =>
    error instanceof QpdfCrossReferenceOffsetError && error.offset === 4415);
  assert.deepEqual(Buffer.from(await correctTerminalCrossReference(input, 4415)), control);

  const result = await writePdfPropertiesCopy(qpdf, input, { title, language: 'fr' });
  assert.equal(result.status, 'ready');
  assert.equal(result.after.title, title);
  assert.equal(result.after.language, 'fr');
  assert.equal(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck(), true);
  assert.deepEqual(input, original);
  assert.deepEqual(await inspectPdfProperties(input), before);
  const copy = await load(result.bytes);
  const pristine = await load(control);
  assert.equal(copy.getForm().getTextField('Project name').getText(), 'Old value');
  const pages = (pdf) => pdf.getPages().map((page) => contentText(pageContentStreams(page)));
  assert.deepEqual(pages(copy), pages(pristine));
  const annotations = copy.getPage(0).node.Annots();
  const link = annotations.asArray().map((ref) => copy.context.lookup(ref)).find((entry) => entry.get(key('Subtype')) === key('Link'));
  assert.equal(link.lookup(key('A')).lookup(key('URI')).decodeText(), 'https://example.org/synthetic-anchor');
  const attachment = copy.catalog.lookup(key('AF')).lookup(0).lookup(key('EF')).lookup(key('F'));
  assert.deepEqual([...decodePDFRawStream(attachment).getBytes()], [7, 6, 5, 4]);
});

function displacedPointer(source, delta = -128) {
  const input = Buffer.from(source);
  const match = /\nstartxref\r?\n(\d+)\r?\n%%EOF[\r\n]*$/u.exec(input.toString('latin1'));
  assert.ok(match);
  const original = Number(match[1]);
  const offset = original + delta;
  assert.equal(String(offset).length, match[1].length);
  input.write(String(offset), match.index + match[0].indexOf(match[1]), 'ascii');
  return { input, offset, original, marker: match.index + 1 };
}

test('repairs a late pointer inside the proven terminal classic table or Predictor 12 stream', async () => {
  const qpdf = await openQpdf(engine);
  for (const fixture of ['plain-classic', 'predictor12-qpdf', 'predictor12-pdfcraft']) {
    const healthy = await xrefFixture(fixture);
    const { input, offset, original, marker } = displacedPointer(healthy, 16);
    const damaged = Buffer.from(input);
    assert.ok(offset < marker, fixture);
    const edits = qpdfObjectEdits(qpdf, input);
    assert.equal(edits.passesStrictCheck(), false, fixture);
    assert.throws(() => edits.read('trailer'), (error) =>
      error instanceof QpdfCrossReferenceOffsetError && error.offset === offset, fixture);
    const correction = await correctTerminalCrossReference(input, offset);
    assert.ok(correction, fixture);
    assert.deepEqual(Buffer.from(correction), healthy, fixture);
    const output = await writePdfPropertiesCopy(qpdf, input, { title });
    assert.equal(output.after.title, title, fixture);
    assert.equal(qpdfObjectEdits(qpdf, output.bytes).passesStrictCheck(), true, fixture);
    assert.deepEqual(input, damaged, fixture);
    for (const beyond of [0, 1]) {
      const refused = displacedPointer(healthy, marker - original + beyond);
      assert.equal(await correctTerminalCrossReference(refused.input, refused.offset), null, fixture);
    }
  }
});

test('repairs a displaced terminal pointer measured from the PDF header after a UTF-8 BOM', async () => {
  const qpdf = await openQpdf(engine);
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  for (const fixture of ['plain-classic', 'predictor12-qpdf']) {
    const healthy = Buffer.concat([bom, await xrefFixture(fixture)]);
    assert.ok(qpdfObjectEdits(qpdf, healthy).passesStrictCheck(), fixture);
    const { input, offset, original } = displacedPointer(healthy, 16);
    const damaged = Buffer.from(input);
    assert.equal(await verifyPdfOpeningRecovery(healthy, original, () => assert.fail('Unexpected QPDF startup')), null, fixture);
    const edits = qpdfObjectEdits(qpdf, input);
    assert.equal(edits.passesStrictCheck(), false, fixture);
    assert.throws(() => edits.read('trailer'),
      (error) => error instanceof QpdfCrossReferenceOffsetError && error.offset === offset, fixture);
    const verified = await verifyPdfOpeningRecovery(input, offset, () => qpdf);
    assert.ok(verified, fixture);
    assert.deepEqual(Buffer.from(verified), healthy, fixture);
    assert.deepEqual(input, damaged, fixture);
    const written = await writePdfPropertiesCopy(qpdf, input, { title });
    assert.equal(written.after.title, title, fixture);
    assert.ok(qpdfObjectEdits(qpdf, written.bytes).passesStrictCheck(), fixture);
  }
});

test('keeps other header prefixes and prior revisions outside BOM terminal correction', async () => {
  const qpdf = await openQpdf(engine);
  const plain = await xrefFixture('plain-classic');
  const healthy = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), plain]);
  const pdf = await load(healthy);
  const layout = pdf.getPages().map(({ ref }, index) => ({ number: ref.objectNumber, rotation: index ? 0 : 90 }));
  const sources = [Buffer.concat([Buffer.from('% Project evidence export\n'), plain]), await writeRotationRevision(qpdf, healthy, layout)];
  for (const source of sources) {
    assert.ok(qpdfObjectEdits(qpdf, source).passesStrictCheck());
    const { input, offset } = displacedPointer(source, 16);
    assert.equal(await verifyPdfOpeningRecovery(input, offset, () => assert.fail('Unexpected QPDF startup')), null);
  }
});

test('repairs a displaced classic pointer after one verified rotation revision', async () => {
  const source = await xrefFixture('plain-classic');
  const qpdf = await openQpdf(engine);
  const pdf = await load(source);
  const layout = pdf.getPages().map(({ ref }, index) => ({ number: ref.objectNumber, rotation: index ? 270 : 90 }));
  const healthy = Buffer.from(await writeRotationRevision(qpdf, source, layout));
  assert.deepEqual(healthy.subarray(0, source.length), source);

  for (const delta of [-16, 16]) {
    const { input, offset } = displacedPointer(healthy, delta);
    const original = Buffer.from(input);
    assert.throws(() => qpdfObjectEdits(qpdf, input).read('trailer'), { constructor: QpdfCrossReferenceOffsetError, offset });
    assert.deepEqual(Buffer.from(await verifyPdfOpeningRecovery(input, offset, () => qpdf)), healthy);
    const result = await writePdfPropertiesCopy(qpdf, input, { title });
    assert.equal(result.after.title, title);
    assert.ok(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck());
    const restored = await load(result.bytes);
    assert.deepEqual(restored.getPages().map((page) => page.getRotation().angle), [90, 270]);
    assert.equal(restored.getForm().getTextField('Project name').getText(), 'Old value');
    assert.deepEqual(input, original);
  }

  const [page] = pdf.getPages();
  page.setCropBox(10, 20, 280, 380);
  const anotherEdit = appendPdfRevision(source, pdf.context, [[page.ref, page.node]]);
  assert.ok(qpdfObjectEdits(qpdf, anotherEdit).passesStrictCheck());
  const nextRotation = await writeRotationRevision(qpdf, healthy, layout.map((entry) => ({ ...entry, rotation: 180 })));
  for (const data of [anotherEdit, nextRotation]) {
    const { input, offset } = displacedPointer(data, 16);
    assert.equal(await verifyPdfOpeningRecovery(input, offset, () => assert.fail('Unexpected QPDF startup')), null);
  }
});

test('repairs a displaced terminal stream after one verified rotation of a previously compressed page', async () => {
  const qpdf = await openQpdf(engine);
  for (const fixture of ['predictor12-qpdf', 'predictor12-pdfcraft']) {
    const source = await xrefFixture(fixture);
    const pdf = await load(source);
    const layout = pdf.getPages().map(({ ref }, index) => ({ number: ref.objectNumber, rotation: index ? 270 : 0 }));
    const healthy = Buffer.from(await writeRotationRevision(qpdf, source, layout));
    assert.deepEqual(healthy.subarray(0, source.length), source);
    for (const delta of [-16, 16]) {
      const { input, offset } = displacedPointer(healthy, delta);
      const original = Buffer.from(input);
      assert.equal(await correctTerminalCrossReference(input, offset, await load(input)), null);
      assert.throws(() => qpdfObjectEdits(qpdf, input).read('trailer'), { constructor: QpdfCrossReferenceOffsetError, offset });
      assert.deepEqual(Buffer.from(await verifyPdfOpeningRecovery(input, offset, () => qpdf)), healthy);
      const result = await writePdfPropertiesCopy(qpdf, input, { title });
      assert.equal(result.after.title, title);
      assert.ok(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck());
      const reopened = await load(result.bytes);
      assert.deepEqual(reopened.getPages().map((page) => page.getRotation().angle), [0, 270]);
      assert.equal(reopened.getForm().getTextField('Project name').getText(), 'Old value');
      assert.deepEqual(input, original);
    }
  }
});

test('requires an exact predecessor, sparse stream and rotation-only page delta during stream recovery', async () => {
  const qpdf = await openQpdf(engine);
  const source = await xrefFixture('predictor12-pdfcraft');
  const pdf = await load(source);
  const layout = pdf.getPages().map(({ ref }, index) => ({ number: ref.objectNumber, rotation: index ? 270 : 0 }));
  const healthy = Buffer.from(await writeRotationRevision(qpdf, source, layout));
  const pointer = displacedPointer(healthy, 16).original;
  const oldPointer = displacedPointer(source, 16).original;
  const mutate = (pattern, replace) => {
    const suffix = healthy.subarray(pointer).toString('latin1');
    const altered = suffix.replace(pattern, replace);
    assert.notEqual(altered, suffix);
    return Buffer.concat([healthy.subarray(0, pointer), Buffer.from(altered, 'latin1')]);
  };
  const stray = Buffer.from(healthy);
  stray[source.length] = 0x58;
  const multiple = await writeRotationRevision(qpdf, source, [{ ...layout[0], rotation: 90 }, layout[1]]);
  const third = await writeRotationRevision(qpdf, healthy, [layout[0], { ...layout[1], rotation: 180 }]);
  for (const data of [
    mutate(/\/Prev \d+/u, '/Prev ' + (oldPointer + 1)),
    mutate(/\/Prev \d+/u, '/Prev 2 0 R'),
    mutate(/\/Size (\d+)/u, (_, size) => '/Size ' + (Number(size) - 1)),
    mutate(/\/Root 1 0 R/u, '/Root 2 0 R'),
    mutate(/\/Length (\d+)/u, (_, size) => '/Length ' + (Number(size) - 1)),
    stray, multiple, third,
  ]) {
    const { input, offset } = displacedPointer(data, 16);
    assert.equal(await verifyPdfOpeningRecovery(input, offset, () => assert.fail('Unexpected QPDF startup')), null);
  }
  const predecessor = displacedPointer(healthy, oldPointer - pointer);
  assert.equal(await verifyPdfOpeningRecovery(predecessor.input, predecessor.offset, () => assert.fail('Unexpected QPDF startup')), null);

  const page = pdf.getPage(1);
  page.setRotation(degrees(270));
  page.setCropBox(8, 12, 365, 271);
  const combined = appendPdfRevision(source, pdf.context, [[page.ref, page.node]]);
  assert.ok(qpdfObjectEdits(qpdf, combined).passesStrictCheck());
  const { input, offset } = displacedPointer(combined, 16);
  assert.equal(await verifyPdfOpeningRecovery(input, offset, () => qpdf), null);
  await assert.rejects(writePdfPropertiesCopy(qpdf, input, { title }), { constructor: QpdfCrossReferenceOffsetError, offset });
});

test('keeps the embedded PDF footer out of the host revision check for the proven raw attachment', async () => {
  const qpdf = await openQpdf(engine);
  for (const packed of [false, true]) for (const stored of [true, false]) {
    const { bytes: healthy, appendix } = await embeddedFileOffsetFixture({ packed, stored });
    const { input, offset, marker } = displacedPointer(healthy, 16);
    const original = Buffer.from(input);
    assert.equal(healthy.indexOf('startxref') < marker, stored);
    assert.ok(qpdfObjectEdits(qpdf, healthy).passesStrictCheck());
    assert.equal((await inspectPdfProperties(input)).legacyTitle, 'Inspection binder');
    assert.throws(() => qpdfObjectEdits(qpdf, input).read('trailer'), (error) =>
      error instanceof QpdfCrossReferenceOffsetError && error.offset === offset);
    const before = await load(input);
    const corrected = await correctTerminalCrossReference(input, offset, before);
    assert.ok(corrected);
    assert.deepEqual(Buffer.from(corrected), healthy);
    const result = await writePdfPropertiesCopy(qpdf, input, { title });
    assert.equal(result.after.title, title);
    assert.ok(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck());
    const saved = await load(result.bytes);
    const attachments = saved.catalog.lookup(key('Names')).lookup(key('EmbeddedFiles')).lookup(key('Names'));
    const stream = attachments.lookup(1).lookup(key('EF')).lookup(key('F'));
    assert.deepEqual(decodePDFRawStream(stream).getBytes(), appendix);
    assert.equal((await load(appendix)).getPageCount(), 1);
    assert.equal(saved.getForm().getTextField('Reference').getText(), 'REF-074');
    const link = saved.getPage(0).node.Annots().asArray().map((ref) => saved.context.lookup(ref))
      .find((annotation) => annotation.lookup(key('Subtype')) === key('Link'));
    assert.equal(link.lookup(key('A')).lookup(key('URI')).decodeText(), 'https://example.invalid/inspection');
    const content = (pdf) => pdf.getPages().map((page) => contentText(pageContentStreams(page)));
    assert.deepEqual(content(saved), content(before));
    assert.deepEqual(input, original);
  }
});

test('opens a verified reader copy for each displaced attachment PDF and keeps the supplied file exact', async () => {
  let qpdf;
  let startupCount = 0;
  const loadEngine = async () => {
    startupCount++;
    return qpdf ??= await openQpdf(engine);
  };
  for (const packed of [false, true]) for (const stored of [false, true]) {
    const { bytes: healthy } = await embeddedFileOffsetFixture({ packed, stored });
    const { input, offset, original } = displacedPointer(healthy, 16);
    const source = Buffer.from(input);
    assert.equal(await verifyPdfOpeningRecovery(healthy, original, loadEngine), null);
    assert.equal(await verifyPdfOpeningRecovery(input, offset - 1, loadEngine), null);
    const verified = await verifyPdfOpeningRecovery(input, offset, loadEngine);
    assert.ok(verified instanceof Uint8Array);
    assert.deepEqual(Buffer.from(verified), healthy);
    assert.deepEqual(input, source);
  }
  assert.equal(startupCount, 4);
});

test('recovers a terminal classic table after the verified stored appendix has its own classic table', async () => {
  const qpdf = await openQpdf(engine);
  const { bytes: healthy, appendix } = await embeddedFileOffsetFixture({ appendixPacked: false });
  assert.equal([...healthy.toString('latin1').matchAll(/^xref\r?$/gmu)].length, 2);
  assert.ok(qpdfObjectEdits(qpdf, healthy).passesStrictCheck());
  const { input, offset } = displacedPointer(healthy, 16);
  const damaged = Buffer.from(input);
  const edits = qpdfObjectEdits(qpdf, input);
  assert.equal(edits.passesStrictCheck(), false);
  assert.throws(() => edits.read('trailer'), (error) => error instanceof QpdfCrossReferenceOffsetError && error.offset === offset);

  const verified = await verifyPdfOpeningRecovery(input, offset, () => qpdf);
  assert.ok(verified);
  assert.deepEqual(Buffer.from(verified), healthy);
  const result = await writePdfPropertiesCopy(qpdf, input, { title });
  assert.equal(result.after.title, title);
  assert.ok(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck());
  const saved = await load(result.bytes);
  const files = saved.catalog.lookup(key('Names')).lookup(key('EmbeddedFiles')).lookup(key('Names'));
  const attachment = files.lookup(1).lookup(key('EF')).lookup(key('UF'));
  assert.deepEqual(decodePDFRawStream(attachment).getBytes(), appendix);
  assert.equal(saved.getPageCount(), 2);
  assert.equal(saved.getForm().getTextField('Reference').getText(), 'REF-074');
  assert.deepEqual(input, damaged);
});

test('requires all earlier classic table headers to be inside verified attachment payloads', async () => {
  const qpdf = await openQpdf(engine);
  const { bytes: unregistered } = await embeddedFileOffsetFixture({ appendixPacked: false, indexed: false });
  const { bytes: healthy } = await embeddedFileOffsetFixture({ appendixPacked: false });
  const source = await load(healthy);
  const layout = source.getPages().map(({ ref }, index) => ({ number: ref.objectNumber, rotation: index ? 0 : 90 }));
  const earlierRevision = await writeRotationRevision(qpdf, healthy, layout);
  source.catalog.set(key('Example'), PDFString.of('Cross-reference excerpt\nxref\n0 2\nEnd excerpt'));
  const outsideAttachment = await source.save({ useObjectStreams: false, updateFieldAppearances: false });

  for (const source of [unregistered, earlierRevision, outsideAttachment]) {
    assert.ok(qpdfObjectEdits(qpdf, source).passesStrictCheck());
    const { input, offset } = displacedPointer(source, 16);
    assert.equal(await verifyPdfOpeningRecovery(input, offset, () => assert.fail('Unexpected QPDF startup')), null);
  }
});

test('refuses signed, encrypted and ambiguous reader recoveries before starting QPDF', async () => {
  const { bytes: unregistered } = await embeddedFileOffsetFixture({ indexed: false });
  const signed = await readFile(new URL('fixtures/pdf-certificate-signatures/approved.pdf', import.meta.url));
  const encrypted = await readFile(new URL('pdf-password-fixture.pdf', import.meta.url));
  for (const source of [unregistered, signed, encrypted]) {
    const { input, offset } = displacedPointer(source, 16);
    assert.equal(await verifyPdfOpeningRecovery(input, offset, () => assert.fail('Unexpected QPDF startup')), null);
  }
  // A structurally plausible correction still needs the specific native offset diagnostic.
  const { bytes } = await embeddedFileOffsetFixture();
  const { input, offset } = displacedPointer(bytes, -1);
  assert.deepEqual(Buffer.from(await correctTerminalCrossReference(input, offset, await load(input))), bytes);
  const qpdf = await openQpdf(engine);
  assert.throws(() => qpdfObjectEdits(qpdf, input).read('trailer'),
    (error) => !(error instanceof QpdfCrossReferenceOffsetError));
  assert.equal(await verifyPdfOpeningRecovery(input, offset, () => qpdf), null);
});

test('keeps healthy classic, stream, and header-relative PDFs on the reader path without a recovery worker', async () => {
  const previousWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  let workerStarts = 0;
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
    constructor() { workerStarts++; throw new Error('Unexpected worker'); }
  } });
  try {
    const { bytes: classic } = await embeddedFileOffsetFixture();
    const { bytes: stream } = await embeddedFileOffsetFixture({ packed: true });
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    for (const bytes of [classic, stream, Buffer.concat([bom, classic]), Buffer.concat([bom, stream])]) {
      const file = new File([bytes], 'host.pdf', { type: 'application/pdf' });
      assert.equal(await recoverPdfOpeningCopy(file, new AbortController().signal), null);
    }
    const { input } = displacedPointer(classic, 16);
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(recoverPdfOpeningCopy(new File([input], 'damaged.pdf'), abort.signal), { name: 'AbortError' });
    assert.equal(workerStarts, 0);
    assert.equal(await recoverPdfOpeningCopy(new File([input], 'damaged.pdf'), new AbortController().signal), null);
    assert.equal(workerStarts, 1);
  } finally {
    if (previousWorker) Object.defineProperty(globalThis, 'Worker', previousWorker);
    else delete globalThis.Worker;
  }
});

test('continues to refuse markers outside verified attachment payloads and actual earlier revisions', async () => {
  const qpdf = await openQpdf(engine);
  const { bytes: unregistered } = await embeddedFileOffsetFixture({ indexed: false });
  const { bytes: registered, appendix } = await embeddedFileOffsetFixture();
  const original = await load(registered);
  const layout = original.getPages().map(({ ref }, index) => ({ number: ref.objectNumber, rotation: index ? 0 : 90 }));
  const earlierRevision = await writeRotationRevision(qpdf, registered, layout);
  assert.ok(qpdfObjectEdits(qpdf, earlierRevision).passesStrictCheck());
  const prefix = '/Length ';
  const lengthAt = registered.indexOf(prefix + appendix.length + '\n') + prefix.length;
  assert.ok(lengthAt > prefix.length);
  const uncheckedLength = Buffer.from(registered);
  uncheckedLength.write(String(appendix.length - 1), lengthAt, 'ascii');
  const insertedMarker = registered.lastIndexOf('startxref');
  const outsideAttachment = Buffer.concat([registered.subarray(0, insertedMarker),
    Buffer.from('% note about startxref\n'), registered.subarray(insertedMarker)]);
  for (const [label, bytes] of [['unregistered attachment', unregistered], ['real prior revision', earlierRevision],
    ['mismatched direct length', uncheckedLength], ['another marker outside the attachment', outsideAttachment]]) {
    const { input, offset } = displacedPointer(bytes, 16);
    assert.equal(await correctTerminalCrossReference(input, offset, await load(input)), null, label);
  }
});

test('requires the first standard embedded file slot to own the verified stream', async () => {
  const qpdf = await openQpdf(engine);
  const { bytes } = await embeddedFileOffsetFixture();
  for (const variant of ['F only', 'unknown key', 'invalid UF', 'null UF']) {
    const pdf = await load(bytes);
    const spec = pdf.catalog.lookup(key('Names')).lookup(key('EmbeddedFiles')).lookup(key('Names')).lookup(1);
    const embedded = spec.lookup(key('EF'));
    if (variant === 'F only') embedded.delete(key('UF'));
    else if (variant === 'unknown key') {
      embedded.set(key('UnrecognizedPlatform'), embedded.get(key('F')));
      embedded.delete(key('UF'));
      embedded.delete(key('F'));
    } else embedded.set(key('UF'), pdf.context.obj(variant === 'invalid UF' ? 1 : null));
    const healthy = Buffer.from(await pdf.save({ useObjectStreams: false, updateFieldAppearances: false }));
    assert.ok(qpdfObjectEdits(qpdf, healthy).passesStrictCheck(), variant);
    const { input, offset } = displacedPointer(healthy, 16);
    const corrected = await correctTerminalCrossReference(input, offset, await load(input));
    if (variant === 'F only') assert.deepEqual(Buffer.from(corrected), healthy);
    else {
      assert.equal(corrected, null, variant);
      await assert.rejects(writePdfPropertiesCopy(qpdf, input, { title }), /structure could not be written/u);
    }
  }
});

test('repairs late terminal pointers with CR separators, horizontal numeric padding and trailing blank lines', async () => {
  const qpdf = await openQpdf(engine);
  const source = await xrefFixture('plain-classic');
  const marker = source.lastIndexOf('startxref');
  const pointer = Number(/startxref\s+(\d+)/u.exec(source.subarray(marker).toString('latin1'))[1]);
  const offset = pointer + 16;
  const body = source.subarray(0, marker);
  const cases = [
    ['CR footer', '\r', '', '', '\r'],
    ['padded number', '\n', ' \t', '\t ', '\n'],
    ['blank line after EOF', '\n', '', '', '\n\t \n'],
    ['CRLF with padding and blank line', '\r\n', '\t ', ' \t', '\r\n \t\r\n'],
  ];
  for (const [label, eol, leading, trailing, afterEof] of cases) {
    const footerBody = eol === '\r' ? Buffer.concat([body.subarray(0, -1), Buffer.from('\r')]) : body;
    const prefix = Buffer.concat([footerBody, Buffer.from('startxref' + eol + leading)]);
    const suffix = Buffer.from(trailing + eol + '%%EOF' + afterEof);
    const healthy = Buffer.concat([prefix, Buffer.from(String(pointer)), suffix]);
    const damaged = Buffer.concat([prefix, Buffer.from(String(offset)), suffix]);
    const original = Buffer.from(damaged);
    assert.equal(qpdfObjectEdits(qpdf, healthy).passesStrictCheck(), true, label);
    const sourceEdit = await writePdfPropertiesCopy(qpdf, healthy, { title });
    assert.equal(sourceEdit.after.title, title, label);
    const edits = qpdfObjectEdits(qpdf, damaged);
    assert.equal(edits.passesStrictCheck(), false, label);
    assert.throws(() => edits.read('trailer'), (error) =>
      error instanceof QpdfCrossReferenceOffsetError && error.offset === offset, label);
    const corrected = await correctTerminalCrossReference(damaged, offset);
    assert.ok(corrected, label);
    assert.deepEqual(Buffer.from(corrected), healthy, label);
    assert.equal(qpdfObjectEdits(qpdf, corrected).passesStrictCheck(), true, label);
    const result = await writePdfPropertiesCopy(qpdf, damaged, { title });
    assert.equal(result.after.title, title, label);
    assert.equal(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck(), true, label);
    assert.deepEqual(damaged, original, label);
  }
});

test('limits footer compatibility to the final complete footer and the already verified xref body shapes', async () => {
  const qpdf = await openQpdf(engine);
  const source = await xrefFixture('plain-classic');
  const marker = source.lastIndexOf('startxref');
  const pointer = Number(/startxref\s+(\d+)/u.exec(source.subarray(marker).toString('latin1'))[1]);
  const offset = pointer + 16;
  const body = source.subarray(0, marker);
  const footer = (number) => Buffer.from('startxref\r\t ' + number + ' \t\r%%EOF\r\t\r');
  const crXref = Buffer.from(body);
  for (let index = pointer; index < crXref.length; index += 1) {
    if (crXref[index] === 10) crXref[index] = 13;
  }
  assert.equal(qpdfObjectEdits(qpdf, Buffer.concat([crXref, footer(pointer)])).passesStrictCheck(), true);
  const cases = [
    ['CR-only xref rows', Buffer.concat([crXref, footer(offset)]), offset],
    ['another earlier footer', Buffer.concat([source, Buffer.from('\r'), footer(offset)]), offset],
    ['EOF line suffix', Buffer.concat([body, Buffer.from('startxref\r ' + offset + ' \r%%EOF \r')]), offset],
    ['nonblank data after EOF', Buffer.concat([body, footer(offset), Buffer.from('export note\r')]), offset],
    ['offset at the footer', Buffer.concat([body, footer(marker)]), marker],
    ['offset after the footer', Buffer.concat([body, footer(marker + 1)]), marker + 1],
  ];
  for (const [label, input, value] of cases) {
    assert.equal(await correctTerminalCrossReference(input, value), null, label);
  }
});

test('prepares a verified properties copy from a displaced packed cross-reference stream', async () => {
  const original = await load(await makeFigureDescriptionFixture());
  original.setTitle(legacy);
  await original.attach(Uint8Array.of(70, 69, 0, 37, 10), 'proof.bin', { mimeType: 'application/octet-stream' });
  const healthy = Buffer.from(await original.save({ useObjectStreams: true, updateFieldAppearances: false }));
  const { input, offset } = displacedPointer(healthy);
  const corrupt = Buffer.from(input);
  const qpdf = await openQpdf(engine);
  const before = await inspectPdfProperties(input);
  assert.equal(before.status, 'ready');
  assert.throws(() => qpdfObjectEdits(qpdf, input).read('trailer'), (error) =>
    error instanceof QpdfCrossReferenceOffsetError && error.offset === offset);
  assert.deepEqual(Buffer.from(await correctTerminalCrossReference(input, offset)), healthy);
  assert.equal(await correctTerminalCrossReference(input, offset - 1), null);
  const result = await writePdfPropertiesCopy(qpdf, input, { title, language: 'fr' });
  assert.equal(result.status, 'ready');
  assert.equal(result.after.title, title);
  assert.equal(result.after.legacyTitle, title);
  assert.equal(result.after.language, 'fr');
  assert.equal(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck(), true);
  const copy = await load(result.bytes);
  const pages = (pdf) => pdf.getPages().map((page) => [
    page.getMediaBox(), page.getCropBox(), page.getRotation().angle, contentText(pageContentStreams(page)),
  ]);
  assert.deepEqual(pages(copy), pages(original));
  assert.equal(copy.getForm().getTextField('Route code').getText(), '00047');
  const roles = (pdf) => pdf.catalog.lookup(key('StructTreeRoot')).lookup(key('K')).lookup(0).lookup(key('K'))
    .asArray().map((ref) => pdf.context.lookup(ref).lookup(key('S')).asString());
  assert.deepEqual(roles(copy), roles(original));
  const attachment = copy.catalog.lookup(key('Names')).lookup(key('EmbeddedFiles')).lookup(key('Names')).lookup(1)
    .lookup(key('EF')).lookup(key('F'));
  assert.deepEqual([...decodePDFRawStream(attachment).getBytes()], [70, 69, 0, 37, 10]);
  assert.deepEqual(input, corrupt);
  assert.deepEqual(await inspectPdfProperties(input), before);
});

test('repairs native QPDF and PDFCraft Predictor 12 offsets without changing the original', async () => {
  const qpdf = await openQpdf(engine);
  for (const name of ['predictor12-qpdf', 'predictor12-pdfcraft']) {
    const healthy = await xrefFixture(name);
    assert.ok(qpdfObjectEdits(qpdf, healthy).passesStrictCheck(), name);
    const { input, offset } = displacedPointer(healthy);
    const original = Buffer.from(input);
    assert.throws(() => qpdfObjectEdits(qpdf, input).read('trailer'), (error) =>
      error instanceof QpdfCrossReferenceOffsetError && error.offset === offset, name);
    assert.deepEqual(Buffer.from(await correctTerminalCrossReference(input, offset)), healthy, name);
    const saved = await writePdfPropertiesCopy(qpdf, input, { title });
    assert.equal(saved.after.title, title, name);
    assert.equal(saved.after.legacyTitle, title, name);
    assert.equal(saved.after.language, 'en-GB', name);
    assert.ok(qpdfObjectEdits(qpdf, saved.bytes).passesStrictCheck(), name);
    const before = await load(healthy);
    const copy = await load(saved.bytes);
    assert.equal(copy.getForm().getTextField('Project name').getText(), 'Old value', name);
    const pages = (pdf) => pdf.getPages().map(page => [page.getSize(), contentText(pageContentStreams(page))]);
    assert.deepEqual(pages(copy), pages(before), name);
    const attachment = copy.catalog.lookup(key('AF')).lookup(0).lookup(key('EF')).lookup(key('F'));
    assert.deepEqual([...decodePDFRawStream(attachment).getBytes()], [7, 6, 5, 4], name);
    assert.deepEqual(input, original, name);
  }
});

const ascii = (text) => Buffer.from(text, 'ascii');

function xrefRecord(type, offset, generation) {
  const bytes = Buffer.alloc(7);
  bytes[0] = type;
  bytes.writeUInt32BE(offset, 1);
  bytes.writeUInt16BE(generation, 5);
  return bytes;
}

function predictedXrefRows(rows, filter) {
  const predicted = Buffer.alloc(rows.length + rows.length / 7);
  for (let row = 0; row < rows.length / 7; row++) {
    predicted[row * 8] = filter;
    for (let column = 0; column < 7; column++) {
      const previous = filter === 2 && row ? rows[(row - 1) * 7 + column] : 0;
      predicted[row * 8 + column + 1] = rows[row * 7 + column] - previous;
    }
  }
  return predicted;
}

function xrefStreamFixture({ hybrid = false, selfDelta = 0, filtered = false, extraRow = false, streamGeneration = 0, up } = {}) {
  // The xref-like lines are ordinary text inside the page's length-delimited content stream.
  const content = 'BT /F1 19 Tf 20 80 Td (Parcel record\nxref\n0 1\n0000000000 65535 f\n' +
    '19 0 obj\n<< /Length 1 /Type /XRef >>\nstream\n9\nendstream\nendobj\n) Tj ET';
  const objects = [
    [0, '<< /Type /Catalog /Pages 2 0 R >>'],
    [0, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [0, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 170] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 2 R >>'],
    [2, '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream'],
    [0, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ];
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const records = [xrefRecord(0, 0, 65535)];
  let offset = parts[0].length;
  for (const [index, [generation, body]] of objects.entries()) {
    const object = ascii((index + 1) + ' ' + generation + ' obj\n' + body + '\nendobj\n');
    records.push(xrefRecord(1, offset, generation));
    parts.push(object);
    offset += object.length;
  }
  const streamRef = records.length;
  const size = streamRef + 1;
  const writeClassic = (streamOffset) => ascii('xref\n0 ' + size + '\n' +
    [...records, xrefRecord(1, streamOffset, streamGeneration)].map((row, index) =>
      String(row.readUInt32BE(1)).padStart(10, '0') + ' ' + String(row.readUInt16BE(5)).padStart(5, '0') +
      (index ? ' n \n' : ' f \n')).join('') +
    'trailer\n<< /Size ' + size + ' /Root 1 0 R /XRefStm ' + String(streamOffset).padStart(7, '0') + ' >>\n');
  const unrelated = hybrid === 'with-trailing-object' ? ascii('19 0 obj\n<<>>\nendobj\n') : Buffer.alloc(0);
  const streamOffset = hybrid ? offset + writeClassic(0).length + unrelated.length : offset;
  if (hybrid) parts.push(writeClassic(streamOffset), unrelated);
  records.push(xrefRecord(1, streamOffset + selfDelta, streamGeneration));
  if (extraRow) records.push(xrefRecord(0, 0, 0));
  const rows = Buffer.concat(records);
  const payload = up ? deflateSync(predictedXrefRows(rows, up.rowFilter ?? 2)) : filtered ? deflateSync(rows) : rows;
  const filter = filtered || up ? ' /Filter /FlateDecode' : '';
  const parameters = up ? ' /DecodeParms << /Predictor ' + (up.predictor ?? 12) + ' /Columns ' + (up.columns ?? 7) +
    (up.other ?? '') + ' >>' : '';
  parts.push(ascii(streamRef + ' ' + streamGeneration + ' obj\n<< /Size ' + size + ' /Root 1 0 R /Type /XRef' + filter + parameters +
      ' /W [1 4 2] /Length ' + payload.length + ' >>\nstream\n'), payload,
    ascii('\nendstream\nendobj\nstartxref\n' + offset + '\n%%EOF\n'));
  return Buffer.concat(parts);
}

test('leaves xref-like page content and a live nonzero generation in a verified stream', async () => {
  const qpdf = await openQpdf(engine);
  for (const filtered of [false, true]) {
    const healthy = xrefStreamFixture({ filtered });
    assert.ok(qpdfObjectEdits(qpdf, healthy).passesStrictCheck());
    const { input, offset } = displacedPointer(healthy);
    assert.deepEqual(Buffer.from(await correctTerminalCrossReference(input, offset)), healthy);
    assert.ok(contentText(pageContentStreams((await load(healthy)).getPage(0))).includes('Parcel record'));
    assert.equal((await load(healthy)).getPage(0).node.get(key('Contents')).generationNumber, 2);
    const result = await writePdfPropertiesCopy(qpdf, input, { title });
    assert.equal(result.after.title, title);
  }
});

test('refuses a missing or inconsistent terminal pointer proof for a stream', async () => {
  const qpdf = await openQpdf(engine);
  const changedLength = xrefStreamFixture().toString('latin1').replace(/\/Length 49(?= >>\nstream\n)/u, '/Length 48');
  const cases = [
    ['hybrid with a table before the supplemental stream', xrefStreamFixture({ hybrid: true }), true],
    ['hybrid with intervening body bytes', xrefStreamFixture({ hybrid: 'with-trailing-object' }), true],
    ['misplaced self record accepted by QPDF', xrefStreamFixture({ selfDelta: -1 }), true],
    ['nonzero terminal generation', xrefStreamFixture({ streamGeneration: 2 }), true],
    ['extra decoded row', xrefStreamFixture({ filtered: true, extraRow: true })],
    ['invalid declared length', Buffer.from(changedLength, 'latin1')],
  ];
  for (const [reason, healthy, strict] of cases) {
    if (strict) assert.ok(qpdfObjectEdits(qpdf, healthy).passesStrictCheck(), reason);
    const { input, offset } = displacedPointer(healthy);
    assert.equal(await correctTerminalCrossReference(input, offset), null, reason);
  }
});

test('requires exact PNG Up rows, default geometry and a single primary revision', async () => {
  const qpdf = await openQpdf(engine);
  const eligible = xrefStreamFixture({ up: { other: ' /Colors 1 /BitsPerComponent 8' } });
  const control = displacedPointer(eligible);
  assert.ok(qpdfObjectEdits(qpdf, eligible).passesStrictCheck());
  assert.deepEqual(Buffer.from(await correctTerminalCrossReference(control.input, control.offset)), eligible);

  const previous = Number(eligible.toString('latin1').match(/\nstartxref\n(\d+)\n%%EOF\n$/u)[1]);
  const catalog = ascii('1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Lang (fr) >>\nendobj\n');
  const offset = eligible.length + catalog.length;
  const encoded = deflateSync(predictedXrefRows(Buffer.concat([
    xrefRecord(1, eligible.length, 0), xrefRecord(1, offset, 0),
  ]), 2));
  const revision = Buffer.concat([eligible, catalog,
    ascii('7 0 obj\n<< /Size 8 /Root 1 0 R /Type /XRef /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 7 >>' +
      ' /W [1 4 2] /Index [1 1 7 1] /Prev ' + previous + ' /Length ' + encoded.length + ' >>\nstream\n'),
    encoded, ascii('\nendstream\nendobj\nstartxref\n' + offset + '\n%%EOF\n')]);
  const cases = [
    ['row filter outside the observed encoding', xrefStreamFixture({ up: { rowFilter: 0 } }), true],
    ['unsupported predictor', xrefStreamFixture({ up: { predictor: 15 } }), true],
    ['columns differ from the xref stride', xrefStreamFixture({ up: { columns: 8 } })],
    ['non-default components', xrefStreamFixture({ up: { other: ' /Colors 2' } })],
    ['extra decoded predictor row', xrefStreamFixture({ up: {}, extraRow: true })],
    ['incorrect stream self record', xrefStreamFixture({ up: {}, selfDelta: -1 }), true],
    ['hybrid with intervening object', xrefStreamFixture({ up: {}, hybrid: 'with-trailing-object' }), true],
    ['previous revision and a sparse index', revision, true],
  ];
  for (const [reason, data, strict] of cases) {
    if (strict) assert.ok(qpdfObjectEdits(qpdf, data).passesStrictCheck(), reason);
    const { input, offset } = displacedPointer(data);
    assert.equal(await correctTerminalCrossReference(input, offset), null, reason);
  }
});

test('keeps mixed and ambiguous classic cross-reference structures outside terminal correction', async () => {
  const input = await xrefFixture('offset-plain-classic');
  const marker = input.lastIndexOf('startxref');
  const initial = input.subarray(0, marker).toString('latin1');
  const ending = input.subarray(marker);
  const mixed = Buffer.concat([Buffer.from(initial.replace('/Info 3 0 R', '/Info 3 0 R\n/XRefStm 4415'), 'latin1'), ending]);
  const ambiguous = Buffer.concat([input.subarray(0, marker), Buffer.from('startxref\n4415\n%%EOF\n'), ending]);
  for (const refused of [mixed, ambiguous]) assert.equal(await correctTerminalCrossReference(refused, 4415), null);
});

test('requires a clean strict check on both the corrected input and the delivered property copy', async () => {
  const cases = [await xrefFixture('offset-plain-classic'), await xrefFixture('offset-packed-stream'),
    displacedPointer(await xrefFixture('predictor12-qpdf')).input, displacedPointer((await embeddedFileOffsetFixture()).bytes, 16).input];
  for (const input of cases) {
    for (const failure of [1, 2]) {
      const qpdf = await openQpdf(engine);
      const diagnose = qpdf.withDiagnostics;
      let checks = 0;
      qpdf.withDiagnostics = (args) => {
        const result = diagnose(args);
        if (!args.includes('--check')) return result;
        assert.ok(args.includes('--suppress-recovery'));
        assert.equal(result.status, 0);
        return ++checks === failure ? { status: 3, stderr: 'Synthetic verification warning' } : result;
      };
      await assert.rejects(writePdfPropertiesCopy(qpdf, input, { title }), /structure could not be written/u);
      assert.equal(checks, failure);
    }
  }
});

test('does not rewrite signed, encrypted or older-version PDF sources', async () => {
  const fixtures = [['fixtures/pdf-certificate-signatures/approved.pdf', 'signed'], ['pdf-password-fixture.pdf', 'encrypted']];
  for (const [name, status] of fixtures) {
    const input = await readFile(new URL('./' + name, import.meta.url));
    assert.equal((await inspectPdfProperties(input)).status, status);
    assert.deepEqual(await writePdfPropertiesCopy(null, input, { title }), { status });
  }
  assert.equal((await inspectPdfProperties(await specimen({ version: '1.3' }))).status, 'version');
});
