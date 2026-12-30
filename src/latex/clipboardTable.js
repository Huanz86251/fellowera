import { consistentDelimiter, delimitedCell, quotedRecordDelimiter, readDelimited, sniffDelimiter } from '../shared/tabular.js';
import { tableColumnLimit, tableRowLimit } from './authoring.js';
import { clipboardFragment } from './clipboard.js';
export { readClipboard as tableClipboard } from './clipboard.js';

const tableError = (rowLimit = tableRowLimit) =>
  new Error('Paste a range of at most ' + rowLimit + ' rows and ' + tableColumnLimit + ' columns.');
const clipboardLimit = 2_000_000;

function fromHtml(html, breakText, rowLimit) {
  if (!/<table(?:\s|>)/i.test(html)) return null;
  if (html.length > clipboardLimit) throw tableError(rowLimit);
  return htmlTableRows(clipboardFragment(html).querySelector('table'), (cell) => {
    cell.querySelectorAll('style, script, table').forEach((node) => node.remove());
    cell.querySelectorAll('br').forEach((node) => node.replaceWith(breakText));
    return cell.textContent;
  }, rowLimit);
}

// Share the limits and span expansion between a spreadsheet range and a
// table embedded in a longer excerpt. The latter can keep inline styles.
export function htmlTableRows(table, readCell, rowLimit = tableRowLimit) {
  if (!table?.rows.length) return null;
  if (table.rows.length > rowLimit) throw tableError(rowLimit);
  const rows = Array.from(table.rows);
  const output = rows.map(() => []);
  let groupEnd = 0;
  rows.forEach((row, index) => {
    // Even rowspan="0" ends at the current thead, tbody or tfoot boundary.
    while (groupEnd < rows.length && rows[groupEnd].parentElement === row.parentElement) groupEnd++;
    let column = 0;
    for (const cell of row.cells) {
      while (output[index][column] !== undefined) column++;
      const right = column + cell.colSpan;
      if (right > tableColumnLimit) throw tableError(rowLimit);
      const bottom = cell.rowSpan ? Math.min(groupEnd, index + cell.rowSpan) : groupEnd;
      for (let r = index; r < bottom; r++) {
        for (let c = column; c < right; c++) {
          output[r][c] ??= r === index && c === column ? readCell(cell) : '';
        }
      }
      column = right;
    }
  });
  return output;
}
export function clipboardTable({ text = '', html = '' }, allowPlain = false, {
  preserveBlanks = false, breakText = ' ', rowLimit = tableRowLimit,
} = {}) {
  if (text.length > clipboardLimit) throw tableError(rowLimit);
  let rows = fromHtml(html, breakText, rowLimit);
  if (!rows) {
    if (!allowPlain && !text.includes('\t')) return null;
    rows = [];
    let separator = quotedRecordDelimiter(text, true, { sampleLength: clipboardLimit });
    if (!separator && !text.includes('\t')) {
      const guess = sniffDelimiter(text, '\t', { sampleLength: clipboardLimit });
      separator = consistentDelimiter(text, guess, true) ?? guess;
    }
    separator ??= '\t';
    readDelimited(text, separator, (row) => rows.push(row), rowLimit + 1);
  }
  const width = rows.reduce((maximum, row) => Math.max(maximum, row.length), 0);
  if (rows.length > rowLimit || width > tableColumnLimit) throw tableError(rowLimit);
  if (!width || !preserveBlanks && !rows.some((row) => row.some((value) => value?.trim()))) return null;
  return rows.map((row) => Array.from({ length: width }, (_, column) => row[column] ?? ''));
}

export function clipboardTableText(rows) {
  return rows.map((row) => {
    // With no separating tabs, a lone column can look like CSV on the next paste.
    const options = { quoteCsvDelimiters: row.length === 1 };
    return row.map((cell) => delimitedCell(cell, '\t', false, options)).join('\t') || '""';
  }).join('\n');
}

export function tableClipboardRange(data) {
  const hasTable = /<table(?:\s|>)/i.test(data.html ?? '');
  const rows = clipboardTable(data, false, { preserveBlanks: hasTable || data.text?.includes('\t'), breakText: '\n' });
  return rows && (hasTable || rows.length > 1 || rows[0].length > 1) ? rows : null;
}

export function readMatrixClipboard(data, allowPlain = false) {
  const hasTable = /<table(?:\s|>)/i.test(data.html ?? '');
  const text = data.text ?? '';
  const structured = hasTable || text.includes('\t');
  if (!allowPlain && !structured) return null;
  try {
    const rows = clipboardTable(data, allowPlain, { preserveBlanks: structured, breakText: '\n' });
    if (rows && rows.flat().reduce((length, cell) => length + cell.length, 0) > 18000) throw tableError();
    return { rows, text: hasTable && rows ? clipboardTableText(rows) : text };
  } catch {
    return { rows: null, text: text.slice(0, 18000), issue: 'clipboard' };
  }
}
