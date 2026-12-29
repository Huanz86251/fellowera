// Exercise the diagram importer's workbook path. Send only synthetic output to ExcelJS.
import { Buffer } from 'node:buffer';
import { drawioWorksheetWorkbook } from '../../src/diagram/drawio-worksheet.js';

const boundary = 'A'.repeat(29) + '😀';
const clipped = 'B'.repeat(30);
const cases = [
  [boundary, boundary, ['0017', '=SUM(A1:A5)', '  spaces  ', 'crème & <lab>']],
  ["'O'Brien & Co'", "O'Brien & Co", ['日本語', 'قهوة', 'e\u0301', '👩🏽‍🔬']],
  ['Transport', 'Transport', ['A\nB', 'A\tB', 'a'.repeat(32765) + '😀']],
  ['transport', 'transport (2)', ['=3+5', "'quoted"]],
  ['History', 'History (2)', ['001', '=X1']],
  ['North\nWest', 'North West', ['first']],
  ['north west', 'north west (2)', ['second']],
  [clipped + '📎', clipped, ['saved']],
  [clipped + "'s", 'B'.repeat(27) + ' (2)', ['quoted']],
  ['A\u030Aland', 'A\u030Aland', ['original']],
  ['Åland', 'Åland (2)', ['duplicate']],
];
const tables = cases.map(([label, , row]) => ({ label, values: [row] }));
const { blob } = await drawioWorksheetWorkbook('tables.xlsx', tables, new AbortController().signal);
console.log(JSON.stringify({
  xlsx: Buffer.from(await blob.arrayBuffer()).toString('base64'),
  names: cases.map(([, name]) => name),
  rows: cases.map(([, , row]) => row),
}));
