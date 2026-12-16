import { installPdfTaskWorker } from './pdf-copy-worker.js';
import { parseFormData, readFormData } from './form-data-io.js';

installPdfTaskWorker((action, { file, text }) => {
  if (action !== 'read') throw new Error('Unknown form data task.');
  return file ? readFormData(file) : parseFormData(text);
});
