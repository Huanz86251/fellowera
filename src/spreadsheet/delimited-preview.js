import { delimitedReader } from '../shared/tabular.js';
import { maxCells, maxColumns, stringCell } from './cells.js';
import { worksheetIssue } from './diagnostics.js';

export const delimitedPreviewRows = [1_000, 10_000, 50_000];
const chunkBytes = 128 * 1024;

export async function readDelimitedPreview(file, requestedRows, source, progress) {
  if (!delimitedPreviewRows.includes(requestedRows)) throw new RangeError('Choose one of the supported row counts.');
  const { separator, encoding, writeBom, contentOffset = 0 } = source;
  if (!['\t', ',', ';'].includes(separator) || !Number.isSafeInteger(contentOffset) || contentOffset < 0) {
    throw worksheetIssue('workbook-source-encoding', 'The original file’s delimited format is unavailable.');
  }
  const decoder = new TextDecoder(encoding, { fatal: true });
  const rows = new Map();
  let height = 0;
  let width = 0;
  let clippedColumns = false;
  let populated = 0;
  let skip = contentOffset;
  const full = Symbol('Preview cell limit');
  const reader = delimitedReader(separator, (row, index, columns) => {
    const cells = [];
    for (let col = 0; col < row.length; col++) {
      if (row[col] === '') continue;
      if (++populated > maxCells) throw full;
      cells[col] = stringCell(row[col]);
    }
    // A later wide record may be outside this preview or exceed the cell budget.
    if (columns > maxColumns) clippedColumns = true;
    if (cells.length) rows.set(index, cells);
    height = index + 1;
    width = Math.max(width, row.length);
  }, requestedRows, { stripBom: false, columnLimit: Infinity, keepFirstColumns: maxColumns });
  const update = () => progress?.({ phase: 'delimited-preview', read: height, total: requestedRows });
  update();
  try {
    for (let offset = 0; offset < file.size && height < requestedRows;) {
      const end = Math.min(file.size, offset + chunkBytes);
      let text = decoder.decode(await file.slice(offset, end).arrayBuffer(), { stream: end < file.size });
      if (skip) {
        const count = Math.min(skip, text.length);
        text = text.slice(count);
        skip -= count;
      }
      const consumed = reader.write(text);
      update();
      if (consumed < text.length) break;
      offset = end;
      if (offset === file.size && height < requestedRows) reader.close();
    }
  } catch (error) {
    if (error !== full) throw error;
  }
  return { rows, height, width, encoding, writeBom, regions: [], protectedSheet: false,
    ...(clippedColumns && { previewColumns: maxColumns }) };
}
