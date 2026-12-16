import { PDFDict, PDFName, PDFPage } from 'pdf-lib';
import { displayedPageFrame } from './affine.js';
import { annotationInventory } from './annotation-appearance.js';
import { retargetPageDestinations } from './page-extract-links.js';
import { readPageLabelSections, writePageLabelSections } from './page-label-file.js';
import { compactPageLabelSections, formatPageLabel, isPhysicalPageLabels, projectPageLabelSections } from './pdf-page-labels.js';
import { prunePdfObjects } from './pdf-object-graph.js';
import { pdfRectangle } from './page-objects.js';
import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';
import { spreadBoundary, spreadBoxes, spreadSelectionLimit, spreadSourceLimit } from './spread-plan.js';
import { isolateSpreadText } from './spread-text.js';
import { annotationEntries } from './tagged-page-objects.js';

const name = PDFName.of;
const copyLimit = 128 * 1024 * 1024;
const pageBoxes = ['BleedBox', 'TrimBox', 'ArtBox'];
const interactive = ['Widget', 'Screen', 'Movie', 'RichMedia', '3D'];

function spreadPage(page, tagged, inventory) {
  let frame;
  try { frame = displayedPageFrame(page); }
  catch { return { width: 0, height: 0, issue: 'geometry' }; }
  const annotations = page.node.Annots();
  const definitions = annotations?.size() <= 12_000 ? annotationEntries(page) : [];
  const issue = tagged || page.node.has(name('StructParents')) || definitions.some(({ dict }) => dict.has(name('StructParent'))) ? 'tags' :
    annotations && (annotations.size() !== definitions.length || definitions.some(({ dict }) => inventory.tracked.get(dict) === null)) ? 'annotations' :
    definitions.some(({ dict }) => interactive.some((type) => dict.lookup(name('Subtype')) === name(type))) ? 'interactive' : null;
  return { width: frame.width, height: frame.height, issue, frame, definitions };
}

function documentIssue(pdf) {
  if (pdf.getPageCount() > spreadSourceLimit) return 'too-many-pages';
  const form = pdf.catalog.lookup(name('AcroForm'));
  if (form instanceof PDFDict && form.has(name('XFA'))) return 'xfa';
  return null;
}

export async function inspectSpreadFile(bytes) {
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  const issue = documentIssue(pdf);
  if (issue) return { status: issue };
  const tagged = pdf.catalog.has(name('StructTreeRoot'));
  const inventory = annotationInventory(pdf, () => true);
  return { status: 'ready', pages: pdf.getPages().map((page) => {
    const { width, height, issue } = spreadPage(page, tagged, inventory);
    return { width, height, issue };
  }) };
}

function assignAnnotations(definitions, boxes) {
  const { axis, point, forward } = spreadBoundary(boxes);
  const regions = [[], []], sideByRef = new Map();
  for (const record of definitions) {
    const rectangle = pdfRectangle(record.dict.lookup(name('Rect')));
    if (!rectangle) throw new Error('The annotation bounds could not be read.');
    if (rectangle[axis] < point && rectangle[axis + 2] > point) {
      throw new Error('The cut crosses a link or annotation. Move it away from the mark.');
    }
    const half = (rectangle[axis + 2] <= point) === forward ? 0 : 1;
    regions[half].push(record);
    if (sideByRef.has(record.ref)) throw new Error('This page has shared annotations.');
    sideByRef.set(record.ref, half);
  }
  for (const [half, records] of regions.entries()) {
    for (const { dict } of records) {
      for (const key of ['Popup', 'Parent', 'IRT']) {
        const target = dict.get(name(key));
        if (target && sideByRef.get(target) !== half) throw new Error('A group of linked notes crosses the cut.');
      }
    }
  }
  return regions;
}

function duplicatePage(pdf, page, index) {
  const clone = page.node.clone();
  for (const key of ['MediaBox', 'CropBox', 'Rotate']) {
    const value = page.node.getInheritableAttribute(name(key));
    if (value) clone.set(name(key), value);
  }
  const resources = page.node.Resources();
  if (resources instanceof PDFDict) {
    // Native regeneration writes resource bindings. Give each half its own dictionaries.
    for (const leaf of [page.node, clone]) {
      const local = resources.clone();
      for (const [key, reference] of resources.entries()) {
        const entries = pdf.context.lookup(reference);
        if (entries instanceof PDFDict) local.set(key, entries.clone());
      }
      leaf.set(name('Resources'), local);
    }
  }
  const reference = pdf.context.register(clone);
  return pdf.insertPage(index, PDFPage.of(clone, reference, pdf));
}

function setAnnotations(page, annotations) {
  const { context } = page.doc;
  if (!annotations.length) page.node.delete(name('Annots'));
  else page.node.set(name('Annots'), context.obj(annotations.map(({ dict, ref }) => {
    dict.set(name('P'), page.ref);
    return ref;
  })));
}

function setHalfBox(page, box) {
  const [left, bottom, right, top] = box;
  const others = pageBoxes.map((key) => [key, pdfRectangle(page.node.lookup(name(key)))]);
  page.setMediaBox(left, bottom, right - left, top - bottom);
  page.setCropBox(left, bottom, right - left, top - bottom);
  for (const [key, bounds] of others) {
    if (!bounds) continue;
    const [x, y, endX, endY] = [Math.max(left, bounds[0]), Math.max(bottom, bounds[1]), Math.min(right, bounds[2]), Math.min(top, bounds[3])];
    if (endX <= x || endY <= y) page.node.delete(name(key));
    else page.node.set(name(key), page.doc.context.obj([x, y, endX, endY]));
  }
  page.node.delete(name('Thumb'));
}

function spreadDestination({ boxes, halves, first }, view, coordinates) {
  const { axis, point, forward } = spreadBoundary(boxes);
  const [x, y] = coordinates;
  let coordinate;
  if (view === 'XYZ') coordinate = coordinates[axis];
  if (view === 'FitR' && coordinates.every((number) => number !== null)) coordinate = (coordinates[axis] + coordinates[axis + 2]) / 2;
  if (axis === 0 && ['FitV', 'FitBV'].includes(view) || axis === 1 && ['FitH', 'FitBH'].includes(view)) coordinate = x;
  const side = coordinate == null ? first : ((coordinate < point) === forward ? 0 : 1);
  const box = boxes[side];
  const inside = (value, index) => value === null ? null : Math.min(box[index + 2], Math.max(box[index], value));
  const values = view === 'XYZ' ? [inside(x, 0), inside(y, 1), coordinates[2]] : view === 'FitR' ?
    [inside(x, 0), inside(y, 1), inside(coordinates[2], 0), inside(coordinates[3], 1)] : coordinates;
  return { ref: halves[side].ref, coordinates: values };
}

export async function prepareSpreadFile(runtime, bytes, { selected, axis, reverse }, report) {
  const opened = await loadRewritablePdf(bytes);
  if (opened.status !== 'ready') return { status: opened.status };
  const { pdf } = opened;
  const issue = documentIssue(pdf);
  if (issue) return { status: issue };
  const sources = pdf.getPages();
  if (!Array.isArray(selected) || !selected.length || selected.length > spreadSelectionLimit || typeof reverse !== 'boolean' ||
    selected.some(([page], index) => !Number.isInteger(page) || !sources[page - 1] || (index > 0 && page <= selected[index - 1][0]))) {
    throw new Error('Choose a valid range of source pages to split.');
  }
  const settings = new Map(selected), targets = new Map(), copies = [], mapping = [];
  const tagged = pdf.catalog.has(name('StructTreeRoot'));
  const inventory = annotationInventory(pdf, () => true);
  const labels = readPageLabelSections(pdf, sources.length);
  report?.({ phase: 'split', done: 0, total: selected.length });
  for (const [index, page] of sources.entries()) {
    const source = index + 1, output = index + targets.size;
    mapping.push({ from: source, to: output });
    if (!settings.has(source)) continue;
    try {
      const row = spreadPage(page, tagged, inventory);
      if (row.issue) throw new Error('Keep this source page together to retain its original structure.');
      const boxes = spreadBoxes(row.frame, axis, settings.get(source));
      const annotations = assignAnnotations(row.definitions, boxes);
      const duplicate = duplicatePage(pdf, page, output + 1);
      const first = reverse ? 1 : 0, halves = reverse ? [duplicate, page] : [page, duplicate];
      for (let side = 0; side < halves.length; side++) setAnnotations(halves[side], annotations[side]);
      targets.set(page.ref, { boxes, halves, first });
      copies.push({ index: output, boxes, half: first, source }, { index: output + 1, boxes, half: 1 - first, source });
      report?.({ phase: 'split', done: targets.size, total: selected.length });
    } catch (error) { throw new Error('Page ' + source + ': ' + error.message); }
  }
  report?.({ phase: 'write' });
  retargetPageDestinations(pdf, targets, spreadDestination);
  if (!isPhysicalPageLabels(labels)) {
    const output = projectPageLabelSections(labels, mapping).flatMap((label, index) => {
      if (!settings.has(index + 1)) return [label];
      const value = formatPageLabel(label, label.firstPage + 1);
      return [0, 1].map((offset) => ({ firstPage: label.firstPage + offset, style: null, firstNumber: 1, prefix: value + '.' + (offset + 1) }));
    });
    writePageLabelSections(pdf, compactPageLabelSections(output));
  }
  const staged = await saveRewritablePdf(pdf);
  if (staged.byteLength > copyLimit) return { status: 'too-large' };
  const text = isolateSpreadText(runtime, staged, copies);
  if (text.byteLength > copyLimit) return { status: 'too-large' };
  const result = text === staged ? pdf : (await loadRewritablePdf(text)).pdf;
  if (!result || result.getPageCount() !== sources.length + targets.size) throw new Error('The number of reading pages could not be verified.');
  for (const { index, boxes, half } of copies) setHalfBox(result.getPage(index), boxes[half]);
  prunePdfObjects(result.context);
  const output = await saveRewritablePdf(result);
  return output.byteLength > copyLimit ? { status: 'too-large' } : { status: 'ready', total: result.getPageCount(), bytes: output };
}
