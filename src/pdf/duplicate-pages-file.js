import { PDFDict, PDFName, PDFNumber } from 'pdf-lib';
import { normalizedPageBox } from './affine.js';
import { readerImagePixelLimit } from './engine-limits.js';
import { openPageReview, pageRemovalProtection } from './page-removal-safety.js';
import { walkPdfObjects } from './pdf-object-graph.js';
import { tagValue } from './tagged-page-objects.js';

function pageGeometry(page) {
  const boxes = [page.getMediaBox(), page.getCropBox(), page.getBleedBox(), page.getTrimBox(), page.getArtBox()]
    .map(normalizedPageBox);
  const boundaries = boxes.flatMap(({ x, y, width, height }) => [x, y, width, height]);
  const unit = tagValue(page.node, 'UserUnit');
  const userUnit = unit instanceof PDFNumber ? unit.asNumber() : 1;
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  if (boxes.some(({ width, height }) => width <= 0 || height <= 0) || userUnit <= 0 ||
      ![...boundaries, userUnit, rotation].every(Number.isFinite) || rotation % 90) return null;
  return JSON.stringify([...boundaries, userUnit, rotation]);
}

function renderableResources(pdf, resources, cache) {
  if (!resources) return true;
  if (cache.has(resources)) return cache.get(resources);
  let renderable = true;
  walkPdfObjects(pdf.context, (object) => {
    if (!(object instanceof PDFDict) || tagValue(object, 'Subtype') !== PDFName.of('Image')) return;
    const width = tagValue(object, 'Width'), height = tagValue(object, 'Height');
    if (!(width instanceof PDFNumber && height instanceof PDFNumber) || width.asNumber() <= 0 || height.asNumber() <= 0 ||
        width.asNumber() * height.asNumber() > readerImagePixelLimit) renderable = false;
  }, [resources]);
  cache.set(resources, renderable);
  return renderable;
}

export async function inspectRepeatedPages(bytes) {
  const { status, pdf } = await openPageReview(bytes);
  if (status !== 'ready') return { status };
  const pages = pdf.getPages();
  const protection = pageRemovalProtection(pdf, pages);
  const layers = pdf.catalog.has(PDFName.of('OCProperties'));
  const checkedResources = new WeakMap();
  return { status, rows: pages.map((page, index) => {
    let geometry = null;
    try {
      if (renderableResources(pdf, page.node.Resources(), checkedResources)) geometry = pageGeometry(page);
    } catch { /* Unreadable geometry or resources cannot establish a match. */ }
    return { page: index + 1, geometry, protection: protection[index] ?? (layers ? 'layers' : null) };
  }) };
}
