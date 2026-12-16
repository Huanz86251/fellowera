import { affineBounds, inverseAffine } from './affine.js';
import { pageSelection } from './delivery.js';

export const spreadSourceLimit = 5_000;
export const spreadSelectionLimit = 1_200;
export const spreadPositionMin = 20;
export const spreadPositionMax = 80;

export function spreadPosition(value) {
  return Math.max(spreadPositionMin, Math.min(spreadPositionMax, Math.round(value * 2) / 2));
}

export function spreadSelection(pages, { mode, range, axis, first, last, included, positions, position, suggestions }) {
  const picked = mode === 'range' ? pageSelection(range, pages.length, spreadSelectionLimit) : [];
  const chosen = new Set(picked);
  const rows = pages.map((page, index) => {
    const number = index + 1;
    const wide = axis === 'vertical' ? page.width >= page.height * 1.12 : page.height >= page.width * 2;
    const automatic = mode === 'all' || (mode === 'range' ? chosen.has(number) : wide);
    const cover = first && number === 1 || last && number === pages.length;
    const manual = positions.has(number);
    const suggestion = suggestions?.get(number);
    return { number, split: !page.issue && (included.get(number) ?? (!cover && automatic)),
      cut: positions.get(number) ?? suggestion?.position ?? position, manual, suggestion };
  });
  let next = 1;
  for (const row of rows) {
    row.first = next;
    next += row.split ? 2 : 1;
  }
  const selected = rows.filter(({ split }) => split).map(({ number, cut }) => [number, cut]);
  return { rows, total: next - 1, selected, valid: picked !== null && selected.length <= spreadSelectionLimit };
}

export function spreadBoxes(frame, axis, position) {
  if (!['vertical', 'horizontal'].includes(axis) || !Number.isFinite(position) ||
      position < spreadPositionMin || position > spreadPositionMax) throw new Error('Choose a cut between 20% and 80%.');
  const { transform, width, height } = frame;
  const inverse = inverseAffine(transform);
  const x = width * position / 100, y = height * (1 - position / 100);
  const areas = axis === 'vertical' ? [[0, 0, x, height], [x, 0, width, height]] : [[0, y, width, height], [0, 0, width, y]];
  return areas.map((bounds) => affineBounds(inverse, bounds));
}

export function spreadBoundary([first, second]) {
  const axis = Math.abs(first[0] - second[0]) > .0001 ? 0 : 1;
  const forward = first[axis] < second[axis];
  return { axis, forward, point: forward ? second[axis] : first[axis] };
}
