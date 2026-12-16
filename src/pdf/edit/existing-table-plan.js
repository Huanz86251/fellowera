import { tableCellBox } from '../table-grid.js';

export const existingTableChangeLimit = 96;
export const existingTableTextLimit = 320;

export function editableTableRegions(results, manual) {
  return results.filter(({ grid, box, recognized, ignored }) => box && grid && !ignored && !recognized &&
    (manual || grid.kind === 'ruled') && grid.columns.length >= 1 && grid.cells.length >= 2 &&
    grid.cells.flat().filter(({ text, crossing }) => text && !crossing).length >= 3);
}

export function existingCellChange(table, row, col, value, label) {
  const { grid, box } = table;
  const target = grid.cells[row][col];
  const change = { label, box: tableCellBox(box, grid, row, col), before: target.text, value };
  if (target.text) return change;
  const rowPeer = grid.cells[row].findIndex((cell) => cell.text && !cell.crossing);
  const columnPeer = grid.cells.map((cells, index) => [cells[col], index]).filter(([cell, index]) => index !== row && cell.text && !cell.crossing)
    .sort((a, b) => Math.abs(a[1] - row) - Math.abs(b[1] - row))[0]?.[1];
  return { ...change, rowBox: rowPeer < 0 ? undefined : tableCellBox(box, grid, row, rowPeer),
    columnBox: columnPeer === undefined ? undefined : tableCellBox(box, grid, columnPeer, col) };
}
