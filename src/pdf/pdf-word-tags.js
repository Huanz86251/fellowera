import { readingProjection } from './layout.js';
import { markedOccurrence, markedText } from './marked-content.js';
import { viewportBox } from './viewport.js';

export function wordBoxUnion(boxes) {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map(({ x }) => x)), y = Math.min(...boxes.map(({ y }) => y));
  const right = Math.max(...boxes.map(({ x, width }) => x + width)), bottom = Math.max(...boxes.map(({ y, height }) => y + height));
  return { x, y, width: right - x, height: bottom - y };
}

const rectangle = ({ left, top, width, height }) => ({ x: left, y: top, width, height });

export function wordTagRegion(view, bounds, rectangles) {
  const nativeBounds = viewportBox(view, bounds);
  const layout = nativeBounds && rectangle(nativeBounds);
  const hints = rectangles.map((box) => viewportBox(view, box)).filter(Boolean).map(rectangle);
  return { layout, region: layout ?? wordBoxUnion(hints) };
}

function runBox(view, item) {
  const { transform: [a, b, c, d, x, y], width } = readingProjection(view, item);
  const length = Math.hypot(a, b) || 1;
  const baseline = view.height - y;
  const dx = a * width / length, dy = b * width / length;
  const xs = [x, x + dx, x + c, x + dx + c];
  const ys = [baseline, baseline + dy, baseline + d, baseline + dy + d];
  return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

function inside(box, area) {
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  return x >= area.x - 1 && x <= area.x + area.width + 1 && y >= area.y - 1 && y <= area.y + area.height + 1;
}

export function wordMarkedRuns(ref, view, items) {
  if (!ref || !items?.length) return null;
  const { occurrences, limited } = markedText(items);
  if (limited) return null;
  const prefix = 'p' + ref.num + 'R' + (ref.gen || '') + '_mc';
  const boxes = new Map();
  function bounds(item) {
    if (!boxes.has(item)) boxes.set(item, runBox(view, item));
    return boxes.get(item);
  }

  function take(marks, region, used, occupied) {
    const runs = new Set();
    for (const { mcid, role } of marks) {
      const id = prefix + mcid;
      const groups = occurrences.get(id) ?? [];
      const candidates = groups.length > 1 && region ? groups.filter((group) => group.items.length &&
        group.items.every((item) => inside(bounds(item), region))) : groups;
      const matched = candidates === groups ? markedOccurrence(occurrences, id, role) :
        (candidates.length === 1 ? candidates[0] : undefined);
      if (!matched?.items.length || matched.items.some((item) => used.has(item) || runs.has(item) || occupied(item))) return null;
      for (const item of matched.items) runs.add(item);
    }
    for (const item of runs) used.add(item);
    return [...runs];
  }

  return { bounds, take };
}
