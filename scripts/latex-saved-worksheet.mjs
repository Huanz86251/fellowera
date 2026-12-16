import { createHash } from 'node:crypto';
import { BlobReader, ZipReader } from '@zip.js/zip.js';
import { maxSavedWorksheetEvidenceBytes } from '../src/latex/savedWorksheetEvidence.js';
import { address, containsCell, coordinates, numeric, readRange, worksheetCellType } from '../src/spreadsheet/cells.js';
import { ExcelBook, missingFormulaCache } from '../src/spreadsheet/ooxml.js';
import { parseWorksheetCondition } from '../src/spreadsheet/worksheet-condition-formula.js';

const maxZipEntries = 128;
const maxExpandedEntryBytes = 4 * 1024 * 1024;
const maxExpandedArchiveBytes = 8 * 1024 * 1024;
const maxSheets = 64;
const maxRows = 2;
const maxColumns = 12;
const maxScannedCells = 25_000;
const maxValueBytes = 512;
const maxFormulaLength = 256;
const maxProjectionBytes = 8192;
const maxReaders = 2;
let activeReaders = 0;

const errors = {
  'worksheet-evidence-input': 'Choose a valid saved worksheet and range.',
  'worksheet-evidence-size': 'The saved worksheet exceeds the evidence size limits.',
  'worksheet-evidence-unavailable': 'The saved worksheet could not be verified.',
  'worksheet-evidence-busy': 'The saved worksheet reader is busy.',
};

function fail(reason) {
  const code = 'worksheet-evidence-' + reason;
  throw Object.assign(new Error(errors[code]), { code });
}

function boundedRange(range) {
  if (typeof range !== 'string' || !/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/u.test(range)) fail('input');
  let area;
  try { area = readRange(range); } catch { fail('input'); }
  const first = address(area.top, area.left);
  const last = address(area.bottom, area.right);
  if (range !== (first === last ? first : `${first}:${last}`)) fail('input');
  if (area.bottom - area.top + 1 > maxRows || area.right - area.left + 1 > maxColumns) fail('size');
  return area;
}

function zipName(filename, directory) {
  if (filename.length > 240 || filename.trim() !== filename || !filename.isWellFormed() ||
      /[\\:\p{Cc}\p{Cf}]|%[a-f0-9]{2}/iu.test(filename)) fail('unavailable');
  const name = directory ? filename.replace(/\/$/u, '') : filename;
  if (name.split('/').some(part => !part || part === '.' || part === '..')) fail('unavailable');
  return name.normalize('NFC').toLowerCase();
}

async function checkZip(file, signal) {
  const reader = new ZipReader(new BlobReader(file), { strictness: 'strict' });
  const names = new Set();
  let total = 0;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      signal?.throwIfAborted();
      if (names.size >= maxZipEntries) fail('size');
      const name = zipName(entry.filename, entry.directory);
      const size = entry.uncompressedSize;
      if (names.has(name) || entry.encrypted || entry.symlink || !Number.isSafeInteger(size) || size < 0 ||
          (entry.directory && size !== 0) || (!entry.directory && ![0, 8].includes(entry.compressionMethod)) ||
          name.endsWith('/vbaproject.bin')) fail('unavailable');
      if (size > maxExpandedEntryBytes || total + size > maxExpandedArchiveBytes) fail('size');
      names.add(name);
      total += size;
      if (!entry.directory) await entry.getData(undefined, { checkOverlappingEntryOnly: true, signal });
    }
  } finally {
    await reader.close();
  }
}

function visibleSheets(book) {
  if (book.sheets.length + book.skipped > maxSheets) fail('size');
  const names = new Set();
  const paths = new Set();
  return book.sheets.flatMap(({ name, path, hidden }, index) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 31 || !name.isWellFormed() ||
        /[\p{Cc}\p{Cf}:[\]*?/\\]/u.test(name)) fail('unavailable');
    const key = name.normalize('NFC').toLowerCase();
    if (names.has(key) || paths.has(path)) fail('unavailable');
    names.add(key);
    paths.add(path);
    return hidden ? [] : [{ index: book.printSlots[index], name }];
  });
}

async function withSavedWorksheet(bytes, signal, read) {
  signal?.throwIfAborted();
  if (!(bytes instanceof Uint8Array)) fail('input');
  if (bytes.byteLength > maxSavedWorksheetEvidenceBytes) fail('size');
  if (bytes.byteLength < 22 || bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4) fail('unavailable');
  if (activeReaders >= maxReaders) fail('busy');
  activeReaders++;
  let book;
  try {
    const copy = Buffer.from(bytes);
    const file = new File([copy], 'saved.xlsx');
    await checkZip(file, signal);
    signal?.throwIfAborted();
    // The shared reader checks CRC and actual decoded length while reading each declared part.
    book = await ExcelBook.open(file, { windowed: true, progress: () => signal?.throwIfAborted() });
    const result = await read(book, visibleSheets(book));
    signal?.throwIfAborted();
    return { sha256: createHash('sha256').update(copy).digest('hex'), ...result };
  } catch (error) {
    signal?.throwIfAborted();
    if (Object.hasOwn(errors, error?.code)) throw error;
    fail('unavailable');
  } finally {
    try { await book?.reader.close(); } finally { activeReaders--; }
  }
}

function arithmetic(node) {
  if (node.kind === 'reference') return true;
  if (node.kind === 'literal') return typeof node.value === 'number';
  if (node.kind === 'sign' || node.kind === 'percent') return arithmetic(node.value);
  return node.kind === 'binary' && '+-*/^'.includes(node.operator) && arithmetic(node.left) && arithmetic(node.right);
}

function referenceRanges(formula) {
  if (formula.length > maxFormulaLength || !/^[\x20-\x7e]+$/u.test(formula)) return null;
  const expression = formula.trim().replace(/^=/u, '');
  const aggregate = /^(?:SUM|AVERAGE|MIN|MAX|COUNT)\(([^()]+)\)$/iu.exec(expression);
  if (aggregate) {
    const regions = [];
    for (const parameter of aggregate[1].split(',')) {
      const value = parameter.trim();
      if (numeric.test(value) && Number.isFinite(Number(value))) continue;
      try { regions.push(readRange(value)); } catch { return null; }
    }
    return regions;
  }
  const parsed = parseWorksheetCondition(formula);
  if (!parsed || !arithmetic(parsed.root)) return null;
  return parsed.references.map(({ row, col }) => ({ top: row, bottom: row, left: col, right: col }));
}

function uncertainCell(entry) {
  return entry?.malformed || entry?.attrs.cm !== undefined || entry?.attrs.vm !== undefined || entry?.attrs.ph !== undefined;
}

function literalPrecedents(regions, selected, derived, area) {
  return regions && regions.every(region => {
    if (!containsCell(area, region.top, region.left) || !containsCell(area, region.bottom, region.right)) return false;
    for (let row = region.top; row <= region.bottom; row++) {
      for (let col = region.left; col <= region.right; col++) {
        const key = address(row, col);
        const entry = selected.get(key);
        if (!entry || entry.typed || uncertainCell(entry) || derived.has(key)) return false;
      }
    }
    return true;
  });
}

async function readSelectedCells(book, index, area, signal) {
  const points = [];
  for (let row = area.top; row <= area.bottom; row++) {
    for (let col = area.left; col <= area.right; col++) points.push({ row, col, key: address(row, col) });
  }
  const selected = new Map();
  const derived = new Set();
  let scanned = 0;
  const { decode, strings } = await book.scanPreviewCells(index, (entry) => {
    signal?.throwIfAborted();
    if (++scanned > maxScannedCells) fail('size');
    if (entry.formulaRange !== undefined) {
      const region = readRange(entry.formulaRange);
      if (!containsCell(region, entry.row, entry.col)) fail('unavailable');
      for (const { row, col, key } of points) if (containsCell(region, row, col)) derived.add(key);
    } else if (entry.formulaRangeKind === 'array' || entry.formulaRangeKind === 'dataTable') fail('unavailable');
    if (!containsCell(area, entry.row, entry.col)) return false;
    const key = address(entry.row, entry.col);
    if (selected.has(key)) fail('unavailable');
    selected.set(key, entry);
    return true;
  }).catch(error => {
    // The ZIP stream can wrap the callback's error and drop its application code.
    if (scanned > maxScannedCells) fail('size');
    throw error;
  });

  function literal(entry, cell) {
    const type = worksheetCellType(cell);
    const value = cell.raw;
    if (!['n', 's', 'b', 'd', 'e'].includes(type) || typeof value !== 'string' || !value.isWellFormed() ||
        (entry.attrs.t === 's' && !Object.hasOwn(strings, Number(entry.raw))) ||
        (type === 'n' && (!numeric.test(value) || !Number.isFinite(Number(value)))) ||
        (type === 'b' && value !== '0' && value !== '1')) fail('unavailable');
    if (Buffer.byteLength(value) > maxValueBytes) fail('size');
    return { value, type };
  }

  return points.map(({ key }) => {
    const entry = selected.get(key);
    if (derived.has(key) || uncertainCell(entry)) return { address: key, cacheStatus: 'withheld' };
    if (!entry) return { address: key };
    if (!entry.typed) return { address: key, ...literal(entry, decode(entry)) };
    const { formula, formulaRangeKind } = entry;
    if ((formulaRangeKind !== undefined && formulaRangeKind !== 'normal') ||
        !literalPrecedents(referenceRanges(formula), selected, derived, area)) return { address: key, cacheStatus: 'withheld' };
    const cell = decode(entry);
    if (!entry.cached || missingFormulaCache(cell)) return { address: key, formula, cacheStatus: 'missing' };
    return { address: key, ...literal(entry, cell), formula, cacheStatus: 'present' };
  });
}

export function inspectSavedWorksheet(bytes, { signal } = {}) {
  return withSavedWorksheet(bytes, signal, (_book, sheets) => ({ sheets }));
}

export async function projectSavedWorksheet(bytes, selection, { signal } = {}) {
  const { sheetIndex, range } = selection ?? {};
  if (!Number.isSafeInteger(sheetIndex) || sheetIndex < 0 || sheetIndex >= maxSheets) fail('input');
  const area = boundedRange(range);
  const projection = await withSavedWorksheet(bytes, signal, async (book, sheets) => {
    const sheet = sheets.find(({ index }) => index === sheetIndex);
    if (!sheet) fail('unavailable');
    const cells = await readSelectedCells(book, book.printSlots.indexOf(sheetIndex), area, signal);
    return { sheet, range, cells };
  });
  if (Buffer.byteLength(JSON.stringify(projection)) > maxProjectionBytes) fail('size');
  return projection;
}
