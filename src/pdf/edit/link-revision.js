import { OBJECT_NUMBER_CEILING } from '@embedpdf/engine-core';
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { displayedPageFrame } from '../affine.js';
import { pdfGeometry, pdfRectangle } from '../page-objects.js';
import { authoredLinkHref } from '../pdf-link-url.js';
import { appendPdfRevision, nextPdfRevisionObjectNumber } from './incremental-revision.js';
import { checkRevisionStructure, loadRevisionSource } from './revision-copy.js';

const name = PDFName.of;
const maxLinks = 64;
const maxAnnotations = 4000;
const maxSourceBytes = 32 * 1024 * 1024;
const annotsKey = name('Annots');
const validBox = (box) => box?.length === 4 && box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3];
const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const inside = (inner, outer) => inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];

function quadBounds(quads, offset) {
  const [x1, y1, x2, y2, x3, y3, x4, y4] = quads.slice(offset, offset + 8);
  return [Math.min(x1, x2, x3, x4), Math.min(y1, y2, y3, y4), Math.max(x1, x2, x3, x4), Math.max(y1, y2, y3, y4)];
}

function retainedAnnotations(page) {
  const { node, ref } = page;
  // Only a direct page-owned array can be extended while retaining the original links and widgets by reference.
  const array = node.get(annotsKey, true);
  if (array === undefined) return { refs: [], occupied: [] };
  if (!(array instanceof PDFArray) || array.size() > maxAnnotations) return null;
  const refs = array.asArray();
  if (new Set(refs).size !== refs.length) return null;
  const occupied = [];
  for (const annotationRef of refs) {
    if (!(annotationRef instanceof PDFRef)) return null;
    const annotation = node.context.lookup(annotationRef);
    if (!(annotation instanceof PDFDict)) return null;
    const type = annotation.lookup(name('Subtype'));
    const owner = annotation.get(name('P'), true);
    if (!(type instanceof PDFName) || owner !== undefined && owner !== ref) return null;
    const rect = pdfRectangle(annotation.lookup(name('Rect')));
    if (!rect) return null;
    if (validBox(rect)) occupied.push(rect);
    const raw = annotation.get(name('QuadPoints'), true);
    if (raw === undefined) {
      if (type === name('Link') && !validBox(rect)) return null;
      continue;
    }
    const quads = node.context.lookup(raw);
    if (!(quads instanceof PDFArray) || !quads.size() || quads.size() % 8 || occupied.length + quads.size() / 8 > maxAnnotations) return null;
    const points = pdfGeometry(quads, quads.size());
    if (!points) return null;
    for (let offset = 0; offset < points.length; offset += 8) {
      const box = quadBounds(points, offset);
      if (!validBox(box)) return null;
      occupied.push(box);
    }
  }
  return { refs, occupied };
}

function verifySelection(links, crop, occupied) {
  const retained = [...occupied];
  for (const { rect, href, text } of links) {
    if (!Array.isArray(rect) || !validBox(rect) || !inside(rect, crop) || retained.some((box) => overlaps(rect, box))) {
      throw new Error('The selected PDF link area changed or overlaps another annotation.');
    }
    // Match the selected printed wording to its canonical target. Exclude PDF literal-string delimiters from the URI.
    if (typeof href !== 'string' || typeof text !== 'string' || !/^https?:\/\/[!-~]+$/iu.test(text) ||
        /[()\\]/u.test(href) || authoredLinkHref('website', text) !== href) {
      throw new Error('The selected PDF web address could not be verified.');
    }
    retained.push(rect);
  }
}

export async function writeLinkRevision(qpdf, originalBytes, { page: pageNumber, links } = {}) {
  const bytes = originalBytes instanceof ArrayBuffer ? new Uint8Array(originalBytes) : originalBytes;
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxSourceBytes ||
      !Number.isSafeInteger(pageNumber) || pageNumber <= 0 || pageNumber > OBJECT_NUMBER_CEILING ||
      !Array.isArray(links) || !links.length || links.length > maxLinks) {
    throw new Error('The requested PDF link revision is unavailable.');
  }
  const pdf = await loadRevisionSource(bytes);
  if (!pdf) throw new Error('The PDF cannot be saved with a link revision.');
  const matching = pdf.getPages().filter(({ ref }) => ref.objectNumber === pageNumber);
  const [page] = matching;
  // The editor identifies the object number. The original page tree supplies its active generation.
  const generation = page?.ref.generationNumber;
  if (matching.length !== 1 || !Number.isInteger(generation) || generation < 0 || generation >= 65_535) {
    throw new Error('The original link page could not be verified.');
  }
  const annotations = retainedAnnotations(page);
  if (!annotations) throw new Error('The existing PDF annotation areas could not be verified.');
  const crop = displayedPageFrame(page).bounds;
  verifySelection(links, crop, annotations.occupied);

  checkRevisionStructure(qpdf, bytes);
  const { context } = pdf;
  const firstObject = nextPdfRevisionObjectNumber(bytes, context);
  if (firstObject + 2 * links.length > OBJECT_NUMBER_CEILING) throw new Error('The PDF has no available link object numbers.');
  const newRefs = [];
  const updates = [];
  for (const [index, { rect, href, text }] of links.entries()) {
    const ref = PDFRef.of(firstObject + index * 2);
    const action = PDFRef.of(ref.objectNumber + 1);
    const link = context.obj({ Type: 'Annot', Subtype: 'Link', P: page.ref, Rect: rect, Border: [0, 0, 0], F: 4,
      Contents: PDFHexString.fromText(text), A: action });
    const uri = context.obj({ S: 'URI', URI: PDFString.of(href) });
    context.assign(ref, link);
    context.assign(action, uri);
    updates.push([ref, link], [action, uri]);
    newRefs.push(ref);
  }
  const changedPage = page.node.clone(context);
  changedPage.set(annotsKey, context.obj([...annotations.refs, ...newRefs]));
  const revised = appendPdfRevision(bytes, context, [[page.ref, changedPage], ...updates]);
  if (revised.length <= bytes.length || bytes.some((byte, index) => byte !== revised[index])) {
    throw new Error('The original PDF revision could not be preserved.');
  }
  checkRevisionStructure(qpdf, revised);
  return { bytes: revised, annotations: newRefs.map(({ objectNumber }) => objectNumber) };
}
