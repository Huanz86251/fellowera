import { degrees } from 'pdf-lib';
import { applyCropChange } from '../page-crop-file.js';
import { appendPdfRevision } from './incremental-revision.js';
import { checkRevisionStructure, loadRevisionSource } from './revision-copy.js';

export async function writeCropRevision(qpdf, bytes, change, rotation) {
  const pdf = await loadRevisionSource(bytes);
  if (!pdf) throw new Error('The PDF cannot be saved with a crop revision.');
  const number = change?.page;
  const pages = pdf.getPages();
  if (!Number.isInteger(number) || number < 1 || number > pages.length) throw new Error('The selected page range changed.');
  const page = pages[number - 1];
  if (rotation !== undefined) {
    const before = (page.getRotation().angle % 360 + 360) % 360;
    if (rotation?.page !== number || rotation.objectNumber !== page.ref.objectNumber || rotation.before !== before ||
        ![0, 90, 180, 270].includes(rotation.after) || ![90, 270].includes((rotation.after - before + 360) % 360)) {
      throw new Error('The original page rotation could not be verified.');
    }
    page.setRotation(degrees(rotation.after));
  }
  if (applyCropChange(page, change) !== 'ready') throw new Error('The selected page crop could not be verified.');
  checkRevisionStructure(qpdf, bytes);
  const output = appendPdfRevision(bytes, pdf.context, [[page.ref, page.node]]);
  checkRevisionStructure(qpdf, output);
  return output;
}
