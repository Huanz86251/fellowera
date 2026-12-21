import { loadRewritablePdf } from '../rewritable-pdf.js';
import { PDFDict, PDFName } from 'pdf-lib';
import { outsideMatches } from './redaction-audit.js';
import { finishRedaction } from './redaction-file.js';

self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    if (action === 'inspect') {
      const { status, pdf } = await loadRewritablePdf(await payload.file.arrayBuffer());
      const hasXfa = Boolean(pdf?.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)?.has(PDFName.of('XFA')));
      self.postMessage({ id, value: { status, hasXfa, outside: pdf && outsideMatches(pdf, payload.terms) } });
    } else if (action === 'finish') {
      const value = await finishRedaction(payload.bytes, payload.options);
      self.postMessage({ id, value }, value.bytes ? [value.bytes.buffer] : []);
    } else throw new Error('Unknown redaction operation.');
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
};
