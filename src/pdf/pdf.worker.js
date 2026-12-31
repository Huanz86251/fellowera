import '../shared/promise-compat.js';
// PDF.js imports the same entry as a module when workers are unavailable.
export { WorkerMessageHandler } from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
