// Compare both the iterator and search offsets with the Unicode UAX #29 data.
// Run the compatibility check in its own process before importing the shared helper.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

const fallback = process.argv.includes('--fallback');
if (fallback) delete Intl.Segmenter;
else assert.equal(typeof Intl.Segmenter, 'function');
const { graphemeBoundaryTest, graphemeSegments } = await import('../../src/shared/text-segments.js');
const boundary = graphemeBoundaryTest();
const lines = (await readFile(process.argv[2], 'utf8')).split('\n');
let checked = 0;
for (const line of lines) {
  const input = line.split('#')[0].trim();
  if (!input) continue;
  const clusters = input.split('÷').map(piece => piece.trim()).filter(Boolean);
  let text = '';
  const expected = clusters.map(piece => {
    const index = text.length;
    const segment = String.fromCodePoint(...piece.split(/\s*×\s*/u).map(hex => Number.parseInt(hex, 16)));
    text += segment;
    return [index, segment];
  });
  assert.deepEqual(Array.from(graphemeSegments(text), part => [part.index, part.segment]), expected, input);
  const offsets = new Set([...expected.map(([index]) => index), text.length]);
  // Scan forwards and then backwards, including inside surrogate pairs.
  for (let i = 0; i <= text.length; i++) assert.equal(boundary(text, i), offsets.has(i), input);
  for (let i = text.length; i >= 0; i--) assert.equal(boundary(text, i), offsets.has(i), input);
  checked++;
}
assert.equal(checked, 766);
console.log('Unicode 17 grapheme breaks', fallback ? 'compatibility' : 'native', checked);
