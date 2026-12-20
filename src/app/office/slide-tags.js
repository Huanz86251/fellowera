import { PDFDocument, PDFName, PDFRawStream, PDFRef } from 'pdf-lib';
import { outlineObjects } from '../../pdf/page-extract-outline.js';
import { contentOperations, contentText, rewrittenContent } from '../../pdf/content-stream.js';

const key = PDFName.of;

// LibreOffice 24.8 Impress can open a Figure tag in a transparency form
// and close it on the slide, where the structure tree actually points.
// Move only that opening marker. Never edit text, paths or image data.
function splitFigure(form) {
  if (form.dict.has(key('StructParents'))) return;
  const text = contentText([form]);
  const marker = /^\/Figure\s*<<\s*\/MCID\s+\d+\s*>>\s*BDC\b/.exec(text)?.[0];
  if (!marker) return;
  let depth = 0;
  for (const op of contentOperations(text)) {
    if (op.value === 'BMC' || op.value === 'BDC') depth++;
    if (op.value === 'EMC' && --depth <= 0) return;
  }
  if (depth === 1) return { marker, bytes: rewrittenContent(text, [[0, marker.length, '']]) };
}

function repairSlideTags(doc, signal) {
  if (!doc.catalog.has(key('StructTreeRoot'))) return false;
  const edits = [];
  const used = new Set();
  for (const page of doc.getPages()) {
    signal?.throwIfAborted();
    const objects = page.node.Resources()?.lookup(key('XObject'));
    const content = page.node.Contents();
    const ref = page.node.get(key('Contents'));
    if (!objects || !(ref instanceof PDFRef) || !(content instanceof PDFRawStream)) continue;
    const text = contentText([content]);
    const changes = [];
    let depth = 0;
    for (const op of contentOperations(text)) {
      if (op.value === 'Do' && op.operands[0]?.value.startsWith('/')) {
        const formRef = objects.get(key(op.operands[0].value.slice(1)));
        const form = doc.context.lookup(formRef);
        if (!(formRef instanceof PDFRef) || !(form instanceof PDFRawStream) ||
            form.dict.get(key('Subtype')) !== key('Form')) continue;
        if (used.has(formRef)) return false;
        const figure = splitFigure(form);
        if (!figure) continue;
        used.add(formRef);
        changes.push([op.start, op.start, figure.marker]);
        edits.push([formRef, form, figure.bytes]);
        depth++;
      } else if (op.value === 'BMC' || op.value === 'BDC') depth++;
      else if (op.value === 'EMC' && --depth < 0) return false;
    }
    if (depth !== 0) return false;
    if (changes.length) edits.push([ref, content, rewrittenContent(text, changes)]);
  }
  if (!edits.length) return false;
  for (const [ref, original, data] of edits) {
    const replacement = doc.context.flateStream(data);
    for (const [name, value] of original.dict.entries()) {
      if (!['/Length', '/Filter', '/DecodeParms'].includes(name.toString())) replacement.dict.set(name, value);
    }
    doc.context.assign(ref, replacement);
  }
  return true;
}

// Impress can export the right slide titles but leave their destinations
// empty when printing a slide range. Only fill an unambiguous flat outline.
function repairSlideBookmarks(doc) {
  const headings = [...outlineObjects(doc)];
  const pages = doc.getPages();
  if (headings.length !== pages.length || headings.some(entry => entry.depth !== 0)) return false;
  let changed = false;
  for (const [index, { node }] of headings.entries()) {
    if (node.has(key('A')) || node.has(key('Dest'))) continue;
    node.set(key('Dest'), doc.context.obj([pages[index].ref, key('Fit')]));
    changed = true;
  }
  return changed;
}

// Write the catalog language in the same pass as the optional Impress
// repair. Keep LibreOffice's archival metadata, output intents and fonts.
export async function finalizeOfficePdf(bytes, signal, { language, repairSlides, slideBookmarks }) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  signal?.throwIfAborted();
  const changed = repairSlides && repairSlideTags(doc, signal);
  const destinations = slideBookmarks && repairSlideBookmarks(doc);
  const previous = doc.catalog.lookup(key('Lang'))?.decodeText?.();
  if (language && language !== previous) doc.setLanguage(language);
  else if (!changed && !destinations) return bytes;
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false });
}

export function balanceSlideTags(bytes, signal) {
  return finalizeOfficePdf(bytes, signal, { repairSlides: true });
}
