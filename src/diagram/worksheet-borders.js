import { indexWorksheetMerges } from '../spreadsheet/merge-ranges.js';
import { worksheetFormatAt } from '../spreadsheet/worksheet-formatting.js';

export const worksheetBorderAppearance = {
  thin: { width: .75 }, medium: { width: 1.5 }, thick: { width: 2.25 }, hair: { width: .35 },
  double: { width: 2.25, compound: 'dbl' },
  dotted: { width: .75, preset: 'sysDot', pattern: [1, 1] },
  dashed: { width: .75, preset: 'dash', pattern: [4, 3] },
  mediumDashed: { width: 1.5, preset: 'dash', pattern: [4, 3] },
  dashDot: { width: .75, preset: 'dashDot', pattern: [4, 3, 1, 3] },
  mediumDashDot: { width: 1.5, preset: 'dashDot', pattern: [4, 3, 1, 3] },
  dashDotDot: { width: .75, preset: 'lgDashDotDot', pattern: [8, 3, 1, 3, 1, 3] },
  mediumDashDotDot: { width: 1.5, preset: 'lgDashDotDot', pattern: [8, 3, 1, 3, 1, 3] },
  slantDashDot: { width: 1.5, preset: 'lgDashDot', pattern: [8, 3, 1, 3] },
};

export function worksheetSourceBorders(formats, mergeAt) {
  if (!formats?.styles.some((style) => style?.borders)) return null;
  const condensed = new Map();
  const read = (row, column, side) => worksheetFormatAt(formats, row, column)?.borders?.[side];
  function anchorBorder(merge, side, across) {
    const anchor = merge.anchor === false ? undefined : read(merge.top, merge.left, side);
    if (!anchor) return undefined;
    let remembered = condensed.get(merge);
    if (!remembered) condensed.set(merge, remembered = {});
    if (Object.hasOwn(remembered, side)) return remembered[side];
    const first = across ? merge.left : merge.top;
    const last = across ? merge.right : merge.bottom;
    for (let i = first; i <= last; i++) {
      const row = across ? merge[side] : i;
      const column = across ? i : merge[side];
      if ((row !== merge.top || column !== merge.left) && read(row, column, side)) {
        return remembered[side] = undefined;
      }
    }
    // Some producers write an entire merged edge only on the source anchor.
    return remembered[side] = anchor;
  }
  return (row, column, side) => {
    const merge = mergeAt?.(row, column);
    const authored = read(row, column, side);
    if (!merge) return authored;
    if (side === 'diagonalDown' || side === 'diagonalUp') return merge.cropped ? undefined : authored;
    const across = side === 'top' || side === 'bottom';
    if (merge.clippedSides?.includes(side) || (across ? row : column) !== merge[side]) return undefined;
    return authored ?? anchorBorder(merge, side, across);
  };
}

const sameLine = (a, b) => a === b || a?.style === b?.style && a?.color === b?.color;

function sharedBorder(a, b) {
  if (!a || !b) return a ?? b;
  const weightA = worksheetBorderAppearance[a.style].width;
  const weightB = worksheetBorderAppearance[b.style].width;
  if (weightA === weightB && a.style !== 'double' && b.style === 'double') return b;
  return weightA >= weightB ? a : b;
}

function nativeLine(segment) {
  return segment?.overlay ? null : segment?.line;
}

// A native table's side is uniform across a merge. Keep different segments in
// editable line shapes, and clear competing native sides at those boundaries.
function prepareMergedLines(merges, horizontal, vertical) {
  const sides = merges.flatMap(({ top, left, bottom, right }) => [
    horizontal[top].slice(left, right + 1), horizontal[bottom + 1].slice(left, right + 1),
    vertical[left].slice(top, bottom + 1), vertical[right + 1].slice(top, bottom + 1),
  ]).filter((side) => side.length > 1);
  let changed;
  do {
    changed = false;
    for (const side of sides) {
      if (!side.some((edge) => edge.overlay || !sameLine(edge.line, side[0].line))) continue;
      for (const edge of side) {
        if (edge.overlay) continue;
        edge.overlay = true;
        changed = true;
      }
    }
  } while (changed);
}

export function planWorksheetBorders(rows, columns, merges, source) {
  if (!source) return undefined;
  const height = rows.length, width = columns.length;
  const anchorAt = indexWorksheetMerges(merges, height, width);
  const read = (r, c, side) => source(rows[r], columns[c], side);
  const horizontal = Array.from({ length: height + 1 }, (_, row) => columns.map((_, column) => {
    const above = row > 0 ? anchorAt?.(row - 1, column) : undefined;
    const below = row < height ? anchorAt?.(row, column) : undefined;
    const line = above && above === below ? undefined : sharedBorder(
      row > 0 ? read(row - 1, column, 'bottom') : undefined, row < height ? read(row, column, 'top') : undefined);
    return { row, column, endRow: row, endColumn: column + 1, line, outer: row === 0 || row === height };
  }));
  const vertical = Array.from({ length: width + 1 }, (_, column) => rows.map((_, row) => {
    const before = column > 0 ? anchorAt?.(row, column - 1) : undefined;
    const after = column < width ? anchorAt?.(row, column) : undefined;
    const line = before && before === after ? undefined : sharedBorder(
      column > 0 ? read(row, column - 1, 'right') : undefined, column < width ? read(row, column, 'left') : undefined);
    return { row, column, endRow: row + 1, endColumn: column, line, outer: column === 0 || column === width };
  }));
  const diagonals = new Map();
  rows.forEach((_, row) => columns.forEach((_, column) => {
    const merge = anchorAt?.(row, column);
    if (merge && (merge.cropped || row !== merge.top || column !== merge.left)) return;
    const diagonalDown = read(row, column, 'diagonalDown'), diagonalUp = read(row, column, 'diagonalUp');
    if (diagonalDown || diagonalUp) diagonals.set(row * width + column, { diagonalDown, diagonalUp });
  }));
  const orthogonal = [...horizontal.flat(), ...vertical.flat()];
  if (!diagonals.size && !orthogonal.some(({ line }) => line)) return undefined;
  prepareMergedLines(merges, horizontal, vertical);

  const preview = new Map();
  function addPreview(edge, row, column) {
    const merge = anchorAt?.(row, column);
    const key = (merge?.top ?? row) * width + (merge?.left ?? column);
    if (!preview.has(key)) preview.set(key, []);
    preview.get(key).push(edge);
  }
  const overlays = [];
  for (const edge of orthogonal) {
    if (!edge.line && !edge.overlay) continue;
    const { row, column, endRow } = edge;
    if (edge.overlay) overlays.push(edge);
    if (row === endRow) addPreview(edge, Math.max(0, row - 1), column);
    else addPreview(edge, row, Math.max(0, column - 1));
  }
  for (const [index, { diagonalDown, diagonalUp }] of diagonals) {
    const row = Math.floor(index / width), column = index % width;
    const merge = anchorAt?.(row, column);
    const endRow = (merge?.bottom ?? row) + 1, endColumn = (merge?.right ?? column) + 1;
    if (diagonalDown) addPreview({ row, column, endRow, endColumn, line: diagonalDown }, row, column);
    if (diagonalUp) addPreview({ row: endRow, column, endRow: row, endColumn, line: diagonalUp }, row, column);
  }
  return {
    at(row, column) {
      const merge = anchorAt?.(row, column);
      const anchor = merge && merge.top === row && merge.left === column;
      const right = anchor ? merge.right : column;
      const bottom = anchor ? merge.bottom : row;
      return { top: nativeLine(horizontal[row][column]), bottom: nativeLine(horizontal[bottom + 1][column]),
        left: nativeLine(vertical[column][row]), right: nativeLine(vertical[right + 1][row]), ...diagonals.get(row * width + column) };
    },
    previewAt: (row, column) => preview.get(row * width + column),
    overlays,
  };
}
