import { LosslessNumber } from 'lossless-json';
import { byteLength, compareScalar, limits } from '../data/json.js';
import { caseFold } from '../shared/case-offset.js';
import { graphemeClipper, previewPrefix } from '../shared/text-segments.js';
import { documentCopyFilename, fitSuggestedFilename, readBlobBytes } from '../shared/io.js';
import { normalizeDecimalText } from '../shared/locale-number.js';
import { bomlessTsvEncoding, delimitedCell, delimitedCellTextLimit, DelimitedColumnLimitError, delimitedHeadings, delimitedReader, delimitedRecord,
  needsDelimitedLiteralProtection, readDelimited, spreadsheetNumber, spreadsheetNumberLiteral } from '../shared/tabular.js';
import { address, cellText, columnName, containsCell, editedCell, keyOf, maxCells, maxColumns, maxExportRangeCells, maxRows, numeric,
  pastedWorkbookCell, readRange, spot, stringCell, worksheetCellTextIssue, worksheetCellTextLimit, worksheetCellType, worksheetDecimal, worksheetWindowColumns } from './cells.js';
import { emptyFormulaCache, emptyLiteralString, ExcelBook, lockedRegion, makeExcel, missingFormulaCache } from './ooxml.js';
import { readCalendarText, worksheetCalendar } from './calendar.js';
import { encodingSample } from './legacy-encoding.js';
import { workbookFileFormat, workbookInputBytes as maxInput, worksheetCsvSampleBytes,
  worksheetCsvLayout, worksheetDelimitedEncoding, worksheetPdfLimits, worksheetSourceEncodings } from './format.js';
import { worksheetIssue } from './diagnostics.js';
import { csvExcelCell, inferredCsvColumns } from './conversion-types.js';
import { gridText, gridWidthUnits } from './grid-display.js';
import { worksheetColumnProjection } from './worksheet-column-projection.js';
import { gridMergeIndex } from './worksheet-grid-layout.js';
import { worksheetStats } from './worksheet-grid-stats.js';

const maxExport = 160 * 1024 * 1024;
const batchLimit = 10_000;
const cellOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const isEmpty = (cell) => !cell || cell.staleResult || cell.raw === '' && cell.formula === undefined;
const fileStem = (name) => name.replace(/\.[^.]+$/, '');
const csvQuoting = { quoteCsvDelimiters: true };
const sampledColumns = 128;
const sampledRows = 200;
const dottedDate = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/u;

function inferDelimitedHeader({ rows, width, height }) {
  if (height < 2 || !width || width > sampledColumns) return false;
  const looksLikeData = value => numeric.test(value) || readCalendarText(value.replace(dottedDate, '$3-$2-$1')) !== null;
  const label = rows.get(0);
  const names = Array.from({ length: width }, (_, col) => label?.[col]?.raw.trim() ?? '');
  if (names.some(name => !name || looksLikeData(name) || !/\p{L}/u.test(name)) ||
      new Set(names.map(name => name.toLowerCase())).size !== width) return false;
  return names.some((_name, col) => {
    let observed = 0;
    for (let row = 1; row < Math.min(height, 16); row++) {
      const value = rows.get(row)?.[col]?.raw.trim();
      if (!value) continue;
      if (!looksLikeData(value)) return false;
      observed++;
    }
    return observed >= Math.min(2, height - 1);
  });
}

function worksheetExportName(fileName, sheetName, format, delimitedSource) {
  const stem = fileStem(fileName);
  if (delimitedSource && format === 'xlsx') return fitSuggestedFilename(stem, '.xlsx');
  const sheet = previewPrefix(sheetName.replace(/[<>:"/\\|?*\x00-\x1F]/g, '-'), 70) || 'sheet';
  const suffix = '-' + sheet + '.' + format;
  return delimitedSource ? fitSuggestedFilename(stem, suffix, '-table.' + format) : documentCopyFilename(fileName, suffix);
}

function displayedCellText(cell, excel) {
  // Retain authored numeric spellings while matching the grid for cached formula results.
  return cell?.formula === undefined ? cellText(cell) : gridText(cell, excel);
}

function worksheetMatchText(text) {
  // Case conversion can depend on context and can produce combining marks.
  return caseFold(text.normalize('NFC')).normalize('NFC');
}

function delimitedText(cell, copyOptions) {
  return copyOptions?.rawValues && cell?.type !== 'b' ? cell?.raw ?? '' : displayedCellText(cell, copyOptions?.excel);
}

function protectDelimitedText(text, cell, copyOptions) {
  const signedNumber = /^[+-]/u.test(text) && copyOptions?.preserveSignedNumber?.(text);
  return cell?.type === 's' && !signedNumber;
}

function delimitedField(cell, separator, options, copyOptions) {
  const text = delimitedText(cell, copyOptions);
  const protect = protectDelimitedText(text, cell, copyOptions);
  if (protect && text.length >= delimitedCellTextLimit && needsDelimitedLiteralProtection(text)) {
    throw worksheetCellTextIssue(delimitedCellTextLimit - 1);
  }
  return delimitedCell(text, separator, protect, options);
}

function delimitedRow(row, separator, quoteDelimiters, copyOptions, header = false) {
  const options = quoteDelimiters ? csvQuoting : undefined;
  if (header) {
    const labels = delimitedHeadings(row.map(cell => delimitedText(cell, copyOptions)),
      (text, i) => protectDelimitedText(text, row[i], copyOptions));
    if (labels.some(label => label.length > delimitedCellTextLimit)) throw worksheetCellTextIssue(delimitedCellTextLimit - 1);
    return delimitedRecord(labels.map(label => delimitedCell(label, separator, false, options)), separator);
  }
  const fields = row.map((cell) => delimitedField(cell, separator, options, copyOptions));
  return delimitedRecord(fields, separator);
}

function replacedCellLength(text, find, growth, limit) {
  let offset = text.indexOf(find);
  if (offset < 0) return null;
  let length = text.length;
  if (!growth) return length;
  while (offset >= 0) {
    length += growth;
    if (growth > 0 && length > limit) break;
    offset = text.indexOf(find, offset + find.length);
  }
  return length;
}

function asNumber(cell, decimal) {
  const value = cell?.type === 's' ? spreadsheetNumber(cell.raw, decimal) : null;
  return value === null ? cell : { type: 'n', raw: value };
}

function* numberedRows(records, columns, left, skip, decimal) {
  const selected = new Set(columns);
  for (const row of records) {
    yield skip-- > 0 ? row : row.map((cell, col) => selected.has(left + col) ? asNumber(cell, decimal) : cell);
  }
}

function* typedCsvRows(records, types, left, skip, decimal) {
  for (const row of records) {
    yield skip-- > 0 ? row : row.map((cell, col) => {
      const specification = types.get(left + col);
      if (!specification) return cell;
      const typed = csvExcelCell(cell, decimal, specification.slashOrder);
      return typed && typed.type === specification.type && typed.numberKind === specification.numberKind ? typed : cell;
    });
  }
}

function jsonNumber(raw) {
  // JSON requires a leading digit, forbids a leading plus and rejects redundant integer zeros.
  return raw.replace(/^\+/, '').replace(/^(-?)\./, '$10.').replace(/\.(?=e|$)/i, '.0').replace(/^(-?)0+(?=\d)/, '$1');
}

function asJson(cell, date1904) {
  if (!cell || cell.raw === '' && !cell[emptyFormulaCache] && !cell[emptyLiteralString]) return 'null';
  if (cell.type === 'b') return cell.raw === '1' ? 'true' : 'false';
  // JSON carries the stored value even when Excel only displays one part of a timestamp.
  const hiddenTime = cell.calendarStyle === 'date' && !Number.isInteger(Number(cell.raw));
  const hiddenDay = cell.calendarStyle === 'time' && Number(cell.raw) >= 1;
  const date = worksheetCalendar(hiddenTime || hiddenDay ? { raw: cell.raw, calendarStyle: 'date-time' } : cell, date1904, true);
  if (date) return JSON.stringify(date.replace(' ', 'T'));
  if (cell.type === 'n' && numeric.test(cell.raw) && Number.isFinite(Number(cell.raw))) return jsonNumber(cell.raw);
  return JSON.stringify(cell.raw);
}

function jsonFieldNames(header, left, columns) {
  if (!header) return undefined;
  const titles = header.map((cell) => (cell?.type === 's' ? cell.raw : cellText(cell)).trim());
  const unused = new Set(titles.filter(Boolean));
  const taken = new Set(unused);
  const nextSuffix = new Map();
  return titles.map((title, col) => {
    if (unused.delete(title)) return JSON.stringify(title);
    const base = title || columnName(columns?.[col] ?? left + col);
    let key = base;
    let suffix = nextSuffix.get(base) ?? 2;
    while (taken.has(key)) key = base + '_' + suffix++;
    taken.add(key);
    nextSuffix.set(base, suffix);
    return JSON.stringify(key);
  });
}

function orderWorksheetNumbers(left, right) {
  const order = Number(left) - Number(right);
  if (order || left === right) return order || 0;
  const a = left.trim();
  const b = right.trim();
  if (numeric.test(a) && numeric.test(b)) {
    try { return compareScalar(new LosslessNumber(jsonNumber(a)), new LosslessNumber(jsonNumber(b))); }
    catch { /* Keep the existing fallback beyond the numeric comparison bounds. */ }
  }
  return cellOrder.compare(left, right);
}

function orderCells(left, right, descending) {
  if (isEmpty(left) || isEmpty(right)) return Number(isEmpty(left)) - Number(isEmpty(right));
  const direction = descending ? -1 : 1;
  const leftNumber = left.type === 'n';
  const rightNumber = right.type === 'n';
  if (leftNumber !== rightNumber) return leftNumber ? -direction : direction;
  const order = leftNumber ? orderWorksheetNumbers(left.raw, right.raw) : cellOrder.compare(cellText(left), cellText(right));
  return direction * order;
}

function isHidden(ranges, index) {
  let from = 0;
  let until = ranges.length;
  while (from < until) {
    const middle = (from + until) >>> 1;
    const [first, last] = ranges[middle];
    if (index < first) until = middle;
    else if (index > last) from = middle + 1;
    else return true;
  }
  return false;
}

function numberThreshold(value) {
  const text = String(value ?? '').trim();
  const rounded = Number(text);
  if (!numeric.test(text) || !Number.isFinite(rounded)) return null;
  return { text, rounded, exact: new LosslessNumber(jsonNumber(text)) };
}

function compareThreshold(raw, threshold) {
  if (raw === threshold.text) return 0;
  const rounded = Number(raw);
  return rounded === threshold.rounded ? compareScalar(new LosslessNumber(jsonNumber(raw)), threshold.exact) : rounded - threshold.rounded;
}

function prepareFilter(filter, width, decimal) {
  const numericFilter = ['above', 'below', 'between'].includes(filter.kind);
  const threshold = numericFilter ? numberThreshold(filter.value) : null;
  const upper = filter.kind === 'between' ? numberThreshold(filter.upper) : null;
  if (!Number.isInteger(filter.col) || filter.col < 0 || filter.col >= width || numericFilter && !threshold ||
      filter.kind === 'between' && (!upper || compareThreshold(threshold.text, upper) > 0)) {
    throw worksheetIssue('sheet-filter', 'Choose a valid column and number for this filter.');
  }
  return { ...filter, test: worksheetMatchText(String(filter.value ?? '')), threshold, upper, decimal };
}

function matchCell(cell, { kind, test, threshold, upper, decimal }, excel) {
  if (kind === 'empty') return isEmpty(cell);
  if (threshold) {
    let raw = cell?.raw.trim() ?? '';
    if (raw && decimal && !numeric.test(raw)) raw = normalizeDecimalText(raw, decimal);
    if (!numeric.test(raw) || !Number.isFinite(Number(raw))) return false;
    const order = compareThreshold(raw, threshold);
    if (kind === 'between') return order >= 0 && compareThreshold(raw, upper) <= 0;
    return kind === 'above' ? order > 0 : order < 0;
  }
  const actual = worksheetMatchText(displayedCellText(cell, excel));
  switch (kind) {
    case 'equals': return actual === test;
    case 'not-equals': return actual !== test;
    case 'starts': return actual.startsWith(test);
    default: return actual.includes(test);
  }
}

const pdfNumeric = cell => Boolean(cell?.type === 'n' && cell.raw);

function pdfRowKey(row) {
  // Identical serials can render as different dates, times or ordinary numbers.
  return JSON.stringify(row.map(cell => [cellText(cell), pdfNumeric(cell)]));
}

function excelRowKey(row) {
  return JSON.stringify(row.map((cell) => {
    if (!cell) return null;
    // An unavailable formula cache is written as a bare worksheet cell.
    if (missingFormulaCache(cell)) return [];
    const type = worksheetCellType(cell);
    const { raw, dateSerial, numberKind, currency, calendarStyle } = cell;
    return dateSerial !== undefined || numberKind || calendarStyle ?
      [type, raw, dateSerial, numberKind, currency, calendarStyle] : [type, raw];
  }));
}

// An Excel format can hide a real value. Only discard it when the destination also hides it.
function* cleanRows(rows, { omitEmpty, distinct, keepHeader }, { serialize, headerIndex = 0, rowKey, valueText = cell => cell.raw }) {
  const seen = distinct ? new Set() : null;
  let index = 0;
  for (const row of rows) {
    const position = index++;
    const header = position === headerIndex && keepHeader;
    if (!header && omitEmpty && row.every((cell) => isEmpty(cell) || !valueText(cell).trim())) continue;
    const output = serialize ? serialize(row, position) : row;
    if (!header && seen) {
      const signature = serialize ? output : rowKey(row);
      if (seen.has(signature)) continue;
      seen.add(signature);
    }
    yield output;
  }
}

function encodingExamples(bytes) {
  const sample = encodingSample(bytes);
  const examples = {};
  for (const encoding of Object.keys(worksheetSourceEncodings)) {
    const text = new TextDecoder(encoding).decode(sample, { stream: sample.byteOffset + sample.length < bytes.byteOffset + bytes.length });
    const line = text.split(/[\r\n]/u).find(row => /[^\x00-\x7f]/u.test(row));
    if (!line) continue;
    const letters = Array.from(line);
    const start = Math.max(0, letters.findIndex(c => c.codePointAt(0) > 127) - 32);
    examples[encoding] = (start ? '…' : '') + letters.slice(start, start + 80).join('') +
      (letters.length > start + 80 ? '…' : '');
  }
  return examples;
}

function decodeDelimited(buffer, format, languages) {
  const bytes = new Uint8Array(buffer);
  const { encoding: primary, writeBom, fallback = [] } = worksheetDelimitedEncoding(bytes, format, bytes.byteLength, languages);
  for (const encoding of [primary, ...fallback]) {
    let text;
    try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      continue;
    }
    return { text, encoding, writeBom, examples: encoding === primary ? undefined : encodingExamples(bytes) };
  }
  throw worksheetIssue('workbook-source-encoding', 'The original file could not be decoded with this encoding.');
}

const utf16Encoding = (encoding) => encoding === 'utf-16le' || encoding === 'utf-16be';

function encodeDelimitedChunk(text, encoding) {
  if (!utf16Encoding(encoding)) return text;
  const littleEndian = encoding === 'utf-16le';
  const value = text.toWellFormed();
  const bytes = new DataView(new ArrayBuffer(value.length * 2));
  for (let index = 0; index < value.length; index++) bytes.setUint16(index * 2, value.charCodeAt(index), littleEndian);
  return bytes;
}

function readTextSheet(text, separator, progress) {
  const rows = new Map();
  let height = 0;
  let width = 0;
  let count = 0;
  const reader = delimitedReader(separator, (row, index) => {
    if (index >= maxRows) throw worksheetIssue('workbook-row-limit', 'The file exceeds Excel’s row limit.');
    const cells = [];
    for (let col = 0; col < row.length; col++) if (row[col] !== '') {
      if (++count > maxCells) throw worksheetIssue('workbook-cell-limit', 'The sheet exceeds 1.5 million populated cells.');
      cells[col] = stringCell(row[col]);
    }
    if (cells.length) rows.set(index, cells);
    width = Math.max(width, row.length);
    height = index + 1;
  }, maxRows, { stripBom: false });
  const phase = 'delimited-parse';
  progress?.({ phase, read: 0, total: text.length });
  for (let offset = 0; offset < text.length;) {
    const end = Math.min(text.length, offset + 262_144);
    if (reader.write(text.slice(offset, end)) < end - offset) throw worksheetIssue('workbook-row-limit', 'The file exceeds Excel’s row limit.');
    progress?.({ phase, read: end, total: text.length });
    offset = end;
  }
  reader.close();
  return { rows, height, width, regions: [], protectedSheet: false };
}

export class Workbook {
  static async open(file, progress, languages) {
    const format = await workbookFileFormat(file);
    if (file.size > maxInput) throw worksheetIssue('workbook-size', 'Choose a workbook or delimited file up to 96 MiB.');
    if (format === 'xls') throw worksheetIssue('workbook-legacy', 'Save this file as .xlsx in Excel first. FellowEra opens .xlsx, .csv and .tsv files.');
    if (!format) throw new Error('Choose an .xlsx, .csv or .tsv file.');
    progress?.({ phase: 'workbook' });
    let source;
    let separator;
    let textSheet;
    if (format === 'xlsx' || format === 'xlsm') source = await ExcelBook.open(file, { progress });
    else {
      const bytes = await readBlobBytes(file, progress && ((read, total) => progress({ phase: 'delimited-read', read, total })));
      progress?.({ phase: 'delimited-decode' });
      const { text, encoding, writeBom, examples } = decodeDelimited(bytes, format, languages);
      const layout = format === 'tsv' ? { separator: '\t', contentOffset: 0 } : worksheetCsvLayout(bytes, encoding, file.size, text);
      const { contentOffset } = layout;
      separator = layout.separator;
      try { textSheet = { ...readTextSheet(text.slice(contentOffset), separator, progress), encoding, writeBom, examples, preamble: text.slice(0, contentOffset) }; }
      catch (reason) {
        const error = reason instanceof DelimitedColumnLimitError ?
          worksheetIssue('workbook-column-limit', `The file exceeds the editing limit of ${maxColumns} columns.`) : reason;
        if (['workbook-row-limit', 'workbook-cell-limit', 'workbook-column-limit'].includes(error.issue)) {
          error.details = { previewSource: { encoding, separator, writeBom, contentOffset,
            ...(error.issue === 'workbook-column-limit' && { wide: true }) } };
        }
        throw error;
      }
    }
    const book = new Workbook(file, format, source, separator, textSheet);
    const fallback = Math.max(book.sheets.findIndex((sheet) => !sheet.hidden), 0);
    const initial = source?.activeWorksheet ?? fallback;
    const info = await book.select({ index: initial }, progress).catch((error) => {
      if (initial === fallback || error?.name === 'AbortError') throw error;
      return book.select({ index: fallback }, progress);
    });
    return { book, info };
  }

  constructor(file, format, source, separator, textSheet) {
    Object.assign(this, { file, format, source, separator, textSheet, sheets: source?.sheets ?? [{ name: fileStem(file.name) }],
      index: -1, current: null, edits: new Map(), undoStack: [], redoStack: [], revision: 0, cursor: 0, saved: 0, serial: 0, view: {}, indexRows: null });
  }

  async select({ index }, progress) {
    if (this.index !== index) {
      if (!this.sheets[index]) throw worksheetIssue('sheet-missing', 'Choose an existing worksheet.');
      const next = this.textSheet ?? await (progress ? this.source.load(index, progress) : this.source.load(index));
      this.index = index;
      this.current = next;
      this.mergeAnchors = new Set(next.grid?.merges.filter((range) => range.right > range.left)
        .map((range) => keyOf(range.top, range.left)));
      this.formulaRegions = next.regions.filter(({ calculated }) => calculated);
      this.hasFormulaCells = Boolean(this.formulaRegions.length);
      if (!this.hasFormulaCells && this.source) for (const row of next.rows.values()) {
        if (row.some((cell) => cell?.formula !== undefined)) { this.hasFormulaCells = true; break; }
      }
      const header = this.textSheet && inferDelimitedHeader(this.textSheet);
      this.rebuild(header ? { header: true } : {});
    }
    return this.info();
  }

  info() {
    const extent = this.extent();
    return {
      mode: 'workbook', format: this.format, size: this.file.size, name: this.file.name, total: this.sheets.length,
      textEncoding: this.textSheet?.encoding, ...(this.textSheet?.examples && { encodingExamples: this.textSheet.examples }),
      sheets: this.sheets.map(({ name, hidden }) => ({ name, hidden })), index: this.index, skipped: this.source?.skipped ?? 0,
      protectedSheet: this.current.protectedSheet, ...extent, visible: this.indexRows?.length ?? extent.height,
      readOnly: this.format === 'xlsm' || Boolean(this.source?.restricted),
      formulasStale: this.formulasStale && this.hasFormulaCells, missingFormulaCell: this.current.missingFormulaCell,
      header: this.headerRow !== null, headerRow: this.headerRow,
      headerPosition: this.headerRow === null ? undefined : this.indexRows?.indexOf(this.headerRow) ?? this.headerRow,
      grid: this.current.grid, ...this.measureColumns(extent),
      revision: this.revision, dataRevision: this.cursor, dirty: this.cursor !== this.saved,
      canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0,
    };
  }

  measureColumns({ height, width }) {
    const key = this.index + ':' + this.cursor;
    if (this.measuredColumns?.key === key) return this.measuredColumns.layout;
    const columnUnits = Array(Math.min(width, sampledColumns)).fill(0);
    const missingResults = Array(columnUnits.length).fill(false);
    for (let row = 0; row < Math.min(height, sampledRows); row++) {
      for (let col = 0; col < columnUnits.length; col++) {
        const cell = this.get(row, col);
        if (cell && missingFormulaCache(cell)) missingResults[col] = true;
        if (!this.mergeAnchors.has(keyOf(row, col))) columnUnits[col] = Math.max(columnUnits[col], gridWidthUnits(gridText(cell, this.source)));
      }
    }
    const layout = { columnUnits, columnMissingResults: missingResults };
    this.measuredColumns = { key, layout };
    return layout;
  }

  extent(minimumHeight = 1) {
    let { height, width } = this.current;
    for (const [key, value] of this.edits.get(this.index) ?? []) if (value) {
      const { row, col } = spot(key);
      height = Math.max(height, row + 1);
      width = Math.max(width, col + 1);
    }
    return { height: Math.max(minimumHeight, height), width: Math.max(1, width) };
  }

  base(row, col) { return this.current.rows.get(row)?.[col] ?? null; }

  get formulasStale() { return Boolean(this.source && this.edits.size); }

  get(row, col) {
    const changes = this.edits.get(this.index);
    const key = keyOf(row, col);
    const cell = changes?.has(key) ? changes.get(key) : this.base(row, col);
    if (!cell || !this.formulasStale || !this.hasFormulaCells ||
        cell.formula === undefined && !this.formulaRegions.some((area) => containsCell(area, row, col))) return cell;
    return { ...cell, raw: '', display: '', staleResult: true, [emptyFormulaCache]: false, [emptyLiteralString]: false };
  }

  readonly(row, col) {
    const cell = this.base(row, col);
    return this.current.protectedSheet || cell?.locked || cell?.formula !== undefined || lockedRegion(this.current.regions, row, col);
  }

  value({ row, col }) {
    const cell = this.get(row, col);
    return { cell, text: cellText(cell), locked: Boolean(this.readonly(row, col)),
      ...(worksheetCellType(cell) === 'd' && { isoDate: true }), ...(cell?.staleResult && { staleResult: true }) };
  }

  rebuild(view, progress) {
    const { height, width } = this.extent();
    const { sort, filter, filters } = view;
    const pendingHeader = view.headerRow === undefined ? (view.header ? 0 : null) : view.headerRow;
    const hidden = this.current.grid?.hiddenRows ?? [];
    const header = Number.isInteger(pendingHeader) && pendingHeader >= 0 && pendingHeader < height && !isHidden(hidden, pendingHeader) ? pendingHeader : null;
    const decimal = this.textSheet ? view.decimal : undefined;
    const conditions = (Array.isArray(filters) ? filters : filter ? [filter] : []).map((entry) => prepareFilter(entry, width, decimal));
    if (sort && (!Number.isInteger(sort.col) || sort.col < 0 || sort.col >= width)) throw new Error('Sort a column in this worksheet.');
    this.headerRow = header;
    this.view = view;
    if (!conditions.length && !sort && !hidden.length) { this.indexRows = null; return; }
    const leading = [];
    const order = [];
    const first = header === null ? 0 : header + 1;
    for (let row = 0; row < first; row++) if (!isHidden(hidden, row)) leading.push(row);
    progress?.({ phase: 'worksheet-filter', read: 0, total: height - first });
    for (let row = first; row < height; row++) {
      if (!isHidden(hidden, row) && conditions.every((condition) => matchCell(this.get(row, condition.col), condition, this.source))) order.push(row);
      if ((row - first + 1) % 2048 === 0) progress?.({ phase: 'worksheet-filter', read: row - first + 1, total: height - first });
    }
    if (sort) {
      progress?.({ phase: 'worksheet-sort' });
      order.sort((a, b) => orderCells(this.get(a, sort.col), this.get(b, sort.col), sort.desc));
    }
    this.indexRows = leading.length ? leading.concat(order) : order;
  }

  query(view, progress) { this.rebuild(view, progress); this.revision++; return this.info(); }

  gridValue(row, col, context) {
    const cell = this.get(row, col);
    const metadata = this.current.gridCell?.(row, col, cell, context);
    if (!cell && !metadata) return null;
    const original = cellText(cell);
    const value = gridText(cell, this.source);
    return { value: value.slice(0, 500), type: cell?.type, formula: cell?.formula !== undefined,
      ...(original !== value && { original: original.slice(0, 500) }),
      ...(cell?.staleResult ? { staleResult: true } : cell && missingFormulaCache(cell) && { missingResult: true }),
      ...(this.readonly(row, col) && { locked: true }), ...metadata };
  }

  // Inspect the full physical print/table selection even when only a few rows are shown.
  formulaWarning({ top, bottom, left, right }) {
    if (this.current.missingFormulaCell && !this.formulasStale) {
      for (let row = top; row <= bottom; row++) {
        for (let col = left; col <= right; col++) {
          const cell = this.base(row, col);
          if (cell && missingFormulaCache(cell)) return { missingFormulaCell: address(row, col) };
        }
      }
    }
    return {};
  }

  window({ offset, count, left, columns, columnIndices, anchors, physical = false, printRows }) {
    const { height, width } = this.extent();
    const order = physical ? null : this.indexRows;
    const total = order?.length ?? height;
    const rows = [];
    const appearance = { key: this.cursor + ':' + this.formulasStale, get: (row, col) => this.get(row, col), edits: this.edits.get(this.index) };
    const picked = Array.isArray(columnIndices) ? columnIndices.slice(0, worksheetWindowColumns) :
      Array.from({ length: Math.max(0, Math.min(width - left, columns, worksheetWindowColumns)) }, (_, index) => left + index);
    if (picked.some((col, index) => !Number.isInteger(col) || col < 0 || col >= width || index > 0 && col <= picked[index - 1])) {
      throw worksheetIssue('sheet-range-extent', 'Choose worksheet columns in physical order.');
    }
    for (let i = offset; i < Math.min(total, offset + Math.min(128, count)); i++) {
      const row = order ? order[i] : i;
      rows.push({ row, cells: picked.map((col) => this.gridValue(row, col, appearance)) });
    }
    const extra = Array.isArray(anchors) ? anchors.slice(0, 96).filter(({ row, col }) => this.validCell(row, col) && row < height && col < width)
      .map(({ row, col }) => ({ row, col, cell: this.gridValue(row, col, appearance) })) : undefined;
    const warning = physical && printRows && printRows <= worksheetPdfLimits.rows && columns <= worksheetPdfLimits.columns &&
      this.formulaWarning({ top: offset, bottom: offset + printRows - 1, left, right: left + columns - 1 });
    return { rows, offset, left, ...warning, ...(extra && { anchors: extra }) };
  }

  stats({ range, sheet, dataRevision }) {
    if (sheet !== undefined && sheet !== this.index || dataRevision !== undefined && dataRevision !== this.cursor) {
      throw worksheetIssue('sheet-range-extent', 'The selected worksheet range changed.');
    }
    const result = worksheetStats({ range: this.dataBounds(range), get: (row, col) => this.get(row, col), textSource: !this.source });
    if (!result) throw worksheetIssue('sheet-range-extent', 'Choose a smaller selection to summarize.');
    return result;
  }

  readTable({ range: input, detailed = false, header = true, sheet, dataRevision, calendar = false }) {
    if (sheet !== undefined && sheet !== this.index || dataRevision !== undefined && dataRevision !== this.cursor) {
      throw new Error('The worksheet changed. Read the current range again.');
    }
    const range = readRange(input);
    const { height, width } = this.extent();
    if (range.bottom >= height || range.right >= width) throw worksheetIssue('sheet-range-extent', 'Choose a range within the worksheet.');
    const requiresHeader = !detailed || header;
    if (requiresHeader && range.bottom === range.top || range.bottom - range.top > 120 || range.right - range.left >= 128) {
      if (!requiresHeader) throw new Error('Choose up to 121 rows and 128 columns.');
      throw new Error('Choose a header and up to 120 data rows and 128 columns.');
    }
    const formulaRegions = detailed ? this.formulaRegions.filter(({ top, bottom, left, right }) =>
      top <= range.bottom && bottom >= range.top && left <= range.right && right >= range.left) : [];
    const rows = [];
    let characters = 0;
    for (let row = range.top; row <= range.bottom; row++) {
      const cells = [];
      for (let col = range.left; col <= range.right; col++) {
        const cell = this.get(row, col);
        const text = cellText(cell);
        const raw = cell?.type === 'n' && cell.raw !== text ? cell.raw : undefined;
        // A cell calculated by an array or data table can have a cache and no local formula text.
        const details = detailed && cell ? { raw: cell.raw,
          formula: cell.formula ?? (formulaRegions.some((area) => containsCell(area, row, col)) ? '' : null) } : null;
        const date = calendar ? worksheetCalendar(cell, this.source?.date1904) : undefined;
        characters += text.length + (details ? details.raw.length + (details.formula?.length ?? 0) : raw?.length ?? 0) + (date?.length ?? 0);
        if (characters > 3_000_000) throw new Error('The range exceeds three million characters.');
        cells.push(cell ? { text, type: cell.type, issue: cell.type === 'e' || missingFormulaCache(cell),
          ...(details ?? (raw !== undefined ? { raw } : null)), ...(date !== undefined && { calendar: date }) } : null);
      }
      rows.push({ row, cells });
    }
    const projected = { left: range.left, rows, ...this.formulaWarning(range) };
    return detailed ? { ...projected, sheet: { index: this.index, name: this.sheets[this.index].name },
      dataRevision: this.cursor, file: this.file } : projected;
  }

  locate({ row, col }) {
    if (Number.isInteger(col) && isHidden(this.current.grid?.hiddenColumns ?? [], col)) return { position: -1 };
    return { position: this.indexRows ? this.indexRows.indexOf(row) : row };
  }

  find({ query }, progress) {
    const needle = worksheetMatchText(query.trim());
    if (!needle) return { total: 0, matches: [] };
    const candidates = new Set(this.current.rows.keys());
    const extra = this.edits.get(this.index) ?? new Map();
    const editedRows = new Map();
    for (const key of extra.keys()) {
      const { row, col } = spot(key);
      candidates.add(row);
      if (!editedRows.has(row)) editedRows.set(row, new Set());
      editedRows.get(row).add(col);
    }
    // A temporary filter can be cleared to reveal a hit. Authored hidden
    // tracks and covered merge slots can never be selected by Find.
    const { hiddenRows, hiddenColumns, merges } = this.current.grid ?? {};
    const findMerges = merges?.length ? gridMergeIndex(merges) : null;
    const sorted = [...candidates].sort((a, b) => a - b);
    const matches = [];
    let total = 0;
    progress?.({ phase: 'worksheet-find', read: 0, total: sorted.length });
    for (const [index, row] of sorted.entries()) {
      if ((index + 1) % 1024 === 0) progress?.({ phase: 'worksheet-find', read: index + 1, total: sorted.length });
      if (hiddenRows?.length && isHidden(hiddenRows, row)) continue;
      let rowMerges;
      const columns = new Set(editedRows.get(row));
      for (const col of Object.keys(this.current.rows.get(row) ?? [])) columns.add(Number(col));
      for (const col of [...columns].sort((a, b) => a - b)) {
        if (hiddenColumns?.length && isHidden(hiddenColumns, col)) continue;
        const cell = this.get(row, col);
        const value = cellText(cell);
        const displayed = displayedCellText(cell, this.source);
        const visibleMatch = worksheetMatchText(displayed).includes(needle);
        if (visibleMatch || (displayed !== value && worksheetMatchText(value).includes(needle)) ||
            (cell?.formula && worksheetMatchText(cell.formula).includes(needle))) {
          if (findMerges) {
            rowMerges ??= [...findMerges([{ row }])];
            if (lockedRegion(rowMerges, row, col)) continue;
          }
          if (matches.length < 500) {
            const text = visibleMatch ? displayed : value;
            matches.push({ row, col, text: text.length > 140 ? text.slice(0, graphemeClipper()(text, 140, 'left')) : text });
          }
          total++;
        }
      }
    }
    return { total, matches };
  }

  validCell(row, col) {
    return Number.isInteger(row) && row >= 0 && row < maxRows && Number.isInteger(col) && col >= 0 && col < maxColumns;
  }

  checkEdit(row, col) {
    if (this.source?.restricted) throw worksheetIssue('workbook-protected', 'This workbook is protected.');
    if (!this.validCell(row, col)) throw worksheetIssue('sheet-paste-extent', 'The edit is outside the worksheet limits.');
    if (this.readonly(row, col)) throw new Error('Cell ' + address(row, col) + ' contains a formula, a protected value or a merged cell.');
    const { height, width } = this.extent();
    if (this.source && (row >= height || col >= width)) throw worksheetIssue('sheet-paste-extent', 'In an Excel workbook, paste within the existing worksheet bounds.');
  }

  editedValue(row, col, text, type = 's', decimal = '.') {
    const current = this.source ? this.get(row, col) : null;
    if (worksheetCellType(current) === 'd' && (type === 'auto' || type === 'd') && current.raw === text) return current;
    // A type change must affect the next paste or quick edit just as it would after reopening.
    const value = this.source && type === 'auto' ? pastedWorkbookCell(text, current, decimal, this.source.date1904) :
      editedCell(text, this.source ? type : 's', decimal, worksheetCellTextLimit(this.format, text));
    if (this.source && value) this.source.formatEditedCell(value, this.current, row, col);
    return value;
  }

  checkedEdit({ row, col, text, type, sheet, expected, locale }) {
    if (sheet !== undefined && sheet !== this.index) throw new Error('Open the source worksheet again before applying this change.');
    this.checkEdit(row, col);
    const before = this.get(row, col);
    if (expected !== undefined && (before?.raw !== expected?.raw || before?.type !== expected?.type)) {
      throw new Error('This cell changed. Read the current source cell before previewing or applying a change.');
    }
    return { row, col, value: this.editedValue(row, col, text, type, worksheetDecimal(locale)) };
  }

  previewEdit(input) {
    const { row, col, value } = this.checkedEdit(input);
    return { before: cellText(this.get(row, col)), after: cellText(value) };
  }

  edit(input) {
    return this.commit([this.checkedEdit(input)]);
  }

  paste({ row, col, text, textOnly = false, locale }) {
    if (text.length > 1_000_000) throw worksheetIssue('sheet-paste-size', 'Paste a smaller cell range.');
    const changes = [];
    const decimal = worksheetDecimal(locale);
    readDelimited(text, '\t', (values, offset) => {
      for (let column = 0; column < values.length; column++) {
        if (changes.length >= batchLimit) throw worksheetIssue('sheet-paste-size', 'Paste up to 10,000 cells per edit.');
        const r = row + offset;
        const c = col + column;
        this.checkEdit(r, c);
        const value = this.editedValue(r, c, values[column], textOnly ? 's' : 'auto', decimal);
        changes.push({ row: r, col: c, value });
      }
    });
    return this.commit(changes);
  }

  replace({ find, replacement, col }) {
    if (this.source?.restricted) throw worksheetIssue('workbook-protected', 'This workbook is protected.');
    if (!find || find === replacement) return { count: 0, info: this.info() };
    const targets = [];
    const limit = worksheetCellTextLimit(this.format);
    const growth = replacement.length - find.length;
    const bytesPerUnit = utf16Encoding(this.textSheet?.encoding) ? 2 : 1;
    let minimumBytes = 0;
    const { height } = this.extent();
    const hidden = col === null ? this.current.grid?.hiddenColumns : null;
    const edited = new Map();
    if (col === null) for (const key of this.edits.get(this.index)?.keys() ?? []) {
      const { row, col } = spot(key);
      if (!edited.has(row)) edited.set(row, []);
      edited.get(row).push(col);
    }
    for (const row of this.indexRows ?? Array.from({ length: height }, (_, i) => i)) {
      if (this.headerRow !== null && row <= this.headerRow) continue;
      const candidates = col === null ? new Set([...Object.keys(this.current.rows.get(row) ?? []).map(Number), ...(edited.get(row) ?? [])]) : [col];
      for (const column of candidates) {
        if (hidden?.length && isHidden(hidden, column)) continue;
        const cell = this.get(row, column);
        if (worksheetCellType(cell) !== 's') continue;
        const length = replacedCellLength(cell.raw, find, growth, limit);
        if (length === null || this.readonly(row, column)) continue;
        if (targets.length >= batchLimit) throw new Error('Narrow the filter before replacing more than 10,000 cells.');
        if (length > limit) throw worksheetCellTextIssue(limit);
        // The changed fields alone must fit the existing delimited copy byte budget.
        minimumBytes += length * bytesPerUnit;
        if (this.textSheet && minimumBytes > maxExport) throw new Error('The replacement exceeds 160 MiB. Narrow the filter before replacing again.');
        targets.push({ row, col: column, raw: cell.raw });
      }
    }
    const changes = targets.map(({ row, col, raw }) => ({ row, col, value: this.editedValue(row, col, raw.replaceAll(find, () => replacement)) }));
    return { count: changes.length, info: this.commit(changes) };
  }

  commit(changes) {
    if (this.source?.restricted) throw worksheetIssue('workbook-protected', 'This workbook is protected.');
    const equal = (a, b) => worksheetCellType(a) === worksheetCellType(b) && a?.raw === b?.raw;
    const significant = changes.flatMap(({ row, col, value }) => {
      const before = this.get(row, col);
      const base = this.base(row, col);
      return equal(before, value) ? [] : [{ key: keyOf(row, col), base, before, after: equal(base, value) ? base : value }];
    });
    if (!significant.length) return this.info();
    const patch = { index: this.index, cells: significant, before: this.cursor, after: ++this.serial };
    this.apply(patch, 'after');
    this.undoStack = [...this.undoStack.slice(-29), patch];
    this.redoStack = [];
    return this.info();
  }

  apply(transaction, direction) {
    const previouslyStale = this.formulasStale;
    const edits = this.edits.get(transaction.index) ?? new Map();
    for (const cell of transaction.cells) {
      const value = cell[direction];
      if (value === cell.base) edits.delete(cell.key);
      else edits.set(cell.key, value);
    }
    if (edits.size) this.edits.set(transaction.index, edits);
    else this.edits.delete(transaction.index);
    this.cursor = transaction[direction];
    this.revision++;
    if (transaction.index === this.index || previouslyStale !== this.formulasStale) {
      const width = this.extent().width;
      this.rebuild({ ...this.view, filter: this.view.filter?.col < width ? this.view.filter : null,
        filters: this.view.filters?.filter(({ col }) => col < width),
        sort: this.view.sort?.col < width ? this.view.sort : null });
    }
  }

  moveHistory(reverse) {
    const from = reverse ? this.redoStack : this.undoStack;
    const to = reverse ? this.undoStack : this.redoStack;
    const entry = from.pop();
    if (!entry) return this.info();
    this.apply(entry, reverse ? 'after' : 'before');
    to.push(entry);
    return { ...this.info(), historyChange: { action: reverse ? 'redo' : 'undo', sheetIndex: entry.index } };
  }

  markSaved({ revision }) {
    if (revision === this.revision) this.saved = this.cursor;
    return this.info();
  }

  *records(area, rows, columns, merges = null, date1904) {
    const width = columns?.length ?? area.right - area.left + 1;
    for (const row of rows) {
      if (row < area.top || row > area.bottom) continue;
      const values = [];
      for (let index = 0; index < width; index++) {
        const col = columns?.[index] ?? area.left + index;
        let cell = this.get(row, col);
        if (date1904 !== undefined && cell?.calendarStyle && !worksheetCalendar(cell, date1904, true)) {
          cell = { ...cell, calendarStyle: undefined };
        }
        values.push(cell && merges?.length && lockedRegion(merges, row, col) ? null : cell);
      }
      yield values;
    }
  }

  *sparseDelimitedRows(area, viewRows, separator, { quoteDelimiters, ...copyOptions }, projection, headerAt = -1) {
    const width = projection?.columns.length ?? area.right - area.left + 1;
    const editedRows = new Map();
    for (const [key, cell] of this.edits.get(this.index) ?? []) {
      const { row, col } = spot(key);
      if (!containsCell(area, row, col)) continue;
      if (!editedRows.has(row)) editedRows.set(row, {});
      editedRows.get(row)[col] = cell;
    }
    const options = quoteDelimiters ? csvQuoting : undefined;
    const staleFormulas = this.formulasStale && this.hasFormulaCells;
    const count = viewRows?.length ?? area.bottom - area.top + 1;
    for (let index = 0; index < count; index++) {
      const row = viewRows?.[index] ?? area.top + index;
      if (index === headerAt) {
        // Resolve the header across visible columns without expanding the data rows.
        const labels = this.records(area, [row], projection?.columns).next().value;
        yield delimitedRow(labels, separator, quoteDelimiters, copyOptions, true);
        continue;
      }
      const source = this.current.rows.get(row);
      const changes = editedRows.get(row);
      const cells = changes ? { ...source, ...changes } : source;
      const fields = [];
      let next = 0;
      for (const [key, stored] of Object.entries(cells ?? {})) {
        const column = Number(key);
        if (column > area.right) break;
        const position = projection?.positions[column] ?? column - area.left;
        if (!stored || position < 0) continue;
        // Empty columns become delimiter runs within the encoded record.
        if (position > next) fields.push(separator.repeat(position - next - 1));
        const cell = staleFormulas ? this.get(row, column) : stored;
        fields.push(delimitedField(cell, separator, options, copyOptions));
        next = position + 1;
      }
      if (next < width) fields.push(separator.repeat(width - next - 1));
      yield delimitedRecord(fields, separator);
    }
  }

  dataBounds(range) {
    // An explicit range can include the editable first cell of an empty sheet.
    const { height, width } = this.extent(range ? 1 : 0);
    const area = range ? readRange(range) : { top: 0, left: 0, bottom: height - 1, right: width - 1 };
    if (area.bottom >= height || area.right >= width) throw worksheetIssue('sheet-range-extent', 'Choose a range inside this worksheet.');
    return area;
  }

  exportScope(scope, range) {
    const area = this.dataBounds(scope === 'range' ? range : '');
    const width = area.right - area.left + 1;
    const rangeCount = area.bottom - area.top + 1;
    const viewRows = scope === 'view' && rangeCount > 0 ? this.indexRows : null;
    const count = viewRows?.length ?? rangeCount;
    const hidden = scope === 'view' ? this.current.grid?.hiddenColumns : null;
    const projection = width > 0 && hidden?.length ? worksheetColumnProjection(width, hidden) : undefined;
    return { area, width: projection?.columns.length ?? width, viewRows, count, projection };
  }

  exportHeaderIndex(header, area, viewRows, selectedScope) {
    if (!header) return -1;
    if (selectedScope === 'range' || selectedScope && this.headerRow === null) return 0;
    const row = this.headerRow ?? 0;
    if (viewRows) return viewRows.indexOf(row);
    return row >= area.top && row <= area.bottom ? row - area.top : -1;
  }

  previewColumnTypes({ scope, range, header, decimal, revision, suggestDecimal = false }) {
    if (this.format !== 'csv' || revision !== this.revision) throw new Error('The worksheet changed. Read the current range again.');
    const { area, width, viewRows, count } = this.exportScope(scope, range);
    if (count * width > maxExportRangeCells) {
      throw worksheetIssue('sheet-column-type-range', 'Choose a smaller range or filter to export up to 2.5 million cells.');
    }
    const headerAt = this.exportHeaderIndex(header, area, viewRows, scope);
    const skip = Math.max(0, headerAt);
    const rowAt = index => viewRows?.[index + skip] ?? area.top + index + skip;
    return inferredCsvColumns({ area, count: count - skip, hasHeader: headerAt >= 0, sourceHasHeader: header || this.headerRow !== null,
      headerRow: headerAt >= 0 ? rowAt(0) : this.headerRow ?? 0, decimal, suggestDecimal, rowAt, get: (row, col) => this.get(row, col) });
  }

  previewNumbers({ scope, range, header, firstRowHeader = false, numberColumns, decimal }) {
    const { area, viewRows, count } = this.exportScope(scope, range);
    const columns = numberColumns.filter((col) => col >= area.left && col <= area.right);
    const examples = [];
    const start = this.exportHeaderIndex(header, area, viewRows, firstRowHeader ? scope : undefined) + 1;
    for (let i = start; i < Math.min(count, start + 5) && examples.length < 10; i++) {
      const row = viewRows?.[i] ?? area.top + i;
      for (const col of columns) {
        const cell = this.get(row, col);
        if (!cell || !cell.raw || cell.type !== 's') continue;
        const next = asNumber(cell, decimal);
        examples.push({ address: address(row, col), text: cell.raw.slice(0, 80), number: next.type === 'n' ? next.raw : null });
        if (examples.length === 10) break;
      }
    }
    return examples;
  }

  async convert({ format, scope, range, header, firstRowHeader = false, numberColumns = [], columnTypes, decimal, clean = {}, displayValues = true,
    openInReader = false, copyToClipboard = false, clipboardDraft }, progress) {
    const { area, width, viewRows, count, projection } = this.exportScope(scope, range);
    if (projection && !width) throw worksheetIssue('sheet-view-no-columns', 'No columns are visible. Choose a different export scope.');
    const columns = projection?.columns;
    const { columns: maxPdfColumns, rows: maxPdfRows, cells: maxPdfCells, characters } = worksheetPdfLimits;
    if (format === 'pdf' && (width > maxPdfColumns || count > maxPdfRows || count * width > maxPdfCells)) {
      throw worksheetIssue('sheet-pdf-extent', `Choose up to ${maxPdfRows} rows, ${maxPdfColumns} columns and ${maxPdfCells} cells for PDF export.`);
    }
    const csv = format === 'csv';
    const delimited = csv || format === 'tsv';
    const overCellBudget = count * width > maxExportRangeCells;
    const sparseDelimited = overCellBudget && delimited && !copyToClipboard && !openInReader && !clean.omitEmpty && !clean.distinct;
    if (overCellBudget && !sparseDelimited) throw new Error('Choose a smaller range or filter to export up to 2.5 million cells.');
    const exportSizeMessage = 'The export exceeds 160 MiB. Choose fewer rows or columns.';
    // The UTF-8 BOM, delimiters and CRLF alone may exceed the export budget.
    if (sparseDelimited && count * (width + 1) + 3 > maxExport) throw worksheetIssue('sheet-export-size', exportSizeMessage);
    const indices = sparseDelimited ? [] : viewRows ?? Array.from({ length: count }, (_, i) => area.top + i);
    const wantsLabels = header && (format === 'json' || format === 'jsonl');
    const selectedHeaderScope = firstRowHeader || wantsLabels || format === 'xlsx' && columnTypes ? scope : undefined;
    const headerAt = this.exportHeaderIndex(header, area, viewRows, selectedHeaderScope);
    const firstHeader = header ? Math.max(0, headerAt) : -1;
    const separator = csv ? ',' : '\t';
    // A single TSV column has no separating tabs to distinguish it from CSV on paste.
    const quoteDelimiters = csv || (format === 'tsv' && copyToClipboard && width === 1);
    const copyOptions = { rawValues: !displayValues, excel: Boolean(this.source) };
    if (delimited && !copyToClipboard && !openInReader && !this.source) {
      const textDecimal = this.view.decimal ?? decimal;
      copyOptions.preserveSignedNumber = (text) => spreadsheetNumberLiteral(text, textDecimal) !== null;
    }
    const headingIndex = copyToClipboard || openInReader ? -1 : headerAt;
    const name = worksheetExportName(this.file.name, this.sheets[this.index].name, format, !this.source);
    // A keyboard copy can see the active inline editor without committing it.
    const draft = copyToClipboard && format === 'tsv' && scope === 'range' && clipboardDraft?.sheet === this.index &&
      clipboardDraft.dataRevision === this.cursor && containsCell(area, clipboardDraft.row, clipboardDraft.col) ? clipboardDraft : null;
    const tracked = function* (rows) {
      let scanned = 0;
      progress?.({ scanned, total: count, phase: 'worksheet-export-rows' });
      for (const row of rows) {
        if (draft && indices[scanned] === draft.row) row[draft.col - area.left] = stringCell(draft.text);
        yield row;
        if (++scanned % 256 === 0) progress?.({ scanned, total: count, phase: 'worksheet-export-rows' });
      }
      progress?.({ phase: 'worksheet-export-file' });
    };
    if (format === 'pdf') {
      const merges = this.current.regions.filter(({ entire, top, bottom, left, right }) => !entire &&
        top <= area.bottom && bottom >= area.top && left <= area.right && right >= area.left);
      let headerCells;
      let position = 0;
      function* flagged(rows) {
        for (const row of rows) {
          if (position++ === firstHeader) headerCells = row;
          yield row;
        }
      }
      const cells = [...cleanRows(tracked(flagged(this.records(area, indices, columns, merges))),
        header ? { ...clean, keepHeader: true } : clean, { headerIndex: Math.max(0, firstHeader), rowKey: pdfRowKey, valueText: cellText })];
      const rows = cells.map((row) => row.map(cellText));
      if (!rows.length || rows.some((row) => row.some((value) => value.length > characters))) {
        throw worksheetIssue('sheet-pdf-content-limit', `Choose a nonempty range with up to ${characters} characters per cell for PDF export.`);
      }
      const headerIndex = cells.indexOf(headerCells);
      return { name, rows, header: headerIndex === 0, ...(headerIndex >= 0 && { headerIndex }),
        numeric: cells.map((row) => row.map(pdfNumeric)) };
    }
    if (format === 'xlsx') {
      const skip = headerAt + 1;
      const date1904 = this.source?.date1904;
      let rows = tracked(this.records(area, indices, columns, null, date1904));
      let dateColumns;
      if (columnTypes) {
        const inferred = this.previewColumnTypes({ revision: columnTypes.revision, scope, range, header, decimal });
        const textColumns = new Set(columnTypes.textColumns);
        const types = new Map(inferred.filter(({ col }) => !textColumns.has(col)).map((specification) => [specification.col, specification]));
        dateColumns = [...types.values()].filter(({ type }) => type === 'd').map(({ col }) => col - area.left);
        rows = typedCsvRows(rows, types, area.left, skip, decimal);
      } else if (!this.source && numberColumns.length) {
        rows = numberedRows(rows, numberColumns, area.left, skip, decimal);
      }
      rows = cleanRows(rows, clean, { headerIndex: Math.max(0, headerAt), rowKey: excelRowKey });
      return makeExcel({ name, rows, width, dateColumns, wrapMultiline: !this.source, date1904,
        preserveProjectedRows: true, preserveFormulaCacheBlanks: Boolean(this.source) });
    }
    const labels = wantsLabels && indices.length ?
      jsonFieldNames(this.records(area, [indices[firstHeader]], columns).next().value, area.left, columns) : undefined;
    const dataRows = wantsLabels ? indices.slice(firstHeader + 1) : indices;
    // Deduplicate the actual tokens, without rounding large numbers through JSON.parse.
    const jsonCell = (cell) => asJson(cell, this.source?.date1904);
    const serialize = delimited ? (row, i) => delimitedRow(row, separator, quoteDelimiters, copyOptions, i === headingIndex)
      : labels ? row => '{' + row.map((cell, i) => labels[i] + ':' + jsonCell(cell)).join(',') + '}'
        : row => '[' + row.map(jsonCell).join(',') + ']';
    const records = sparseDelimited ? tracked(this.sparseDelimitedRows(area, viewRows, separator, { quoteDelimiters, ...copyOptions }, projection, headingIndex)) :
      cleanRows(tracked(this.records(area, dataRows, columns)), wantsLabels ? { ...clean, keepHeader: false } : clean,
        { serialize, headerIndex: Math.max(0, headerAt), valueText: delimited ? cell => delimitedText(cell, copyOptions) : undefined });
    const lines = format === 'jsonl';
    const types = { csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json', jsonl: 'application/x-ndjson' };
    if (!types[format]) throw new Error('Choose a supported export format.');
    const parts = [];
    let chunk = delimited ? '\uFEFF' : lines ? '' : '[';
    let written = 0;
    let bytes = 0;
    const emit = () => {
      const part = new Blob([chunk]);
      bytes += part.size;
      if (openInReader && format === 'json' && bytes > limits.jsonBytes) {
        throw worksheetIssue('sheet-json-open-size', 'This JSON copy exceeds the reader opening limit.', { limit: limits.jsonBytes });
      }
      if (bytes > maxExport) throw worksheetIssue('sheet-export-size', exportSizeMessage);
      parts.push(part);
      chunk = '';
    };
    for (const record of records) {
      if (delimited) chunk += record;
      else {
        // The JSONL reader counts the terminating LF. Only large records need to be encoded for this check.
        if (openInReader && lines && record.length * 3 >= limits.lineBytes &&
            (record.length >= limits.lineBytes || byteLength(record) >= limits.lineBytes)) {
          throw worksheetIssue('sheet-jsonl-open-line-size', 'A JSONL line exceeds the 8 MiB parsing limit. Choose a smaller range or JSON.');
        }
        chunk += lines ? record + '\n' : (written ? ',\n' : '\n') + record;
      }
      if (chunk.length >= 262_144) emit();
      written++;
    }
    if (!lines && !delimited) chunk += written ? '\n]\n' : ']\n';
    emit();
    return { name, blob: new Blob(parts, { type: types[format] }), written };
  }

  async utf8Copy({ encoding }) {
    if (!Object.hasOwn(worksheetSourceEncodings, this.textSheet?.encoding) || !Object.hasOwn(worksheetSourceEncodings, encoding)) {
      throw new Error('Choose a supported encoding for the original delimited file.');
    }
    const parts = ['\uFEFF'];
    let bytes = 3;
    const decoded = this.file.stream().pipeThrough(new TextDecoderStream(encoding, { fatal: true }));
    try {
      for await (const text of decoded) {
        const part = new Blob([text]);
        bytes += part.size;
        if (bytes > maxInput) throw worksheetIssue('workbook-source-copy-size', 'The UTF-8 copy exceeds the opening limit.');
        parts.push(part);
      }
    } catch (error) {
      if (error instanceof TypeError) {
        throw worksheetIssue('workbook-source-encoding', 'The original file could not be decoded with this encoding.');
      }
      throw error;
    }
    const type = this.format === 'csv' ? 'text/csv' : 'text/tab-separated-values';
    return { name: documentCopyFilename(this.file.name, '.utf8.' + this.format), blob: new Blob(parts, { type }) };
  }

  async save(progress) {
    if (this.source) return this.source.save(this.edits, progress, { invalidateFormulaCaches: this.formulasStale });
    const edits = this.edits.get(this.index);
    if (!edits?.size) return this.file;
    const { area, width, count: total } = this.exportScope('sheet');
    const csv = this.format === 'csv';
    const { encoding, writeBom } = this.textSheet;
    const bytesPerUnit = utf16Encoding(encoding) ? 2 : 1;
    // Delimiters and CRLF must fit before any row or buffer is assembled.
    if (total * (width + 1) * bytesPerUnit > maxExport) throw worksheetIssue('sheet-export-size', 'The exported copy exceeds 160 MiB.');
    const bom = new Blob([encodeDelimitedChunk('\uFEFF', encoding)]);
    const chunks = writeBom ? [bom] : [];
    let buffer = this.textSheet.preamble ?? '';
    let bytes = writeBom ? bom.size : 0;
    const emit = () => {
      const part = new Blob([encodeDelimitedChunk(buffer, encoding)]);
      bytes += part.size;
      if (bytes > maxExport) throw worksheetIssue('sheet-export-size', 'The exported copy exceeds 160 MiB.');
      chunks.push(part);
      buffer = '';
    };
    const phase = 'worksheet-save-rows';
    let scanned = 0;
    progress?.({ scanned, total, phase });
    const copyOptions = { quoteDelimiters: csv, preserveSignedNumber: (text) => numeric.test(text) };
    for (const row of this.sparseDelimitedRows(area, null, this.separator, copyOptions)) {
      buffer += row;
      if (buffer.length > 262_144) emit();
      if (++scanned % 256 === 0) progress?.({ scanned, total, phase });
    }
    progress?.({ phase: 'worksheet-save-file' });
    if (buffer) emit();
    const copy = new Blob(chunks, { type: csv ? 'text/csv' : 'text/tab-separated-values' });
    if (writeBom) return copy;
    const prefix = new Uint8Array(await copy.slice(0, worksheetCsvSampleBytes).arrayBuffer());
    if (bomlessTsvEncoding(prefix, copy.size) === encoding) return copy;
    if (copy.size + bom.size > maxExport) throw worksheetIssue('sheet-export-size', 'The exported copy exceeds 160 MiB.');
    return new Blob([bom, copy], { type: copy.type });
  }
}
