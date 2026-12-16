import { inspectPdfProperties, verifyPdfOpeningRecovery, writePdfPropertiesCopy } from './document-properties.js';
import { installPdfCopyWorker } from './pdf-copy-worker.js';
import { openQpdf } from './qpdf-engine.js';

installPdfCopyWorker(async (bytes, { recoverOpeningOffset, engine }) => {
  if (recoverOpeningOffset === undefined) return inspectPdfProperties(bytes);
  try {
    return { status: 'checked', bytes: await verifyPdfOpeningRecovery(bytes, recoverOpeningOffset, () => openQpdf(engine)) };
  } catch {
    return { status: 'unverified' };
  }
}, async (bytes, { engine, changes }) => {
  try {
    const qpdf = await openQpdf(engine);
    return await writePdfPropertiesCopy(qpdf, bytes, changes);
  } catch {
    // Native diagnostics can contain values from the local file.
    throw new Error('unverified');
  }
});
