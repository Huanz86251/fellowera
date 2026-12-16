import { degrees } from 'pdf-lib';
import { appendPdfRevision } from './incremental-revision.js';
import { checkRevisionStructure, loadRevisionSource } from './revision-copy.js';

export async function writeRotationRevision(qpdf, bytes, layout) {
  const pdf = await loadRevisionSource(bytes);
  if (!pdf) throw new Error('The PDF cannot be saved with a rotation revision.');
  const pages = pdf.getPages();
  if (pages.length !== layout.length) throw new Error('The original page layout changed.');
  const updates = [];
  for (const [index, page] of pages.entries()) {
    const { number, rotation } = layout[index];
    if (page.ref.objectNumber !== number || ![0, 90, 180, 270].includes(rotation)) throw new Error('The original page layout changed.');
    const original = page.getRotation().angle;
    if ((original % 360 + 360) % 360 === rotation) continue;
    page.setRotation(degrees(rotation));
    updates.push([page.ref, page.node]);
  }
  if (!updates.length) throw new Error('There is no new rotation to save.');
  checkRevisionStructure(qpdf, bytes);
  const output = appendPdfRevision(bytes, pdf.context, updates);
  checkRevisionStructure(qpdf, output);
  return output;
}
