import assert from 'node:assert/strict';
import test from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { defaultLayerVisibility, optionalLayerNames } from '../src/pdf/layer-state.js';
import { cleanPdfPrivacy, inspectPrivacy } from '../src/pdf/privacy.js';
import { pdfVersion } from '../src/pdf/rewritable-pdf.js';
import { preparePageExtraction, preparePdfAssembly, prepareProtectedPageExtraction, prepareSameDocumentPageCopies, transferPageTags } from '../src/pdf/tagged-pages.js';
import { layeredPdf } from './pdf-layers-fixture.mjs';
import { layeredExtractionPdf } from './pdf-page-extract-layer-fixture.mjs';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;
const bindings = page => page.node.Resources().lookup(name('Properties'));
const operatingName = () => PDFHexString.of('4f 70 65 72 61 74 69 6e 67\t20 6c 61 79 65 72');

test('accepts compacted layer names after native PDF extraction without losing shared visibility', async () => {
  const source = await PDFDocument.load(await layeredExtractionPdf());
  const groups = bindings(source.getPage(1));
  groups.lookup(name('Operating')).set(name('Name'), operatingName());
  groups.lookup(name('Alternate')).set(name('Name'), PDFHexString.of('feff 0043 0061 0066 00e9\r\n0020 6771 4eac'));
  const bytes = await source.save({ useObjectStreams: false });
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const doc = await engine.open({ kind: 'bytes', bytes });
    try {
      const { pages } = await doc.pages.list();
      const indices = [3, 2];
      const detached = await doc.pages.extract(indices.map(page => pages[page - 1].ref));
      const options = { source: new Blob([bytes]), indices, keepTags: false, keepBookmarks: false };
      const result = await preparePageExtraction(detached, options);
      const output = await PDFDocument.load(result.bytes);
      assert.deepEqual(optionalLayerNames(output), ['Operating layer', 'Café 東京']);
      const visible = defaultLayerVisibility(output);
      for (const key of ['Operating', 'Alternate']) {
        const ref = bindings(output.getPage(0)).get(name(key));
        assert.equal(bindings(output.getPage(1)).get(name(key)), ref);
        assert.equal(visible(ref), key === 'Operating');
      }
      const changed = await PDFDocument.load(detached);
      bindings(changed.getPage(0)).lookup(name('Alternate')).set(name('Name'), PDFHexString.fromText('Café  東京'));
      await assert.rejects(preparePageExtraction(await changed.save(), options), { name: 'ExtractLayersError' });
    } finally { await doc.close(); }
  } finally { await engine.destroy(); }
});

test('rebinds a copied layer with the same name but refuses a changed space in the name', async () => {
  const bytes = await layeredExtractionPdf();
  const source = await PDFDocument.load(bytes);
  const output = await PDFDocument.load(bytes);
  const [copy] = await output.copyPages(source, [1]);
  output.addPage(copy);
  const operating = bindings(copy).lookup(name('Operating'));
  const repair = async label => {
    operating.set(name('Name'), label);
    return prepareSameDocumentPageCopies(await output.save(), new Blob([bytes]), [{ from: 2, to: 3 }]);
  };
  await assert.rejects(repair(PDFString.of('Operating  layer')), { name: 'PageCopyLayerError' });
  const saved = await PDFDocument.load((await repair(operatingName())).bytes);
  assert.equal(bindings(saved.getPage(3)).get(name('Operating')), bindings(saved.getPage(1)).get(name('Operating')));
});

test('matches a detached hexadecimal layer name against the verified source label', async () => {
  const detached = await PDFDocument.create();
  const page = detached.addPage([100, 100]);
  const { context } = detached;
  const group = context.obj({ Type: 'OCG', Name: operatingName() });
  page.node.Resources().set(name('Properties'), context.obj({ Operating: context.register(group) }));
  const bytes = new TextEncoder().encode('/OC /Operating BDC 10 10 20 20 re f EMC');
  page.node.addContentStream(context.register(context.stream(bytes)));
  const snapshot = {
    members: new Map([[1, { media: [0, 0, 100, 100], crop: [0, 0, 100, 100], rotation: 0, unit: 1,
      layers: { '/Operating': '7 0 R' }, fonts: {}, stream: '8 0 R' }]]),
    groups: new Map([['7 0 R', { label: 'Operating layer', visible: false }]]),
    streams: new Map([['8 0 R', { bytes }]]),
  };
  const result = await prepareProtectedPageExtraction(await detached.save(), null, snapshot, [1]);
  const saved = await PDFDocument.load(result.bytes);
  assert.deepEqual(optionalLayerNames(saved), ['Operating layer']);
  assert.equal(defaultLayerVisibility(saved)(bindings(saved.getPage(0)).get(name('Operating'))), false);
  group.set(name('Name'), PDFString.of('Operating  layer'));
  await assert.rejects(prepareProtectedPageExtraction(await detached.save(), null, snapshot, [1]), { name: 'ExtractLayersError' });
});

const projectLabel = 'Projet Été 東京';
const utf8LayerName = () => PDFHexString.of(Buffer.from('\ufeff' + projectLabel).toString('hex').match(/../gu).join(' '));

async function namedLayers(label, version) {
  const pdf = await PDFDocument.load(await layeredExtractionPdf());
  bindings(pdf.getPage(1)).lookup(name('Operating')).set(name('Name'), label);
  if (version === 2) pdf.catalog.set(name('Version'), name('2.0'));
  return pdf;
}

test('compares rewritten UTF-16 layer names under the source PDF version during extraction', async () => {
  for (const version of [2, 1.7]) {
    const input = await namedLayers(utf8LayerName(), version);
    const detached = await PDFDocument.create();
    const [page] = await detached.copyPages(input, [1]);
    detached.addPage(page);
    const options = { source: new Blob([await input.save()]), indices: [2], keepTags: false, keepBookmarks: false };
    const extract = async () => preparePageExtraction(await detached.save(), options);
    const original = await PDFDocument.load((await extract()).bytes);
    assert.equal(pdfVersion(original), version);
    assert.deepEqual(optionalLayerNames(original), optionalLayerNames(input));
    const group = bindings(page).lookup(name('Operating'));
    group.set(name('Name'), PDFHexString.fromText(projectLabel));
    if (version === 2) {
      const rewritten = await PDFDocument.load((await extract()).bytes);
      assert.equal(optionalLayerNames(rewritten)[0], projectLabel);
    } else await assert.rejects(extract(), { name: 'ExtractLayersError' });
    group.set(name('Name'), PDFHexString.fromText('Projet  Été 東京'));
    await assert.rejects(extract(), { name: 'ExtractLayersError' });
  }
});

async function insertNamedLayers(host, donor, keepTags = false) {
  host.catalog.lookup(name('OCProperties')).lookup(name('D')).set(name('BaseState'), name('OFF'));
  const original = await host.save();
  const file = new File([await donor.save()], 'Project.pdf');
  host.addPage((await host.copyPages(donor, [1]))[0]);
  const result = await transferPageTags(await host.save(), [{ file, mapping: [{ from: 2, to: 3 }], keepLayers: true, keepTags }], original);
  return PDFDocument.load(result.bytes);
}

test('detects visible name collisions in default-off PDFs across literal and spaced hexadecimal labels', async () => {
  const receiver = await namedLayers(PDFString.of('Operating layer'), 1.7);
  await assert.rejects(insertNamedLayers(receiver, await namedLayers(operatingName(), 1.7)),
    { name: 'PageInsertionLayerError', message: /visible layer would share its name/ });
});

test('preserves transferred layer names across PDF versions without promoting the receiving document', async () => {
  const donor = await namedLayers(utf8LayerName(), 2);
  const receiver = await namedLayers(PDFString.of('Equipment'), 1.7);
  const saved = await insertNamedLayers(receiver, donor);
  assert.equal(pdfVersion(saved), 1.7);
  assert.equal(optionalLayerNames(saved)[2], projectLabel);
  const legacy = await namedLayers(utf8LayerName(), 1.7);
  const result = await insertNamedLayers(await namedLayers(PDFHexString.fromText(projectLabel), 2), legacy);
  assert.notEqual(optionalLayerNames(legacy)[0], projectLabel);
  assert.equal(optionalLayerNames(result)[2], optionalLayerNames(legacy)[0]);
});

test('rejects visible name collisions across UTF-8 and UTF-16 layer names in either direction', async () => {
  const utf16 = () => PDFHexString.fromText(projectLabel);
  for (const [host, donor] of [[utf16(), utf8LayerName()], [utf8LayerName(), utf16()]]) {
    await assert.rejects(insertNamedLayers(await namedLayers(host, 2), await namedLayers(donor, 2)),
      { name: 'PageInsertionLayerError', message: /visible layer would share its name/ });
  }
});

test('keeps legacy layer names when an unlayered PDF 2.0 source sets the assembly version', async () => {
  const source = await namedLayers(utf8LayerName(), 1.7);
  const plain = await PDFDocument.create();
  plain.addPage([240, 300]);
  plain.catalog.set(name('Version'), name('2.0'));
  const detached = await PDFDocument.create();
  detached.addPage((await detached.copyPages(source, [1]))[0]);
  detached.addPage((await detached.copyPages(plain, [0]))[0]);
  const result = await preparePdfAssembly(await detached.save(), [
    { file: new File([await source.save()], 'Legacy.pdf'), mapping: [{ from: 2, to: 0 }] },
    { file: new File([await plain.save()], 'Blank.pdf'), mapping: [{ from: 1, to: 1 }] },
  ], { bookmarkMode: 'none', keepOpening: false });
  const output = await PDFDocument.load(result.bytes);
  assert.equal(pdfVersion(output), 2);
  assert.deepEqual(optionalLayerNames(output), optionalLayerNames(source));
});

test('declines malformed UTF-8 and undefined legacy bytes when a transferred label must be verified', async () => {
  const invalidUtf8 = await namedLayers(PDFHexString.of('ef bb bf c3 20'), 2);
  const invalidLegacy = await namedLayers(PDFHexString.of('ef bb bf 9f'), 1.7);
  for (const [version, donor] of [[1.7, invalidUtf8], [2, invalidLegacy]]) {
    const receiver = await namedLayers(PDFString.of('Equipment'), version);
    await assert.rejects(insertNamedLayers(receiver, donor), { name: 'PageInsertionLayerError' });
  }
});

test('declines a tag-driven version change that would reinterpret an existing legacy layer name', async () => {
  const donor = await PDFDocument.load(await taggedPagesPdf('Project', { interactive: false }));
  const { context, catalog } = donor;
  const layer = context.register(context.obj({ Type: 'OCG', Name: PDFString.of('New notes') }));
  catalog.set(name('Version'), name('2.0'));
  catalog.set(name('OCProperties'), context.obj({ OCGs: [layer], D: { Order: [layer] } }));
  const page = donor.getPage(1);
  page.node.Resources().set(name('Properties'), context.obj({ Notes: layer }));
  page.node.addContentStream(context.register(context.flateStream('/OC /Notes BDC 10 10 30 40 re f EMC')));
  const receiver = () => namedLayers(utf8LayerName(), 1.7);
  const host = await receiver();
  const originalNames = optionalLayerNames(host);
  const output = await insertNamedLayers(host, donor);
  assert.equal(pdfVersion(output), 1.7);
  assert.deepEqual(optionalLayerNames(output), [...originalNames, 'New notes']);
  await assert.rejects(insertNamedLayers(await receiver(), donor, true), { name: 'PageInsertionLayerError' });
});

test('checks existing layer names when only incoming reading tags require PDF 2.0', async () => {
  const donor = await PDFDocument.load(await taggedPagesPdf('Project', { interactive: false }));
  donor.catalog.set(name('Version'), name('2.0'));
  const file = new File([await donor.save()], 'Reading.pdf');
  const insert = async label => {
    const host = await namedLayers(label, 1.7);
    host.addPage((await host.copyPages(donor, [1]))[0]);
    return transferPageTags(await host.save(), [{ file, mapping: [{ from: 2, to: 3 }], keepTags: true }]);
  };
  const { bytes } = await insert(PDFHexString.fromText(projectLabel));
  const saved = await PDFDocument.load(bytes);
  assert.equal(pdfVersion(saved), 2);
  assert.deepEqual(optionalLayerNames(saved), [projectLabel, 'Alternate layout']);
  await assert.rejects(insert(utf8LayerName()), { name: 'PageInsertionLayerError' });
});

test('reads PDF 2.0 layer names and privacy samples before and after selective cleanup', async () => {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const { catalog, context } = pdf;
  const text = value => PDFHexString.of(Buffer.from('\ufeff' + value).toString('hex'));
  const page = pdf.addPage();
  const layer = context.register(context.obj({ Type: 'OCG', Name: text('Projet Été') }));
  catalog.set(name('OCProperties'), context.obj({ OCGs: [layer], D: { Order: [layer] } }));
  context.trailerInfo.Info = context.register(context.obj({ Title: text('Łódź – survey') }));
  const note = context.register(context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [5, 8, 15, 18], F: 2, Contents: text('草稿\n私用'),
  }));
  page.node.set(name('Annots'), context.obj([note]));
  const file = context.register(context.flateStream('sample', { Type: 'EmbeddedFile' }));
  const spec = context.register(context.obj({
    Type: 'Filespec', UF: text('Café 記録.txt'), F: PDFString.of('notes.txt'), EF: { F: file }, AFRelationship: 'Data',
  }));
  catalog.set(name('AF'), context.obj([spec]));
  catalog.set(name('StructTreeRoot'), context.obj({
    Type: 'StructTreeRoot', K: [{ Type: 'StructElem', S: 'Figure', Alt: text('Map of Málaga') }],
  }));
  // PDF 1.7 interprets these bytes as legacy text.
  assert.notDeepEqual(inspectPrivacy(pdf).layers.examples, ['Projet Été']);
  catalog.set(name('Version'), name('2.0'));
  const bytes = await pdf.save({ useObjectStreams: false });
  const { before, after } = await cleanPdfPrivacy(bytes, ['properties', 'notes']);
  const expected = {
    layers: ['Projet Été'], properties: ['Łódź – survey'], attachments: ['Café 記録.txt'],
    hiddenAnnotations: ['草稿 私用'], notes: ['草稿 私用'], tags: ['Map of Málaga'],
  };
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, before[key].examples])), expected);
  for (const key of ['properties', 'notes', 'hiddenAnnotations']) assert.equal(after[key].count, 0);
  for (const key of ['layers', 'attachments', 'tags']) assert.deepEqual(after[key], before[key]);
});

test('native layer cleanup discards hidden operators and resources while retaining the editable PDF', async () => {
  const source = await layeredPdf();
  const result = await cleanPdfPrivacy(source, ['layers']);
  assert.deepEqual(result.before.layers, { count: 3, examples: ['Published details', 'Internal prototype', 'Reference notes'] });
  assert.equal(result.after.layers.count, 0);
  const copy = await PDFDocument.load(result.bytes, { updateMetadata: false });
  const original = await PDFDocument.load(source, { updateMetadata: false });
  assert.equal(copy.getPageCount(), 2);
  assert.deepEqual(copy.getPage(1).getCropBox(), original.getPage(1).getCropBox());
  assert.equal(copy.getPage(1).getRotation().angle, 90);
  assert.equal(copy.getForm().getTextField('Reference number').getText(), 'FORM-VISIBLE-47');
  assert.equal(copy.catalog.has(name('OCProperties')), false);
  assert.equal(copy.catalog.has(name('Outlines')), true);
  assert.equal(original.catalog.has(name('OCProperties')), true);

  const annotations = copy.getPage(0).node.Annots().asArray().map((ref) => copy.context.lookup(ref));
  assert.deepEqual(annotations.map((annotation) => annotation.get(name('Subtype')).decodeText()), ['Widget', 'Link']);
  assert.equal(annotations[1].lookup(name('A'), PDFDict).lookup(name('URI')).decodeText(), 'https://example.org/layer-release');
  const streamList = copy.context.enumerateIndirectObjects().map(([, value]) => value).filter((value) => value instanceof PDFRawStream);
  const data = streamList.map((stream) => Buffer.from(decodePDFRawStream(stream).decode()));
  const rawText = Buffer.concat(data).toString('latin1');
  assert.match(rawText, /Public vector and selectable text|Published nested form/);
  assert.match(rawText, /\[-[\d.]+\] TJ/);
  assert.doesNotMatch(rawText, /PRIVATE-LAYER|HIDDEN-(?:MEMBERSHIP|OBJECT)|SECRET-ADVANCE|INTERNAL-HIDDEN-COMMENT|19 67 47 83|EI DATA|\/OC \/\w+ BDC/);
  assert.equal(data.some((entry) => entry.includes(Buffer.from([233, 19, 37, 222, 21, 42, 190, 28, 66, 168, 39, 91]))), false);
  const retainedImages = streamList.filter((stream) => stream.dict.get(name('Subtype')) === name('Image'));
  assert.equal(retainedImages.length, 1);
  assert.ok(retainedImages[0].getContents().length > 0);
});

test('will not certify a layer copy that can change visible clipping or whose text geometry is unproven', async () => {
  const source = await layeredPdf();
  for (const [code, error] of [
    ['/OC /Draft BDC 26 65 32 52 re W n EMC', /clipping/],
    ['BT /ProofFont 12 Tf 4 Tr /OC /Draft BDC (HIDDEN-CLIP-TEXT) Tj EMC ET', /clipping path/],
    ['BT /UnknownFont 12 Tf /OC /Draft BDC (HIDDEN-UNKNOWN-WIDTH) Tj EMC (Left in place) Tj ET', /placement/],
    ['/Pattern cs /SharedPattern scn /OC /Draft BDC 26 65 32 52 re f EMC', /pattern or mask/],
  ]) {
    const doc = await PDFDocument.load(source, { updateMetadata: false });
    doc.getPage(0).node.addContentStream(doc.context.register(doc.context.flateStream(code)));
    const bytes = await doc.save({ updateFieldAppearances: false });
    await assert.rejects(() => cleanPdfPrivacy(bytes, ['layers']), { name: 'LayerCleanupError', message: error });
    const other = await cleanPdfPrivacy(bytes, ['properties']);
    assert.equal(other.after.layers.count, 3);
    assert.equal(other.after.properties.count, 0);
  }
});

test('resolves view usage rules, membership policies and inherited layer contexts', async () => {
  const doc = await PDFDocument.load(await layeredPdf(), { updateMetadata: false });
  const first = doc.getPage(0);
  const { context } = doc;
  const optional = doc.catalog.lookup(name('OCProperties'), PDFDict);
  const defaults = optional.lookup(name('D'), PDFDict);
  const groups = optional.lookup(name('OCGs'), PDFArray);
  const visible = groups.get(0);
  const hidden = groups.get(1);
  defaults.set(name('BaseState'), name('OFF'));
  defaults.set(name('ON'), context.obj([visible]));
  defaults.delete(name('OFF'));
  const properties = first.node.Resources().lookup(name('Properties'), PDFDict);
  const membership = context.register(context.obj({ Type: name('OCMD'), OCGs: [visible, hidden], P: name('AnyOff') }));
  properties.set(name('OneOff'), membership);
  first.node.setXObject(name('Inherited'), context.register(context.flateStream(
    '/OC /OneOff BDC BT /ProofFont 12 Tf 5 6 Td (Inherited and on) Tj ET EMC',
    { Type: name('XObject'), Subtype: name('Form'), BBox: context.obj([0, 0, 150, 24]) })));
  first.node.addContentStream(context.register(context.flateStream('/Inherited Do')));
  const bytes = await doc.save({ updateFieldAppearances: false });
  assert.equal(inspectPrivacy(doc).layers.count, 3);
  const clean = await cleanPdfPrivacy(bytes, ['layers']);
  const output = await PDFDocument.load(clean.bytes, { updateMetadata: false });
  const streams = output.context.enumerateIndirectObjects().flatMap(([, value]) =>
    value instanceof PDFRawStream ? [Buffer.from(decodePDFRawStream(value).decode()).toString('latin1')] : []).join('\n');
  assert.match(streams, /Inherited and on/);
  assert.match(streams, /On-screen reference/);
  assert.doesNotMatch(streams, /\/OC \/OneOff|HIDDEN-MEMBERSHIP/);
});
