import { spreadsheetNumber } from '../shared/tabular.js';

export { spreadsheetNumber as extractedNumber };

const headerText = (cell) => cell.text.trim().replace(/\s+/gu, ' ');
const measureHeader = /^(?:qty\.?|quantity|count|unit price|price|amount|subtotal|total|tax|数量|单价|單價|金额|金額|小计|小計|合计|合計|税额|稅額)$/iu;

function sameHeader(left, right) {
  return Boolean(left && right && left.length === right.length && left.filter((cell) => headerText(cell)).length >= 2 &&
    left.every((cell, col) => headerText(cell) === headerText(right[col])));
}

function joinTableGrids(records, { header, omitHeaders }) {
  const first = records[0].grid;
  const cells = [];
  const headerRows = new Set();
  let width = 0;
  let mixedColumns = false;
  records.forEach(({ grid }, index) => {
    const matches = sameHeader(first.cells[0], grid.cells[0]);
    width = Math.max(width, grid.columns.length + 1);
    if (index && (first.columns.length !== grid.columns.length || header && !matches)) mixedColumns = true;
    if (index && header && omitHeaders && matches) cells.push(...grid.cells.slice(1));
    else {
      if (header) headerRows.add(cells.length);
      cells.push(...grid.cells);
    }
  });
  const nativeRuled = records.every(({ recognized, input, ignored }) => !recognized && input?.rules && !ignored);
  return { width, cells, headerRows, mixedColumns, nativeRuled };
}

export function tableWorkbookPages(results, { byPage, layout = byPage ? 'page' : 'combined', header, omitHeaders }) {
  const available = results.filter((result) => result.included !== false && result.grid?.cells.length);
  if (!available.length) return [];
  const settings = { header, omitHeaders };
  if (layout === 'table') return available.map((record) =>
    ({ id: record.id, number: record.number, table: record.table, ...joinTableGrids([record], settings) }));
  if (layout === 'page') {
    const pages = new Map();
    for (const record of available) {
      const { number } = record;
      if (!pages.has(number)) pages.set(number, []);
      pages.get(number).push(record);
    }
    return [...pages].map(([number, grids]) => ({ number, ...joinTableGrids(grids, settings) }));
  }
  return [joinTableGrids(available, settings)];
}

export function suggestedTableNumbers({ cells, headerRows, mixedColumns, nativeRuled }, decimal) {
  const numbers = new Set();
  if (!nativeRuled || mixedColumns || !headerRows.has(0)) return numbers;
  const data = cells.filter((_, index) => !headerRows.has(index));
  if (data.length < 2) return numbers;
  // Treat only explicitly labelled measurements as numbers by default.
  // Numeric-looking codes can have meaningful zeros, punctuation, or width.
  cells[0].forEach((cell, column) => {
    if (cell.low || cell.crossing || cell.unread || !measureHeader.test(headerText(cell))) return;
    if (data.every((row) => {
      const value = row[column];
      return value && !value.low && !value.crossing && !value.unread && spreadsheetNumber(value.text, decimal) !== null;
    })) numbers.add(column);
  });
  return numbers;
}

export function tableWorkbookSheets(tables, { header, numericColumns, decimal, stringCell, combinedName, pageName, tableName, signal }) {
  return tables.map(({ id, number, table, cells, width, headerRows }) => {
    const numeric = numericColumns(id ?? number);
    const sheetName = number === undefined ? combinedName : table ? tableName(number, table) : pageName(number);
    const columnWidths = Array.from({ length: width }, () => 12);
    for (const row of cells) for (let col = 0; col < row.length; col++) {
      for (const line of row[col].text.split('\n')) {
        const length = line.length + (line.match(/[\u2e80-\uffef]/gu)?.length ?? 0);
        columnWidths[col] = Math.max(columnWidths[col], Math.min(48, length + 3));
      }
    }
    return { sheetName, width, layout: { columnWidths, header },
      rows: (function* () {
        for (let index = 0; index < cells.length; index++) {
          signal?.throwIfAborted();
          yield cells[index].map((cell, col) => {
            const isHeader = header && (index === 0 || headerRows?.has(index));
            const value = !isHeader && numeric?.has(col) ? spreadsheetNumber(cell.text, decimal) : null;
            return value === null ? stringCell(cell.text) : { type: 'n', raw: value };
          });
        }
      })() };
  });
}
