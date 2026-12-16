import { installPdfTaskWorker, pdfCopyByteLimit } from '../pdf-copy-worker.js';
import { openQpdf } from '../qpdf-engine.js';
import { writeCropRevision } from './crop-revision.js';
import { checkNoteRevisionStructure, writeTextRevision } from './revision-copy.js';
import { writeLinkRevision } from './link-revision.js';
import { writeRotationRevision } from './rotation-revision.js';

installPdfTaskWorker(async (action, { file, layout, revised, plan, linkPlan, cropChange, cropRotation, engine }) => {
  if (file.size > pdfCopyByteLimit || (revised && revised.byteLength > pdfCopyByteLimit)) {
    throw new Error('The PDF exceeds the revision copy limit.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const qpdf = await openQpdf(engine);
  if (action === 'rotate') return { bytes: await writeRotationRevision(qpdf, bytes, layout) };
  if (action === 'crop') {
    const output = await writeCropRevision(qpdf, bytes, cropChange, cropRotation);
    if (output.length > pdfCopyByteLimit) throw new Error('The PDF exceeds the revision copy limit.');
    return { bytes: output };
  }
  if (action === 'add-links') return writeLinkRevision(qpdf, bytes, linkPlan);
  if (action === 'add-text') {
    const output = await writeTextRevision(qpdf, bytes, revised, plan);
    if (output.bytes.length > pdfCopyByteLimit) throw new Error('The PDF exceeds the revision copy limit.');
    return output;
  }
  if (action === 'check-note') {
    await checkNoteRevisionStructure(qpdf, bytes, revised);
    return { bytes: revised };
  }
  throw new Error('Unknown PDF revision copy operation.');
});
