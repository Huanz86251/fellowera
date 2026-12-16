import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import initialize from '@embedpdf/engine-runtime-wasm32';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';
import { pdfPageShape } from '../src/pdf/annotation-appearance.js';
import { contentText, pageContentStreams } from '../src/pdf/content-stream.js';
import { buildBatchReplacement } from '../src/pdf/edit/batch-replacement-file.js';
import { inNativeDocument } from '../src/pdf/edit/native-text-edit.js';
import { buildReplacement } from '../src/pdf/edit/replacement-file.js';
import { checkRevisionStructure } from '../src/pdf/edit/revision-copy.js';
import { readNativePageBookmarks } from '../src/pdf/page-extract-outline.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { clippedReplacementPdf, clippedReplacementText, clippedSourceText } from './pdf-replacement-source-clip-fixture.mjs';

const name = PDFName.of;
const unsafeClip = /styled, hidden or tagged content/u;
const rectangle = [[66, 392], [117, 392], [117, 407], [66, 407], [66, 392]];
const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const open = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
let runtime;
test.before(async () => {
  runtime = await initialize({ thisProgram: 'strata-pdf-source-clip' });
  runtime._FPDF_InitLibrary();
  runtime._EPDF_InitThread();
});
test.after(() => { runtime?._EPDF_ShutdownThread(); runtime?._FPDF_DestroyLibrary(); });

function withWord(bytes, old, inspect) {
  return inNativeDocument(runtime, bytes, 0, (_, page) => {
    const text = runtime._FPDFText_LoadPage(page);
    const scratch = runtime._malloc(32);
    try {
      const charCount = runtime._FPDFText_CountChars(text);
      const words = Array.from({ length: charCount }, (_, index) => String.fromCodePoint(runtime._FPDFText_GetUnicode(text, index))).join('');
      const start = words.indexOf(old), count = old.length;
      assert.ok(start >= 0, words);
      return inspect({ text, scratch, charCount, start, count });
    } finally { runtime._free(scratch); runtime._FPDFText_ClosePage(text); }
  });
}

function choiceFor(bytes, old = clippedSourceText) {
  return withWord(bytes, old, ({ text, scratch, charCount, start, count }) => {
    assert.ok(runtime._FPDFText_GetLooseCharBox(text, start, scratch));
    assert.ok(runtime._FPDFText_GetLooseCharBox(text, start + count - 1, scratch + 16));
    const [left, top, , bottom, , , right] = runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 8);
    return { id: 'source-line', index: 0, charCount, start, count, old, verifyQuote: true, lines: [{ quad: {
      upperLeft: { x: left, y: top }, upperRight: { x: right, y: top }, lowerLeft: { x: left, y: bottom }, lowerRight: { x: right, y: bottom },
    } }] };
  });
}

function clipFor(bytes, word) {
  return withWord(bytes, word, ({ text, scratch, start }) => {
    const object = runtime._FPDFText_GetTextObject(text, start);
    const path = runtime._FPDFPageObj_GetClipPath(object);
    const count = runtime._FPDFClipPath_CountPaths(path);
    if (count !== 1) return count;
    return Array.from({ length: runtime._FPDFClipPath_CountPathSegments(path, 0) }, (_, index) => {
      const segment = runtime._FPDFClipPath_GetPathSegment(path, 0, index);
      assert.ok(runtime._FPDFPathSegment_GetPoint(segment, scratch, scratch + 4));
      return [...runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 2)];
    });
  });
}

test('keeps the source rectangle on fully replaced text and retains navigation, annotation and form owners', async () => {
  const bytes = await clippedReplacementPdf();
  const original = await open(bytes);
  const qpdf = await openQpdf(wasm);
  assert.deepEqual(clipFor(bytes, clippedSourceText), rectangle);
  const choice = choiceFor(bytes);
  for (const result of [await buildReplacement(runtime, bytes, { choice, replacement: clippedReplacementText }),
    await buildBatchReplacement(runtime, bytes, { groups: [{ index: 0, choices: [choice] }], replacement: clippedReplacementText })]) {
    assert.equal(result.status, 'ready');
    assert.equal(result.readingOrder, true);
    checkRevisionStructure(qpdf, result.bytes);
    assert.deepEqual(clipFor(result.bytes, clippedReplacementText), rectangle);
    const saved = await open(result.bytes);
    assert.equal(pdfPageShape(saved), pdfPageShape(original));
    const [link, note] = saved.getPage(0).node.Annots().asArray().map((ref) => saved.context.lookup(ref));
    assert.equal(link.lookup(name('A')).lookup(name('URI')).decodeText(), 'https://example.invalid/manual');
    assert.equal(note.lookup(name('Contents')).decodeText(), 'Control note outside the text clip');
    assert.equal(saved.getForm().getTextField('Retained ID').getText(), 'QR-442');
    assert.deepEqual(readNativePageBookmarks(saved).map(({ title, pageNumber }) => [title, pageNumber]), [['Assembly detail bookmark', 2]]);
  }
});

test('keeps the clip for a full replacement and the partial fallback on a rotated crop', async () => {
  const pdf = await open(await clippedReplacementPdf());
  pdf.getPage(0).setRotation(degrees(90));
  pdf.getPage(0).setCropBox(12, 34, 390, 480);
  const bytes = await pdf.save({ updateFieldAppearances: false });
  const full = await buildReplacement(runtime, bytes, { choice: choiceFor(bytes), replacement: clippedReplacementText });
  assert.equal(full.status, 'ready');
  assert.deepEqual(clipFor(full.bytes, clippedReplacementText), rectangle);
  const short = await buildReplacement(runtime, bytes, { choice: choiceFor(bytes, 'Old'), replacement: 'New' });
  assert.equal(short.status, 'ready');
  assert.equal(short.readingOrder, false);
  // PDFium can discard the already redundant clip when it reopens a short word that fits entirely inside it.
  const copy = await open(short.bytes);
  assert.match(contentText(pageContentStreams(copy.getPage(0))), /66 392 51 15 re\nW\nn\nq\nBT\n[\s\S]*?<4E6577> Tj/u);
  assert.equal(pdfPageShape(copy), pdfPageShape(await open(bytes)));
});

test('uses the page-coordinate clip for an original non-unit artwork transform', async () => {
  const pdf = await open(await clippedReplacementPdf());
  const page = pdf.getPage(0);
  const source = contentText(pageContentStreams(page));
  page.node.set(name('Contents'), pdf.context.register(pdf.context.flateStream(`q\n1.125 0 0 1.125 17 -42 cm\n${source}\nQ`)));
  const bytes = await pdf.save({ updateFieldAppearances: false });
  const expected = [[91.25, 399], [148.625, 399], [148.625, 415.875], [91.25, 415.875], [91.25, 399]];
  assert.deepEqual(clipFor(bytes, clippedSourceText), expected);
  const result = await buildReplacement(runtime, bytes, { choice: choiceFor(bytes), replacement: clippedReplacementText });
  assert.equal(result.status, 'ready');
  assert.deepEqual(clipFor(result.bytes, clippedReplacementText), expected);
});

test('restores a source rectangle optimized away before precise and batch replacement', async () => {
  const bytes = await clippedReplacementPdf({ wording: 'HHHH', bounds: [64, 396, 66, 23] });
  assert.equal(clipFor(bytes, 'HHHH'), -1);
  const choice = choiceFor(bytes, 'HHHH');
  for (const result of [await buildReplacement(runtime, bytes, { choice, replacement: 'gggg' }),
    await buildBatchReplacement(runtime, bytes, { groups: [{ index: 0, choices: [choice] }], replacement: 'gggg' })]) {
    assert.equal(result.status, 'ready');
    assert.deepEqual(clipFor(result.bytes, 'gggg'), [[64, 396], [130, 396], [130, 419], [64, 419], [64, 396]]);
  }
});

test('restores a source rectangle optimized away before enlarging the original wording', async () => {
  const old = 'Fit here 17';
  const bytes = await clippedReplacementPdf({ wording: old, bounds: [64, 388, 61, 30], size: 12, panel: false });
  assert.equal(clipFor(bytes, old), -1);
  const choice = { ...choiceFor(bytes, old), keepStyle: true, formatStyle: { size: 24 } };
  const { upperLeft, lowerRight } = choice.lines[0].quad;
  choice.lines[0].screen = { x: upperLeft.x, y: 530 - upperLeft.y,
    width: lowerRight.x - upperLeft.x, height: upperLeft.y - lowerRight.y };
  const result = await buildReplacement(runtime, bytes, { choice, replacement: old });
  assert.equal(result.status, 'ready');
  assert.equal(result.formatting.after.size, 24);
  assert.deepEqual(clipFor(result.bytes, old), [[64, 388], [125, 388], [125, 418], [64, 418], [64, 388]]);
});

test('keeps an unclipped neighbor independently editable beside local and page-wide clips', async () => {
  const pdf = await open(await clippedReplacementPdf());
  const page = pdf.getPage(0);
  const original = contentText(pageContentStreams(page));
  page.node.set(name('Contents'), pdf.context.register(pdf.context.flateStream(`q\n0 0 420 530 re W n\n${original}\nQ`)));
  const bytes = await pdf.save({ updateFieldAppearances: false });
  const result = await buildReplacement(runtime, bytes, { choice: choiceFor(bytes, 'Service run layout'), replacement: 'Service log' });
  assert.equal(result.status, 'ready');
  assert.equal(clipFor(result.bytes, 'Service log'), -1);
  assert.deepEqual(clipFor(result.bytes, clippedSourceText), rectangle);
});

test('replaces text without adding a clip to an unclipped source', async () => {
  const bytes = await clippedReplacementPdf({ clipped: false });
  const result = await buildReplacement(runtime, bytes, { choice: choiceFor(bytes), replacement: clippedReplacementText });
  assert.equal(result.status, 'ready');
  assert.equal(clipFor(result.bytes, clippedReplacementText), -1);
});

test('declines unknown clip geometry and keeps ordinary text clearing available', async () => {
  const pdf = await open(await clippedReplacementPdf());
  const page = pdf.getPage(0);
  const source = contentText(pageContentStreams(page));
  page.node.set(name('Contents'), pdf.context.register(pdf.context.flateStream(source.replace(
    '66 392 51 15 re', '66 392 m 117 392 l 92 407 l h'))));
  const bytes = await pdf.save({ updateFieldAppearances: false });
  const choice = choiceFor(bytes);
  await assert.rejects(buildReplacement(runtime, bytes, { choice, replacement: clippedReplacementText }), unsafeClip);
  const batch = await buildBatchReplacement(runtime, bytes, { groups: [{ index: 0, choices: [choice] }], replacement: clippedReplacementText });
  assert.equal(batch.status, 'review');
  assert.match(batch.problems[0].message, unsafeClip);
  const cleared = await buildReplacement(runtime, bytes, { choice, replacement: '' });
  assert.equal(cleared.status, 'ready');
});

test('declines native text clipping alone or combined with a rectangle', async () => {
  for (const clipped of [false, true]) {
    const pdf = await open(await clippedReplacementPdf({ clipped }));
    const page = pdf.getPage(0);
    const font = page.node.Resources().lookup(name('Font')).keys()[0];
    const source = contentText(pageContentStreams(page));
    const marker = clipped ? '66 392 51 15 re\nW\nn' : 'q\nBT\n0 0.22 0.5 rg';
    const mask = `BT\n1 0 0 1 60 397 Tm\n${font} 24 Tf\n7 Tr\n(Window) Tj\nET\nBT\n0 Tr\nET`;
    const content = source.replace(marker, clipped ? `${marker}\n${mask}` : `q\n${mask}\nBT\n0 0.22 0.5 rg`);
    assert.notEqual(content, source);
    page.node.set(name('Contents'), pdf.context.register(pdf.context.flateStream(content)));
    const bytes = await pdf.save({ updateFieldAppearances: false });
    assert.deepEqual(clipFor(bytes, clippedSourceText), clipped ? rectangle : 0);
    await assert.rejects(buildReplacement(runtime, bytes, { choice: choiceFor(bytes), replacement: clippedReplacementText }), unsafeClip);
  }
});
