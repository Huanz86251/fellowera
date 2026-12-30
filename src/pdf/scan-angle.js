import { recognitionRaster } from './engine.js';
import { openRecognition, recognitionAssets } from './ocr.js';
import { scanAngleLimit } from './scan-geometry.js';

export async function detectScanAngles(reader, pages, signal, report) {
  const canvas = document.createElement('canvas');
  const models = new Map();
  const open = (onLoad) => openRecognition('eng', recognitionAssets(), signal, onLoad, models);
  let worker, previous;
  async function measure(blob) {
    const { rotateRadians } = await worker.read(await blob.arrayBuffer(), {
      output: { text: false }, options: { rotateAuto: true },
    });
    return rotateRadians;
  }
  try {
    worker = await open(ocrLoad => report({ ocrLoad, done: 0, total: pages.length }));
    for (const [index, number] of pages.entries()) {
      signal.throwIfAborted();
      let source;
      try {
        source = await reader.page(number);
        const raster = await recognitionRaster(source, canvas, signal);
        worker ??= await open();
        let radians = await measure(raster.blob);
        // When no lines are found, Tesseract can retain its last gradient, even after
        // reinitializing the API. Recheck exact nonzero repeats in fresh WASM once.
        if (radians && radians === previous) {
          worker.close();
          worker = undefined;
          worker = await open();
          radians = await measure(raster.blob);
        }
        previous = radians;
        signal.throwIfAborted();
        const degrees = radians * 180 / Math.PI;
        const angle = Math.round(degrees * 10) / 10;
        report({ page: number, done: index + 1, total: pages.length,
          angle: Number.isFinite(angle) && Math.abs(angle) <= scanAngleLimit ? angle : null });
      } catch (issue) {
        signal.throwIfAborted();
        report({ page: number, done: index + 1, total: pages.length, angle: null, issue: issue.message });
      } finally { source?.cleanup(); }
    }
  } finally { worker?.close(); canvas.width = canvas.height = 0; }
}
