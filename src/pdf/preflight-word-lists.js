import { PDFName } from 'pdf-lib';
import { preflightTagPlaces } from './preflight-tag-targets.js';
import { tagEntries, tagValue } from './tagged-page-objects.js';

const itemLimit = 3_200;
const markLimit = 192;
const inlineRoles = new Set(['Span', 'Link', 'Reference', 'Quote', 'Code', 'Em', 'Strong', 'Sub', 'Annot', 'BibEntry']);

function listNumbering(tag, classMap) {
  const { context } = tag;
  const classes = tagEntries(tag, 'C').flatMap((operand) => {
    const name = context.lookup(operand);
    return name instanceof PDFName ? tagEntries(classMap, name.decodeText()) : [];
  });
  for (const operand of [...classes, ...tagEntries(tag, 'A')].reverse()) {
    const dictionary = context.lookup(operand);
    if (tagValue(dictionary, 'O') !== PDFName.of('List')) continue;
    const value = tagValue(dictionary, 'ListNumbering');
    if (value !== undefined) return value instanceof PDFName ? value.decodeText() : 'None';
  }
}

function textPlace(node) {
  let marks = 0;
  function hasTextShape(child) {
    if (!child.valid) return false;
    if (child.anchor) return child.anchor.mcid == null || ++marks <= markLimit;
    return child.standard && inlineRoles.has(child.role) && child.children.every(hasTextShape);
  }
  if (!node.children.every(hasTextShape) || !marks) return null;
  const places = preflightTagPlaces(node).filter((place) => place.marks.length);
  return places.length === 1 && places[0].marks.length === marks ? places[0] : null;
}

function listBody(body, readNested) {
  const parts = [];
  let inline = [];
  function flush() {
    if (!inline.length) return true;
    const place = textPlace({ ...body, children: inline });
    if (place) parts.push({ kind: 'text', ...place });
    inline = [];
    return Boolean(place);
  }
  for (const child of body.children) {
    if (child.role !== 'P' && child.role !== 'L') { inline.push(child); continue; }
    if (!flush() || !child.standard) return null;
    if (child.role === 'L') {
      const list = readNested(child);
      if (!list) return null;
      parts.push(list);
    } else {
      const place = textPlace(child);
      if (!place) return null;
      parts.push({ kind: 'text', ...place });
    }
  }
  return flush() && parts[0]?.kind === 'text' ? parts : null;
}

export function readTaggedWordLists(order, selected) {
  const pages = new Map();
  if (!order.root || order.partial) return pages;
  const classMap = tagValue(order.root.tag, 'ClassMap');
  let remaining = itemLimit;
  function readList(node, depth) {
    if (!node.valid || !node.standard || depth > 8) return null;
    const members = node.children[0]?.role === 'Caption' && depth === 0 ? node.children.slice(1) : node.children;
    if (members.some((item) => item.role !== 'LI')) return null;
    const included = depth === 0 ? members.filter((item) => selected.has(item.children[0]?.first)) : members;
    if (!included.length || included.length > remaining) return null;
    remaining -= included.length;
    const items = [];
    for (const item of included) {
      const [label, body] = item.children;
      if (!item.standard || item.children.length !== 2 || label.role !== 'Lbl' ||
          body.role !== 'LBody' || !label.standard || !body.standard) return null;
      const mark = textPlace(label);
      const parts = listBody(body, (child) => readList(child, depth + 1));
      const page = mark?.page;
      if (!page || !parts || parts.some((part) => part.kind === 'list' ?
        part.items.some((child) => child.page !== page) : part.page !== page)) return null;
      items.push({ page, label: mark, parts });
    }
    return { kind: 'list', id: node.path, scheme: listNumbering(node.tag, classMap), items };
  }

  function visit(node) {
    if (!remaining) return;
    if (node.role === 'Table') return;
    if (node.role === 'L') {
      const list = readList(node, 0);
      if (!list || list.items.some(({ page }, index) => index && list.items[index - 1].page > page)) return;
      for (let first = 0; first < list.items.length;) {
        const page = list.items[first].page;
        let last = first + 1;
        while (list.items[last]?.page === page) last++;
        if (selected.has(page)) {
          if (!pages.has(page)) pages.set(page, []);
          pages.get(page).push({ ...list, items: list.items.slice(first, last) });
        }
        first = last;
      }
      return;
    }
    for (const child of node.children) visit(child);
  }
  visit(order.root);
  return pages;
}
