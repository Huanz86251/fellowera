import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFRawStream, PDFRef, PDFString, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import { contentOperations } from '../src/pdf/content-stream.js';
import { inspectPageSizes, resizePdfPages } from '../src/pdf/page-size-file.js';
import { defaultPageSize, pageSizePlacement, parsePageSize } from '../src/pdf/page-size-plan.js';
import { mixedPaperPdf } from './pdf-page-size-fixture.mjs';
import { taggedPagesPdf } from './pdf-tagged-pages-fixture.mjs';

const name = PDFName.of;
const read = (object, key) => object.lookup(name(key));
const numeric = (array) => array.asArray().map((value) => value.asNumber?.() ?? value);
const readPDF = (value) => PDFDocument.load(value, { updateMetadata: false, throwOnInvalidObject: true });

test('plans physical paper dimensions with orientation, units and shrink-only fitting', () => {
  const draft = { ...defaultPageSize, paper: 'custom', unit: 'in', width: 8, height: 10, margin: .25, orientation: 'landscape', fit: 'shrink' };
  const options = parsePageSize(draft);
  const placement = pageSizePlacement({ width: 240, height: 360, canonical: true }, options);
  assert.deepEqual(placement, { paperWidth: 720, paperHeight: 576, artwork: { scale: 1, width: 240, height: 360, x: 240, y: 108 }, changed: true });
  assert.equal(parsePageSize({ ...draft, margin: 4 }), null);
  assert.equal(parsePageSize({ ...draft, width: '' }), null);
  assert.equal(parsePageSize({ ...draft, paper: 'constructor' }), null);
  assert.equal(pageSizePlacement({ width: 576, height: 720, canonical: true }, parsePageSize({ ...draft, margin: 0, orientation: 'portrait' })).changed, false);
});

test('recognizes matching paper with reversed corners but still rebases a negative page origin', async () => {
  const pdf = await PDFDocument.create();
  const add = (media, crop) => {
    const page = pdf.addPage([288, 216]);
    page.node.set(name('MediaBox'), pdf.context.obj(media));
    if (crop) page.node.set(name('CropBox'), pdf.context.obj(crop));
  };
  add([288, 216, 0, 0]);
  add([0, 0, 288, 216], [288, 0, 0, 216]);
  add([0, 0, -288, -216]);
  const source = await pdf.save();
  const { pages } = await inspectPageSizes(source);
  assert.deepEqual(pages.map(({ width, height, canonical }) => [width, height, canonical]),
    [[288, 216, true], [288, 216, true], [288, 216, false]]);
  const layout = { ...defaultPageSize, paper: 'custom', unit: 'in', width: 4, height: 3, margin: 0, orientation: 'landscape' };
  assert.deepEqual(await resizePdfPages(source, { pages: [1, 2], layout }), { status: 'same' });
  const result = await resizePdfPages(source, { pages: [1, 2, 3], layout });
  assert.deepEqual(result.changed, [3]);
  const output = (await readPDF(result.bytes)).getPage(2);
  assert.deepEqual(output.getMediaBox(), { x: 0, y: 0, width: 288, height: 216 });
  assert.deepEqual(output.getCropBox(), output.getMediaBox());
});

test('reports measured page work before writing a resized copy', async () => {
  const document = await PDFDocument.create();
  const pages = Array.from({ length: 9 }, (_, index) => {
    document.addPage([240, 360]);
    return index + 1;
  });
  const input = await document.save();
  const readProgress = [];
  await inspectPageSizes(input, (progress) => readProgress.push(progress));
  assert.deepEqual(readProgress, [{ done: 0, total: 9 }, { done: 8, total: 9 }]);

  const writeProgress = [];
  const result = await resizePdfPages(input, { pages, layout: defaultPageSize }, (progress) => writeProgress.push(progress));
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.changed, pages);
  assert.deepEqual(writeProgress, [
    { phase: 'pages', done: 0, total: 9 }, { phase: 'pages', done: 4, total: 9 },
    { phase: 'pages', done: 8, total: 9 }, { phase: 'write' },
  ]);
});

test('resizes original streams and retains rotated widgets, annotation quads and every native destination form', async () => {
  const source = await mixedPaperPdf();
  const inventory = await inspectPageSizes(source);
  assert.deepEqual(inventory.pages.map(({ width, height, rotation, issue }) => [width, height, rotation, issue]),
    [[240, 360, 0, null], [825, 561.25, 90, null], [720, 480, 0, null]]);
  const layout = { ...defaultPageSize, paper: 'letter', margin: 12 };
  const result = await resizePdfPages(source, { pages: [1, 2], layout });
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.changed, [1, 2]);
  const original = await readPDF(source);
  const saved = await readPDF(result.bytes);
  const [cover, sheet, appendix] = saved.getPages();
  assert.deepEqual(cover.getSize(), { width: 612, height: 792 });
  assert.deepEqual(sheet.getSize(), { width: 792, height: 612 });
  assert.equal(sheet.getRotation().angle, 90);
  assert.equal(sheet.node.get(name('UserUnit')), undefined);
  assert.deepEqual(appendix.getSize(), { width: 720, height: 480 });
  assert.deepEqual(saved.getPages().map((page) => page.ref.tag), original.getPages().map((page) => page.ref.tag));
  assert(sheet.node.Contents().asArray().every((stream) => stream instanceof PDFRef));
  const edited = saved.getForm().getTextField('Shipment reference');
  assert.equal(edited.getText(), '007419');
  assert.equal(edited.acroField.getWidgets().length, 2);
  const notes = saved.getForm().getTextField('Batch note');
  assert.equal(notes.getText(), 'Count twice\nKeep the original');
  assert.equal(notes.acroField.getWidgets()[0].getAppearanceCharacteristics().getRotation(), 90);
  const destinations = read(read(saved.catalog, 'Names'), 'Dests').lookup(name('Names')).asArray();
  const map = new Map(destinations.filter((_, i) => i % 2 === 0).map((key, i) => [key.decodeText(), saved.context.lookup(destinations[i * 2 + 1])]));
  const scale = pageSizePlacement(inventory.pages[1], parsePageSize(layout)).artwork.scale * 1.25;
  const exact = numeric(map.get('exact'));
  const vertical = numeric(map.get('vertical'));
  assert.equal(exact[0].tag, sheet.ref.tag);
  assert.equal(exact[4], 1.25);
  assert.equal(vertical[2], PDFNull);
  assert(Math.abs(vertical[3] - exact[3] - 88 * scale) < 1e-8);
  assert.equal(numeric(map.get('width'))[2], vertical[3]);
  assert(Math.abs(exact[2] - numeric(map.get('height'))[2] - 118 * scale) < 1e-8);
  const [x0, y0, x1, y1] = numeric(map.get('rectangle')).slice(2);
  assert(Math.abs(x1 - x0 - 135 * scale) < 1e-8 && Math.abs(y1 - y0 - 260 * scale) < 1e-8);
  const mark = saved.context.lookup(sheet.node.Annots().get(1), PDFDict);
  const quad = numeric(read(mark, 'QuadPoints'));
  assert(Math.abs(quad[2] - quad[0] - 28 * scale) < 1e-8);
  assert(Math.abs(quad[5] - quad[1] - 132 * scale) < 1e-8);
  assert.deepEqual(numeric(read(read(read(saved.catalog, 'Outlines'), 'First'), 'Dest')), exact);
});

test('projects retained reading structure on selected and original pages through distinct class definitions', async () => {
  const input = await readPDF(await taggedPagesPdf('Reading box'));
  const originalRoot = read(input.catalog, 'StructTreeRoot');
  const classMap = read(originalRoot, 'ClassMap');
  read(classMap, 'PageHeading').set(name('BBox'), input.context.obj([32, 400, 240, 438]));
  const source = await input.save();
  const result = await resizePdfPages(source, { pages: [1], layout: defaultPageSize });
  const document = await readPDF(result.bytes);
  const root = read(document.catalog, 'StructTreeRoot');
  const classes = read(root, 'ClassMap');
  const section = read(read(root, 'K'), 'K');
  const heading = (index) => read(section.lookup(index), 'K').lookup(0);
  const old = read(heading(1), 'C');
  const changed = read(heading(0), 'C');
  assert.equal(old, name('PageHeading'));
  assert.notEqual(changed, old);
  assert.deepEqual(numeric(read(read(classes, 'PageHeading'), 'BBox')), [32, 400, 240, 438]);
  assert(numeric(read(classes.lookup(changed), 'BBox'))[0] > 32);
  assert.equal(read(root, 'ParentTree').toString(), read(originalRoot, 'ParentTree').toString());
});

test('scales explicit text defaults per resized widget, including a second resize, while keeping automatic size', async () => {
  const input = await PDFDocument.create();
  const pages = [input.addPage([306, 396]), input.addPage([306, 396])];
  const form = input.getForm();
  const field = form.createTextField('Shared reference');
  const auto = form.createTextField('Automatic reference');
  const fallback = form.createTextField('Fallback reference');
  field.setText('RCL-381');
  auto.setText('Fit me');
  fallback.setText('Common default');
  for (const page of pages) {
    field.addToPage(page, { x: 32, y: 210, width: 180, height: 35 });
    fallback.addToPage(page, { x: 32, y: 56, width: 180, height: 30 });
  }
  auto.addToPage(pages[0], { x: 32, y: 130, width: 180, height: 30 });
  const style = (size) => '0.12 0.34 0.56 rg\n/Helvetica % font comment\n' + size + ' Tf\n% /Other 63 Tf';
  const automatic = '/Helvetica 0 Tf\n0 g';
  field.acroField.setDefaultAppearance(style(12));
  auto.acroField.getWidgets()[0].setDefaultAppearance(automatic);
  fallback.acroField.setDefaultAppearance(style(7));
  fallback.acroField.getWidgets()[0].setDefaultAppearance('');
  form.acroForm.dict.set(name('DA'), PDFString.of(style(9)));
  const source = await input.save({ updateFieldAppearances: false });
  const original = (await readPDF(source)).getForm();
  const layout = { ...defaultPageSize, paper: 'letter' };
  const first = await resizePdfPages(source, { pages: [1], layout });
  const second = await resizePdfPages(first.bytes, { pages: [1], layout: { ...layout, paper: 'custom', unit: 'in', width: 17, height: 22 } });
  const appearances = (control) => control.acroField.getWidgets().map((widget) => decodePDFRawStream(
    widget.dict.lookup(name('AP'), PDFDict).lookup(name('N'), PDFRawStream)).decode());
  for (const [result, scaled] of [[first, 24], [second, 48]]) {
    assert.equal(result.status, 'ready');
    const saved = await readPDF(result.bytes);
    const adjusted = saved.getForm().getTextField('Shared reference');
    const [selected, retained] = adjusted.acroField.getWidgets();
    assert.equal(selected.getDefaultAppearance(), style(scaled));
    assert.equal(retained.getDefaultAppearance(), undefined);
    assert.equal(adjusted.acroField.getDefaultAppearance(), style(12));
    assert.equal(adjusted.getText(), 'RCL-381');
    assert.equal(saved.getForm().getTextField('Automatic reference').acroField.getWidgets()[0].getDefaultAppearance(), automatic);
    assert.deepEqual(appearances(adjusted), appearances(original.getTextField('Shared reference')));
    const inherited = saved.getForm().getTextField('Fallback reference');
    assert.equal(inherited.acroField.getWidgets()[0].getDefaultAppearance(), style(scaled * 9 / 12));
    assert.equal(inherited.acroField.getWidgets()[1].getDefaultAppearance(), undefined);
    assert.equal(inherited.acroField.getDefaultAppearance(), style(7));
    assert.equal(saved.getForm().acroForm.dict.lookup(name('DA')).decodeText(), style(9));
    assert.deepEqual(appearances(inherited), appearances(original.getTextField('Fallback reference')));
    assert.deepEqual(saved.getPage(1).getSize(), { width: 306, height: 396 });
  }
});

test('refills a shared dropdown and list using the scale of each resized placement', async () => {
  const source = await PDFDocument.create();
  const pages = [source.addPage([306, 396]), source.addPage([1224, 1584])];
  const form = source.getForm();
  const entries = [form.createDropdown('Pressure mode'), form.createOptionList('Review mode')];
  const options = ['Warm start', 'Normal mode', 'Cool down'];
  for (const [index, field] of entries.entries()) {
    field.setOptions(options);
    field.select('Warm start');
    for (const page of pages) field.addToPage(page, { x: 30, y: 267 - index * 97, width: 180, height: index ? 58 : 25 });
    field.acroField.setDefaultAppearance('/Helvetica 12 Tf');
  }
  const input = await source.save();
  const layout = { ...defaultPageSize, paper: 'letter' };
  const normal = (widget) => read(read(widget.dict, 'AP'), 'N');
  const original = (await readPDF(input)).getForm();
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    for (const [selection, sizes] of [[[1], [24, 12]], [[1, 2], [24, 6]]]) {
      const result = await resizePdfPages(input, { pages: selection, layout });
      assert.equal(result.status, 'ready');
      assert.deepEqual(result.changed, selection);
      const saved = (await readPDF(result.bytes)).getForm();
      for (const field of saved.getFields()) {
        const widgets = field.acroField.getWidgets();
        assert.deepEqual(widgets.map((widget) => normal(widget).getContents()),
          original.getField(field.getName()).acroField.getWidgets().map((widget) => normal(widget).getContents()));
        assert.deepEqual(field.getSelected(), ['Warm start']);
      }
      const reopened = await engine.open({ kind: 'bytes', bytes: result.bytes });
      try {
        const { fields } = await reopened.forms.list();
        await reopened.apply({ ops: fields.map(({ kind, ref }) => ({ type: 'forms.setValue', field: ref,
          value: kind === 'listbox' ? { selectedValues: ['Normal mode'] } : { value: 'Normal mode' } })) });
        const filled = (await readPDF(await reopened.download({ mode: 'rewrite' }))).getForm();
        for (const field of filled.getFields()) {
          assert.deepEqual(field.getOptions(), options);
          assert.deepEqual(field.getSelected(), ['Normal mode']);
          const style = field.acroField.getWidgets().map((widget) => {
            const program = new TextDecoder().decode(decodePDFRawStream(normal(widget)).decode());
            return [...new Set([...contentOperations(program)].filter(({ value }) => value === 'Tf')
              .map(({ operands }) => Number(operands[1].value)))];
          });
          assert.deepEqual(style, sizes.map((size) => [size]));
          const defaults = saved.getField(field.getName()).acroField.getWidgets();
          assert.deepEqual(defaults.map((widget) => widget.getDefaultAppearance()?.match(/(\d+) Tf/u)?.[1]),
            [String(sizes[0]), selection.length === 2 ? String(sizes[1]) : undefined]);
        }
      } finally { await reopened.close(); }
    }
  } finally { await engine.destroy(); }
});

async function freeTextPaper(annotations) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const normal = context.register(context.flateStream('q BT /Helv 12 Tf 4 15 Td (Panel witness) Tj ET Q', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 166, 28], Resources: { Font: { Helv: font.ref } },
  }));
  for (const styles of annotations) {
    const page = pdf.addPage([306, 396]);
    for (const [index, appearance] of styles.entries()) {
      const y = 50 + 45 * index;
      page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'FreeText',
        Rect: [42, y, 208, y + 28], P: page.ref, F: 4, Q: 0, Contents: PDFHexString.fromText('Panel witness'),
        DA: PDFString.of('0.1 0.3 0.6 rg /Helv 12 Tf % keep this comment'), AP: { N: normal }, ...appearance })));
    }
  }
  return pdf.save({ updateFieldAppearances: false, useObjectStreams: false });
}

const pageAnnotations = (pdf, index) => pdf.getPage(index).node.Annots().asArray().map((ref) => pdf.context.lookup(ref, PDFDict));

test('scales plain and mixed rich FreeText defaults without rewriting their stored appearances', async () => {
  const rich = '<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml" style="font-size:12.0pt;text-align:left;color:#163B5C">' +
    '<p dir="ltr">Probe &amp; 试纸 <span style="color:#8C3C24;font-weight:bold;font-size:9.5pt">smaller</span></p></body>';
  const defaults = 'font: Helvetica,sans-serif 12.0pt; text-align:left; color:#163B5C';
  const nativeRich = { DS: PDFString.of(defaults), RC: PDFHexString.fromText(rich) };
  const source = await freeTextPaper([[{}, nativeRich], [nativeRich]]);
  const original = await readPDF(source);
  const result = await resizePdfPages(source, { pages: [1], layout: { ...defaultPageSize, paper: 'letter' } });
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.changed, [1]);
  const output = await readPDF(result.bytes);
  const before = pageAnnotations(original, 0);
  const [plain, styled] = pageAnnotations(output, 0);
  const normal = (dict) => read(read(dict, 'AP'), 'N');
  for (const [index, dict] of [plain, styled].entries()) {
    assert.equal(read(dict, 'DA').decodeText(), '0.1 0.3 0.6 rg /Helv 24 Tf % keep this comment');
    assert.deepEqual(read(dict, 'Rect').asArray().map((value) => value.asNumber()),
      read(before[index], 'Rect').asArray().map((value) => 2 * value.asNumber()));
    assert.deepEqual(normal(dict).getContents(), normal(before[index]).getContents());
    assert.equal(read(normal(dict).dict, 'BBox').toString(), read(normal(before[index]).dict, 'BBox').toString());
  }
  assert.equal(read(plain, 'DS'), undefined);
  assert.equal(read(plain, 'RC'), undefined);
  assert.equal(read(styled, 'DS').decodeText(), defaults.replace('12.0pt', '24pt'));
  const scaledRich = rich.replace('12.0pt', '24pt').replace('9.5pt', '19pt');
  assert.equal(read(styled, 'RC').decodeText(), scaledRich);
  assert.deepEqual(read(styled, 'RC').asBytes(), PDFHexString.fromText(scaledRich).asBytes());
  for (const key of ['DA', 'DS', 'RC', 'Rect']) {
    assert.equal(read(pageAnnotations(output, 1)[0], key).toString(), read(pageAnnotations(original, 1)[0], key).toString());
  }
});

test('leaves all FreeText defaults unchanged when a rich style is unsupported or unreadable', async () => {
  const style = PDFString.of('font: Helvetica,sans-serif 12.0pt; color:#163B5C');
  const root = '<body xmlns="http://www.w3.org/1999/xhtml" style="font-size:12pt">';
  const variants = [
    { DS: style, RC: PDFString.of(root + '<p>Unclosed</body>') },
    { DS: style, RC: PDFString.of(root + '<p><span style="font-size:9px">Pixels</span></p></body>') },
    { DS: PDFString.of('font: 12pt/18pt Helvetica'), RC: PDFString.of(root + '<p>Line height</p></body>') },
  ];
  const source = await freeTextPaper([variants]);
  const result = await resizePdfPages(source, { pages: [1], layout: { ...defaultPageSize, paper: 'letter' } });
  assert.equal(result.status, 'ready');
  const before = pageAnnotations(await readPDF(source), 0);
  const after = pageAnnotations(await readPDF(result.bytes), 0);
  for (const [index, dict] of after.entries()) {
    for (const key of ['DA', 'DS', 'RC']) assert.equal(read(dict, key).toString(), read(before[index], key).toString());
    assert.deepEqual(read(dict, 'Rect').asArray().map((value) => value.asNumber()),
      read(before[index], 'Rect').asArray().map((value) => 2 * value.asNumber()));
  }
});

test('reports blocked pages individually and rejects encrypted templates or signed revisions from the rewrite', async () => {
  const source = await mixedPaperPdf({ crossing: true });
  assert.equal((await inspectPageSizes(source)).pages[1].issue, 'annotation-crop');
  assert.deepEqual(await resizePdfPages(source, { pages: [1, 2], layout: defaultPageSize }),
    { status: 'page-issue', page: 2, issue: 'annotation-crop' });
  assert.equal((await resizePdfPages(source, { pages: [1], layout: defaultPageSize })).status, 'ready');
  const document = await readPDF(source);
  document.context.register(document.context.obj({ ByteRange: [0, 4, 7, 2] }));
  const signed = await document.save();
  assert.deepEqual(await inspectPageSizes(signed), { status: 'signed' });
  assert.deepEqual(await resizePdfPages(signed, { pages: [1], layout: defaultPageSize }), { status: 'signed' });
  const encrypted = await readFile(new URL('./pdf-fill-only-fixture.pdf', import.meta.url));
  assert.deepEqual(await inspectPageSizes(encrypted), { status: 'encrypted' });
});

test('scales spaced hexadecimal FreeText and widget defaults, including an empty widget override', async () => {
  const spaced = (hex) => PDFHexString.of(hex.replace(/.{7}/gu, '$& \n'));
  const ascii = (value) => spaced(Buffer.from(value).toString('hex'));
  const body = '<body xmlns="http://www.w3.org/1999/xhtml" style="font-size:12pt"><p>Été 試紙</p></body>';
  const source = await freeTextPaper([[
    { DA: ascii('/Helv 12 Tf 0 g'), DS: ascii('font-size:12pt; color:#123456'), RC: spaced(PDFHexString.fromText(body).asString()) },
  ]]);
  const pdf = await readPDF(source);
  const form = pdf.getForm();
  form.acroForm.dict.set(name('DA'), ascii('/Helvetica 9 Tf'));
  for (const [title, y, appearance] of [['Explicit', 140, ascii('/Helvetica 11 Tf')], ['Empty', 210, PDFHexString.of(' \t\r\n\f')]]) {
    const field = form.createTextField(title);
    field.addToPage(pdf.getPage(0), { x: 30, y, width: 180, height: 32 });
    field.acroField.getWidgets()[0].dict.set(name('DA'), appearance);
  }
  const bytes = await pdf.save({ updateFieldAppearances: false });
  const result = await resizePdfPages(bytes, { pages: [1], layout: { ...defaultPageSize, paper: 'letter' } });
  assert.equal(result.status, 'ready');
  const output = await readPDF(result.bytes);
  const [annotation] = pageAnnotations(output, 0);
  assert.equal(read(annotation, 'DA').decodeText(), '/Helv 24 Tf 0 g');
  assert.equal(read(annotation, 'DS').decodeText(), 'font-size:24pt; color:#123456');
  assert.equal(read(annotation, 'RC').decodeText(), body.replace('12pt', '24pt'));
  const defaults = (title) => output.getForm().getTextField(title).acroField.getWidgets()[0].getDefaultAppearance();
  assert.equal(defaults('Explicit'), '/Helvetica 22 Tf');
  assert.equal(defaults('Empty'), '/Helvetica 18 Tf');
});
