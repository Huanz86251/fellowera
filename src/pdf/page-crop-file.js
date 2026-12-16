import { PDFDict, PDFName } from 'pdf-lib';
import { affineBounds, composeAffine, displayedPageFrame, effectivePageCrop, inverseAffine } from './affine.js';
import { annotationFlags, annotationPrintFlag, appearanceViewFlags } from './annotation-appearance.js';
import { containsPageBox, cropPageLimit, enclosePageBoxes, intersectPageBoxes, minimumCropSide, samePageBox, setPageCrop } from './page-crop.js';
import { pageUserUnit, pdfRectangle } from './page-objects.js';
import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const hiddenAnnotation = 2;
const screenHiddenAnnotation = 32;
const writeMinimumSide = minimumCropSide - .015;

function boxOf([x, y, right, bottom]) { return { x, y, width: right - x, height: bottom - y }; }

function cropFrame(page) {
  const { transform, width, height } = displayedPageFrame(page);
  const unit = pageUserUnit(page);
  const frame = { x: 0, y: 0, width: width * unit, height: height * unit };
  if (![frame.width, frame.height].every((side) => Number.isFinite(side) && side >= minimumCropSide)) throw new Error('page-geometry');
  const display = composeAffine([unit, 0, 0, -unit, 0, frame.height], transform);
  const native = inverseAffine(display);
  if (!native) throw new Error('page-geometry');
  const annotations = page.node.Annots()?.asArray() ?? [];
  if (annotations.length > 12_000) throw new Error('annotations');
  let protectedArea = null;
  for (const ref of annotations) {
    const entry = page.node.context.lookup(ref);
    if (!(entry instanceof PDFDict)) throw new Error('annotations');
    const flags = annotationFlags(entry);
    if ((flags & hiddenAnnotation) || (flags & screenHiddenAnnotation) && !(flags & annotationPrintFlag) ||
        entry.lookup(name('Subtype')) === name('Popup')) continue;
    const rect = pdfRectangle(entry.lookup(name('Rect')));
    if (!rect || flags & appearanceViewFlags) throw new Error('annotations');
    const visible = intersectPageBoxes(frame, boxOf(affineBounds(display, rect)));
    protectedArea = enclosePageBoxes(protectedArea, visible);
  }
  return { frame, native, unit, protectedArea };
}

function hasXfa(pdf) { return pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA')); }

export function applyCropChange(source, { page, box }) {
  const { frame, native, unit, protectedArea } = cropFrame(source);
  if (!box || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(box[key])) ||
      box.width < writeMinimumSide || box.height < writeMinimumSide || !containsPageBox(frame, box)) {
    throw new Error(`Page ${page} has an invalid crop.`);
  }
  if (!containsPageBox(box, protectedArea)) return 'annotation-crop';
  if (samePageBox(frame, box)) return 'same';
  const raw = affineBounds(native, [box.x, box.y, box.x + box.width, box.y + box.height]);
  setPageCrop(source, boxOf(raw), effectivePageCrop(source), writeMinimumSide / unit);
  return 'ready';
}

export async function inspectPageCrops(bytes) {
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  if (hasXfa(pdf)) return { status: 'xfa' };
  const pages = pdf.getPages().map((source, index) => {
    try {
      const { frame, protectedArea } = cropFrame(source);
      return { page: index + 1, frame, protectedArea };
    } catch (issue) { return { page: index + 1, issue: issue.message === 'annotations' ? 'annotations' : 'geometry' }; }
  });
  return { status, pages };
}

export async function cropPdfPages(bytes, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > cropPageLimit ||
      new Set(changes.map(({ page }) => page)).size !== changes.length) throw new Error('Choose a valid page range.');
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  if (hasXfa(pdf)) return { status: 'xfa' };
  const all = pdf.getPages();
  const updated = [];
  for (const change of changes) {
    const { page } = change;
    if (!Number.isInteger(page) || page < 1 || page > all.length) throw new Error('The selected page range changed.');
    const result = applyCropChange(all[page - 1], change);
    if (result === 'annotation-crop') return { status: result, page };
    if (result === 'ready') updated.push(page);
  }
  if (!updated.length) return { status: 'same' };
  return { status, bytes: await saveRewritablePdf(pdf), updated };
}
