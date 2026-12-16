import { address, readRange } from '../spreadsheet/cells.js';

export const worksheetMeasures = Object.freeze(['rows', 'columns', 'headerRows', 'dataRows', 'populatedDataRows', 'populatedDataColumns']);

export function worksheetLocation(snapshot, range = snapshot.range) {
  return { kind: 'workbook', documentId: snapshot.documentId, revision: snapshot.revision,
    name: snapshot.name, sheet: snapshot.sheet, range };
}

function containsRange(outer, inner) {
  return inner.top >= outer.top && inner.bottom <= outer.bottom && inner.left >= outer.left && inner.right <= outer.right;
}

export function worksheetRangeContains(outer, inner) {
  return containsRange(readRange(outer), readRange(inner));
}

function worksheetScope(snapshot, range) {
  if (range === undefined) {
    return { target: worksheetLocation(snapshot), left: snapshot.left, rows: snapshot.rows,
      headerRows: Number(snapshot.header === true) };
  }
  if (typeof range !== 'string' || !range.length || range.length > 28) return null;
  let area;
  try { area = readRange(range); } catch { return null; }
  const granted = readRange(snapshot.range);
  if (!containsRange(granted, area)) return null;
  const start = address(area.top, area.left);
  const end = address(area.bottom, area.right);
  const left = area.left - snapshot.left;
  const right = area.right - snapshot.left + 1;
  const rows = snapshot.rows.slice(area.top - granted.top, area.bottom - granted.top + 1)
    .map(({ row, cells }) => ({ row, cells: cells.slice(left, right) }));
  return { target: worksheetLocation(snapshot, start === end ? start : start + ':' + end),
    scopeRange: snapshot.range, left: area.left, rows, headerRows: Number(snapshot.header === true && area.top === granted.top) };
}

export function worksheetContent(snapshot, range) {
  const slice = worksheetScope(snapshot, range);
  return slice && { status: 'direct', ...slice };
}

export function inspectWorksheetScope(snapshot, range) {
  const slice = worksheetScope(snapshot, range);
  if (!slice) return null;
  const { rows, left: _left, headerRows, ...location } = slice;
  const columns = rows[0]?.cells.length ?? 0;
  const populatedColumns = new Set();
  let populatedDataRows = 0;
  for (const { cells } of rows.slice(headerRows)) {
    let populated = false;
    cells.forEach((cell, index) => {
      if (cell?.text || cell?.formula != null) {
        populated = true;
        populatedColumns.add(index);
      }
    });
    if (populated) populatedDataRows++;
  }
  return { status: 'direct', ...location, method: 'worksheet-dimensions',
    dimensions: { rows: rows.length, columns, headerRows, dataRows: rows.length - headerRows,
      populatedDataRows, populatedDataColumns: populatedColumns.size } };
}
