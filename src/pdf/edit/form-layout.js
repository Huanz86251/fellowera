import { annotationKey } from '@embedpdf/engine';
import { overlapArea } from '../viewport.js';
import { copyRectsEqual, formCopyTransform } from './form-copy.js';
import { fieldAppearanceText, fieldValue, supportedFormField, visibleFormWidget } from './form-values.js';

export const maxLayoutWidgets = 200;

export function canArrangeFormWidget(widget) {
  return visibleFormWidget(widget) && !widget.locked && !widget.lockedContents &&
    (supportedFormField(widget.fieldInfo) || widget.fieldInfo.kind === 'pushbutton');
}

export function canResizeFormWidget(widget, encrypted) {
  const field = widget.fieldInfo;
  return supportedFormField(field) &&
    (!encrypted || field.kind !== 'combobox' || fieldAppearanceText(field, fieldValue(field)) === fieldValue(field));
}

export function formLayoutPage(page, widgets) {
  const transform = formCopyTransform(page);
  const entries = widgets.filter(visibleFormWidget).map((widget) => ({
    key: annotationKey(widget.ref), widget, original: transform.pageToPixels(widget.rect),
  }));
  const { width, height } = transform;
  const mark = transform.pixelsToPage({ x: 0, y: 0, width, height });
  return { transform, entries, width, height, mark };
}

function align(rects, axis, anchor, extent) {
  const size = axis === 'x' ? 'width' : 'height';
  const start = Math.min(...rects.map((rect) => rect[axis]));
  const end = Math.max(...rects.map((rect) => rect[axis] + rect[size]));
  if (extent != null) {
    const offset = (extent - start - end) / 2;
    return rects.map((rect) => ({ ...rect, [axis]: rect[axis] + offset }));
  }
  return rects.map((rect) => ({
    ...rect, [axis]: anchor === 'start' ? start : anchor === 'end' ? end - rect[size] : (start + end - rect[size]) / 2,
  }));
}

function distribute(rects, axis) {
  const size = axis === 'x' ? 'width' : 'height';
  const ordered = rects.map((rect, index) => ({ rect, index })).sort((a, b) => a.rect[axis] - b.rect[axis]);
  const first = ordered[0].rect;
  const last = ordered.at(-1).rect;
  const gap = (last[axis] + last[size] - first[axis] - rects.reduce((sum, rect) => sum + rect[size], 0)) / (rects.length - 1);
  if (gap < -.03) return null;
  const next = [];
  let position = first[axis];
  for (const { rect, index } of ordered) {
    next[index] = { ...rect, [axis]: position };
    position += rect[size] + gap;
  }
  return next;
}

export function arrangeFormFields(layout, draft, entries, action, reference) {
  const [kind, axis, anchor] = action.split(':');
  const rects = entries.map(({ key, original }) => draft.get(key) ?? original);
  let next;
  if (kind === 'align') next = align(rects, axis, anchor);
  if (kind === 'space') next = distribute(rects, axis);
  if (kind === 'center') {
    next = axis === 'y' ? rects : align(rects, 'x', null, layout.width);
    if (axis !== 'x') next = align(next, 'y', null, layout.height);
  }
  if (kind === 'size') {
    const source = draft.get(reference.key) ?? reference.original;
    next = rects.map((rect) => ({ ...rect,
      width: axis === 'height' ? rect.width : source.width,
      height: axis === 'width' ? rect.height : source.height,
    }));
  }
  if (!next) return null;
  const result = new Map(draft);
  let changed = false;
  entries.forEach(({ key, original }, index) => {
    if (copyRectsEqual(draft.get(key) ?? original, next[index])) return;
    changed = true;
    if (copyRectsEqual(original, next[index])) result.delete(key);
    else result.set(key, next[index]);
  });
  return changed ? result : draft;
}

export function formLayoutPlan(layout, draft) {
  const changes = [], outside = new Set(), overlaps = new Set();
  for (const { key, widget, original } of layout.entries) {
    const rect = draft.get(key);
    if (!rect) continue;
    if (rect.x < -.03 || rect.y < -.03 || rect.x + rect.width > layout.width + .03 || rect.y + rect.height > layout.height + .03) {
      outside.add(key);
    }
    for (const other of layout.entries) {
      if (other.key === key) continue;
      if (overlapArea(rect, draft.get(other.key) ?? other.original) > overlapArea(original, other.original) + .1) {
        overlaps.add(key);
        overlaps.add(other.key);
      }
    }
    const native = layout.transform.pixelsToPage(rect);
    const rectPatch = { ...native };
    // A rounded PDF rectangle can otherwise trigger a needless appearance regeneration on a move.
    for (const size of ['width', 'height']) {
      if (Math.abs(native[size] - widget.rect[size]) < .03) rectPatch[size] = widget.rect[size];
    }
    const resized = rectPatch.width !== widget.rect.width || rectPatch.height !== widget.rect.height;
    changes.push({ widget, rect: rectPatch, resized });
  }
  return { changes, outside, overlaps };
}
