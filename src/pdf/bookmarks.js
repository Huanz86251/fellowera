import { webLink } from '../data/json.js';
import { viewportBox } from './viewport.js';

export const explicitDestinationOperands = Object.freeze({ XYZ: 3, Fit: 0, FitB: 0, FitH: 1, FitBH: 1, FitV: 1, FitBV: 1, FitR: 4 });

export function validOpeningTarget(target) {
  if (target === null) return true;
  if (!Number.isSafeInteger(target?.page) || target.page < 1 || !Object.hasOwn(explicitDestinationOperands, target.type) ||
      !Array.isArray(target.values) || target.values.length !== explicitDestinationOperands[target.type]) return false;
  if (target.type === 'FitR') {
    const [left, bottom, right, top] = target.values;
    return target.values.every(Number.isFinite) && left < right && bottom < top;
  }
  return target.values.every((value) => value === null || Number.isFinite(value)) &&
    (target.type !== 'XYZ' || target.values[2] === null || target.values[2] >= 0);
}

export function readBookmarks(items) {
  const entries = [];
  const queue = items ? [{ items, parentId: null, index: 0 }] : [];
  while (queue.length) {
    const branch = queue[queue.length - 1];
    if (branch.index === branch.items.length) { queue.pop(); continue; }
    const entry = branch.items[branch.index++];
    const id = entries.length;
    const color = entry.color?.length === 3 ? '#' + Array.from(entry.color, (channel) => channel.toString(16).padStart(2, '0')).join('') : null;
    entries.push({
      id, parentId: branch.parentId, title: entry.title, open: (entry.count ?? 0) >= 0,
      dest: entry.dest, href: webLink(entry.url ?? ''), bold: entry.bold, italic: entry.italic, color,
    });
    if (entry.items?.length) queue.push({ items: entry.items, parentId: id, index: 0 });
  }
  return entries;
}

export function editBookmarks(items, pages) {
  const pageNumbers = new Map(pages.map((page) => [page.ref.objectNumber, page.index + 1]));
  return items.map((item) => ({
    ...item,
    id: item.ref.objectNumber,
    parentId: item.parent?.objectNumber ?? null,
    pageNumber: pageNumbers.get(item.target?.destination?.page?.objectNumber),
  }));
}

export function bookmarksTargetingDeletedPages(items, removedPages) {
  const removed = new Set(removedPages.filter(({ kind }) => kind === 'objectNumber').map(({ objectNumber }) => objectNumber));
  return items.flatMap(({ ref, target }) => {
    const page = target?.kind === 'goto' && target.destination?.page;
    return ref.kind === 'objectNumber' && page?.kind === 'objectNumber' && removed.has(page.objectNumber) ?
      [{ ref, objectNumber: ref.objectNumber, target: page.objectNumber, expectedTarget: target }] : [];
  });
}

export function sourceBookmarks(items, pages, { describeUnsupported = false } = {}) {
  return editBookmarks(items, pages).map(({ id, parentId, title, open, bold, italic, color, pageNumber, target }) => {
    const href = target?.kind === 'uri' ? webLink(target.uri) : undefined;
    return { id, parentId, title, open, bold, italic, color, pageNumber,
      destination: pageNumber ? target.destination : undefined, href,
      ...(describeUnsupported && target && !href && !pageNumber ? { unsupported: true } : {}) };
  });
}

export function selectSourceBookmarks(items, numbers, mode, filename) {
  if (mode === 'none' || !numbers.length) return [];
  const selected = new Set(numbers), parents = new Set();
  const kept = [];
  if (mode !== 'files') {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      const pageNumber = selected.has(item.pageNumber) ? item.pageNumber : undefined;
      if (!pageNumber && !item.href && !parents.has(item.id)) continue;
      kept.push({ ...item, pageNumber, destination: pageNumber ? item.destination : undefined });
      parents.add(item.parentId);
    }
    kept.reverse();
  }
  if (mode === 'keep') return kept;
  const source = { id: 'source', parentId: null, title: filename.replace(/\.pdf$/iu, '') || filename,
    pageNumber: numbers[0], destination: { kind: 'fit' }, open: false };
  return [source, ...kept.map((item) => item.parentId === null ? { ...item, parentId: source.id } : item)];
}

export function sourceBookmarkOperations(bookmarks, pageNumbers, takeObjectNumber) {
  const refs = new Map();
  const parents = new Set(bookmarks.map(({ parentId }) => parentId));
  const expand = [];
  const create = bookmarks.map(({ id, parentId, parentRef, title, open, bold, italic, color, destination, pageNumber, href }) => {
    const objectNumber = takeObjectNumber();
    const ref = { kind: 'objectNumber', objectNumber };
    refs.set(id, ref);
    if (open && parents.has(id)) expand.push({ type: 'outline.update', ref, patch: { open: true } });
    const target = destination ? { kind: 'goto', destination: { ...destination,
      page: { kind: 'objectNumber', objectNumber: pageNumbers.get(pageNumber) } } } : href ? { kind: 'uri', uri: href } : null;
    return { type: 'outline.create', objectNumber, parent: refs.get(parentId) ?? parentRef ?? null,
      data: { title, bold, italic, color, target } };
  });
  return [...create, ...expand];
}

export function bookmarkTree(items) {
  const nodes = new Map(items.map((item) => [item.id, item]));
  const children = new Map();
  for (const item of items) {
    const parent = nodes.has(item.parentId) ? item.parentId : null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(item);
    else children.set(parent, [item]);
  }
  return { nodes, children };
}

export function bookmarkParents(tree, id) {
  const parents = new Set();
  let node = tree.nodes.get(id);
  while (node?.parentId != null && !parents.has(node.parentId)) {
    parents.add(node.parentId);
    node = tree.nodes.get(node.parentId);
  }
  return parents;
}

export function bookmarkSubtree(tree, id) {
  const found = new Set();
  const next = [id];
  while (next.length) {
    const key = next.pop();
    if (found.has(key)) continue;
    found.add(key);
    for (const child of tree.children.get(key) ?? []) next.push(child.id);
  }
  return found;
}

export const bookmarkQueryText = (text) => text.normalize('NFKC').toLocaleLowerCase();

export function visibleBookmarks(tree, query, expanded, excluded) {
  const term = bookmarkQueryText(query.trim());
  const matches = new Set();
  const visible = new Set();
  if (term) {
    for (const node of tree.nodes.values()) {
      if (excluded?.has(node.id) || !bookmarkQueryText(node.title).includes(term)) continue;
      matches.add(node.id);
      let member = node;
      while (member && !visible.has(member.id)) {
        visible.add(member.id);
        member = tree.nodes.get(member.parentId);
      }
    }
  }
  const rows = [];
  const seen = new Set();
  const queue = [{ items: tree.children.get(null) ?? [], index: 0 }];
  while (queue.length) {
    const branch = queue[queue.length - 1];
    if (branch.index === branch.items.length) { queue.pop(); continue; }
    const node = branch.items[branch.index++];
    if (seen.has(node.id) || excluded?.has(node.id) || term && !visible.has(node.id)) continue;
    seen.add(node.id);
    const children = tree.children.get(node.id) ?? [];
    const nested = excluded ? children.filter((item) => !excluded.has(item.id)) : children;
    const hasChildren = nested.length > 0;
    const open = hasChildren && (term ? nested.some((item) => visible.has(item.id)) : expanded.get(node.id) ?? node.open);
    rows.push({ node, level: queue.length - 1, hasChildren, open: Boolean(open) });
    if (open) queue.push({ items: nested, index: 0 });
  }
  return { rows, matches: matches.size };
}

export function bookmarkMove(tree, item, target, placement) {
  if (target == null) {
    const roots = tree.children.get(null) ?? [];
    return item.parentId == null && roots.at(-1)?.id === item.id ? null : { parent: null, position: 'end' };
  }
  if (target.id === item.id || bookmarkParents(tree, target.id).has(item.id)) return null;
  if (placement === 'child') {
    const children = tree.children.get(target.id);
    return item.parentId === target.id && children?.at(-1)?.id === item.id ? null : { parent: target.ref, position: 'end' };
  }
  if (placement !== 'before' && placement !== 'after') return null;
  const siblings = tree.children.get(target.parentId) ?? [];
  const at = siblings.findIndex((sibling) => sibling.id === target.id);
  const neighbor = siblings[at + (placement === 'before' ? -1 : 1)];
  if (neighbor?.id === item.id) return null;
  return { parent: target.parent ?? null, position: { [placement]: target.ref } };
}

export function bookmarkView(destination, page, width, height, opening = false) {
  const [, mode, a, b, c, d] = destination ?? [];
  const fitWidth = width / page.width;
  const fitHeight = height / page.height;
  const [left, top] = opening ? page.convertToPdfPoint(0, 0) : [page.viewBox[0], page.viewBox[3]];
  const coordinate = (value, fallback) => Number.isFinite(value) ? value : fallback;
  switch (mode?.name) {
    case 'XYZ':
      return { scale: c > 0 ? c : undefined,
        point: opening && a == null && b == null ? undefined : [coordinate(a, left), coordinate(b, top)] };
    case 'Fit':
    case 'FitB':
      return { scale: Math.min(fitWidth, fitHeight) };
    case 'FitH':
    case 'FitBH':
      return { scale: fitWidth, point: opening && a == null ? undefined : [left, coordinate(a, top)] };
    case 'FitV':
    case 'FitBV':
      return { scale: fitHeight, point: opening && a == null ? undefined : [coordinate(a, left), top] };
    case 'FitR': {
      const box = viewportBox(page, [a, b, c, d]);
      if (!box) return {};
      const scale = Math.min(width / box.width, height / box.height);
      return { scale: Number.isFinite(scale) && scale > 0 ? scale : undefined, rectangle: [a, b, c, d] };
    }
    default:
      return {};
  }
}
