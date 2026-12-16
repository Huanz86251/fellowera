import { PDFName } from 'pdf-lib';
import { effectivePageCrop } from './affine.js';
import { applyScanAnnotations, scanAnnotationPlans } from './scan-annotations.js';
import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';
import { annotationInventory } from './annotation-appearance.js';
import { transformPageContents } from './page-content-transform.js';
import { transformPageDestinations } from './page-destination-transform.js';
import { transformPageTagLayout } from './tagged-page-layout.js';

const name = PDFName.of;
export { scanAngleLimit, scanPageLimit, scanCorrectionMatrix } from './scan-geometry.js';
import { scanAngleLimit, scanPageLimit, scanCorrectionMatrix } from './scan-geometry.js';

function pageIssue(page, inventory) {
  if ((page.node.Annots()?.asArray() ?? []).some((ref) => inventory.tracked.get(page.doc.context.lookup(ref)) === null)) return 'shared-annotation';
  try { scanAnnotationPlans(page); return null; }
  catch (issue) { return issue.message; }
}

export async function inspectScanCorrection(bytes, { pages: selected } = {}) {
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  const total = pdf.getPageCount();
  const pages = selected ?? Array.from({ length: Math.min(total, scanPageLimit) }, (_, index) => index + 1);
  if (!Array.isArray(pages) || pages.length > scanPageLimit || new Set(pages).size !== pages.length ||
    !pages.every((number) => Number.isInteger(number) && number >= 1 && number <= total)) throw new Error('Choose up to 1,200 valid page numbers.');
  const xfa = pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA'));
  const inventory = annotationInventory(pdf, () => true);
  return { status: 'ready', total, pages: pages.map((number) => {
    const page = pdf.getPage(number - 1);
    const crop = effectivePageCrop(page);
    return { page: number, crop, rotation: page.getRotation().angle,
      issue: !(crop.width > 0 && crop.height > 0) ? 'page-geometry' : xfa ? 'xfa' : pageIssue(page, inventory) };
  }) };
}

export async function straightenPdf(bytes, { angles, fit = true }, report) {
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  if (!Array.isArray(angles) || angles.length > scanPageLimit || typeof fit !== 'boolean') throw new Error('Choose up to 1,200 pages to straighten.');
  const seen = new Set(), plans = [];
  const inventory = annotationInventory(pdf, () => true);
  for (const [number, angle] of angles) {
    if (!Number.isInteger(number) || number < 1 || number > pdf.getPageCount() || seen.has(number)) throw new Error('The selected page range changed.');
    seen.add(number);
    const page = pdf.getPage(number - 1), crop = effectivePageCrop(page);
    const matrix = scanCorrectionMatrix(crop, angle, fit);
    if (Math.abs(angle) < .001) continue;
    if (pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA'))) throw new Error('This PDF uses an XFA form. Keep the original or use a static source.');
    let annotations;
    try {
      const issue = pageIssue(page, inventory);
      if (issue) throw new Error(issue);
      annotations = scanAnnotationPlans(page, matrix);
    }
    catch (issue) { throw new Error('Page ' + number + ' cannot be straightened: ' + issue.message + '. Keep this page unchanged or prepare a fixed form or review copy first.'); }
    plans.push({ page, number, crop, matrix, annotations });
  }
  if (!plans.length) return { status: 'same', bytes: new Uint8Array(bytes), changed: [] };
  report?.({ phase: 'apply', done: 0, total: plans.length });
  for (const [index, { page, crop, matrix, annotations }] of plans.entries()) {
    transformPageContents(page, matrix, crop);
    applyScanAnnotations(page, annotations, matrix, crop);
    report?.({ phase: 'apply', done: index + 1, total: plans.length });
  }
  report?.({ phase: 'write' });
  const matrices = new Map(plans.map(({ page, matrix }) => [page.ref.tag, matrix]));
  transformPageDestinations(pdf, matrices);
  transformPageTagLayout(pdf, matrices);
  return { status: 'ready', bytes: await saveRewritablePdf(pdf), changed: plans.map(({ number }) => number) };
}
