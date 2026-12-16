import { readRange } from './cells.js';
import { printGridSize } from './print-layout.js';

export function worksheetMergeRange(ref) {
  try {
    const range = readRange(ref);
    if (range.top !== range.bottom || range.left !== range.right) return range;
  } catch { /* Ignore invalid merge references in a read-only snapshot. */ }
  return null;
}

function intersectRuns(runs, start, end) {
  const pieces = [];
  let offset = 0;
  for (const { first, last } of runs) {
    const from = Math.max(first, start), to = Math.min(last, end);
    if (from <= to) {
      const part = { first: offset + from - first, last: offset + to - first, from, to };
      const previous = pieces.at(-1);
      if (previous && previous.to + 1 === from && previous.last + 1 === part.first) {
        previous.last = part.last;
        previous.to = to;
      } else pieces.push(part);
    }
    offset += last - first + 1;
  }
  return pieces;
}

// Compact, disjoint grids keep gaps and reordered heading bands out of a merge.
export function projectWorksheetMerge(merge, { rows, columns }, { includePerimeter } = {}) {
  const vertical = intersectRuns(rows, merge.top, merge.bottom);
  const horizontal = intersectRuns(columns, merge.left, merge.right);
  return vertical.flatMap((y) => horizontal.map((x) => {
    const source = { top: y.from, bottom: y.to, left: x.from, right: x.to };
    const clipped = Object.keys(source).filter((side) => source[side] !== merge[side] || merge.clippedSides?.includes(side));
    return {
      top: y.first, bottom: y.last, left: x.first, right: x.last,
      ...((merge.cropped || clipped.length > 0) && { cropped: true }),
      ...((merge.anchor === false || y.from !== merge.top || x.from !== merge.left) && { anchor: false }),
      ...(includePerimeter && clipped.length > 0 && { clippedSides: clipped }),
    };
  }));
}

export function collectWorksheetMerges(grids, options) {
  const states = grids.map((grid) => ({ grid, width: printGridSize(grid.columns), merges: [], occupied: null }));
  return {
    add(merge) {
      for (const state of states) {
        const parts = projectWorksheetMerge(merge, state.grid, options);
        if (!parts.length) continue;
        const { width } = state;
        const occupied = state.occupied ??= new Uint8Array(width * printGridSize(state.grid.rows));
        // A malformed overlapping range cannot erase text from a prior merge.
        const overlaps = parts.some(({ top, bottom, left, right }) => {
          for (let row = top; row <= bottom; row++) {
            if (occupied.subarray(row * width + left, row * width + right + 1).includes(1)) return true;
          }
          return false;
        });
        if (overlaps) continue;
        for (const part of parts) {
          for (let row = part.top; row <= part.bottom; row++) {
            occupied.fill(1, row * width + part.left, row * width + part.right + 1);
          }
          state.merges.push(part);
        }
      }
    },
    snapshot(cells, index = 0) {
      const { merges } = states[index];
      for (const { top, bottom, left, right, anchor } of merges) {
        for (let row = top; row <= bottom; row++) {
          cells[row].fill('', left + Number(row === top && anchor !== false), right + 1);
        }
      }
      return { cells, ...(merges.length && { merges }) };
    },
  };
}

export function indexWorksheetMerges(merges, rows, columns) {
  if (!merges?.length) return null;
  const cells = new Uint32Array(rows * columns);
  merges.forEach(({ top, bottom, left, right }, index) => {
    for (let row = top; row <= bottom; row++) cells.fill(index + 1, row * columns + left, row * columns + right + 1);
  });
  return (row, column) => merges[cells[row * columns + column] - 1];
}
