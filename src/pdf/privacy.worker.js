import { PDFName } from 'pdf-lib';
import { cleanPdfPrivacy, inspectPrivacy, pdfFileIndicators } from './privacy.js';
import { loadRewritablePdf } from './rewritable-pdf.js';

let input;
let protection;

self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    if (action === 'indicators') {
      const { pdf } = await loadRewritablePdf(await payload.file.arrayBuffer(), { inspectSigned: true });
      self.postMessage({ id, value: pdf ? pdfFileIndicators(pdf) : null });
    } else if (action === 'inspect') {
      input = await payload.file.arrayBuffer();
      const { pdf, status } = await loadRewritablePdf(input, { inspectSigned: true });
      protection = status;
      if (protection === 'ready' && payload.original) {
        protection = (await loadRewritablePdf(await payload.original.arrayBuffer())).status;
      }
      self.postMessage({ id, value: {
        status: protection,
        rows: pdf ? inspectPrivacy(pdf) : null,
        layers: Boolean(pdf?.catalog.has(PDFName.of('OCProperties'))),
      } });
    } else if (action === 'clean') {
      if (!input || protection !== 'ready') throw new Error('This PDF cannot be rewritten.');
      const value = await cleanPdfPrivacy(input, payload.selected);
      self.postMessage({ id, value }, value.bytes ? [value.bytes.buffer] : []);
    } else throw new Error('Unknown PDF privacy operation.');
  } catch (issue) {
    self.postMessage({ id, error: { name: issue.name, message: issue.message } });
  }
};
