import { readFile, writeFile } from 'node:fs/promises';
import { argv } from 'node:process';
import { Workbook } from '../../src/spreadsheet/book.js';

const path = argv[2];
const file = new File([await readFile(path)], 'contacts.csv');
const { book, info } = await Workbook.open(file);
const { blob } = await book.convert({
  format: 'xlsx', scope: 'sheet', header: true, decimal: '.',
  columnTypes: { revision: info.revision, textColumns: [] },
});
await writeFile(path.replace(/\.csv$/u, '.xlsx'), new Uint8Array(await blob.arrayBuffer()));
