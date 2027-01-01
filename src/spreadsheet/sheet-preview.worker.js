import { maxCells, maxColumns, maxRows, projectionRowLimit } from './cells.js';
import { openSheetPreview } from './sheet-preview.js';
import { validatePrintGrids } from './print-layout.js';

let workbook;
let queue = Promise.resolve();
self.onmessage = ({ data: { id, action, payload } }) => {
  queue = queue.then(async () => {
    try {
      let value;
      if (action === 'open') {
        workbook = await openSheetPreview(payload.file, payload.languages);
        value = workbook.sheets.map(({ name, hidden }) => ({ name, hidden }));
      } else if (action === 'window' && workbook?.sheets[payload.index]) {
        const { row, column, rows, columns, fullText = false, includePrintLayout = false, visibilityEnd } = payload;
        if (![row, column, rows, columns].every(Number.isSafeInteger) || row < 0 || column < 0 || rows < 1 || rows > 64 ||
            columns < 1 || columns > 64 ||
            (visibilityEnd !== undefined && (!Number.isInteger(visibilityEnd) || visibilityEnd < row || visibilityEnd >= maxRows)) ||
            typeof fullText !== 'boolean' || typeof includePrintLayout !== 'boolean') {
          throw new Error('Invalid preview window.');
        }
        value = await workbook.previewWindow(payload.index, payload);
      } else if (action === 'range' && workbook?.sheets[payload.index]) {
        const { row, column, rows, columns, includeMerges = false, includeFormatting = false } = payload;
        if (![row, column, rows, columns].every(Number.isSafeInteger) || row < 0 || column < 0 || rows < 1 || columns < 1 ||
            row + rows > maxRows || column + columns > maxColumns || rows * columns > maxCells ||
            typeof includeMerges !== 'boolean' || typeof includeFormatting !== 'boolean') {
          throw new Error('Choose a workbook range with at most 1.5 million cells.');
        }
        value = await workbook.previewWindow(payload.index, { row, column, rows, columns, fullText: true, includeMerges, includeFormatting, sourceEncoding: payload.sourceEncoding });
        if (row + rows > value.totalRows || column + columns > value.totalColumns) {
          throw new Error('Choose a range inside the worksheet.');
        }
      } else if (action === 'printRanges' && workbook?.sheets[payload.index] && workbook.previewPrintRanges) {
        validatePrintGrids(payload.grids);
        value = await workbook.previewPrintRanges(payload.index, payload.grids, { includeFormatting: payload.includeFormatting === true });
      } else if (action === 'project' && workbook?.sheets[payload.index]) {
        const { first, last, columns, limit, includeNumbers = false, dateColumn } = payload;
        if (payload.includeHidden !== undefined && typeof payload.includeHidden !== 'boolean' ||
            typeof includeNumbers !== 'boolean' || ![first, last, limit].every(Number.isInteger) || first < 0 || last < first || last >= maxRows ||
            limit < 1 || limit > projectionRowLimit || !Array.isArray(columns) || !columns.length || columns.length > (includeNumbers ? 25 : 8) ||
            columns.some((column) => !Number.isInteger(column) || column < 0 || column >= maxColumns) || new Set(columns).size !== columns.length ||
            (dateColumn !== undefined && (!includeNumbers || !columns.includes(dateColumn)))) {
          throw new Error('Invalid worksheet row projection.');
        }
        value = await workbook.projectRows(payload.index, payload);
      } else throw new Error('Choose an existing worksheet.');
      self.postMessage({ id, value });
    } catch (error) {
      self.postMessage({ id, error: { name: error.name, message: error.message } });
    }
  });
};
