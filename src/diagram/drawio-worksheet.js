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
  return { row: 0, column: 0, totalRows, totalColumns, ...(layout && { layout }),
    cells: values.slice(0, tableWindow.rows).map((row) => row.slice(0, tableWindow.columns).map((text) => worksheetWindowText(text))) };
}

export async function drawioWorksheetWorkbook(name, tables, signal) {
  const used = new Set();
  const sheets = tables.map(({ label, values }, index) => {
    const base = label.replace(/[\\/:*?\[\]]/g, ' ').trim().replace(/^'+|'+$/g, '').trim();
    let sheetName = base.slice(0, 31) || 'Table ' + (index + 1);
    for (let next = 2; used.has(sheetName.toLowerCase()); next++) {
      const suffix = ' (' + next + ')';
      sheetName = base.slice(0, 31 - suffix.length) + suffix;
    }
    used.add(sheetName.toLowerCase());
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
