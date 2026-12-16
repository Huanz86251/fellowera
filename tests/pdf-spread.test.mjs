import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import initialize from '@embedpdf/engine-runtime-wasm32';
import { PDFDict, PDFDocument, PDFName, decodePDFRawStream } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { inspectSpreadFile, prepareSpreadFile } from '../src/pdf/spread-file.js';
import { spreadBoxes, spreadSelection } from '../src/pdf/spread-plan.js';
import { displayedPageFrame } from '../src/pdf/affine.js';
import { replacementTextSpreadPdf, sharedSpreadResourcesPdf, spreadBookPdf, stackedSpreadPdf } from './pdf-spread-fixture.mjs';

const require = createRequire(import.meta.url);
const engine = initialize({ thisProgram: 'strata-pdf-spread',
  wasmBinary: await readFile(require.resolve('@embedpdf/engine-runtime-wasm32/embedpdf.wasm')) }).then((runtime) => {
  runtime._FPDF_InitLibrary();
  runtime._EPDF_InitThread();
  return runtime;
});

async function readPages(bytes, check) {
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 });
  try { return await check(await task.promise); }
  finally { await task.destroy(); }
}

async function pageText(doc, number) {
  const page = await doc.getPage(number);
  return (await page.getTextContent()).items.map(({ str }) => str).join(' ').replace(/\s+/g, ' ').trim();
}

test('plans physical spread order, covers, full-width ranges and displayed rotated cuts', async () => {
  const bytes = await spreadBookPdf(), { pages } = await inspectSpreadFile(bytes);
  const settings = { mode: 'range', range: '２－３', axis: 'vertical', first: true, last: false,
    included: new Map(), positions: new Map([[3, 53]]), position: 50 };
  const plan = spreadSelection(pages, settings);
  assert.equal(plan.valid, true);
  assert.equal(plan.total, 5);
  assert.deepEqual(plan.selected, [[2, 50], [3, 53]]);
  assert.deepEqual(spreadSelection(pages, { ...settings, last: true }).selected, [[2, 50]]);
  assert.equal(spreadSelection(pages, { ...settings, range: '3–1' }).valid, false);
  const source = await PDFDocument.load(bytes);
  const side = spreadBoxes(displayedPageFrame(source.getPage(2)), 'vertical', 50);
  assert.deepEqual(side, [[17, 12, 483, 366], [17, 366, 483, 720]]);
  assert.throws(() => spreadBoxes(displayedPageFrame(source.getPage(1)), 'vertical', 5), /20% and 80%/u);
});

test('isolates native and nested OCR text while keeping the cover, rotation, original links, and labels', async () => {
  const source = await spreadBookPdf();
  const progress = [];
  const result = await prepareSpreadFile(await engine, source, { selected: [[2, 54], [3, 50]], axis: 'vertical', reverse: true },
    (update) => progress.push(update));
  assert.deepEqual(progress, [
    { phase: 'split', done: 0, total: 2 }, { phase: 'split', done: 1, total: 2 },
    { phase: 'split', done: 2, total: 2 }, { phase: 'write' },
  ]);
  assert.equal(result.total, 5);
  const output = await PDFDocument.load(result.bytes);
  assert.deepEqual(output.getPage(0).getMediaBox(), { x: 0, y: 0, width: 352, height: 480 });
  assert.equal(output.getPage(3).getRotation().angle, 90);
  assert.equal(output.getPage(3).node.lookup(PDFName.of('UserUnit')).asNumber(), 1.25);
  await readPages(result.bytes, async (doc) => {
    assert.deepEqual(await doc.getPageLabels(), ['Cover', 'Scan-7.1', 'Scan-7.2', 'Scan-8.1', 'Scan-8.2']);
    const contents = await Promise.all([1, 2, 3, 4, 5].map((number) => pageText(doc, number)));
    assert.match(contents[0], /^KEEP THIS COVER/u);
    assert.deepEqual(contents.slice(1), ['RIGHT FIR', 'LEFT REED', 'ROTATED PINE', 'ROTATED OAK']);
    const [left, right] = await doc.getOutline();
    assert.equal(await doc.getPageIndex(left.dest[0]), 2);
    assert.equal(await doc.getPageIndex(right.dest[0]), 1);
    const coverLinks = await (await doc.getPage(1)).getAnnotations();
    assert.equal(coverLinks.length, 2);
    assert.deepEqual(await Promise.all(coverLinks.map(({ dest }) => doc.getPageIndex(dest[0]))), [2, 1]);
    const internal = (await (await doc.getPage(2)).getAnnotations())[0].dest;
    assert.equal(await doc.getPageIndex(internal[0]), 4);
  });
});

test('separates both rotated OCR halves without editing the shared resources of a retained page', async () => {
  const bytes = await sharedSpreadResourcesPdf();
  const source = await PDFDocument.load(bytes);
  const spread = source.getPage(2), retained = source.getPage(3);
  assert.equal(spread.node.get(PDFName.of('Resources')), retained.node.get(PDFName.of('Resources')));
  const result = await prepareSpreadFile(await engine, bytes, { selected: [[3, 50]], axis: 'vertical', reverse: true });
  assert.equal(result.status, 'ready');
  assert.equal(result.total, 5);
  const output = await PDFDocument.load(result.bytes);
  const outputRetained = output.getPage(4);
  assert.equal(outputRetained.ref.toString(), retained.ref.toString());
  assert.deepEqual(outputRetained.getCropBox(), retained.getCropBox());
  assert.deepEqual(outputRetained.getMediaBox(), retained.getMediaBox());
  for (const [index, y] of [[2, 366], [3, 12]]) {
    const page = output.getPage(index);
    assert.deepEqual(page.getCropBox(), { x: 17, y, width: 466, height: 354 });
    assert.equal(page.getRotation().angle, 90);
    assert.equal(page.node.lookup(PDFName.of('UserUnit')).asNumber(), 1.25);
  }
  const bindings = (page) => {
    const xObjects = page.node.Resources().lookup(PDFName.of('XObject'), PDFDict);
    return xObjects.entries().map(([key, ref]) => [String(key), String(ref),
      decodePDFRawStream(page.doc.context.lookup(ref)).decode()])
      .sort(([left], [right]) => left.localeCompare(right));
  };
  assert.deepEqual(bindings(outputRetained), bindings(retained));
  await readPages(result.bytes, async (doc) => {
    assert.deepEqual(await Promise.all([3, 4, 5].map((number) => pageText(doc, number))),
      ['ROTATED PINE', 'ROTATED OAK', 'ROTATED OAK ROTATED PINE']);
    assert.deepEqual(await doc.getPageLabels(), ['Cover', 'Scan-7', 'Scan-8.1', 'Scan-8.2', 'Scan-9']);
    const bookmark = (await doc.getOutline()).find(({ title }) => title === 'Retained optical index');
    assert.equal(await doc.getPageIndex(bookmark.dest[0]), 4);
    assert.deepEqual(bookmark.dest.slice(2), [310, 440, 1.2]);
    const [local, external] = await (await doc.getPage(5)).getAnnotations();
    assert.equal(await doc.getPageIndex(local.dest[0]), 3);
    assert.deepEqual(local.dest.slice(2), [310, 54, 1.1]);
    assert.equal(external.url, 'https://example.invalid/manual');
  });
});

test('keeps a spread with replacement text together before any text regeneration', async (context) => {
  const runtime = await engine;
  for (const variant of ['crossed', 'named-form', 'image', 'mixed']) {
    await context.test(variant, async () => {
      const bytes = await replacementTextSpreadPdf({ variant });
      await assert.rejects(prepareSpreadFile(runtime, bytes, { selected: [[1, 50]], axis: 'vertical', reverse: false }), {
        name: 'SpreadReplacementTextError',
        message: 'Page 1: The spread contains replacement text that cannot be split safely. Keep this page together.',
      });
    });
  }
});

test('lets an unmarked spread split after keeping the affected page outside the selection', async () => {
  const bytes = await replacementTextSpreadPdf({ includeControl: true });
  const source = await PDFDocument.load(bytes);
  const result = await prepareSpreadFile(await engine, bytes, { selected: [[2, 50]], axis: 'vertical', reverse: false });
  assert.equal(result.status, 'ready');
  assert.equal(result.total, 3);
  const output = await PDFDocument.load(result.bytes);
  const retained = output.getPage(0);
  assert.equal(retained.ref.toString(), source.getPage(0).ref.toString());
  assert.deepEqual(retained.getCropBox(), source.getPage(0).getCropBox());
  await readPages(result.bytes, async (doc) => {
    assert.deepEqual(await Promise.all([2, 3].map((number) => pageText(doc, number))),
      ['UNMARKED LEFT SELECTABLE', 'UNMARKED RIGHT SELECTABLE']);
  });
});

test('separates a one-page stack and stops when the line crosses text or the document requires reading tags', async () => {
  const runtime = await engine;
  const result = await prepareSpreadFile(runtime, await stackedSpreadPdf(), { selected: [[1, 50]], axis: 'horizontal', reverse: true });
  await readPages(result.bytes, async (doc) => {
    assert.equal(await pageText(doc, 1), 'LOWER SUN');
    assert.equal(await pageText(doc, 2), 'UPPER VAN');
  });
  const crossing = await spreadBookPdf({ crossed: true });
  await assert.rejects(prepareSpreadFile(runtime, crossing, { selected: [[2, 50]], axis: 'vertical', reverse: false }), /Page 2: The cut crosses/u);
  const tagged = await spreadBookPdf({ tagged: true });
  assert.equal((await inspectSpreadFile(tagged)).pages[1].issue, 'tags');
  await assert.rejects(prepareSpreadFile(runtime, tagged, { selected: [[2, 50]], axis: 'vertical', reverse: false }), /keep this source page/iu);
});
