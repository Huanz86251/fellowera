import { previewPrefix } from '../shared/text-segments.js';
import { maxText, stringCell, worksheetWindowText } from '../spreadsheet/cells.js';
import { makeExcel } from '../spreadsheet/ooxml.js';
import { drawioPlainText } from './drawio-style.js';
import { tableWindow } from './model.js';

function tableText(cell) {
  return drawioPlainText(cell.value, cell.style.html === '1', undefined, { preserveWhitespace: true });
}

function tableLayout(table, rows, grid) {
  if (rows.length > tableWindow.rows || grid[0].length > tableWindow.columns) return undefined;
  const size = (cell, axis) => Number(cell.geometry?.attrs[axis]);
  const rowSizes = rows.map((row) => size(row, 'height'));
  const columnSizes = grid[0].map((cell) => size(cell, 'width'));
  const height = rowSizes.reduce((sum, length) => sum + length, 0);
  const width = columnSizes.reduce((sum, length) => sum + length, 0);
  const header = Number(table.style.startsize ?? rows[0].geometry?.attrs.y ?? 0);
  if (![height, width, header].every(Number.isFinite) || header < 0 ||
      [...rowSizes, ...columnSizes].some((part) => !Number.isFinite(part) || part <= 0) ||
      grid.some((row) => row.some((cell, index) => !(Math.abs(size(cell, 'width') - columnSizes[index]) < .01)))) return undefined;
  return { header: header / (header + height), rows: rowSizes.map((size) => size / height), columns: columnSizes.map((size) => size / width) };
}

export function drawioWorksheetTables(cells, terminals) {
  const children = new Map();
  for (const cell of cells.values()) {
    if (!children.has(cell.parent)) children.set(cell.parent, []);
    children.get(cell.parent).push(cell);
  }
  const tables = new Map();
  const internal = new Set();
  const simple = (cell) => cell.vertex && cell.visible && !cell.collapsed && !cell.link && !cell.geometry?.attrs.relative &&
    !terminals.has(cell.key) && Number(cell.style.rotation ?? 0) === 0 &&
    ['rowspan', 'colspan'].every((key) => Number(cell.style[key] ?? 1) === 1);
  for (const table of cells.values()) {
    if (!table.vertex || table.collapsed || table.style.shape !== 'table' || table.style.childlayout !== 'tableLayout' ||
        Number(table.style.rotation ?? 0)) continue;
    const rows = children.get(table.key);
    if (!rows?.length || rows.some((row) => !simple(row) || row.style.shape !== 'tableRow' || row.value?.trim())) continue;
    const grid = rows.map((row) => children.get(row.key) ?? []);
    const width = grid[0].length;
    if (!width || !grid.every((row) => row.length === width && row.every((cell) =>
      simple(cell) && !children.has(cell.key) && ['partialRectangle', 'rectangle', undefined].includes(cell.style.shape)))) continue;
    const values = grid.map((row) => row.map(tableText));
    if (values.some((row) => row.some((value) => value.length > maxText))) continue;
    tables.set(table.key, { values, layout: tableLayout(table, rows, grid) });
    for (const cell of [...rows, ...grid.flat()]) internal.add(cell.key);
  }
  return { tables, internal };
}

export function drawioWorksheetPreview({ values, layout }) {
  const totalRows = values.length, totalColumns = values[0].length;
  const clipped = [];
  const cells = values.slice(0, tableWindow.rows).map((row, r) =>
    row.slice(0, tableWindow.columns).map((text, c) => worksheetWindowText(text, false, clipped, r, c)));
  return { row: 0, column: 0, totalRows, totalColumns, cells, ...(layout && { layout }), ...(clipped.length && { clipped }) };
}

const tabKey = (name) => name.normalize().toLowerCase().toUpperCase();

function tableSheetName(label, index, used) {
  // XML readers fold literal line breaks and tabs into spaces in name attributes.
  // A literal _xHHHH_ also expands to 13 characters in workbook XML.
  const clean = label.replace(/[\\/:*?\[\]\r\n\t]|_(?=x[\da-f]{4}_)/gi, ' ').replace(/^[\s']+/u, '');
  const fallback = 'Table ' + (index + 1);
  const base = previewPrefix(clean, 31).replace(/[\s']+$/u, '') || fallback;
  const key = tabKey(base);
  for (let next = used.get(key) ?? 1; ; next++) {
    const suffix = next === 1 ? '' : ' (' + next + ')';
    const name = (previewPrefix(base, 31 - suffix.length).trimEnd() || fallback) + suffix;
    const candidate = tabKey(name);
    if (used.has(candidate)) continue;
    used.set(candidate, 2);
    used.set(key, next + 1);
    return name;
  }
}

export async function drawioWorksheetWorkbook(name, tables, signal) {
  // Excel reserves History for change tracking.
  const used = new Map([['HISTORY', 2]]);
  const sheets = tables.map(({ label, values }, index) => {
    const sheetName = tableSheetName(label, index, used);
    return { sheetName, width: values[0].length,
      rows: (function* () {
        for (const row of values) {
          signal.throwIfAborted();
          yield row.map((text) => stringCell(text) ?? { type: 's', raw: '' });
        }
      })() };
  });
  return makeExcel({ name, sheets });
}
