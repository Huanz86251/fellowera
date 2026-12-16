import { AnnotationMode } from 'pdfjs-dist';
import { createWorkerClient } from '../data/client.js';
import { comparisonScale } from './comparison-preview.js';
import { paintPage } from './engine.js';
import { readMarkedPageText } from './marked-content.js';
import { selectableTextMask } from './searchable-regions.js';
import { viewportBox } from './viewport.js';

async function protectedCuts(page, viewport, axis, signal) {
  const [text, annotations] = await Promise.all([readMarkedPageText(page, signal), page.getAnnotations({ intent: 'any' })]);
  signal.throwIfAborted();
  if (text.limited) return null;
  const { width, height } = viewport;
  const intervals = [];
  function protect(bounds) {
    if (!bounds) return;
    // The native split also checks content extending past the displayed crop.
    const from = axis === 'vertical' ? bounds.x / width : bounds.y / height;
    const length = axis === 'vertical' ? bounds.width / width : bounds.height / height;
    intervals.push([from, from + length]);
  }
  for (const item of text.items) {
    if (item.str?.trim()) protect(selectableTextMask(item, text.styles[item.fontName], viewport)?.bounds);
  }
  for (const entry of annotations) {
    const bounds = viewportBox(viewport, entry.rect);
    if (bounds) protect({ x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height });
  }
  return intervals;
}

export async function findSpreadGutters(reader, pages, axis, signal, report) {
  signal.throwIfAborted();
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('The page image could not be analyzed.');
  let worker;
  const stop = () => worker?.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    worker = createWorkerClient(new Worker(new URL('./spread-gutter.worker.js', import.meta.url), { type: 'module' }));
    for (const [index, number] of pages.entries()) {
      signal.throwIfAborted();
      let page, sample;
      try {
        page = await reader.page(number);
        const scale = comparisonScale(page.getViewport({ scale: 1 }), 800);
        const viewport = await paintPage(page, canvas, scale, 1, signal, undefined, 'display', AnnotationMode.DISABLE);
        const ranges = await protectedCuts(page, viewport, axis, signal);
        if (ranges) {
          const { width, height } = canvas;
          sample = { rgba: context.getImageData(0, 0, width, height).data, width, height, axis, protectedRanges: ranges };
        }
      } catch {
        signal.throwIfAborted();
      } finally { page?.cleanup(); }
      const estimate = sample ? await worker.call('find-gutter', sample, undefined, [sample.rgba.buffer]) : { position: null, kind: 'unavailable' };
      signal.throwIfAborted();
      report(number, estimate, index + 1);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    canvas.width = canvas.height = 0;
  }
}
