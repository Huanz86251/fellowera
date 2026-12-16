import { normalizeDigits } from '../shared/locale-number.js';

export function pageSelection(input, pages, limit = pages) {
  const selected = new Set();
  for (const part of normalizeDigits(input).replace(/[、،]/gu, ',').split(',')) {
    const found = /^(\d+)\s*(?:(?:[-–—]|−(?=\s*\d))\s*(\d*))?$/.exec(part.trim());
    const first = Number(found?.[1]);
    const last = found?.[2] === '' ? pages : Number(found?.[2] ?? first);
    if (!found || first < 1 || last < first || last > pages || last - first >= limit) return null;
    for (let page = first; page <= last; page++) {
      selected.add(page);
      if (selected.size > limit) return null;
    }
  }
  return selected.size ? [...selected] : null;
}

// Spreadsheet rows and columns are lost once a single-line input sanitises a paste.
export function pageRangeFromCells(text) {
  const parts = [];
  let previous = '';
  for (const item of text.split(/[\r\n\t]+/u)) {
    const cell = item.trim();
    if (!cell) continue;
    const normalized = cell.normalize('NFKC');
    if (previous && !/[,、،]$/u.test(previous) && !/^[,、،]/u.test(normalized)) {
      // A wrapped 3- then 7 must stay closed. A comma would extend it to the last page.
      parts.push(/[-–—−]$/u.test(previous) ? ' ' : ',');
    }
    parts.push(cell);
    previous = normalized;
  }
  return parts.join('');
}

export function pastePageRange(event) {
  const text = event.clipboardData?.getData('text/plain');
  if (!text || !/[\r\n\t]/u.test(text)) return;
  const value = pageRangeFromCells(text);
  if (!value) return;
  event.preventDefault();
  const input = event.currentTarget;
  // Native insertion preserves the selection and lets the user undo the entire paste.
  if (input.ownerDocument.execCommand?.('insertText', false, value)) return;
  input.setRangeText(value, input.selectionStart, input.selectionEnd, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
