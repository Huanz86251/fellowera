import { address, maxColumns, maxRows } from '../spreadsheet/cells.js';
import { worksheetColumnLimit } from './worksheet-origin.js';

export function startingWorksheetRange(page, source) {
  if (source) {
    const { range, tail } = source;
    const right = Math.min(maxColumns - 1, range.left + worksheetColumnLimit - 1, Math.max(range.right, page.totalColumns - 1));
    const bottom = tail ? Math.max(range.top + 1, page.totalRows - 1) : range.bottom;
    return { ...range, bottom, right };
  }
  const top = page.row < page.totalRows - 1 ? page.row : 0;
  const left = page.column < page.totalColumns ? page.column : 0;
  return { top, left, bottom: Math.min(maxRows - 1, Math.max(top + 1, page.totalRows - 1)),
    right: Math.min(maxColumns - 1, left + worksheetColumnLimit - 1, Math.max(left, page.totalColumns - 1)) };
}

export const worksheetRangeText = ({ top, left, bottom, right }) => address(top, left) + ':' + address(bottom, right);
