import { webLink } from '../data/json.js';
import { containsCell, coordinates, keyOf, maxColumns, maxRows, readRange } from './cells.js';
import { hiddenPrintTracks } from './print-layout.js';

const on = (value) => /^(?:1|true)$/u.test(value);
const relationId = (attributes) => Object.entries(attributes).find(([name]) => name.endsWith(':id'))?.[1];

function ranges(values) {
  const result = [];
  for (const value of values) {
    const previous = result.at(-1);
    if (previous && value === previous[1] + 1) previous[1] = value;
    else result.push([value, value]);
  }
  return result;
}

function split(value, maximum) {
  const size = Number(value);
  return Number.isInteger(size) && size >= 0 && size <= maximum ? size : 0;
}

export function collectWorksheetGrid() {
  const hiddenRows = new Set();
  const hiddenColumns = new Uint8Array(maxColumns);
  const columnWidths = [];
  const merges = [];
  const links = [];
  const drawings = [];
  let frozenRows = 0;
  let frozenColumns = 0;
  let pane = false;

  return {
    open({ kind, tag: { attributes: a } }, stack) {
      const group = stack[1]?.kind;
      if (!pane && stack.length === 3 && group === 'sheetViews' && stack[2].kind === 'sheetView' && kind === 'pane') {
        pane = true;
        if (a.state === 'frozen' || a.state === 'frozenSplit') {
          frozenRows = split(a.ySplit, maxRows);
          frozenColumns = split(a.xSplit, maxColumns);
        }
      }
      if (stack.length === 2 && group === 'hyperlinks' && kind === 'hyperlink' && a.ref) {
        const id = relationId(a);
        if (!id) return;
        try { links.push({ id, area: readRange(a.ref) }); }
        catch { /* A malformed optional link does not affect worksheet cells. */ }
      }
      if (stack.length === 1 && kind === 'drawing') {
        const id = relationId(a);
        if (id && !drawings.includes(id)) drawings.push(id);
      }
    },
    column({ min, max, width, hidden }) {
      const first = Number(min) - 1;
      const last = Number(max) - 1;
      if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first || last >= maxColumns) return;
      const size = Number(width);
      hiddenColumns.fill(on(hidden) || size === 0 ? 1 : 0, first, last + 1);
      if (Number.isFinite(size) && size > 0) columnWidths.push([first, last, size]);
    },
    row(row, { hidden, ht }) {
      if (on(hidden) || Number(ht) === 0) hiddenRows.add(row);
      else hiddenRows.delete(row);
    },
    hiddenCell(row, column) {
      return hiddenRows.has(row) || hiddenColumns[column] === 1;
    },
    hasHiddenRows(first, last) {
      for (const row of hiddenRows) if (row >= first && row <= last) return true;
      return false;
    },
    hiddenTracks(grid) {
      return hiddenPrintTracks(grid, (row) => hiddenRows.has(row), (col) => hiddenColumns[col] === 1);
    },
    merge(range) {
      if (range.top !== range.bottom || range.left !== range.right) merges.push(range);
    },
    drawings,
    get linked() { return links.length > 0; },
    snapshot(height, width, relations, drawingCounts) {
      const rows = [...hiddenRows].filter((row) => row < height).sort((a, b) => a - b);
      const columns = [];
      for (let col = 0; col < width; col++) if (hiddenColumns[col]) columns.push(col);
      const singleLinks = new Map();
      const linkRanges = [];
      for (const { id, area } of links) {
        const target = relations.get(id);
        const href = target?.kind === 'hyperlink' && webLink(target.href ?? '');
        if (!href) continue;
        if (area.top === area.bottom && area.left === area.right) singleLinks.set(keyOf(area.top, area.left), href);
        else linkRanges.push({ ...area, href });
      }
      return {
        grid: { hiddenRows: ranges(rows), hiddenColumns: ranges(columns), hiddenRowCount: rows.length,
          hiddenColumnCount: columns.length, frozenRows: Math.min(frozenRows, height), frozenColumns: Math.min(frozenColumns, width),
          merges, columnWidths, ...drawingCounts },
        hyperlink: (row, col) => singleLinks.get(keyOf(row, col)) ?? linkRanges.find((range) => containsCell(range, row, col))?.href,
      };
    },
  };
}

export function worksheetComments(xml, scan) {
  const comments = new Map();
  let key;
  let note = '';
  scan(xml, {
    open({ kind, tag: { attributes: a } }, stack) {
      if (kind !== 'comment' || stack[1]?.kind !== 'commentList') return;
      const at = coordinates(a.ref);
      key = at ? keyOf(at.row, at.col) : undefined;
      note = '';
    },
    text(value, stack) {
      if (key !== undefined && stack.at(-1)?.kind === 't' && note.length < 1024) note += value.slice(0, 1024 - note.length);
    },
    close({ kind }) {
      if (kind === 'comment' && key !== undefined) { comments.set(key, note); key = undefined; }
    },
  });
  return comments;
}

export function worksheetDrawingCounts(xml, scan, counts) {
  scan(xml, { open({ kind }, stack) {
    if (kind === 'chart' && stack.some((entry) => entry.kind === 'graphicFrame')) counts.charts++;
    if (kind === 'pic' && /Anchor$/u.test(stack.at(-1)?.kind)) counts.images++;
  } });
}
