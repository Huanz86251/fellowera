import { attachmentObjectTask } from './attachment-objects.js';
import { installPdfTaskWorker } from './pdf-copy-worker.js';

installPdfTaskWorker(attachmentObjectTask);
