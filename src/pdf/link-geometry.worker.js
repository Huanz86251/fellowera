import { linkGeometryTask } from './link-geometry.js';
import { installPdfTaskWorker } from './pdf-copy-worker.js';

installPdfTaskWorker(linkGeometryTask);
