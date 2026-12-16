import { evidenceArchiveKey, evidencePageInCurrentRevision } from '../evidence/evidence-archive.js';
import { sourceDigest } from '../evidence/workbooks.js';
import { attachmentRemoveOps, runAttachmentObjectTask } from './attachment-client.js';
import { evidenceMarkPoints, evidenceSubject, groupEvidenceMarks, matchesEvidenceMark, sameEvidenceMarkPoints } from './evidence-delivery.js';
import { cancellable, startEditor } from './edit/session.js';
import { startPdf } from './engine.js';
import { confirmArchivedScan, relocateArchivedPdfQuote } from './PdfEvidenceExcerpt.jsx';

function originOf(record, { base }) {
  return record.origin ?? { name: base.name, revision: base.revision, pages: base.pages, location: record.location };
}

function sameBytes(first, second) {
  return first.length === second.length && first.every((byte, index) => byte === second[index]);
}

function sourceCrop([left, bottom, right, top]) {
  return { left, bottom, right, top };
}

async function recordedMarks(archive, reviewedPdf, originalPdf, signal, currentPage) {
  const groups = [];
  const anchored = archive.records.filter(({ location, historical }) => !historical &&
    (currentPage === undefined || evidencePageInCurrentRevision(archive, location) === currentPage));
  for (const [page, records] of Map.groupBy(anchored, (record) => record.location.page)) {
    const original = await originalPdf.page(page);
    const crop = sourceCrop(original.view);
    const current = evidencePageInCurrentRevision(archive, records[0].location);
    const source = current && await reviewedPdf.page(current);
    const annotations = source ? await source.getAnnotations({ intent: 'display' }) : [];
    signal.throwIfAborted();
    const proofs = groupEvidenceMarks(records.map((record) => ({ ...record, target: record.location })), crop);
    for (const { ids, data } of proofs) {
      const points = evidenceMarkPoints(data.quadPoints, crop);
      const native = annotations.filter((item) => matchesEvidenceMark(item, data.contents, points));
      groups.push({ ids, points, contents: data.contents, match: native.length === 1 && source.ref ?
        { id: native[0].id, page: source.ref.num, generation: source.ref.gen } : null });
    }
  }
  return groups;
}

function compareMarkedPages(proofs, annotations, pages) {
  const byPage = new Map(pages.flatMap((page) => page.ref.kind === 'objectNumber' ? [[page.ref.objectNumber, page]] : []));
  const byContents = Map.groupBy(annotations.filter(({ subtype, subject, print, ref, quadPoints }) =>
    subtype === 'highlight' && subject === evidenceSubject && print === false &&
    quadPoints?.length && ref.kind === 'objectNumber' && ref.page.kind === 'objectNumber'),
  (mark) => mark.contents?.replace(/\r\n?/gu, '\n'));
  const remove = new Map();
  const bindings = new Map();
  for (const proof of proofs) {
    const candidates = byContents.get(proof.contents) ?? [];
    const similar = candidates.filter(({ ref, quadPoints }) => {
      const page = byPage.get(ref.page.objectNumber);
      return page && sameEvidenceMarkPoints(evidenceMarkPoints(quadPoints, page.pdfCropBox), proof.points);
    });
    const sameRef = candidates.filter(({ ref }) => proof.match?.page === ref.page.objectNumber &&
      proof.match.id === ref.objectNumber + 'R');
    const mark = sameRef.length === 1 ? sameRef[0] : null;
    if ((similar.length && !mark) || (mark && remove.has(mark.ref.objectNumber))) {
      throw new Error('A previous evidence mark could not be separated from the edited PDF.');
    }
    if (!mark) continue;
    remove.set(mark.ref.objectNumber, mark.ref);
    if (similar.includes(mark)) {
      const page = byPage.get(mark.ref.page.objectNumber);
      for (const id of proof.ids) bindings.set(id, { page, generation: proof.match.generation, mark: mark.ref });
    }
  }
  return { remove, bindings };
}

const foldedQuote = (text) => text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
const claimKey = ({ quote, rectangles }) => JSON.stringify([quote, rectangles]);

export async function prepareEvidenceFormatting({ archive, reviewedPdf, document, target }, signal) {
  const quote = foldedQuote(target.quote);
  const candidates = archive.records.filter(({ location, historical }) =>
    !historical && !location.ocr && evidencePageInCurrentRevision(archive, location) === target.page &&
    (!location.ref || target.ref?.number === location.ref.number && target.ref.generation === location.ref.generation) &&
    foldedQuote(location.quote).includes(quote) &&
    target.rectangles.every(([x, y, right, top]) => location.rectangles.some(([a, b, c, d]) =>
      x + right >= 2 * a && x + right <= 2 * c && y + top >= 2 * b && y + top <= 2 * d)));
  if (!candidates.length) return null;

  const current = await reviewedPdf.page(target.page);
  const selected = new Set();
  const located = new Map();
  for (const { id, location } of candidates) {
    const key = claimKey(location);
    if (!located.has(key)) located.set(key, await relocateArchivedPdfQuote(current, location, signal));
    const claim = located.get(key);
    if (claim && target.rectangles.every(([x, y, right, top]) => claim.rectangles.some(([a, b, c, d]) =>
      x >= a - .5 && y >= b - .5 && right <= c + .5 && top <= d + .5))) selected.add(id);
  }
  if (!selected.size) return null;

  const originalPdf = archive.originalIsCurrent ? reviewedPdf : startPdf(archive.original, signal);
  let approved;
  try {
    const [proofs, { pages }, { annotations }] = await Promise.all([
      recordedMarks(archive, reviewedPdf, originalPdf, signal, target.page),
      cancellable(document.pages.list(), signal), cancellable(document.annotations.list(), signal),
    ]);
    const groups = proofs.filter(({ ids }) => ids.some((id) => selected.has(id)));
    const { bindings } = compareMarkedPages(groups, annotations, pages);
    approved = groups.filter(({ ids }) => ids.every((id) => bindings.has(id)))
      .map((group) => ({ ...group, ref: bindings.get(group.ids[0]).mark.objectNumber }));
  } finally {
    if (originalPdf !== reviewedPdf) originalPdf.close();
  }
  if (!approved.length) return null;
  const ids = new Set(approved.flatMap((group) => group.ids));
  const locations = archive.records.filter(({ id }) => ids.has(id)).map(({ location }) => location);
  return {
    marks: approved.map(({ ref }) => ref),
    async finish(bytes, operation) {
      const copy = startPdf(new Blob([bytes], { type: 'application/pdf' }), operation);
      try {
        await copy.info;
        const page = await copy.page(target.page);
        const marks = await page.getAnnotations({ intent: 'display' });
        operation.throwIfAborted();
        if (page.ref?.num !== target.ref?.number || page.ref.gen !== target.ref.generation ||
            approved.some(({ contents, points, match }) =>
              !marks.some((item) => item.id === match.id && matchesEvidenceMark(item, contents, points)))) {
          throw new Error('The prepared PDF could not preserve the linked evidence mark.');
        }
        const checked = new Set();
        for (const location of locations) {
          const key = claimKey(location);
          if (checked.has(key)) continue;
          const found = await relocateArchivedPdfQuote(page, location, operation);
          if (!found) throw new Error('The linked citation could not be confirmed after formatting. Try a smaller change.');
          checked.add(key);
        }
        return { bytes, retainedEvidence: ids.size };
      } finally { copy.close(); }
    },
  };
}

async function stripReviewCopy({ draft, archive, name, reviewedPdf, originalPdf }, signal) {
  const editor = await startEditor(draft, { signal });
  try {
    const doc = editor.document;
    const [custom, { signatures }, { attachments }] = await Promise.all([
      cancellable(doc.metadata.custom.get(), signal), cancellable(doc.signatures.list(), signal),
      cancellable(doc.attachments.list(), signal),
    ]);
    if (signatures.length) throw new Error('The edited manuscript has a signature.');
    const attachment = attachments.find(({ ref }) => ref.key === name);
    if (custom[evidenceArchiveKey] !== name || !attachment) return null;
    const bytes = await cancellable(doc.attachments.download(attachment.ref), signal);
    if (!sameBytes(archive.bytes, bytes)) return null;
    const [{ pages }, { annotations }, proofs] = await Promise.all([
      cancellable(doc.pages.list(), signal), cancellable(doc.annotations.list(), signal),
      recordedMarks(archive, reviewedPdf, originalPdf, signal),
    ]);
    const { remove, bindings } = compareMarkedPages(proofs, annotations, pages);
    const ops = [...remove.values()].map((ref) => ({ type: 'annotations.delete', ref }));
    ops.push(...attachmentRemoveOps([{ kind: 'document', ref: attachment.ref }]),
      { type: 'metadata.updateCustom', patch: { [evidenceArchiveKey]: null } });
    await cancellable(doc.apply({ ops }), signal);
    const ordinary = await cancellable(doc.download({ mode: 'rewrite' }), signal);
    return { file: new File([ordinary], draft.name, { type: 'application/pdf' }), bindings, pages: pages.length,
      lastNamedAttachment: attachments.length === 1 };
  } finally { await editor.close(); }
}

export async function prepareEvidenceRevisionDraft({ draft, archive, name, reviewedPdf }, signal) {
  const originalPdf = startPdf(archive.original, signal);
  try {
    await originalPdf.info;
    const clean = await stripReviewCopy({ draft, archive, name, reviewedPdf, originalPdf }, signal);
    if (!clean) return null;
    const { bindings } = clean;
    let { file } = clean;
    if (clean.lastNamedAttachment) {
      const { bytes } = await runAttachmentObjectTask('clear-empty-embedded-files', { file }, signal);
      if (bytes) file = new File([bytes], file.name, { type: file.type });
    }
    const pdf = startPdf(file, signal);
    try {
      const [{ total, documentId }, digest] = await Promise.all([pdf.info, sourceDigest(file, signal)]);
      if (total !== clean.pages || (await pdf.metadata()).evidenceArchive) {
        throw new Error('The edited ordinary manuscript could not be verified.');
      }
      const context = { kind: 'pdf', documentId, revision: 'sha256:' + digest };
      const layered = archive.records.some(({ location, historical }) => !historical && location.ocr) &&
        Boolean((await pdf.optionalContent())?.getOrder());
      const notes = [];
      for (const record of archive.records) {
        const origin = originOf(record, archive);
        const planned = bindings.get(record.id);
        const next = planned && await pdf.page(planned.page.index + 1);
        let match = null;
        if (next && next.ref?.num === planned.page.ref.objectNumber && next.ref.gen === planned.generation) {
          if (!record.location.ocr) match = await relocateArchivedPdfQuote(next, record.location, signal);
          else if (!layered) {
            match = await confirmArchivedScan(await originalPdf.page(record.location.page), next, record.location, signal).catch(() => null);
          }
        }
        signal.throwIfAborted();
        const { location, ...source } = record;
        if (!match) {
          notes.push({ ...source, origin, historical: true, target: origin.location });
          continue;
        }
        notes.push({ ...source, origin, target: { ...context, page: next.pageNumber,
          ref: { number: next.ref.num, generation: next.ref.gen }, quote: match.quote, bounds: match.bounds,
          rectangles: match.rectangles, ...(location.ocr && { ocr: location.ocr }) } });
      }
      const target = notes.find(({ historical }) => !historical)?.target ?? { ...context, page: 1 };
      return { file, notes, target };
    } finally { pdf.close(); }
  } finally { originalPdf.close(); }
}
