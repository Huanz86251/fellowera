import { installPdfTaskWorker } from '../pdf-copy-worker.js';
import { prepareFormTabFile } from './form-tab-file.js';

installPdfTaskWorker(async (action, payload) => {
  if (action !== 'prepare') throw new Error('Unknown PDF field navigation operation.');
  return prepareFormTabFile(payload);
});
