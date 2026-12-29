import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import { cleanPdfPrivacy, inspectPrivacy } from '../src/pdf/privacy.js';
import { layeredPdf } from './pdf-layers-fixture.mjs';

const name = PDFName.of;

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
