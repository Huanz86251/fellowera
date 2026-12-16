import { AnnotationMode } from 'pdfjs-dist';
import { createWorkerClient } from '../data/client.js';
import { comparisonScale } from './comparison-preview.js';
import { paintPage } from './engine.js';
import { bufferedPageBox, enclosePageBoxes, intersectPageBoxes } from './page-crop.js';
import { selectableTextMask, searchableTextRunLimit } from './searchable-regions.js';

export const makePageCropWorker = () => new Worker(new URL('./page-crop.worker.js', import.meta.url), { type: 'module' });

export async function paintMarginRaster(page, canvas, view, signal, recordImages = false, {
  printLayers, checkImages = false,
} = {}) {
  const scale = comparisonScale(view, 960);
  let checked = false;
  let omitted = false;
  const onImageLimit = checkImages ? (missing) => { checked = true; omitted ||= missing; } : undefined;
  await paintPage(page, canvas, scale, 1, signal, undefined, printLayers ? 'print' : 'display', AnnotationMode.DISABLE,
    printLayers, undefined, { recordImages, onImageLimit });
  if (checkImages && (!checked || omitted)) throw new Error('The page content could not be measured.');
  const { width, height } = canvas;
  return { width, height, scale, rgba: canvas.getContext('2d').getImageData(0, 0, width, height).data };
}

async function differentPrintLayers(reader) {
  const display = await reader.optionalContent();
  if (!display.getOrder()) return undefined;
  const print = await reader.optionalContent('print');
  let differs = false;
  for (const [id, layer] of display) {
    const printable = print.getGroup(id);
    if (!printable) throw new Error('The printed page layers could not be verified.');
    differs ||= layer.visible !== printable.visible;
  }
  return differs ? print : undefined;
}

export async function scanPageMargins(reader, selected, signal, onResult) {
  signal.throwIfAborted();
  let printLayers;
  try { printLayers = await differentPrintLayers(reader); }
  catch (issue) {
    signal.throwIfAborted();
    if (issue.name === 'AbortError') throw issue;
    for (const row of selected) onResult(row.page, { status: 'uncertain' });
    return;
  }
  signal.throwIfAborted();
  const worker = createWorkerClient(makePageCropWorker(), 'The page margin scan stopped.');
  const canvas = document.createElement('canvas');
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  async function scanInk(page, view, layers) {
    const raster = await paintMarginRaster(page, canvas, view, signal, false, { printLayers: layers, checkImages: Boolean(printLayers) });
    const result = await worker.call('suggest', raster, undefined, [raster.rgba.buffer]);
    signal.throwIfAborted();
    if (result.status !== 'suggested') return result;
    const measured = Object.fromEntries(Object.entries(result.box).map(([key, value]) => [key, value / raster.scale]));
    return { status: 'suggested', box: bufferedPageBox(measured, 1 / raster.scale) };
  }
  try {
    for (const row of selected) {
      let page;
      let result;
      try {
        signal.throwIfAborted();
        page = await reader.page(row.page);
        const view = page.getViewport({ scale: 1 });
        if (Math.abs(view.width - row.frame.width) > .02 || Math.abs(view.height - row.frame.height) > .02) {
          onResult(row.page, { status: 'uncertain' });
          continue;
        }
        result = await scanInk(page, view);
        if (result.status === 'suggested' && printLayers) {
          const printed = await scanInk(page, view, printLayers);
          // A blank estimate can still contain marks below the crop detector's size threshold.
          if (printed.status === 'suggested') result.box = enclosePageBoxes(result.box, printed.box);
          else result = { status: 'uncertain' };
        }
        if (result.status === 'suggested') {
          const { items, styles } = await page.getTextContent();
          signal.throwIfAborted();
          if (items.length > searchableTextRunLimit) result = { status: 'uncertain' };
          else {
            let box = result.box;
            for (const item of items) {
              if (!item.str?.trim()) continue;
              const glyphs = selectableTextMask(item, styles?.[item.fontName], view);
              const visible = glyphs && intersectPageBoxes(glyphs.bounds, row.frame);
              box = enclosePageBoxes(box, visible);
            }
            result = { status: 'suggested', box: intersectPageBoxes(box, row.frame) };
          }
        }
      } catch (issue) {
        signal.throwIfAborted();
        if (issue.name === 'AbortError' || /worker|scan stopped/i.test(issue.message)) throw issue;
        result = { status: 'uncertain' };
      } finally { page?.cleanup(); }
      onResult(row.page, result);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop(); canvas.width = canvas.height = 0;
  }
}
