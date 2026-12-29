import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { contentText } from '../src/pdf/content-stream.js';
import { loadScriptFonts, pdfFontPlan, unsupportedPdfGlyphs } from '../src/pdf/pdf-script-fonts.js';
import { wrapPdfText } from '../src/pdf/pdf-text-layout.js';
import { prepareRunningLabelFile, inspectRunningLabelFile } from '../src/pdf/running-label-file.js';
import { defaultRunningLabels } from '../src/pdf/running-labels.js';
import { prepareWatermarks } from '../src/pdf/watermark-file.js';
import { defaultWatermark } from '../src/pdf/watermark.js';

const name = PDFName.of;
const base = 'https://local.example/';
function localFonts(context) {
  const requests = [];
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.origin + '/', base);
    assert.match(url.pathname, /^\/engines\/pdf-edit\/Noto[a-zA-Z0-9-]+\.(otf|ttf)$/u);
    requests.push(url.pathname);
    return new Response(await readFile('public' + url.pathname));
  });
  return requests;
}

test('checks coverage locally, including decomposed input, and wraps on grapheme boundaries', () => {
  const matrix = ['收入 辦公室 売上 매출', 'الإيرادات درآمد آمدنی ההכנסות', 'राजस्व রাজস্ব வருவாய் ආදායම รายได้ ចំណូល ဝင်ငွေ',
    'cafe\u0301 A\u030a n\u0303 — Vie\u0323\u0302t', 'выручка Ґанок ї Є έσοδα შემოსავალი Ռոբերտ አማርኛ',
    'İstanbul Zażółć Příliš Țară Straße œ ✅ 🚀 € ₹ ½ √ ①'];
  for (const value of matrix) assert.deepEqual(unsupportedPdfGlyphs(value), []);
  assert.deepEqual(pdfFontPlan('Simple text').files, []);
  assert.deepEqual(pdfFontPlan('Cafe\u0301').files, []);
  assert.deepEqual(pdfFontPlan('Cafe\u0301', { includeSource: true }).files, ['NotoSans-Regular.ttf']);
  assert.deepEqual(pdfFontPlan('\ufa70', { includeSource: true }), pdfFontPlan('並'));
  assert.deepEqual(pdfFontPlan('Cafe\u0301\u{10ffff}', { includeSource: true }).missing, ['\u{10ffff}']);
  assert.deepEqual(pdfFontPlan('Łódź έσοδα Ґанок ₹').files, ['NotoSans-Regular.ttf']);
  assert.deepEqual(pdfFontPlan('收入').files, ['NotoSansCJKsc-Regular.otf']);
  assert.deepEqual(unsupportedPdfGlyphs('ไทย \u{10ffff} \u{10ffff}'), ['\u{10ffff}']);
  assert.deepEqual(wrapPdfText('a\u0301 hello', 6, (text) => [...text].length), ['a\u0301', 'hello']);
  assert.deepEqual(wrapPdfText('a\u0301👩‍🔬x', 1, (text) => [...text].length), ['a\u0301', '👩‍🔬', 'x']);
});

test('shapes contextual glyphs and preserves their source text in selectable headers and decorative watermarks', async (context) => {
  const requests = localFonts(context);
  const signal = new AbortController().signal;
  const sample = 'الإيرادات لا | राजस्व क्ष र्य | Łódź | ✅ 🚀';
  const { missing, layout } = await loadScriptFonts([sample], signal, base);
  assert.deepEqual(missing, []);
  assert.equal(layout('لا').glyphs.length, 1);
  assert.equal(layout('क्ष').glyphs.length, 1);
  assert.equal(layout('لا').glyphs[0].original, 'لا');
  const marked = layout('قّ').glyphs;
  assert.equal(marked.find(item => item.xAdvance)?.original, 'ق');
  assert.ok(marked.every(item => item.original));
  assert.equal(layout('क्ष').glyphs[0].original, 'क्ष');
  assert.ok(layout(sample).glyphs.every(({ glyph, x, y }) => glyph.id > 0 && Number.isFinite(x + y)));
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]);
  const bytes = await pdf.save();
  const file = new Blob([bytes]);
  const settings = { ...defaultRunningLabels, slots: [sample, '', '', '', 'صفحة {page}', ''] };
  const headers = await prepareRunningLabelFile({ file, settings, selected: [1], signal, base });
  assert.equal(headers.status, 'ready');
  const result = await PDFDocument.load(headers.bytes);
  const forms = result.getPage(0).node.Resources().lookup(name('XObject'));
  const form = forms.lookup(forms.keys()[0]);
  const operators = contentText([form]);
  assert.match(operators, /\/ActualText <FEFF/u);
  assert.match(operators, /\/ScriptFont\d+ [\d.]+ Tf/u);
  assert.ok(form.dict.lookup(name('Resources')).lookup(name('Font')).keys().length >= 4);
  assert.deepEqual((await inspectRunningLabelFile(new Blob([headers.bytes]))).labeled, [1]);
  const removed = await prepareRunningLabelFile({ file: new Blob([headers.bytes]), remove: true, selected: [1], signal, base });
  assert.equal(removed.status, 'ready');
  const watermark = await prepareWatermarks(bytes, { selected: [1], settings: { ...defaultWatermark, text: sample }, signal, base });
  assert.equal(watermark.status, 'ready');
  const stamped = (await PDFDocument.load(watermark.bytes)).getPage(0).node.Resources().lookup(name('XObject'));
  const paths = contentText([stamped.lookup(stamped.keys()[0])]);
  assert.match(paths, /\sc\n/u);
  assert.doesNotMatch(paths, /\b(?:Tj|TJ|NaN)\b/u);
  assert.ok(!requests.some((url) => url.includes('CJK')));
});

test('keeps the logical RTL annotation and original glyphs when labelling a right-to-left paint run', async () => {
  const { markFreeTextReading } = await import('../src/pdf/edit/free-text-reading.js');
  const { PDFHexString } = await import('pdf-lib');
  const pdf = await PDFDocument.create();
  const logical = 'سعر';
  const operands = '0 0 Td\n<03D3000C0435> Tj';
  const appearance = pdf.context.register(pdf.context.flateStream(
    '/Span <</ActualText ' + PDFHexString.fromText(logical) + '>> BDC\n' + operands + '\nEMC',
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 15] }));
  const ref = pdf.context.register(pdf.context.obj({ Subtype: 'FreeText', Contents: PDFHexString.fromText(logical),
    Rect: [5, 5, 45, 20], AP: { N: appearance } }));
  pdf.addPage().node.addAnnot(ref);
  const bytes = await pdf.save();
  const signal = new AbortController().signal;
  assert.equal(await markFreeTextReading(bytes, new Map([[ref.objectNumber, 'other']]), signal), bytes);
  const output = await markFreeTextReading(bytes, new Map([[ref.objectNumber, logical]]), signal);
  const { context } = await PDFDocument.load(output);
  assert.equal(context.lookup(ref).get(name('Contents')).decodeText(), logical);
  const text = contentText([context.lookup(appearance)]);
  assert.ok(text.includes('/ReversedChars BMC') && text.includes(operands));
  assert.ok(text.includes('/Alt ' + PDFHexString.fromText(logical)));
});

test('a replacement keeps a Tamil line and its shaping offsets in one marked text object', async (context) => {
  localFonts(context);
  const text = 'வெள்ளிக்கிழமை மீண்டும் திறக்கப்படும்.';
  const signal = new AbortController().signal;
  const pdf = await PDFDocument.create();
  const layout = await loadScriptFonts([text], signal, base);
  const face = await layout.embed(pdf, signal);
  const operators = face.operators(text, { x: 57, y: 685, size: 15, preferGlyphText: true });
  const body = operators.join('\n');
  assert.equal(body.match(/\/ActualText/g)?.length, 1);
  assert.equal(body.match(/\bBT\b/g)?.length, 1);
  assert.equal(body.match(/\bTJ\b/g)?.length, 1);
  assert.equal(body.match(/\bEMC\b/g)?.length, 1);
});
