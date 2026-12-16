import { installPdfCopyWorker } from './pdf-copy-worker.js';
import { inspectScanCorrection, straightenPdf } from './scan-correction.js';

installPdfCopyWorker(inspectScanCorrection, straightenPdf);
