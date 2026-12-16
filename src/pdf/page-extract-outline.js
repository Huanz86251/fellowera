import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import { webLink } from '../data/json.js';
import { selectSourceBookmarks } from './bookmarks.js';
import { extractedPageDestinations, simpleLocalDestination } from './page-extract-links.js';
import { decodePdfTextString } from './pdf-object-graph.js';
import { pdfVersion } from './rewritable-pdf.js';
import { tagValue } from './tagged-page-objects.js';

const name = PDFName.of;
const uriText = (object) => object instanceof PDFString || object instanceof PDFHexString ? object.decodeText() : undefined;
const number = (object) => object instanceof PDFNumber ? object.asNumber() : 0;
export { simpleLocalDestination } from './page-extract-links.js';

export function* outlineObjects(pdf) {
  const root = tagValue(pdf.catalog, 'Outlines');
  if (!root) return;
  if (!(root instanceof PDFDict)) throw new DOMException('The source bookmark tree could not be read.', 'ExtractBookmarksError');
  const seen = new Set();
  const pending = [{ ref: root.get(name('First')), parentId: null, depth: 0 }];
  while (pending.length) {
    const { ref, parentId, depth } = pending.pop();
    const node = pdf.context.lookup(ref);
    if (!node) continue;
    if (!(node instanceof PDFDict) || depth >= 128 || seen.size >= 50_000 || seen.has(node)) {
      throw new DOMException('The complete source bookmark list is unavailable.', 'ExtractBookmarksError');
    }
    const id = seen.size;
    seen.add(node);
    yield { node, ref, id, parentId, depth };
    pending.push({ ref: node.get(name('Next')), parentId, depth });
    pending.push({ ref: node.get(name('First')), parentId: id, depth: depth + 1 });
  }
}

export function inspectDirectBookmarks(pdf, candidates) {
  if (!candidates.length) return [];
  const expected = new Map(candidates.map(({ objectNumber, target }) => [objectNumber, target]));
  const pages = pdf.getPages();
  const resolve = extractedPageDestinations(pdf, pdf, pages.map((_, index) => index + 1));
  const confirmed = [];
  for (const { node, ref } of outlineObjects(pdf)) {
    if (!(ref instanceof PDFRef) || ref.generationNumber !== 0 || !expected.has(ref.objectNumber)) continue;
    const destination = simpleLocalDestination(node);
    const target = destination instanceof PDFArray && destination.get(0);
    if (target instanceof PDFRef && target.objectNumber === expected.get(ref.objectNumber) && resolve(destination)) {
      confirmed.push(ref.objectNumber);
    }
  }
  return confirmed;
}

function readExtractedBookmarks(pdf, resolve) {
  const utf8Allowed = pdfVersion(pdf) === 2;
  const items = [];
  for (const { node, id, parentId, depth } of outlineObjects(pdf)) {
    const title = decodePdfTextString(tagValue(node, 'Title'), utf8Allowed);
    if (title === undefined) throw new DOMException('The complete source bookmark list is unavailable.', 'ExtractBookmarksError');
    const action = tagValue(node, 'A'), kind = tagValue(action, 'S');
    const direct = tagValue(node, 'Dest');
    const destination = resolve(direct ?? (kind === name('GoTo') ? tagValue(action, 'D') : undefined));
    const url = kind === name('URI') ? uriText(tagValue(action, 'URI')) : undefined;
    const color = tagValue(node, 'C');
    const rgb = color instanceof PDFArray ? color.asArray().map((raw) => color.context.lookup(raw)) : [];
    const availability = destination ? 'link' : kind && kind !== name('GoTo') ? 'external' :
      direct || action ? 'unresolved' : 'heading';
    items.push({ id, parentId, depth, title, availability, pageNumber: destination?.pageNumber, destination: destination?.view,
      href: url && webLink(url), flags: number(tagValue(node, 'F')) & 3, open: number(tagValue(node, 'Count')) >= 0,
      rgb: rgb.length === 3 && rgb.every((value) => value instanceof PDFNumber && number(value) >= 0 && number(value) <= 1) ? rgb : undefined });
  }
  return items;
}

export function readNativePageBookmarks(pdf) {
  const pages = pdf.getPages().map((_, index) => index + 1);
  return readExtractedBookmarks(pdf, extractedPageDestinations(pdf, pdf, pages));
}

export function splitSourceBookmarks(pdf) {
  return { pageCount: pdf.getPageCount(), bookmarks: readNativePageBookmarks(pdf)
    .filter(({ parentId, pageNumber }) => parentId === null && pageNumber !== undefined)
    .map(({ title, pageNumber }) => ({ title, pageNumber })) };
}

export function canPrependPageBookmark(pdf) {
  const root = pdf.catalog.get(name('Outlines'));
  const outline = pdf.context.lookup(root);
  if (!(root instanceof PDFRef) || !(outline instanceof PDFDict)) return false;
  const first = outline.get(name('First')), last = outline.get(name('Last'));
  const node = pdf.context.lookup(first);
  return first instanceof PDFRef && last instanceof PDFRef && node instanceof PDFDict &&
    node.get(name('Parent')) === root && !node.has(name('Prev'));
}

export function prependPageBookmark(pdf, items, title, page) {
  if (!canPrependPageBookmark(pdf)) throw new Error('The existing bookmark tree could not accept a new first item.');
  const { catalog, context } = pdf;
  const root = catalog.get(name('Outlines')), outline = context.lookup(root);
  const first = outline.get(name('First'));
  const next = context.register(context.obj({
    Title: PDFHexString.fromText(title), Parent: root, Next: first, Dest: [page.ref, name('Fit')],
  }));
  const visibleParents = new Set([null]);
  let count = 1;
  for (const item of items) {
    if (!visibleParents.has(item.parentId)) continue;
    count++;
    if (item.open) visibleParents.add(item.id);
  }
  context.lookup(first).set(name('Prev'), next);
  outline.set(name('First'), next);
  outline.set(name('Count'), PDFNumber.of(count));
}

export function copySelectedBookmarks(source, output, indices, resolve) {
  return writePdfBookmarks(output, selectSourceBookmarks(readExtractedBookmarks(source, resolve), indices, 'keep'));
}

export function selectCopiedBookmarks(source, output, mapping, resolve, mode, filename, prefix) {
  const items = mode === 'files' || mode === 'none' ? [] : readExtractedBookmarks(source, resolve);
  const kept = selectSourceBookmarks(items, mapping.map(({ from }) => from), mode, filename);
  return kept.map((item) => ({ ...item, id: prefix + ':' + item.id,
    parentId: item.parentId == null ? null : prefix + ':' + item.parentId,
    destination: item.id === 'source' ? [output.getPage(mapping[0].to).ref, name('Fit')] : item.destination }));
}

export function writePdfBookmarks(output, kept) {
  if (!kept.length) return 0;
  const { context, catalog } = output;
  const root = context.nextRef();
  const refs = new Map(), groups = new Map(), descendants = new Map();
  for (const entry of kept) {
    refs.set(entry.id, context.nextRef());
    const siblings = groups.get(entry.parentId) ?? [];
    siblings.push(entry);
    groups.set(entry.parentId, siblings);
  }
  for (let index = kept.length - 1; index >= 0; index--) {
    const { id, parentId, open } = kept[index];
    descendants.set(parentId, (descendants.get(parentId) ?? 0) + 1 + (open ? descendants.get(id) ?? 0 : 0));
  }
  for (const [parentId, siblings] of groups) {
    for (const [index, entry] of siblings.entries()) {
      const { id, title, destination, href, rgb, flags, open } = entry;
      const children = groups.get(id);
      const count = descendants.get(id);
      context.assign(refs.get(id), context.obj({
        Title: PDFHexString.fromText(title), Parent: refs.get(parentId) ?? root,
        ...(index > 0 && { Prev: refs.get(siblings[index - 1].id) }),
        ...(index < siblings.length - 1 && { Next: refs.get(siblings[index + 1].id) }),
        ...(children && { First: refs.get(children[0].id), Last: refs.get(children.at(-1).id), Count: open ? count : -count }),
        ...(flags && { F: flags }), ...(rgb && { C: rgb }),
        ...(destination ? { Dest: destination } : href ? { A: { S: 'URI', URI: PDFString.of(href) } } : {}),
      }));
    }
  }
  const top = groups.get(null);
  context.assign(root, context.obj({ Type: 'Outlines', First: refs.get(top[0].id), Last: refs.get(top.at(-1).id), Count: descendants.get(null) }));
  catalog.set(name('Outlines'), root);
  return kept.length;
}
