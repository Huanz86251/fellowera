import { translatedAnnotation } from '@embedpdf/engine-core';
import { annotationKey, pageTransform } from '@embedpdf/engine';
import { cancellable, reversePdfChanges, samePage } from './session.js';

// The editor keeps one native snapshot in memory. No file, text or resource is sent to the system clipboard.
export function canCopyMark(note, annotations) {
  return ['free-text', 'square', 'circle', 'line', 'ink', 'stamp'].includes(note.subtype) && !note.popup && !note.reply &&
    !annotations.some(({ reply }) => reply?.to && annotationKey(reply.to) === annotationKey(note.ref));
}

export async function copyMark(doc, page, note, signal) {
  const bundle = await cancellable(doc.annotations.export({ refs: [note.ref] }), signal);
  const saved = bundle.items[0]?.data;
  if (bundle.items.length !== 1 || !samePage(note.ref.page, page.ref) ||
      (saved.subtype === 'stamp' && !bundle.items[0].resources?.appearance) ||
      saved.subtype !== note.subtype || saved.nm !== note.nm ||
      annotationKey(saved.ref) !== annotationKey(note.ref)) throw new Error('This annotation cannot be copied separately.');
  // The native reader adds an owner binding for in-place edits. Imports create a new owner.
  const { appearanceBinding, ...data } = saved;
  return { page, bundle: { ...bundle, items: [{ ...bundle.items[0], data }] } };
}

// Try at most one more distinct point per axis than there are occupied positions.
// Starting at the preferred spot each time lets a move or deletion free it again.
function positions(start, limit, step, occupied) {
  const options = [start];
  const direction = start + step > limit ? -1 : 1;
  for (const delta of [step * direction, -step * direction]) {
    for (let n = 1; n <= occupied; n++) {
      const point = start + n * delta;
      if (point < 0 || point > limit) break;
      options.push(point);
    }
  }
  return options;
}

// Compare visible positions in physical points. The reader already subtracts
// the crop origin. NoRotate uses the top-left corner as its pivot.
const paper = (page) => pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: page.userUnit } });

function displayed(note, view, unit, kind) {
  const { rect } = note;
  if (!rect) return {};
  const shown = note.noRotate
    ? { ...view.pageToPixels({ x: rect.x, y: rect.y }), width: rect.width * unit, height: rect.height * unit }
    : view.pageToPixels(rect);
  const mark = { ref: note.ref, rect: shown };
  if (kind === note.subtype && (kind === 'ink' || kind === 'line')) {
    const paths = note.inkList ?? (note.linePoints && [[note.linePoints.start, note.linePoints.end]]);
    if (paths) {
      const project = note.noRotate
        ? (p) => ({ x: shown.x + (p.x - rect.x) * unit, y: shown.y + (p.y - rect.y) * unit })
        : (p) => view.pageToPixels(p);
      mark.pathBounds = pathBounds(paths, project);
    }
  }
  return mark;
}

// Imported strokes and arrows can lose padding from their stored Rect.
// Compare their points so the next paste still recognizes the first one.
function pathBounds(paths, project) {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const path of paths) for (const point of path) {
    const p = project(point);
    x = Math.min(x, p.x);
    y = Math.min(y, p.y);
    right = Math.max(right, p.x);
    bottom = Math.max(bottom, p.y);
  }
  return x === Infinity ? null : { x, y, width: right - x, height: bottom - y };
}

function scaled(style, keys, scale) {
  const result = { ...style };
  for (const key of keys) if (Number.isFinite(style[key])) result[key] = style[key] * scale;
  return result;
}

function scaleText(text, scale) {
  function style(value) {
    const result = scaled(value, ['size', 'letterSpacing', 'lineHeight', 'textIndent'], scale);
    if (value.margins) result.margins = scaled(value.margins, ['left', 'right', 'top', 'bottom'], scale);
    return result;
  }
  return { ...text, body: style(text.body), paragraphs: text.paragraphs.map((paragraph) => ({
    ...style(paragraph), runs: paragraph.runs.map((run) => run.style ? { ...run, style: style(run.style) } : run),
  })) };
}

function onTarget(note, from, to, offset) {
  const scale = from.userUnit / to.userUnit;
  const source = paper(from), target = paper(to);
  const add = (point) => ({ ...point, x: point.x + offset.x, y: point.y + offset.y });
  const destination = target.pixelsToPage(add(source.pageToPixels({ x: note.rect.x, y: note.rect.y })));
  if (scale === 1 && (note.noRotate || from.rotation === to.rotation)) {
    return translatedAnnotation(note, { x: destination.x - note.rect.x, y: destination.y - note.rect.y });
  }
  const point = note.noRotate
    ? (p) => ({ x: destination.x + (p.x - note.rect.x) * scale, y: destination.y + (p.y - note.rect.y) * scale })
    : (p) => target.pixelsToPage(add(source.pageToPixels(p)));
  const data = scaled(note, ['strokeWidth', 'fontSize'], scale);
  data.rect = note.noRotate ? { ...destination, width: note.rect.width * scale, height: note.rect.height * scale }
    : target.pixelsToPage(add(source.pageToPixels(note.rect)));
  // A box turns about its own center. Paths carry the page turn in their
  // points, so avoid applying it a second time to the recorded rotation.
  if (note.box) {
    const { x, y, width, height } = note.box;
    const center = point({ x: x + width / 2, y: y + height / 2 });
    data.box = { x: center.x - width * scale / 2, y: center.y - height * scale / 2, width: width * scale, height: height * scale };
    if (!note.noRotate && from.rotation !== to.rotation) data.rotation = ((note.rotation ?? 0) + from.rotation - to.rotation + 360) % 360;
  }
  if (note.linePoints) data.linePoints = { start: point(note.linePoints.start), end: point(note.linePoints.end) };
  if (note.inkList) data.inkList = note.inkList.map((stroke) => stroke.map(point));
  if (note.calloutLine) data.calloutLine = note.calloutLine.map(point);
  if (note.captionCenter) data.captionCenter = point(note.captionCenter);
  if (scale !== 1) {
    if (note.dashArray) data.dashArray = note.dashArray.map((n) => n * scale);
    if (note.captionOffset) data.captionOffset = scaled(note.captionOffset, ['x', 'y'], scale);
    if (note.leader) data.leader = scaled(note.leader, ['length', 'extension', 'offset'], scale);
    if (note.richText && note.subtype === 'free-text') data.richText = scaleText(note.richText, scale);
  }
  return data;
}

function markOffset(note, page, annotations = []) {
  const { x, y, width, height } = note.rect;
  const offset = samePage(note.ref.page, page.ref) ? 10 : 0;
  function place(start, size, limit) {
    if (size > limit + .01) throw new Error('This annotation is larger than the destination page.');
    const position = start + offset + size > limit ? start - offset : start + offset;
    return Math.max(0, Math.min(position, limit - size));
  }
  const left = place(x, width, page.size.width);
  const top = place(y, height, page.size.height);
  // PDF round trips can move the recorded bounds by a fraction of a point.
  const key = (a, b) => Math.round(a - left) + ',' + Math.round(b - top);
  const occupied = new Set();
  for (const mark of annotations) {
    const comparePath = note.pathBounds && mark.pathBounds;
    const from = comparePath ? note.pathBounds : note.rect;
    const to = comparePath ? mark.pathBounds : mark.rect;
    if (to && Math.abs(to.width - from.width) < .5 && Math.abs(to.height - from.height) < .5) {
      occupied.add(key(x + (to.x - from.x), y + (to.y - from.y)));
    }
  }
  if (!occupied.has('0,0')) return { x: left - x, y: top - y };
  // Cascade diagonally first, then use the free axis for wide or tall objects.
  for (const step of [10, 1]) {
    const xs = positions(left, page.size.width - width, step, occupied.size);
    const ys = positions(top, page.size.height - height, step, occupied.size);
    for (let i = 1; i < Math.min(xs.length, ys.length); i++) {
      if (!occupied.has(key(xs[i], ys[i]))) return { x: xs[i] - x, y: ys[i] - y };
    }
    for (const b of ys) for (const a of xs) {
      if (!occupied.has(key(a, b))) return { x: a - x, y: b - y };
    }
  }
  return null;
}

export async function pasteMark(doc, page, { page: from, bundle }, signal, existing) {
  const source = bundle.items[0].data;
  const annotations = existing ?? (await cancellable(doc.page(page.ref).annotations.list(), signal)).annotations;
  const target = paper(page);
  const original = displayed(source, paper(from), from.userUnit, source.subtype);
  const onPage = (mark) => displayed(mark, target, page.userUnit, source.subtype);
  const offset = markOffset(original, { ref: page.ref, size: target }, annotations.map(onPage));
  if (!offset) return null;
  const operations = [];
  try {
    const data = onTarget(source, from, page, offset);
    const placed = { ...bundle, items: [{ ...bundle.items[0], data }] };
    const result = await cancellable(doc.annotations.import(placed, {
      attribution: 'stamp', pages: [{ from: source.ref.page, to: page.ref }],
    }), signal);
    if (result.meta?.undoable && result.meta.opId) operations.push(result.meta.opId);
    const [annotation] = result.annotations;
    if (result.dropped.length || result.annotations.length !== 1 || !operations.length || annotation.subtype !== source.subtype) {
      throw new Error('The complete annotation could not be copied.');
    }
    // Tightening a padded NoRotate path changes the pivot on a turned page.
    // Restore the visible endpoint and group the correction with the paste.
    if (source.noRotate && page.rotation && original.pathBounds) {
      const placedPath = onPage(annotation).pathBounds;
      const wanted = target.pixelsToPage({ x: original.pathBounds.x + offset.x, y: original.pathBounds.y + offset.y });
      const actual = target.pixelsToPage({ x: placedPath.x, y: placedPath.y });
      const shift = { x: wanted.x - actual.x, y: wanted.y - actual.y };
      if (Math.abs(shift.x) > .001 || Math.abs(shift.y) > .001) {
        const moved = translatedAnnotation(annotation, shift);
        const change = await cancellable(doc.page(page.ref).annotations.update(annotation.ref, { rect: moved.rect }), signal);
        operations.push(change.meta.opId);
        return { operations, annotation: moved };
      }
    }
    return { operations, annotation };
  } catch (error) {
    if (operations.length && !signal.aborted) await reversePdfChanges(doc, operations, signal);
    throw error;
  }
}
