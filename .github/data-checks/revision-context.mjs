// Perl's extended grapheme matcher is independent of ICU and unicode-segmenter.
// Use stable sequences shared by the runner's Perl and both browser paths.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';

const fallback = process.argv.includes('--fallback');
if (fallback) delete Intl.Segmenter;
else assert.equal(typeof Intl.Segmenter, 'function');
const { revisionTokenChanges, revisionTextChanges } = await import('../../src/pdf/revision-diff.js');
const { compareContinuousWording } = await import('../../src/pdf/revision-continuous.js');

const { sourceChangeContext, proposalSourceContext } = await import('../../src/latex/sourceChangeContext.js');

const names = [
  'Montre\u0301al', 'Sa\u0303o Paulo', 'القُدْس', 'תֵּל', '東京か\u3099', '서울', 'กุ้ง', 'பூ', 'किताब',
  '🧑🏽‍🔬', '🏳️‍🌈', '🇨🇦🇯🇵🇧🇷', '✈️', '2️⃣', '📎', '👨‍👩‍👧‍👦',
];
const clusters = JSON.parse(execFileSync('perl', ['-MJSON::PP', '-e', String.raw`
  use strict;
  use warnings;
  local $/;
  my $samples = decode_json(<STDIN>);
  print encode_json([map { [ /\X/g ] } @$samples]);
`], { input: JSON.stringify(names), encoding: 'utf8', timeout: 10000 }));
assert.equal(clusters.length, names.length);

// The spelling picker, repair card and cloud review each have different
// context budgets. Exact fits should survive, including combining marks.
function checkSource(part, i, kept) {
  for (const width of [22, 42, 319]) {
    const left = 'x'.repeat(width - i);
    const right = 'y'.repeat(width - i);
    const prefix = 'LL' + part + left;
    const suffix = right + part + 'RR';
    const source = prefix + 'change' + suffix;
    const from = prefix.length;
    const to = from + 6;
    const before = '…' + kept + left, after = right + kept + '…';
    if (width === 319) {
      const context = proposalSourceContext(source, from, to, { line: 1, endLine: 1, endColumn: to + 1 });
      assert.equal(context.prefix, before);
      assert.equal(context.suffix, after);
    } else {
      assert.deepEqual(sourceChangeContext(source, from, to, width), { before, value: 'change', after });
    }
  }
}

let contexts = 0;
let pages = 0;
for (const [index, parts] of clusters.entries()) {
  assert.equal(parts.join(''), names[index]);
  assert.ok(parts.some(part => part.length > 1));
  for (const part of parts) {
    // Move the same character across each boundary, including exact fits.
    for (let i = 0; i <= part.length; i++) {
      const lead = 'l'.repeat(150 - i);
      const tail = 'r'.repeat(150 - i);
      const text = 'a'.repeat(448 - i);
      const replacement = 'b'.repeat(448 - i);
      const before = [part + lead, text + part + 'old', tail + part];
      const after = [part + lead, replacement + part + 'new', tail + part];
      const kept = i === part.length ? part : '';
      const result = revisionTokenChanges(before, after, { includeRanges: true });
      assert.deepEqual(result.changes, [{
        before: text + kept + '…', after: replacement + kept + '…', lead: kept + lead, tail: tail + kept,
        earlierRange: [1, 2], revisedRange: [1, 2],
      }], names[index]);
      checkSource(part, i, kept);
      contexts++;
    }
    // The continuous reader locates contexts separately on both sides.
    // Normalization may compose accents, so choose offsets after NFC.
    const mark = part.normalize('NFC');
    if (mark.length < 2 || mark.trim() !== mark) continue;
    const left = 'l'.repeat(148);
    const right = 'r'.repeat(148);
    const source = word => [{ number: 1, text: 'A ' + mark + left }, { number: 2, text: word + ' ' + right + mark + '.' }];
    const diff = compareContinuousWording(source('draft'), source('final'));
    assert.equal(diff.total, 1);
    assert.deepEqual(diff.rows[0].sources, { earlier: [2], revised: [2] });
    assert.deepEqual(diff.rows[0].text.changes, [{
      before: 'draft', after: 'final', lead: left + ' ', revisedLead: left + ' ', tail: ' ' + right, revisedTail: ' ' + right,
    }], names[index]);
    pages++;
  }
}
const change = revisionTextChanges('Crew 👩🏽‍🔬 shift', 'Crew 👩🏽‍💻 shift').changes[0];
assert.equal(change.before, '👩🏽‍🔬');
assert.equal(change.after, '👩🏽‍💻');
assert.equal(contexts, 137);
assert.equal(pages, 16);

for (const eol of ['\r', '\n', '\r\n']) {
  const start = 4 + eol.length;
  assert.deepEqual(sourceChangeContext('prev' + eol + 'now' + eol + 'next', start, start + 3),
    { before: '', value: 'now', after: '' });
}
console.log('Perl verified', contexts, 'PDF and LaTeX context cases and', pages, 'cross-page comparisons using', fallback ? 'fallback' : 'native', 'segmentation.');
