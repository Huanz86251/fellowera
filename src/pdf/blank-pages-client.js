import { createWorkerClient } from '../data/client.js';
import { paintMarginRaster } from './page-crop-client.js';
import { renderedImageAreas } from './viewport.js';

export const makeBlankPageWorker = () => new Worker(new URL('./blank-pages.worker.js', import.meta.url), { type: 'module' });
export const blankScanStopped = 'Blank page scanning stopped.';

export async function scanBlankBacks(reader, rows, signal, onResult) {
  signal.throwIfAborted();
  const worker = createWorkerClient(makeBlankPageWorker(), blankScanStopped);
  const canvas = document.createElement('canvas');
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (const { page: number } of rows) {
      signal.throwIfAborted();
      let page;
      let result = 'unreadable';
      try {
        page = await reader.page(number);
        const view = page.getViewport({ scale: 1 });
        const raster = await paintMarginRaster(page, canvas, view, signal, true);
        const images = renderedImageAreas(page.imageCoordinates, view, 1);
        const image = images.length === 1 && images[0];
        result = image && image.width >= view.width * .90 && image.height >= view.height * .90 ?
          await worker.call('check-scan', raster, undefined, [raster.rgba.buffer]) : 'artwork';
        signal.throwIfAborted();
      } catch (issue) {
        signal.throwIfAborted();
        if (issue.name === 'AbortError' || /worker|scan stopped|scanning stopped/i.test(issue.message)) throw issue;
      } finally { page?.cleanup(); }
      onResult(number, result);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    canvas.width = canvas.height = 0;
  }
}
