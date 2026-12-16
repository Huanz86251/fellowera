import { worksheetColumnProjection } from './worksheet-column-projection.js';

export function hiddenBefore(runs, end) {
  let count = 0;
  for (const [first, last] of runs ?? []) {
    if (first >= end) break;
    count += Math.min(last + 1, end) - first;
  }
  return count;
}

export function gridColumnLayout(width, hidden, rail, size) {
  const { columns, positions } = worksheetColumnProjection(width, hidden);
  const edges = [rail];
  for (const col of columns) edges.push(edges.at(-1) + size(col));
  return { columns, positions, edges };
}

export function columnAt(edges, coordinate) {
  let low = 0;
  let high = edges.length - 2;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (edges[middle + 1] <= coordinate) low = middle + 1;
    else high = middle;
  }
  return low;
}

function firstColumn(columns, physical) {
  let low = 0;
  let high = columns.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (columns[middle] < physical) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function gridMergeIndex(merges) {
  if (!merges?.length) return () => [];
  const ordered = [...merges].sort((a, b) => a.top - b.top || a.left - b.left);
  let leaves = 1;
  while (leaves < ordered.length) leaves *= 2;
  const bottom = new Int32Array(leaves * 2).fill(-1);
  ordered.forEach((area, index) => { bottom[leaves + index] = area.bottom; });
  for (let node = leaves - 1; node > 0; node--) bottom[node] = Math.max(bottom[node * 2], bottom[node * 2 + 1]);
  return (rows) => {
    const matches = new Set();
    const sorted = [...new Set(rows.map(({ row }) => row))].sort((a, b) => a - b);
    function search(node, first, end, top, last) {
      if (!ordered[first] || ordered[first].top > last || bottom[node] < top) return;
      if (end - first === 1) { matches.add(ordered[first]); return; }
      const middle = (first + end) / 2;
      search(node * 2, first, middle, top, last);
      search(node * 2 + 1, middle, end, top, last);
    }
    for (let i = 0; i < sorted.length;) {
      const top = sorted[i];
      let last = top;
      while (sorted[++i] === last + 1) last++;
      search(1, 0, leaves, top, last);
    }
    return matches;
  };
}

// The native range stays the edit and clipboard address even when its anchor is
// outside the virtual window. Hidden columns use no plane width.
export function mergeFragments(rows, slots, columns, findMerges, positionOf) {
  const cells = new Map();
  const anchors = new Map();
  for (const area of findMerges(rows)) {
    const left = firstColumn(columns, area.left);
    const right = firstColumn(columns, area.right + 1) - 1;
    const inside = slots.filter((slot) => slot >= left && slot <= right);
    if (!inside.length) continue;
    let fragment;
    for (const entry of rows) {
      if (entry.row < area.top || entry.row > area.bottom) continue;
      const position = positionOf(entry);
      if (inside.some((slot) => cells.get(entry.row)?.has(slot))) { fragment = undefined; continue; }
      if (!fragment || fragment.end + 1 !== position || entry.row < fragment.lastRow) {
        fragment = { area, left, right, start: position, end: position, lastRow: entry.row, row: entry.row, slot: inside[0] };
      }
      fragment.end = position;
      fragment.lastRow = entry.row;
      const rowCells = cells.get(entry.row) ?? new Map();
      for (const slot of inside) rowCells.set(slot, fragment);
      cells.set(entry.row, rowCells);
      anchors.set(area.top + ':' + area.left, { row: area.top, col: area.left });
    }
  }
  return { cells, anchors };
}
