import assert from 'node:assert/strict';
import test from 'node:test';
import initialize from '@embedpdf/engine-runtime-wasm32';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildBatchReplacement } from '../src/pdf/edit/batch-replacement-file.js';
import { mayHaveHybridIndex, prepareHybridWorkingCopy } from '../src/pdf/hybrid-working-copy.js';
import { inNativeDocument, nativeGlyphs, verifyReplacement } from '../src/pdf/edit/native-text-edit.js';
import { buildReplacement, prepareTextRewriteSource } from '../src/pdf/edit/replacement-file.js';
import { readNativePageDestination } from '../src/pdf/page-extract-links.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { qpdfObjectEdits } from '../src/pdf/qpdf-json.js';
import { annotationEntries, tagValue } from '../src/pdf/tagged-page-objects.js';
import { batchReplacementPdf, revisedCode } from './pdf-batch-replacement-fixture.mjs';
import { hybridLink, hybridPdf } from './pdf-hybrid-fixture.mjs';

let runtime;
const qpdfRuntime = new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url).pathname;
test.before(async () => {
  runtime = await initialize({ thisProgram: 'strata-batch-replacement-check' });
  runtime._FPDF_InitLibrary();
  runtime._EPDF_InitThread();
});
test.after(() => { runtime?._EPDF_ShutdownThread(); runtime?._FPDF_DestroyLibrary(); });

function pageChoices(bytes, index = 0, query = /KIT-014(?!0)/g) {
  return inNativeDocument(runtime, bytes, index, (_, page) => {
    const text = runtime._FPDFText_LoadPage(page);
    const box = runtime._malloc(32);
    try {
      const charCount = runtime._FPDFText_CountChars(text);
      const wording = Array.from({ length: charCount }, (_, index) => String.fromCodePoint(runtime._FPDFText_GetUnicode(text, index))).join('');
      return [...wording.matchAll(query)].map(({ index: start, 0: old }, id) => {
        const count = old.length;
        assert.ok(runtime._FPDFText_GetLooseCharBox(text, start, box));
        assert.ok(runtime._FPDFText_GetLooseCharBox(text, start + count - 1, box + 16));
        const [left, top, , bottom, , , right] = runtime.HEAPF32.subarray(box / 4, box / 4 + 8);
        return { id: String(id), start, count, charCount, old,
          lines: [{ quad: { upperLeft: { x: left, y: top }, upperRight: { x: right, y: top },
            lowerLeft: { x: left, y: bottom }, lowerRight: { x: right, y: bottom } } }] };
      });
    } finally {
      runtime._FPDFText_ClosePage(text);
      runtime._free(box);
    }
  });
}

test('rejects a stale match or an overlong replacement before producing any batch file', async () => {
  const bytes = await batchReplacementPdf();
  const choices = pageChoices(bytes);
  assert.equal(choices.length, 2);
  const run = (choices, replacement) => buildBatchReplacement(runtime, bytes, { groups: [{ index: 0, choices }], replacement });
  const stale = await run([choices[0], { ...choices[1], old: 'KIT-015' }], revisedCode);
  assert.deepEqual(stale, { status: 'review', problems: [{ index: 0, id: '1', message: 'The text selection changed. Select it again.' }] });
  const overflow = await run(choices, revisedCode.repeat(20));
  assert.equal(overflow.status, 'review');
  assert.deepEqual(overflow.problems.map(({ id }) => id), ['0', '1']);
  assert.equal(overflow.bytes, undefined);
  const deletion = await run(choices, '');
  assert.equal(deletion.status, 'ready');
  assert.equal(deletion.count, 2);
});

test('fits a long replacement by glyph width and still limits the number of matches', async () => {
  const pdf = await PDFDocument.create();
  const original = 'W'.repeat(600);
  pdf.addPage([6600, 760]).drawText(original, { x: 40, y: 620, size: 11 });
  const bytes = await pdf.save();
  const choices = pageChoices(bytes, 0, /W+/g);
  assert.equal(choices.length, 1);
  const groups = [{ index: 0, choices }];
  const replacement = 'i'.repeat(1201);
  const ready = await buildBatchReplacement(runtime, bytes, { groups, replacement });
  assert.equal(ready.status, 'ready');
  assert.equal(pageChoices(ready.bytes, 0, /i+/g)[0].old, replacement);
  const blocked = await buildBatchReplacement(runtime, bytes, { groups, replacement: 'M'.repeat(1300) });
  assert.equal(blocked.status, 'review');
  assert.equal(blocked.bytes, undefined);
  await assert.rejects(buildBatchReplacement(runtime, bytes, {
    groups: [{ index: 0, choices: Array(501).fill(choices[0]) }], replacement: 'short',
  }), /smaller set of matches/);
});

test('measures unkerned advances and preserves adjacent glyphs for both replacement paths', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const original = 'WWWWWWW';
  const replacement = 'AVAVAVAVAVi';
  const room = font.widthOfTextAtSize(original, 20);
  const advance = (text, size) => Array.from(text).reduce((total, char) => total + font.widthOfTextAtSize(char, size), 0);
  assert.ok(font.widthOfTextAtSize(replacement, 20) < room && advance(replacement, 20) > room);
  page.drawText('X' + original + 'Z', { font, size: 20, x: 54, y: 640 });
  const bytes = await pdf.save();
  const glyphs = (file) => inNativeDocument(runtime, file, 0, (_, native) => nativeGlyphs(runtime, native).position);
  const source = glyphs(bytes);
  const choices = pageChoices(bytes, 0, /W+/g);
  assert.equal(choices.length, 1);
  const batch = await buildBatchReplacement(runtime, bytes, { groups: [{ index: 0, choices }], replacement });
  const single = await buildReplacement(runtime, bytes, { choice: { ...choices[0], index: 0, verifyQuote: true }, replacement });
  for (const result of [batch, single]) {
    assert.equal(result.status, 'ready');
    const actual = glyphs(result.bytes);
    assert.equal(String.fromCodePoint(...actual.map(({ code }) => code)), 'X' + replacement + 'Z');
    for (const i of [0, 1, -1]) assert.ok(Math.abs(actual.at(i).x - source.at(i).x) < .001);
    assert.ok(Math.abs(actual.at(-2).x - actual[1].x - advance(replacement.slice(0, -1), 19)) < .01);
    assert.ok(actual.at(-2).x + advance('i', 19) <= actual.at(-1).x);
  }
});

test('guards signed files and dynamic XFA before rewriting original text', async () => {
  const source = await batchReplacementPdf();
  const groups = [{ index: 0, choices: pageChoices(source) }];
  const pdf = await PDFDocument.load(source);
  const forms = pdf.catalog.lookup(PDFName.of('AcroForm'));
  forms.set(PDFName.of('XFA'), pdf.context.register(pdf.context.flateStream('dynamic form')));
  const run = async () => buildBatchReplacement(runtime, await pdf.save({ updateFieldAppearances: false }), { groups, replacement: revisedCode });
  assert.deepEqual(await run(), { status: 'xfa' });
  forms.delete(PDFName.of('XFA'));
  const signature = pdf.context.register(pdf.context.obj({ Type: 'Sig', ByteRange: [0, 100, 150, 50] }));
  pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({ DocMDP: signature }));
  assert.deepEqual(await run(), { status: 'signed' });
});

test('interleaves two replacements and the retained parts of one original text object', async () => {
  const bytes = await batchReplacementPdf();
  const result = await buildBatchReplacement(runtime, bytes, {
    groups: [{ index: 0, choices: pageChoices(bytes).reverse() }], replacement: revisedCode,
  });
  assert.equal(result.readingOrder, true);
  const loading = getDocument({ data: result.bytes, disableFontFace: true, verbosity: 0 });
  try {
    const page = await (await loading.promise).getPage(1);
    const text = (await page.getTextContent()).items.map(({ str }) => str).join(' ').replace(/\s+/gu, ' ');
    assert.match(text, /Kit KIT-021 still pending; KIT-021 shipped today Long identifier KIT-0140/u);
  } finally { await loading.destroy(); }
});

test('keeps surrounding dense lines in source order after single and across-page replacements', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const lines = Array.from({ length: 4 }, (_, index) =>
    `Line ${index + 1}: invoice INV-010${index} total ${(13.7 * index).toFixed(2)} EUR, client Synthetic Ltd.`);
  for (let index = 0; index < 2; index += 1) {
    const page = pdf.addPage([595, 842]);
    lines.forEach((wording, position) => page.drawText(wording, { font, size: 11, x: 60, y: 760 - position * 20 }));
  }
  const bytes = await pdf.save();
  const [choice] = pageChoices(bytes, 0, /INV-0100/g);
  const groups = [0, 1].map((index) => ({ index, choices: pageChoices(bytes, index, /invoice/g) }));
  const single = await buildReplacement(runtime, bytes, { choice: { ...choice, index: 0, verifyQuote: true }, replacement: 'INV-9100' });
  const batch = await buildBatchReplacement(runtime, bytes, { groups, replacement: 'bill' });
  assert.deepEqual([single.status, single.count, single.readingOrder], ['ready', 1, true]);
  assert.deepEqual([batch.status, batch.count, batch.readingOrder], ['ready', 8, true]);
  const expectedSingle = [lines.join(' ').replace('INV-0100', 'INV-9100'), lines.join(' ')];
  const expectedBatch = Array(2).fill(lines.join(' ').replaceAll('invoice', 'bill'));
  for (const [{ bytes }, expected] of [[single, expectedSingle], [batch, expectedBatch]]) {
    const loading = getDocument({ data: bytes, disableFontFace: true, verbosity: 0 });
    try {
      const saved = await loading.promise;
      assert.equal(saved.numPages, expected.length);
      for (const [index, wording] of expected.entries()) {
        const page = await saved.getPage(index + 1);
        const actual = (await page.getTextContent()).items.map(({ str }) => str).join(' ').replace(/\s+/gu, ' ').trim();
        assert.equal(actual, wording);
      }
    } finally { await loading.destroy(); }
  }
});

test('rejects a displaced or missing retained glyph after saving', async () => {
  const documentWith = async (retained, x, replacement) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    if (retained) page.drawText(retained, { font, size: 10, x, y: 700 });
    if (replacement) page.drawText(replacement, { font, size: 10, x: 140, y: 700 });
    return doc.save();
  };
  const read = (bytes) => inNativeDocument(runtime, bytes, 0, (_, page) => nativeGlyphs(runtime, page).position);
  const survivors = read(await documentWith('I', 60));
  const displaced = await documentWith('I', 60.004, 'Updated');
  assert.equal(read(displaced)[0].key, survivors[0].key);
  const correct = await documentWith('I', 60, 'Updated');
  assert.equal(verifyReplacement(runtime, correct, 0, survivors, 'Updated').length, 'Updated'.length);
  for (const bytes of [displaced, await documentWith('', 60, 'Updated')]) {
    assert.throws(() => verifyReplacement(runtime, bytes, 0, survivors, 'Updated'), /surrounding text changed after saving/u);
  }
});

test('retains an unrelated compressed URI link after batch and single text replacement', async () => {
  const qpdf = await openQpdf(qpdfRuntime);
  const key = PDFName.of;
  for (const free of [true, false]) {
    const source = await hybridPdf({ free });
    const sourceBytes = Buffer.from(source);
    assert.ok(qpdfObjectEdits(qpdf, source).passesStrictCheck());
    const index = 1;
    const choices = pageChoices(source, index, /\bpage\b/g);
    assert.equal(choices.length, 1);
    const replacement = 'leaf';
    const results = [
      await buildBatchReplacement(runtime, source, { groups: [{ index, choices }], replacement }),
      await buildReplacement(runtime, source, { choice: { ...choices[0], index, verifyQuote: true }, replacement }),
    ];
    for (const result of results) {
      assert.equal(result.status, 'ready');
      assert.ok(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck());
      const pdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
      const links = pdf.getPage(0).node.Annots().asArray().map((ref) => pdf.context.lookup(ref))
        .filter((dict) => dict?.get(key('Subtype')) === key('Link'));
      assert.equal(links.length, 1);
      assert.equal(links[0].lookup(key('A')).lookup(key('URI')).decodeText(), hybridLink);
      assert.equal(pdf.getForm().getTextField('Project name').getText(), 'Old value');
    }
    assert.deepEqual(source, sourceBytes);
  }
});

test('checks links when the hybrid working index is unavailable and permits a harmless marker', async () => {
  const source = await hybridPdf({ free: true, filter: 'hex-and-flate' });
  const qpdf = await openQpdf(qpdfRuntime);
  assert.ok(qpdfObjectEdits(qpdf, source).passesStrictCheck());
  assert.equal(await prepareHybridWorkingCopy(source), null);
  await assert.rejects(buildBatchReplacement(runtime, source, {
    groups: [{ index: 1, choices: pageChoices(source, 1, /\bpage\b/g) }], replacement: 'leaf',
  }), /would alter the page geometry or annotations/u);

  const doc = await PDFDocument.load(await batchReplacementPdf());
  doc.catalog.set(PDFName.of('ReviewNote'), PDFString.of('A note containing the literal /XRefStm'));
  const plain = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  assert.equal(mayHaveHybridIndex(plain), true);
  assert.equal(await prepareHybridWorkingCopy(plain), null);
  const result = await buildBatchReplacement(runtime, plain, {
    groups: [{ index: 0, choices: pageChoices(plain) }], replacement: revisedCode,
  });
  assert.equal(result.status, 'ready');
});

test('preserves the resolved named links through text rewrites, including a same-spelling name', async () => {
  const qpdf = await openQpdf(qpdfRuntime);
  const strict = (bytes) => qpdfObjectEdits(qpdf, bytes).passesStrictCheck();
  const expected = { page: 2, type: 'XYZ', values: [44, 215, null] };
  const name = PDFName.of;
  const readLink = (pdf) => {
    const link = annotationEntries(pdf.getPage(0)).find(({ dict }) => tagValue(dict, 'Subtype') === name('Link'));
    const target = tagValue(tagValue(link?.dict, 'A'), 'D');
    return { ref: link?.ref.tag, token: target?.toString(), destination: readNativePageDestination(pdf, target) };
  };
  const index = 1;
  for (const destination of ['legacy', 'tree']) {
    for (const free of [true, false]) {
      for (const filter of ['array', 'hex-and-flate']) {
        const source = await hybridPdf({ free, filter, destination });
        const original = Buffer.from(source);
        assert.ok(strict(source));
        const pdf = await PDFDocument.load(source, { updateMetadata: false });
        const link = readLink(pdf);
        assert.deepEqual(link.destination, expected);
        const [choice] = pageChoices(source, index, /\bpage\b/g);
        const single = () => buildReplacement(runtime, source, { choice: { ...choice, index, verifyQuote: true }, replacement: 'leaf' });
        const batch = () => buildBatchReplacement(runtime, source, { groups: [{ index, choices: [choice] }], replacement: 'leaf' });
        for (const rewrite of [single, batch]) {
          if (filter === 'hex-and-flate') {
            await assert.rejects(rewrite(), /would alter the page geometry or annotations/u);
            continue;
          }
          const result = await rewrite();
          assert.equal(result.status, 'ready');
          assert.ok(strict(result.bytes));
          const edited = await PDFDocument.load(result.bytes, { updateMetadata: false });
          assert.deepEqual(readLink(edited), link);
          assert.equal(edited.getForm().getTextField('Project name').getText(), 'Old value');
        }
        assert.deepEqual(source, original);
      }
    }
  }
});

test('rejects a changed physical destination even when the retained link token matches', async () => {
  const source = await hybridPdf({ free: true, filter: 'array', destination: 'tree' });
  const pdf = await PDFDocument.load(source, { updateMetadata: false });
  const input = await prepareTextRewriteSource(source, pdf);
  const modern = tagValue(tagValue(pdf.catalog, 'Names'), 'Dests');
  tagValue(modern, 'Names').lookup(1).set(PDFName.of('D'), pdf.context.obj([pdf.getPage(0).ref, 'Fit']));
  assert.equal(input.verify(pdf), false);
});

test('closes shortened words in one run, preserves capitalization by choice and leaves other columns fixed', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const page = pdf.addPage([600, 720]);
  page.drawText('SERVICE AGREEMENT - Page 1', { font, size: 16, x: 32, y: 662 });
  page.drawText('Agreement (the "Agreement") is ready.', { font, size: 11, x: 32, y: 630 });
  page.drawText('Control', { font, size: 11, x: 420, y: 630 });
  const bytes = await pdf.save();
  const groups = [{ index: 0, choices: pageChoices(bytes, 0, /agreement/giu) }];
  for (const preserveCapitalization of [true, false]) {
    const result = await buildBatchReplacement(runtime, bytes, { groups, replacement: 'Contract', preserveCapitalization });
    assert.equal(result.status, 'ready');
    assert.equal(result.count, 3);
    const words = pageChoices(result.bytes, 0, /.+/gu).map(({ old }) => old).join(' ');
    const title = 'SERVICE ' + (preserveCapitalization ? 'CONTRACT' : 'Contract') + ' - Page 1';
    assert.ok(words.includes(title));
    assert.ok(words.includes('Contract (the "Contract") is ready.'));
    const left = (word) => pageChoices(result.bytes, 0, word)[0].lines[0].quad.upperLeft.x;
    const advance = [...title.split('-')[0]].reduce((sum, char) => sum + font.widthOfTextAtSize(char, 16), 0);
    assert.ok(Math.abs(left(/- Page/g) - 32 - advance) < .02, [left(/- Page/g),32+advance]);
    assert.equal(left(/Control/g), 420);
  }
});
