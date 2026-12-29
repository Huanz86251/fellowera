// UAX #29 provides break positions. Restrict this comparison to plain words
// and whitespace shared by TeX body counts and PDF whole-word search.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { countManuscript } from '../../src/latex/manuscript.js';
import { textMatches } from '../../src/pdf/layout.js';

const data = await readFile(process.argv[2], 'utf8');
let cases = 0, checks = 0, interior = 0;
for (const line of data.split('\n')) {
  const sequence = line.split('#', 1)[0].trim();
  if (!sequence) continue;
  const segments = sequence.split('÷').map(part => part.trim()).filter(Boolean)
    .map(part => String.fromCodePoint(...part.split(/\s*×\s*/u).map(hex => Number.parseInt(hex, 16))));
  const text = segments.join('');
  // The manuscript estimates CJK characters separately. TeX punctuation has its own syntax.
  if (!/^[\p{L}\p{N}\p{M}\s]+$/u.test(text) || /\p{scx=Katakana}/u.test(text)) continue;
  const words = segments.filter(part => /[\p{L}\p{N}]/u.test(part));
  const { count } = countManuscript({ main: 'main.tex', files: { 'main.tex': text } });
  assert.equal(count.words, words.length, line);
  cases++;
  for (const word of words) {
    for (const ignoreWhitespace of [true, false]) {
      const options = { wholeWord: true, ignoreWhitespace };
      assert.deepEqual([...textMatches(word, word, options)], [{ start: 0, end: word.length }], line);
      checks++;
      const last = [...word].at(-1);
      if (last === word || !/[\p{L}\p{N}]/u.test(last)) continue;
      assert.deepEqual([...textMatches(word, last, options)], [], line);
      interior++;
    }
  }
}
assert.deepEqual([cases, checks, interior], [133, 168, 40]);
console.log('Verified', cases, 'Unicode word counts,', checks, 'whole-word PDF queries and', interior, 'partial-word exclusions.');
