import { annotationKey } from '@embedpdf/engine';
import { overlapArea } from '../viewport.js';
import { formResetAction } from './form-reset.js';
import { formTabStops, formWidgetOrder, tabStopKey, visibleFormWidget } from './form-values.js';

export function formTabMethod(page) {
  if (page.tabOrder === 'annotations' || page.tabOrder === 'widgets') return 'manual';
  return page.tabOrder ?? 'default';
}

export function formTabPage(page, widgetsByPage, mode, valueFor) {
  const order = formWidgetOrder(widgetsByPage, [{ ...page, tabOrder: mode }], formResetAction);
  const placements = new Map();
  for (const entry of order) {
    const key = tabStopKey(entry);
    if (!placements.has(key)) placements.set(key, []);
    placements.get(key).push(entry);
  }
  const stops = formTabStops(order, valueFor).map((entry) => {
    const key = tabStopKey(entry);
    return { key, entry, placements: placements.get(key) };
  });
  return { stops, tagged: order.filter(({ structurePosition }) => structurePosition != null).length };
}

export function moveTabStop(keys, key, index) {
  const remaining = keys.filter((entry) => entry !== key);
  remaining.splice(Math.min(remaining.length, Math.max(0, index)), 0, key);
  return remaining;
}

function stackingOverlaps(widgets, desiredKeys) {
  const moved = new Set(desiredKeys);
  let slot = 0;
  const next = widgets.map((widget) => {
    const key = annotationKey(widget.ref);
    return moved.has(key) ? desiredKeys[slot++] : key;
  });
  const positions = new Map(next.map((key, index) => [key, index]));
  const overlap = new Set();
  const visible = widgets.filter(visibleFormWidget);
  for (const [index, left] of visible.entries()) {
    const a = annotationKey(left.ref);
    for (let i = index + 1; i < visible.length; i++) {
      const right = visible[i];
      const b = annotationKey(right.ref);
      if (positions.get(a) > positions.get(b) && overlapArea(left.rect, right.rect) > .1) {
        overlap.add(a);
        overlap.add(b);
      }
    }
  }
  return overlap;
}

export function formTabChange(page, method, widgets, groups) {
  const nativeMode = (method === 'manual' ? page.tabOrder === 'annotations' ? 'annotations' : 'widgets' : method);
  let sequence = null;
  let overlap = new Set();
  if (method === 'manual') {
    const entries = groups.flatMap(({ placements }) => placements);
    const ordered = entries.map(({ widget }) => widget.ref);
    if (ordered.some((ref) => ref.kind !== 'objectNumber')) return { issue: 'reference', overlap };
    const members = new Set(entries.map(({ key }) => key));
    const before = widgets.filter((widget) => members.has(annotationKey(widget.ref))).map((widget) => widget.ref.objectNumber);
    const after = ordered.map((ref) => ref.objectNumber);
    if (before.length !== after.length || new Set(after).size !== after.length) return { issue: 'reference', overlap };
    if (before.some((number, index) => number !== after[index])) {
      sequence = { before, after };
      overlap = stackingOverlaps(widgets, entries.map(({ key }) => key));
    }
  }
  const change = sequence || nativeMode !== (page.tabOrder ?? 'default') ?
    { index: page.index, objectNumber: page.ref.objectNumber, mode: nativeMode, sequence } : null;
  return { change, overlap };
}
