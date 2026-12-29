// UTS #51 lists the sequences a keyboard can enter as a single emoji.
// Test the reader itself, including its title whitespace and ellipsis budgets.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

const fallback = process.argv.includes('--fallback');
if (fallback) delete Intl.Segmenter;
else assert.equal(typeof Intl.Segmenter, 'function');
const { readingSummary, transcriptPage } = await import('../../src/data/reading.js');
const { mapCaption } = await import('../../src/diagram/mind-map-text.js');
const { repairExcerpt, threadChoiceQuote, versionExcerpt } = await import('../../src/latex/reviewText.js');
const data = await readFile(process.argv[2], 'utf8');
let checked = 0;
let cuts = 0;
let reviewCuts = 0;
function checkCaption(text, expected, code) {
  const warnings = [];
  const { label, notes } = mapCaption(text, [], kind => warnings.push(kind), 1);
  assert.equal(label, expected, code);
  assert.equal(notes[0], text.length > 160 ? text : '', code);
  assert.deepEqual(warnings, text.length > 160 ? ['mmLongLabels'] : [], code);
}
for (const line of data.split('\n')) {
  if (!/; fully-qualified\s*#/u.test(line)) continue;
  const code = line.split(';', 1)[0].trim();
  const symbol = String.fromCodePoint(...code.split(/\s+/u).map(hex => Number.parseInt(hex, 16)));
  const exact = 'a'.repeat(96 - symbol.length) + symbol;
  assert.equal(readingSummary({ title: exact }).title, exact, code);
  const end = 'b'.repeat(95 - symbol.length) + symbol;
  assert.equal(readingSummary({ title: end + 'xx' }).title, end + '…', code);
  for (let inside = 1; inside < symbol.length; inside++) {
    const prefix = 'c'.repeat(95 - inside);
    assert.equal(readingSummary({ title: prefix + symbol + 'zz' }).title, prefix + '…', code);
    cuts++;
  }
  // A mind map retains the full label in a note only when it was shortened.
  const fit = 'a'.repeat(160 - symbol.length) + symbol;
  checkCaption(fit, fit, code);
  const fitsWithEllipsis = 'b'.repeat(159 - symbol.length) + symbol;
  checkCaption(fitsWithEllipsis + 'xx', fitsWithEllipsis + '…', code);
  for (let inside = 1; inside < symbol.length; inside++) {
    const prefix = 'b'.repeat(159 - inside);
    checkCaption(prefix + symbol + 'xx', prefix + '…', code);
  }
  // The repair pane budgets UTF-16 units. Versions and discussions count
  // code points, so an astral symbol occupies one slot in those labels.
  const points = [...symbol].length;
  for (const [limit, width, display] of [[360, symbol.length, repairExcerpt], [108, points, versionExcerpt], [79, points, threadChoiceQuote]]) {
    const full = 'x'.repeat(limit - width) + symbol;
    assert.equal(display(full), full, code);
    assert.equal(display(full + 'xx'), full + '…', code);
    for (let i = 1; i < width; i++) {
      const lead = 'x'.repeat(limit - i);
      assert.equal(display(lead + symbol + 'xx'), lead + '…', code);
      reviewCuts++;
    }
  }
  // The two call IDs look the same after shortening. Use the original
  // identifiers to link each result back to the right tool.
  const label = 'd'.repeat(159);
  const id = label + symbol;
  const calls = ['first', 'second'].map(name => ({ id: id + name, function: { name } }));
  const { rows } = transcriptPage([
    { role: 'assistant', tool_calls: calls },
    { role: 'tool', tool_call_id: calls[1].id, content: symbol },
    { role: 'tool', tool_call_id: calls[0].id, content: symbol },
  ], 1, 2);
  assert.deepEqual(rows.map(row => row.result.name), ['second', 'first'], code);
  assert.equal(rows[0].result.id, symbol.length === 1 ? id : label, code);
  assert.equal(rows[0].text, symbol, code);
  checked++;
}
assert.equal(checked, 3944);
assert.equal(cuts, 16120);
assert.equal(reviewCuts, 32992);
console.log('Verified', reviewCuts, 'LaTeX review boundaries and', cuts, 'mind map boundaries with original notes.');
console.log('Verified', checked, 'Unicode 17 emoji and', cuts, 'interior title boundaries using', fallback ? 'fallback' : 'native', 'segmentation.');
