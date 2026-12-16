import { QpdfObjectCountWarning, qpdfObjectEdits, qpdfObjectKey } from './qpdf-json.js';
import { loadRewritablePdf, pdfVersion } from './rewritable-pdf.js';

function applyObjectPlans(edits, targets, options) {
  const [info, original] = edits.read(...new Set(targets.flatMap(({ id, reads = [] }) => [id, ...reads])));
  const originalValue = (ref) => original[qpdfObjectKey(ref)]?.value;
  const patch = Object.create(null);
  let objectNumber = info.maxobjectid;
  function addObject(value) {
    if (!Number.isSafeInteger(objectNumber) || objectNumber < 1 || objectNumber >= 2_147_483_646) {
      throw new Error('The PDF has no available object number.');
    }
    const id = `${++objectNumber} 0 R`;
    patch[qpdfObjectKey(id)] = { value };
    return id;
  }
  for (const { id, update } of targets) {
    const reference = qpdfObjectKey(id);
    const previous = (patch[reference] ?? original[reference])?.value;
    if (!previous || typeof previous !== 'object') throw new Error('The selected PDF object is unavailable.');
    patch[reference] = { value: update(previous, originalValue, addObject) };
  }
  return edits.apply(patch, options);
}

export async function writePreflightObjectCopy(qpdf, bytes, prepare) {
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (!pdf) return { status };
  const version = pdfVersion(pdf);
  if (version < 1.4) return { status: 'version' };
  const pages = pdf.getPages();
  const { plans, counts } = prepare(pdf, pages);
  const edits = qpdfObjectEdits(qpdf, bytes);
  async function parseCopy(copy) {
    const { pdf: parsed } = await loadRewritablePdf(copy);
    if (!parsed || pdfVersion(parsed) !== version || parsed.context.header.toString() !== pdf.context.header.toString() ||
        parsed.getPageCount() !== pages.length) throw new Error('The corrected PDF did not pass the readback check.');
    return parsed;
  }
  const verify = (copy) => plans.every((plan) => plan.verify(copy, copy.getPages()));
  let written;
  try { written = applyObjectPlans(edits, plans.flatMap((plan) => plan.edits)); }
  catch (error) { if (!(error instanceof QpdfObjectCountWarning)) throw error; }
  if (!written || !verify(await parseCopy(written))) {
    // A source xref surplus or an older compressed object can require expansion. Match each original target again.
    const normalized = edits.normalize();
    const source = await parseCopy(normalized);
    const remapped = plans.map((plan) => plan.relocate(source, source.getPages()));
    if (remapped.some((items) => !items)) throw new Error('The selected objects could not be matched in the normalized copy.');
    written = applyObjectPlans(qpdfObjectEdits(qpdf, normalized), remapped.flat(),
      { objectStreams: version >= 1.5 ? 'generate' : 'disable' });
    if (!verify(await parseCopy(written))) throw new Error('The saved PDF did not pass the readback check.');
  }
  return { status: 'ready', bytes: written, counts };
}
