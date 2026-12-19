import { pageQuadOf, pdfQuadOf } from '@embedpdf/engine-core/public';
import { evidenceArchiveBytes, evidenceArchiveKey, makeEvidenceArchive } from '../evidence/evidence-archive.js';
import { sourceDigest } from '../evidence/workbooks.js';
import { attachmentAddOps } from './attachment-client.js';
import { cancellable, startEditor } from './edit/session.js';
import { startPdf } from './engine.js';
import { openEvidenceArchive } from './evidence-archive-client.js';
import { retainsSignedPrefix as retainsPdfPrefix } from './signature-ranges.js';

export const evidenceSubject = 'Citation evidence';

export function groupEvidenceMarks(notes, crop) {
  const groups = new Map();
  for (const { id, target: located, text } of notes) {
    const areas = located.rectangles.filter(([left, bottom, right, top]) =>
      Math.min(right, crop.right) > Math.max(left, crop.left) && Math.min(top, crop.top) > Math.max(bottom, crop.bottom));
    if (!areas.length) throw new Error('An evidence note is outside the visible page.');
    const key = JSON.stringify(areas);
    const group = groups.get(key) ?? { areas, bodies: [], ids: [] };
    if (!group.bodies.includes(text)) group.bodies.push(text);
    group.ids.push(id);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ areas, bodies, ids }) => ({
    ids, data: { subtype: 'highlight', quadPoints: areas.map((area) => claimQuad(area, crop)),
      contents: bodies.join('\n\n────────\n\n'), subject: evidenceSubject, color: '#79bba2', opacity: .27, print: false },
  }));
}

function claimQuad([left, bottom, right, top], crop) {
  return pageQuadOf({ upperLeft: { x: Math.max(left, crop.left), y: Math.min(top, crop.top) },
    upperRight: { x: Math.min(right, crop.right), y: Math.min(top, crop.top) },
    lowerLeft: { x: Math.max(left, crop.left), y: Math.max(bottom, crop.bottom) },
    lowerRight: { x: Math.min(right, crop.right), y: Math.max(bottom, crop.bottom) } }, crop);
}

export function evidenceMarkPoints(quadPoints, crop) {
  return quadPoints.flatMap((quad) => {
    const { upperLeft, upperRight, lowerLeft, lowerRight } = pdfQuadOf(quad, crop);
    return [upperLeft, upperRight, lowerLeft, lowerRight].flatMap(({ x, y }) => [x, y]);
  });
}

export function sameEvidenceMarkPoints(first, second) {
  return first?.length === second.length && first.every((point, index) => Math.abs(point - second[index]) < .25);
}

export function matchesEvidenceMark(item, contents, points) {
  return item.subtype === 'Highlight' && (item.annotationFlags & 4) === 0 &&
    item.contentsObj?.str.replace(/\r\n?/gu, '\n') === contents && sameEvidenceMarkPoints(item.quadPoints, points);
}

async function verifyReviewCopy(copy, name, perPage, noteCount, signal, assetBase) {
  const reader = startPdf(copy, signal, undefined, { assetBase });
  try {
    await reader.info;
    const meta = await reader.metadata();
    if (meta.evidenceArchive !== name) throw new Error('FellowEra could not recognize the prepared evidence archive.');
    const archive = await openEvidenceArchive(copy, reader, name, signal, assetBase);
    if (archive.records.length !== noteCount || !archive.originalIsCurrent) throw new Error('The prepared PDF has incomplete evidence records or revisions.');
    for (const { page, crop, marks, previous } of perPage) {
      const annotations = await (await reader.page(page)).getAnnotations({ intent: 'display' });
      signal.throwIfAborted();
      const written = annotations.filter(({ id }) => !previous.has(id));
      for (const { contents, quadPoints } of marks) {
        const points = evidenceMarkPoints(quadPoints, crop);
        const index = written.findIndex((item) => matchesEvidenceMark(item, contents, points));
        if (index < 0) throw new Error('A citation note did not survive reopening the prepared PDF.');
        written.splice(index, 1);
      }
    }
  } finally {
    reader.close();
  }
}

export async function saveReviewedPageLayout(document, { file, archive, name, assetBase }, signal) {
  const bytes = await cancellable(document.download({ mode: 'incremental' }), signal);
  const failed = 'The page layout could not preserve the recorded evidence.';
  if (!await retainsPdfPrefix(file, bytes, signal)) throw new Error(failed);
  if (bytes.length === file.size) return file;
  const copy = new Blob([bytes], { type: 'application/pdf' });
  const reader = startPdf(copy, signal, undefined, { assetBase });
  try {
    const [{ total }, { pages }] = await Promise.all([reader.info, cancellable(document.pages.list(), signal)]);
    const metadata = await reader.metadata();
    if (metadata.evidenceArchive !== name || total !== pages.length) throw new Error(failed);
    const saved = await openEvidenceArchive(copy, reader, name, signal, assetBase);
    if (saved.originalIsCurrent || JSON.stringify(saved.records) !== JSON.stringify(archive.records)) throw new Error(failed);
    const hasRecordedPage = ({ location, historical }) => historical || !location.ref ||
      pages[saved.currentPages.get(location.page) - 1]?.ref.objectNumber === location.ref.number;
    if (!saved.records.every(hasRecordedPage)) throw new Error(failed);
    return copy;
  } finally {
    reader.close();
  }
}

export async function prepareEvidencePdf({ file, pdf, target, notes, assetBase }, signal) {
  const located = notes.filter(({ historical }) => !historical);
  if (!notes.length || located.some(({ target: passage }) => !passage?.rectangles?.length)) {
    throw new Error('Choose evidence notes on a located passage.');
  }
  if (located.some(({ target: selection, text }) =>
    !text || selection?.documentId !== target.documentId || selection?.revision !== target.revision)) {
    throw new Error('An evidence note belongs to a different PDF revision.');
  }
  const info = await pdf.info;
  if (!info.annotateAllowed || info.encrypted) throw new Error('The current PDF does not permit this annotated copy.');
  if ('sha256:' + await sourceDigest(file, signal) !== target.revision) throw new Error('The printed file version changed.');
  signal.throwIfAborted();
  const editor = await startEditor(file, { signal });
  try {
    const doc = editor.document;
    const [{ pages }, { signatures }] = await Promise.all([
      cancellable(doc.pages.list(), signal), cancellable(doc.signatures.list(), signal),
    ]);
    if (signatures.length) throw new Error('The current PDF is signed. Its original can be downloaded separately.');
    const perPage = [];
    for (const [number, entries] of Map.groupBy(located, (note) => note.target.page)) {
      const page = pages[number - 1];
      if (!page || page.ref.kind === 'objectNumber' && entries.some(({ target }) => target.ref && page.ref.objectNumber !== target.ref.number)) {
        throw new Error('The selected page could not be matched in the PDF.');
      }
      const { pdfCropBox: crop } = page;
      const marks = groupEvidenceMarks(entries, crop).map(({ data }) => data);
      const shown = await pdf.page(number);
      const previous = new Set((await shown.getAnnotations({ intent: 'display' })).map(({ id }) => id));
      perPage.push({ page: number, ref: page.ref, crop, marks, previous });
    }
    const archive = makeEvidenceArchive(file, target, notes, pages.length);
    if (archive.size > evidenceArchiveBytes) throw new Error('This evidence PDF can carry up to 512 KiB of review notes. Choose fewer notes for this copy.');
    const ops = perPage.flatMap(({ ref, marks }) => marks.map((data) => ({ type: 'annotations.create', page: ref, data })));
    ops.push(...attachmentAddOps([{ name: archive.name, file: archive, description: 'FellowEra manuscript evidence' }]),
      { type: 'metadata.updateCustom', patch: { [evidenceArchiveKey]: archive.name } });
    await cancellable(doc.apply({ ops }), signal);
    const bytes = await cancellable(doc.download({ mode: 'incremental' }), signal);
    const copy = new Blob([bytes], { type: 'application/pdf' });
    await verifyReviewCopy(copy, archive.name, perPage, notes.length, signal, assetBase);
    return copy;
  } finally {
    await editor.close();
  }
}
