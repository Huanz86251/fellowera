import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { webLocales } from '../src/app/web-locales.js';
import { Workbook } from '../src/spreadsheet/book.js';
import { missingFormulaNotice } from '../src/shared/formula-notice.js';
import { makeExcel } from '../src/spreadsheet/ooxml.js';

async function formulaFile(uncached) {
  const { blob } = await makeExcel({ rows: [[{ type: 's', raw: 'Results' }]], width: 1 });
  const reader = new ZipReader(new BlobReader(blob));
  const writer = new ZipWriter(new BlobWriter());
  try {
    for (const entry of await reader.getEntries()) {
      let xml = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/worksheets/sheet1.xml') xml = xml.replace('</sheetData>',
        '<row r="2"><c r="A2" t="str"><f>IF(1=1,"","no")</f><v/></c><c r="B2"><f>1-1</f><v>0</v></c></row>' +
        (uncached ? '<row r="9"><c r="C9"><f>3*7</f><v></v></c></row>' : '') + '</sheetData>');
      await writer.add(entry.filename, new TextReader(xml));
    }
    return new File([await writer.close()], 'results.xlsx');
  } finally { await reader.close(); }
}

test('flags a missing formula result beyond the five sample rows only inside the selected range', async () => {
  const { book, info } = await Workbook.open(await formulaFile(true));
  assert.equal(info.missingFormulaCell, 'C9');
  const preview = { physical: true, offset: 0, left: 0, columns: 3, count: 5, printRows: 9 };
  const result = book.window(preview);
  assert.equal(result.rows.length, 5);
  assert.equal(result.missingFormulaCell, 'C9');
  assert.equal(book.window({ ...preview, columns: 2 }).missingFormulaCell, undefined);
  assert.equal(book.window({ ...preview, printRows: 8 }).missingFormulaCell, undefined);
  assert.equal(book.readTable({ range: 'A1:C9' }).missingFormulaCell, 'C9');
  assert.equal(book.readTable({ range: 'A1:B9' }).missingFormulaCell, undefined);
  assert.equal((await Workbook.open(await formulaFile(false))).info.missingFormulaCell, undefined);
});

const openCsv = csv => Workbook.open(new File([csv], 'prices.csv'));

test('suggests a different decimal separator without converting until it is chosen', async () => {
  const { book, info } = await openCsv('ID,qty,price_eur,order_id\n0001,9,"3,66",9007199254740994\n0002,7,"20,32",9007199254740995');
  const options = { scope: 'sheet', header: true, decimal: '.', revision: info.revision };
  const review = book.previewColumnTypes({ ...options, suggestDecimal: true });
  assert.deepEqual(review.suggestion, { col: 2, label: 'price_eur', example: '3,66', separator: ',' });
  assert.deepEqual(review.columns, book.previewColumnTypes(options));
  assert.deepEqual(review.columns.map(c => c.col), [1]);
  for (const decimal of ['.', ',']) {
    const { blob } = await book.convert({ ...options, decimal, format: 'xlsx', columnTypes: { revision: info.revision } });
    const { book: saved } = await Workbook.open(new File([blob], 'converted.xlsx'));
    assert.deepEqual([0, 2, 3].map(col => [saved.get(1, col).type, saved.get(1, col).raw]),
      [['s', '0001'], decimal === ',' ? ['n', '3.66'] : ['s', '3,66'], ['s', '9007199254740994']]);
  }
});

test('keeps ambiguous grouping, leading zeroes, mixed formats and identifiers out of decimal suggestions', async () => {
  const { book, info } = await openCsv('a,b,c,d,member_id,e\n"1,234","01,25","3,66","4,90","4,77","1,00"\n"1,32","1,25",3.66,"1,234","2,44",text');
  const options = { scope: 'sheet', header: true, decimal: '.', revision: info.revision, suggestDecimal: true };
  assert.equal(book.previewColumnTypes(options).suggestion, undefined);
  const reverse = await openCsv('unit,price\nkg,3.66\nmg,10');
  assert.equal(reverse.book.previewColumnTypes({ ...options, revision: reverse.info.revision, decimal: ',' }).suggestion.separator, '.');
});

test('preserves catalog ID columns without excluding adjacent metrics from numeric conversion', async () => {
  const labels = [
    'ISBN', 'ISBN10', 'ISBN-13', 'ISSN', 'e-ISSN', 'pISSN', 'GTIN', 'GTIN8', 'GTIN_12', 'GTIN-13', 'GTIN 14',
    'EAN', 'EAN-8', 'ＥＡＮ－１３', 'UPC', 'UPC-A', 'UPC_E', 'Barcode',
  ];
  const metrics = ['ISBN price', 'EAN count', 'GTIN-15', 'UPC sales', 'Barcode scans', 'EAN-13 quantity'];
  const header = labels.concat(metrics);
  const { book, info } = await openCsv(header.join(',') + '\n' + header.map(() => '12345678').join(','));
  const columns = book.previewColumnTypes({ scope: 'sheet', header: true, decimal: '.', revision: info.revision });
  assert.deepEqual(columns.map(column => column.label), metrics);
});

test('worksheet guidance has both translations and placeholders in every additional language', async () => {
  const formula = missingFormulaNotice((_, english) => english, 'A1');
  for (const { id, base } of webLocales) {
    if (id === base) continue;
    const path = new URL('../src/app/locales/' + id + '.json', import.meta.url);
    const { messages } = JSON.parse(await readFile(path, 'utf8'));
    assert.ok(messages[formula]?.includes('{cell}'), id);
    assert.ok(messages['Use {example} for this export']?.includes('{example}'), id);
  }
});
