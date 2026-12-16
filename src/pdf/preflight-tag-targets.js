import { PDFArray, PDFDict, PDFName, PDFNumber } from 'pdf-lib';
import { structureParentEntries, tagDictionary, tagList, taggedPageObjects, tagValue } from './tagged-page-objects.js';

const key = PDFName.of;

function integer(value) {
  const index = value instanceof PDFNumber ? value.asNumber() : -1;
  return Number.isSafeInteger(index) && index >= 0 ? index : -1;
}

function rectangle(value) {
  if (!(value instanceof PDFArray) || value.size() !== 4) return undefined;
  const box = value.asArray().map((item) => value.context.lookup(item)?.asNumber?.());
  return box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3] ? box : undefined;
}

function layoutAttribute(tag, field, read) {
  for (const item of tagList(tagValue(tag, 'A')).toReversed()) {
    const attribute = tag.context.lookup(item);
    if (tagValue(attribute, 'O') !== key('Layout')) continue;
    const value = read(tagValue(attribute, field));
    if (value !== undefined) return value;
  }
}

export function layoutTagBounds(tag) {
  return layoutAttribute(tag, 'BBox', rectangle);
}

export function layoutTagWidth(tag) {
  return layoutAttribute(tag, 'Width', (value) => {
    const width = value instanceof PDFNumber && value.asNumber();
    if (Number.isFinite(width) && width > 0) return width;
  });
}

export function preflightTagTargets(pdf, pages) {
  const tree = tagValue(pdf.catalog, 'StructTreeRoot');
  const byPage = new Map(pages.map(({ node }, index) => [node, index + 1]));
  const objects = new Map();
  let parents;
  function resolvePage(tag, inherited) {
    return tag.has(key('Pg')) ? byPage.get(tagValue(tag, 'Pg')) : inherited;
  }
  function pageObjects(page) {
    if (!objects.has(page)) objects.set(page, taggedPageObjects(page));
    return objects.get(page);
  }
  function target(tag, operand, inherited) {
    const content = tag.context.lookup(operand);
    const kind = tagValue(content, 'Type');
    const page = content instanceof PDFDict ? resolvePage(content, inherited) : inherited;
    if (!page) return null;
    const pageObject = pages[page - 1];
    parents ??= structureParentEntries(tree);
    if (kind === key('OBJR')) {
      const object = tagDictionary(tagValue(content, 'Obj'));
      const scope = integer(tagValue(object, 'StructParent'));
      if (!object || !pageObjects(pageObject).has(object) || pdf.context.lookup(parents.get(scope)) !== tag) return null;
      return { page, scope, bounds: rectangle(tagValue(object, 'Rect')) };
    }
    if (!(content instanceof PDFNumber) && kind !== key('MCR')) return null;
    const mcid = integer(content instanceof PDFNumber ? content : tagValue(content, 'MCID'));
    const stream = tagDictionary(tagValue(content, 'Stm'));
    if (content instanceof PDFDict && content.has(key('Stm')) && (!stream || !pageObjects(pageObject).has(stream))) return null;
    const form = tagValue(stream, 'Subtype') === key('Form');
    const scope = integer(tagValue(form ? stream : pageObject.node, 'StructParents'));
    const entries = pdf.context.lookup(parents.get(scope));
    if (mcid === -1 || !(entries instanceof PDFArray) || mcid >= entries.size() || entries.lookup(mcid) !== tag) return null;
    return { page, scope, mcid, form };
  }
  return { resolvePage, target };
}

export function preflightTagPlaces(entry) {
  const places = new Map();
  function place(page) {
    if (!places.has(page)) places.set(page, { page, marks: [], rectangles: [] });
    return places.get(page);
  }
  function visit(node, role) {
    const { anchor, bounds, page } = node;
    if (page && bounds && place(page).rectangles.length < 192) place(page).rectangles.push(bounds);
    if (anchor) {
      const item = place(anchor.page);
      if (anchor.bounds && item.rectangles.length < 192) item.rectangles.push(anchor.bounds);
      if (anchor.mcid != null && item.marks.length < 192) item.marks.push({ mcid: anchor.mcid, form: anchor.form, role });
    }
    for (const child of node.children) visit(child, node.displayRole);
  }
  visit(entry);
  return [...places.values()].sort((a, b) => a.page - b.page);
}
