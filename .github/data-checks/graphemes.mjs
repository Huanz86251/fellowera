// Compare both the iterator and search offsets with the Unicode UAX #29 data.
// Run the compatibility check in its own process before importing the shared helper.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

const fallback = process.argv.includes('--fallback');
if (fallback) delete Intl.Segmenter;
else assert.equal(typeof Intl.Segmenter, 'function');
const { graphemeBoundaryTest, graphemeClipper, graphemeExcerpt, graphemeSegments, textareaDiagnosticRange } = await import('../../src/shared/text-segments.js');
const { summarize } = await import('../../src/data/json.js');
const boundary = graphemeBoundaryTest();
const graphemeCut = graphemeClipper();
const lines = (await readFile(process.argv[2], 'utf8')).split('\n');
let checked = 0;
let previews = 0;
let selections = 0;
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
  // Keep JSON summaries within their length budget. A search hit inside
  // one cluster must include it even when either context boundary clips it.
  let safe = 0;
  for (let i = 0; i <= text.length; i++) {
    if (offsets.has(i)) safe = i;
    assert.equal(summarize(text, i).preview, text.slice(0, safe), input);
    previews++;
  }
  // Every UTF-16 position must address the same whole
  // character after a textarea folds file line endings. Include a CRLF prefix.
  const field = 'field\r\n';
  const source = field + text;
  const shown = source.replace(/\r\n?/g, '\n');
  let cursor = 'field\n'.length;
  for (const [start, segment] of expected) {
    const limit = cursor + segment.replace(/\r\n?/g, '\n').length;
    for (let i = 0; i < segment.length; i++) {
      assert.deepEqual(textareaDiagnosticRange(source, shown, field.length + start + i), [cursor, limit], input);
      selections++;
    }
    cursor = limit;
    const end = start + segment.length;
    for (let i = start; i <= end; i++) {
      if (i < end) {
        const excerpt = (start ? '…' : '') + segment + (end < text.length ? '…' : '');
        assert.equal(graphemeExcerpt(text, i, i + 1, i, i + 1), excerpt, input);
      }
      assert.equal(graphemeCut(text, i, 'left'), i === end ? end : start, input);
      assert.equal(graphemeCut(text, i, 'right'), i === start ? start : end, input);
    }
  }
  assert.deepEqual(textareaDiagnosticRange(source, shown, source.length), [shown.length, shown.length], input);
  selections++;
  checked++;
}
assert.equal(checked, 766);
assert.equal(previews, 2863);
assert.equal(selections, 2863);
console.log('Unicode 17 grapheme breaks', fallback ? 'compatibility' : 'native', checked, 'previews', previews, 'diagnostic selections', selections);

// Exercise a complete results page. Each side crosses a character at a
// different offset, and the two cursors must reset when the file changes.
const { findProjectMatches, projectMatchContexts } = await import('../../src/latex/projectSearch.js');
const prefix = '文'.repeat(47);
const suffix = '字'.repeat(71);
const row = '🇦🇧' + prefix + 'Goal' + suffix + '👩‍🔬\r\n';
const files = { 'main.tex': ('東'.repeat(99) + '\n').repeat(1000) + row.repeat(30), 'a.tex': row + 'Goal' };
const { matches } = findProjectMatches({ files, query: 'Goal' });
const contexts = projectMatchContexts(files, matches);
assert.equal(contexts.size, 32);
for (let i = 0; i < 31; i++) {
  assert.deepEqual(contexts.get(i), { before: '…' + prefix, after: suffix + '…' });
}
assert.deepEqual(contexts.get(31), { before: '', after: '' });
assert.deepEqual(findProjectMatches({ files: { flags: '🇧'.repeat(8000) }, query: '🇧🇧🇧' }).matches, []);
