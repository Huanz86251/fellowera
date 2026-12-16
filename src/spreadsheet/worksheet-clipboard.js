import { delimitedCell } from '../shared/tabular.js';

const plainTextType = 'text/plain';
export const worksheetCellClipboardType = 'application/x-strata-worksheet-cell';

export function copyWorksheetCell(clipboard, text) {
  if (!clipboard) return false;
  // Keep a one-field TSV fallback when a browser drops the optional format.
  const plain = /^["\uFEFF]|[\t\r\n]/u.test(text) ? delimitedCell(text, '\t') : text;
  clipboard.setData(plainTextType, plain);
  if (text) {
    try { clipboard.setData(worksheetCellClipboardType, JSON.stringify(text)); }
    catch { /* The plain text fallback is already available. */ }
  }
  return true;
}

export function readWorksheetClipboard(clipboard) {
  if (!clipboard) return null;
  try {
    const cell = clipboard.getData(worksheetCellClipboardType);
    const text = cell && JSON.parse(cell);
    if (typeof text === 'string' && text) return { text, singleCell: true };
  } catch { /* Continue with the standard clipboard type. */ }
  const text = clipboard.getData(plainTextType);
  return text ? { text, singleCell: false } : null;
}
