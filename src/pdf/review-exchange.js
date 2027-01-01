import { annotationKey, buildCommentThreads, pageBoxOf, pagePointOf, pageQuadOf, pageRefsEqual,
  pdfPointOf, pdfQuadOf, pdfRectOf } from '@embedpdf/engine-core/public';
import { reviewDate, reviewFlags, reviewKinds, reviewMarkKinds } from './review-xfdf.js';

const notes = { comment: 'Comment', key: 'Key', note: 'Note', help: 'Help',
  'new-paragraph': 'NewParagraph', paragraph: 'Paragraph', insert: 'Insert' };
const authorFields = ['contents', 'subject', 'author'];
const quadCorners = ['upperLeft', 'upperRight', 'lowerLeft', 'lowerRight'];
const lineEndings = {
  none: 'None', square: 'Square', circle: 'Circle', diamond: 'Diamond', 'open-arrow': 'OpenArrow',
  'closed-arrow': 'ClosedArrow', butt: 'Butt', 'reverse-open-arrow': 'ROpenArrow',
  'reverse-closed-arrow': 'RClosedArrow', slash: 'Slash',
};
const keyOf = (ref) => ref.kind === 'objectNumber' ? 'object:' + ref.objectNumber : 'index:' + ref.index;
const entryKey = (index, name) => index + '\u0000' + name;
const optionalColor = (color) => /^#[0-9a-f]{6}$/iu.test(color ?? '') ? color : undefined;
const normalized = (value) => value == null ? '' : value.toString().trim().toLowerCase().replace(/[-_\s]+/gu, '');

function numeric(value) {
  const token = (value ?? '').trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(token)) return NaN;
  const number = Number(token);
  return Math.abs(number) <= 1e7 ? number : NaN;
}

function numerics(text, max) {
  if (!text?.trim()) return [];
  const fields = text.trim().split(/\s*[,;]\s*|\s+/u, max + 1);
  if (fields.length > max) return [];
  const values = fields.map(numeric);
  return values.every(Number.isFinite) ? values : [];
}

function rectangle(value) {
  const values = numerics(value, 4);
  if (values.length !== 4) return null;
  const [x, y, right, top] = values;
  return { left: Math.min(x, right), bottom: Math.min(y, top), right: Math.max(x, right), top: Math.max(y, top) };
}

const point = (list, index) => ({ x: list[index], y: list[index + 1] });
const intersects = (box, size) => box.width > 0 && box.height > 0 && box.x < size.width && box.y < size.height &&
  box.x + box.width > 0 && box.y + box.height > 0;
const closePoint = (a, b) => a && b && Math.abs(a.x - b.x) < .3 && Math.abs(a.y - b.y) < .3;
const closeRect = (a, b) => closePoint(a, b) && Math.abs(a.width - b.width) < .3 && Math.abs(a.height - b.height) < .3;
const normalizedRotation = (angle) => ((angle % 360) + 360) % 360;

export function sameReviewPlacement(before, after) {
  if (before?.ref?.kind !== 'objectNumber' || after?.ref?.kind !== 'objectNumber' ||
      !before.size || !after.size || !before.pdfCropBox || !after.pdfCropBox) return false;
  return Number.isSafeInteger(before.ref.objectNumber) && Number.isSafeInteger(before.index) &&
    pageRefsEqual(before.ref, after.ref) && before.index === after.index &&
    [before.rotation, before.userUnit, before.size.width, before.size.height].every(Number.isFinite) &&
    before.rotation === after.rotation && before.userUnit === after.userUnit &&
    before.size.width === after.size.width && before.size.height === after.size.height &&
    ['left', 'bottom', 'right', 'top'].every((edge) =>
      Number.isFinite(before.pdfCropBox[edge]) && before.pdfCropBox[edge] === after.pdfCropBox[edge]);
}

function fromXfdf(row, page) {
  const { properties, kind } = row;
  const rect = rectangle(properties.rect);
  if (!rect || !page.pdfCropBox) return { issue: 'geometry' };
  const visible = page.pdfCropBox;
  const box = pageBoxOf(rect, visible);
  if (!intersects(box, page.size)) return { issue: 'outside' };
  const contents = row.contents ?? row.rich ?? null;
  const title = properties.title || null;
  if ((contents?.length ?? 0) > 32_768 || (title?.length ?? 0) > 512 ||
      (properties.subject?.length ?? 0) > 512 || (properties.name?.length ?? 0) > 512 || (properties.inreplyto?.length ?? 0) > 512) {
    return { issue: 'length' };
  }
  const native = { subtype: kind, rect: box, nm: properties.name || null, contents, author: title,
    subject: properties.subject || null, createdAt: reviewDate(properties.creationdate), modifiedAt: reviewDate(properties.date),
    page: page.ref, hasAppearance: false, appearanceState: null, structurePosition: null };
  const flagSet = new Set((properties.flags ?? '').toLowerCase().split(/[\s,]+/u));
  for (const [flag, field] of Object.entries(reviewFlags)) native[field] = flagSet.has(flag);
  const color = optionalColor(properties.color);
  const alpha = numeric(properties.opacity);
  if (color) native.color = color;
  if (alpha >= 0 && alpha <= 1) native.opacity = alpha;
  if (kind === 'text') {
    native.icon = Object.entries(notes).find(([, name]) => normalized(name) === normalized(properties.icon))?.[0] ?? 'comment';
    native.open = normalized(properties.open) === 'true';
    native.state = properties.state?.slice(0, 80) || null;
    native.stateModel = properties.statemodel?.slice(0, 80) || null;
    if (native.state && !native.stateModel) native.stateModel = /^(un)?marked$/iu.test(native.state) ? 'Marked' : 'Review';
    if (properties.inreplyto && normalized(properties.replytype) !== 'group') {
      native.noView = true;
      native.print = false;
    }
    if (native.state && !properties.inreplyto) return { issue: 'parent' };
  } else if (kind === 'caret') {
    const rotation = numeric(properties.rotation);
    if (Number.isFinite(rotation) && Math.abs(rotation) <= 360) native.rotation = normalizedRotation(rotation);
    if (normalized(properties.it) === 'replace') native.intent = 'replace';
    native.box = box;
  } else if (reviewMarkKinds.has(kind)) {
    const coords = numerics(properties.coords, 8192);
    if (!coords.length || coords.length % 8) return { issue: 'geometry' };
    native.quadPoints = [];
    for (let index = 0; index < coords.length; index += 8) {
      const quad = Object.fromEntries(quadCorners.map((corner, offset) => [corner, point(coords, index + offset * 2)]));
      const { upperLeft, upperRight, lowerLeft } = quad;
      const area = (upperRight.x - upperLeft.x) * (lowerLeft.y - upperLeft.y) -
        (upperRight.y - upperLeft.y) * (lowerLeft.x - upperLeft.x);
      if (Math.abs(area) < .01) return { issue: 'geometry' };
      native.quadPoints.push(pageQuadOf(quad, visible));
    }
    if (kind === 'highlight' && native.opacity == null) native.opacity = .43;
    if (kind === 'strikeout' && normalized(properties.it) === 'strikeouttextedit') native.intent = 'strikeout-text-edit';
  } else {
    const width = numeric(properties.width);
    if (width >= 0 && width <= 144 && (kind !== 'ink' || width > 0)) native.strokeWidth = width;
    const fill = optionalColor(properties.interiorcolor);
    if (fill && kind !== 'ink') native.interiorColor = fill;
    if (kind === 'ink') {
      let remaining = 24_000;
      native.inkList = row.strokes.map((stroke) => {
        const values = numerics(stroke, remaining);
        remaining -= values.length;
        return values.length % 2 ? [] : Array.from({ length: values.length / 2 }, (_, i) => pagePointOf(point(values, i * 2), visible));
      });
      if (!native.inkList.length || native.inkList.some((stroke) => !stroke.length)) return { issue: 'geometry' };
      if (normalized(properties.it) === 'inkhighlight') native.intent = 'ink-highlight';
    } else if (kind === 'line') {
      const start = numerics(properties.start, 2);
      const end = numerics(properties.end, 2);
      if (start.length !== 2 || end.length !== 2 || closePoint(point(start, 0), point(end, 0))) return { issue: 'geometry' };
      native.linePoints = { start: pagePointOf(point(start, 0), visible), end: pagePointOf(point(end, 0), visible) };
      const ending = (name) => Object.entries(lineEndings).find(([, raw]) => normalized(raw) === normalized(name))?.[0] ?? 'none';
      native.lineEndings = { start: ending(properties.head), end: ending(properties.tail) };
    } else native.box = box;
  }
  return { native, box };
}

// PDF status history is ordered by modification or creation time, to the second.
const statusDate = (mark) => reviewDate(mark.modifiedAt ?? mark.createdAt)?.slice(0, 19);

function sameMark(current, native) {
  if (current.subtype !== native.subtype || authorFields.some((field) => (current[field] ?? '') !== (native[field] ?? '')) ||
      normalized(current.state) !== normalized(native.state) || normalized(current.stateModel) !== normalized(native.stateModel) ||
      native.state && statusDate(current) !== statusDate(native) ||
      normalized(current.intent) !== normalized(native.intent) ||
      native.rotation != null && Math.abs(normalizedRotation(current.rotation ?? 0) - native.rotation) > .05 ||
      native.color && normalized(current.color) !== normalized(native.color) ||
      native.interiorColor && normalized(current.interiorColor) !== normalized(native.interiorColor) ||
      native.opacity != null && Math.abs(current.opacity - native.opacity) > .01 ||
      native.strokeWidth != null && Math.abs(current.strokeWidth - native.strokeWidth) > .05) return false;
  if (native.quadPoints) return current.quadPoints?.length === native.quadPoints.length &&
    native.quadPoints.every((quad, index) => quadCorners.every((corner) => closePoint(quad[corner], current.quadPoints[index][corner])));
  if (native.linePoints) return closePoint(current.linePoints?.start, native.linePoints.start) && closePoint(current.linePoints?.end, native.linePoints.end);
  if (native.inkList) return current.inkList?.length === native.inkList.length && native.inkList.every((stroke, index) =>
    current.inkList[index].length === stroke.length && stroke.every((point, position) => closePoint(point, current.inkList[index][position])));
  return closeRect(current.rect, native.rect);
}

// PDF names can be absent or repeated. XFDF needs one unambiguous name per
// page for every reply target. Reserve authored names before filling the gaps.
function reviewNames(annotations) {
  const names = new Map();
  const reserved = new Map();
  for (const item of annotations) {
    if (!item.nm) continue;
    const key = entryKey(keyOf(item.page), item.nm);
    reserved.set(key, (reserved.get(key) ?? 0) + 1);
  }
  for (const item of annotations) {
    if (!reviewKinds.has(item.subtype)) continue;
    const page = keyOf(item.page);
    let name = item.nm;
    if (!name || reserved.get(entryKey(page, name)) !== 1) {
      const id = item.ref.kind === 'baseIndex' ? 'base-' + item.ref.baseIndex : item.ref.objectNumber;
      const stem = 'strata-comment-' + page.replace(':', '-') + '-' + id;
      name = stem;
      for (let count = 2; reserved.has(entryKey(page, name)); count++) name = stem + '-' + count;
      reserved.set(entryKey(page, name), 1);
    }
    names.set(annotationKey(item.ref), name);
  }
  return names;
}

export function planReviewImport(incoming, pages, annotations) {
  const pageIndices = new Map(pages.map((page) => [keyOf(page.ref), page.index]));
  const existing = new Map();
  const names = reviewNames(annotations);
  for (const item of annotations) {
    const page = pageIndices.get(keyOf(item.page));
    const name = names.get(annotationKey(item.ref));
    if (name) existing.set(entryKey(page, name), item);
    if (item.nm && name !== item.nm) existing.set(entryKey(page, item.nm), null);
  }
  const byName = new Map();
  const rows = incoming.map((item) => {
    const { key, kind, page, properties } = item;
    const target = pages[page];
    const reply = properties.inreplyto ? entryKey(page, properties.inreplyto) : null;
    const type = normalized(properties.replytype) === 'group' ? 'group' : 'reply';
    const row = { key, kind, page, name: properties.name || '', text: item.contents ?? item.rich ?? '',
      author: properties.title || '', reply, type, replyName: properties.inreplyto || '', status: 'ready' };
    if (!reviewKinds.has(kind)) return { ...row, status: 'unsupported' };
    if (!target) return { ...row, status: 'page' };
    const { native, box, issue } = fromXfdf(item, target);
    if (issue) return { ...row, status: issue };
    const composite = row.name ? entryKey(page, row.name) : null;
    if (composite && byName.has(composite)) {
      const previous = byName.get(composite);
      if (previous.reply !== reply || previous.type !== type || !sameMark(previous.native, native)) previous.status = 'conflict';
      return { ...row, box, status: 'repeated' };
    }
    if (composite) byName.set(composite, row);
    const parent = reply && existing.get(reply);
    const matchesRow = (annotation) => (reply ? parent && annotation.reply?.type === type &&
      annotationKey(annotation.reply.to) === annotationKey(parent.ref) : !annotation.reply) && sameMark(annotation, native);
    const current = composite ? existing.get(composite) : annotations.find((annotation) =>
      pageIndices.get(keyOf(annotation.page)) === page && matchesRow(annotation));
    const taken = composite && existing.has(composite);
    const matches = current && matchesRow(current);
    return Object.assign(row, { native, box, status: matches ? 'duplicate' : taken ? 'conflict' : 'ready',
      current: matches ? current.ref : undefined });
  });
  // An explicit parent that cannot be imported (for example, outside the
  // crop) must not silently fall back to a same-name comment in the PDF.
  for (const row of rows) {
    if (!row.name || row.native || row.status === 'repeated') continue;
    const key = entryKey(row.page, row.name);
    const other = byName.get(key);
    if (other?.native) other.status = 'conflict';
    else byName.set(key, row);
  }
  const visit = (row, visited) => {
    if (!['ready', 'duplicate'].includes(row.status) || !row.reply || row.parent) return;
    if (visited.has(row.key)) { row.status = 'parent'; return; }
    const parent = byName.get(row.reply);
    if (!parent) {
      const current = existing.get(row.reply);
      // A generated name alone cannot identify an existing reply target.
      if (current?.nm === row.replyName) row.parent = { existing: current.ref, text: current.contents };
      else row.status = 'parent';
      return;
    }
    visited.add(row.key);
    visit(parent, visited);
    visited.delete(row.key);
    if (parent.status === 'ready') row.parent = { key: parent.key, text: parent.text };
    else if (parent.status === 'duplicate') row.parent = { existing: parent.current, text: parent.text };
    else row.status = 'parent';
  };
  for (const row of rows) visit(row, new Set());
  return rows;
}

export function selectedReviewImports(rows, omitted) {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const selected = (row) => row.status === 'ready' && !omitted.has(row.key) &&
    (row.parent?.key == null || selected(byKey.get(row.parent.key)));
  return rows.filter(selected);
}

export function reviewBundle(rows, pages) {
  const refs = new Map(rows.map((row, index) => [row.key, { kind: 'objectNumber', page: row.native.page, objectNumber: index + 1 }]));
  const indices = new Set(rows.map((row) => row.page));
  const links = [];
  const items = rows.map((row) => {
    const ref = refs.get(row.key);
    const parent = row.parent?.key == null ? null : refs.get(row.parent.key);
    if (row.parent?.existing) links.push({ ref, to: row.parent.existing, type: row.type });
    return { resources: {}, data: { ...row.native, ref,
      ...(parent && { reply: { to: parent, type: row.type } }) } };
  });
  return { links, bundle: { format: 'embedpdf/annotations', version: 1, resources: {},
    pages: pages.filter((page) => indices.has(page.index)).map((page) => ({ page: page.ref, position: page.index, size: page.size })),
    items } };
}

const numberText = (number) => String(Number(number.toFixed(5)));
const pair = (point) => [point.x, point.y].map(numberText).join(',');
const coordinates = (rect) => [rect.left, rect.bottom, rect.right, rect.top].map(numberText).join(',');
const pdfFlags = (item) => Object.entries(reviewFlags).filter(([, property]) => item[property]).map(([flag]) => flag).join(',');

export function reviewExportThreads(annotations, pages) {
  const visiblePages = new Map(pages.map((page) => [keyOf(page.ref), page]));
  const byId = new Map(annotations.map((item) => [annotationKey(item.ref), item]));
  const names = reviewNames(annotations);
  const excluded = [];
  const threads = buildCommentThreads(annotations).flatMap((thread) => {
    const page = visiblePages.get(keyOf(thread.page));
    if (['widget', 'link', 'popup'].includes(thread.root.subtype)) return [];
    if (!page?.pdfCropBox || !reviewKinds.has(thread.root.subtype) || thread.root.reply || thread.root.hidden) {
      excluded.push(thread.root);
      return [];
    }
    const related = [thread.root, ...thread.groupedParts, ...thread.replies,
      ...thread.review.statusRefs.map((ref) => byId.get(annotationKey(ref))).filter(Boolean)];
    const members = [...new Map(related.map((item) => [annotationKey(item.ref), item])).values()];
    if (members.some((item) => !reviewKinds.has(item.subtype) || !item.rect || item.actions?.length)) {
      excluded.push(thread.root);
      return [];
    }
    const seen = new Set(members.map((item) => annotationKey(item.ref)));
    if (members.some((item) => item.reply && !seen.has(annotationKey(item.reply.to)))) {
      excluded.push(thread.root);
      return [];
    }
    const rows = members.map((item) => {
      const { pdfCropBox: crop, index } = page;
      const row = { kind: item.subtype, page: index, rect: coordinates(pdfRectOf(item.rect, crop)),
        name: names.get(annotationKey(item.ref)), title: item.author, subject: item.subject, contents: item.contents,
        createdAt: item.createdAt, modifiedAt: item.modifiedAt, flags: pdfFlags(item), color: item.color, opacity: item.opacity,
        inreplyto: item.reply ? names.get(annotationKey(item.reply.to)) : null,
        replytype: item.reply?.type === 'group' ? 'Group' : null };
      if (row.kind === 'text') Object.assign(row, { icon: notes[item.icon], open: item.open ? 'true' : null,
        state: upperInitial(item.state), statemodel: upperInitial(item.stateModel) });
      if (item.quadPoints?.length) row.coords = item.quadPoints.flatMap((quad) => {
        const native = pdfQuadOf(quad, crop);
        return quadCorners.map((corner) => pair(native[corner]));
      }).join(',');
      if (item.inkList?.length) row.strokes = item.inkList.map((line) => line.map((p) => pair(pdfPointOf(p, crop))).join(';'));
      if (item.intent === 'ink-highlight') row.IT = 'InkHighlight';
      if (item.intent === 'replace') row.IT = 'Replace';
      if (item.intent === 'strikeout-text-edit') row.IT = 'StrikeOutTextEdit';
      if (item.subtype === 'caret' && item.rotation != null) row.rotation = normalizedRotation(item.rotation);
      if (item.linePoints) Object.assign(row, { start: pair(pdfPointOf(item.linePoints.start, crop)),
        end: pair(pdfPointOf(item.linePoints.end, crop)), head: lineEndings[item.lineEndings?.start], tail: lineEndings[item.lineEndings?.end] });
      if (item.strokeWidth != null) row.width = item.strokeWidth;
      if (item.interiorColor) row.interiorcolor = item.interiorColor;
      return row;
    });
    const { root } = thread;
    return [{ key: annotationKey(root.ref), kind: root.subtype, page: page.index,
      box: root.rect, author: root.author, text: root.contents, size: rows.length, rows }];
  }).sort((a, b) => a.page - b.page);
  return { threads, excluded: excluded.length };
}

const upperInitial = (value) => value ? value[0].toUpperCase() + value.slice(1) : null;
