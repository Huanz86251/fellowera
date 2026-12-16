import { inspectBlankPages } from './blank-pages-file.js';
import { classifyBlankScan } from './page-margin-scan.js';
import { installPdfTaskWorker, readPdfCopyInput } from './pdf-copy-worker.js';

installPdfTaskWorker(async (action, payload) => {
  if (action === 'check-scan') return classifyBlankScan(payload.rgba, payload.width, payload.height);
  if (action !== 'inspect') throw new Error('Unknown blank page scan.');
  const input = await readPdfCopyInput(payload);
  return input.status === 'ready' ? inspectBlankPages(input.bytes) : { status: input.status };
});
