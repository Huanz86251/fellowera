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

export function readWorksheetHeadings(client, index, range) {
  return client.call('window', { index, row: range.top, column: range.left, rows: 1,
    columns: range.right - range.left + 1, includeMerges: true, visibilityEnd: range.bottom });
}

// Keep physical offsets. A hidden column differs from a visible blank header.
export function worksheetHeadings({ cells: [labels], hiddenRows, hiddenColumns }, includeHidden) {
  if (includeHidden) return labels;
  if (hiddenRows?.includes(0)) return [];
  const headings = labels.map((label, offset) => hiddenColumns?.includes(offset) ? null : label);
  return headings.some(label => label !== null) ? headings : [];
}

export const worksheetRangeText = ({ top, left, bottom, right }) => address(top, left) + ':' + address(bottom, right);
