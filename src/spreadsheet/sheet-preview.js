import { readCalendarText, worksheetDate } from './calendar.js';
import { delimitedReader } from '../shared/tabular.js';
import { createSheetProjection, numeric, worksheetWindowText } from './cells.js';
import { workbookFileFormat, worksheetCsvPreviewLayout, worksheetCsvSampleBytes, worksheetDelimitedEncoding } from './format.js';
import { isLegacyWorksheetEncoding } from './legacy-encoding.js';
import { ExcelBook, legacyCellDisplay } from './ooxml.js';
import { worksheetIssue } from './diagnostics.js';
import { biff8PrintBreaks } from './biff-print-breaks.js';
import { biffWorkbookDirectory } from './biff-workbook.js';
import { readBiffWorksheetFormatting } from './biff-worksheet-formatting.js';
import { collectWorksheetMerges, worksheetMergeRange } from './merge-ranges.js';
import { hiddenPrintTracks, printGridIndex, printGridPosition, printGridSize, sameWorksheetPrintTitles, worksheetPrintLayout, worksheetPrintName } from './print-layout.js';
import { worksheetFormatGrid } from './worksheet-formatting.js';

export function previewCells({ row, column, rows, columns, fullText }, totalRows, totalColumns, value) {
  const clipped = [];
  const cells = Array.from({ length: Math.max(1, Math.min(rows, totalRows - row)) }, (_, r) =>
    Array.from({ length: Math.max(1, Math.min(columns, totalColumns - column)) }, (_, c) => worksheetWindowText(value(r, c), fullText, clipped, r, c)));
  return { row, column, totalRows, totalColumns, cells, ...(clipped.length && { clipped }) };
}

async function scanDelimited(file, encoding, { separator, contentOffset }, consume) {
  const decoder = new TextDecoder(encoding, { fatal: true });
  const parser = delimitedReader(separator, consume, Infinity, { stripBom: false });
  function write(text) {
    const skip = Math.min(text.length, contentOffset);
    contentOffset -= skip;
    parser.write(text.slice(skip));
  }
  function decode(chunk) {
    try { return decoder.decode(chunk, { stream: chunk !== undefined }); }
    catch (error) {
      if (!(error instanceof TypeError)) throw error;
      throw worksheetIssue('workbook-source-encoding', 'The original file could not be decoded with this encoding.');
    }
  }
  for await (const chunk of file.stream()) write(decode(chunk));
  write(decode());
  parser.close();
}

async function delimitedWindow(file, range, encoding, separator) {
  let totalRows = 0;
  let totalColumns = 0;
  const values = [];
  await scanDelimited(file, encoding, separator, (cells, index) => {
    totalRows = index + 1;
    totalColumns = Math.max(totalColumns, cells.length);
    if (index >= range.row && index < range.row + range.rows) values.push(cells.slice(range.column, range.column + range.columns));
  });
  return previewCells(range, totalRows, totalColumns, (r, c) => values[r]?.[c]);
}

async function delimitedProjection(file, range, encoding, separator) {
  const projection = createSheetProjection(range);
  await scanDelimited(file, encoding, separator, (cells, row) => {
    if (row < range.first || row > range.last) return;
    for (const column of range.columns) projection.add(row, column, cells[column]);
  });
  if (range.includeNumbers) return projection.finish((raw, column) => ({ type: numeric.test(raw.trim()) ? 'n' : 's', raw,
    ...(column === range.dateColumn && { date: readCalendarText(raw) }) }));
  return projection.finish();
}

export function legacyPrintLayout(sheet, index, names, breaks) {
  const definitions = {};
  for (const { Name, Ref, Sheet } of names) {
    const key = worksheetPrintName(Name);
    if (Sheet !== index || !key) continue;
    // SheetJS wraps BIFF union references in parentheses. Calc may also retain
    // both a built-in name and an equivalent copy imported from an XLSX file.
    const text = typeof Ref === 'string' ? Ref.trim() : '';
    const reference = text.startsWith('(') && text.endsWith(')') ? text.slice(1, -1) : text;
    if (!Object.hasOwn(definitions, key)) definitions[key] = reference;
    else if (definitions[key] !== reference && !(key === 'titles' && sameWorksheetPrintTitles(sheet, definitions[key], reference))) {
      definitions[key] = null;
    }
  }
  return worksheetPrintLayout(sheet, definitions, breaks, 65_536, 256);
}

function legacyHiddenTracks(sheet, grid) {
  return hiddenPrintTracks(grid, row => sheet?.['!rows']?.[row]?.hidden, column => sheet?.['!cols']?.[column]?.hidden);
}

async function legacyWorkbook(file) {
  const { CFB, read, utils } = await import('xlsx');
  const bytes = await file.arrayBuffer();
  const meta = read(bytes, { bookSheets: true, bookProps: true });
  const directory = biffWorkbookDirectory(CFB, bytes);
  const sheets = meta.SheetNames.map((name, i) => ({ name, hidden: Boolean(meta.Workbook?.Sheets?.[i]?.Hidden ?? directory?.hidden[i]) }));
  const readSubset = (index, options) => read(bytes, { sheets: index, dense: true, cellHTML: false, cellFormula: false, cellNF: true, ...options });
  const epoch1904 = Boolean(meta.Workbook?.WBProps?.date1904);
  const text = (cell) => legacyCellDisplay(cell, epoch1904) ?? cell?.w ?? cell?.v;
  let printBreaks, formatting;
  function readFormats(index, grids, themes) {
    if (formatting === undefined) formatting = readBiffWorksheetFormatting(directory?.biff8, themes?.themeElements?.clrScheme);
    if (!formatting) return [];
    const formats = grids.map(({ rows, columns }) => worksheetFormatGrid(formatting.styles, printGridSize(rows), printGridSize(columns)));
    formatting.styleCells(index, (row, column, style) => {
      grids.forEach(({ rows, columns }, grid) => {
        const r = printGridIndex(rows, row), c = printGridIndex(columns, column);
        if (r >= 0 && c >= 0) formats[grid].add(r, c, style);
      });
    });
    return formats.map((format) => format.snapshot());
  }
  return {
    sheets,
    previewWindow(index, range) {
      // SheetJS needs cellStyles to expose hidden columns even on plain slide imports.
      const book = readSubset(index, { cellStyles: range.includeMerges || range.includeFormatting });
      const sheet = book.Sheets[sheets[index].name];
      const extent = sheet?.['!ref'] ? utils.decode_range(sheet['!ref']).e : { r: -1, c: -1 };
      const rows = sheet?.['!data'];
      const merges = range.includeMerges ? collectWorksheetMerges([{
        rows: [{ first: range.row, last: range.row + range.rows - 1 }],
        columns: [{ first: range.column, last: range.column + range.columns - 1 }],
      }], { includePerimeter: range.includeFormatting }) : null;
      for (const record of sheet?.['!merges'] ?? []) {
        const merge = worksheetMergeRange(utils.encode_range(record));
        if (!merge) continue;
        extent.r = Math.max(extent.r, merge.bottom);
        extent.c = Math.max(extent.c, merge.right);
        merges?.add(merge);
      }
      const preview = previewCells(range, extent.r + 1, extent.c + 1, (r, c) => text(rows?.[range.row + r]?.[range.column + c]));
      const grid = {
        rows: [{ first: range.row, last: range.row + preview.cells.length - 1 }],
        columns: [{ first: range.column, last: range.column + preview.cells[0].length - 1 }],
      };
      if (merges) Object.assign(preview, merges.snapshot(preview.cells), legacyHiddenTracks(sheet, grid));
      if (range.visibilityEnd !== undefined && sheet?.['!rows']?.some((record, row) =>
        row >= range.row && row <= range.visibilityEnd && record?.hidden)) preview.hasHiddenRows = true;
      if (range.includeFormatting) {
        const [formats] = readFormats(index, [grid], book.Themes);
        if (formats) preview.formats = formats;
      }
      if (range.includePrintLayout) {
        printBreaks ??= biff8PrintBreaks(directory?.biff8);
        const printLayout = legacyPrintLayout(sheets[index].name, index, book.Workbook?.Names ?? [],
          printBreaks[index] ?? { rows: [], columns: [] });
        if (printLayout) preview.printLayout = printLayout;
      }
      return preview;
    },
    previewPrintRanges(index, grids, { includeFormatting } = {}) {
      const book = readSubset(index, { cellStyles: true });
      const sheet = book.Sheets[sheets[index].name];
      const data = sheet?.['!data'];
      const merges = collectWorksheetMerges(grids, { includePerimeter: includeFormatting });
      for (const record of sheet?.['!merges'] ?? []) {
        const merge = worksheetMergeRange(utils.encode_range(record));
        if (merge) merges.add(merge);
      }
      const formats = includeFormatting ? readFormats(index, grids, book.Themes) : [];
      return grids.map(({ rows, columns }, position) => {
        const positions = Array.from({ length: printGridSize(columns) }, (_, offset) => printGridPosition(columns, offset));
        const cells = Array.from({ length: printGridSize(rows) }, (_, offset) => {
          const values = data?.[printGridPosition(rows, offset)];
          return positions.map((column) => worksheetWindowText(text(values?.[column]), true));
        });
        return { ...merges.snapshot(cells, position), ...legacyHiddenTracks(sheet, grids[position]),
          ...(formats[position] && { formats: formats[position] }) };
      });
    },
    projectRows(index, range) {
      const workbook = readSubset(index, { cellStyles: !range.includeHidden });
      const sheet = workbook.Sheets[sheets[index].name];
      const rows = sheet?.['!data'] ?? [];
      const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
      const projection = createSheetProjection(range);
      for (let row = range.first; row <= Math.min(range.last, rows.length - 1); row++) {
        if (!rows[row] || !range.includeHidden && sheet['!rows']?.[row]?.hidden) continue;
        for (const column of range.columns) {
          if (!range.includeHidden && sheet['!cols']?.[column]?.hidden) continue;
          const cell = rows[row][column];
          projection.add(row, column, range.includeNumbers && cell ? cell : text(cell));
        }
      }
      for (const record of sheet?.['!merges'] ?? []) {
        const merge = worksheetMergeRange(utils.encode_range(record));
        if (merge) projection.cover(merge);
      }
      if (range.includeNumbers) return projection.finish((cell, column) => {
        const value = { type: cell.t, raw: cell.v, display: text(cell) };
        return column === range.dateColumn ? { ...value, date: worksheetDate(value, cell.z, date1904) } : value;
      });
      return projection.finish();
    },
  };
}

export async function openSheetPreview(file, languages) {
  const format = await workbookFileFormat(file);
  if (format === 'xls') return legacyWorkbook(file);
  if (format === 'xlsx' || format === 'xlsm') return ExcelBook.open(file, { windowed: true });
  if (format !== 'csv' && format !== 'tsv') throw new Error('Choose an Excel, CSV or TSV file.');
  const prefix = new Uint8Array(await file.slice(0, worksheetCsvSampleBytes).arrayBuffer());
  const { encoding, fallback = [] } = worksheetDelimitedEncoding(prefix, format, file.size, languages);
  const layouts = new Map();
  // Every read scans the same bytes. Only try a saved code page after
  // Unicode fails, and keep it separate from detection for other tables.
  let needsLegacy = false;
  let detected;
  async function readDelimitedSheet(read, range) {
    const saved = fallback.length && isLegacyWorksheetEncoding(range.sourceEncoding) ? range.sourceEncoding : undefined;
    const preferred = saved ?? detected;
    const encodings = preferred ? [preferred] : [...fallback];
    if (!needsLegacy) encodings.unshift(encoding);
    for (let index = 0; index < encodings.length; index++) {
      const charset = encodings[index];
      if (!layouts.has(charset)) layouts.set(charset, format === 'tsv' ? { separator: '\t', contentOffset: 0 } :
        worksheetCsvPreviewLayout(file, prefix, charset));
      const layout = await layouts.get(charset);
      try {
        const result = await read(file, range, charset, layout);
        if (charset !== encoding) {
          result.sourceEncoding = charset;
          if (!saved) detected = charset;
        }
        return result;
      } catch (error) {
        if (error.issue !== 'workbook-source-encoding' || index === encodings.length - 1) throw error;
        needsLegacy = true;
      }
    }
  }
  return { sheets: [{ name: file.name.replace(/\.[^.]+$/, '') }],
    previewWindow: (_index, range) => readDelimitedSheet(delimitedWindow, range),
    projectRows: (_index, range) => readDelimitedSheet(delimitedProjection, range),
  };
}
