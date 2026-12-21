import { Workbook } from '../spreadsheet/book.js';
import { longtableRowLimit } from './authoring.js';
import { worksheetSourceColumnLimit } from './worksheetColumns.js';
import { worksheetDisplayDecimal } from './worksheetDisplay.js';

let book;
let pending = Promise.resolve();

self.addEventListener('message', ({ data: { id, action, payload } }) => {
  pending = pending.then(async () => {
    let value;
    if (action === 'open') {
      let lastPhase;
      let lastReport = 0;
      const result = await Workbook.open(payload.file, (progress) => {
        const now = performance.now();
        const complete = Number.isFinite(progress.total) && progress.read === progress.total;
        if (progress.phase !== lastPhase || complete || now - lastReport >= 90) {
          self.postMessage({ id, progress });
          lastPhase = progress.phase;
          lastReport = now;
        }
      }, payload.languages);
      book = result.book;
      value = result.info;
    } else if (action === 'sheet') {
      value = await book.select(payload);
    } else if (action === 'range') {
      const { top, bottom, left, right, index, includeDecimals } = payload;
      const { height, width } = await book.select({ index });
      if (![top, bottom, left, right].every(Number.isInteger) || top < 0 || left < 0 || bottom >= height || right >= width
        || bottom < top || right < left || bottom - top >= longtableRowLimit || right - left >= worksheetSourceColumnLimit)
        throw new Error('This cell range is too large or outside the worksheet.');
      const decimalCells = includeDecimals === true && book.format === 'xlsx' ? [] : undefined;
      const rows = Array.from({ length: bottom - top + 1 }, (_, row) => {
        const decimals = decimalCells && [];
        const values = Array.from({ length: right - left + 1 }, (_, col) => {
          const { text, cell, isoDate } = book.value({ row: row + top, col: col + left });
          if (decimals && cell?.type === 'n' && !isoDate && !cell.calendarStyle && worksheetDisplayDecimal.test(text)) decimals.push(col);
          return text;
        });
        decimalCells?.push(decimals);
        return values;
      });
      value = { rows, ...(decimalCells && { decimalCells }) };
    } else throw new Error('Unknown worksheet import action.');
    self.postMessage({ id, value });
  }).catch((error) => self.postMessage({ id, error: { name: error.name, message: error.message } }));
});
