import { recognitionRaster } from './engine.js';
import { openRecognition, recognitionAssets } from './ocr.js';
import { scanAngleLimit } from './scan-geometry.js';

export async function detectScanAngles(reader, pages, signal, report) {
  const canvas = document.createElement('canvas');
  let worker;
  try {
    worker = await openRecognition('eng', recognitionAssets(), signal,
      ocrLoad => report({ ocrLoad, done: 0, total: pages.length }));
    for (const [index, number] of pages.entries()) {
      signal.throwIfAborted();
      let source;
      try {
        source = await reader.page(number);
        const raster = await recognitionRaster(source, canvas, signal);
        const found = await worker.read(await raster.blob.arrayBuffer(), { output: { text: false }, options: { rotateAuto: true } });
        signal.throwIfAborted();
        const degrees = found.rotateRadians * 180 / Math.PI;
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
