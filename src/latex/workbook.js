import { readRange } from '../spreadsheet/cells.js';
import { createWorksheetWorkerClient } from '../spreadsheet/locale-client.js';
import { tableColumnLimit, tableRowLimit } from './authoring.js';

const readerStopped = 'The workbook reader stopped.';

export async function openTable(file, signal, onProgress) {
  if (file.size > 24 * 1024 * 1024) throw new Error('Spreadsheet imports can be up to 24 MiB.');
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./workbook.worker.js', import.meta.url), { type: 'module' });
  const client = createWorksheetWorkerClient(worker, readerStopped);
  function close() {
    signal?.removeEventListener('abort', close);
    client.close();
  }
  signal?.addEventListener('abort', close, { once: true });
  async function read(action, data, progress) {
    try { return await client.call(action, data, progress); }
    catch (error) {
      if (error.message === readerStopped) throw new DOMException(readerStopped, 'WorkbookReaderError');
      throw error;
    }
  }
  try {
    const info = await read('open', { file }, onProgress);
    signal?.throwIfAborted();
    return {
      info,
      choose: (index) => read('sheet', { index }),
      range: (index, area, includeDecimals) => read('range', { index, ...area, includeDecimals }),
    };
  } catch (error) {
    close();
    throw error;
  }
}

export function tableRange(sheet, source, rowLimit = tableRowLimit, columnLimit = tableColumnLimit) {
  if (!sheet) throw new Error('Select a worksheet.');
  const range = readRange(source);
  if (!range || range.bottom >= sheet.height || range.right >= sheet.width) throw new Error('Enter a range inside the worksheet, such as A1:D10.');
  if (range.bottom - range.top >= rowLimit || range.right - range.left >= columnLimit)
    throw new Error('Choose a range of at most ' + rowLimit + ' rows and ' + columnLimit + ' columns.');
  return range;
}
