import { installPdfTaskWorker, readPdfCopyInput } from '../pdf-copy-worker.js';
import { pageTableTask } from './page-table-file.js';

installPdfTaskWorker(async (action, payload) => {
  if (action !== 'tables') throw new Error('Unknown table operation.');
  const input = await readPdfCopyInput(payload);
  return input.bytes ? pageTableTask(input.bytes, payload) : input;
});
