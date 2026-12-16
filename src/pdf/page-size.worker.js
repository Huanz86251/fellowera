import { installPdfTaskWorker, pdfCopyByteLimit, readPdfCopyInput } from './pdf-copy-worker.js';
import { inspectPageSizes, resizePdfPages } from './page-size-file.js';

installPdfTaskWorker(async (action, payload, progress) => {
  const { status, bytes } = await readPdfCopyInput(payload);
  if (status !== 'ready') return { status };
  if (action === 'inspect') return inspectPageSizes(bytes, progress);
  if (action !== 'resize') throw new Error('Unknown paper size operation.');
  const output = await resizePdfPages(bytes, payload, progress);
  if (output.bytes?.byteLength > pdfCopyByteLimit) return { status: 'too-large' };
  return output;
});
