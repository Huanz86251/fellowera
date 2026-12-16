export const tableRowLimit = 36;
export const longtableRowLimit = 240;
export const tableColumnLimit = 10;
export const worksheetSourceColumnLimit = 64;
export const worksheetDecimalLimit = 12;

export function validWorksheetColumns(columns, sourceWidth, tableWidth) {
  if (!Array.isArray(columns) || columns.length !== tableWidth || tableWidth < 1 || tableWidth > tableColumnLimit) return false;
  const used = [...columns].filter((column) => column !== null);
  return used.length > 0 && new Set(used).size === used.length &&
    used.every((column) => Number.isInteger(column) && column >= 0 && column < sourceWidth);
}

export function validWorksheetDecimalPlaces(places) {
  return Number.isInteger(places) && places >= 0 && places <= worksheetDecimalLimit;
}
