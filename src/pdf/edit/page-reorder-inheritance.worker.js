import { installPdfTaskWorker, pdfCopyByteLimit, readPdfCopyInput } from '../pdf-copy-worker.js';
import { openQpdf } from '../qpdf-engine.js';
import { preparePageReorder, prepareProtectedPageReorder, verifyProtectedPageReorder } from './page-reorder-inheritance.js';

let protectedMove;

installPdfTaskWorker(async (action, { file, moving, password, pageOrder, engine, bytes }) => {
  if (action === 'verify-protected') {
    const state = protectedMove;
    protectedMove = null;
    if (!state || bytes.byteLength > pdfCopyByteLimit) throw new Error('The protected page move could not be verified.');
    verifyProtectedPageReorder(state.qpdf, bytes, state.prepared, pageOrder);
    return { bytes };
  }
  if (action !== 'prepare' && action !== 'prepare-protected') throw new Error('Unknown PDF page preparation operation.');
  const input = await readPdfCopyInput({ file });
  if (!input.bytes) throw new Error('The PDF page tree could not be prepared.');
  const source = new Uint8Array(input.bytes);
  if (action === 'prepare') return { bytes: await preparePageReorder(source, moving) };
  const qpdf = await openQpdf(engine);
  const result = prepareProtectedPageReorder(qpdf, source, { password, pageOrder, moving });
  if (result.bytes.byteLength > pdfCopyByteLimit) throw new Error('The protected page move could not be verified.');
  protectedMove = { qpdf, prepared: result.prepared };
  return { bytes: result.bytes };
});
