import { normalizeDecimalText, normalizeDigits } from './locale-number.js';

export const delimitedSampleBytes = 65_536;
export const delimitedCellTextLimit = 1_000_000;
export const delimitedColumnLimit = 16_384;
export const excelCellTextLimit = 32_767;

export class DelimitedColumnLimitError extends Error {}

const groupedDot = /^[+-]?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/u;
const groupedComma = /^[+-]?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:\.\d{3})+)(?:,\d+)?$/u;

const literalNumberCharacters = /^[+.,eE0-9-]+$/u;
const literalNumber = /^[+-]?((?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

function checkedSpreadsheetNumber(raw, coefficient = raw) {
  const significant = coefficient.replace(/[^0-9]/gu, '').replace(/^0+/u, '');
  const number = Number(raw);
  if (significant.length > 15 || !Number.isFinite(number) || (significant && Math.abs(number) < 1e-307)) return null;
  return String(number);
}

// Shift the decimal point before rounding to a spreadsheet number. Dividing
// a parsed float by 100 would store 57.1% as 0.5710000000000001 in the XLSX.
export function worksheetPercentFraction(value) {
  const [coefficient, exponent = '0'] = value.split(/[eE]/u);
  if (!/[1-9]/u.test(coefficient)) return 0;
  const fraction = Number(coefficient + 'e' + (Number(exponent) - 2));
  return Number.isFinite(fraction) && Math.abs(fraction) >= 1e-307 ? fraction : null;
}

export function spreadsheetNumber(text, decimal) {
  let trimmed = text.trim().replace(/^−/u, '-').replace(/[٠-٩۰-۹]/gu, normalizeDigits);
  const arabicSeparators = /[٫٬]/u.test(trimmed);
  if (arabicSeparators) {
    if (/[.,]/u.test(trimmed)) return null;
    trimmed = trimmed.replaceAll('٬', ',').replaceAll('٫', '.');
  }
  const comma = !arabicSeparators && decimal === ',';
  const grouping = comma ? '.' : ',';
  // PDF text extraction may normalize visible thousands separators to spaces.
  const value = trimmed.includes(grouping) ? trimmed : trimmed.replace(/[ \u00a0\u202f]/gu, grouping);
  if (!(comma ? groupedComma : groupedDot).test(value)) return null;
  const ungrouped = value.replaceAll(grouping, '');
  const normalized = comma ? ungrouped.replace(',', '.') : ungrouped;
  return checkedSpreadsheetNumber(normalized);
}

export function spreadsheetNumberLiteral(text, decimal = '.') {
  // Keep literal numeric syntax; compatibility glyphs and grouping punctuation can change its meaning.
  if (!literalNumberCharacters.test(text)) return null;
  const normalized = normalizeDecimalText(text, decimal);
  const match = literalNumber.exec(normalized);
  return match ? checkedSpreadsheetNumber(normalized, match[1]) : null;
}

export const needsDelimitedLiteralProtection = (text) => /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text);

// Use a spreadsheet-safe representation when converting values to delimited text.
export function delimitedCell(value, separator = ',', protect = false, options) {
  let text = String(value ?? '');
  if (protect && needsDelimitedLiteralProtection(text)) text = "'" + text;
  // Quote a literal leading U+FEFF to keep it inside the field when decoding the file.
  // CSV readers can infer commas, tabs or semicolons as the field separator.
  const quoted = text.startsWith('\uFEFF') || text.includes(separator) || /["\r\n]/.test(text) ||
    (options?.quoteCsvDelimiters && /[\t,;]/.test(text));
  return quoted ? '"' + text.replaceAll('"', '""') + '"' : text;
}

// Prefixing +Tax for spreadsheet safety can make it identical to an authored
// '+Tax column. Reserve the literal names and all suffixes before renaming.
export function delimitedHeadings(labels, protect = () => true) {
  const prefixed = labels.map((label, i) => needsDelimitedLiteralProtection(label) && protect(label, i));
  if (!prefixed.includes(true)) return labels;
  const names = labels.map((label, i) => prefixed[i] ? "'" + label : label);
  const key = name => name.trim().toLowerCase();
  const literals = new Set(names.filter((_, i) => !prefixed[i]).map(key));
  const reserved = new Set(names.map(key));
  const next = new Map();
  return names.map((name, i) => {
    const base = key(name);
    if (!prefixed[i] || !literals.has(base)) return name;
    let suffix = next.get(base) ?? 2;
    let result;
    do {
      result = name + '_' + suffix++;
    } while (reserved.has(key(result)));
    next.set(base, suffix);
    reserved.add(key(result));
    return result;
  });
}

export function delimitedRecord(fields, separator = ',') {
  // A selected range can start on any row. Keep two literal cells from
  // turning into an Excel separator directive when written as the first row.
  if (fields.length === 2 && fields[1] === '' && /^sep=$/iu.test(fields[0])) {
    return '"' + fields[0] + '"' + separator + '\r\n';
  }
  // Quote a single empty field so readers retain its record.
  return (fields.join(separator) || '""') + '\r\n';
}

export function delimitedReader(separator, consume, maxRows = 1_048_576, {
  stripBom = true, columnLimit = delimitedColumnLimit, keepFirstColumns = columnLimit,
} = {}) {
  let quoted = false;
  let quote = false;
  let closed = false;
  let skipLineFeed = false;
  let started = false;
  let value = '';
  let row = [];
  let rows = 0;
  let columns = 0;
  function append(char) {
    if (value.length >= delimitedCellTextLimit) throw new Error('A field or row exceeds the supported size.');
    value += char;
  }
  function cell() {
    if (columns < keepFirstColumns) row.push(value);
    columns++;
    value = '';
    closed = false;
  }
  function finish() {
    cell();
    consume(row, rows++, columns);
    row = [];
    columns = 0;
  }
  return {
    get pendingColumns() { return columns + 1; },
    write(text) {
      if (!text.length) return 0;
      const bom = stripBom && !started && text.charCodeAt(0) === 0xfeff;
      started = true;
      for (let i = bom ? 1 : 0; i < text.length; i++) {
        const char = text[i];
        if (skipLineFeed) {
          skipLineFeed = false;
          if (char === '\n') continue;
        }
        if (rows >= maxRows) return i;
        if (quote) {
          quote = false;
          if (char === '"') { append(char); continue; }
          quoted = false;
          closed = true;
        }
        if (quoted) {
          if (char === '"') quote = true;
          else append(char);
        } else if (char === separator) cell();
        else if (char === '\n' || char === '\r') {
          skipLineFeed = char === '\r';
          finish();
        } else if (char === '"' && !value && !closed) quoted = true;
        else if (closed) throw new Error('A quoted field must be followed by a delimiter or a new line.');
        else append(char);
        if (columns >= columnLimit) throw new DelimitedColumnLimitError('A row exceeds the supported number of columns.');
      }
      return text.length;
    },
    close() {
      if (quoted && !quote) throw new Error('A quoted field is missing its closing quote.');
      if (quote || closed || value || columns) finish();
    },
  };
}

export function readDelimited(text, separator, consume, maxRows, options) {
  const reader = delimitedReader(separator, consume, maxRows, options);
  const read = reader.write(text);
  if (read === text.length) reader.close();
  return read;
}

export function sampledRecordWidths(text, separator, complete, { includeIncompleteFirstRecord = false, maxRecords = 8 } = {}) {
  const widths = [];
  // The bounded sample can identify a delimiter even when a row is too wide for editing.
  const reader = delimitedReader(separator, (cells, _index, columns) => {
    if (columns > 1 || cells[0] !== '') widths.push(columns);
  }, maxRecords, { columnLimit: text.length + 1, keepFirstColumns: 1 });
  try {
    reader.write(text);
    if (complete) reader.close();
    // At least one delimiter has already ended a field outside quotes.
    else if (includeIncompleteFirstRecord && !widths.length && reader.pendingColumns > 1) widths.push(reader.pendingColumns);
  } catch { return null; }
  return widths;
}

export const hasRepeatedColumnCount = (widths) =>
  widths?.some((width, index) => width > 1 && widths.indexOf(width) < index);

// A punctuated heading is weak evidence. Change the first guess only if it
// lacks a repeated width and just one alternative fits three complete rows.
export function consistentDelimiter(records, guess, complete, widths = sampledRecordWidths(records, guess, complete)) {
  if (hasRepeatedColumnCount(widths)) return undefined;
  const alternatives = ['\t', ',', ';'].filter((separator) => {
    if (separator === guess || !records.includes(separator)) return false;
    const alternative = sampledRecordWidths(records, separator, complete);
    return alternative?.length >= 3 && alternative[0] > 1 && alternative.every((width) => width === alternative[0]);
  });
  return alternatives.length === 1 ? alternatives[0] : undefined;
}

// A heading can contain more punctuation than separators. Check the characters
// just outside quoted fields, ignoring doubled quotes and embedded line breaks.
export function quotedRecordDelimiter(records, complete = true, { sampleLength = delimitedSampleBytes, pending } = {}) {
  if (records.length > sampleLength) {
    records = records.slice(0, sampleLength);
    complete = false;
  }
  if (records.startsWith('\uFEFF')) records = records.slice(1);
  const first = records.indexOf('"');
  if (first < 0) return undefined;
  let separator;
  let confirmed;
  let quotedTab = false;
  let quoted = false;
  for (let i = first; i < records.length; i++) {
    const char = records[i];
    if (quoted && char === '\t') quotedTab = true;
    if (!quoted && (char === '\r' || char === '\n')) confirmed = separator;
    if (char !== '"') continue;
    if (quoted && records[i + 1] === '"') { i++; continue; }
    const boundary = records[quoted ? i + 1 : i - 1];
    quoted = !quoted;
    if (boundary === undefined || boundary === '\r' || boundary === '\n') continue;
    if (!'\t,;'.includes(boundary) || (separator && separator !== boundary)) return undefined;
    separator = boundary;
  }
  // A partial record cannot supply evidence for the delimiter on its own.
  if (!complete) {
    // The workbook reader can request a larger sample when the first quoted
    // record has not finished. Other callers keep their usual fallback.
    if (!confirmed && (separator || quoted)) return pending;
    separator = confirmed;
  }
  if (!separator || (complete && quoted)) return undefined;
  // Check the same bounded sample that supplied the quotes, including
  // records beyond the usual eight-row separator preview.
  const sample = { maxRecords: Math.min(records.length, delimitedSampleBytes) };
  // A single copied record can have explicit quote boundaries on both
  // sides of a separator, even when the next row exceeds the sample.
  const uniform = (widths) => widths?.length >= 1 && widths[0] > 1 && widths.every((width) => width === widths[0]);
  const widths = sampledRecordWidths(records, separator, complete, sample);
  if (!uniform(widths)) return undefined;
  // A TSV cell can contain literal punctuation such as Albany,"NY".
  // With just one row, a plausible tab grid is enough to keep the usual guess.
  if (separator !== '\t' && !quotedTab && records.includes('\t')) {
    const tabs = sampledRecordWidths(records, '\t', complete, sample);
    // Quotes discovered past the original window must not split a
    // consistent tab grid into extra fields at literal city commas.
    if (uniform(tabs) && first >= delimitedSampleBytes) return '\t';
    if (uniform(tabs) && (widths.length === 1 || tabs[0] >= widths[0])) return undefined;
  }
  return separator;
}

function pairedTsvText(bytes, offset) {
  let units = 0;
  let controls = 0;
  let tabs = 0;
  let breaks = 0;
  for (let i = offset; i < (bytes.length & ~1); i += 2) {
    const high = bytes[i ^ 1], value = bytes[i];
    if (high > 0) {
      // Arabic and Indic letters can have a control byte in the high
      // position. Some other scripts have it in the low byte (月 = 0x6708).
      // A low NUL or a normal TSV separator alone gives no such evidence.
      if (high < 32 || (value > 0 && value < 9) || (value > 13 && value < 32)) controls++;
      continue;
    }
    if (value === 9) { tabs++; units++; }
    else if (value === 10 || value === 13) { breaks++; units++; }
    else if (value >= 32 && value < 127) units++;
  }
  return { units, tabs, breaks, controls };
}

export function bomlessTsvEncoding(bytes, fileSize) {
  const sample = bytes.subarray(0, delimitedSampleBytes);
  const complete = sample.length === fileSize;
  const pairCount = Math.floor(sample.length / 2);
  const orders = ['utf-16le', 'utf-16be'].map((encoding, offset) => ({ encoding, ...pairedTsvText(sample, offset) }))
    .filter(({ tabs, breaks }) => tabs >= 2 && breaks > 0);
  if (!orders.length) return undefined;
  if (orders.length > 1) return 'unclear';
  const { encoding, units, controls } = orders[0];
  // A worksheet written entirely in another script may contain no ASCII
  // except paired delimiters. Require additional evidence in that case.
  // Valid UTF-8 with literal NULs can also have aligned tabs and breaks.
  const ascii = units * 2 >= pairCount && (units >= 8 || complete && units === pairCount);
  const repeatedControls = controls >= Math.max(2, Math.floor((pairCount - units) / 2));
  if (!ascii && !repeatedControls) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: !complete });
      return units < 8 ? undefined : 'unclear';
    } catch { /* Invalid UTF-8. Check the decoded UTF-16 grid below. */ }
  }
  if (fileSize % 2) return 'unclear';
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(sample, { stream: !complete });
    const widths = sampledRecordWidths(text, '\t', complete);
    if (!text.includes('\0') && widths?.length >= 2 && widths[0] > 1 && widths.every((width) => width === widths[0])) return encoding;
  } catch { /* Incomplete or malformed UTF-16 needs an explicit encoding. */ }
  return 'unclear';
}

export function sniffDelimiter(text, fallback = '\t', { skipLeadingEmptyRows = false, sampleLength = delimitedSampleBytes } = {}) {
  const scores = new Map([['\t', 0], [',', 0], [';', 0]]);
  const sample = text.slice(0, sampleLength);
  const records = skipLeadingEmptyRows ? sample.replace(/^\uFEFF?[\r\n]+/u, '') : sample;
  let quoted = false;
  for (const char of records) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\r' || char === '\n')) break;
    else if (!quoted && scores.has(char)) scores.set(char, scores.get(char) + 1);
  }
  const [separator, count] = [...scores].sort((a, b) => b[1] - a[1])[0];
  return count ? separator : fallback;
}
