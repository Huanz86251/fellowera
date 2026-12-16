import { buildBookletPdf } from './booklet.js';
import { installPdfTaskWorker, readPdfCopyInput } from './pdf-copy-worker.js';

installPdfTaskWorker(async (action, { file, original, indices, paper, binding }, report) => {
  if (action !== 'booklet') throw new Error('Unknown booklet operation.');
  const input = await readPdfCopyInput({ file, original });
  if (input.status !== 'ready') return input;
  return buildBookletPdf(input.bytes, { indices, paper, binding }, report);
});
