import { parseDecimal, roundedDecimal } from '../evidence/decimal.js';

export { worksheetDecimalLimit, validWorksheetDecimalPlaces } from './tableLimits.js';
export const worksheetDisplayDecimal = /^[+-]?\d{1,40}\.\d{1,40}$/u;

function displayedDecimal(value, places) {
  return places !== undefined && value.length - value.indexOf('.') - 1 > places ? roundedDecimal(parseDecimal(value), places) : value;
}

export function worksheetDraftRows(rows, decimalCells) {
  if (!rows || !decimalCells) return rows;
  return rows.map((row, index) => {
    const cells = decimalCells[index];
    if (!cells?.length) return row;
    const values = row.slice();
    for (const column of cells) values[column] = { decimal: row[column] };
    return values;
  });
}

export function worksheetDraftCell(cell, places) {
  return typeof cell === 'string' ? cell : displayedDecimal(cell.decimal, places);
}

export function worksheetDisplayRows(rows, decimalCells, places) {
  if (!rows || !decimalCells?.length || places === undefined) return rows;
  return rows.map((row, index) => {
    const cells = decimalCells[index];
    if (!cells?.length) return row;
    const display = row.slice();
    for (const column of cells) display[column] = displayedDecimal(row[column], places);
    return display;
  });
}
