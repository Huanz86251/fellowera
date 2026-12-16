import { pdfRectOf } from '@embedpdf/engine-core/public';
import { createWorkerClient } from '../../data/client.js';
import { qpdfRuntimeUrl } from '../qpdf-runtime.js';
import { appendedRevisionPath, retainsSignedPrefix as retainsPdfPrefix } from '../signature-ranges.js';
import { terminalPdfFooter, terminalPdfTailLimit } from '../terminal-pdf-footer.js';
import { cancellable, editBytes, sameLayout, samePage } from './session.js';
import { verifiedStickyNoteDelta } from './sticky-note-revision.js';

async function readOriginalRevision(editor, file, signal) {
  const bytes = new Uint8Array(await cancellable(file.arrayBuffer(), signal));
  return editor.withDocument(bytes, (copy) => cancellable(copy.signatures.list(), signal), signal);
}

async function hasCompleteRevision(file, base, signal) {
  const end = base?.end;
  if (end === file.size) return true;
  const start = Math.max(0, file.size - terminalPdfTailLimit);
  if (!Number.isSafeInteger(end) || end <= start || end > file.size) return false;
  const tail = new TextDecoder('latin1').decode(await cancellable(file.slice(start).arrayBuffer(), signal));
  const footer = terminalPdfFooter(tail);
  if (!footer || footer.offset !== base.xrefOffset) return false;
  // The footer parser permits only blank lines after the final EOF marker.
  const eof = '%%EOF';
  const marker = tail.indexOf(eof, footer.digitsOffset + footer.digits.length);
  return marker >= 0 && end >= start + marker + eof.length;
}

async function revisionBase(editor, file, signal, { openOriginal = false } = {}) {
  signal.throwIfAborted();
  if (file.size > editBytes) throw new Error('The PDF exceeds the revision copy limit.');
  const document = editor.document;
  const [{ pages }, snapshot] = await Promise.all([
    cancellable(document.pages.list(), signal),
    editor.originalRevision ?? (openOriginal ? readOriginalRevision(editor, file, signal) : cancellable(document.signatures.list(), signal)),
  ]);
  const base = snapshot.revisions.at(-1);
  if (!snapshot.chainValid || snapshot.signatures.length || pages.some(({ ref }) => ref.kind !== 'objectNumber') ||
      !await hasCompleteRevision(file, base, signal)) throw new Error('The original PDF revision could not be verified.');
  return { document, pages, base };
}

async function revisionWorker(action, payload, signal, transfer) {
  signal.throwIfAborted();
  const client = createWorkerClient(new Worker(new URL('./revision-copy.worker.js', import.meta.url), { type: 'module' }));
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try { return await client.call(action, { ...payload, engine: qpdfRuntimeUrl() }, undefined, transfer); }
  finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}

async function verifyRevisionCopy(editor, file, bytes, { document, pages, base }, signal, inspect) {
  signal.throwIfAborted();
  if (document !== editor.document || bytes.length <= file.size || !await retainsPdfPrefix(file, bytes, signal)) {
    throw new Error('The original PDF revision could not be verified.');
  }
  await editor.withDocument(bytes, async (copy) => {
    const [reopened, revision] = await Promise.all([
      cancellable(copy.pages.list(), signal),
      cancellable(copy.signatures.list(), signal),
    ]);
    const priorEnd = revision.revisions[base.index]?.end;
    // The native reader can count the appended separator as part of the previous EOF.
    const original = priorEnd === base.end + 1 && bytes[base.end] === 0x0a ? { ...base, end: priorEnd } : base;
    const appended = appendedRevisionPath(revision, original, file.size, bytes.length);
    if (appended?.length !== 1 || appended[0].end !== bytes.length ||
        reopened.pages.length !== pages.length || reopened.pages.some(({ ref, rotation, size }, index) =>
          !samePage(ref, pages[index].ref) || rotation !== pages[index].rotation ||
          size.width !== pages[index].size.width || size.height !== pages[index].size.height)) {
      throw new Error('The new PDF revision could not be verified.');
    }
    if (inspect) await inspect(copy, appended[0], reopened.pages);
  }, signal);
  return new Blob([bytes], { type: 'application/pdf' });
}

export async function prepareRotationRevision(editor, file, signal) {
  const source = await revisionBase(editor, file, signal);
  const layout = source.pages.map(({ ref, rotation }) => ({ number: ref.objectNumber, rotation }));
  const { bytes } = await revisionWorker('rotate', { file, layout }, signal);
  return verifyRevisionCopy(editor, file, bytes, source, signal);
}

export async function prepareCropRevision(editor, file, cropChange, signal, cropRotation) {
  // Applying a crop adopts a new handle. Its rewrite is not the original revision chain.
  const source = await revisionBase(editor, file, signal, { openOriginal: true });
  const { bytes } = await revisionWorker('crop', { file, cropChange, cropRotation }, signal);
  return verifyRevisionCopy(editor, file, bytes, source, signal, (_copy, _revision, pages) => {
    if (!sameLayout(source, { pages })) {
      throw new Error('The new PDF revision could not be verified.');
    }
  });
}

export async function prepareLinkRevision(editor, file, linkPlan, signal) {
  const source = await revisionBase(editor, file, signal);
  const page = source.pages.find(({ ref }) => ref.objectNumber === linkPlan.page);
  if (!page) throw new Error('The original PDF page could not be verified.');
  const { bytes, annotations } = await revisionWorker('add-links', { file, linkPlan }, signal);
  return verifyRevisionCopy(editor, file, bytes, source, signal, async (copy) => {
    const { annotations: saved } = await cancellable(copy.annotations.list({ pages: [page.ref] }), signal);
    const byNumber = new Map(saved.filter(({ ref }) => ref.kind === 'objectNumber').map((link) => [link.ref.objectNumber, link]));
    if (annotations.length !== linkPlan.links.length || new Set(annotations).size !== annotations.length) {
      throw new Error('The new PDF links could not be verified.');
    }
    for (const [index, { rect, text, href }] of linkPlan.links.entries()) {
      const link = byNumber.get(annotations[index]);
      if (link?.subtype !== 'link' || link.contents !== text || link.target?.kind !== 'uri' || link.target.uri !== href) {
        throw new Error('The new PDF links could not be verified.');
      }
      const { left, bottom, right, top } = pdfRectOf(link.rect, page.pdfCropBox);
      if (![left, bottom, right, top].every((value, edge) => Math.abs(rect[edge] - value) < .01)) {
        throw new Error('The new PDF links could not be verified.');
      }
    }
  });
}

export async function prepareStickyNoteRevision(editor, file, note, signal) {
  const source = await revisionBase(editor, file, signal);
  let ref = note.ref;
  let revised;
  if (editor.originalRevision) {
    // Incremental output must start from the uploaded bytes, without the editor's temporary index.
    const original = new Uint8Array(await cancellable(file.arrayBuffer(), signal));
    revised = await editor.withDocument(original, async (copy) => {
      const { annotation } = await cancellable(copy.page(note.ref.page).annotations.create(note.draft), signal);
      if (annotation.ref.kind !== 'objectNumber') throw new Error('The new PDF revision could not be verified.');
      ref = annotation.ref;
      return cancellable(copy.download({ mode: 'incremental' }), signal);
    }, signal);
  } else revised = await cancellable(source.document.download({ mode: 'incremental' }), signal);
  const { bytes } = await revisionWorker('check-note', { file, revised }, signal, [revised.buffer]);
  return verifyRevisionCopy(editor, file, bytes, source, signal, async (copy, appended) => {
    const [analysis, { annotations }] = await Promise.all([
      cancellable(copy.signatures.analyze({ since: { revisionIndex: source.base.index }, until: { revisionIndex: appended.index } }), signal),
      cancellable(copy.annotations.list({ pages: [ref.page] }), signal),
    ]);
    const page = ref.page.objectNumber;
    const annotation = ref.objectNumber;
    const saved = annotations.find(({ ref }) => ref.kind === 'objectNumber' && ref.objectNumber === annotation);
    const header = new TextDecoder().decode(bytes.subarray(appended.xrefOffset, appended.xrefOffset + 48));
    const xref = /^xref\s/u.test(header) ? null : Number(/^(\d+)\s+0\s+obj\b/u.exec(header)?.[1]);
    if ((xref !== null && !Number.isSafeInteger(xref)) || !saved || saved.subtype !== 'text' ||
        saved.contents !== note.contents || !['x', 'y', 'width', 'height'].every((key) => saved.rect[key] === note.rect[key]) ||
        !verifiedStickyNoteDelta(analysis, { page, annotation }, xref)) {
      throw new Error('The new PDF revision could not be verified.');
    }
  });
}

// Copy only the new annotations. PDFium's incremental writer can include a
// temporary page index and lose the original cross-reference chain.
export async function prepareTextRevision(editor, file, additions, signal, build = revisionWorker) {
  const source = await revisionBase(editor, file, signal);
  const plan = additions.map(({ page, contents }) => ({
    index: source.pages.findIndex(({ ref }) => samePage(page, ref)), contents,
  }));
  const revised = await cancellable(source.document.download({ mode: 'rewrite' }), signal);
  const { bytes, annotations } = await build('add-text', { file, revised, plan }, signal, [revised.buffer]);
  return verifyRevisionCopy(editor, file, bytes, source, signal, async (copy) => {
    const pages = [...new Map(additions.map(({ page }) => [page.objectNumber, page])).values()];
    const { annotations: saved } = await cancellable(copy.annotations.list({ pages }), signal);
    for (const [index, { page, contents }] of additions.entries()) {
      const note = saved.find(({ ref }) => ref.kind === 'objectNumber' &&
        ref.objectNumber === annotations[index] && samePage(ref.page, page));
      if (note?.subtype !== 'free-text' || note.contents !== contents) {
        throw new Error('Could not verify the new PDF text.');
      }
    }
  });
}
