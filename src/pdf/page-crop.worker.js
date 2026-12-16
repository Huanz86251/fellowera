import { installPdfTaskWorker, pdfCopyByteLimit, readPdfCopyInput } from './pdf-copy-worker.js';
import { cropPdfPages, inspectPageCrops } from './page-crop-file.js';
import { detectPageMargins } from './page-margin-scan.js';

installPdfTaskWorker(async (action, payload) => {
  if (action === 'suggest') return detectPageMargins(payload.rgba, payload.width, payload.height, payload.scale);
  const { status, bytes } = await readPdfCopyInput(payload);
  if (status !== 'ready') return { status };
  if (action === 'inspect') return inspectPageCrops(bytes);
  if (action !== 'crop') throw new Error('Unknown page crop operation.');
  const result = await cropPdfPages(bytes, payload.changes);
  return result.bytes?.byteLength > pdfCopyByteLimit ? { status: 'too-large' } : result;
});
