import { PDFName, PDFObjectCopier } from 'pdf-lib';
import { appendPdfRevision, nextPdfRevisionObjectNumber } from './incremental-revision.js';
import { loadRewritablePdf } from '../rewritable-pdf.js';

export async function loadRevisionSource(bytes) {
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready' || pdf.catalog.lookup(PDFName.of('AcroForm'))?.has?.(PDFName.of('XFA'))) return null;
  if (pdf.getPages().some((page) => page.node.Annots()?.asArray().some((annotation) =>
    pdf.context.lookup(annotation)?.lookup?.(PDFName.of('Subtype')) === PDFName.of('Redact')))) {
    throw new Error('A PDF with redaction marks cannot be saved with previous revisions.');
  }
  return pdf;
}

export function checkRevisionStructure(qpdf, bytes) {
  const path = '/layout-revision.pdf';
  qpdf.FS.writeFile(path, bytes, { canOwn: true });
  try {
    if (qpdf.callMain([path, '--suppress-recovery', '--check']) !== 0) {
      throw new Error('A PDF revision did not pass the structure check.');
    }
  } finally {
    qpdf.FS.unlink(path);
  }
}

export async function checkNoteRevisionStructure(qpdf, original, revised) {
  if (!await loadRevisionSource(original)) throw new Error('The PDF cannot be saved with a note revision.');
  checkRevisionStructure(qpdf, original);
  checkRevisionStructure(qpdf, revised);
}

export async function writeTextRevision(qpdf, bytes, revised, plan) {
  const name = PDFName.of;
  const pdf = await loadRevisionSource(bytes);
  const edited = await loadRevisionSource(revised);
  if (!pdf || !edited || !plan.length || pdf.getPageCount() !== edited.getPageCount()) {
    throw new Error('The text revision does not match the source.');
  }
  checkRevisionStructure(qpdf, bytes);
  const { context } = pdf;
  const first = nextPdfRevisionObjectNumber(bytes, context);
  context.largestObjectNumber = first - 1;
  const copier = PDFObjectCopier.for(edited.context, context);
  const changes = new Map();
  const annotations = [];
  for (const { index, contents } of plan) {
    const page = pdf.getPage(index);
    const notes = edited.getPage(index).node.Annots();
    const refs = changes.get(page) ?? [...(page.node.Annots()?.asArray() ?? [])];
    const note = edited.context.lookup(notes?.get(refs.length));
    if (note?.lookup(name('Subtype')) !== name('FreeText') || note.lookup(name('Contents'))?.decodeText() !== contents ||
        !note.lookup(name('AP'))?.has(name('N'))) throw new Error('Could not verify the text appearance.');
    // Never traverse the back-reference to the whole source document.
    const object = note.clone();
    object.delete(name('P'));
    const copy = copier.copy(object);
    copy.set(name('P'), page.ref);
    const ref = context.register(copy);
    refs.push(ref);
    annotations.push(ref.objectNumber);
    changes.set(page, refs);
  }
  const updates = context.enumerateIndirectObjects().filter(([ref]) => ref.objectNumber >= first);
  for (const [page, refs] of changes) {
    const updated = page.node.clone(context);
    updated.set(name('Annots'), context.obj(refs));
    updates.push([page.ref, updated]);
  }
  const output = appendPdfRevision(bytes, context, updates);
  checkRevisionStructure(qpdf, output);
  return { bytes: output, annotations };
}
