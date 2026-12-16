import { PDFDict, PDFName } from 'pdf-lib';
import { decodePdfTextString } from './pdf-object-graph.js';

const name = PDFName.of;
const scriptKeys = new Set(['Type', 'S', 'JS'].map(name));

export function readPdfFieldScript(events, event, utf8) {
  const action = events instanceof PDFDict ? events.lookup(name(event)) : undefined;
  if (!(action instanceof PDFDict) || action.lookup(name('S')) !== name('JavaScript') ||
      action.keys().some((key) => !scriptKeys.has(key)) ||
      action.has(name('Type')) && action.lookup(name('Type')) !== name('Action')) return;
  return { action, script: decodePdfTextString(action.lookup(name('JS')), utf8) };
}
