import { inspectPdfContents, preparePdfContents } from './pdf-contents-file.js';
import { installPdfTaskWorker } from './pdf-copy-worker.js';

installPdfTaskWorker((action, payload) => {
  if (action === 'inspect') return inspectPdfContents(payload.file, payload.original);
  if (action === 'prepare') return preparePdfContents({ ...payload, signal: new AbortController().signal });
  throw new Error('Unknown PDF contents operation.');
});
