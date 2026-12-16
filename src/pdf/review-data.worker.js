import { installPdfTaskWorker } from './pdf-copy-worker.js';
import { parseReviewXfdf, readReviewXfdf } from './review-xfdf.js';

installPdfTaskWorker((action, { file, text }) => {
  if (action !== 'read') throw new Error('Unknown comment exchange task.');
  return file ? readReviewXfdf(file) : parseReviewXfdf(text);
});
