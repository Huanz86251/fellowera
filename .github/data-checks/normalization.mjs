// UAX #15 gives five independent forms per example. Drawing replacements
// preserve compatibility distinctions, while printed PDF glyphs may be ligatures.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

const fallback = process.argv.includes('--fallback');
if (fallback) delete Intl.Segmenter;
else assert.equal(typeof Intl.Segmenter, 'function');
const { planDrawingReplacement } = await import('../../src/diagram/drawing-replace.js');
const { printedTextKey, printedTextRuns, printedTextSlices } = await import('../../src/latex/printedText.js');

function decode(sequence) {
  return String.fromCodePoint(...sequence.split(' ').map(hex => Number.parseInt(hex, 16)));
}

let checked = 0;
let distinct = 0;
for (const line of (await readFile(process.argv[2], 'utf8')).split('\n')) {
  if (!/^[A-F0-9]/u.test(line)) continue;
  const [input, nfc, nfd, nfkc, nfkd] = line.split(';').slice(0, 5).map(decode);
  // Brackets allow leading marks and whitespace-only examples in a query.
  const label = 'Top [' + input + '] and [' + nfd + '] end';
  const pages = [{ id: 'drawing', objects: [{ id: 1, kind: 'shape', label }] }];
  const replace = form => planDrawingReplacement(pages, {
    scope: 'all', text: '[' + form + ']', replacement: 'X', matchCase: true,
  });
  assert.equal(replace(nfc)[0]?.after, 'Top X and X end', line);
  if (nfc.replace(/\s+/gu, ' ') !== nfkc.replace(/\s+/gu, ' ')) {
    assert.deepEqual(replace(nfkc), [], line);
    distinct++;
  }

  const item = { str: 'A [' + input + '] B' };
  const key = printedTextKey('[' + nfkd + ']');
  const [hit] = printedTextRuns([item], key, { withOffsets: true });
  assert.ok(hit, line);
  assert.deepEqual(printedTextSlices([item], hit.start, hit.end), [
    { index: 0, text: item.str, from: 2, to: item.str.length - 2 },
  ], line);
  checked++;
}
assert.equal(checked, 20034);
assert.equal(distinct, 3853);
console.log('Unicode 17 drawing and PDF matches', fallback ? 'compatibility' : 'native', checked, 'distinct', distinct);
