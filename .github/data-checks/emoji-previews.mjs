// UTS #51 lists the sequences a keyboard can enter as a single emoji.
// Test the reader itself, including its title whitespace and ellipsis budgets.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

const fallback = process.argv.includes('--fallback');
if (fallback) delete Intl.Segmenter;
else assert.equal(typeof Intl.Segmenter, 'function');
const { readingSummary, transcriptPage } = await import('../../src/data/reading.js');
const data = await readFile(process.argv[2], 'utf8');
let checked = 0;
let cuts = 0;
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
console.log('Verified', checked, 'Unicode 17 emoji and', cuts, 'interior title boundaries using', fallback ? 'fallback' : 'native', 'segmentation.');
