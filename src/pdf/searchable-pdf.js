import { AnnotationMode, OPS } from 'pdfjs-dist';
import { createWorkerClient } from '../data/client.js';
import { canvasPng, paintPage, recognitionRaster, startPdf } from './engine.js';
import { openRecognition, recognitionAssets, recognitionPreviewLimit as previewLimit, recognizeTextLayer } from './ocr.js';
import { completeSearchableGrids, improvesSearchableGrid } from './searchable-grid-ocr.js';
import { detectableScanAreas, hideSelectableText, readSelectableText } from './searchable-regions.js';
import { englishOcrCommaWords, ocrReviewWords, ocrReviewWordLimit } from './ocr-review.js';
import { clearRulingInk, openPdfTableDetection } from './table-source.js';
import { intersectArea, viewportBox } from './viewport.js';

export const searchableBytes = 128 * 1024 * 1024;
const imagePaint = new Set([
  OPS.paintImageXObject, OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObject, OPS.paintInlineImageXObjectGroup,
]);

async function scanPlan(page, canvas, includeMixed, signal, bounds) {
  const view = page.getViewport({ scale: 1 });
  const positioned = viewportBox(view, bounds);
  const owned = positioned && intersectArea({ x: positioned.left, y: positioned.top, width: positioned.width, height: positioned.height },
    { x: 0, y: 0, width: view.width, height: view.height });
  if (positioned && !owned) return { status: 'existing' };
  if (!await readSelectableText(page, signal)) return { areas: [owned] };
  if (!includeMixed) return { status: 'existing' };
  if (!page.imageCoordinates) {
    const { fnArray } = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    signal.throwIfAborted();
    if (!fnArray.some((operator) => imagePaint.has(operator))) return { status: 'existing' };
    const scale = Math.min(1, 640 / Math.max(view.width, view.height));
    try { await paintPage(page, canvas, scale, 1, signal, undefined, 'display', AnnotationMode.DISABLE,
      undefined, undefined, { recordImages: true }); }
    finally { canvas.width = canvas.height = 0; }
  }
  const detected = detectableScanAreas(page.imageCoordinates, view);
  const { limited } = detected;
  const areas = owned ? detected.areas.map((area) => intersectArea(area, owned)).filter(Boolean) : detected.areas;
  if (!areas.length) return { status: 'existing', limited };
  const text = await readSelectableText(page, signal, view);
  if (text.limited) return { status: 'existing', limited: true };
  return { areas, masks: text.masks, mixed: true, limited };
}

export async function makeSearchablePdf({ file, reader, selected, language, totalPages, includeMixed = true, signal, progress }) {
  signal.throwIfAborted();
  if (file.size > searchableBytes) return { status: 'large' };
  const writer = createWorkerClient(new Worker(new URL('./searchable-pdf.worker.js', import.meta.url), { type: 'module' }),
    'The PDF text layer worker stopped.');
  const stop = () => writer.close();
  signal.addEventListener('abort', stop, { once: true });
  const canvas = document.createElement('canvas');
  let recognition;
  let tableDetection;
  let opened;

  async function readRuledPage(source, input, initial) {
    const { fnArray } = await source.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
    signal.throwIfAborted();
    if (!fnArray.some((operator) => imagePaint.has(operator))) return initial;
    const view = source.getViewport({ scale: 1 });
    const detectionScale = Math.min(2.4, Math.sqrt(1_950_000 / (view.width * view.height)), 3200 / Math.max(view.width, view.height));
    let bitmap;
    try {
      // The original PDF render keeps thin rulings that can disappear when a PNG is scaled twice.
      await paintPage(source, canvas, detectionScale, 1, signal, undefined, 'display', AnnotationMode.DISABLE);
      if (canvas.width < 16 || canvas.height < 16) return initial;
      tableDetection ??= openPdfTableDetection(signal);
      const rulings = await tableDetection.read(canvas, detectionScale, { multiple: true });
      const grids = completeSearchableGrids(rulings, detectionScale);
      if (!grids.length) return initial;

      bitmap = await createImageBitmap(input.blob);
      const { width, height } = bitmap;
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const origin = { x: 0, y: 0 };
      for (const { strokes } of grids) clearRulingInk(canvas, input.scale, strokes, detectionScale, origin, origin);
      const candidate = await recognizeTextLayer(recognition, await canvasPng(canvas, signal), { blocks: true, segmentation: '11' });
      return improvesSearchableGrid(initial, candidate, grids, { width, height }, input.scale / detectionScale) ? candidate : initial;
    } finally {
      bitmap?.close();
      canvas.width = canvas.height = 0;
    }
  }

  try {
    const original = await writer.call('open', { file, selected });
    if (original.status !== 'ready') return original;
    if (totalPages !== original.pages) throw new Error('The current PDF page count changed. Reopen the PDF and retry.');
    if (!reader) {
      opened = startPdf(file, signal);
      await opened.info;
      reader = opened;
    }
    const pages = [];
    const total = selected.length;
    let retainedWords = 0;
    let currentArea;
    async function recognizePage(page) {
      let source;
      try {
        let plan;
        try {
          source = await reader.page(page);
          plan = await scanPlan(source, canvas, includeMixed, signal, original.areas[page]);
        } catch {
          signal.throwIfAborted();
          return { page, status: 'unreadable' };
        }
        signal.throwIfAborted();
        if (plan.status) return { page, status: plan.status, limited: plan.limited };
        const parts = [];
        const review = [];
        let confidence = 100;
        let failed = false;
        for (const [index, area] of plan.areas.entries()) {
          const report = fraction => {
            currentArea = { phase: 'recognize', page, done: pages.length, total,
              area: index + 1, areas: plan.areas.length, fraction: (index + fraction) / plan.areas.length };
            progress(currentArea);
          };
          report(0);
          let input;
          try {
            input = await recognitionRaster(source, canvas, signal, { area,
              prepareCanvas: area ? (bitmap, scale) => hideSelectableText(bitmap, scale, area, plan.masks) : undefined });
          } catch {
            signal.throwIfAborted();
            failed = true;
            continue;
          }
          recognition ??= await openRecognition(language, recognitionAssets(), signal,
            ocrLoad => progress({ ...currentArea, ocrLoad }));
          let result = await recognizeTextLayer(recognition, input.blob, {
            blocks: true, segmentation: plan.mixed ? '11' : '3',
            progress: (update) => { if (update.status === 'recognizing text') report(update.progress); },
          });
          if (!area && !plan.mixed) {
            try { result = await readRuledPage(source, input, result); }
            catch { signal.throwIfAborted(); }
          }
          let content = result.text;
          if (!content || (plan.mixed && !/[\p{L}\p{N}]/u.test(content))) continue;
          const bounds = area ?? source.getViewport({ scale: 1 });
          const width = Math.max(1, Math.floor(bounds.width * input.scale));
          const height = Math.max(1, Math.floor(bounds.height * input.scale));
          let words = ocrReviewWords(result.blocks, width, height, ocrReviewWordLimit - retainedWords);
          let layer = result.pdf;
          const measured = !plan.mixed && englishOcrCommaWords(words, content);
          if (measured) {
            try {
              layer = await writer.call('english-comma', { width, height, words: measured });
              words = measured;
              content = content.replaceAll('，', ',');
            } catch { signal.throwIfAborted(); }
          }
          retainedWords += words?.length ?? 0;
          review.push({ id: index, words, width, height, area, corners: input.corners, preview: content.slice(0, previewLimit),
            layer: new Blob([layer], { type: 'application/pdf' }) });
          await writer.call('append', { page, layer, corners: input.corners, prose: content }, undefined, [layer.buffer]);
          parts.push(content.slice(0, previewLimit + 1));
          confidence = Math.min(confidence, result.confidence);
        }
        const summary = parts.join('\n\n');
        const limited = plan.limited || failed;
        if (parts.length) return { page, status: 'added', mixed: plan.mixed, regions: parts.length, limited, confidence, review,
          preview: summary.slice(0, previewLimit), truncated: summary.length > previewLimit };
        return { page, status: failed ? 'unreadable' : plan.mixed ? 'existing' : 'empty', limited };
      } finally { source?.cleanup(); }
    }
    for (const page of selected) {
      signal.throwIfAborted();
      progress({ phase: 'check', page, done: pages.length, total });
      pages.push(await recognizePage(page));
    }
    recognition?.close();
    const summary = { added: 0, existing: 0, empty: 0, unreadable: 0, mixed: 0, limited: 0 };
    for (const { status, mixed, limited } of pages) {
      summary[status]++;
      if (mixed) summary.mixed++;
      if (limited) summary.limited++;
    }
    if (!summary.added) return { status: 'unchanged', pages, summary };
    progress({ phase: 'write', done: total, total });
    const bytes = await writer.call('finish');
    signal.throwIfAborted();
    return { status: 'ready', pages, summary, original: file, blob: new Blob([bytes], { type: 'application/pdf' }) };
  } finally {
    signal.removeEventListener('abort', stop);
    tableDetection?.close();
    writer.close();
    recognition?.close();
    opened?.close();
  }
}
