import { PDFArray, PDFDict, PDFName, PDFRef } from 'pdf-lib';
import { readPdfCopyInput } from '../pdf-copy-worker.js';
import { loadRewritablePdf, saveRewritablePdf } from '../rewritable-pdf.js';

const name = PDFName.of;
const tabModes = new Map([['default', null], ['rows', 'R'], ['columns', 'C'], ['structure', 'S'], ['annotations', 'A'], ['widgets', 'W']]);

function writeWidgetSlots(pdf, page, { before, after }) {
  const refs = page.node.lookup(name('Annots'));
  const changed = new Set(before);
  const positions = [];
  const objects = new Map();
  const invalid = () => new Error('Form placements no longer match the reviewed order.');
  if (!(refs instanceof PDFArray) || before.length !== after.length || changed.size !== before.length ||
      new Set(after).size !== changed.size || !after.every((number) => changed.has(number))) throw invalid();

  for (let index = 0; index < refs.size(); index++) {
    const ref = refs.get(index);
    if (!(ref instanceof PDFRef) || !changed.has(ref.objectNumber)) continue;
    const widget = pdf.context.lookup(ref);
    if (!(widget instanceof PDFDict) || widget.lookup(name('Subtype')) !== name('Widget') ||
        ref.objectNumber !== before[positions.length]) throw invalid();
    positions.push(index);
    objects.set(ref.objectNumber, ref);
  }
  if (positions.length !== changed.size) throw invalid();
  const ordered = refs.asArray().slice();
  positions.forEach((position, index) => { ordered[position] = objects.get(after[index]); });
  page.node.set(name('Annots'), pdf.context.obj(ordered));
}

export async function prepareFormTabFile({ file, original, changes }) {
  const input = await readPdfCopyInput({ file, original });
  if (input.status !== 'ready') throw new Error('Tab order settings require an editable unsigned, unencrypted PDF within the size limit.');
  const { status, pdf } = await loadRewritablePdf(input.bytes);
  if (status !== 'ready') throw new Error('Tab order settings require an editable unsigned, unencrypted PDF.');
  const pages = pdf.getPages();
  let minimumVersion = 0;
  for (const { index, objectNumber, mode, sequence } of changes) {
    const page = pages[index];
    if (!tabModes.has(mode) || page?.ref.objectNumber !== objectNumber) {
      throw new Error('A page no longer matches the reviewed tab order.');
    }
    const tab = tabModes.get(mode);
    if (tab) page.node.set(name('Tabs'), name(tab));
    else page.node.delete(name('Tabs'));
    if (tab === 'A' || tab === 'W') minimumVersion = 2;
    if (sequence) writeWidgetSlots(pdf, page, sequence);
  }
  return { bytes: await saveRewritablePdf(pdf, { minimumVersion }) };
}
