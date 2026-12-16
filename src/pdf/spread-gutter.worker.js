import { installPdfTaskWorker } from './pdf-copy-worker.js';
import { suggestSpreadGutter } from './spread-gutter.js';

installPdfTaskWorker((action, payload) => {
  if (action !== 'find-gutter') throw new Error('Unknown spread analysis operation.');
  return suggestSpreadGutter(payload);
});
