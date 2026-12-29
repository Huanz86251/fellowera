import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { vectorSource } from '../src/pdf/archive/vector.js';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { archiveGeometry, archiveWriter } from '../src/pdf/archive/archive-file.js';
import { readRaster } from '../src/pdf/stream-predictors.js';

const key = PDFName.of;
const signal = new AbortController().signal;

function sample(width, height) {
  const rgb = new Uint8Array(width * height * 3);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgb[i * 3] = rgba[i * 4] = i % 251;
    rgb[i * 3 + 1] = rgba[i * 4 + 1] = (i >> 6) % 253;
    rgb[i * 3 + 2] = rgba[i * 4 + 2] = 255 - (i % 256);
    rgba[i * 4 + 3] = 255;
  }
  const reads = [];
  const canvas = { width, height, getContext: () => ({
    getImageData(x, y, w, h) {
      assert.equal(x, 0);
      assert.equal(w, width);
      reads.push(h);
      return { data: rgba.subarray(y * width * 4, (y + h) * width * 4) };
    },
  }) };
  return { canvas, reads, rgba, rgb };
}

test('plans an outward-rounded canvas in the displayed page orientation and limits oversized pages before allocation', () => {
  const { width, height, scale, area } = archiveGeometry({ width: 625, height: 312.5 }, 200);
  assert.deepEqual([width, height], [625, 312.5]);
  assert.equal(Math.floor(area.width * scale), Math.ceil(625 * 200 / 72));
  assert.equal(Math.floor(area.height * scale), Math.ceil(312.5 * 200 / 72));
  assert.doesNotThrow(() => archiveGeometry({ width: 595.28, height: 841.89 }, 300));
  assert.throws(() => archiveGeometry({ width: 2000, height: 42 }, 300), { code: 'large' });
  assert.throws(() => archiveGeometry({ width: 1024, height: 1024 }, 300), { code: 'large' });
  assert.throws(() => archiveGeometry({ width: Infinity, height }, 150), { code: 'unsupported' });
  assert.throws(() => archiveGeometry({ width, height: 0 }, 150), { code: 'unsupported' });
  assert.throws(() => archiveGeometry({ width, height }, -1), { code: 'unsupported' });
});

test('writes PDF/A-2b identification, an embedded sRGB output intent and lossless RGB images across stripe boundaries', async () => {
  const writer = await archiveWriter();
  const first = sample(1056, 269);
  const second = sample(53, 21);
  await writer.append(first.canvas, { width: 505.75, height: 128.83 }, signal);
  await writer.append(second.canvas, { width: 25.44, height: 10.08 }, signal);
  const blob = await writer.finish(signal);
  assert.equal(blob.type, 'application/pdf');
  const pdf = await PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
  const { context, catalog } = pdf;
  assert.equal(context.trailerInfo.Info, undefined);
  assert.equal(context.trailerInfo.ID.size(), 2);
  assert.match(context.trailerInfo.ID.get(0).toString(), /^<[0-9a-f]{32}>$/i);
  assert.equal(context.trailerInfo.ID.get(1).toString(), context.trailerInfo.ID.get(0).toString());
  assert.deepEqual(catalog.keys().map(String).sort(), ['/Metadata', '/OutputIntents', '/Pages', '/Type']);
  const metadata = catalog.lookup(key('Metadata'));
  assert.equal(String(metadata.dict.get(key('Subtype'))), '/XML');
  const xmp = new TextDecoder().decode(metadata.getContents());
  assert.match(xmp, /pdfaid:part="2" pdfaid:conformance="B"/);
  const intents = catalog.lookup(key('OutputIntents'));
  assert.equal(intents.size(), 1);
  const intent = intents.lookup(0);
  assert.equal(String(intent.get(key('S'))), '/GTS_PDFA1');
  const icc = intent.lookup(key('DestOutputProfile'));
  assert.equal(icc.dict.lookup(key('N')).asNumber(), 3);
  assert.equal(createHash('sha256').update(icc.getContents()).digest('hex'),
    'af4efe28f6d311799865f325ba39184a2e978b113ca74124d60af7de22b105f4');
  assert.equal(pdf.getPageCount(), 2);
  assert.deepEqual(pdf.getPage(0).getSize(), { width: 505.75, height: 128.83 });
  assert.deepEqual(pdf.getPage(1).getSize(), { width: 25.44, height: 10.08 });
  assert(first.reads.length > 1);
  for (const [index, { canvas, rgb }] of [first, second].entries()) {
    const page = pdf.getPage(index).node;
    assert.equal(page.has(key('Annots')), false);
    const image = page.Resources().lookup(key('XObject')).lookup(key('Im'));
    assert.equal(String(image.dict.get(key('ColorSpace'))), '/DeviceRGB');
    assert.equal(String(image.dict.get(key('Filter'))), '/FlateDecode');
    const params = image.dict.lookup(key('DecodeParms'));
    assert.equal(params.get(key('Colors')).asNumber(), 3);
    assert.equal(params.get(key('Columns')).asNumber(), canvas.width);
    const decoded = await readRaster(image.getContents(), canvas.width, canvas.height, 3,
      params.get(key('Predictor')).asNumber(), true, signal);
    assert.deepEqual(decoded, rgb);
  }
});

test('rejects empty archives, unexpected transparency and cancellation without publishing a partial document', async () => {
  const writer = await archiveWriter();
  await assert.rejects(writer.finish(signal), { code: 'unsupported' });
  const { canvas, rgba } = sample(10, 10);
  rgba[3] = 0;
  const page = { width: 5, height: 5 };
  await assert.rejects(writer.append(canvas, page, signal), { code: 'unsupported' });
  await assert.rejects(writer.finish(signal), { code: 'unsupported' });
  rgba[3] = 255;
  const aborted = AbortSignal.abort();
  await assert.rejects(writer.append(canvas, page, aborted), { name: 'AbortError' });
  await writer.append(canvas, page, signal);
  await assert.rejects(writer.finish(aborted), { name: 'AbortError' });
});

test('keeps embedded font programs and text only for plain pages with matching boxes', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([bytes]), 1, signal);
  const page = source.getPage(0);
  const size = page.getSize();
  const writer = await archiveWriter(source);
  assert.equal(writer.appendVector(0, { ...size, width: size.width + 10 }), false);
  assert.equal(writer.appendVector(0, size), true);
  const blob = await writer.finish(signal);
  assert(blob.size < bytes.length * 1.5);
  const pdf = await PDFDocument.load(await blob.arrayBuffer(), { updateMetadata: false });
  assert.equal(pdf.getPageCount(), 1);
  assert.equal(pdf.catalog.has(key('Outlines')), false);
  const fonts = pdf.getPage(0).node.Resources().lookup(key('Font'));
  assert(fonts.keys().length > 0);
  for (const name of fonts.keys()) {
    const font = fonts.lookup(name);
    const descriptor = font.lookup(key('FontDescriptor'));
    const file = font.get(key('Subtype')) === key('Type1') ? 'FontFile' : 'FontFile2';
    assert(descriptor.lookup(key(file)).getContents().length > 0);
    assert(font.lookup(key('ToUnicode')).getContents().length > 0);
  }
});

test('archives selectable text with reversed page corners while rejecting offsets and real crops', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([bytes]), 1, signal);
  const page = source.getPage(0);
  const size = page.getSize();
  const { width, height } = size;
  const writer = await archiveWriter(source);
  page.node.set(key('MediaBox'), source.context.obj([width + 10, 0, 10, height]));
  page.node.set(key('CropBox'), source.context.obj([0, height, width, 0]));
  assert.equal(writer.appendVector(0, size), false);
  page.node.set(key('MediaBox'), source.context.obj([width, 0, 0, height]));
  page.node.set(key('CropBox'), source.context.obj([0, height, width - 10, 0]));
  assert.equal(writer.appendVector(0, size), false);
  page.node.set(key('CropBox'), source.context.obj([0, height, width, 0]));
  assert.equal(writer.appendVector(0, size), true);
  const output = await PDFDocument.load(await (await writer.finish(signal)).arrayBuffer());
  const copy = output.getPage(0);
  assert.deepEqual(copy.getSize(), size);
  assert.equal(contentText(pageContentStreams(copy)), contentText(pageContentStreams(page)));
});

test('falls back for annotations, external font dependencies, optional layers and parser disagreement', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([bytes]), 1, signal);
  const page = source.getPage(0);
  const writer = await archiveWriter(source);
  page.node.set(key('Annots'), source.context.obj([{ Subtype: 'Highlight' }]));
  assert.equal(writer.appendVector(0, page.getSize()), false);
  page.node.delete(key('Annots'));
  for (const name of ['Group', 'UserUnit', 'AA']) {
    page.node.set(key(name), source.context.obj([]));
    assert.equal(writer.appendVector(0, page.getSize()), false);
    page.node.delete(key(name));
  }
  const fonts = page.node.Resources().lookup(key('Font'));
  for (const name of fonts.keys()) {
    const descriptor = fonts.lookup(name).lookup(key('FontDescriptor'));
    descriptor.delete(key('FontFile'));
    descriptor.delete(key('FontFile2'));
  }
  assert.equal(writer.appendVector(0, page.getSize()), false);
  await assert.rejects(writer.finish(signal), { code: 'unsupported' });
  source.catalog.set(key('OCProperties'), source.context.obj({}));
  assert.equal(await vectorSource(new Blob([await source.save()]), 1, signal), undefined);
  assert.equal(await vectorSource(new Blob([bytes]), 2, signal), undefined);
  assert.equal(await vectorSource({ size: 40 * 1024 * 1024 }, 1, signal), undefined);
  await assert.rejects(vectorSource(new Blob([bytes]), 1, AbortSignal.abort()), { name: 'AbortError' });
});

test('keeps T1 glyph runs and escaped LibreOffice tags but rejects malformed encodings and optional layers', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([bytes]), 1, signal);
  const { context } = source;
  const page = source.getPage(0);
  const fonts = page.node.Resources().lookup(key('Font'));
  const name = fonts.keys()[0];
  const font = fonts.lookup(name);
  const tag = value => page.node.set(key('Contents'), context.register(context.flateStream(
    '/' + value + '<</MCID 0>>BDC BT ' + name + ' 10 Tf (SAMPLE) Tj ET EMC')));
  const writer = await archiveWriter(source);
  tag('Preformatted#20Text');
  for (const differences of [[255, 'A', 'B'], ['A'], [65], [65, 66, 'A'], [-1, 'A'], [65, {}]]) {
    font.set(key('Encoding'), context.obj({ Type: 'Encoding', Differences: differences }));
    assert.equal(writer.appendVector(0, page.getSize()), false);
  }
  const encoding = context.obj({ Type: 'Encoding', Differences: [65, 'A', 'B', 233, 'eacute'] });
  font.set(key('Encoding'), context.register(encoding));
  for (const value of ['OC', 'O#43', '#4F#43', 'Unterminated#2']) {
    tag(value);
    assert.equal(writer.appendVector(0, page.getSize()), false);
  }
  tag('Preformatted#20Text');
  page.node.set(key('Annots'), context.obj([]));
  assert.equal(writer.appendVector(0, page.getSize()), true);
  const pdf = await PDFDocument.load(await (await writer.finish(signal)).arrayBuffer());
  const copy = pdf.getPage(0).node.Resources().lookup(key('Font')).lookup(name);
  assert.equal(String(copy.lookup(key('Encoding'))), String(encoding));
});

test('retains archive links when the name tree and link use different PDF string spellings', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([bytes]), 1, signal);
  const { context, catalog } = source;
  const page = source.getPage(0), next = source.addPage([300, 360]);
  catalog.set(key('Names'), context.obj({ Dests: { Names: [
    PDFString.of('dock'), [next.ref, 'Fit'],
    PDFHexString.of('6d 61\t70'), { D: [page.ref, 'Fit'] },
  ] } }));
  const link = { Type: 'Annot', Subtype: 'Link', Rect: [10, 20, 90, 30] };
  const writer = await archiveWriter(source);
  page.node.set(key('Annots'), context.obj([{ ...link, Dest: PDFString.of('Dock') }]));
  assert.equal(writer.appendVector(0, page.getSize()), false);
  page.node.set(key('Annots'), context.obj([
    { ...link, Dest: PDFHexString.of('64 6f\n63 6b') },
    { ...link, Rect: [10, 40, 90, 50], A: { S: 'GoTo', D: PDFString.of('map') } },
  ]));
  assert.equal(writer.appendVector(0, page.getSize()), true);
  await writer.append(sample(10, 12).canvas, next.getSize(), signal);
  const pdf = await PDFDocument.load(await (await writer.finish(signal)).arrayBuffer());
  const annotations = pdf.getPage(0).node.Annots();
  assert.equal(annotations.lookup(0).lookup(key('Dest')).get(0), pdf.getPage(1).ref);
  assert.equal(annotations.lookup(1).lookup(key('Dest')).get(0), pdf.getPage(0).ref);
});

test('rebuilds printable web and hyperref links to the new pages without importing source actions', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([bytes]), 1, signal);
  const { context, catalog } = source;
  const page = source.getPage(0), next = source.addPage([300, 360]);
  const label = PDFString.of('section.2');
  catalog.set(key('Names'), context.obj({ Dests: { Names: [label, { D: [next.ref, 'XYZ', 20, 260, null] }] } }));
  catalog.set(key('OpenAction'), context.obj({ S: 'GoTo', D: label }));
  const web = { S: 'URI', URI: PDFString.of('https://example.org/path?x=1') };
  const local = { S: 'GoTo', D: label };
  const link = { Type: 'Annot', Subtype: 'Link', Rect: [10, 20, 90, 30], C: [0, 1, 1], Border: [0, 0, 1] };
  const writer = await archiveWriter(source);
  for (const extra of [
    { A: { S: 'Launch' } }, { A: { ...web, Next: local } }, { A: { S: 'URI', URI: PDFString.of('file:///tmp/x') } },
    { A: local, AP: {} }, { A: local, F: 2 }, { A: local, AA: {} }, { A: local, Rect: [0, 0] },
    { Dest: PDFString.of('missing') }, { Dest: [next.ref, 'XYZ', 42] },
  ]) {
    page.node.set(key('Annots'), context.obj([{ ...link, ...extra }]));
    assert.equal(writer.appendVector(0, page.getSize()), false);
  }
  page.node.set(key('Annots'), context.obj([{ ...link, A: web }, { ...link, A: local }]));
  assert.equal(writer.appendVector(0, page.getSize()), true);
  await writer.append(sample(10, 12).canvas, next.getSize(), signal);
  const pdf = await PDFDocument.load(await (await writer.finish(signal)).arrayBuffer());
  const annotations = pdf.getPage(0).node.Annots();
  assert.equal(annotations.size(), 2);
  assert.equal(annotations.lookup(0).get(key('F')).asNumber(), 4);
  assert.equal(annotations.lookup(0).lookup(key('A')).get(key('URI')).decodeText(), web.URI.decodeText());
  const destination = annotations.lookup(1).lookup(key('Dest'));
  assert.equal(destination.get(0), pdf.getPage(1).ref);
  assert.equal(String(destination), '[ ' + pdf.getPage(1).ref + ' /XYZ 20 260 null ]');
  assert.equal(pdf.catalog.has(key('OpenAction')), false);
  assert.equal(pdf.catalog.has(key('Names')), false);
});

test('preserves Office page furniture and multilingual replacement text with their drawing commands', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([bytes]), 1, signal);
  const page = source.getPage(0);
  const writer = await archiveWriter(source);
  const font = page.node.Resources().lookup(key('Font')).keys()[0];
  const line = 'BT ' + font + ' 10 Tf 72 720 Td (SAMPLE) Tj ET';
  const marks = [
    '/Artifact BMC',
    '/Artifact <</Type/Pagination\n/Subtype/Header\n>> BDC',
    '/Artifact << /Subtype /Footer /Type /Pagination >> BDC',
    '/Artifact << /Type /Pagination /Subtype /Watermark >> BDC',
    '/Artifact << /Type /Page >> BDC',
    '/Artifact << /BBox [-1.5 0 24 18] /Attached [/Top /Left] /Type /Layout >> BDC',
    '/Artifact << /Type /Background >> BDC',
    '/Span << /ActualText <FEFF0939093F> /MCID 0 >> BDC',
  ];
  const content = marks.map(tag => tag + '\n' + line + '\nEMC').join('\n');
  page.node.set(key('Contents'), source.context.register(source.context.flateStream(content)));
  assert.equal(writer.appendVector(0, page.getSize()), true);
  const pdf = await PDFDocument.load(await (await writer.finish(signal)).arrayBuffer());
  assert.equal(contentText(pageContentStreams(pdf.getPage(0))), content);
});

test('unsupported, malformed and referenced marked-content properties still require rendering', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([bytes]), 1, signal);
  const page = source.getPage(0);
  const writer = await archiveWriter(source);
  const content = contentText(pageContentStreams(page));
  for (const tag of [
    '/Artifact /SharedProperties BDC', '/Artifact << /Type 7 0 R >> BDC',
    '/Artifact << /Type /Pagination /Subtype /Header /OC /Layer >> BDC',
    '/Artifact << /Type /Page /Type /Pagination >> BDC',
    '/Artifact << /Type /Layout /Subtype /Footer >> BDC',
    '/Artifact << /Type /Pagination /Subtype /Other >> BDC',
    '/Artifact << /Type /Page /BBox [1 2 3] >> BDC',
    '/Artifact << /Type /Pagination /Attached [/Top /Left /Unknown] >> BDC',
    '/Artifact << /Type /Pagination /Attached [ /Top >> BDC',
    '/Artifact << /Type /Page >> BMC', '/Span << /Type /Pagination >> BDC',
    '/Span << /MCID 3 /MCID 4 >> BDC', '/Span << /ActualText /NotAString >> BDC',
    '/#4fC << /Type /Pagination >> BDC',
  ]) {
    page.node.set(key('Contents'), source.context.register(source.context.flateStream(tag + '\n' + content + '\nEMC')));
    assert.equal(writer.appendVector(0, page.getSize()), false, tag);
  }
  await assert.rejects(writer.finish(signal), { code: 'unsupported' });
});

test('keeps a wrapped web address in the vector archive and still checks the decoded URI', async () => {
  const input = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const source = await vectorSource(new Blob([input]), 1, signal);
  const page = source.getPage(0);
  const writer = await archiveWriter(source);
  const append = (url) => {
    const URI = PDFHexString.of(Buffer.from(url).toString('hex').replace(/.{9}/gu, '$&\n '));
    page.node.set(key('Annots'), source.context.obj([{ Type: 'Annot', Subtype: 'Link', Rect: [5, 20, 76, 30],
      A: { S: 'URI', URI } }]));
    return writer.appendVector(0, page.getSize());
  };
  assert.equal(append('file:///local/notes'), false);
  assert.equal(append('https://example.org/cover sheet'), false);
  const url = 'https://example.org/cover%20sheet?q=42#notes';
  assert.equal(append(url), true);
  const pdf = await PDFDocument.load(await (await writer.finish(signal)).arrayBuffer());
  assert.equal(pdf.getPage(0).node.Annots().lookup(0).lookup(key('A')).lookup(key('URI')).decodeText(), url);
});

test('retains searchable text inside a saved graphics wrapper only when the wrapper does nothing else', async () => {
  const bytes = await readFile(new URL('../public/latex/sample.pdf', import.meta.url));
  const input = await PDFDocument.load(bytes, { updateMetadata: false });
  const { context } = input;
  const page = input.getPage(0);
  const link = context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [8, 20, 61, 30],
    A: { S: 'URI', URI: PDFString.of('https://example.org/notes') } });
  const original = contentText(pageContentStreams(page));
  page.node.addAnnot(context.register(link));
  const saved = await input.save();
  const source = await vectorSource(new Blob([saved]), 1, signal);
  const edited = source.getPage(0);
  const geometry = edited.getSize();
  const writer = await archiveWriter(source);
  const objects = edited.node.Resources().lookup(key('XObject'));
  objects.set(key('Extra'), source.context.obj({}));
  assert.equal(writer.appendVector(0, geometry), false);
  objects.delete(key('Extra'));
  const streams = edited.node.Contents();
  const first = streams.get(0), last = streams.get(2);
  for (const [index, commands] of [[0, 'q\n1 0 0 1 1 0 cm\n'], [2, '0 0 4 4 re f\nQ\n'], [2, 'q\n']]) {
    streams.set(index, source.context.register(source.context.flateStream(commands)));
    assert.equal(writer.appendVector(0, geometry), false);
    streams.set(index, index === 0 ? first : last);
  }
  assert.equal(writer.appendVector(0, geometry), true);
  const result = await PDFDocument.load(await (await writer.finish(signal)).arrayBuffer());
  assert.equal(contentText(pageContentStreams(result.getPage(0))), original);
  assert.equal(result.getPage(0).node.Annots().size(), 1);
});
