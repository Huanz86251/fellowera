import { PDFArray, PDFDict, PDFName, PDFNumber } from 'pdf-lib';
import { explicitDestinationOperands } from './bookmarks.js';
import { walkPdfObjects } from './pdf-object-graph.js';
import { loadRewritablePdf } from './rewritable-pdf.js';
import { tagValue } from './tagged-page-objects.js';

const name = PDFName.of;
const viewOperands = new Map(Object.entries(explicitDestinationOperands).map(([view, count]) => [name(view), count + 2]));
const pageData = ['AA', 'AF', 'B', 'Dur', 'Metadata', 'PieceInfo', 'PresSteps', 'Trans', 'VP'];

function hasPageData(node, key) {
  if (!node.has(name(key))) return false;
  if (key !== 'Trans' && key !== 'AA') return true;
  // A blank transition or additional-actions dictionary has no behavior to preserve.
  const value = tagValue(node, key);
  return !(value instanceof PDFDict) || value.keys().length > 0;
}

export async function openPageReview(bytes) {
  const result = await loadRewritablePdf(bytes);
  if (result.status === 'ready' && tagValue(result.pdf.catalog, 'AcroForm')?.has?.(name('XFA'))) return { status: 'xfa' };
  return result;
}

function referencedPages(pdf, pages) {
  const pageIndices = new Map(pages.flatMap(({ ref, node }, index) => [[ref, index], [node, index]]));
  const treeNodes = new Set(), memberships = new Set(), remote = new Set();
  for (const page of pages) {
    for (let node = page.node.Parent(); node && !treeNodes.has(node); node = tagValue(node, 'Parent')) {
      treeNodes.add(node);
      memberships.add(tagValue(node, 'Kids'));
    }
  }
  const objects = walkPdfObjects(pdf.context, () => {});
  for (const object of objects) {
    const kind = tagValue(object, 'S');
    if (kind === name('GoToR') || kind === name('GoToE')) remote.add(tagValue(object, 'D'));
  }
  const references = new Set();
  let numberedTarget = -1;
  for (const object of objects) {
    if (memberships.has(object)) continue;
    if (object instanceof PDFArray && !remote.has(object) && object.size() === viewOperands.get(object.lookup(1))) {
      const target = object.lookup(0);
      if (target instanceof PDFNumber && Number.isInteger(target.asNumber()) && pages[target.asNumber()]) {
        numberedTarget = Math.max(numberedTarget, target.asNumber());
      }
    }
    const items = object instanceof PDFDict ? object.values() : object instanceof PDFArray ? object.asArray() : [];
    for (const item of items) {
      if (pageIndices.has(item)) references.add(pageIndices.get(item));
    }
  }
  return { references, numberedTarget };
}

export function pageRemovalProtection(pdf, pages) {
  const { references, numberedTarget } = referencedPages(pdf, pages);
  return pages.map(({ node }, index) => {
    try {
      const annotations = tagValue(node, 'Annots');
      if (annotations && (!(annotations instanceof PDFArray) || annotations.size())) return 'annotations';
      if (node.has(name('StructParents')) || node.has(name('StructParent'))) return 'structure';
      if (references.has(index)) return 'referenced';
      if (index <= numberedTarget) return 'numbered-target';
      if (pageData.some((key) => hasPageData(node, key))) return 'page-data';
      return null;
    } catch { return 'unreadable'; }
  });
}
