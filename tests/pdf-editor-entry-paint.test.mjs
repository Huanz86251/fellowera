import assert from 'node:assert/strict';
import test from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { captureEditorEntryPaint, currentEditorEntryPaint, recordReaderPaint } from '../src/pdf/entry-paint.js';

const doc = {}, file = {}, pdf = {};
const page = { index: 1, ref: { kind: 'objectNumber', objectNumber: 14 }, rotation: 90, userUnit: 1.25,
  size: { width: 270, height: 780 }, pdfCropBox: { left: 20, bottom: 37, right: 290, top: 817 } };
const viewport = { rotation: 90, userUnit: 1.25, viewBox: [20, 37, 290, 817] };

function fixture({ reader = pdf, number = 2, ref = { num: 14, gen: 0 }, view = viewport, canvasReady = true, drawFails = false } = {}) {
  const source = { pdf: reader, file };
  const calls = [];
  const snapshot = { width: 0, height: 0, removed: 0, remove() { this.removed++; }, getContext: () => ({
    drawImage(...args) { if (drawFails) throw new Error('2D raster unavailable'); calls.push(args); },
  }) };
  const raster = { width: 2800, height: 1800, isConnected: true,
    getBoundingClientRect: () => ({ x: -100, y: -120, width: 1400, height: 900 }), ownerDocument: { createElement: () => snapshot } };
  const stage = { clientLeft: 0, clientTop: 0, clientWidth: 1100, clientHeight: 780,
    getBoundingClientRect: () => ({ left: 0, top: 0 }), querySelectorAll: () => [raster] };
  if (canvasReady) recordReaderPaint(raster, reader, number, ref, view);
  const stop = new AbortController();
  const capture = (args) => captureEditorEntryPaint({ stage, source, file, doc, page, signal: stop.signal, ...args });
  return { capture, source, calls, snapshot, raster, stage, stop };
}

test('retains only the intersecting pixels of the exact incoming physical page', () => {
  const f = fixture();
  const frame = f.capture();
  assert.equal(frame.canvas, f.snapshot);
  assert.equal(frame.canvas.width, 1024);
  assert.equal(frame.canvas.height, 726);
  assert.deepEqual(f.calls, [[f.raster, 200, 240, 2200, 1560, 0, 0, 1024, 726]]);
  assert.equal(currentEditorEntryPaint(frame, doc, page, 0), true);
  assert.equal(currentEditorEntryPaint(frame, {}, page, 0), false);
  assert.equal(currentEditorEntryPaint(frame, doc, { ...page, index: 2 }, 0), false);
  assert.equal(currentEditorEntryPaint(frame, doc, page, 1), false);
  f.source.file = {};
  assert.equal(currentEditorEntryPaint(frame, doc, page, 0), false);
  frame.release();
  frame.release();
  assert.deepEqual([f.snapshot.width, f.snapshot.height, f.snapshot.removed], [0, 0, 1]);
});

test('declines unpainted, unrelated, missing, or different geometry without copying a raster', () => {
  for (const options of [{ canvasReady: false }, { number: 3 }, { ref: { num: 14, gen: 1 } }, { ref: { num: 15, gen: 0 } },
    { view: { ...viewport, rotation: 270 } }, { view: { ...viewport, userUnit: 1 } }, { view: { ...viewport, viewBox: [20, 38, 290, 817] } }]) {
    const f = fixture(options);
    assert.equal(f.capture(), null);
    assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  assert.equal(f.capture({ file: {} }), null);
  f.source.pdf = {};
  assert.equal(f.capture(), null);
  const offscreen = fixture();
  offscreen.stage.getBoundingClientRect = () => ({ left: 2000, top: 3000 });
  assert.equal(offscreen.capture(), null);
  const changed = fixture();
  assert.equal(changed.capture({ page: { ...page, size: { ...page.size, width: 271 } } }), null);
  const error = fixture({ drawFails: true });
  assert.equal(error.capture(), null);
  assert.deepEqual([error.snapshot.width, error.snapshot.height], [0, 0]);
});

test('exactly one disposal runs on either editor cancellation or the handoff deadline', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  const first = f.capture();
  f.stop.abort();
  assert.equal(first.signal.aborted, true);
  assert.equal(f.capture(), null);
  assert.equal(f.snapshot.removed, 1);
  const g = fixture();
  const second = g.capture();
  mock.timers.tick(749);
  assert.equal(currentEditorEntryPaint(second, doc, page, 0), true);
  mock.timers.tick(1);
  assert.equal(currentEditorEntryPaint(second, doc, page, 0), false);
  assert.deepEqual([g.snapshot.width, g.snapshot.height, g.snapshot.removed], [0, 0, 1]);
  g.stop.abort();
  assert.equal(g.snapshot.removed, 1);
});

test('PDF.js and native WASM identify the same fractional crop and user unit in a rotated PDF', async () => {
  const fixturePdf = await PDFDocument.create();
  fixturePdf.addPage([700, 410]);
  const turned = fixturePdf.addPage([390, 846]);
  turned.setCropBox(20.12753, 37.04268, 270.12691, 780.05142);
  turned.setRotation(degrees(90));
  turned.node.set(PDFName.of('UserUnit'), PDFNumber.of(1.25));
  fixturePdf.addPage([481, 611]);
  const bytes = await fixturePdf.save({ useObjectStreams: false });
  const reader = getDocument({ data: bytes.slice(), verbosity: 0 });
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const pdfjsPage = await (await reader.promise).getPage(2);
    const nativeDoc = await engine.open({ kind: 'bytes', bytes: bytes.slice() });
    const nativePage = (await nativeDoc.pages.list()).pages[1];
    assert.equal(pdfjsPage.ref.num, nativePage.ref.objectNumber);
    assert.equal(nativePage.rotation, 90);
    const viewport = pdfjsPage.getViewport({ scale: 2 });
    assert.notEqual(viewport.viewBox[2], nativePage.pdfCropBox.right);
    assert.equal(Math.fround(viewport.viewBox[2]), nativePage.pdfCropBox.right);
    const f = fixture({ ref: pdfjsPage.ref, view: viewport });
    const frame = f.capture({ doc: nativeDoc, page: nativePage });
    assert.ok(frame);
    assert.equal(currentEditorEntryPaint(frame, nativeDoc, nativePage, 0), true);
    frame.release();
    const wider = { ...nativePage, pdfCropBox: { ...nativePage.pdfCropBox, right: nativePage.pdfCropBox.right + 0.001 } };
    wider.size = { ...nativePage.size, width: wider.pdfCropBox.right - wider.pdfCropBox.left };
    assert.equal(f.capture({ doc: nativeDoc, page: wider }), null);
  } finally {
    await engine.destroy();
    await reader.destroy();
  }
});
