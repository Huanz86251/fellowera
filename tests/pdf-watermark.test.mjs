import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument, PDFName, PDFOperator, PDFOperatorNames, degrees, endMarkedContent } from 'pdf-lib';
import { affineBounds, composeAffine, displayedPageFrame } from '../src/pdf/affine.js';
import { contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { editStructure } from '../src/pdf/edit/structure.js';
import { contentReferences, ownedPageObjects } from '../src/pdf/page-objects.js';
import { cleanPdfPrivacy } from '../src/pdf/privacy.js';
import { inspectWatermarks, prepareWatermarks } from '../src/pdf/watermark-file.js';
import { reusableWatermarkImage } from '../src/pdf/watermark-art.js';
import { defaultWatermark, placeWatermark, watermarkPages, watermarkSettings } from '../src/pdf/watermark.js';
import { repeatedInspectionPdf } from './pdf-duplicate-pages-fixture.mjs';
import { layeredPdf } from './pdf-layers-fixture.mjs';
import { watermarkImage } from './pdf-watermark-fixture.mjs';

const name = PDFName.of, marker = name('StrataWatermark');
const marks = (page) => ownedPageObjects(page, marker, 'StrataWatermark');
const base = 'https://local.example/';
const build = (bytes, options) => prepareWatermarks(bytes, { base, signal: new AbortController().signal, ...options });
const text = { ...defaultWatermark, text: '内部审阅 INTERNAL 014\nReview before signing', angle: -35, opacity: 32, size: 32 };
const logo = { ...defaultWatermark, kind: 'image', imageName: 'Review.png', angle: 17, opacity: 63, width: 31, layer: 'behind' };

test('plans physical ranges and keeps the same angle inside cropped, rotated paper', async () => {
  assert.deepEqual(watermarkPages('８–１０、５, ８', 13, 'even'), [8, 10]);
  assert.equal(watermarkPages('all', 1201, 'all'), null);
  assert.equal(watermarkPages('all', 2400, 'even').length, 1200);
  assert.equal(watermarkPages('all', 2401, 'odd'), null);
  assert.equal(watermarkPages('6', 13, 'odd').length, 0);
  assert.equal(watermarkSettings({ ...text, x: '' }), null);
  assert.equal(watermarkSettings({ ...text, text: 'Invisible\0' }), null);
  assert.equal(watermarkSettings({ ...text, color: ['#123456'] }), null);
  const document = await PDFDocument.create();
  for (const angle of [0, 90, 180, 270]) {
    const page = document.addPage([450, 500]);
    page.setCropBox(30, 42, 270, 360);
    page.setRotation(degrees(angle));
    const frame = displayedPageFrame(page), art = { width: 19, height: 2 };
    const placement = placeWatermark(frame, art, { ...text, x: 100, y: 0 }, 1.25);
    const matrix = composeAffine(frame.transform, placement.matrix);
    const visibleAngle = Math.atan2(matrix[1], matrix[0]) * 180 / Math.PI;
    assert.ok(Math.abs(visibleAngle - 35) < 1e-9);
    assert.equal(placement.fitted, true);
    const [left, bottom, right, top] = affineBounds(matrix, [0, 0, art.width, art.height]);
    assert.ok(left >= 0 && bottom >= 0 && right < frame.width && top < frame.height);
  }
});

test('writes a shared decorative outline with only the requested page content changed', async (context) => {
  const font = await readFile(new URL('../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), base + 'engines/pdf-edit/NotoSansCJKsc-Regular.otf');
    return new Response(font);
  });
  const bytes = await repeatedInspectionPdf();
  const result = await build(bytes, { selected: [8, 9, 10], settings: text });
  assert.deepEqual(result.changed, [8, 9, 10]);
  const original = await PDFDocument.load(bytes), marked = await PDFDocument.load(result.bytes);
  const inventory = await inspectWatermarks(result.bytes);
  assert.deepEqual(inventory.groups[0].pages, [8, 9, 10]);
  assert.equal(inventory.groups[0].settings.text, text.text);
  assert.deepEqual(marked.getPages().map((page) => page.ref), original.getPages().map((page) => page.ref));
  for (const [index, page] of marked.getPages().entries()) {
    const target = [7, 8, 9].includes(index), owned = marks(page);
    assert.equal(owned.length, Number(target));
    assert.deepEqual(page.getCropBox(), original.getPage(index).getCropBox());
    if (!target) continue;
    assert.equal(owned[0].form, marks(marked.getPage(7))[0].form);
    const drawing = contentText([owned[0].form]);
    assert.match(drawing, /\/Subtype \/Watermark/u);
    assert.match(drawing, /\n[\d. -]+ c\n/u);
    assert.doesNotMatch(drawing, /\n(?:BT|Tj|TJ)\b/u);
    assert.equal(page.node.context.lookup(page.node.Contents().asArray().at(-1)).dict.has(marker), true);
  }
  assert.equal(marked.getForm().getTextField('Register ID').getText(), '003021');
});

test('reuses the native transparency mask, moves a group and removes only its selected copies', async () => {
  const original = await PDFDocument.load(await repeatedInspectionPdf());
  const page = original.getPage(8);
  page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [name('Artifact'),
    original.context.obj({ Type: 'Pagination', Subtype: 'Watermark' })]));
  page.drawText('Third-party mark', { x: 52, y: 275 });
  page.pushOperators(endMarkedContent());
  const first = await build(await original.save(), { selected: [8, 9, 10], settings: logo, photo: new Blob([watermarkImage]) });
  const before = await PDFDocument.load(first.bytes);
  const initial = await inspectWatermarks(first.bytes);
  const image = reusableWatermarkImage(marks(before.getPage(8))[0].form);
  assert.ok(before.context.lookup(image.ref).dict.has(name('SMask')));
  const old = initial.groups[0];
  assert.equal(before.context.lookup(before.getPage(8).node.Contents().asArray()[0]).dict.has(marker), true);
  const update = await build(first.bytes, { selected: [9, 10, 11], id: old.id, settings: { ...logo, layer: 'front', angle: 35 } });
  assert.deepEqual(update.changed, [8, 9, 10, 11]);
  const after = await PDFDocument.load(update.bytes);
  assert.equal(reusableWatermarkImage(marks(after.getPage(8))[0].form).ref, image.ref);
  const updated = (await inspectWatermarks(update.bytes)).groups[0];
  const partial = await build(update.bytes, { selected: [9], id: updated.id, remove: true });
  assert.deepEqual((await inspectWatermarks(partial.bytes)).groups[0].pages, [10, 11]);
  const removed = await build(partial.bytes, { selected: [10, 11], id: updated.id, remove: true });
  const clean = await PDFDocument.load(removed.bytes);
  assert.deepEqual((await inspectWatermarks(removed.bytes)).groups, []);
  assert.equal(clean.context.lookup(image.ref), undefined);
  assert.match(contentText(pageContentStreams(clean.getPage(8))), /\/Subtype \/Watermark/u);
});

test('retains the alias across split streams, inherited resources and inline image pixels', async () => {
  const selected = [8, 9, 10, 11];
  const file = await build(await repeatedInspectionPdf(), { selected, settings: logo, photo: new Blob([watermarkImage]) });
  const pdf = await PDFDocument.load(file.bytes);
  const aliases = new Map();
  for (const pageNumber of selected) {
    const index = pageNumber - 1;
    const page = pdf.getPage(index), key = marks(page)[0].key;
    aliases.set(index, key);
    const escaped = key.asString().replace('-', '#2d');
    const draw = `q\n135 0 0 135 90 105 cm\n${escaped} Do\nQ\n`;
    const context = pdf.context;
    if (index === 7) {
      const split = draw.indexOf('#2d') + 1;
      page.node.addContentStream(context.register(context.flateStream(draw.slice(0, split))));
      page.node.addContentStream(context.register(context.flateStream(draw.slice(split))));
    } else if (index === 8) {
      const form = context.register(context.flateStream(draw, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 400] }));
      page.node.Resources().lookup(name('XObject')).set(name('OtherDrawing'), form);
      page.node.addContentStream(context.register(context.flateStream('q\n/OtherDrawing Do\nQ\n')));
    } else if (index === 9) {
      const inline = 'q 2 0 0 2 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /G ID % EI Q ';
      page.node.addContentStream(context.register(context.flateStream(inline + draw.replaceAll('\n', ' '))));
    } else {
      const glyph = context.register(context.flateStream('400 0 0 0 400 400 d1\n' + draw));
      const font = context.register(context.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 400, 400],
        FontMatrix: [.001, 0, 0, .001, 0, 0], CharProcs: { mark: glyph },
        Encoding: { Type: 'Encoding', Differences: [65, 'mark'] }, FirstChar: 65, LastChar: 65, Widths: [400] }));
      page.node.Resources().lookup(name('Font')).set(name('LegacyFont'), font);
      page.node.addContentStream(context.register(context.flateStream('BT /LegacyFont 200 Tf 80 170 Td (A) Tj ET\n')));
    }
  }
  const loaded = await pdf.save({ updateFieldAppearances: false });
  const group = (await inspectWatermarks(loaded)).groups[0];
  const result = await build(loaded, { selected, id: group.id, remove: true });
  assert.deepEqual((await inspectWatermarks(result.bytes)).groups, []);
  const output = await PDFDocument.load(result.bytes);
  for (const [index, alias] of aliases) {
    const original = pdf.getPage(index), remaining = output.getPage(index);
    assert.equal(remaining.node.Resources().lookup(name('XObject')).get(alias), original.node.Resources().lookup(name('XObject')).get(alias));
  }
});

test('keeps selected managed watermarks editable during named layer cleanup', async (context) => {
  const font = await readFile(new URL('../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  context.mock.method(globalThis, 'fetch', async () => new Response(font));
  const selected = [8, 9, 10];
  const source = await repeatedInspectionPdf();
  for (const settings of [text, logo]) {
    const photo = settings.kind === 'image' ? new Blob([watermarkImage]) : undefined;
    const marked = await build(source, { selected, settings, photo });
    const pdf = await PDFDocument.load(marked.bytes);
    const page = pdf.getPage(8), other = pdf.getPage(9);
    const target = marks(page)[0], shared = marks(other)[0];
    other.node.Resources().lookup(name('XObject')).set(target.key, target.formRef);
    const begin = pdf.context.register(pdf.context.flateStream('q\n/Artifact << /Subtype /Watermark >> BDC\n'));
    const end = pdf.context.register(pdf.context.flateStream('59 87 22 13 re f\nEMC\nQ\n'));
    const endWithoutPaint = pdf.context.register(pdf.context.flateStream('EMC\nQ\n'));
    page.node.set(name('Contents'), pdf.context.obj(contentReferences(page)
      .flatMap((ref) => ref === target.ref ? [begin, ref, end] : [ref])));
    other.node.set(name('Contents'), pdf.context.obj(contentReferences(other)
      .flatMap((ref) => ref === shared.ref ? [begin, target.ref, endWithoutPaint] : [ref])));
    const before = await pdf.save({ updateFieldAppearances: false });
    const { groups: [group] } = await inspectWatermarks(before);
    assert.deepEqual(group.pages, selected);

    const result = await editStructure(before, 'marks', 8);
    assert.equal(result.changed, 1);
    assert.equal(result.skipped, 0);
    const after = await PDFDocument.load(result.bytes);
    const targetAfter = marks(after.getPage(8))[0];
    assert.ok(targetAfter, 'the visible watermark still has its original editing record');
    assert.equal(targetAfter.ref.toString(), target.ref.toString());
    assert.equal(contentText([targetAfter.form]), contentText([target.form]));
    assert.equal(marks(after.getPage(9))[0].ref, targetAfter.ref);
    assert.deepEqual(contentReferences(after.getPage(9)).map(String), contentReferences(other).map(String));
    const content = contentText(pageContentStreams(after.getPage(8)));
    assert.match(content, /\/Artifact[^]*BDC\s+q/u);
    assert.match(content, /59 87 22 13 re\s+n\s+EMC\s+Q/u);
    const managedPosition = content.indexOf(`${target.key} Do`);
    const originalText = content.indexOf('4D61696E74656E616E636520636F707920303232');
    assert.ok(managedPosition >= 0 && originalText >= 0);
    assert.equal(managedPosition < originalText, settings.layer === 'behind');
    assert.deepEqual((await inspectWatermarks(result.bytes)).groups[0].pages, selected);
    assert.deepEqual(await editStructure(result.bytes, 'marks-all', 8), { bytes: null, changed: 0, skipped: 0 });

    const removed = await build(result.bytes, { id: group.id, selected: [9], remove: true });
    const remaining = await PDFDocument.load(removed.bytes);
    assert.deepEqual((await inspectWatermarks(removed.bytes)).groups[0].pages, [8, 10]);
    assert.equal(marks(remaining.getPage(9))[0].ref.toString(), target.ref.toString());
    assert.equal(remaining.getForm().getTextField('Register ID').getText(), '003021');
  }
});

test('reopens and removes a managed watermark after selective layer cleanup', async () => {
  const prepared = await build(await layeredPdf(), { selected: [1, 2], settings: logo, photo: new Blob([watermarkImage]) });
  const [group] = (await inspectWatermarks(prepared.bytes)).groups;
  const original = await PDFDocument.load(prepared.bytes);
  const cleaned = await cleanPdfPrivacy(prepared.bytes, ['layers']);
  assert.equal(cleaned.after.layers.count, 0);
  assert.deepEqual((await inspectWatermarks(cleaned.bytes)).groups, [group]);
  const reopened = await PDFDocument.load(cleaned.bytes);
  assert.deepEqual(reopened.getPages().map((page) => marks(page).map(({ ref }) => String(ref))),
    original.getPages().map((page) => marks(page).map(({ ref }) => String(ref))));

  const removed = await build(cleaned.bytes, { id: group.id, selected: [1], remove: true });
  assert.deepEqual(removed.changed, [1]);
  assert.deepEqual((await inspectWatermarks(removed.bytes)).groups.map(({ pages }) => pages), [[2]]);
  assert.equal((await PDFDocument.load(removed.bytes)).getForm().getTextField('Reference number').getText(), 'FORM-VISIBLE-47');
});

test('reports missing text glyphs and prepares the selected pages with a replacement image', async (context) => {
  const font = await readFile(new URL('../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  let fontAvailable = true;
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), base + 'engines/pdf-edit/NotoSansCJKsc-Regular.otf');
    return fontAvailable ? new Response(font) : new Response(null, { status: 503 });
  });
  const previousSelf = globalThis.self;
  let reply;
  globalThis.self = { postMessage(message, transfer) { reply = { message, transfer }; } };
  context.after(() => {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
  });
  await import('../src/pdf/watermark.worker.js');
  const file = new Blob([await repeatedInspectionPdf()], { type: 'application/pdf' });
  const selected = [8, 10];
  const settings = { ...text, text: '確認\u{10ffff}', x: 23, y: 67, angle: 17 };
  let id = 0;
  async function prepare(overrides = {}) {
    reply = undefined;
    await self.onmessage({ data: { id: ++id, action: 'prepare', payload: { file, base, selected, settings, ...overrides } } });
    assert.equal(reply.message.id, id);
    return reply;
  }

  const diagnostic = 'The local watermark font could not draw one or more characters. Edit the watermark text or use an image.';
  assert.deepEqual(await prepare(), { message: { id: 1, value: { status: 'missing-glyphs', diagnostic } }, transfer: [] });
  fontAvailable = false;
  assert.deepEqual(await prepare(), {
    message: { id: 2, error: { name: 'Error', message: 'The local Chinese font could not be loaded.' } }, transfer: undefined,
  });
  const { message: { value }, transfer } = await prepare({
    settings: { ...settings, kind: 'image', imageName: 'Review.png' }, photo: new Blob([watermarkImage]),
  });
  assert.equal(value.status, 'ready');
  assert.deepEqual(transfer, [value.bytes.buffer]);
  assert.deepEqual(value.changed, selected);
  const { groups: [saved] } = await inspectWatermarks(value.bytes);
  assert.deepEqual(saved.pages, selected);
  assert.deepEqual(saved.settings, watermarkSettings({ ...settings, kind: 'image', imageName: 'Review.png' }));
});

test('rejects signed, encrypted and dynamic form sources before rewriting them', async () => {
  const lock = await readFile(new URL('./pdf-password-fixture.pdf', import.meta.url));
  const options = { selected: [1], settings: text };
  assert.deepEqual(await build(lock, options), { status: 'encrypted' });
  const signed = await readFile(new URL('./fixtures/pdf-certificate-signatures/approved.pdf', import.meta.url));
  assert.deepEqual(await build(signed, options), { status: 'signed' });
  const xfa = await PDFDocument.create();
  xfa.addPage();
  xfa.catalog.set(name('AcroForm'), xfa.context.obj({ XFA: [] }));
  assert.deepEqual(await build(await xfa.save({ updateFieldAppearances: false }), options), { status: 'xfa' });
});
