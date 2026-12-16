import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { layoutTagBounds, preflightTagPlaces, preflightTagTargets } from './preflight-tag-targets.js';
import { resolvedTagRole, tagEntries, tagValue } from './tagged-page-objects.js';

const key = PDFName.of;
const tagLimit = 120_000;
const reviewLimit = 2400;
const containerRoles = new Set(['Document', 'DocumentFragment', 'Part', 'Sect', 'Div', 'Art', 'StructTreeRoot']);
const standardNamespaces = new Set(['http://iso.org/pdf/ssn', 'http://iso.org/pdf2/ssn']);
const text = (value) => value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : '';

function firstPage(children, page) {
  let first = page ?? Infinity;
  for (const child of children) if (child.first != null) first = Math.min(first, child.first);
  return Number.isFinite(first) ? first : undefined;
}

function canReorder(role, children) {
  if (children.length < 2 || !children.every((child) => child.role && child.valid)) return false;
  if (containerRoles.has(role)) return true;
  if (role === 'L') return children.every((child) => child.role === 'LI');
  if (role === 'Table' || role === 'TBody') return children.every((child) => child.role === 'TR');
  return false;
}

export function readPreflightOrder(pdf, pages) {
  const treeRef = pdf.catalog.get(key('StructTreeRoot'));
  const tree = pdf.context.lookup(treeRef);
  const mapping = tagValue(tree, 'RoleMap');
  const { target, resolvePage } = preflightTagTargets(pdf, pages);
  const groups = [];
  const visited = new Set();
  let partial = false;
  let entries = 0;

  function walk(ref, tag, parent, path, inherited, depth) {
    if (++entries > tagLimit || depth > 48 || visited.has(tag)) {
      partial = true;
      return { fingerprint: ['skipped'], valid: false, children: [] };
    }
    visited.add(tag);
    const page = resolvePage(tag, inherited);
    const role = tag === tree ? 'StructTreeRoot' : resolvedTagRole(tag, mapping)?.decodeText();
    const namespace = tagValue(tag, 'NS');
    const namespaceName = text(tagValue(namespace, 'NS'));
    const title = text(tagValue(tag, 'T'));
    const alt = text(tagValue(tag, 'Alt'));
    const actualText = text(tagValue(tag, 'ActualText'));
    const fingerprint = [role, tagValue(tag, 'S')?.toString(), page, namespaceName, title, alt,
      actualText, text(tagValue(tag, 'Lang')), text(tagValue(tag, 'ID'))];
    const children = [];
    for (const [slot, childRef] of tagEntries(tag, 'K').entries()) {
      if (entries >= tagLimit) { partial = true; break; }
      const child = pdf.context.lookup(childRef);
      if (child instanceof PDFDict && tagValue(child, 'S') instanceof PDFName) {
        children.push(walk(childRef, child, tag, path.concat(slot), page, depth + 1));
      } else {
        entries++;
        let location;
        try { location = target(tag, childRef, page); }
        catch { location = null; }
        children.push({ valid: Boolean(location), first: location?.page, anchor: location,
          children: [], fingerprint: ['content', location, tagValue(child, 'Type')?.toString()] });
      }
    }
    const raw = tag.get(key('K'));
    const owned = !parent || tagValue(tag, 'P') === parent;
    const valid = owned && children.every((child) => child.valid);
    const standard = !namespace || standardNamespaces.has(namespaceName);
    const node = { id: ref instanceof PDFRef ? ref.toString() : undefined, path: path.join('/'), role, valid, owned, page, tag, standard,
      first: firstPage(children, page), bounds: layoutTagBounds(tag), title: (title || alt || actualText).slice(0, 240),
      displayRole: tagValue(tag, 'S')?.decodeText?.(), children, fingerprint, array: raw instanceof PDFRef ? raw.toString() : undefined };
    if (node.id && valid && standard &&
        tagValue(tag, 'K') instanceof PDFArray && canReorder(role, children) && children.some((child) => child.first)) groups.push(node);
    return node;
  }

  const root = tree instanceof PDFDict ? walk(treeRef, tree, null, [], undefined, 0) : null;
  return { root, groups: partial ? [] : groups.toReversed(), partial };
}

export function inspectPreflightOrder(pdf, pages) {
  const order = readPreflightOrder(pdf, pages);
  const groups = [];
  let count = 0;
  let partial = order.partial;
  for (const node of order.groups) {
    if (count + node.children.length > reviewLimit) { partial = true; continue; }
    count += node.children.length;
    const members = node.children.map((child, slot) => ({
      slot, role: child.role, title: child.title, page: child.first, places: preflightTagPlaces(child),
    }));
    groups.push({ id: node.id, path: node.path, role: node.role, title: node.title,
      page: firstPage(node.children), members });
  }
  return { groups, partial };
}

function orderedTree(node, plans) {
  if (!node) return null;
  const sequence = plans?.get(node.path);
  const children = sequence ? sequence.map((slot) => node.children[slot]) : node.children;
  return [node.fingerprint, children.map((child) => orderedTree(child, plans))];
}

export function planReadingOrder(pdf, pages, changes) {
  const before = readPreflightOrder(pdf, pages);
  const groups = new Map(before.groups.map((group) => [group.id, group]));
  const planned = new Map();
  for (const { id, path, slots } of changes) {
    const group = groups.get(id);
    if (!group || group.path !== path || planned.has(path) || !Array.isArray(slots) ||
        slots.length !== group.children.length || new Set(slots).size !== slots.length ||
        slots.some((slot) => !Number.isSafeInteger(slot) || slot < 0 || slot >= slots.length) ||
        slots.every((slot, index) => slot === index)) throw new Error('The selected reading group could not be matched.');
    planned.set(path, slots);
  }
  const original = JSON.stringify(orderedTree(before.root));
  const expected = JSON.stringify(orderedTree(before.root, planned));
  if (expected === original) throw new Error('The selected tags have no distinct native order.');

  function patches(inventory) {
    return inventory.groups.filter(({ path }) => planned.has(path)).map(({ id, path, array }) => {
      const slots = planned.get(path);
      return { id: array ?? id, update(previous) {
        const children = array ? previous : previous?.['/K'];
        if (!Array.isArray(children) || children.length !== slots.length) throw new Error('The selected tag group is unavailable.');
        const ordered = slots.map((slot) => children[slot]);
        return array ? ordered : { ...previous, '/K': ordered };
      } };
    });
  }

  return {
    edits: patches(before),
    relocate(copy, copyPages) {
      const inspected = readPreflightOrder(copy, copyPages);
      if (inspected.partial || JSON.stringify(orderedTree(inspected.root)) !== original) return null;
      const relocated = patches(inspected);
      return relocated.length === planned.size ? relocated : null;
    },
    verify(copy, copyPages) {
      const inspected = readPreflightOrder(copy, copyPages);
      return !inspected.partial && JSON.stringify(orderedTree(inspected.root)) === expected;
    },
  };
}
