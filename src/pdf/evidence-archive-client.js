import { decodeEvidenceArchive, isEvidenceArchiveName, isSingleEvidenceRevision } from '../evidence/evidence-archive.js';
import { sourceDigest } from '../evidence/workbooks.js';
import { runAttachmentObjectTask } from './attachment-client.js';
import { startPdf } from './engine.js';

async function archivedPageReferences(pdf, archive, signal) {
  if ((await pdf.info).total !== archive.base.pages) throw new Error('The archived manuscript has a different page count.');
  const refs = new Map();
  for (const { location, historical } of archive.records) {
    if (historical || !location.ref) continue;
    if (!refs.has(location.page)) refs.set(location.page, (await pdf.page(location.page)).ref);
    const ref = refs.get(location.page);
    signal.throwIfAborted();
    if (ref?.num !== location.ref.number || ref?.gen !== location.ref.generation) {
      throw new Error('A recorded page does not match the archived manuscript.');
    }
  }
  return refs;
}

async function currentPageNumbers(current, refs, signal) {
  await current.info;
  const pages = new Map();
  for (const [recorded, ref] of refs) {
    const candidate = await current.destination([ref, { name: 'Fit' }])
      .then((position) => position && current.page(position.page)).catch(() => null);
    signal.throwIfAborted();
    if (candidate?.ref?.num === ref.num && candidate.ref.gen === ref.gen) pages.set(recorded, candidate.pageNumber);
  }
  return pages;
}

export async function openEvidenceArchive(file, pdf, name, signal, assetBase) {
  if (!isEvidenceArchiveName(name)) throw new Error('This PDF has no readable FellowEra evidence archive.');
  const { bytes } = await runAttachmentObjectTask('read-evidence', { file, target: name }, signal);
  const archive = decodeEvidenceArchive(bytes, file.size, name);
  const original = new File([file.slice(0, archive.base.byteLength)], archive.base.name, { type: 'application/pdf' });
  const [digest, suffix] = await Promise.all([sourceDigest(original, signal), file.slice(original.size).text()]);
  signal.throwIfAborted();
  if ('sha256:' + digest !== archive.base.revision) {
    throw new Error('The archived evidence could not be matched to its manuscript version.');
  }
  if (isSingleEvidenceRevision(suffix)) {
    await archivedPageReferences(pdf, archive, signal);
    return { ...archive, original, originalIsCurrent: true, bytes };
  }
  const recorded = startPdf(original, signal, undefined, { assetBase });
  try {
    const refs = await archivedPageReferences(recorded, archive, signal);
    const currentPages = await currentPageNumbers(pdf, refs, signal);
    return { ...archive, original, originalIsCurrent: false, currentPages, bytes };
  } finally {
    recorded.close();
  }
}
