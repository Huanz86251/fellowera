// Unicode default full folding compares strings by equivalence. A particular
// representative (e.g. uppercase Cherokee) is not part of the search API.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { prepareSearch } from '../../src/data/search.js';
import { filterPdfAttachments } from '../../src/pdf/pdf-attachments.js';
import { indexPageLabels, resolvePdfPageTarget } from '../../src/pdf/page-label-navigation.js';
import { Workbook } from '../../src/spreadsheet/book.js';

const decode = text => String.fromCodePoint(...text.split(' ').map(hex => Number.parseInt(hex, 16)));
const pairs = [];
let full = 0;
for (const line of (await readFile(process.argv[2], 'utf8')).split('\n')) {
  // S is for simple folding only. T is the locale-specific Turkic mapping.
  const fields = /^([A-F0-9]+); ([CF]); ([A-F0-9 ]+);/u.exec(line);
  if (!fields) continue;
  const [, code, status, mapping] = fields;
  const tag = 'U+' + code + '[';
  pairs.push([tag + decode(code) + ']', tag + decode(mapping) + ']']);
  if (status === 'F') full++;
}
assert.equal(pairs.length, 1585);
assert.equal(full, 104);
for (let start = 0; start < pairs.length; start += 32) {
  const batch = pairs.slice(start, start + 32);
  const labels = batch.map(([label]) => label);
  const pages = indexPageLabels(labels);
  const attachments = labels.map(name => ({ name, kind: 'pin' }));
  const { book } = await Workbook.open(new File([labels.join('\n')], 'letters.csv'));
  for (const [row, [label, term]] of batch.entries()) {
    assert.deepEqual(book.find({ query: term }), { total: 1, matches: [{ row, col: 0, text: label }] }, term);
    assert.deepEqual(resolvePdfPageTarget(term, pages, labels.length), [row + 1], term);
    assert.deepEqual(filterPdfAttachments(attachments, term, 'pin'), [attachments[row]], term);
    const search = prepareSearch({ term, scope: 'values', path: '', issue: 'any' });
    assert.equal(search.matchLine({ state: 'valid', value: label })?.hit, label, term);
  }
}
console.log('Unicode 17 default case pairs in worksheets, PDF labels, attachments and JSON', pairs.length, 'full', full);
