import { readingLayout } from './layout.js';
import { markedOccurrence, markedText } from './marked-content.js';
import { selectableTextMask } from './searchable-regions.js';
import { overlapArea, viewportBox } from './viewport.js';

export const headingPageLimit = 200;
export const headingCountLimit = 5000;
export const headingTitleLimit = 240;
export const headingLevelLimit = 6;
const pageCandidateLimit = 120;
const fold = (value) => value.normalize('NFKC').toLocaleLowerCase().trim().replace(/\s+/gu, ' ');
const bannedRoles = new Set(['Artifact', 'Table', 'TR', 'TH', 'TD', 'Figure', 'Formula', 'Caption', 'TOC', 'TOCI']);

export function headingLevel(value) {
  const text = value.normalize('NFKC');
  if (/^(?:chapter|part|section|appendix)\s+[\dIVXLCDM]+\b/iu.test(text) ||
      /^第[\d〇零一二三四五六七八九十百千]+[篇部章节卷]/u.test(text)) return 1;
  const prefix = /^(\d{1,3}(?:\.\d{1,3})*)[.)、]?\s+(?=\p{L})/u.exec(text);
  if (prefix) return Math.min(headingLevelLimit, prefix[1].split('.').length);
  if (/^[一二三四五六七八九十]+、(?=\p{L})/u.test(text)) return 1;
  if (/^\([一二三四五六七八九十]+\)\s*(?=\p{L})/u.test(text)) return 2;
  return undefined;
}

function extend(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

function onPage(bounds, view) {
  const x = Math.max(0, bounds.x);
  const y = Math.max(0, bounds.y);
  const width = Math.min(view.width, bounds.x + bounds.width) - x;
  const height = Math.min(view.height, bounds.y + bounds.height) - y;
  return width >= 2 && height >= 2 ? { x, y, width, height } : null;
}

function titleText(value) {
  return value.replace(/\s+/gu, ' ').trim().slice(0, headingTitleLimit);
}

function joinTitle(a, b) {
  return /\p{Script=Han}$/u.test(a) && /^\p{Script=Han}/u.test(b) ? a + b : a + ' ' + b;
}

function taggedHeadings(tree, occurrences, styles, view) {
  let budget = 2200;
  const headings = [];
  function collect(node, group, depth) {
    if (--budget < 0 || depth > 48 || bannedRoles.has(node.role)) return;
    const role = group?.role;
    if (node.type === 'content' && group) {
      const content = markedOccurrence(occurrences, node.id, group.reliableRole ?? role);
      if (!content || !content.items.length) { group.uncertain = true; return; }
      for (const item of content.items) {
        const area = selectableTextMask(item, styles[item.fontName], view)?.bounds;
        const box = area && onPage(area, view);
        if (!box) continue;
        group.bounds = group.bounds ? extend(group.bounds, box) : box;
        if (group.text.length < headingTitleLimit) group.text = joinTitle(group.text, item.str.trim());
      }
      return;
    }
    if (/^H[1-6]?$/u.test(node.role ?? '')) {
      const heading = { role: node.role, text: '', uncertain: false };
      for (const child of node.children ?? []) collect(child, heading, depth + 1);
      const title = titleText(node.actualText || heading.text);
      if (!heading.uncertain && heading.bounds && title) headings.push({
        title, bounds: heading.bounds, level: Number(node.role.slice(1)) || headingLevel(title) || 1, source: 'tag',
      });
      return;
    }
    const nested = group && node.role && node.role !== role ? { ...group, reliableRole: node.role } : group;
    for (const child of node.children ?? []) collect(child, nested, depth + 1);
    if (group && nested !== group) Object.assign(group, { text: nested.text, bounds: nested.bounds, uncertain: nested.uncertain });
  }
  for (const node of tree?.children ?? []) collect(node, null, 0);
  return headings;
}

function cancelNoise(line, bounds, view) {
  if (line.vertical || line.text.length > headingTitleLimit || line.widestGap > line.size * 2.8) return true;
  if (!/\p{L}/u.test(line.text) || bounds.height < line.size * .64) return true;
  if (bounds.y + bounds.height > view.height * .965) return true;
  if (/^(?:(?:table|fig(?:ure)?|plate)\s+\d|[图表]\s*[\d〇零一二三四五六七八九十]+)\b/iu.test(line.text)) return true;
  return /^[\p{Lu}\d./\s_-]+\s*\([\p{L}\d/%°µ. -]{1,18}\)$/u.test(line.text);
}

function visualHeadings(lines, bodySize, view) {
  const headings = [];
  for (const line of lines) {
    const bounds = headingLineBounds(line, view);
    if (!bounds || cancelNoise(line, bounds, view)) continue;
    const level = headingLevel(line.text);
    const ratio = line.size / bodySize;
    if (ratio < (level ? 1.02 : 1.28) || !level && /[.!?。！？]$/u.test(line.text)) continue;
    const previous = headings.at(-1);
    const follows = previous && previous.lane === line.lane && !level &&
      Math.abs(previous.size - line.size) < line.size * .12 &&
      Math.abs(previous.bounds.x - bounds.x) < line.size * 1.1 &&
      bounds.y > previous.bounds.y && bounds.y - previous.bounds.y <= line.size * 1.65;
    if (follows && previous.title.length + line.text.length < headingTitleLimit) {
      previous.title = joinTitle(previous.title, line.text);
      previous.bounds = extend(previous.bounds, bounds);
    } else headings.push({ title: titleText(line.text), bounds, level, source: 'layout', size: line.size, lane: line.lane });
    if (headings.length > pageCandidateLimit * 2) break;
  }
  return headings;
}

export function headingLineBounds(line, view) {
  return onPage({ x: line.x - 1, y: view.height - line.y - line.size * .88,
    width: line.right - line.x + 2, height: line.size * 1.12 }, view);
}

export function headingLocation(bounds, view, unrotated) {
  const first = view.convertToPdfPoint(bounds.x, bounds.y);
  const opposite = view.convertToPdfPoint(bounds.x + bounds.width, bounds.y + bounds.height);
  const raw = viewportBox(unrotated, [...first, ...opposite]);
  const anchor = view.convertToPdfPoint(bounds.x, Math.max(0, bounds.y - 5));
  const [x, y] = unrotated.convertToViewportPoint(...anchor);
  return {
    box: { x: raw.left / unrotated.width, y: raw.top / unrotated.height,
      width: raw.width / unrotated.width, height: raw.height / unrotated.height },
    anchor: { x: x / unrotated.width, y: y / unrotated.height },
  };
}

export function bookmarkTitleKeys(entries) {
  const keys = new Map();
  for (const entry of entries) {
    const key = fold(entry.sourceTitle ?? entry.title);
    if (!key) continue;
    if (!keys.has(key)) keys.set(key, []);
    keys.get(key).push(entry.id);
  }
  return keys;
}

export function bookmarkTitleLocations(lines, view, unrotated, keys) {
  const positions = new Map();
  for (const [index, line] of lines.entries()) {
    if (line.vertical || line.y < view.height * .065 || line.y > view.height * .98) continue;
    const bounds = headingLineBounds(line, view);
    if (!bounds) continue;
    const following = lines[index + 1];
    const wrapped = following?.lane === line.lane && line.y > following.y && line.y - following.y <= line.size * 1.5 &&
      Math.abs(following.x - line.x) < line.size * 2 && !following.vertical;
    const text = fold(line.text);
    const combined = wrapped && fold(joinTitle(line.text, following.text));
    const ids = keys.get(text) ?? (combined && keys.get(combined));
    if (!ids) continue;
    const bottom = keys.has(text) ? null : headingLineBounds(following, view);
    const box = bottom ? extend(bounds, bottom) : bounds;
    const found = headingLocation(box, view, unrotated);
    for (const id of ids) positions.set(id, positions.has(id) ? null : found);
  }
  return positions;
}

export function pageHeadingCandidates({ tree, items, styles, view, unrotated, project }) {
  const { occurrences, visible, limited } = markedText(items);
  const { lines = [], bodySize = 1, truncated } = readingLayout(visible, view.width, project, { retainGeometry: true });
  const tags = taggedHeadings(tree, occurrences, styles, view);
  const visual = visualHeadings(lines, bodySize, view).filter((entry) => !tags.some((tag) =>
    fold(tag.title) === fold(entry.title) && Math.abs(tag.bounds.y - entry.bounds.y) < entry.bounds.height ||
    overlapArea(entry.bounds, tag.bounds) >= entry.bounds.width * entry.bounds.height * .48));
  const ordered = [...tags, ...visual].map((entry) => ({
    ...entry,
    order: lines.findIndex((line) => line.x >= entry.bounds.x - line.size && line.x < entry.bounds.x + entry.bounds.width &&
      view.height - line.y >= entry.bounds.y && view.height - line.y <= entry.bounds.y + entry.bounds.height),
  })).sort((a, b) => (a.order < 0 || b.order < 0 ? a.bounds.y - b.bounds.y : a.order - b.order) || a.bounds.x - b.bounds.x);
  return { hasText: visible.length > 0, limited: limited || truncated || ordered.length > pageCandidateLimit,
    candidates: ordered.slice(0, pageCandidateLimit).map(({ bounds, lane, order, ...entry }) => ({
      ...entry, ...headingLocation(bounds, view, unrotated),
      margin: bounds.y < view.height * .14 ? 'top' : bounds.y > view.height * .8 ? 'bottom' : undefined,
    })) };
}

export function finishHeadingCandidates(pages) {
  const counts = new Map();
  const marginKey = ({ margin, title }) => margin + ':' + fold(title).replace(/\d+/gu, '#');
  for (const { candidates } of pages) {
    const pageKeys = new Set(candidates.filter(({ source, margin }) => source === 'layout' && margin).map(marginKey));
    for (const key of pageKeys) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const retained = pages.flatMap(({ page, candidates }) => candidates.filter((entry) =>
    entry.source === 'tag' || !entry.margin || counts.get(marginKey(entry)) < Math.max(2, Math.ceil(pages.length / 4)))
    .map((entry, index) => ({ ...entry, page, id: page + ':' + index })));
  const sizes = [];
  for (const { size } of retained.filter(({ source }) => source === 'layout').sort((a, b) => b.size - a.size)) {
    if (!sizes.some((value) => Math.abs(value - size) <= value * .15) && sizes.length < 3) sizes.push(size);
  }
  return { limited: retained.length > headingCountLimit,
    candidates: retained.slice(0, headingCountLimit).map((entry) => ({
      ...entry, level: entry.level ?? 1 + Math.max(0, sizes.findIndex((size) => Math.abs(size - entry.size) <= size * .15)),
    })) };
}

const headingBookmarkKey = (title, page) => page + ':' + fold(title ?? '');

export function headingPagePoint(entry, page, key) {
  const area = entry[key];
  return { x: area.x * page.size.width, y: area.y * page.size.height,
    ...(key === 'box' && { width: area.width * page.size.width, height: area.height * page.size.height }) };
}

function destinationDistance(entry, page, destination) {
  const box = headingPagePoint(entry, page, 'box');
  if (destination.kind === 'fitR') {
    return overlapArea(box, destination) >= box.width * box.height * .55 ? 0 : Infinity;
  }
  const sideways = Math.abs(page.rotation ?? 0) % 180 === 90;
  const along = sideways ? 'x' : 'y';
  const across = sideways ? 'y' : 'x';
  const distance = (axis, value) => Math.max(0, box[axis] - value,
    value - box[axis] - box[axis === 'x' ? 'width' : 'height']);
  const a = destination[along], b = destination[across];
  const thickness = box[sideways ? 'width' : 'height'];
  if (Number.isFinite(a)) {
    const primary = distance(along, a);
    if (primary > Math.min(30, Math.max(12, thickness))) return Infinity;
    return primary + (Number.isFinite(b) ? Math.min(24, distance(across, b)) / 3 : 0);
  }
  if (Number.isFinite(b)) return distance(across, b) <= 16 ? distance(across, b) : Infinity;
  return 0;
}

function bookmarkDistance(entry, page, destination) {
  if (entry.source !== 'printed') return destination && entry.box ? destinationDistance(entry, page, destination) : 0;
  const explicit = entry.customPosition && entry.anchor ?
    { kind: 'xyz', ...headingPagePoint(entry, page, 'anchor'), zoom: null } : entry.box ? null : entry.destination;
  if (explicit && destination?.kind === explicit.kind) {
    const sameZoom = Math.abs((explicit.zoom ?? 0) - (destination.zoom ?? 0)) < .00001;
    const sameArea = ['x', 'y', 'width', 'height'].every((key) => {
      const a = explicit[key] ?? null, b = destination[key] ?? null;
      return a === b || Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1;
    });
    if (sameZoom && sameArea) return 0;
  }
  if (!explicit && destination && entry.box) return destinationDistance(entry, page, destination);
  return Infinity;
}

export function existingHeadingMatches(entries, pages, existing) {
  const candidates = new Map();
  for (const entry of entries) {
    const key = headingBookmarkKey(entry.title, entry.page);
    const list = candidates.get(key);
    if (list) list.push(entry);
    else candidates.set(key, [entry]);
  }
  const matched = new Map();
  for (const { title, pageNumber, ref, target } of existing) {
    const page = pages[pageNumber - 1];
    const options = candidates.get(headingBookmarkKey(title, pageNumber));
    if (!page || !options) continue;
    const destination = target?.destination;
    const scores = options.map((entry) => ({ entry, distance: bookmarkDistance(entry, page, destination) }))
      .sort((a, b) => a.distance - b.distance);
    const [first, second] = scores;
    if (!Number.isFinite(first.distance) || second && second.distance - first.distance < 3) continue;
    const id = first.entry.id;
    matched.set(id, matched.has(id) ? null : ref ?? null);
  }
  return matched;
}

export function headingBookmarkPlan(entries, pages, existing = []) {
  const matched = existingHeadingMatches(entries, pages, existing);
  const parents = [];
  return entries.flatMap((entry) => {
    const { id, level, page: pageNumber } = entry;
    const page = pages[pageNumber - 1];
    const title = titleText(entry.title);
    const ref = matched.get(id);
    const create = !matched.has(id) && entry.checked !== false;
    while (parents.length && parents.at(-1).level >= level) parents.pop();
    const parent = parents.findLast((candidate) => candidate.ref || candidate.create);
    parents.push({ id, level, ref, create });
    if (!create) return [];
    const point = page && entry.anchor && headingPagePoint(entry, page, 'anchor');
    if (!title || !Number.isInteger(level) || level < 1 || level > headingLevelLimit ||
      !page || point && !Object.values(point).every(Number.isFinite) ||
      !point && !entry.destination) throw new Error('Review the selected bookmark titles, levels and pages.');
    return [{ id, parentId: parent?.create ? parent.id : null, parentRef: parent?.ref, open: true, title, pageNumber,
      destination: point ? { kind: 'xyz', x: Math.max(0, Math.min(page.size.width, point.x)),
        y: Math.max(0, Math.min(page.size.height, point.y)), zoom: null } : entry.destination }];
  });
}
