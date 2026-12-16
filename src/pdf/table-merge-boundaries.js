import { tableColumnLimit, tableRowLimit } from './table-grid.js';

const missing = -1;
const uncertain = 0;
const present = 1;

function textBand(at, length, regions, vertical) {
  const excluded = new Uint8Array(length);
  for (const { x, y, width, height } of regions) {
    const [across, acrossSize, along, alongSize] = vertical ? [x, width, y, height] : [y, height, x, width];
    if (at <= across + 1 || at >= across + acrossSize - 1) continue;
    const start = Math.max(0, Math.floor(along - 1));
    const end = Math.min(length, Math.ceil(along + alongSize + 1));
    if (end > start) excluded.fill(1, start, end);
  }
  return excluded;
}

// Use the neighboring paper shade as a reference, including a light rule or a color step.
function traceContrast(valueAt, along, middle, radius, offset) {
  let lightest = 0;
  let darkest = 255;
  for (let at = middle - radius; at <= middle + radius; at++) {
    const shade = valueAt(at, along);
    lightest = Math.max(lightest, shade);
    darkest = Math.min(darkest, shade);
  }
  const left = valueAt(middle - offset, along);
  const right = valueAt(middle + offset, along);
  return Math.max(Math.abs(left - right), Math.min(left, right) - darkest, lightest - Math.max(left, right));
}

function dividerSpan(start, end, scale) {
  const inset = Math.max(2, Math.ceil(2.5 * scale));
  return [Math.ceil(start) + inset, Math.floor(end) - inset];
}

function spansDivider(strokes, from, to) {
  return strokes.some(({ start, end }) => start <= from && end >= to - 1);
}

function guideStrokes(strokes, at, scale) {
  return strokes.filter((stroke) => Math.abs(stroke.at - at) <= Math.max(2, scale * 1.5));
}

export function measuredCellSides({ columns, rows, strokes }, scale) {
  const horizontal = rows.map((at) => guideStrokes(strokes.horizontal, at, scale));
  const vertical = columns.map((at) => guideStrokes(strokes.vertical, at, scale));
  return (row, col) => {
    const [left, right] = dividerSpan(columns[col], columns[col + 1], scale);
    const [top, bottom] = dividerSpan(rows[row], rows[row + 1], scale);
    const minimum = Math.max(9, 5 * scale);
    if (right - left < minimum || bottom - top < minimum) return 0;
    return [spansDivider(horizontal[row], left, right), spansDivider(horizontal[row + 1], left, right),
      spansDivider(vertical[col], top, bottom), spansDivider(vertical[col + 1], top, bottom)].filter(Boolean).length;
  };
}

function dividerState(nearby, excluded, valueAt, at, start, end, scale, acrossSize, alongSize) {
  const [from, to] = dividerSpan(start, end, scale);
  const length = to - from;
  if (length < Math.max(9, 5 * scale) || from < 0 || to > alongSize) return uncertain;
  if (spansDivider(nearby, from, to)) return present;
  const radius = Math.max(1, Math.round(scale));
  const offset = radius + Math.max(2, Math.round(1.8 * scale));
  const middle = Math.round(at);
  if (middle < offset || middle + offset >= acrossSize) return uncertain;
  let checked = 0;
  let marks = 0;
  let streak = 0;
  let firstText = to;
  let lastText = from - 1;
  for (let along = from; along < to; along++) {
    if (excluded[along]) {
      firstText = Math.min(firstText, along);
      lastText = along;
      streak = 0;
      continue;
    }
    checked++;
    if (traceContrast(valueAt, along, middle, radius, offset) < 9) { streak = 0; continue; }
    marks++;
    if (++streak >= Math.max(3, Math.ceil(scale * 1.8))) return uncertain;
  }
  // Centered native wording can occupy the middle of a short row. Require clean space on both sides.
  const bracketed = firstText - from >= offset && to - lastText - 1 >= offset;
  return checked >= length * (bracketed ? .56 : .64) && marks <= Math.min(2, checked * .055) ? missing : uncertain;
}

function dividerStates(guides, stops, strokes, { gray, width, height, scale, regions }, vertical) {
  const acrossSize = vertical ? width : height;
  const alongSize = vertical ? height : width;
  const valueAt = vertical ? (across, along) => gray[along * width + across] : (across, along) => gray[across * width + along];
  return guides.map((at) => {
    const nearby = guideStrokes(strokes, at, scale);
    const excluded = textBand(at, alongSize, regions, vertical);
    return stops.slice(1).map((end, index) => dividerState(nearby, excluded, valueAt, at, stops[index], end, scale, acrossSize, alongSize));
  });
}

function completeRectangle({ top, bottom, left, right }, horizontal, vertical) {
  for (let row = top; row <= bottom; row++) {
    if (vertical[left][row] !== present || vertical[right + 1][row] !== present) return false;
    for (let col = left + 1; col <= right; col++) if (vertical[col][row] !== missing) return false;
  }
  for (let col = left; col <= right; col++) {
    if (horizontal[top][col] !== present || horizontal[bottom + 1][col] !== present) return false;
    for (let row = top + 1; row <= bottom; row++) if (horizontal[row][col] !== missing) return false;
  }
  return true;
}

export function suggestRuledTableMerges({ columns, rows, strokes }, evidence) {
  const cols = columns.length - 1;
  const count = rows.length - 1;
  if (cols > tableColumnLimit || count > tableRowLimit) return [];
  const horizontal = dividerStates(rows, columns, strokes.horizontal, evidence, false);
  const vertical = dividerStates(columns, rows, strokes.vertical, evidence, true);
  const visited = new Uint8Array(count * cols);
  const suggestions = [];

  function visit(group, row, col, divider) {
    const index = row * cols + col;
    if (divider !== missing || visited[index]) return;
    visited[index] = 1;
    group.push(index);
  }

  for (let start = 0; start < visited.length; start++) {
    if (visited[start]) continue;
    const group = [start];
    visited[start] = 1;
    const top = Math.floor(start / cols);
    let bottom = top;
    let left = start % cols;
    let right = left;
    for (let index = 0; index < group.length; index++) {
      const row = Math.floor(group[index] / cols);
      const col = group[index] % cols;
      bottom = Math.max(bottom, row);
      left = Math.min(left, col);
      right = Math.max(right, col);
      if (col > 0) visit(group, row, col - 1, vertical[col][row]);
      if (col + 1 < cols) visit(group, row, col + 1, vertical[col + 1][row]);
      if (row > 0) visit(group, row - 1, col, horizontal[row][col]);
      if (row + 1 < count) visit(group, row + 1, col, horizontal[row + 1][col]);
    }
    if (group.length < 2 || group.length !== (bottom - top + 1) * (right - left + 1)) continue;
    const rectangle = { top, left, bottom, right };
    if (completeRectangle(rectangle, horizontal, vertical)) suggestions.push(rectangle);
  }
  return suggestions;
}
