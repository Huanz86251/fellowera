import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFObjectCopier, PDFPageLeaf, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import { webLink } from '../data/json.js';
import { removeDeletedNamedDestinations, removeDeletedOpeningDestination } from './page-delete-named-destinations.js';
import { hasPageFormCalculation, hasPageNamedReset, repairCopiedFormCalculations, repairCopiedResetForms } from './page-copy-form-actions.js';
import { affineBounds } from './affine.js';
import { annotationEntries, createPageTagBindings, discardTagReferences, resolvedTagRole, structureParentEntries, tagDictionary,
  taggedPageObjects, tagEntries, tagList, tagValue, writeStructureParents } from './tagged-page-objects.js';
import { createPageLayerAssembly, hasSelectedPageLayers, preparePageLayerSource, retainSameDocumentPageLayers, verifyLayerNameVersion } from './page-assembly-layers.js';
import { installProtectedLayerCatalog, verifyProtectedLayerGraph } from './protected-extract-layers.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from './rewritable-pdf.js';
import { decodePdfTextString as pdfText, pdfStringBytes, pdfTreePairs, prunePdfObjects, walkPdfObjects, writePdfTree } from './pdf-object-graph.js';
import { copiedPageDestinations, extractedPageDestinations, hasInsertedPageLinks, localOpeningOperand, readNativePageDestination,
  remapCopiedLinks, remapExtractedLinks, remapProtectedExtractLinks, repairCopiedWebLinks, repairInsertedPageLinks, repairSameDocumentPageLinks,
  verifyProtectedExtractLinks } from './page-extract-links.js';
import { pdfCopyByteLimit } from './pdf-copy-worker.js';
import { copySelectedBookmarks, readNativePageBookmarks, selectCopiedBookmarks, splitSourceBookmarks, writePdfBookmarks } from './page-extract-outline.js';
import { validOpeningTarget } from './bookmarks.js';
import { readPageLabelSections, repairFixedPageCopyLabels, writePageLabelSections } from './page-label-file.js';
import { compactPageLabelSections, isPhysicalPageLabels, pageLabelSectionLimit, projectPageLabelSections,
  standardPageLabels } from './pdf-page-labels.js';

const name = PDFName.of;
const tagLimit = 120_000;
const containerRoles = new Set(['Document', 'Part', 'Art', 'Sect', 'Div', 'NonStruct'].map(name));
const splitTextRoles = new Set(['P', 'Span'].map(name));
const descriptions = ['T', 'Lang', 'Alt', 'E', 'ActualText', 'Phoneme', 'PhoneticAlphabet', 'R'];
const documentTypes = new Set(['Page', 'Pages', 'Catalog', 'StructElem', 'Annot', 'Filespec', 'Action'].map(name));
const pdfNumber = (value) => value instanceof PDFNumber ? value.asNumber() : undefined;
const tagType = (value) => tagValue(value, 'Type');
const splitText = (entry, role) => splitTextRoles.has(role) && !['Alt', 'ActualText', 'E', 'Phoneme'].some((key) => entry.has(name(key)));
const addSpan = (span, child) => [Math.min(span[0], child[0]), Math.max(span[1], child[1])];
const spanOf = (children) => children.reduce((span, child) => addSpan(span, child.span), [Infinity, -Infinity]);

export async function repairSplitWidgetTag(bytes, { fieldNumber, widgetNumber }, signal) {
  const { status, pdf } = await loadRewritablePdf(bytes);
  signal.throwIfAborted();
  if (status !== 'ready') throw new Error('The protected PDF cannot reconnect the original field’s reading tag.');
  const root = pdf.catalog.lookup(name('StructTreeRoot'));
  if (!(root instanceof PDFDict)) return bytes;
  const entries = pdf.context.enumerateIndirectObjects();
  const field = entries.find(([ref]) => ref.objectNumber === fieldNumber)?.[0];
  const [widget, annotation] = entries.find(([ref]) => ref.objectNumber === widgetNumber) ?? [];
  if (!field || !(annotation instanceof PDFDict) || annotation.get(name('Parent')) !== field ||
      tagValue(annotation, 'Subtype') !== name('Widget')) throw new Error('The tagged form placement could not be verified.');
  const seen = new Set();
  const pending = [root];
  let changed = false;
  while (pending.length) {
    signal.throwIfAborted();
    const entry = pdf.context.lookup(pending.pop());
    if (!(entry instanceof PDFDict) || seen.has(entry)) continue;
    if (seen.size >= tagLimit) throw new Error('The PDF’s reading structure is too large to reconnect safely.');
    seen.add(entry);
    if (tagType(entry) === name('OBJR') && entry.get(name('Obj')) === field) {
      entry.set(name('Obj'), widget);
      changed = true;
    }
    for (const child of tagEntries(entry, 'K')) pending.push(child);
  }
  return changed ? saveRewritablePdf(pdf) : bytes;
}

function readingOrder(children) {
  if (children.every((child, index) => index === 0 || child.span[0] >= children[index - 1].span[0])) return children;
  const ordered = children.map((child, index) => ({ child, index })).sort((a, b) => a.child.span[0] - b.child.span[0]);
  const result = [];
  for (let start = 0; start < ordered.length;) {
    let end = start + 1, limit = ordered[start].child.span[1];
    while (end < ordered.length && ordered[end].child.span[0] <= limit) limit = Math.max(limit, ordered[end++].child.span[1]);
    for (const { child } of ordered.slice(start, end).sort((a, b) => a.index - b.index)) result.push(child);
    start = end;
  }
  return result;
}

function projectStructure(pdf, root, pages, reverse, keepContent = () => true) {
  const seen = new Set();
  const roles = tagValue(root, 'RoleMap');

  function project(value, inherited, depth) {
    const object = pdf.context.lookup(value);
    if (object === PDFNull) return undefined;
    const sourcePage = object instanceof PDFDict ? object.get(name('Pg')) ?? inherited : inherited;
    const page = pages.get(sourcePage);
    if (object instanceof PDFNumber || tagType(object) === name('MCR') || tagType(object) === name('OBJR')) {
      if (!sourcePage) throw new Error('A source tag has no page association.');
      return page && keepContent(object) ? { item: object, page, span: [page.index, page.index] } : undefined;
    }
    if (!(object instanceof PDFDict) || seen.has(object) || depth >= 128 || seen.size >= tagLimit) {
      throw new Error('The source structure tree is incomplete or too deeply nested.');
    }
    seen.add(object);
    const role = resolvedTagRole(object, roles, tagLimit);
    if (!(role instanceof PDFName)) throw new Error('A source structure element has no readable role.');
    const raw = tagEntries(object, 'K');
    let children = raw.map((child) => project(child, sourcePage, depth + 1)).filter(Boolean);
    if (!children.length && (!page || raw.length)) return undefined;
    if (reverse && (containerRoles.has(role) || splitText(object, role))) children = readingOrder(children);
    return { object, role, children, span: children.length ? spanOf(children) : [page.index, page.index] };
  }

  const children = tagEntries(root, 'K').map((child) => project(child, undefined, 0)).filter(Boolean);
  if (!reverse) return children;
  const ordered = readingOrder(children);
  let previous = -1;
  const verify = (list) => {
    for (const entry of list) {
      if (entry.children) verify(entry.children);
      else {
        if (entry.page.index < previous) throw new Error('The selected page order reverses a connected source structure.');
        previous = entry.page.index;
      }
    }
  };
  verify(ordered);
  return ordered;
}

function assemblyTagRunStarts(sources) {
  const ordered = sources.flatMap(({ keepTags, mapping }, source) => keepTags ? mapping.map(({ to }) => ({ source, to })) : []);
  ordered.sort((a, b) => a.to - b.to);
  const starts = new Map();
  let previous = -1, start;
  for (const { source, to } of ordered) {
    if (source !== previous) { start = to; previous = source; }
    starts.set(to, start);
  }
  return starts;
}

function partitionReadingOrder(projected, starts, source) {
  const indivisible = ['ID', 'Ref', 'A', 'C', 'Alt', 'ActualText', 'E', 'Phoneme', 'PhoneticAlphabet', 'R', 'NS'].map(name);
  const referenced = new Set();
  function collectReferences(nodes) {
    for (const node of nodes) {
      if (!node.object) continue;
      for (const ref of tagEntries(node.object, 'Ref')) referenced.add(source.context.lookup(ref));
      collectReferences(node.children);
    }
  }
  collectReferences(projected);
  function group(nodes) {
    const groups = new Map();
    for (const node of nodes) {
      const children = node.children?.length ? group(node.children) : new Map([[starts.get(node.span[0]), null]]);
      if (children.size > 1 && (!(containerRoles.has(node.role) || splitText(node.object, node.role)) ||
          referenced.has(node.object) || indivisible.some((key) => node.object.has(key)))) {
        throw new Error('A connected reading structure spans alternating sections. Keep its pages together or clear “Keep source reading structure.”');
      }
      for (const [start, items] of children) {
        const entries = groups.get(start) ?? [];
        entries.push(children.size > 1 ? { ...node, children: items, span: spanOf(items) } : node);
        groups.set(start, entries);
      }
    }
    return groups;
  }
  return group(projected);
}

function reserveName(used, text) {
  let next = text;
  for (let counter = 2; used.has(next); counter++) next = `${text}-${counter}`;
  used.add(next);
  return next;
}

class TaggedPageWriter {
  constructor(pdf, imported, preserve, replaced = []) {
    const { context, catalog } = pdf;
    this.pdf = pdf;
    this.context = context;
    this.pages = pdf.getPages();
    this.pageIndices = new Map(this.pages.map((page, index) => [page.ref, index]));
    this.existing = new Set();
    this.replaced = new Set(replaced.map((index) => this.pages[index].node));
    this.parts = [];
    this.minimumVersion = 0;
    this.cleared = false;
    this.tagged = new Set();
    this.bindings = new Map();
    this.root = tagValue(catalog, 'StructTreeRoot');
    this.parents = preserve ? structureParentEntries(this.root, tagLimit) : new Map();
    this.idEntries = preserve ? pdfTreePairs(tagValue(this.root, 'IDTree'), 'Names', tagLimit) : [];
    this.ids = new Set(this.idEntries.map(([key]) => pdfText(key)));
    this.namespaces = tagEntries(this.root, 'Namespaces').slice();
    this.classes = tagValue(this.root, 'ClassMap');
    this.classNames = new Set((this.classes instanceof PDFDict ? this.classes.keys() : []).map((key) => key.decodeText()));
    this.next = Math.max(0, pdfNumber(tagValue(this.root, 'ParentTreeNextKey')) || 0);
    for (const key of this.parents.keys()) this.next = Math.max(this.next, key + 1);
    for (const [index, page] of this.pages.entries()) {
      if (imported.has(index)) continue;
      for (const dict of taggedPageObjects(page)) {
        this.existing.add(dict);
        for (const key of ['StructParent', 'StructParents']) this.next = Math.max(this.next, (pdfNumber(tagValue(dict, key)) ?? -1) + 1);
      }
    }
    for (const index of imported) this.clearImportedPage(this.pages[index]);
  }

  clearImportedPage(page) {
    for (const dict of taggedPageObjects(page)) {
      if (this.existing.has(dict)) continue;
      const removedParents = dict.delete(name('StructParents'));
      const removedParent = dict.delete(name('StructParent'));
      if (removedParents || removedParent) this.cleared = true;
    }
  }

  bind(dict, parent, id) {
    if (this.existing.has(dict) && !this.replaced.has(dict)) throw new Error('An imported tag shares a content object with the destination.');
    const marked = id !== undefined;
    const key = name(marked ? 'StructParents' : 'StructParent');
    let binding = this.bindings.get(dict);
    if (!binding) {
      if (!Number.isSafeInteger(this.next)) throw new Error('No new structure key is available.');
      const value = marked ? this.context.obj([]) : parent;
      binding = { marked, value };
      this.bindings.set(dict, binding);
      dict.set(key, PDFNumber.of(this.next));
      this.parents.set(this.next++, value);
    }
    if (binding.marked !== marked || !marked && binding.value !== parent) throw new Error('A copied object has conflicting structure references.');
    if (marked) {
      const array = binding.value;
      const previous = array.get(id);
      if (previous && previous !== PDFNull && previous !== parent) throw new Error('A copied stream has conflicting marked-content references.');
      while (array.size() <= id) array.push(PDFNull);
      array.set(id, parent);
    }
  }

  add(source, mapping, { keepContent, keepTabs = true, assemblyRuns } = {}) {
    const { context } = this;
    const original = tagValue(source.catalog, 'StructTreeRoot');
    if (!(original instanceof PDFDict)) throw new Error('The source declares tags without a readable structure tree.');
    const parents = structureParentEntries(original, tagLimit);
    const copier = PDFObjectCopier.for(source.context, context);
    const sourcePages = source.getPages();
    const replacementGeometry = new Map();
    const pages = new Map(mapping.map(({ from, to, replacement }) => {
      const page = sourcePages[from - 1], target = this.pages[to];
      if (!page || !target) throw new Error('The source page count changed during insertion.');
      if (replacement) replacementGeometry.set(to, replacement.matrix);
      return [page.ref, { source: page, target, index: to, bindings: createPageTagBindings(page, target, replacement) }];
    }));
    const reordered = mapping.some(({ from }, index) => index && from < mapping[index - 1].from);
    const projected = projectStructure(source, original, pages, reordered, keepContent);
    if (!projected.length) return;
    const split = assemblyRuns && mapping.some(({ to }) => assemblyRuns.get(to) !== assemblyRuns.get(mapping[0].to));
    const parts = split ? partitionReadingOrder(projected, assemblyRuns, source) : new Map([[mapping[0].to, projected]]);
    this.minimumVersion = Math.max(this.minimumVersion, pdfVersion(source));

    const refs = new Map(), sourceIds = new Map(), classes = new Map(), namespaces = new Map();
    const copyProperty = (raw) => {
      let count = 0;
      walkPdfObjects(source.context, (object) => {
        if (++count > tagLimit || object instanceof PDFStream || object instanceof PDFDict &&
          (documentTypes.has(tagType(object)) || object.has(name('JS')) || object.has(name('AA')))) {
          throw new Error('A source tag property refers to an unsupported document object.');
        }
      }, [raw]);
      return copier.copy(raw);
    };
    const allocate = (node) => {
      if (!node.object) return;
      node.ref = context.nextRef();
      refs.set(node.object, node.ref);
      const id = pdfText(tagValue(node.object, 'ID'));
      if (id !== undefined) {
        if (sourceIds.has(id)) throw new Error('The source has duplicate structure identifiers.');
        const value = PDFHexString.fromText(reserveName(this.ids, id));
        sourceIds.set(id, value);
        node.id = value;
        this.idEntries.push([value, node.ref]);
      }
      node.children.forEach(allocate);
    };
    for (const nodes of parts.values()) nodes.forEach(allocate);

    const copyAttribute = (raw, matrix) => {
      const value = source.context.lookup(raw);
      if (value instanceof PDFArray) return context.obj(value.asArray().map((item) => copyAttribute(item, matrix)));
      if (!(value instanceof PDFDict)) return copyProperty(raw);
      const output = context.obj({});
      for (const [key, entry] of value.entries()) {
        if (key === name('Headers')) {
          const ids = tagList(source.context.lookup(entry)).map((id) => sourceIds.get(pdfText(source.context.lookup(id)))).filter(Boolean);
          if (ids.length) output.set(key, context.obj(ids));
        } else if (key === name('BBox') && tagValue(value, 'O') === name('Layout') && matrix !== undefined) {
          // A layout bounding box belongs to one page's default user space.
          if (matrix) {
            const bounds = tagList(source.context.lookup(entry)).map((item) => pdfNumber(source.context.lookup(item)));
            if (bounds.length !== 4 || !bounds.every(Number.isFinite)) throw new Error('A source reading tag has an unreadable layout box.');
            output.set(key, context.obj(affineBounds(matrix, bounds)));
          }
        } else output.set(key, copyProperty(entry));
      }
      return output;
    };
    const copyClass = (raw, matrix) => {
      if (raw instanceof PDFArray) return context.obj(raw.asArray().map((item) => copyClass(source.context.lookup(item), matrix)));
      if (!(raw instanceof PDFName)) return copyProperty(raw);
      const originalClasses = tagValue(original, 'ClassMap');
      if (!(originalClasses instanceof PDFDict) || !originalClasses.has(raw)) throw new Error('A source structure class has no definition.');
      const properties = originalClasses.get(raw);
      const hasBox = matrix !== undefined &&
        tagList(source.context.lookup(properties)).some((value) => tagValue(source.context.lookup(value), 'BBox'));
      const variant = hasBox ? matrix : undefined;
      const classKey = raw.toString() + (variant === undefined ? '' : ':' + (variant?.join(',') ?? 'multi-page'));
      if (!classes.has(classKey)) {
        if (!(this.classes instanceof PDFDict)) this.classes = context.obj({});
        const key = name(reserveName(this.classNames, raw.decodeText()));
        this.classes.set(key, copyAttribute(properties, variant));
        classes.set(classKey, key);
      }
      return classes.get(classKey);
    };
    const copyNamespace = (raw) => {
      if (!namespaces.has(raw)) {
        const object = source.context.lookup(raw);
        if (!(object instanceof PDFDict) || !pdfText(tagValue(object, 'NS'))) throw new Error('A source namespace has no identifier.');
        const uri = pdfText(tagValue(object, 'NS'));
        const previous = this.namespaces.find((ref) => pdfText(tagValue(context.lookup(ref), 'NS')) === uri);
        if (previous && (object.has(name('RoleMapNS')) || context.lookup(previous).has(name('RoleMapNS')))) {
          throw new Error('Two documents define the same mapped tag namespace.');
        }
        const copied = previous ?? copyProperty(raw);
        const ref = copied instanceof PDFRef ? copied : context.register(copied);
        if (!previous) this.namespaces.push(ref);
        namespaces.set(raw, ref);
      }
      return namespaces.get(raw);
    };

    const copyContent = ({ item, page }, parent, owner) => {
      const { source: from, target, bindings } = page;
      this.tagged.add(page.index);
      if (tagType(item) === name('OBJR')) {
        const object = tagValue(item, 'Obj');
        const key = pdfNumber(tagValue(tagDictionary(object), 'StructParent'));
        if (source.context.lookup(parents.get(key)) !== owner) throw new Error('A source object has an inconsistent structure parent.');
        const copied = bindings.objectCopy(object);
        this.bind(tagDictionary(copied.object), parent);
        return context.obj({ Type: 'OBJR', Pg: target.ref, Obj: copied.ref });
      }
      const id = pdfNumber(item instanceof PDFNumber ? item : tagValue(item, 'MCID'));
      const stream = item instanceof PDFDict ? tagValue(item, 'Stm') : undefined;
      const key = pdfNumber(tagValue(stream ? tagDictionary(stream) : from.node, 'StructParents'));
      const associations = source.context.lookup(parents.get(key));
      if (!Number.isSafeInteger(id) || id < 0 || !(associations instanceof PDFArray) || associations.lookup(id) !== owner) {
        throw new Error('A source marked-content identifier has an inconsistent structure parent.');
      }
      const copied = bindings.markedCopy(stream);
      this.bind(tagDictionary(copied.object), parent, id);
      return context.obj({ Type: 'MCR', Pg: target.ref, MCID: id, ...(copied.ref && { Stm: copied.ref }) });
    };

    const copyElement = (node, parent, asPart = false) => {
      const { object, ref, role, children } = node;
      const namespace = object.get(name('NS'));
      const page = pages.get(object.get(name('Pg')));
      const geometry = replacementGeometry.size ? replacementGeometry.get(page?.index ??
        (node.span[0] === node.span[1] ? node.span[0] : null)) ?? null : undefined;
      const output = context.obj({ Type: 'StructElem', P: parent, S: asPart ? name('Part') : namespace ? tagValue(object, 'S') : role });
      for (const key of descriptions) if (object.has(name(key))) output.set(name(key), copyProperty(object.get(name(key))));
      if (asPart && !output.has(name('Lang')) && source.catalog.has(name('Lang'))) output.set(name('Lang'), copyProperty(source.catalog.get(name('Lang'))));
      if (namespace && !asPart) output.set(name('NS'), copyNamespace(namespace));
      if (object.has(name('A'))) output.set(name('A'), copyAttribute(object.get(name('A')), geometry));
      if (object.has(name('C'))) output.set(name('C'), copyClass(tagValue(object, 'C'), geometry));
      if (node.id) output.set(name('ID'), node.id);
      const related = tagEntries(object, 'Ref').map((entry) => refs.get(source.context.lookup(entry))).filter(Boolean);
      if (related.length) output.set(name('Ref'), context.obj(related));
      if (children.length) output.set(name('K'), context.obj(children.map((child) => child.object ? copyElement(child, ref) : copyContent(child, ref, object))));
      context.assign(ref, output);
      return ref;
    };

    for (const [start, nodes] of parts) {
      const soleDocument = nodes.length === 1 && nodes[0].role === name('Document');
      const ref = soleDocument ? copyElement(nodes[0], undefined, true) : context.nextRef();
      if (!soleDocument) {
        const children = nodes.map((node) => copyElement(node, ref));
        const lang = source.catalog.get(name('Lang'));
        context.assign(ref, context.obj({ Type: 'StructElem', S: 'Part', K: children, ...(lang && { Lang: copyProperty(lang) }) }));
      }
      this.parts.push({ ref, start });
    }
    for (const { source: page, target, index } of pages.values()) {
      if (keepTabs && this.tagged.has(index) && tagValue(page.node, 'Tabs') === name('S')) target.node.set(name('Tabs'), name('S'));
    }
  }

  attach() {
    if (!this.parts.length) return;
    const { pdf: { catalog }, context } = this;
    const root = this.root instanceof PDFDict ? this.root : context.obj({ Type: 'StructTreeRoot' });
    let rootRef = catalog.get(name('StructTreeRoot'));
    if (root !== this.root || !(rootRef instanceof PDFRef)) {
      rootRef = context.register(root);
      catalog.set(name('StructTreeRoot'), rootRef);
    }
    const roots = tagEntries(root, 'K');
    if (!roots.length) root.set(name('K'), context.register(context.obj({ Type: 'StructElem', S: 'Document', P: rootRef })));
    const first = tagEntries(root, 'K');
    const document = first.length === 1 && tagValue(context.lookup(first[0]), 'S') === name('Document') ? first[0] : rootRef;
    const ranges = new Map();
    const span = (raw, inherited, depth = 0) => {
      const entry = context.lookup(raw);
      const page = entry instanceof PDFDict ? entry.get(name('Pg')) ?? inherited : inherited;
      const index = this.pageIndices.get(page);
      const own = Number.isInteger(index) ? [index, index] : [Infinity, -Infinity];
      if (!(entry instanceof PDFDict) || depth >= 128 || ranges.size >= tagLimit) return own;
      if (ranges.has(entry)) return ranges.get(entry);
      ranges.set(entry, own);
      const children = tagEntries(entry, 'K');
      const range = children.reduce((value, child) => addSpan(value, span(child, page, depth + 1)), [Infinity, -Infinity]);
      const result = Number.isFinite(range[0]) ? range : own;
      ranges.set(entry, result);
      return result;
    };
    const roleMap = tagValue(root, 'RoleMap');
    const moveChild = (raw, from, to, inherited) => {
      const entry = context.lookup(raw);
      const type = tagType(entry);
      if (tagValue(entry, 'S') instanceof PDFName && entry instanceof PDFDict) {
        entry.set(name('P'), to);
        return;
      }
      if (type === name('OBJR')) {
        const key = pdfNumber(tagValue(tagDictionary(tagValue(entry, 'Obj')), 'StructParent'));
        if (this.parents.get(key) !== from) throw new Error('A split paragraph has an unresolved object reference.');
        this.parents.set(key, to);
        return;
      }
      const id = pdfNumber(entry instanceof PDFNumber ? entry : tagValue(entry, 'MCID'));
      const page = entry instanceof PDFDict ? entry.get(name('Pg')) ?? inherited : inherited;
      const stream = tagValue(entry, 'Stm');
      const key = pdfNumber(tagValue(stream ? tagDictionary(stream) : context.lookup(page), 'StructParents'));
      const association = context.lookup(this.parents.get(key));
      if (!Number.isSafeInteger(id) || !(association instanceof PDFArray) || association.get(id) !== from) {
        throw new Error('A split paragraph has an unresolved marked-content reference.');
      }
      association.set(id, to);
    };
    const split = (ref, at, inherited, depth = 0) => {
      const entry = context.lookup(ref);
      if (!(ref instanceof PDFRef) || !(entry instanceof PDFDict) || depth >= 128 ||
          !splitText(entry, resolvedTagRole(entry, roleMap))) {
        throw new Error('The insertion divides a connected destination structure.');
      }
      const before = [], after = [];
      const page = entry.get(name('Pg')) ?? inherited;
      for (const child of tagEntries(entry, 'K')) {
        const [first, last] = span(child, page);
        if (first < at) {
          if (after.length) throw new Error('The destination tags cross the insertion position more than once.');
          before.push(child);
          if (last > at) after.push(split(child, at, page, depth + 1));
        } else if (Number.isFinite(first) || after.length) after.push(child);
        else before.push(child);
      }
      if (!before.length || !after.length) throw new Error('The destination paragraph could not be split at the inserted page.');
      const tail = entry.clone(context);
      tail.delete(name('ID'));
      tail.set(name('K'), context.obj(after));
      const next = context.register(tail);
      for (const child of after) moveChild(child, ref, next, page);
      entry.set(name('K'), context.obj(before));
      ranges.delete(entry);
      return next;
    };
    const findSlot = (parentRef, at, keepConnected, inherited, depth = 0) => {
      const parent = context.lookup(parentRef);
      const children = tagEntries(parent, 'K').slice();
      const page = parent.get(name('Pg')) ?? inherited;
      for (const [index, child] of children.entries()) {
        const [first, last] = span(child, page);
        if (first < at && last > at) {
          if (depth < 128 && child instanceof PDFRef && containerRoles.has(resolvedTagRole(context.lookup(child), roleMap))) {
            return findSlot(child, at, keepConnected, page, depth + 1);
          }
          if (keepConnected) continue;
          children.splice(index + 1, 0, split(child, at, page));
          return { parent, parentRef, children, index: index + 1 };
        }
        if (Number.isFinite(first) && first >= at) return { parent, parentRef, children, index };
      }
      return { parent, parentRef, children, index: children.length };
    };
    const parent = context.lookup(document);
    if (!tagEntries(parent, 'K').length) {
      const children = this.parts.sort((a, b) => a.start - b.start).map(({ ref }) => {
        context.lookup(ref).set(name('P'), document);
        return ref;
      });
      parent.set(name('K'), context.obj(children));
    } else {
      for (const { ref, start, keepConnected = false } of this.parts) {
        const { parent, parentRef, children, index } = findSlot(document, start, keepConnected);
        context.lookup(ref).set(name('P'), parentRef);
        children.splice(index, 0, ref);
        parent.set(name('K'), context.obj(children));
        ranges.clear();
      }
    }
    writeStructureParents(root, this.parents);
    root.set(name('ParentTreeNextKey'), PDFNumber.of(this.next));
    if (this.classes instanceof PDFDict) root.set(name('ClassMap'), this.classes);
    if (this.idEntries.length) {
      this.idEntries.sort(([a], [b]) => compareTagIds(pdfStringBytes(a), pdfStringBytes(b)));
      root.set(name('IDTree'), writePdfTree(context, 'Names', this.idEntries));
    }
    if (this.namespaces.length) {
      root.set(name('Namespaces'), context.obj(this.namespaces));
      this.minimumVersion = Math.max(this.minimumVersion, 2);
    }
    const mark = tagValue(catalog, 'MarkInfo');
    const flags = mark instanceof PDFDict ? mark : context.obj({});
    flags.set(name('Marked'), context.obj(true));
    if (flags !== mark) catalog.set(name('MarkInfo'), flags);
  }
}

function compareTagIds(first, second) {
  for (let index = 0; index < Math.min(first.length, second.length); index++) {
    if (first[index] !== second[index]) return first[index] - second[index];
  }
  return first.length - second.length;
}

function verifiedTagIds(root, elements) {
  if (!root.has(name('IDTree'))) return true;
  const tree = tagValue(root, 'IDTree');
  // Rebuilding a hierarchical ID tree needs an independently verified byte order and bounds.
  if (!(tree instanceof PDFDict) || tree.has(name('Kids'))) return false;
  const ids = tagValue(tree, 'Names');
  if (!(ids instanceof PDFArray) || ids.size() % 2 || ids.size() > 2 * tagLimit) return false;
  let previous;
  for (let index = 0; index < ids.size(); index += 2) {
    const key = ids.lookup(index), element = ids.lookup(index + 1), id = tagValue(element, 'ID');
    if (!(key instanceof PDFString || key instanceof PDFHexString) || !elements.has(element) ||
        !(id instanceof PDFString || id instanceof PDFHexString)) return false;
    const bytes = pdfStringBytes(key);
    if (compareTagIds(bytes, pdfStringBytes(id)) !== 0 || previous && compareTagIds(previous, bytes) >= 0) return false;
    previous = bytes;
  }
  return true;
}

const hasTagDescription = (entry) => ['ActualText', 'Alt', 'E'].some((key) => entry.has(name(key)));

function retainedLinkDescription(root, entry, parent, page, children, remaining, parents) {
  if (children.length !== 2 || remaining.length !== 1 || tagValue(entry, 'S') !== name('Link') ||
      resolvedTagRole(entry, tagValue(root, 'RoleMap')) !== name('Link') || entry.has(name('NS')) ||
      entry.has(name('ActualText')) || entry.has(name('E'))) return;
  const { context } = entry;
  const owner = entry.get(name('P'));
  if (!(owner instanceof PDFRef) || context.lookup(owner) !== parent) return;
  const artwork = context.lookup(children.find((child) => child !== remaining[0]));
  if (!(artwork instanceof PDFNumber) &&
      (tagType(artwork) !== name('MCR') || artwork.has(name('Stm')) || artwork.has(name('StmOwn')) ||
      (artwork.get(name('Pg')) ?? page) !== page)) return;
  const objr = context.lookup(remaining[0]);
  if (tagType(objr) !== name('OBJR') || (objr.get(name('Pg')) ?? page) !== page) return;
  const ref = objr.get(name('Obj'));
  if (!(ref instanceof PDFRef)) return;
  const link = context.lookup(ref);
  const key = pdfNumber(tagValue(link, 'StructParent'));
  if (tagValue(link, 'Subtype') !== name('Link') || (link.get(name('P')) ?? page) !== page ||
      context.lookup(parents.get(key)) !== entry) return;
  const alt = tagValue(entry, 'Alt'), label = tagValue(link, 'Contents');
  if (!(alt instanceof PDFString || alt instanceof PDFHexString) || !(label instanceof PDFString || label instanceof PDFHexString)) return;
  const expected = pdfStringBytes(alt), actual = pdfStringBytes(label);
  if (!expected.length || expected.length !== actual.length || !expected.every((byte, index) => byte === actual[index])) return;
  return { link, ref, page, key, entry };
}

function discardPageContent(pdf, pages, surviving) {
  const { catalog, context } = pdf;
  const root = tagValue(catalog, 'StructTreeRoot');
  const replaced = new Map(pages.map((page) => {
    const annotations = surviving ? [] : annotationEntries(page);
    const appearances = annotations.map(({ dict }) => dict.get(name('AP'))).filter(Boolean);
    return [page.ref, {
      annotations: new Set(annotations.map(({ dict }) => dict)),
      appearances: walkPdfObjects(context, () => {}, appearances),
    }];
  }));
  if (!(root instanceof PDFDict)) {
    if (catalog.has(name('StructTreeRoot'))) throw new Error('The current PDF has an unreadable structure tree.');
    return;
  }
  const parents = structureParentEntries(root, tagLimit), dismissedBindings = new Map(), removed = new Set(), visited = new Set();
  const linkDescriptions = new Map(), objectTags = new Map();
  const descriptionError = () => new Error('The selection divides a description shared with another page or annotation.');
  function discardBinding(owner, object, keyName, id) {
    if (surviving?.objects.has(object)) throw new Error('A removed reading tag shares content with a retained page.');
    const key = pdfNumber(tagValue(object, keyName));
    const parent = context.lookup(parents.get(key));
    if (id === undefined ? parent !== owner :
      !Number.isSafeInteger(id) || id < 0 || !(parent instanceof PDFArray) || parent.lookup(id) !== owner) {
      throw new Error('The replaced content has an inconsistent structure parent.');
    }
    if (id === undefined) parents.delete(key);
    else parent.set(id, PDFNull);
    dismissedBindings.set(key, { object, keyName });
  }
  function retain(raw, inherited, parent, depth, describedAncestor = false) {
    const entry = context.lookup(raw);
    const page = entry instanceof PDFDict ? entry.get(name('Pg')) ?? inherited : inherited;
    const replacement = replaced.get(page);
    const type = tagType(entry);
    if (!surviving && type === name('OBJR')) {
      const object = tagValue(entry, 'Obj');
      objectTags.set(object, (objectTags.get(object) ?? 0) + 1);
    }
    if (entry instanceof PDFNumber || type === name('MCR') || type === name('OBJR')) {
      if (surviving && !replacement && !surviving.pages.has(page)) throw new Error('A retained tag has no verified page.');
      if (!replacement) return true;
      if (type === name('OBJR')) {
        const object = tagValue(entry, 'Obj');
        if (replacement.annotations.has(object) || replacement.appearances.has(object)) return true;
        discardBinding(parent, tagDictionary(object), 'StructParent');
      } else {
        const stream = tagValue(entry, 'Stm');
        if (stream && replacement.appearances.has(stream)) return true;
        const id = pdfNumber(entry instanceof PDFNumber ? entry : tagValue(entry, 'MCID'));
        if (id === undefined) throw new Error('The replaced content has an unreadable marked-content identifier.');
        discardBinding(parent, stream ? tagDictionary(stream) : context.lookup(page), 'StructParents', id);
      }
      return false;
    }
    if (entry === PDFNull) return true;
    if (!(entry instanceof PDFDict) || visited.has(entry) || depth >= 128 || visited.size >= tagLimit) {
      throw new Error('The current PDF has an incomplete structure tree.');
    }
    visited.add(entry);
    const children = tagEntries(entry, 'K');
    const described = hasTagDescription(entry);
    const remaining = children.filter((child) => retain(child, page, entry, depth + 1, describedAncestor || described));
    if (!remaining.length && (children.length || replacement)) {
      removed.add(entry);
      return false;
    }
    if (surviving && entry.has(name('Pg')) && !surviving.pages.has(page)) {
      throw new Error('A retained tag still refers to a removed page.');
    }
    if (remaining.length !== children.length) {
      if (described) {
        // A matching Link label can stay with its single surviving object reference.
        const description = !surviving && !describedAncestor && retainedLinkDescription(root, entry, parent, page, children, remaining, parents);
        if (!description) throw descriptionError();
        linkDescriptions.set(description.link, description);
      }
      entry.set(name('K'), context.obj(remaining));
    }
    return true;
  }
  const children = tagEntries(root, 'K');
  const remaining = children.filter((child) => retain(child, undefined, root, 0));
  if (linkDescriptions.size) {
    const owners = new Map([...linkDescriptions.values()].map(({ key, link }) => [key, link]));
    if (owners.size !== linkDescriptions.size) throw descriptionError();
    const elements = new Map([...linkDescriptions.values()].map(({ key, entry }) => [entry, key]));
    for (const [key, raw] of parents) {
      const value = context.lookup(raw);
      if (value instanceof PDFArray) {
        for (let index = 0; index < value.size(); index++) {
          if (elements.has(value.lookup(index))) throw descriptionError();
        }
      } else if (elements.has(value) && elements.get(value) !== key) throw descriptionError();
    }
    walkPdfObjects(context, (object) => {
      if (!(object instanceof PDFDict)) return;
      const owner = owners.get(pdfNumber(tagValue(object, 'StructParent')));
      if (owner && owner !== object || owners.has(pdfNumber(tagValue(object, 'StructParents')))) throw descriptionError();
    });
    const owned = new Set();
    for (const page of pdf.getPages()) {
      for (const ref of page.node.Annots()?.asArray() ?? []) {
        const link = context.lookup(ref), description = linkDescriptions.get(link);
        if (!description) continue;
        if (description.page !== page.ref || description.ref !== ref || objectTags.get(link) !== 1 || owned.has(link)) {
          throw descriptionError();
        }
        owned.add(link);
      }
    }
    if (owned.size !== linkDescriptions.size) throw descriptionError();
  }
  if (!dismissedBindings.size && !removed.size) return;
  if (surviving && !verifiedTagIds(root, visited)) throw new Error('The reading structure identifiers could not be verified.');
  for (const [key, { object, keyName }] of dismissedBindings) {
    const value = context.lookup(parents.get(key));
    if (value instanceof PDFArray && value.asArray().some((entry) => context.lookup(entry) !== PDFNull)) continue;
    parents.delete(key);
    object.delete(name(keyName));
  }
  if (surviving) {
    for (const value of parents.values()) {
      const parent = context.lookup(value);
      if (!parent || !tagList(parent).every((item) => {
        const entry = context.lookup(item);
        return entry === PDFNull || visited.has(entry) && !removed.has(entry);
      })) throw new Error('The retained structure parent associations could not be verified.');
    }
  }
  if (!remaining.length) {
    catalog.delete(name('StructTreeRoot'));
    tagValue(catalog, 'MarkInfo')?.delete?.(name('Marked'));
    return true;
  }
  root.set(name('K'), context.obj(remaining));
  writeStructureParents(root, parents);
  discardTagReferences(root, removed, visited);
  return true;
}

export function preparePageReplacementTags(pdf, indices, keepDonorTags) {
  discardPageContent(pdf, indices.map((index) => pdf.getPage(index)));
  if (!keepDonorTags) return null;
  const writer = new TaggedPageWriter(pdf, new Set(), true, indices);
  return {
    add(source, mapping) {
      writer.add(source, mapping, { keepContent: (item) => tagType(item) !== name('OBJR'), keepTabs: false });
    },
    finish() {
      writer.attach();
      return { minimumVersion: writer.minimumVersion, taggedPages: writer.tagged.size };
    },
  };
}

export async function repairDeletedPageRelations(bytes, deleted, repairNavigation = false) {
  if (!bytes?.byteLength || bytes.byteLength > pdfCopyByteLimit || !Array.isArray(deleted) || !deleted.length ||
      deleted.length > tagLimit || new Set(deleted).size !== deleted.length ||
      deleted.some((number) => !Number.isSafeInteger(number) || number <= 0)) return {};
  const { pdf, status } = await loadRewritablePdf(bytes);
  if (status !== 'ready' || tagValue(pdf.catalog, 'AcroForm')?.has?.(name('XFA'))) return {};
  const tagged = pdf.catalog.has(name('StructTreeRoot'));
  if (!tagged && !repairNavigation && !pdf.catalog.has(name('OpenAction'))) return {};
  const pages = pdf.getPages(), liveNumbers = new Set(pages.map(({ ref }) => ref.objectNumber));
  if (!pages.length || deleted.some((number) => liveNumbers.has(number))) return {};
  const removed = deleted.map((number) => {
    const ref = PDFRef.of(number, 0);
    return { ref, node: pdf.context.lookup(ref) };
  }).filter(({ node }) => node !== undefined);
  // The native save can already discard unreferenced pages from the same deletion.
  if (!removed.length || removed.some(({ node }) => !(node instanceof PDFPageLeaf))) return {};
  let structureChanged;
  if (tagged) {
    const surviving = { pages: new Set(pages.map(({ ref }) => ref)), objects: new Set() };
    for (const page of pages) {
      for (const object of taggedPageObjects(page)) surviving.objects.add(object);
      const appearances = annotationEntries(page).map(({ dict }) => dict.get(name('AP'))).filter(Boolean);
      if (appearances.length) walkPdfObjects(pdf.context, (object) => surviving.objects.add(object), appearances);
    }
    structureChanged = discardPageContent(pdf, removed, surviving);
  }
  const removedRefs = new Set(removed.map(({ ref }) => ref));
  const openingChanged = removeDeletedOpeningDestination(pdf, removedRefs);
  const navigationChanged = repairNavigation && removeDeletedNamedDestinations(pdf, removedRefs);
  if (!structureChanged && !navigationChanged && !openingChanged) return {};
  prunePdfObjects(pdf.context);
  const output = await saveRewritablePdf(pdf);
  return output.byteLength <= pdfCopyByteLimit ? { bytes: output } : {};
}

function pageTagWriter(pdf, mappings, preserve) {
  const pages = pdf.getPages();
  const imported = new Set();
  for (const mapping of mappings) for (const { to } of mapping) {
    if (!Number.isInteger(to) || !pages[to] || imported.has(to)) throw new Error('The copied page references could not be verified.');
    imported.add(to);
  }
  return new TaggedPageWriter(pdf, imported, preserve);
}

export function addGeneratedPageTags(pdf, indices, createPart) {
  if (!indices.length || !pdf.catalog.has(name('StructTreeRoot'))) return;
  const writer = pageTagWriter(pdf, [indices.map((to) => ({ to }))], true);
  if (!(writer.root instanceof PDFDict)) throw new Error('This PDF declares tags without a readable structure tree.');
  const selected = new Set(indices);
  const ref = createPart((index, owner, mcid, link) => {
    if (!selected.has(index)) throw new Error('A new tag refers to a page outside the insertion.');
    const { node, ref: page } = writer.pages[index], { context } = writer;
    writer.bind(node, owner, mcid);
    const items = [context.obj({ Type: 'MCR', Pg: page, MCID: mcid })];
    if (link) {
      const annotation = context.lookup(link);
      if (!(annotation instanceof PDFDict) || tagValue(annotation, 'Subtype') !== name('Link')) {
        throw new Error('A new link could not be associated with its reading tag.');
      }
      writer.bind(annotation, owner);
      items.push(context.obj({ Type: 'OBJR', Pg: page, Obj: link }));
      node.set(name('Tabs'), name('S'));
    }
    return items;
  });
  writer.parts.push({ ref, start: indices[0] });
  writer.attach();
}

export function addGeneratedFormTags(pdf, index, stream, createPart) {
  const writer = pageTagWriter(pdf, [], true);
  if (!(writer.root instanceof PDFDict)) throw new Error('The PDF’s reading structure could not be opened.');
  const { ref: page } = writer.pages[index];
  const dict = tagDictionary(pdf.context.lookup(stream));
  const ref = createPart((owner, mcid) => {
    writer.bind(dict, owner, mcid);
    return pdf.context.obj({ Type: 'MCR', Pg: page, Stm: stream, MCID: mcid });
  });
  writer.parts.push({ ref, start: index + .5, keepConnected: true });
  writer.attach();
}

function clearUnboundTabOrder(writer) {
  let changed = false;
  for (const [index, page] of writer.pages.entries()) {
    if (!writer.tagged.has(index) && tagValue(page.node, 'Tabs') === name('S')) {
      page.node.delete(name('Tabs'));
      changed = true;
    }
  }
  return changed;
}

// These are ordinary PDF exports generated by the local Office converter.
// Process one source at a time, remapping tags and navigation before releasing
// it. Never serialize and reopen the entire merged document between files.
export async function joinConvertedPdfs(files, onEntry) {
  const output = await PDFDocument.create();
  const writer = new TaggedPageWriter(output, new Set(), false);
  const bookmarks = [];
  let minimumVersion = 0;
  for (const [index, file] of files.entries()) {
    const source = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
    const pages = await output.copyPages(source, source.getPageIndices());
    if (!pages.length) throw new Error('The converted PDF has no pages.');
    const mapping = pages.map((page, position) => {
      const to = writer.pages.length;
      output.addPage(page);
      writer.pages.push(page);
      writer.pageIndices.set(page.ref, to);
      writer.clearImportedPage(page);
      return { from: position + 1, to };
    });
    if (source.catalog.has(name('StructTreeRoot'))) writer.add(source, mapping);
    const language = pdfText(tagValue(source.catalog, 'Lang'));
    if (language && !output.catalog.has(name('Lang'))) output.setLanguage(language);
    minimumVersion = Math.max(minimumVersion, pdfVersion(source));
    repairCopiedWebLinks(source, output, mapping);
    const resolve = copiedPageDestinations(source, output, mapping);
    remapCopiedLinks(source, output, mapping, resolve);
    // Preserve existing headings without exposing local filenames as bookmarks.
    for (const item of selectCopiedBookmarks(source, output, mapping, resolve, 'keep', '', index)) bookmarks.push(item);
    onEntry?.(index + 1);
  }
  writer.attach();
  clearUnboundTabOrder(writer);
  writePdfBookmarks(output, bookmarks);
  prunePdfObjects(output.context);
  return saveRewritablePdf(output, { minimumVersion: Math.max(minimumVersion, writer.minimumVersion) });
}

export async function scanPageAssemblySource(file) {
  const { status, pdf } = await loadRewritablePdf(await file.arrayBuffer());
  if (!pdf) return { status };
  const groups = tagValue(tagValue(pdf.catalog, 'OCProperties'), 'OCGs');
  const layered = groups instanceof PDFArray && groups.asArray().some((reference) => tagType(pdf.context.lookup(reference)) === name('OCG'));
  let opening = null, items = [], incomplete = false;
  try {
    const target = readNativePageDestination(pdf, localOpeningOperand(pdf));
    if (target && validOpeningTarget(target)) opening = target;
  } catch { /* An unavailable initial view does not change the source's page selection. */ }
  try {
    items = readNativePageBookmarks(pdf).map(({ id, parentId, title, pageNumber, href, open, flags }) =>
      ({ id, parentId, title, pageNumber, href, open, bold: Boolean(flags & 2), italic: Boolean(flags & 1) }));
  } catch { incomplete = true; }
  return { status, total: pdf.getPageCount(), tagged: pdf.catalog.has(name('StructTreeRoot')), layered, opening,
    outline: { items, incomplete } };
}

export async function scanPageInsertionRelations(sources) {
  if (sources.reduce((size, { file }) => size + file.size, 0) > pdfCopyByteLimit) {
    throw new DOMException('The source PDFs exceed the local insertion limit.', 'InsertLinksError');
  }
  const links = [], formResets = [], layers = [], calculations = [];
  for (const { file, index, numbers, total } of sources) {
    const input = await file.arrayBuffer().then((bytes) => loadRewritablePdf(bytes)).catch(() => null);
    const pdf = input?.pdf;
    if (!pdf || pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA')) ||
        numbers.some((page) => !Number.isInteger(page) || page < 1 || page > total)) continue;
    if (pdf.getPageCount() !== total) {
      throw new DOMException(file.name + ': The PDF page tree does not match the preview.', 'PageInsertionSourceError');
    }
    if (hasInsertedPageLinks(pdf, numbers)) links.push(index);
    if (hasPageNamedReset(pdf, numbers)) formResets.push(index);
    if (hasPageFormCalculation(pdf, numbers)) calculations.push(index);
    try {
      if (hasSelectedPageLayers(pdf, numbers)) layers.push(index);
    } catch (error) { throw new DOMException(file.name + ': ' + error.message, 'PageInsertionLayerError'); }
  }
  return { links, formResets, ...(layers.length && { layers }), ...(calculations.length && { calculations }) };
}

async function transferPageObjects(bytes, sources, assembly, layerReceiver) {
  const target = await loadRewritablePdf(bytes);
  if (target.status !== 'ready') throw new Error('The current PDF is protected against rewriting.');
  const output = target.pdf;
  const writer = pageTagWriter(output, sources.map(({ mapping }) => mapping), sources.some(({ keepTags }) => keepTags));
  const keepInsertedLayers = sources.some(({ keepLayers }) => keepLayers);
  let layers = assembly && createPageLayerAssembly(output);
  if (keepInsertedLayers) {
    try {
      const receiver = layerReceiver && await loadRewritablePdf(layerReceiver);
      if (receiver?.status !== 'ready') throw new Error('The current PDF layer settings could not be read.');
      layers = createPageLayerAssembly(output, receiver.pdf);
    } catch (error) { throw new DOMException(error.message, 'PageInsertionLayerError'); }
  }
  const assemblyRuns = assembly?.alternate ? assemblyTagRunStarts(sources) : undefined;
  if (assembly && writer.pages.length !== sources.reduce((total, { mapping }) => total + mapping.length, 0)) {
    throw new Error('The assembled page count differs from the selection.');
  }
  if (assembly) output.catalog.delete(name('OpenAction'));
  const bookmarks = [], pageLabels = [];
  let minimumVersion = 0, skippedLinks = 0, skippedOutlines = 0, skippedLabels = 0, openingPage = null, primaryLanguage;
  for (const [index, { file, mapping, keepTags, keepLinks, keepResetActions, keepLayers, keepCalculations }] of sources.entries()) {
    if (!assembly && !keepTags && !keepLinks && !keepResetActions && !keepLayers && !keepCalculations) continue;
    try {
      const input = await loadRewritablePdf(await file.arrayBuffer(), { inspectSigned: !assembly });
      if (keepLinks && input.status !== 'ready') throw new DOMException('The selected source PDF could not be verified.', 'InsertLinksError');
      if (keepResetActions && input.status !== 'ready') throw new DOMException('The selected source PDF could not be verified.', 'CopiedFormResetError');
      if (keepLayers && input.status !== 'ready') throw new DOMException(file.name, 'PageInsertionLayerError');
      if (keepCalculations && input.status !== 'ready') throw new DOMException('The selected source PDF could not be verified.', 'CopiedFormCalculationError');
      if (!input.pdf) throw new Error('The source requires an unlocked copy to read its tags.');
      const source = input.pdf;
      if (keepLayers) {
        try {
          const layerSource = preparePageLayerSource(source);
          if (!layerSource) throw new Error('The selected pages have no verified default layer configuration.');
          layers.add(layerSource, mapping);
        } catch (error) { throw new DOMException(file.name + ': ' + error.message, 'PageInsertionLayerError'); }
      }
      if (keepLinks || assembly) repairCopiedWebLinks(source, output, mapping);
      if (keepLinks) {
        try { repairInsertedPageLinks(source, output, mapping); }
        catch (error) { throw new DOMException(error.message, 'InsertLinksError'); }
      }
      if (keepResetActions || assembly) {
        try { repairCopiedResetForms(source, output, mapping, { acrossDocuments: true }); }
        catch (error) { throw new DOMException(error.message, 'CopiedFormResetError'); }
      }
      if (keepCalculations || (assembly && hasPageFormCalculation(source, mapping.map(({ from }) => from)))) {
        repairCopiedFormCalculations(source, output, mapping, { acrossDocuments: true });
      }
      if (keepTags) writer.add(source, mapping, { assemblyRuns });
      if (assembly) {
        try { layers.add(preparePageLayerSource(source), mapping); }
        catch { throw new DOMException(file.name, 'PageAssemblyLayerError'); }
        minimumVersion = Math.max(minimumVersion, pdfVersion(source));
        let sections;
        try { sections = readPageLabelSections(source, source.getPageCount()); }
        catch { sections = standardPageLabels; skippedLabels++; }
        for (const section of projectPageLabelSections(sections, mapping)) pageLabels.push(section);
        const resolve = copiedPageDestinations(source, output, mapping);
        skippedLinks += remapCopiedLinks(source, output, mapping, resolve).skippedLinks;
        try {
          for (const item of selectCopiedBookmarks(source, output, mapping, resolve, assembly.bookmarkMode, file.name, index)) bookmarks.push(item);
        } catch (issue) {
          if (issue.name !== 'ExtractBookmarksError') throw issue;
          skippedOutlines++;
          if (assembly.bookmarkMode === 'group') bookmarks.push(...selectCopiedBookmarks(source, output, mapping, resolve, 'files', file.name, index));
        }
        if (index === 0) {
          primaryLanguage = tagValue(source.catalog, 'Lang');
          const operand = assembly.keepOpening && localOpeningOperand(source);
          const destination = operand && resolve(operand);
          const opening = operand && readNativePageDestination(source, operand);
          if (destination && opening && validOpeningTarget(opening)) {
            output.catalog.set(name('OpenAction'), output.context.obj(destination.view));
            openingPage = mapping.find(({ from }) => from === destination.pageNumber).to + 1;
          }
        }
      }
    } catch (error) {
      if (error.name === 'CopiedWebLinksError' || (assembly && error.name === 'CopiedFormCalculationError')) {
        throw new DOMException(file.name, error.name);
      }
      if (['CopiedFormResetError', 'CopiedFormCalculationError'].includes(error.name)) {
        throw new DOMException(file.name + ': ' + error.message, error.name);
      }
      if (['PageAssemblyLayerError', 'PageInsertionLayerError', 'InsertLinksError'].includes(error.name)) throw error;
      throw new Error(`${file.name} · ${error.message}`, { cause: error });
    }
  }
  writer.attach();
  const details = { taggedPages: writer.tagged.size };
  minimumVersion = Math.max(minimumVersion, writer.minimumVersion);
  if (!assembly) {
    try {
      if (keepInsertedLayers) layers.finish(minimumVersion);
      else if (minimumVersion >= 2) verifyLayerNameVersion(output, minimumVersion);
    } catch (error) { throw new DOMException(error.message, 'PageInsertionLayerError'); }
  }
  if (assembly) {
    output.catalog.delete(name('Outlines'));
    details.bookmarks = writePdfBookmarks(output, bookmarks);
    writePageLabelSections(output, compactPageLabelSections(pageLabels.sort((a, b) => a.firstPage - b.firstPage)));
    Object.assign(details, { skippedLinks, skippedOutlines, skippedLabels, openingPage });
    if (pdfText(primaryLanguage) && !output.catalog.has(name('Lang'))) output.catalog.set(name('Lang'), primaryLanguage.clone(output.context));
    clearUnboundTabOrder(writer);
    try { layers.finish(minimumVersion); }
    catch { throw new DOMException('', 'PageAssemblyLayerError'); }
    prunePdfObjects(output.context);
  }
  return { bytes: await saveRewritablePdf(output, { minimumVersion }), ...details };
}

export function transferPageTags(bytes, sources, layerReceiver) {
  return transferPageObjects(bytes, sources, undefined, layerReceiver);
}

export async function prepareSameDocumentPageCopies(bytes, original, mapping, repairCalculations = false) {
  const source = await loadRewritablePdf(await original.arrayBuffer());
  const target = await loadRewritablePdf(bytes);
  if (source.status !== 'ready' || target.status !== 'ready') throw new Error('The copied document is protected against rewriting.');
  const writer = pageTagWriter(target.pdf, [mapping], true);
  // PDFium copies explicit and inherited values, but absent keys can take on new
  // defaults when the duplicate lands under another parent. Only touch the new leaves.
  for (const { from, to } of mapping) {
    const originalPage = source.pdf.getPage(from - 1).node;
    const duplicate = target.pdf.getPage(to).node;
    if (!originalPage.getInheritableAttribute(name('Rotate')) && duplicate.getInheritableAttribute(name('Rotate'))) {
      duplicate.set(name('Rotate'), target.pdf.context.obj(0));
    }
    if (!originalPage.getInheritableAttribute(name('CropBox')) && duplicate.getInheritableAttribute(name('CropBox'))) {
      duplicate.set(name('CropBox'), duplicate.getInheritableAttribute(name('MediaBox')));
    }
  }
  try { retainSameDocumentPageLayers(source.pdf, target.pdf, mapping); }
  catch (error) { throw new DOMException(error.message, 'PageCopyLayerError'); }
  repairSameDocumentPageLinks(source.pdf, target.pdf, mapping);
  repairCopiedResetForms(source.pdf, target.pdf, mapping);
  if (repairCalculations) repairCopiedFormCalculations(source.pdf, target.pdf, mapping);
  repairFixedPageCopyLabels(source.pdf, target.pdf, mapping);
  if (source.pdf.catalog.has(name('StructTreeRoot'))) writer.add(source.pdf, mapping);
  writer.attach();
  return { bytes: await saveRewritablePdf(target.pdf, { minimumVersion: writer.minimumVersion }) };
}

export function preparePdfAssembly(bytes, sources, options) {
  return transferPageObjects(bytes, sources, options);
}

async function extractionSource(source, requireNavigation) {
  const input = await source.arrayBuffer().then((data) => loadRewritablePdf(data, { inspectSigned: true })).catch(() => null);
  if (requireNavigation && !input?.pdf) throw new DOMException('The source navigation could not be read.', 'ExtractSourceError');
  return input?.pdf;
}

export async function readSplitBookmarks(source) {
  return splitSourceBookmarks(await extractionSource(source, true));
}

const extractLayersError = () => new DOMException('The extracted PDF layers could not be verified.', 'ExtractLayersError');

export async function openPageExtractionSource({ source, keepTags, keepBookmarks }) {
  const pdf = await extractionSource(source, keepTags || keepBookmarks);
  let labels = standardPageLabels;
  let sourceLayers;
  if (pdf) {
    try { sourceLayers = preparePageLayerSource(pdf); }
    catch { throw extractLayersError(); }
    try { labels = readPageLabelSections(pdf, pdf.getPageCount()); }
    catch { /* Unreadable navigation labels do not prevent extraction. */ }
  }
  const logicalLabels = isPhysicalPageLabels(labels) ? null : labels;
  return (bytes, indices) => finishPageExtraction(bytes, indices, pdf, keepTags, keepBookmarks, logicalLabels, sourceLayers);
}

export async function preparePageExtraction(bytes, options) {
  const extract = await openPageExtractionSource(options);
  return extract(bytes, options.indices);
}

async function verifyProtectedCopyLayers(bytes, source, indices) {
  if (!bytes.byteLength || bytes.byteLength > pdfCopyByteLimit) throw extractLayersError();
  try {
    const { status, pdf } = await loadRewritablePdf(bytes);
    if (status !== 'ready') throw extractLayersError();
    if (!source) {
      verifyProtectedLayerGraph(pdf);
      return { pdf, bytes };
    }
    if (!installProtectedLayerCatalog(pdf, source, indices)) return { pdf, bytes };
    const output = await saveRewritablePdf(pdf);
    if (output.byteLength > pdfCopyByteLimit) throw extractLayersError();
    const reopened = await loadRewritablePdf(output);
    if (reopened.status !== 'ready') throw extractLayersError();
    const key = name('OCProperties'), saved = reopened.pdf.catalog.lookup(key);
    reopened.pdf.catalog.delete(key);
    if (!installProtectedLayerCatalog(reopened.pdf, source, indices) || !saved ||
        saved.toString() !== reopened.pdf.catalog.lookup(key)?.toString()) throw extractLayersError();
    return { pdf: reopened.pdf, bytes: output };
  } catch { throw extractLayersError(); }
}

export async function prepareProtectedPageExtraction(input, navigation, source, indices) {
  const { pdf, bytes } = await verifyProtectedCopyLayers(input, source, indices);
  const native = { bytes, skippedLinks: 0, unverifiedLinks: true };
  if (!navigation?.length || navigation.length !== pdf.getPageCount()) return native;
  if (!navigation.some((page) => page.links.length)) return { ...native, unverifiedLinks: false };
  try {
    const { skippedLinks, unverifiedLinks, edits } = remapProtectedExtractLinks(pdf, navigation);
    if (!edits.length) return { bytes, skippedLinks, unverifiedLinks };
    prunePdfObjects(pdf.context);
    const revised = await saveRewritablePdf(pdf);
    const reopened = await loadRewritablePdf(revised);
    if (reopened.status === 'ready' && verifyProtectedExtractLinks(reopened.pdf, navigation, edits)) {
      return { bytes: revised, skippedLinks, unverifiedLinks };
    }
  } catch { /* The verified native copy is still available when optional link repair fails. */ }
  return native;
}

function canResolveUri(uri, base) {
  try {
    new URL(uri, base);
    return true;
  } catch { return false; }
}

function hasRelativeUriAction(pdf, base) {
  return pdf.getPages().some((page) => annotationEntries(page).some(({ dict }) => {
    const action = tagValue(dict, 'A');
    if (tagValue(action, 'S') !== name('URI')) return false;
    const uri = pdfText(tagValue(action, 'URI'))?.trim();
    return uri && !canResolveUri(uri) && canResolveUri(uri, base);
  }));
}

async function finishPageExtraction(bytes, indices, source, keepTags, keepBookmarks, labels, sourceLayers) {
  const output = await loadRewritablePdf(bytes);
  if (output.status !== 'ready') throw new Error('The extracted PDF could not be prepared as a separate copy.');
  const { pdf } = output;
  if (pdf.getPageCount() !== indices.length) throw new Error('The extracted page count differs from the selection.');
  const { catalog } = pdf;
  const removedStructure = catalog.delete(name('StructTreeRoot'));
  const removedMarking = catalog.delete(name('MarkInfo'));
  const removedOutline = catalog.delete(name('Outlines'));
  const mapping = indices.map((from, to) => ({ from, to }));
  const resolve = source && extractedPageDestinations(source, pdf, indices);
  const links = resolve ? remapExtractedLinks(source, pdf, indices, resolve) : { changed: false, skippedLinks: 0 };
  const bookmarks = keepBookmarks ? copySelectedBookmarks(source, pdf, indices, resolve) : 0;
  const writer = pageTagWriter(pdf, [mapping], false);
  if (keepTags && source.catalog.has(name('StructTreeRoot'))) writer.add(source, mapping);
  writer.attach();
  let changed = links.changed || writer.cleared || removedStructure || removedMarking || removedOutline || bookmarks > 0 || writer.parts.length > 0;
  const minimumVersion = source ? pdfVersion(source) : 0;
  if (sourceLayers) {
    try {
      const layers = createPageLayerAssembly(pdf);
      layers.add(sourceLayers, mapping);
      changed = layers.finish(minimumVersion) || changed;
    } catch { throw extractLayersError(); }
  }
  changed = clearUnboundTabOrder(writer) || changed;
  if (labels) {
    const sections = compactPageLabelSections(projectPageLabelSections(labels, mapping));
    if (sections.length <= pageLabelSectionLimit && (!isPhysicalPageLabels(sections) || catalog.has(name('PageLabels')))) {
      writePageLabelSections(pdf, sections);
      changed = true;
    }
  }
  const language = source && tagValue(source.catalog, 'Lang');
  if (pdfText(language) && pdfText(language) !== pdfText(tagValue(catalog, 'Lang'))) {
    catalog.set(name('Lang'), language.clone(pdf.context));
    changed = true;
  }
  const sourceBase = tagValue(tagValue(source?.catalog, 'URI'), 'Base');
  const baseUrl = pdfText(sourceBase);
  const uri = tagValue(catalog, 'URI');
  if (baseUrl && webLink(baseUrl) && baseUrl !== pdfText(tagValue(uri, 'Base')) && hasRelativeUriAction(pdf, baseUrl)) {
    const base = sourceBase.clone(pdf.context);
    if (uri instanceof PDFDict) uri.set(name('Base'), base);
    else catalog.set(name('URI'), pdf.context.obj({ Base: base }));
    changed = true;
  }
  const result = { taggedPages: writer.tagged.size, skippedLinks: links.skippedLinks, bookmarks };
  if (!changed && minimumVersion <= pdfVersion(pdf)) return { bytes, ...result };
  prunePdfObjects(pdf.context);
  return { bytes: await saveRewritablePdf(pdf, { minimumVersion }), ...result };
}
