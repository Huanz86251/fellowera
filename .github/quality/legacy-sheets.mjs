// Encode known text independently of TextDecoder and compare both worksheet readers.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import iconv from 'iconv-lite';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';

const samples = [
  ['ja-JP', 'shift_jis', ['東京（本社）', '予算（円）', '単価（税込）', '東京、京都、大阪。', '「京都」', '売上：￥５００']],
  ['zh-Hant', 'big5', ['臺北（總部）', '「台中」', '單價（含稅）']],
  ['zh-CN', 'gb18030', ['北京（总部）', '单价（含税）', '上海、广州。']],
  ['ko-KR', 'euc-kr', ['서울（본사）', '부산', '단가']],
  ['en-US', 'windows-1252', ['München', 'Café – £20']],
  ['ru-RU', 'windows-1251', ['Москва', 'Пермь']],
];

const failures = [];
let count = 0;
for (const [locale, encoding, labels] of samples) {
  for (const label of labels) {
    for (const [ext, delimiter] of [['csv', ','], ['tsv', '\t']]) {
      const prefix = 'id' + delimiter + 'data\r\n0001' + delimiter;
      const text = prefix + label;
      const bytes = iconv.encode(text, encoding);
      assert.equal(iconv.decode(bytes, encoding), text, encoding);
      const file = new File([bytes], 'branch.' + ext);
      const languages = [locale, 'en-US'];
      const { book, info } = await Workbook.open(file, undefined, languages);
      const preview = await openSheetPreview(file, languages);
      const window = await preview.previewWindow(0, { row: 1, column: 0, rows: 1, columns: 2 });
      const cell = book.value({ row: 1, col: 1 }).text;
      assert.equal(await book.save(), file);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
      assert.equal(await (await book.utf8Copy({ encoding })).blob.text(), text);
      assert.equal(window.cells[0][0], '0001');
      count++;
      if (info.textEncoding !== encoding || cell !== label || window.cells[0][1] !== label) {
        failures.push({ locale, ext, encoding: info.textEncoding, label, cell, preview: window.cells[0][1] });
      }
    }
  }
}
assert.deepEqual(failures, []);
console.log('iconv-lite matched', count, 'CSV and TSV files in the grid, preview and UTF-8 copy.');
