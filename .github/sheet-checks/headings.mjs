// Send the exported bytes to independent readers, including the actual UTF-8 BOM.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { openDocument } from '../../src/data/document.js';
import { Workbook } from '../../src/spreadsheet/book.js';

const encode = async blob => Buffer.from(await blob.arrayBuffer()).toString('base64');
for (const records of await json(stdin)) {
  for (const lines of [false, true]) {
    const source = lines ? records.map(row => JSON.stringify(row)).join('\r\n') : JSON.stringify(records);
    const doc = await openDocument(new File([source], lines ? 'input.jsonl' : 'input.json'), 'auto');
    const direct = await doc.convert({ format: 'csv', scope: 'file' });
    const native = await doc.convert({ format: 'xlsx', scope: 'file' });
    const { book } = await Workbook.open(new File([native.blob], 'copy.xlsx'));
    book.query({ header: true });
    const output = { direct: await encode(direct.blob), native: await encode(native.blob) };
    for (const format of ['csv', 'tsv']) {
      const { blob, written } = await book.convert({ scope: 'view', format, header: true, clean: { keepHeader: true } });
      assert.equal(written, records.length + 1);
      output[format] = await encode(blob);
    }
    console.log(JSON.stringify(output));
  }
}
