import { makeReviewCopy, inspectReviewCopy } from './review-copy.js';
import { installPdfCopyWorker } from './pdf-copy-worker.js';

installPdfCopyWorker(inspectReviewCopy, (bytes, { base, ...settings }) => makeReviewCopy(bytes, settings, { base }));
