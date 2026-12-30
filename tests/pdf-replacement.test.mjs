import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import initialize from '@embedpdf/engine-runtime-wasm32';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { embedPdfSubset } from '../src/pdf/font.js';
import { pdfTextAdvance } from '../src/pdf/layer-text.js';
import { buildBatchReplacement } from '../src/pdf/edit/batch-replacement-file.js';
import { inNativeDocument, nativeGlyphs, nativeTextStyle } from '../src/pdf/edit/native-text-edit.js';
import { buildReplacement, replacementFonts } from '../src/pdf/edit/replacement-file.js';
import { reviewReplacementTags } from '../src/pdf/edit/tagged-text.js';
import { cjkPdf } from './pdf-fixture.mjs';
import { firstSourceLine, originalParagraphPdf, originalTextPdf, secondSourceLine } from './pdf-replacement-fixture.mjs';
import { fixtureReadingTags, permitWithWrappedTags, taggedPagesPdf, taggedParagraphLines } from './pdf-tagged-pages-fixture.mjs';

let runtime;
test.before(async () => {
  runtime = await initialize({ thisProgram: 'strata-pdf-verification' });
  runtime._FPDF_InitLibrary();
  runtime._EPDF_InitThread();
});
test.after(() => { runtime?._EPDF_ShutdownThread(); runtime?._FPDF_DestroyLibrary(); });

function firstWords(bytes, phrase = 'North intake') {
  const input = runtime._malloc(bytes.length);
  runtime.HEAPU8.set(bytes, input);
  const doc = runtime._FPDF_LoadMemDocument64(input, bytes.length, 0);
  const page = runtime._FPDF_LoadPage(doc, 0);
  const pageText = runtime._FPDFText_LoadPage(page);
  const scratch = runtime._malloc(32);
  try {
    const charCount = runtime._FPDFText_CountChars(pageText);
    const string = Array.from({ length: charCount }, (_, index) => String.fromCodePoint(runtime._FPDFText_GetUnicode(pageText, index))).join('');
    const count = phrase.length;
    const start = string.indexOf(phrase);
    assert.ok(start >= 0);
    assert.ok(runtime._FPDFText_GetLooseCharBox(pageText, start, scratch));
    assert.ok(runtime._FPDFText_GetLooseCharBox(pageText, start + count - 1, scratch + 16));
    const [left, top, , bottom, , , right] = runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 8);
    return { index: 0, charCount, start, count, lines: [{ quad: {
      upperLeft: { x: left, y: top }, upperRight: { x: right, y: top }, lowerLeft: { x: left, y: bottom }, lowerRight: { x: right, y: bottom },
    } }] };
  } finally {
    runtime._free(scratch);
    runtime._FPDFText_ClosePage(pageText);
    runtime._FPDF_ClosePage(page);
    runtime._FPDF_CloseDocument(doc);
    runtime._free(input);
  }
}

async function extracted(bytes) {
  const loading = getDocument({ data: bytes.slice(), disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const page = await pdf.getPage(1);
    return (await page.getTextContent()).items.map(({ str }) => str).join(' ');
  } finally { await loading.destroy(); }
}

test('protects separately painted accents without blocking a different word on the same line', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([520, 650]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const x = 82, y = 540, size = 22;
  page.drawText('Cafe    Dock Gate', { x, y, size, font });
  page.drawText('´', { x: x + font.widthOfTextAtSize('Caf', size), y, size, font });
  const bytes = await pdf.save();
  const replace = (word) => buildReplacement(runtime, bytes, {
    choice: { ...firstWords(bytes, word), protectDetachedAccents: true }, replacement: 'Pier',
  });
  await assert.rejects(() => replace('Cafe'), /The surrounding text would change/);
  const copy = await replace('Dock');
  assert.equal(copy.status, 'ready');
  const text = await extracted(copy.bytes);
  assert.match(text, /Caf[eé]/u);
  assert.match(text, /Pier\s*Gate/u);
});


test('replaces part of a text object and keeps its suffix, form and neighboring column', async () => {
  const bytes = await originalTextPdf();
  const result = await buildReplacement(runtime, bytes, { choice: firstWords(bytes), replacement: 'West gate' });
  assert.deepEqual([result.status, result.count, result.reduced], ['ready', 1, false]);
  const text = await extracted(result.bytes);
  assert.equal(result.readingOrder, true);
  assert.match(text.replace(/\s+/gu, ' '), /Service continuity notice West gate stays open through Friday\./u);
  for (const phrase of ['West gate', 'stays open', 'Adjacent item', 'Permit code A17 remains valid.']) assert.ok(text.includes(phrase));
  assert.ok(!text.includes('North intake'));
  const pdf = await PDFDocument.load(result.bytes);
  assert.equal(pdf.getForm().getTextField('Filed by').getText(), 'Desk A');
  assert.equal(pdf.getPage(0).node.Annots().size(), 2);
});

test('writes a fully replaced run before the following original headings', async () => {
  const bytes = await originalTextPdf();
  const result = await buildReplacement(runtime, bytes, { choice: firstWords(bytes, secondSourceLine), replacement: 'Permit A26 is ready.' });
  assert.equal(result.readingOrder, true);
  assert.match(await extracted(result.bytes), /Friday\.\s+Permit A26 is ready\.\s+Next line stays intact\./u);
});

test('keeps a verified visual edit when the native position cannot be marked', async () => {
  const bytes = await originalTextPdf();
  const engine = Object.create(runtime);
  engine._FPDFPageObj_AddMark = () => 0;
  const result = await buildReplacement(engine, bytes, { choice: firstWords(bytes), replacement: 'West gate' });
  assert.equal(result.status, 'ready');
  assert.equal(result.readingOrder, false);
  const text = await extracted(result.bytes);
  assert.match(text, /stays open[\s\S]*West gate/u);
  assert.doesNotMatch(text, /North intake/u);
});

test('keeps literal suffix spaces in the original run without adding a separator to unspaced text', async () => {
  for (const [family, size, spaces] of [
    [StandardFonts.Helvetica, 18, 1], [StandardFonts.Helvetica, 11.5, 2],
    [StandardFonts.TimesRoman, 24, 3], [StandardFonts.Courier, 18, 0],
  ]) {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const font = await pdf.embedFont(family);
    const separator = ' '.repeat(spaces);
    const prefix = 'Row B /' + separator;
    const suffix = separator + '/ keep blue.';
    page.drawText(prefix + 'QuarryMark' + suffix, { x: 54, y: 399, size, font });
    const bytes = await pdf.save();
    const result = await buildReplacement(runtime, bytes, { choice: firstWords(bytes, 'QuarryMark'), replacement: 'AsterNote' });
    assert.equal(result.readingOrder, true);
    const changed = (await PDFDocument.load(result.bytes)).getPage(0);
    // Readers infer spaces from advances. Check the literal text operands independently.
    const stream = contentText(pageContentStreams(changed));
    const runs = Array.from(stream.matchAll(/<([0-9a-f]+)>/giu), ([, hex]) => Buffer.from(hex, 'hex').toString('ascii'));
    assert.deepEqual(runs, [prefix, 'AsterNote', suffix], family + ' ' + size);
  }
});

async function punctuationSample(family, size, before, after, word = 'QuarryMark') {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([1300, 600]);
  const font = await pdf.embedFont(family);
  page.drawText('Row B ' + before + word + after + ' keep blue.', { x: 54, y: 399, size, font });
  return pdf.save();
}

async function checkPunctuation(family, size, before, after, word, replacement) {
  const bytes = await punctuationSample(family, size, before, after, word);
  const result = await buildReplacement(runtime, bytes, { choice: firstWords(bytes, word), replacement });
  assert.equal(result.readingOrder, true);
  const changed = (await PDFDocument.load(result.bytes)).getPage(0);
  const stream = contentText(pageContentStreams(changed));
  const runs = Array.from(stream.matchAll(/<([0-9a-f]+)>/giu), ([, hex]) => Buffer.from(hex, 'hex').toString('ascii'));
  assert.deepEqual(runs, ['Row B ' + before, replacement, after + ' keep blue.'], family + ' ' + size + ' ' + word);
}

test('preserves both slashes, paired punctuation and a seven point rounding boundary', async () => {
  const cases = [[StandardFonts.Helvetica, 7, '/ ', ' /'], [StandardFonts.TimesRoman, 10.5, '(', '):'],
    [StandardFonts.Helvetica, 18, '[', ']'], [StandardFonts.Helvetica, 18, ',', ';']];
  for (const family of [StandardFonts.Helvetica, StandardFonts.TimesRoman]) {
    for (const size of [7, 11.5, 18, 24, 43.5]) cases.push([family, size, '/', '/']);
  }
  for (const [family, size, before, after] of cases) {
    await checkPunctuation(family, size, before, after, 'QuarryMark', 'AsterNote');
  }
});

test('protects overhanging italic ink without cutting a narrow first or last letter', async () => {
  for (const size of [7, 18, 43.5]) {
    await checkPunctuation(StandardFonts.HelveticaOblique, size, '/', '/', 'QuarryMark', 'Ray');
    await checkPunctuation(StandardFonts.HelveticaOblique, size, '/', '/', 'i', 'l');
    await checkPunctuation(StandardFonts.TimesRomanItalic, size, '(', '):', 'fjord', 'Ray');
    await checkPunctuation(StandardFonts.TimesRomanItalic, size, '/', '/', 'lithium', 'tin');
    await checkPunctuation(StandardFonts.Helvetica, size, '(', ')', 'lithium', 'tin');
  }
});

test('keeps relative advances for a word after an ambiguous unembedded italic @', async () => {
  for (const size of [7, 18, 43.5]) {
    for (const word of ['QuarryMark', 'i', 'lithium', 'fjord']) {
      await checkPunctuation(StandardFonts.HelveticaOblique, size, '@', '@', word, word === 'i' ? 'l' : 'Ray');
    }
  }
  await checkPunctuation(StandardFonts.HelveticaOblique, 18, '@', '@', 'QuarryMark', 'AV');
  const bytes = await punctuationSample(StandardFonts.HelveticaOblique, 18, '@@', '@');
  const result = await buildReplacement(runtime, bytes, { choice: firstWords(bytes, 'QuarryMark'), replacement: 'Ray' });
  const changed = (await PDFDocument.load(result.bytes)).getPage(0);
  const stream = contentText(pageContentStreams(changed));
  const fonts = changed.node.Resources().lookup(PDFName.of('Font'));
  const font = fonts.lookup(fonts.keys()[0]);
  assert.equal(font.lookup(PDFName.of('BaseFont')), PDFName.of('Helvetica-Oblique'));
  assert.equal(font.has(PDFName.of('Widths')), false);
  // One relative TJ lets each reader advance past the prefix with its own font metrics.
  const match = stream.match(/\[\s*<526F772042204040>\s*<526179>\s*(-?\d+)\s*<40[0-9a-f]+>\s*\] TJ/iu);
  assert.ok(match);
  assert.equal(722 + 556 + 500 - Number(match[1]), 5278);
});

test('replaces a previously shortened word without turning a TJ adjustment into a source space', async () => {
  for (const [size, next] of [[7, 'Ax'], [18, 'Bay'], [43.5, 'Ax']]) {
    let bytes = await punctuationSample(StandardFonts.HelveticaOblique, size, '@', '@');
    for (const [old, replacement, delta] of [['QuarryMark', 'Ray', 3500], ['Ray', next, next === 'Ax' ? 4111 : 3555], [next, 'i', 5056]]) {
      const result = await buildReplacement(runtime, bytes, { choice: firstWords(bytes, old), replacement });
      assert.equal(result.readingOrder, true);
      const page = (await PDFDocument.load(result.bytes)).getPage(0);
      const stream = contentText(pageContentStreams(page));
      const expected = ['Row B @', replacement, '@ keep blue.'].map((value) => '<' + Buffer.from(value).toString('hex').toUpperCase() + '>');
      assert.ok(stream.includes(expected[0] + ' ' + expected[1] + ' -' + delta + ' ' + expected[2]), stream);
      bytes = result.bytes;
    }
  }
});

test('does not infer a missing relative displacement for a different word or a literal space', async () => {
  const bytes = await punctuationSample(StandardFonts.HelveticaOblique, 18, '@', '@');
  const first = await buildReplacement(runtime, bytes, { choice: firstWords(bytes, 'QuarryMark'), replacement: 'Ray' });
  const blocked = (input, word) => assert.rejects(
    buildReplacement(runtime, input, { choice: firstWords(input, word), replacement: 'Ax' }), /surrounding text changed after saving/u);
  await blocked(first.bytes, 'keep');
  const pdf = await PDFDocument.load(first.bytes);
  const page = pdf.getPage(0);
  const stream = contentText(pageContentStreams(page));
  for (const other of [stream.replace('-3500 <40', '-3500 <2040'), stream.replace('> <526179>', '526179>')]) {
    assert.notEqual(other, stream);
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(other)));
    await blocked(await pdf.save(), 'Ray');
  }
});

test('does not bypass origin checks for ambiguous replacement glyphs or a changed font size', async () => {
  const bytes = await punctuationSample(StandardFonts.HelveticaOblique, 18, '@', '@');
  const choice = firstWords(bytes, 'QuarryMark');
  for (const replacement of ['@', 'QuarryHouse']) {
    await assert.rejects(buildReplacement(runtime, bytes, { choice, replacement }), /surrounding text changed after saving/u);
  }
});

test('rejects a lost, substituted or displaced slash when checking the cleared page', async () => {
  const bytes = await punctuationSample(StandardFonts.Helvetica, 18, '/', '/');
  const choice = firstWords(bytes, 'QuarryMark');
  for (const change of ['lost', 'substituted', 'moved']) {
    const engine = Object.create(runtime);
    let cleared = false;
    engine._EPDFText_RedactInQuads = (...args) => {
      const result = runtime._EPDFText_RedactInQuads(...args);
      cleared = true;
      return result;
    };
    engine._FPDFText_GetUnicode = (text, index) => {
      const code = runtime._FPDFText_GetUnicode(text, index);
      if (!cleared || code !== 47 || change === 'moved') return code;
      return change === 'lost' ? 0 : 33;
    };
    engine._FPDFText_GetCharOrigin = (text, index, x, y) => {
      const result = runtime._FPDFText_GetCharOrigin(text, index, x, y);
      if (cleared && change === 'moved' && runtime._FPDFText_GetUnicode(text, index) === 47) {
        runtime.HEAPF64[x / 8] += .004;
      }
      return result;
    };
    await assert.rejects(buildReplacement(engine, bytes, { choice, replacement: 'AsterNote' }), /surrounding text would change/u);
  }
});

test('writes a word separator when the source used only a text adjustment for that space', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.node.setFontDictionary(PDFName.of('Source'), font.ref);
  const hex = (text) => Buffer.from(text, 'ascii').toString('hex').toUpperCase();
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
    'BT 1 0 0 1 60 710 Tm /Source 14 Tf [<' + hex('Status') + '> -270 <' +
    hex('Pending') + '> -270 <' + hex('today') + '>] TJ ET')));
  const bytes = await pdf.save();
  const result = await buildReplacement(runtime, bytes, { choice: firstWords(bytes, 'Pending'), replacement: 'Ready' });
  assert.equal(result.readingOrder, true);
  const rewritten = await PDFDocument.load(result.bytes);
  assert.ok(contentText(pageContentStreams(rewritten.getPage(0))).includes('<' + hex('Ready ') + '> Tj'));
});

test('writes the requested font and size to one repeated amount without moving nearby text', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.TimesRoman);
  const page = pdf.addPage([540, 580]);
  page.setCropBox(24, 37, 490, 500);
  page.drawText('January record: 14.2%', { x: 68, y: 320, font, size: 18 });
  page.drawText('Control record: 14.2%', { x: 68, y: 212, font, size: 18 });
  page.drawLine({ start: { x: 260, y: 306 }, end: { x: 260, y: 364 }, thickness: .6 });
  const bytes = await pdf.save();
  const old = '14.2%';
  const choice = { ...firstWords(bytes, old), old, verifyQuote: true, keepStyle: true,
    formatStyle: { family: 'sans', weight: 'bold', shape: 'italic', size: 21 } };
  const { upperLeft, lowerRight } = choice.lines[0].quad;
  choice.lines[0].screen = { x: upperLeft.x - 24, y: 537 - upperLeft.y,
    width: lowerRight.x - upperLeft.x, height: upperLeft.y - lowerRight.y };
  const proof = await buildReplacement(runtime, bytes, { choice, replacement: old });
  assert.equal(proof.status, 'ready');
  assert.equal(proof.readingOrder, true);
  assert.deepEqual(proof.formatting.before, { font: 'Times-Roman', size: 18 });
  assert.deepEqual(proof.formatting.after, { font: 'Helvetica-BoldOblique', size: 21 });
  assert.equal((await extracted(proof.bytes)).replace(/\s+/gu, ' '), (await extracted(bytes)).replace(/\s+/gu, ' '));

  const copy = await PDFDocument.load(proof.bytes);
  const outputPage = copy.getPage(0);
  assert.deepEqual(outputPage.getCropBox(), page.getCropBox());
  const resources = outputPage.node.Resources();
  const fonts = resources.lookup(PDFName.of('Font'));
  const editFont = fonts.entries().find(([resource]) => resource.toString().startsWith('/EditFont'));
  assert.ok(editFont);
  assert.equal(copy.context.lookup(editFont[1]).get(PDFName.of('BaseFont')).toString(), '/Helvetica-BoldOblique');
  assert.ok(contentText(pageContentStreams(outputPage)).includes(editFont[0].toString() + ' 21 Tf'));
  await assert.rejects(() => buildReplacement(runtime, bytes, {
    choice: { ...choice, formatStyle: { ...choice.formatStyle, size: 48 } }, replacement: old,
  }), /overlap nearby page content/);
  await assert.rejects(() => buildReplacement(runtime, bytes, {
    choice: { ...choice, formatStyle: { size: 18 } }, replacement: old,
  }), /already has this font and point size/);
});

test('changes the fill of a whole object or just one word, preserving the rest of the line', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([500, 400]);
  page.drawText('Status label', { x: 40, y: 300, size: 18 });
  page.drawText('Status label', { x: 40, y: 230, size: 18 });
  const bytes = await pdf.save();
  function change(old, formatStyle, data = bytes) {
    const choice = { ...firstWords(data, old), old, formatStyle, verifyQuote: true, keepStyle: true };
    choice.lines[0].screen = { x: 40, y: 82, width: 120, height: 22 };
    return buildReplacement(runtime, data, { choice, replacement: old });
  }
  const read = (data) => inNativeDocument(runtime, data, 0, (_, sheet) => {
    const colors = [];
    const { position } = nativeGlyphs(runtime, sheet, (point, text, scratch) => {
      colors.push(nativeTextStyle(runtime, text, point.index, scratch).color.map(n => Math.round(n * 255)));
    });
    return { colors, origins: position.map(g => g.key) };
  });
  const whole = await change('Status label', { color: '#F02219' });
  assert.equal(whole.formatting.before.color, '#000000');
  assert.equal(whole.formatting.after.color, '#f02219');
  const { origins, colors } = read(whole.bytes);
  assert.deepEqual(origins, read(bytes).origins);
  assert.deepEqual(colors, [...Array(11).fill([240, 34, 25]), ...Array(11).fill([0, 0, 0])]);
  const partial = await change('Status', { color: '#1556c0' }, whole.bytes);
  assert.equal(partial.formatting.before.color, '#f02219');
  assert.equal(partial.formatting.after.color, '#1556c0');
  assert.deepEqual(read(partial.bytes).colors,
    [...Array(6).fill([21, 86, 192]), ...Array(5).fill([240, 34, 25]), ...Array(11).fill([0, 0, 0])]);
  const combined = await change('label', { color: '#ff0000', weight: 'bold', size: 20 });
  assert.deepEqual(combined.formatting.after, { font: 'Helvetica-Bold', size: 20, color: '#ff0000' });
  assert.deepEqual(read(combined.bytes).colors.slice(6, 11), Array(5).fill([255, 0, 0]));
  await assert.rejects(change('Status', { color: '#000000' }), /Unchanged/);
  await assert.rejects(change('Status', { color: '#00000000' }), /could not verify/);
});

test('only opts into fixed advances for valid uniform Chinese UCS-2 operands', async () => {
  const { context } = await PDFDocument.create();
  function measure(raw, widths = {}, encoding = 'UniGB-UCS2-H', allowUniformUcs2 = true) {
    const font = context.obj({ Subtype: 'Type0', Encoding: encoding,
      DescendantFonts: [{ Subtype: 'CIDFontType0', ...widths }] });
    return pdfTextAdvance(raw, [{ value: '', at: 0, end: raw.length }], {
      font, size: 18, charSpace: 0, wordSpace: 0, allowUniformUcs2,
    });
  }
  const two = '<7EA253F6>';
  assert.equal(measure(two), 2000);
  assert.equal(measure(two, { DW: 900 }), 1800);
  assert.equal(measure(two, {}, 'UniGB-UCS2-H', false), undefined);
  assert.equal(measure(two, {}, 'UniGB-UCS2-V'), undefined);
  assert.equal(measure(two, {}, 'UniGB-UTF16-H'), undefined);
  assert.equal(measure(two, { W: [3, 7, 500] }), undefined);
  assert.equal(measure(two, { DW: 'Invalid' }), undefined);
  assert.equal(measure(two, { DW: 0 }), undefined);
  assert.equal(measure('<7EA253>'), undefined);
  assert.equal(measure('<D840DC00>'), undefined);
});

test('keeps a lone Song neighbour in the original run for uniform Chinese text', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => new Response(await readFile(new URL('../public' + url.pathname, import.meta.url))));
  const input = await cjkPdf('溪桥石岸蓝舟');
  const choice = { ...firstWords(input, '桥石岸蓝'), old: '桥石岸蓝', id: '0' };
  const base = 'https://strata.test/';
  for (const [replacement, batch] of [['北林', false], ['北林红叶', false], ['北林', true]]) {
    const result = batch ? await buildBatchReplacement(runtime, input, { groups: [{ index: 0, choices: [choice] }], replacement, base }) :
      await buildReplacement(runtime, input, { choice, replacement, base });
    assert.equal(result.status, 'ready');
    assert.equal(result.readingOrder, true);
    assert.equal(result.typefaces, undefined);
    const copy = await PDFDocument.load(result.bytes);
    const body = contentText(pageContentStreams(copy.getPage(0)));
    assert.match(body, replacement === '北林' ? /<6eaa> <53176797> -2000 <821f>/iu : /<6eaa> <531767977ea253f6> <821f>/iu);
    const tail = firstWords(result.bytes, '舟');
    assert.equal(tail.lines[0].quad.upperLeft.x, 114);
    assert.equal(firstWords(result.bytes, '溪' + replacement).lines[0].quad.upperLeft.x, 24);
    assert.equal(copy.getForm().getTextField('Project name').getText(), 'Old value');
    assert.ok(!copy.context.enumerateIndirectObjects().some(([, entry]) =>
      String(entry.get?.(PDFName.of('BaseFont'))).includes('FellowEraTemplateSong')));
  }
  await assert.rejects(buildReplacement(runtime, input, { choice, replacement: '蓝齉', base }), /surrounding text changed/);
  await assert.rejects(buildReplacement(runtime, input, { choice, replacement: '北林红叶湖西桥', base }), /does not fit/);
});

async function songWithWidths(widths, text = '溪北林舟') {
  const pdf = await PDFDocument.load(await cjkPdf(text));
  const page = pdf.getPage(0);
  const font = page.node.Resources().lookup(PDFName.of('Font')).lookup(PDFName.of('TextCJK'));
  const descendant = font.lookup(PDFName.of('DescendantFonts')).lookup(0);
  descendant.set(PDFName.of('W'), pdf.context.obj(widths));
  page.drawText('Line after the Han run.', { x: 24, y: 282, size: 12 });
  return pdf.save({ updateFieldAppearances: false });
}

test('keeps Han text before the following line when only ASCII CIDs have explicit widths', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => new Response(await readFile(new URL('../public' + url.pathname, import.meta.url))));
  const widths = [1, [207, 270, 342], 4, 26, 462, 81, Array(15).fill(510)];
  const bytes = await songWithWidths(widths);
  const choice = { ...firstWords(bytes, '北林'), old: '北林', id: '0' };
  const base = 'https://strata.test/';
  for (const replacement of ['西江', '松']) {
    const result = replacement === '松'
      ? await buildBatchReplacement(runtime, bytes, { groups: [{ index: 0, choices: [choice] }], replacement, base })
      : await buildReplacement(runtime, bytes, { choice, replacement, base });
    assert.equal(result.status, 'ready');
    assert.equal(result.readingOrder, true);
    assert.equal(result.typefaces, undefined);
    const pdf = await PDFDocument.load(result.bytes);
    const content = contentText(pageContentStreams(pdf.getPage(0)));
    assert.match(content, replacement === '松' ? /<6eaa> <677e> -1000 <821f>/iu : /<6eaa> <897f6c5f> <821f>/iu);
    if (replacement === '西江') firstWords(result.bytes, '溪西江舟');
    for (const word of ['溪', '舟', 'Line after the Han run.']) {
      assert.deepEqual(firstWords(result.bytes, word).lines, firstWords(bytes, word).lines);
    }
    assert.equal(pdf.getForm().getTextField('Project name').getText(), 'Old value');
  }
});

test('declines Song reordering for ambiguous CID widths, mixed operands and missing Song glyphs', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => new Response(await readFile(new URL('../public' + url.pathname, import.meta.url))));
  for (const [widths, text, replacement = '西江'] of [
    [[1, 96, 450]], [[95, [560, 560]]], [[1, 4, 310, 4, 8, 510]], [[2174, [650]]],
    [[1, 95, 500], '溪北林舟', '蓝齉'],
  ]) {
    const bytes = await songWithWidths(widths, text);
    const proof = await buildReplacement(runtime, bytes, {
      choice: firstWords(bytes, '北林'), replacement, base: 'https://strata.test/',
    });
    assert.equal(proof.readingOrder, false);
    assert.ok(proof.typefaces?.length);
  }
  const mixed = await songWithWidths([1, 95, 500], 'A北林舟');
  await assert.rejects(buildReplacement(runtime, mixed, {
    choice: firstWords(mixed, '北林'), replacement: '西江', base: 'https://strata.test/',
  }), /surrounding text would change/);
});

test('reuses only a proven TJ adjustment when editing a shortened Song word again', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => new Response(await readFile(new URL('../public' + url.pathname, import.meta.url))));
  const base = 'https://strata.test/';
  const source = await cjkPdf('溪桥石岸蓝舟');
  const { bytes } = await buildReplacement(runtime, source, { choice: firstWords(source, '桥石岸蓝'), replacement: '北林', base });
  const choice = { ...firstWords(bytes, '北林'), id: '0', old: '北林' };
  const contents = (pdf) => contentText(pageContentStreams(pdf.getPage(0)));
  const single = await buildReplacement(runtime, bytes, { choice, replacement: '西江', base });
  const batch = await buildBatchReplacement(runtime, bytes, { groups: [{ index: 0, choices: [choice] }], replacement: '松', base });
  for (const result of [single, batch]) {
    assert.equal(result.status, 'ready');
    assert.equal(result.readingOrder, true);
    assert.equal(firstWords(result.bytes, '溪').lines[0].quad.upperLeft.x, 24);
    assert.equal(firstWords(result.bytes, '舟').lines[0].quad.upperLeft.x, 114);
  }
  assert.match(contents(await PDFDocument.load(single.bytes)), /<6eaa> <897f6c5f> -2000 <821f>/iu);
  assert.match(contents(await PDFDocument.load(batch.bytes)), /<6eaa> <677e> -3000 <821f>/iu);

  async function editVariant(operand) {
    const doc = await PDFDocument.load(bytes);
    const modified = contents(doc).replace('-2000 <821F>', operand);
    assert.notEqual(modified, contents(doc));
    doc.getPage(0).node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(modified)));
    const changed = await doc.save({ updateFieldAppearances: false });
    return buildReplacement(runtime, changed, { choice: firstWords(changed, '北林'), replacement: '西江', base });
  }
  const literal = await editVariant('<0020821F>');
  assert.match(contents(await PDFDocument.load(literal.bytes)), /<6eaa> <897f6c5f> <0020821f>/iu);
  for (const operand of ['-2001 <821F>', '-1000 -1000 <821F>', '-1000 <0020821F>']) {
    await assert.rejects(editVariant(operand), /surrounding text changed/);
  }
});

test('embeds Song for covered words and names the actual substitute for mixed or rare Han text', async (t) => {
  const song = 'FellowEraTemplateSong-Regular', sans = 'NotoSansCJKsc-Regular';
  const urls = [];
  const source = await cjkPdf();
  let unavailable = false;
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url.pathname);
    if (unavailable && url.pathname.endsWith(song + '.otf')) return new Response('', { status: 404 });
    return new Response(await readFile(new URL('../public' + url.pathname, import.meta.url)));
  });
  for (const [replacement, expected, offline] of [['蓝天', song], ['龘齉', sans], ['蓝齉', sans], ['树林', sans, true]]) {
    unavailable = offline;
    urls.length = 0;
    const proof = await buildReplacement(runtime, source, {
      choice: firstWords(source, '红叶'), replacement, base: 'https://strata.test/',
    });
    assert.equal(proof.readingOrder, true);
    assert.deepEqual(proof.typefaces, [['STSong-Light', expected]]);
    assert.equal(urls.length, expected === song ? 1 : 2);
    firstWords(proof.bytes, '搜索词：' + replacement + '、湖边');
    const fonts = (await PDFDocument.load(proof.bytes)).getPage(0).node.Resources().lookup(PDFName.of('Font'));
    const used = fonts.keys().map((key) => fonts.lookup(key).lookup(PDFName.of('BaseFont')).decodeText());
    assert.equal(used.filter((name) => name.startsWith(expected)).length, 1);
    assert.ok(used.includes('STSong-Light'));
    assert.equal(used.some((name) => name.startsWith(expected === song ? sans : song)), false);
  }
});

test('does not reuse a sans fallback for a later Song match or the reverse', async (t) => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url.pathname);
    return new Response(await readFile(new URL('../public' + url.pathname, import.meta.url)));
  });
  for (const reverse of [true, false]) {
    const families = ['SimHei', 'STSong-Light', 'ABCDEF+SimSun', 'NotoSansCJKsc-Regular'];
    if (reverse) families.reverse();
    const fontFor = replacementFonts(await PDFDocument.create(), '蓝天', new AbortController().signal, 'https://strata.test/');
    for (const family of families) {
      const face = await fontFor(family);
      assert.equal(face.name, /SimSun|Song/u.test(family) ? 'FellowEraTemplateSong-Regular' : 'NotoSansCJKsc-Regular');
    }
  }
  assert.equal(urls.length, 4);
});

test('places a replacement inside a uniform Chinese UCS-2 run in extraction order', async (t) => {
  const fontBytes = await readFile(new URL('../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  t.mock.method(globalThis, 'fetch', async () => new Response(fontBytes));
  const bytes = await cjkPdf();
  const proof = await buildReplacement(runtime, bytes, {
    choice: firstWords(bytes, '红叶'), replacement: '青山', base: 'https://strata.test/',
  });
  assert.equal(proof.status, 'ready');
  assert.equal(proof.readingOrder, true);
  firstWords(proof.bytes, '搜索词：青山、湖边');
  const page = (await PDFDocument.load(proof.bytes)).getPage(0);
  assert.match(contentText(pageContentStreams(page)), /<641C7D228BCDFF1A>\s*\] TJ/i);

  const spaced = await cjkPdf('搜索词： 红叶、湖边');
  const copy = await buildReplacement(runtime, spaced, {
    choice: firstWords(spaced, '红叶'), replacement: '青山', base: 'https://strata.test/',
  });
  assert.equal(copy.readingOrder, true);
  firstWords(copy.bytes, '搜索词： 青山、湖边');
  const spacedPage = (await PDFDocument.load(copy.bytes)).getPage(0);
  assert.match(contentText(pageContentStreams(spacedPage)), /<641C7D228BCDFF1A0020>\s*\] TJ/i);
});

test('keeps Chinese wording in a supported face and rejects a requested unsupported glyph style', async (t) => {
  const fontBytes = await readFile(new URL('../public/engines/pdf-edit/NotoSansCJKsc-Regular.otf', import.meta.url));
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.href, 'https://strata.test/engines/pdf-edit/NotoSansCJKsc-Regular.otf');
    return new Response(fontBytes);
  });
  const pdf = await PDFDocument.create();
  const font = await embedPdfSubset(pdf, fontBytes, new AbortController().signal);
  const page = pdf.addPage([400, 300]);
  const old = '采购明细';
  page.drawText(old, { x: 52, y: 152, font, size: 16 });
  const bytes = await pdf.save();
  const choice = { ...firstWords(bytes, old), old, verifyQuote: true, keepStyle: true, formatStyle: { size: 19 } };
  choice.lines[0].screen = { x: 52, y: 133, width: 64, height: 19 };
  const base = 'https://strata.test/';
  const colored = await buildReplacement(runtime, bytes, {
    choice: { ...choice, formatStyle: { color: '#1556c0' } }, replacement: old, base,
  });
  assert.equal(colored.formatting.after.color, '#1556c0');
  assert.equal(colored.formatting.after.font, colored.formatting.before.font);
  assert.equal((await extracted(colored.bytes)).replace(/\s+/gu, ''), old);
  const proof = await buildReplacement(runtime, bytes, { choice, replacement: old, base });
  assert.deepEqual(proof.formatting.after, { font: 'NotoSansCJKsc-Regular', size: 19 });
  assert.equal((await extracted(proof.bytes)).replace(/\s+/gu, ''), old);
  await assert.rejects(() => buildReplacement(runtime, bytes, {
    choice: { ...choice, formatStyle: { family: 'serif', weight: 'bold' } }, replacement: old, base,
  }), /cannot draw the selected PDF text/);
});

test('guards overflow and removes text when the replacement is empty', async () => {
  const bytes = await originalTextPdf();
  const choice = firstWords(bytes);
  await assert.rejects(() => buildReplacement(runtime, bytes, { choice, replacement: 'Too much text '.repeat(20) }), /does not fit/);
  const result = await buildReplacement(runtime, bytes, { choice, replacement: '' });
  assert.equal(result.count, 0);
  const text = await extracted(result.bytes);
  assert.ok(!text.includes('North intake'));
  assert.match(text, /stays open/);
});

test('keeps digitally signed source bytes out of the native rewrite', async () => {
  const pdf = await PDFDocument.load(await originalTextPdf());
  const signature = pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 100, 150, 50] }));
  pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({ DocMDP: signature }));
  const signed = await pdf.save({ updateFieldAppearances: false });
  assert.deepEqual(await buildReplacement(runtime, signed, { choice: firstWords(signed), replacement: 'West gate' }), { status: 'signed' });
});

function fullLineChoice(bytes, old) {
  const choice = firstWords(bytes, old);
  const { start, count } = choice;
  return { ...choice, lines: [{ ...choice.lines[0], range: { start, count } }], old,
    paragraph: { width: 100, alignment: 'source' } };
}

test('preserves original mixed typography and native link areas by guarding paragraph reflow', async () => {
  const mixed = await originalTextPdf();
  await assert.rejects(() => buildReplacement(runtime, mixed, {
    choice: fullLineChoice(mixed, firstSourceLine), replacement: 'Earlier handover.',
  }), /uses several text styles/);
  const linked = await originalParagraphPdf();
  await assert.rejects(() => buildReplacement(runtime, linked, {
    choice: fullLineChoice(linked, 'Updated by the dispatch desk.'), replacement: 'Read the latest note.',
  }), /cover a link, note or form field/);
});

test('reflows source lines separated by a discretionary hyphen without deleting a literal hyphen in the new wording', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([480, 600]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Dispatch verifi-', { x: 56, y: 500, font, size: 12 });
  page.drawText('cation continues until noon.', { x: 56, y: 483, font, size: 12 });
  page.drawText('Nearby control remains.', { x: 56, y: 378, font, size: 12 });
  const bytes = await pdf.save();
  const first = firstWords(bytes, 'Dispatch verifi\u0002');
  const second = firstWords(bytes, 'cation continues until noon.');
  const lines = [first, second].map(({ start, count, lines }) => ({ ...lines[0], range: { start, count } }));
  const result = await buildReplacement(runtime, bytes, {
    choice: { ...first, old: 'Dispatch verifi\ncation continues until noon.', lines, paragraph: { width: 100, alignment: 'left' } },
    replacement: 'Re-check the shipment.\nNotify the desk.',
  });
  assert.equal(result.count, 2);
  const text = await extracted(result.bytes);
  assert.match(text, /Re-check the shipment\.\s+Notify the desk\./u);
  assert.match(text, /Nearby control remains\./u);
  assert.doesNotMatch(text, /verifi|cation continues/u);
});

test('retains the accessible heading, link and nested Form when replacing or clearing a tagged heading', async () => {
  const bytes = await taggedPagesPdf('Tagged permit');
  const original = await fixtureReadingTags(bytes);
  const otherPage = await fixtureReadingTags(bytes, 2);
  const originalWords = 'Tagged permit page 1';
  const choice = firstWords(bytes, originalWords);
  for (const replacement of ['Revised permit page 1', '']) {
    const result = await buildReplacement(runtime, bytes, { choice, replacement });
    assert.equal(result.tagged, true);
    const expected = structuredClone(original);
    const heading = expected[0].children[0].children[0];
    assert.equal(heading.role, 'H1');
    heading.children[0].text = replacement || undefined;
    assert.deepEqual(await fixtureReadingTags(result.bytes), expected);
    assert.deepEqual(await fixtureReadingTags(result.bytes, 2), otherPage);
  }
});

for (const batch of [false, true]) test('keeps wrapped language and title strings when editing a tagged heading' +
  (batch ? ' in a batch' : ''), async () => {
  const bytes = await permitWithWrappedTags();
  const old = 'Tagged permit page 1', replacement = 'Revised permit page 1';
  const choice = { ...firstWords(bytes, old), old, id: '0' };
  const result = batch
    ? await buildBatchReplacement(runtime, bytes, { groups: [{ index: 0, choices: [choice] }], replacement })
    : await buildReplacement(runtime, bytes, { choice, replacement });
  assert.equal(result.status, 'ready');
  assert.equal(result.tagged, true);
  const expected = await fixtureReadingTags(bytes);
  expected[0].children[0].children[0].children[0].text = replacement;
  assert.deepEqual(await fixtureReadingTags(result.bytes), expected);
  const task = getDocument({ data: result.bytes.slice(), disableFontFace: true, verbosity: 0 });
  try { assert.equal((await (await task.promise).getMetadata()).info.Language, 'en-US'); }
  finally { await task.destroy(); }
});

test('rejects a changed reading title even when its original hex string spans lines', async () => {
  const bytes = await permitWithWrappedTags();
  const tags = reviewReplacementTags(await PDFDocument.load(bytes));
  const changed = await PDFDocument.load(bytes);
  const document = changed.catalog.lookup(PDFName.of('StructTreeRoot')).lookup(PDFName.of('K'));
  document.set(PDFName.of('T'), PDFString.of('Safetypermit'));
  await assert.rejects(tags.verify(await changed.save(), [0]), /reading tags could not be verified/u);
});

function taggedParagraphChoice(bytes) {
  const original = taggedParagraphLines.map((line) => firstWords(bytes, line));
  const lines = original.map(({ lines: [line], start, count }) => ({ ...line, range: { start, count } }));
  return { ...original[0], old: taggedParagraphLines.join('\n'), lines, paragraph: { width: 100, alignment: 'left' } };
}

test('reflows a two-part paragraph inside its single reading element', async () => {
  const bytes = await taggedPagesPdf('Tagged permit', { paragraph: 'split' });
  const choice = taggedParagraphChoice(bytes);
  const result = await buildReplacement(runtime, bytes, { choice, replacement: 'Open the revised permit.\nCheck the port notice.' });
  assert.equal(result.tagged, true);
  const [section] = (await fixtureReadingTags(result.bytes))[0].children;
  assert.deepEqual(section.children.map(({ role }) => role), ['H1', 'P', 'P']);
  const [, changed, after] = section.children;
  assert.equal(changed.children.length, 2);
  assert.equal(changed.children[0].text.replace(/\s+/gu, ' '), 'Open the revised permit. Check the port notice.');
  assert.equal(changed.children[1].text, undefined);
  assert.equal(after.children[0].text, 'Keep the archive unchanged.');
});

test('keeps separate reading elements and alternate descriptions out of one paragraph rewrite', async () => {
  const alternate = await taggedPagesPdf('Tagged permit', { paragraph: 'alternate' });
  await assert.rejects(() => buildReplacement(runtime, alternate, {
    choice: firstWords(alternate, taggedParagraphLines[0]), replacement: 'Open the permit.',
  }), /reading tag has shared or alternate text/u);
  const separate = await taggedPagesPdf('Tagged permit', { paragraph: 'separate' });
  await assert.rejects(() => buildReplacement(runtime, separate, {
    choice: taggedParagraphChoice(separate), replacement: 'Open the permit.',
  }), /selection crosses reading tags/u);
  const broken = await taggedPagesPdf('Tagged permit', { broken: true });
  await assert.rejects(() => buildReplacement(runtime, broken, {
    choice: firstWords(broken, 'Tagged permit page 1'), replacement: 'Updated permit page 1',
  }), /reading tags could not be verified/u);
});

test('checks the original reading area before expanding a tagged paragraph', async () => {
  const bytes = await taggedPagesPdf('Tagged permit', { paragraph: 'bounded' });
  const choice = taggedParagraphChoice(bytes);
  await assert.rejects(() => buildReplacement(runtime, bytes, {
    choice, replacement: 'Open the permit.\nCheck the notice.\nConfirm the gate.',
  }), /would leave its reading area/u);
  const result = await buildReplacement(runtime, bytes, { choice, replacement: 'Open the permit.\nCheck the notice.' });
  assert.equal(result.tagged, true);
});

test('keeps an emptied heading tag through a later edit to the same page', async () => {
  const source = await taggedPagesPdf('Tagged permit', { paragraph: 'split' });
  const cleared = await buildReplacement(runtime, source, {
    choice: firstWords(source, 'Tagged permit page 1'), replacement: '',
  });
  const revised = await buildReplacement(runtime, cleared.bytes, {
    choice: firstWords(cleared.bytes, taggedParagraphLines[0]), replacement: 'Review the notes.',
  });
  const [section] = (await fixtureReadingTags(revised.bytes))[0].children;
  assert.equal(section.children[0].role, 'H1');
  assert.equal(section.children[0].children[0].text, undefined);
  assert.equal(section.children[1].children[0].text, 'Review the notes.');
});

test('retains an embedded serif subset on deletion and reports a same-family substitute for missing letters', async (t) => {
  const pdf = await PDFDocument.create();
  const base = 'https://strata.test/';
  const data = await readFile(new URL('../public/engines/pdf-edit/NotoSerif-Regular.ttf', import.meta.url));
  const font = await embedPdfSubset(pdf, data, new AbortController().signal);
  const old = 'Raport zażółć İstanbul έσοδα Ґанок.';
  pdf.addPage().drawText(old, { font, x: 42, y: 600, size: 14 });
  const bytes = await pdf.save();
  const choice = { ...firstWords(bytes, old), old, verifyQuote: true };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requests.push(url.pathname);
    return new Response(data);
  });
  const replacement = old.replace('Raport', 'Rapor');
  const result = await buildReplacement(runtime, bytes, { choice, replacement, base });
  firstWords(result.bytes, replacement);
  assert.equal(result.typefaces, undefined);
  assert.deepEqual(requests, []);
  const substitute = await buildReplacement(runtime, bytes, { choice, replacement: 'Zurich QUIZ office Wyoming Kjeld', base });
  assert.match(substitute.typefaces[0][0], /NotoSerif/u);
  assert.match(substitute.typefaces[0][1], /NotoSerif/u);
  assert.deepEqual(requests, ['/engines/pdf-edit/NotoSerif-Regular.ttf']);
  firstWords(substitute.bytes, 'Zurich QUIZ office Wyoming Kjeld');
});

test('leaves an independent ActualText span in place while editing another word on a printed line', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595.91998, 842.88]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F1: font.ref } }));
  const content = 'q 35 60 500 715 re W n 0.75 0 0 0.75 0 0 cm BT /F1 16 Tf 1 0 0 1 65 700 Tm ' +
    '(Rate 12.5% ) Tj /Span <</ActualText (office)>> BDC (office) Tj EMC ET Q';
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(content)));
  const bytes = await pdf.save();
  const old = 'Rate 12.5% office';
  const choice = { ...firstWords(bytes, old), old };
  const result = await buildReplacement(runtime, bytes, { choice, replacement: old.replace('12.5', '15.0') });
  firstWords(result.bytes, '15.0');
  const copy = await PDFDocument.load(result.bytes);
  const rewritten = contentText(pageContentStreams(copy.getPage(0)));
  assert.match(rewritten, /\/ActualText/u);
  assert.deepEqual(copy.getPage(0).getMediaBox(), page.getMediaBox());
  await assert.rejects(buildReplacement(runtime, bytes, { choice, replacement: old.replace('office', 'lab') }),
    /styled, hidden or tagged|alternate text/u);
});

test('keeps the original Japan1 Mincho resource for a full-width Japanese line', async () => {
  const old = '売上は十二パーセント';
  const pdf = await PDFDocument.load(await cjkPdf(old));
  const name = PDFName.of;
  const base = name('HeiseiMin-W3');
  const source = pdf.getPage(0).node.Resources().lookup(name('Font')).lookup(name('TextCJK'));
  source.set(name('BaseFont'), base);
  source.set(name('Encoding'), name('UniJIS-UCS2-H'));
  const cid = source.lookup(name('DescendantFonts')).lookup(0);
  cid.set(name('BaseFont'), base);
  cid.lookup(name('FontDescriptor')).set(name('FontName'), base);
  cid.lookup(name('CIDSystemInfo')).set(name('Ordering'), PDFString.of('Japan1'));
  const bytes = await pdf.save();
  const replacement = old.replace('十二', '十五');
  const result = await buildReplacement(runtime, bytes, { choice: { ...firstWords(bytes, old), old }, replacement });
  assert.equal(result.typefaces, undefined);
  firstWords(result.bytes, replacement);
  const saved = (await PDFDocument.load(result.bytes)).getPage(0);
  const fonts = saved.node.Resources().lookup(name('Font'));
  const edit = fonts.keys().find((key) => String(key).startsWith('/EditFont'));
  assert.equal(fonts.lookup(edit).lookup(name('BaseFont')), base);
  assert.equal(fonts.lookup(edit).lookup(name('Encoding')), name('UniJIS-UCS2-H'));
});

test('extends a word through one uniform suffix without shrinking it or moving the next row', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([558, 415]);
  page.drawText('Open lundi ; then close.', { x: 56, y: 330, size: 15, font });
  page.drawText('Stationary row', { x: 56, y: 304, size: 15, font });
  const bytes = await pdf.save();
  const old = 'lundi';
  const choice = { ...firstWords(bytes, old), old };
  const result = await buildReplacement(runtime, bytes, { choice, replacement: 'vendredi' });
  assert.equal(result.reduced, false);
  assert.ok(result.region.width > 100);
  assert.match(await extracted(result.bytes), /Open\s+vendredi ; then close\./u);
  assert.deepEqual(firstWords(result.bytes, 'Stationary').lines, firstWords(bytes, 'Stationary').lines);
  assert.ok(firstWords(result.bytes, 'then').lines[0].quad.upperLeft.x > firstWords(bytes, 'then').lines[0].quad.upperLeft.x);
});

test('refuses to extend over neighbouring artwork or squeeze text below ninety per cent', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([420, 290]);
  page.drawText('Monday', { x: 44, y: 220, size: 15, font });
  page.drawRectangle({ x: 103, y: 216, width: 42, height: 23 });
  const bytes = await pdf.save();
  const choice = { ...firstWords(bytes, 'Monday'), old: 'Monday' };
  await assert.rejects(buildReplacement(runtime, bytes, { choice, replacement: 'Wednesday' }), /does not fit/);
});

test('a scaled browser paragraph with an enclosing clip and a ligature reflows at its printed size', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([430, 550]);
  page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F1: font.ref } }));
  const body = 'q 30 60 360 450 re W n .75 0 0 .75 0 0 cm BT /F1 16 Tf 1 0 0 1 65 600 Tm ' +
    '(The o) Tj /Span <</ActualText (ffi)>> BDC (ffi) Tj EMC (ce opens Monday.) Tj ET Q';
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(body)));
  const bytes = await pdf.save();
  const old = 'The office opens Monday.';
  const span = firstWords(bytes, old);
  const choice = { ...span, old, paragraph: { alignment: 'source', width: 100 },
    lines: [{ ...span.lines[0], range: { start: span.start, count: span.count } }] };
  const result = await buildReplacement(runtime, bytes, { choice, replacement: 'Open Friday morning and close at dusk.' });
  assert.equal(result.size, 12);
  assert.ok(result.count > 1);
  assert.match(await extracted(result.bytes), /Open Friday morning\s+and close at dusk\./u);
});

test('matches native integer advances in a Chrome Type 0 text run without rounding other consumers', async () => {
  const { context } = await PDFDocument.create();
  const font = context.obj({ Type: 'Font', Subtype: 'Type0', Encoding: 'Identity-H',
    DescendantFonts: [{ Subtype: 'CIDFontType2', W: [3, [456.91, 820.64]] }] });
  const bytes = '<00030004>';
  const widths = integerCidWidths => pdfTextAdvance(bytes, [{ at: 0, end: bytes.length }],
    { font, size: 14, charSpace: 0, wordSpace: 0, integerCidWidths });
  assert.equal(widths(true), 1276);
  assert.ok(Math.abs(widths(false) - 1277.55) < .001);
});
