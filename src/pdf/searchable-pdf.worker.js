import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';
import { appendReviewedTextLayer, appendTextLayer, englishOcrTextLayer } from './searchable-layer.js';
import { createScriptText, requiresScriptLayout } from './pdf-script-fonts.js';
import { pdfFontForText } from './pdf-text-layout.js';
import { keepPhotoRecognitionBounds, photoRecognitionBounds, readPhotoRecognitionSpan } from './searchable-coverage.js';

let workingPdf;
let reviewFont;
let spans, changedPages;

function pageSpan(page) {
  if (page < 1 || page > workingPdf.getPageCount()) return null;
  if (!spans.has(page)) spans.set(page, readPhotoRecognitionSpan(workingPdf.getPage(page - 1)));
  return spans.get(page);
}

function retainRecognitionBounds(page) {
  if (pageSpan(page)) changedPages.add(page);
}
self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    let value;
    switch (action) {
      case 'open': {
        const { status, pdf } = await loadRewritablePdf(await payload.file.arrayBuffer());
        workingPdf = pdf;
        reviewFont = null;
        spans = new Map();
        changedPages = new Set();
        const areas = {};
        if (pdf) for (const page of payload.selected ?? []) {
          if (!Number.isInteger(page) || page < 1 || page > pdf.getPageCount()) continue;
          const span = pageSpan(page);
          const bounds = span && photoRecognitionBounds(span, pageSpan(page - 1), pageSpan(page + 1));
          if (bounds) areas[page] = bounds;
        }
        value = { status, pages: pdf?.getPageCount(), areas };
        break;
      }
      case 'append':
        retainRecognitionBounds(payload.page);
        await appendTextLayer(workingPdf, payload.page, payload.layer, payload.corners, payload.prose);
        break;
      case 'english-comma':
        value = await englishOcrTextLayer(payload);
        break;
      case 'review-font':
        reviewFont = requiresScriptLayout(payload.values)
          ? await createScriptText(workingPdf, payload.values, new AbortController().signal, payload.base)
          : await pdfFontForText(workingPdf, payload.values, new AbortController().signal, payload.base, 'recognized text');
        break;
      case 'review':
        retainRecognitionBounds(payload.page);
        appendReviewedTextLayer(workingPdf, payload.page, payload.region, reviewFont);
        break;
      case 'finish':
        for (const page of changedPages) keepPhotoRecognitionBounds(workingPdf.getPage(page - 1), spans.get(page));
        value = await saveRewritablePdf(workingPdf);
        workingPdf = null;
        reviewFont = null;
        spans = null;
        changedPages = null;
        break;
      default: throw new Error('Unknown PDF text layer operation.');
    }
    self.postMessage({ id, value }, value instanceof Uint8Array ? [value.buffer] : []);
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
};
