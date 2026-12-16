import { inspectPageLabelFile, preparePageLabelFile } from './page-label-file.js';
import { installPdfTaskWorker } from './pdf-copy-worker.js';

installPdfTaskWorker(async (action, payload) => {
  if (action === 'inspect') return inspectPageLabelFile(payload.file, payload.original);
  if (action !== 'prepare') throw new Error('Unknown navigation label operation.');
  return preparePageLabelFile({ ...payload, signal: new AbortController().signal });
});
