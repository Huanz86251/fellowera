import { bandIndices, tableBands } from '../shared/table-pagination.js';
import { columnName, coordinates } from '../spreadsheet/cells.js';
import { printGridPosition } from '../spreadsheet/print-layout.js';
import { indexWorksheetMerges, projectWorksheetMerge } from '../spreadsheet/merge-ranges.js';
import { worksheetFormatAt } from '../spreadsheet/worksheet-formatting.js';
import { measureFigureText, textDirection, worksheetRowHeight } from './scene.js';
import { worksheetRangeText } from './worksheet-range.js';
import { planWorksheetBorders, worksheetSourceBorders } from './worksheet-borders.js';

// This coordinate system maps one layout unit to one PowerPoint point.
const box = { x: 0, y: 0, width: 960, height: 540 };
const margin = 36;
const tableTop = 72;
const tableWidth = box.width - 2 * margin;
const tableHeight = box.height - tableTop - margin;
const fontSize = 12;
const minimumColumn = 58;
const maximumColumn = 208;
const minimumRow = 22;
const extentOf = (sizes) => sizes.reduce((sum, size) => sum + size, 0);

export class WorksheetSlideLayoutError extends Error {
  constructor(field, issue, value) {
    super('Invalid worksheet slide layout.');
    this.field = field;
    this.issue = issue;
    this.value = value;
  }
}

export function worksheetSlideSettings({ top, left, bottom, right }, draft) {
  function heading(field, length) {
    const input = draft[field].trim();
    if (!/^\d+$/u.test(input) || Number(input) < 1 || Number(input) > length) {
      throw new WorksheetSlideLayoutError(field, 'headingCount', length);
    }
    return Number(input);
  }
  const repeatRows = draft.repeatRow ? heading('rowHeadings', bottom - top + 1) : 0;
  const repeatColumns = draft.repeatColumn ? heading('columnHeadings', right - left + 1) : 0;
  function breaks(field, first, last, repeated, position) {
    const unique = new Set();
    for (const token of draft[field].split(/[\s,，、;；]+/u).filter(Boolean)) {
      const index = position(token);
      if (index === undefined) throw new WorksheetSlideLayoutError(field, 'breakAddress', token);
      if (index <= first || index > last) throw new WorksheetSlideLayoutError(field, 'breakRange', token);
      if (index < first + repeated) throw new WorksheetSlideLayoutError(field, 'breakHeading', token);
      unique.add(index - first);
    }
    return [...unique].sort((a, b) => a - b);
  }
  const rowBreaks = breaks('rowBreaks', top, bottom, repeatRows, (token) => coordinates(`A${token}`)?.row);
  const columnBreaks = breaks('columnBreaks', left, right, repeatColumns, (token) =>
    /^\$?[a-z]{1,3}$/iu.test(token) ? coordinates(`${token}1`)?.col : undefined);
  return { repeatRows, repeatColumns, rowBreaks, columnBreaks };
}

function bandLabel(start, count, label) {
  if (!count) return '';
  return count === 1 ? String(label(start)) : `${label(start)}–${label(start + count - 1)}`;
}

function bandRuns({ first, end, repeated }) {
  const body = { first, last: end - 1 };
  return repeated ? [{ first: 0, last: repeated - 1 }, body] : [body];
}

export async function planWorksheetSlides({ cells, merges, formats, conditionalIncomplete, row, column, grid, area }, { name, repeatRows, repeatColumns, rowBreaks, columnBreaks }, signal) {
  signal.throwIfAborted();
  const widths = Array(cells[0].length).fill(minimumColumn);
  const mergeAt = indexWorksheetMerges(merges, cells.length, widths.length);
  const sourceBorders = worksheetSourceBorders(formats, mergeAt);
  function formatAt(rowIndex, columnIndex) {
    if (!formats) return undefined;
    const merge = mergeAt?.(rowIndex, columnIndex);
    return worksheetFormatAt(formats, merge?.top ?? rowIndex, merge?.left ?? columnIndex);
  }
  let lastYield = performance.now();
  function shouldYield() {
    signal.throwIfAborted();
    return performance.now() - lastYield >= 20;
  }
  async function pause() {
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    lastYield = performance.now();
  }
  for (const [r, values] of cells.entries()) {
    const bold = r < repeatRows;
    const base = { bold };
    for (let c = 0; c < values.length; c++) {
      if (widths[c] >= maximumColumn || !values[c]) continue;
      const merge = mergeAt?.(r, c);
      if (merge && merge.right > merge.left) continue;
      const format = formatAt(r, c);
      const size = format?.fontSize ?? fontSize;
      const emphasis = format ?? base;
      for (const line of values[c].slice(0, 256).split(/\r\n?|\n/u)) {
        widths[c] = Math.min(maximumColumn, Math.max(widths[c], Math.ceil(measureFigureText(line, size, emphasis) / .92 + 16)));
      }
    }
    if (shouldYield()) await pause();
  }
  const repeatedWidth = extentOf(widths.slice(0, repeatColumns));
  if (repeatedWidth + Math.max(0, ...widths.slice(repeatColumns)) > tableWidth) {
    throw new WorksheetSlideLayoutError('columnHeadings', 'headingCapacity');
  }
  const horizontal = [...tableBands(widths, tableWidth, { repeat: repeatColumns, breaks: columnBreaks })];
  const columnEnds = new Uint32Array(widths.length);
  for (const { first, end } of horizontal) columnEnds.fill(end, first, end);
  if (horizontal.length > 1) columnEnds.fill(repeatColumns, 0, repeatColumns);
  const offsets = [0];
  for (const width of widths) offsets.push(offsets.at(-1) + width);
  const heights = [];
  let repeatedHeight = 0;
  let reduced = false;
  for (const [r, values] of cells.entries()) {
    const bold = r < repeatRows;
    const base = { bold };
    const limit = bold ? Math.floor(tableHeight / 4) : tableHeight - repeatedHeight;
    let required = minimumRow;
    for (let c = 0; c < values.length; c++) {
      if (!values[c]) continue;
      const merge = mergeAt?.(r, c);
      const end = merge ? Math.min(merge.right + 1, columnEnds[c]) : c + 1;
      const width = offsets[end] - offsets[c];
      const format = formatAt(r, c);
      required = Math.max(required, worksheetRowHeight(values[c].replace(/\r\n?/gu, '\n'), width, format?.fontSize ?? fontSize, format ?? base));
      if (required >= limit) break;
    }
    reduced ||= required >= limit;
    const height = Math.min(required, limit);
    heights.push(height);
    if (bold) {
      repeatedHeight += height;
      const body = repeatRows < cells.length ? minimumRow : 0;
      if (repeatedHeight + body > tableHeight) throw new WorksheetSlideLayoutError('rowHeadings', 'headingCapacity');
    }
    if (shouldYield()) await pause();
  }

  const vertical = [...tableBands(heights, tableHeight, { repeat: repeatRows, breaks: rowBreaks })];
  const rowBandAt = (index) => vertical[Math.floor(index / horizontal.length)];
  const columnBandAt = (index) => horizontal[index % horizontal.length];
  const rowAt = (index) => grid ? printGridPosition(grid.rows, index) : row + index;
  const columnAt = (index) => grid ? printGridPosition(grid.columns, index) : column + index;
  function rangeAxis(band, position, start, end = Infinity) {
    const first = band.first ? position(band.first) : start;
    return [first, Math.min(end, Math.max(first, position(band.end - 1)))];
  }
  function rangeAt(index) {
    const y = rowBandAt(index), x = columnBandAt(index);
    const [top, bottom] = rangeAxis(y, rowAt, row, area?.bottom);
    const [left, right] = rangeAxis(x, columnAt, column, area?.right);
    return worksheetRangeText({ top, left, bottom, right });
  }
  function slideAt(index, keepFormatting = true) {
    const y = rowBandAt(index), x = columnBandAt(index);
    const rows = bandIndices(y), columns = bandIndices(x);
    const sources = new Set();
    const values = rows.map((r) => columns.map((c) => {
      const merge = mergeAt?.(r, c);
      if (merge) sources.add(merge);
      return cells[r][c];
    }));
    const bands = { rows: bandRuns(y), columns: bandRuns(x) };
    const spans = [...sources].flatMap((merge) => projectWorksheetMerge(merge, bands, { includePerimeter: Boolean(sourceBorders) }));
    const paint = keepFormatting && formats && rows.map((r) => columns.map((c) => formatAt(r, c)));
    const borders = keepFormatting && planWorksheetBorders(rows, columns, spans, sourceBorders);
    const range = rangeAt(index);
    const caption = `${name} · ${range}`;
    const heading = { x: margin, y: 27, width: tableWidth, height: 30, lines: [{ value: caption, fontSize: 22,
      direction: textDirection(caption), color: '#233d35', bold: true }] };
    const table = { id: 1, x: margin, y: tableTop, width: x.extent, height: y.extent, fontSize, weight: .6,
      color: '#42675a', textColor: '#203c35', headingRows: repeatRows, headingColumns: repeatColumns, bodyAnchor: 't', preview: {
        cells: values, ...(spans.length && { merges: spans }),
        ...(paint && { formats: paint }),
        ...(borders && { borders }),
        layout: { header: 0, rows: rows.map((r) => heights[r]), columns: columns.map((c) => widths[c]) },
      } };
    const detachedRows = area && repeatRows && (rowAt(0) !== area.top || rowAt(repeatRows - 1) > area.bottom);
    const detachedColumns = area && repeatColumns && (columnAt(0) !== area.left || columnAt(repeatColumns - 1) > area.right);
    return { range, table, heading, croppedMerges: spans.some((merge) => merge.cropped),
      repeatedRows: bandLabel(rowAt(0), detachedRows ? repeatRows : y.repeated, (index) => index + 1),
      repeatedColumns: bandLabel(columnAt(0), detachedColumns ? repeatColumns : x.repeated, columnName),
      manualRow: y.manual ? rowAt(y.first) + 1 : null, manualColumn: x.manual ? columnName(columnAt(x.first)) : '' };
  }
  return { title: name, count: vertical.length * horizontal.length, horizontal: horizontal.length,
    vertical: vertical.length, reduced, hasFormatting: Boolean(formats), conditionalIncomplete, box, rangeAt, slideAt };
}
