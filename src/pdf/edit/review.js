import { annotationKey } from '@embedpdf/engine';
import { replacementCharacterLimit } from './replacement.js';

const textStyles = {
  highlight: ['荧光标记', 'Highlight text', '#f3ca46'],
  underline: ['下划线', 'Underline', '#208360'],
  strikeout: ['删除线', 'Strike through', '#be4e54'],
  squiggly: ['波浪线', 'Squiggly underline', '#456cab'],
};

export const textMarkKinds = Object.keys(textStyles);
export const isTextMark = (item) => textMarkKinds.includes(item.subtype);
export const isReplacementCaret = (item) => item.subtype === 'caret' && item.intent === 'replace';
export const isReviewNote = (item) => isTextMark(item) || item.subtype === 'text' || isReplacementCaret(item);
export const reviewWritable = (item) => !item.locked && !item.lockedContents && !item.readOnly;
export const linkedAnnotationLocked = ['关联的标注已锁定或为只读。', 'A linked annotation is locked or read-only.'];
export const canMoveAnnotation = (item) => reviewWritable(item) && !isTextMark(item) && !isReplacementCaret(item);
export const reviewColor = (kind) => textStyles[kind]?.[2] ?? '#edc24d';

export function protectedAnnotationDeletes(annotations) {
  const parents = new Map();
  const blocked = new Set();
  function follow(child, parent) {
    const key = annotationKey(child);
    const owners = parents.get(key) ?? [];
    owners.push(annotationKey(parent));
    parents.set(key, owners);
  }
  for (const item of annotations) {
    if (!reviewWritable(item)) blocked.add(annotationKey(item.ref));
    if (item.reply?.to) follow(item.ref, item.reply.to);
    if (item.popup) follow(item.popup, item.ref);
    if (item.subtype === 'popup' && item.parent) follow(item.ref, item.parent);
  }
  // Native deletion removes replies, grouped parts and popups with their owner.
  for (const key of blocked) {
    for (const parent of parents.get(key) ?? []) blocked.add(parent);
  }
  return blocked;
}

export function reviewLabel(kind, t) {
  const labels = { text: ['便签', 'Sticky note'], ink: ['手写笔迹', 'Ink stroke'], square: ['矩形', 'Rectangle'],
    circle: ['椭圆', 'Ellipse'], line: ['直线', 'Line'], caret: ['替换建议', 'Suggested replacement'] };
  const label = textStyles[kind] ?? labels[kind] ?? ['批注', 'Comment'];
  return t(label[0], label[1]);
}

export function annotationLabel(item, t) {
  if (item.subtype === 'polygon') return item.cloudyIntensity ? t('云线', 'Cloud outline') : t('多边形', 'Polygon');
  if (item.subtype === 'polyline') return t('折线', 'Polyline');
  if (item.subtype === 'free-text' && item.intent === 'free-text-callout') return t('引线标注', 'Callout');
  if (item.subtype === 'free-text') return t('文字批注', 'Text annotation');
  if (item.subtype === 'stamp') return t('图片或印章', 'Image or stamp');
  if (item.subtype === 'line' && [item.lineEndings?.start, item.lineEndings?.end].some((end) => end?.endsWith('-arrow'))) {
    return t('箭头', 'Arrow');
  }
  if (isReviewNote(item) || ['ink', 'square', 'circle', 'line'].includes(item.subtype)) return reviewLabel(item.subtype, t);
  return t('页面标记', 'Page annotation');
}

export function quadCorners({ upperLeft, upperRight, lowerRight, lowerLeft }) {
  return [upperLeft, upperRight, lowerRight, lowerLeft];
}

function containsPoint(box, point) {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
}

function textIndexAt(layout, point) {
  const index = layout.charAt(point);
  // Some unembedded fonts report an ink box only 1/1000 em high. The engine's
  // nearest edge can then belong to the previous character. Prefer the cell
  // under the pointer only for a unique collapsed glyph, never over real ink.
  let cell = null;
  for (const run of layout.runs) {
    if (!containsPoint(run.rect, point)) continue;
    const hit = index == null ? null : run.glyphs[index - run.start];
    if (hit && ('rotation' in run || containsPoint(hit.tight ?? hit.loose, point))) return index;
    if ('rotation' in run) continue;
    for (let offset = 0; offset < run.glyphs.length; offset++) {
      const { loose, tight, space, empty } = run.glyphs[offset];
      if (empty || space || !tight || tight.height > loose.height * .01 || !containsPoint(loose, point)) continue;
      if (cell != null) return index;
      cell = run.start + offset;
    }
  }
  return cell ?? index;
}

export function textAnchor(layout, point) {
  if (!layout) return null;
  const index = textIndexAt(layout, point);
  const quad = index == null ? null : layout.charQuad(index);
  if (!quad) return null;
  const corners = quadCorners(quad);
  const x = corners.map((corner) => corner.x);
  const y = corners.map((corner) => corner.y);
  const tolerance = 5;
  return point.x >= Math.min(...x) - tolerance && point.x <= Math.max(...x) + tolerance &&
    point.y >= Math.min(...y) - tolerance && point.y <= Math.max(...y) + tolerance ? index : null;
}

// A browser print can draw one syllable per run. Ink for its vowels
// may sit above or below the baseline, splitting layout.lineAt mid-word.
// Join contiguous runs of the same size, stopping at columns and new rows.
function printedLine(layout, anchor) {
  const runs = layout.runs;
  const at = runs.findIndex(({ start, glyphs }) => start <= anchor && start + glyphs.length > anchor);
  const run = runs[at];
  if (!run?.fontSize || 'rotation' in run || !run.rect.height) return;
  const size = run.fontSize;
  let first = at, last = at;
  let top = run.rect.y, bottom = top + run.rect.height;
  let fragmented = false;
  const grow = (step) => {
    let edge = run.rect;
    for (let index = at + step; runs[index]; index += step) {
      const next = runs[index], box = next.rect;
      if (Math.abs(next.start - anchor) > replacementCharacterLimit || 'rotation' in next) break;
      if (!box.height && next.glyphs.length === 1 && next.glyphs[0].empty) {
        fragmented = true;
        continue;
      }
      if (Math.abs(next.fontSize - size) > size * .08 || !box.height) break;
      const high = Math.min(top, box.y), low = Math.max(bottom, box.y + box.height);
      if (low - high > size * 1.95 || box.y > bottom + size * .15 || box.y + box.height < top - size * .15) break;
      const gap = step > 0 ? box.x - edge.x - edge.width : edge.x - box.x - box.width;
      const overprint = box.x <= edge.x + edge.width && box.x + box.width >= edge.x &&
        Math.min(box.height, edge.height) < size * .5;
      if (gap > size * .85 || gap < -size * 1.4 && !overprint) break;
      fragmented ||= Math.abs(box.height - run.rect.height) > size * .15;
      top = high;
      bottom = low;
      if (step > 0 ? box.x + box.width > edge.x + edge.width : box.x < edge.x) edge = box;
      if (step < 0) first = index;
      else last = index;
    }
  };
  grow(-1);
  grow(1);
  if (!fragmented || last - first < 1) return;
  const start = runs[first].start;
  const count = runs[last].start + runs[last].glyphs.length - start;
  const parts = layout.segments({ start, count });
  if (!parts.length || parts.some(({ advance }) => advance !== 1)) return;
  const x = Math.min(...parts.map(({ rect }) => rect.x)), y = Math.min(...parts.map(({ rect }) => rect.y));
  const right = Math.max(...parts.map(({ rect }) => rect.x + rect.width));
  bottom = Math.max(...parts.map(({ rect }) => rect.y + rect.height));
  const rect = { x, y, width: right - x, height: bottom - y };
  if (rect.height > 1.95 * size) return;
  const quad = { upperLeft: { x, y }, upperRight: { x: right, y },
    lowerLeft: { x, y: bottom }, lowerRight: { x: right, y: bottom } };
  return { start, count, segments: [{ rect, quad, advance: 1 }] };
}

export function textSpan(layout, anchor, point, tap, selectLine = false) {
  if (tap && selectLine) {
    const line = printedLine(layout, anchor);
    if (line) return line;
  }
  const end = tap ? null : textIndexAt(layout, point);
  const range = tap ? (selectLine ? layout.lineAt(anchor) : layout.wordAt(anchor)) : end == null ? null :
    { start: Math.min(anchor, end), count: Math.abs(anchor - end) + 1 };
  if (!range?.count) return null;
  const segments = layout.segments(range);
  return segments.length ? { ...range, segments } : null;
}

export function noteIconRect(page, { x, y }) {
  const width = Math.min(page.size.width, 20);
  const height = Math.min(page.size.height, 20);
  return { x: Math.min(page.size.width - width, Math.max(0, x)), y: Math.min(page.size.height - height, Math.max(0, y)), width, height };
}
