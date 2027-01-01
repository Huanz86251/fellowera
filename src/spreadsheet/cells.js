import { previewPrefix } from '../shared/text-segments.js';
import { normalizeDecimalText, normalizeDigits } from '../shared/locale-number.js';
import { delimitedCellTextLimit, delimitedColumnLimit, excelCellTextLimit, needsDelimitedLiteralProtection, spreadsheetNumber,
  worksheetPercentFraction } from '../shared/tabular.js';
import { readCalendarText, worksheetDateSerial } from './calendar.js';
import { worksheetIssue } from './diagnostics.js';

export const maxRows = 1_048_576;
export const maxColumns = delimitedColumnLimit;
export const maxCells = 1_500_000;
export const maxExportRangeCells = 2_500_000;
export const worksheetWindowColumns = 128;
export const maxText = excelCellTextLimit;
export const worksheetPreviewTextLimit = 512;
export const isoDateCell = Symbol('native ISO date cell');
export const worksheetCellType = (cell) => cell?.[isoDateCell] ? 'd' : cell?.type;
export const keyOf = (row, col) => row * maxColumns + col;
export const spot = (key) => ({ row: Math.floor(key / maxColumns), col: key % maxColumns });
export const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

// Keep a real zero distinct from a nonzero coefficient that became zero
// when converted to a double. Exact text exports do not need this conversion.
export function worksheetNumberValue(raw) {
  if (!numeric.test(raw)) return null;
  const value = Number(raw);
  if (value === 0 && /[1-9]/u.test(raw.split(/[eE]/u, 1)[0])) return null;
  return Number.isFinite(value) ? value : null;
}


export function columnName(col) {
  let name = '';
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}

export const address = (row, col) => columnName(col) + (row + 1);

export function coordinates(text) {
  const match = /^\$?([a-z]{1,3})\$?([1-9]\d{0,6})$/i.exec(text?.trim() ?? '');
  if (!match) return null;
  let col = 0;
  for (const letter of match[1].toUpperCase()) col = col * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  return row <= maxRows && col <= maxColumns ? { row: row - 1, col: col - 1 } : null;
}

export function bounds(a, b = a) {
  return { top: Math.min(a.row, b.row), bottom: Math.max(a.row, b.row), left: Math.min(a.col, b.col), right: Math.max(a.col, b.col) };
}

export function readRange(input) {
  const [start, end, extra] = input.split(':');
  const a = coordinates(start);
  const b = coordinates(end ?? start);
  if (!a || !b || extra !== undefined) throw worksheetIssue('sheet-range', 'Use a cell or range such as A1:D20.');
  return bounds(a, b);
}

export const containsCell = (area, row, col) => row >= area.top && row <= area.bottom && col >= area.left && col <= area.right;

export function worksheetWindowText(value, fullText = false, clipped, row, column) {
  const text = String(value ?? '');
  if (fullText || text.length <= worksheetPreviewTextLimit) return text;
  const prefix = previewPrefix(text, worksheetPreviewTextLimit);
  // A different browser may use older Unicode boundaries when it reopens a drawing.
  // Save the two lengths only when the cut falls inside a character.
  if (prefix.length < worksheetPreviewTextLimit) clipped?.push([keyOf(row, column), prefix.length, text.length]);
  return prefix;
}

export function stringCell(text) {
  return text === '' ? null : { type: 's', raw: text };
}

export function worksheetCellTextLimit(format, text = '') {
  if (format !== 'csv' && format !== 'tsv') return maxText;
  // A protected literal reserves one character for the apostrophe in the exported field.
  return text.length >= delimitedCellTextLimit && needsDelimitedLiteralProtection(text) ? delimitedCellTextLimit - 1 : delimitedCellTextLimit;
}

export function worksheetCellTextIssue(limit) {
  const error = worksheetIssue('sheet-cell-limit', `A cell can contain up to ${limit.toLocaleString('en-US')} characters.`);
  error.details = { limit };
  return error;
}

export const worksheetDecimal = (locale) => new Intl.NumberFormat(locale || 'en').formatToParts(1.1)
  .find(({ type }) => type === 'decimal')?.value ?? '.';

function numberInput(raw, decimal) {
  const normalized = normalizeDigits(raw).trim().replace(/^−/u, '-');
  // Grouped decimals go through spreadsheetNumber. Scientific notation
  // has no grouping, but its mantissa may still use the locale separator.
  const literal = /[eE]/u.test(normalized) ? normalizeDecimalText(normalized, decimal) : normalized;
  if (numeric.test(literal)) return worksheetNumberValue(literal) === null ? null : literal;
  return spreadsheetNumber(normalized, decimal);
}

const isoDateTime = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/u;

function isoDateValue(raw) {
  const date = /^\d\d:/u.test(raw) ? `2000-01-01T${raw}` : raw;
  // Check the calendar at millisecond precision while retaining the original ISO text.
  if (raw !== raw.trim() || !isoDateTime.test(date) || readCalendarText(date.replace(/(\.\d{3})\d+/u, '$1')) === null) return null;
  return { type: 's', raw, [isoDateCell]: true };
}

export function editedCell(raw, type, decimal = '.', limit = maxText) {
  if (raw.length > limit) throw worksheetCellTextIssue(limit);
  if (raw === '') return null;
  if (type === 'n') {
    const number = numberInput(raw, decimal);
    if (number === null) throw worksheetIssue('sheet-number', 'Enter a finite number.');
    return { type, raw: number };
  }
  if (type === 'b') {
    if (!/^(?:true|false)$/i.test(raw.trim())) throw worksheetIssue('sheet-boolean', 'Enter TRUE or FALSE.');
    return { type, raw: /^true$/i.test(raw.trim()) ? '1' : '0' };
  }
  if (type === 'd') {
    const value = isoDateValue(raw);
    if (!value) throw worksheetIssue('sheet-date-time', 'Invalid date or time');
    return value;
  }
  return stringCell(raw);
}

const literalNumber = /^[\p{Nd}+＋−－.,٫٬．，eE%％٪\p{Zs}-]+$/u;
const isoDateOnly = /^\d{4}-\d\d-\d\d$/u;
const epoch1904Serial = 1462;

export function pastedWorkbookCell(raw, target, decimal, date1904) {
  const text = editedCell(raw, 's');
  if (!text) return text;
  if (worksheetCellType(target) === 'd') return isoDateValue(raw) ?? text;
  if (target?.type === 's' || raw !== raw.trim()) return text;
  if (/^(?:true|false)$/iu.test(raw)) return editedCell(raw, 'b');
  if (isoDateOnly.test(raw)) {
    const serial = worksheetDateSerial(readCalendarText(raw));
    if (serial !== null) {
      const nativeSerial = date1904 ? Number(serial) - epoch1904Serial : Number(serial);
      if ((target?.calendarStyle === 'date' || target?.calendarStyle === 'date-time') && nativeSerial >= 0) {
        return { type: 'n', raw: String(nativeSerial) };
      }
      return { type: 'd', raw };
    }
  }
  if (!literalNumber.test(raw)) return text;
  const normalized = normalizeDigits(raw);
  const percent = normalized.endsWith('%') || normalized.endsWith('٪');
  const value = numberInput(percent ? normalized.slice(0, -1) : normalized, decimal);
  if (value === null || /^[+-]?0\d/u.test(value)) return text;
  const significant = value.split(/[eE]/u)[0].replace(/\D/gu, '').replace(/^0+/u, '');
  if (significant.length > 15 || significant && Math.abs(Number(value)) < 1e-307) return text;
  const result = percent ? worksheetPercentFraction(value) : value;
  return result === null ? text : { type: 'n', raw: String(result) };
}

// A Boolean formula can retain t="b" without a cached result after a workbook edit.
export const cellText = (cell) => cell?.display ?? (cell?.type === 'b' && cell.raw !== '' ? (cell.raw === '1' ? 'TRUE' : 'FALSE') : cell?.raw ?? '');

export const projectionRowLimit = 512;
export const projectionTextLimit = 4096;

function projectedNumber(cell) {
  if (cell?.type !== 'n') return null;
  return worksheetNumberValue(String(cell.raw ?? '').trim());
}

export function createSheetProjection({ first, last, columns, limit, includeNumbers = false, dateColumn }) {
  const slots = new Map(columns.map((column, index) => [column, index]));
  const dateIndex = slots.get(dateColumn);
  const rows = new Map();
  let overflow = false;
  const tooLong = Symbol();
  let oversized;
  // Never parse a clipped prefix as a number, date, identifier or branch.
  function bounded(value) {
    if (value.length <= projectionTextLimit) return value;
    const text = value.trim();
    if (text.length <= projectionTextLimit) return text;
    return tooLong;
  }
  return {
    add(row, column, value) {
      const slot = slots.get(column);
      if (row < first || row > last || slot === undefined || value == null || typeof value === 'string' && !value.trim()) return false;
      if (!rows.has(row)) {
        if (rows.size >= limit) { overflow = true; return false; }
        rows.set(row, new Array(columns.length));
      }
      rows.get(row)[slot] = typeof value === 'string' ? bounded(value) : value;
      return true;
    },
    // Merge records follow worksheet data. Limit the work to the selected
    // cells even if a single merge spans the entire sheet.
    cover({ top, bottom, left, right }) {
      if (bottom < first || top > last || !rows.size) return;
      function clear(row, values) {
        if (!values) return;
        for (const [column, slot] of slots) {
          if (column >= left && column <= right && (row !== top || column !== left)) delete values[slot];
        }
        if (!values.some(value => value !== undefined)) rows.delete(row);
      }
      if (bottom - top < rows.size) {
        for (let row = top; row <= bottom; row++) clear(row, rows.get(row));
      } else {
        for (const [row, values] of rows) if (row >= top && row <= bottom) clear(row, values);
      }
    },
    finish(decode = (value) => value) {
      const result = [...rows].sort(([a], [b]) => a - b).map(([row, values]) => {
        const cells = Array.from(values, (value, index) => value === undefined || value === tooLong ? null : decode(value, columns[index]));
        const displayed = cells.map((cell, index) => {
          const text = bounded(String((includeNumbers ? cellText(cell) : cell) ?? ''));
          if (values[index] !== tooLong && text !== tooLong) return text;
          oversized ??= { code: 'longCell', row, column: columns[index] };
          return '';
        });
        return { row, values: displayed, ...(includeNumbers && { numbers: cells.map(projectedNumber) }),
          ...(dateIndex !== undefined && { date: cells[dateIndex]?.date ?? null }) };
      });
      return { overflow, rows: result, ...(oversized && { oversized }) };
    },
  };
}

const excelEscapedCharacter = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\r]/u;
const excelOutputEscapes = new RegExp('_(?=x[\\da-f]{4}(?:_|' + excelEscapedCharacter.source + '))|' + excelEscapedCharacter.source, 'gi');

export function xmlText(value) {
  // An encoded character also starts with an underscore. Detect literal prefixes before it is written.
  return String(value).replace(excelOutputEscapes, (char) =>
    '_x' + char.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase() + '_')
    .replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
}

// Only the hex digits ignore case. XlsxWriter leaves part codes like Unit_X0041_Spare literal.
export const excelText = (value) => value.replace(/_x([\da-fA-F]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
