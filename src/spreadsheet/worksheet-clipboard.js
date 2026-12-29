import { delimitedCell, needsDelimitedLiteralProtection } from '../shared/tabular.js';

const plainTextType = 'text/plain';
export const worksheetCellClipboardType = 'application/x-strata-worksheet-cell';

export function copyWorksheetCell(clipboard, text, literal = true) {
  if (!clipboard) return false;
  // Match range-copy protection in other apps. Keep the original text for our grid.
  const protect = literal && needsDelimitedLiteralProtection(text);
  const plain = protect || /^["\uFEFF]|[\t\r\n]/u.test(text) ? delimitedCell(text, '\t', protect) : text || '""';
  clipboard.setData(plainTextType, plain);
  try { clipboard.setData(worksheetCellClipboardType, JSON.stringify(text)); }
  catch { /* The plain text fallback is already available. */ }
  return true;
}

export function readWorksheetClipboard(clipboard) {
  if (!clipboard) return null;
  try {
    const cell = clipboard.getData(worksheetCellClipboardType);
    const text = cell ? JSON.parse(cell) : null;
    if (typeof text === 'string') return { text, singleCell: true };
  } catch { /* Continue with the standard clipboard type. */ }
  const text = clipboard.getData(plainTextType);
  return text ? { text, singleCell: false } : null;
}
