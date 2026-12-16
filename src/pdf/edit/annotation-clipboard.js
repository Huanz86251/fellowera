import { annotationKey } from '@embedpdf/engine';
import { cancellable, reversePdfChanges, samePage } from './session.js';

// The editor keeps one native snapshot in memory. No file, text or resource is sent to the system clipboard.
export function canCopyMark(note, annotations) {
  return ['free-text', 'square', 'circle', 'line', 'ink', 'stamp'].includes(note.subtype) && !note.popup && !note.reply &&
    !annotations.some(({ reply }) => reply?.to && annotationKey(reply.to) === annotationKey(note.ref));
}

export async function copyMark(doc, note, signal) {
  const bundle = await cancellable(doc.annotations.export({ refs: [note.ref] }), signal);
  const saved = bundle.items[0]?.data;
  if (bundle.items.length !== 1 || saved.subtype !== note.subtype || saved.nm !== note.nm ||
      annotationKey(saved.ref) !== annotationKey(note.ref)) throw new Error('This annotation cannot be copied separately.');
  // The native reader adds an owner binding for in-place edits. Imports create a new owner.
  const { appearanceBinding, ...data } = saved;
  return { ...bundle, items: [{ ...bundle.items[0], data }] };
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

// An imported Ink annotation can have a padded Rect. The engine rebuilds that
// box from the strokes on paste, while the actual stroke coordinates stay put.
function inkBounds(mark) {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (const stroke of mark.inkList ?? []) for (const point of stroke) {
    x = Math.min(x, point.x);
    y = Math.min(y, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  return x === Infinity ? mark.rect : { x, y, width: right - x, height: bottom - y };
}

export function markOffset(note, page, annotations = []) {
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
  const ink = note.subtype === 'ink' && inkBounds(note);
  for (const mark of annotations) {
    const compareInk = ink && mark.subtype === 'ink';
    const from = compareInk ? ink : note.rect;
    const to = compareInk ? inkBounds(mark) : mark.rect;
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

export async function pasteMark(doc, page, bundle, signal, existing) {
  const source = bundle.items[0].data;
  const annotations = existing ?? (await cancellable(doc.page(page.ref).annotations.list(), signal)).annotations;
  const offset = markOffset(source, page, annotations);
  if (!offset) return null;
  const operations = [];
  try {
    const result = await cancellable(doc.annotations.import(bundle, {
      attribution: 'stamp', pages: [{ from: source.ref.page, to: page.ref }],
    }), signal);
    if (result.meta?.undoable && result.meta.opId) operations.push(result.meta.opId);
    const [annotation] = result.annotations;
    if (result.dropped.length || result.annotations.length !== 1 || !operations.length || annotation.subtype !== source.subtype) {
      throw new Error('The complete annotation could not be copied.');
    }
    if (offset.x || offset.y) {
      const rect = { ...annotation.rect, x: annotation.rect.x + offset.x, y: annotation.rect.y + offset.y };
      const moved = await cancellable(doc.page(page.ref).annotations.update(annotation.ref, { rect }), signal);
      operations.push(moved.meta.opId);
    }
    return { operations, annotation };
  } catch (error) {
    if (operations.length && !signal.aborted) await reversePdfChanges(doc, operations, signal);
    throw error;
  }
}
