import { PDFDict, PDFName, PDFNumber, PDFRef, PDFStream } from 'pdf-lib';
import { appearancePlacement, paintPageObject, pdfGeometry, pdfRectangle } from './page-objects.js';
import { reviewOverflowBounds } from './review-appearance.js';
import { walkPdfObjects } from './pdf-object-graph.js';

const name = PDFName.of;
const off = name('Off');
const identity = [1, 0, 0, 1, 0, 0];
const annotationHiddenFlag = 2;
const annotationNoViewFlag = 32;
const hiddenOnScreen = annotationHiddenFlag | annotationNoViewFlag;
export const appearanceViewFlags = 8 | 16;
export const annotationPrintFlag = 4;

export function annotationFlags(dict) {
  const value = dict.lookup(name('F'));
  return value instanceof PDFNumber ? value.asNumber() : 0;
}

export function isPrintOnlyAnnotation(dict) {
  const printOnly = annotationNoViewFlag | annotationPrintFlag;
  return (annotationFlags(dict) & (annotationHiddenFlag | printOnly)) === printOnly;
}

export function annotationAppearance(dict, value) {
  const appearances = dict.lookup(name('AP'));
  if (!(appearances instanceof PDFDict)) return null;
  const normal = appearances.lookup(name('N'));
  if (normal instanceof PDFStream) return { stream: normal, ref: appearances.get(name('N')) };
  if (!(normal instanceof PDFDict)) return null;
  const stored = dict.lookup(name('AS'));
  const state = stored instanceof PDFName ? stored : value instanceof PDFName && normal.has(value) ? value : off;
  if (state !== off && value instanceof PDFName && state !== value) return null;
  const stream = normal.lookup(state);
  return stream instanceof PDFStream ? { stream, ref: normal.get(state), state } : null;
}

export function placementForAppearance(appearance, rectangle) {
  if (!appearance) return null;
  const { dict } = appearance.stream;
  const type = dict.lookup(name('Subtype'));
  if (type && type !== name('Form')) return null;
  const box = pdfRectangle(dict.lookup(name('BBox')));
  const matrix = dict.has(name('Matrix')) ? pdfGeometry(dict.lookup(name('Matrix')), 6) : identity;
  return box && matrix ? appearancePlacement(rectangle, box, matrix) : null;
}

export function annotationInventory(pdf, tracks) {
  const { context, catalog } = pdf;
  const tracked = new Map();
  const pages = pdf.getPages().map((page, index) => {
    const entries = (page.node.Annots()?.asArray() ?? []).map((ref, order) => {
      const dict = context.lookup(ref);
      const annotation = dict instanceof PDFDict;
      const entry = { ref, dict, order, page, number: index + 1,
        hidden: !annotation || Boolean(annotationFlags(dict) & hiddenOnScreen),
        rectangle: annotation ? pdfRectangle(dict.lookup(name('Rect'))) : null };
      if (annotation && tracks(dict)) tracked.set(dict, tracked.has(dict) ? null : entry);
      return entry;
    });
    return { page, entries };
  });
  const tags = new Map();
  const root = catalog.get(name('StructTreeRoot'));
  if (root) walkPdfObjects(context, (object) => {
    if (!(object instanceof PDFDict) || object.lookup(name('Type')) !== name('OBJR')) return;
    const target = object.lookup(name('Obj'));
    if (tracked.has(target)) tags.set(target, tags.has(target) ? null : object);
  }, [root]);
  return { tracked, pages, tags };
}

export function paintAnnotation(context, entry, appearance, matrix, prefix) {
  const { dict, rectangle, tag, parent, page } = entry;
  if (!appearance || !matrix) throw new Error('A selected item has no verified page appearance.');
  let ref = appearance.ref instanceof PDFRef ? appearance.ref : context.register(appearance.stream);
  const layer = dict.get(name('OC'));
  if (!tag && !layer && appearance.stream.dict.lookup(name('Subtype')) === name('Form')) return { ref, matrix, prefix };
  if (appearance.stream.dict.lookup(name('Subtype')) !== name('Form')) {
    const stream = appearance.stream.clone(context);
    stream.dict.set(name('Type'), name('XObject'));
    stream.dict.set(name('Subtype'), name('Form'));
    ref = context.register(stream);
  }
  const target = name('Appearance');
  const stream = context.contentStream(paintPageObject(target, matrix), {
    Type: 'XObject', Subtype: 'Form', BBox: rectangle, Resources: { XObject: { Appearance: ref } },
    ...(layer && { OC: layer }), ...(tag && { StructParent: parent }),
  });
  const painted = context.register(stream);
  if (tag) {
    // Entire Form XObjects can use the same OBJR and structure-parent association as annotations.
    tag.set(name('Obj'), painted);
    tag.set(name('Pg'), page.ref);
  }
  return { ref: painted, matrix: identity, prefix };
}

export function pageFingerprint({ pages }, removed = new Set()) {
  return pages.map(({ page, entries }) => ({ media: page.getMediaBox(), crop: page.getCropBox(), rotation: page.getRotation().angle,
    annotations: entries.filter(({ dict }) => !removed.has(dict) &&
      !(dict instanceof PDFDict && dict.lookup(name('Subtype')) === name('Popup') && removed.has(dict.lookup(name('Parent')))))
      .map(({ ref }) => ref instanceof PDFRef ? ref.tag : String(ref)) }));
}

export const pdfPageShape = (pdf) => JSON.stringify(pageFingerprint(annotationInventory(pdf, () => false)));

export function assertAnnotationOrder(pages, removed, overlapMessage) {
  let comparisons = 0;
  for (const { entries } of pages) {
    const last = entries.findLastIndex(({ dict }) => removed.has(dict));
    const retained = [];
    for (let index = 0; index <= last; index++) {
      const { dict, hidden, rectangle } = entries[index];
      // Retained print-only annotations still paint above anything moved into page content.
      if (!rectangle || (hidden && !isPrintOnlyAnnotation(dict)) || dict.lookup(name('Subtype')) === name('Popup')) continue;
      if (!removed.has(dict)) {
        retained.push(rectangle);
        const overflow = reviewOverflowBounds(dict, rectangle);
        if (overflow) retained.push(overflow);
      } else if (retained.some((earlier) => {
        if (++comparisons > 2_000_000) throw new Error('This selection contains too many overlapping page objects to verify.');
        return overlaps(rectangle, earlier);
      })) throw new Error(overlapMessage);
    }
  }
}

function overlaps(first, second) {
  return first[0] < second[2] && first[2] > second[0] && first[1] < second[3] && first[3] > second[1];
}
