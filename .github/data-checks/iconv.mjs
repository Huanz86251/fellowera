// GNU iconv supplies independent source bytes and validates UTF-8 exports.
// Keep GBK examples in the common subset of glibc and the web decoder.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { webLocales } from '../../src/app/web-locales.js';
import { bomlessTsvEncoding } from '../../src/shared/tabular.js';
import { openDocument } from '../../src/data/document.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { openSheetPreview } from '../../src/spreadsheet/sheet-preview.js';
import { readChunkBytes } from '../../src/data/lines.js';
import { convertJsonArrayToLines } from '../../src/data/json-array-intake.js';

const transcode = (input, from, to) => execFileSync('iconv', ['-f', from, '-t', to],
  { input, stdio: 'pipe', timeout: 10000, maxBuffer: 12 * 1024 * 1024 });
const encode = (text, encoding) => transcode(Buffer.from(text), 'utf-8', encoding);
const decode = (bytes) => transcode(bytes, 'utf-8', 'utf-8').toString();
const file = (bytes) => new File([bytes], 'stations.json');
const exported = async (doc) => JSON.parse(decode(await doc.export().bytes()).replace(/^\uFEFF/u, ''));

for (const [encoding, mark, word] of [
  ['utf-8', '\ufeff', '🌊 Coast'],
  ['utf-16le', '\ufeff', '🌊 Coast'],
  ['utf-16be', '\ufeff', '🌊 Coast'],
  ['iso-8859-1', '', '\x80\x85\u00a0café'],
  ['gbk', '', '乗中文'], // The second byte of 乗 is 0x5c, also an ASCII backslash.
]) {
  const values = [{ id: '00042', note: word + ' ] " \\ ', active: true }, [null, 23]];
  const json = JSON.stringify(values, null, 2).replaceAll('\n', '\r\n') + '\r\n';
  const bytes = encode(mark + json, encoding);
  assert.equal(transcode(bytes, encoding, 'utf-8').toString(), mark + json);
  const options = { encoding: mark ? 'auto' : encoding };
  const doc = await openDocument(file(bytes), 'json', undefined, options);
  assert.equal(doc.info.encoding, encoding);
  assert.deepEqual(Buffer.from(await doc.export().bytes()), bytes);
  const { blob } = await doc.convert({ scope: 'file', format: 'compact' });
  assert.deepEqual(JSON.parse(decode(await blob.bytes())), values);
  await doc.edit({ ref: { path: [0, 'active'] }, edit: { action: 'set', text: 'false' } });
  const edited = structuredClone(values);
  edited[0].active = false;
  assert.deepEqual(await exported(doc), edited);
  doc.undo();
  assert.deepEqual(Buffer.from(await doc.export().bytes()), bytes);
  doc.redo();
  assert.deepEqual(await exported(doc), edited);

  const original = await convertJsonArrayToLines(file(bytes), undefined, options);
  const expected = await original.file.bytes();
  assert.deepEqual(decode(expected).trimEnd().split('\n').map(line => JSON.parse(line)), values);
  // Place a chunk break after one byte or the first UTF-16 surrogate.
  const unit = encoding.startsWith('utf-16') ? 2 : 1;
  const needle = encode(word, encoding);
  const padding = (readChunkBytes - unit - bytes.indexOf(needle)) / unit;
  const split = encode(mark + ' '.repeat(padding) + json, encoding);
  assert.equal(split.indexOf(needle), readChunkBytes - unit);
  const streamed = await convertJsonArrayToLines(file(split), undefined, options);
  assert.equal(streamed.records, 2);
  assert.deepEqual(await streamed.file.bytes(), expected);
}

for (const [encoding, hex] of [
  ['utf-8', '5b22f09f'], ['utf-16le', 'fffe5b0022003cd8'], ['utf-16be', 'feff005b0022d83c'], ['gbk', '5b2281'],
]) {
  const bytes = Buffer.from(hex, 'hex');
  assert.throws(() => transcode(bytes, encoding, 'utf-8'), { status: 1 });
  const error = { issue: 'json-intake-encoding', details: { encoding } };
  await assert.rejects(openDocument(file(bytes), 'json', undefined, { encoding }), error);
  await assert.rejects(convertJsonArrayToLines(file(bytes), undefined, { encoding }), error);
}
console.log('GNU iconv verified five JSON encodings across edits, undo, redo and chunk breaks, plus four truncated inputs.');

// Only the separators and quote marks need to be ASCII. The same text must
// survive a real worksheet edit in both byte orders without adding a BOM.
const tables = [
  [['名称', '数量'], ['東京', '一'], ['大阪', '二']],
  [['الاسم', 'المدينة'], ['بدر', 'مصر'], ['عمر', 'مكة']],
  [['नाम', 'शहर'], ['कृष्ण', 'दिल्ली'], ['राम', 'मुंबई']],
  [['이름', '지점'], ['서울', '강남'], ['부산', '수영']],
  [['שם', 'עיר'], ['אור', 'יפו'], ['יאיר', 'חיפה']],
  [['Title', 'Note'], ['東京', '佐藤\t"太郎"'], ['京都', '東山\n清水寺']],
];
const quote = text => /["\t\r\n]/u.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
const tsv = (rows, eol) => rows.map(row => row.map(quote).join('\t')).join(eol);
for (const rows of tables) {
  for (const encoding of ['utf-16le', 'utf-16be']) {
    for (const eol of ['\n', '\r\n']) {
      const input = new File([encode(tsv(rows, eol), encoding)], 'regional.tsv');
      const { book, info } = await Workbook.open(input);
      assert.equal(info.textEncoding, encoding, rows[0][0]);
      const preview = await openSheetPreview(input);
      const area = { row: 0, column: 0, rows: 3, columns: 2, fullText: true };
      assert.deepEqual((await preview.previewWindow(0, area)).cells, rows);
      book.edit({ row: 2, col: 0, text: rows[1][0] });
      const expected = structuredClone(rows);
      expected[2][0] = rows[1][0];
      const bytes = await (await book.save()).bytes();
      assert.equal(transcode(bytes, encoding, 'utf-8').toString(), tsv(expected, '\r\n') + '\r\n');
    }
  }
}
console.log('GNU iconv verified 24 BOMless UTF-16 worksheet imports, previews and edited exports.');

// In some calendars the bytes for a month label also form valid UTF-8
// full of control characters. Rotate the starting month to vary the sample.
let grids = 0;
for (const { tag } of webLocales) {
  const dates = new Intl.DateTimeFormat(tag, { calendar: 'gregory', month: 'long', timeZone: 'UTC' });
  const labels = Array.from({ length: 12 }, (_, i) => dates.format(Date.UTC(2026, i, 8)));
  for (let first = 0; first < 12; first++) {
    const rows = Array.from({ length: 6 }, (_, i) =>
      labels[(first + 2 * i) % 12] + '\t' + labels[(first + 2 * i + 1) % 12]);
    for (const count of [2, 3, 6]) {
      for (const eol of ['\n', '\r\n']) {
        const bytes = Buffer.from(rows.slice(0, count).join(eol), 'utf16le');
        assert.equal(bomlessTsvEncoding(bytes, bytes.length), 'utf-16le', tag + ' month ' + (first + 1));
        assert.equal(bomlessTsvEncoding(bytes.swap16(), bytes.length), 'utf-16be', tag + ' month ' + (first + 1));
        grids += 2;
      }
    }
  }
}
console.log('Checked', grids, 'month grids from ICU in', webLocales.length, 'locales.');
