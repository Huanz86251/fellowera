// Exercise the same clipboard and quick-edit paths as the browser, then save a real workbook.
import { stdin, stdout } from 'node:process';
import { json } from 'node:stream/consumers';
import { Workbook } from '../../src/spreadsheet/book.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';

const values = await json(stdin);
const rows = values.map(() => [{ type: 'n', raw: '1' }, { type: 'n', raw: '1' }]);
const { blob } = await makeExcel({ rows, width: 2 });
const { book } = await Workbook.open(new File([blob], 'percentages.xlsx'));
book.paste({ row: 0, col: 0, text: values.join('\n'), locale: 'en' });
book.paste({ row: 0, col: 1, text: values.map(value => value.replace('.', ',')).join('\n'), locale: 'de' });
book.edit({ row: 1, col: 1, type: 'auto', text: values[1], locale: 'en' });
stdout.write(await (await book.save()).bytes());
