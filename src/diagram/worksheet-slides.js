import { normalizeLineBreaks } from '../shared/text-segments.js';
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

export function worksheetSlideSummary(t, plan) {
  const slides = t('{count} 张幻灯片', '{count} slides', { count: plan.count }, '{count} slide');
  if (plan.saved) {
    const areas = t('{count} 个打印区域', '{count} saved print areas', { count: plan.sections }, '{count} saved print area');
    return slides + ' · ' + areas;
  }
  const rows = t('{count} 组行', '{count} row groups', { count: plan.vertical }, '{count} row group');
  const columns = t('{count} 组列', '{count} column groups', { count: plan.horizontal }, '{count} column group');
  return slides + ' · ' + rows + ' × ' + columns;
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

function bandLabel(position, count, label) {
  const labels = [];
  for (let i = 0; i < count; i++) {
    const start = position(i);
    while (i + 1 < count && position(i + 1) === position(i) + 1) i++;
    const end = position(i);
    labels.push(start === end ? label(start) : `${label(start)}–${label(end)}`);
  }
  return labels.join(', ');
}

function bandRuns({ first, end, repeated }) {
  const body = { first, last: end - 1 };
  return repeated ? [{ first: 0, last: repeated - 1 }, body] : [body];
}

// Index both directions once. Breaks sit between tracks and move to the
// next visible track, while a cell still refers to its physical address.
function slideAxis(length, hidden, repeat = 0, breaks = []) {
  const identity = (i) => i;
  if (!hidden?.length) return { length, repeat, breaks, source: identity, offset: identity };
  const offsets = new Uint32Array(length + 1);
  const visible = new Uint32Array(length - hidden.length);
  if (!visible.length) throw new WorksheetSlideLayoutError('range', 'noVisibleCells');
  let next = 0, skipped = 0;
  for (let i = 0; i < length; i++) {
    offsets[i] = next;
    if (hidden[skipped] === i) skipped++;
    else visible[next++] = i;
  }
  offsets[length] = next;
  const cuts = breaks.map((i) => offsets[i]).filter((i) => i > 0 && i < next);
  return { length: next, repeat: offsets[repeat], breaks: [...new Set(cuts)], source: (i) => visible[i], offset: (i) => offsets[i] };
}

function visiblePrintBreaks(axis, runs, first, last) {
  // Hiding the leading body tracks can leave only detached titles before
  // the first break. A visible title inside the print area still counts.
  const firstEnd = axis.breaks[0] ?? axis.length;
  if (firstEnd !== axis.repeat) return axis.breaks;
  for (let i = 0; i < firstEnd; i++) {
    const position = printGridPosition(runs, axis.source(i));
    if (position >= first && position <= last) return axis.breaks;
  }
  if (firstEnd === axis.length) throw new WorksheetSlideLayoutError('range', 'noVisibleCells');
  return axis.breaks.slice(1);
}

function visibleMerges(merges, rows, columns) {
  const result = [];
  for (const merge of merges) {
    const top = rows.offset(merge.top), bottom = rows.offset(merge.bottom + 1) - 1;
    const left = columns.offset(merge.left), right = columns.offset(merge.right + 1) - 1;
    if (top > bottom || left > right) continue;
    // Never move a hidden anchor's contents to a visible cell.
    const clipped = rows.source(top) !== merge.top || columns.source(left) !== merge.left;
    result.push({ ...merge, top, bottom, left, right, ...(clipped && { anchor: false, cropped: true }) });
  }
  return result;
}

export async function planWorksheetSlides({ cells, merges, formats, conditionalIncomplete, row, column, grid, area, hiddenRows, hiddenColumns },
  { name, repeatRows, repeatColumns, rowBreaks, columnBreaks }, signal) {
  signal.throwIfAborted();
  const verticalTracks = slideAxis(cells.length, hiddenRows, repeatRows, rowBreaks);
  const horizontalTracks = slideAxis(cells[0].length, hiddenColumns, repeatColumns, columnBreaks);
  const hiddenTracks = Boolean(hiddenRows?.length || hiddenColumns?.length);
  const sourceRow = verticalTracks.source, sourceColumn = horizontalTracks.source;
  const widths = Array(horizontalTracks.length).fill(minimumColumn);
  if (hiddenTracks) {
    repeatRows = verticalTracks.repeat;
    repeatColumns = horizontalTracks.repeat;
    rowBreaks = area ? visiblePrintBreaks(verticalTracks, grid.rows, area.top, area.bottom) : verticalTracks.breaks;
    columnBreaks = area ? visiblePrintBreaks(horizontalTracks, grid.columns, area.left, area.right) : horizontalTracks.breaks;
    if (merges) merges = visibleMerges(merges, verticalTracks, horizontalTracks);
    if (formats) {
      const indices = new Uint32Array(verticalTracks.length * widths.length);
      for (let r = 0; r < verticalTracks.length; r++) {
        const start = sourceRow(r) * formats.columns;
        for (let c = 0; c < widths.length; c++) indices[r * widths.length + c] = formats.indices[start + sourceColumn(c)];
      }
      formats = { ...formats, indices, columns: widths.length };
    }
  }
  const mergeAt = indexWorksheetMerges(merges, verticalTracks.length, widths.length);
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
  for (let r = 0; r < verticalTracks.length; r++) {
    const values = cells[sourceRow(r)];
    const bold = r < repeatRows;
    const base = { bold };
    for (let c = 0; c < widths.length; c++) {
      const value = values[sourceColumn(c)];
      if (widths[c] >= maximumColumn || !value) continue;
      const merge = mergeAt?.(r, c);
      if (merge && merge.right > merge.left) continue;
      const format = formatAt(r, c);
      const size = format?.fontSize ?? fontSize;
      const emphasis = format ?? base;
      for (const line of normalizeLineBreaks(value.slice(0, 256)).split('\n')) {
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
  for (let r = 0; r < verticalTracks.length; r++) {
    const values = cells[sourceRow(r)];
    const bold = r < repeatRows;
    const base = { bold };
    const limit = bold ? Math.floor(tableHeight / 4) : tableHeight - repeatedHeight;
    let required = minimumRow;
    for (let c = 0; c < widths.length; c++) {
      const value = values[sourceColumn(c)];
      if (!value) continue;
      const merge = mergeAt?.(r, c);
      const end = merge ? Math.min(merge.right + 1, columnEnds[c]) : c + 1;
      const width = offsets[end] - offsets[c];
      const format = formatAt(r, c);
      required = Math.max(required, worksheetRowHeight(value, width, format?.fontSize ?? fontSize, format ?? base));
      if (required >= limit) break;
    }
    reduced ||= required >= limit;
    const height = Math.min(required, limit);
    heights.push(height);
    if (bold) {
      repeatedHeight += height;
      const body = repeatRows < verticalTracks.length ? minimumRow : 0;
      if (repeatedHeight + body > tableHeight) throw new WorksheetSlideLayoutError('rowHeadings', 'headingCapacity');
    }
    if (shouldYield()) await pause();
  }

  const vertical = [...tableBands(heights, tableHeight, { repeat: repeatRows, breaks: rowBreaks })];
  const rowBandAt = (index) => vertical[Math.floor(index / horizontal.length)];
  const columnBandAt = (index) => horizontal[index % horizontal.length];
  const rowAt = (index) => grid ? printGridPosition(grid.rows, sourceRow(index)) : row + sourceRow(index);
  const columnAt = (index) => grid ? printGridPosition(grid.columns, sourceColumn(index)) : column + sourceColumn(index);
  function rangeAxis(band, position, start, end = Infinity) {
    const first = band.first || !grid ? position(band.first) : start;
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
      return normalizeLineBreaks(cells[sourceRow(r)][sourceColumn(c)]);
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
      repeatedRows: bandLabel(rowAt, detachedRows ? repeatRows : y.repeated, (index) => index + 1),
      repeatedColumns: bandLabel(columnAt, detachedColumns ? repeatColumns : x.repeated, columnName),
      manualRow: y.manual ? rowAt(y.first) + 1 : null, manualColumn: x.manual ? columnName(columnAt(x.first)) : '' };
  }
  return { title: name, count: vertical.length * horizontal.length, horizontal: horizontal.length,
    vertical: vertical.length, reduced, hiddenTracks, hasFormatting: Boolean(formats), conditionalIncomplete, box, rangeAt, slideAt };
}
