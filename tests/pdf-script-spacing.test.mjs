import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanScriptSpacing, overprintedClusters } from '../src/pdf/script-spacing.js';
import { locateText, textOccurrence } from '../src/pdf/layout.js';

function glyphLayout(text, generated = [], positions = {}) {
  const glyphs = [...text].map((character, index) => generated.includes(index) ? { empty: true } :
    character === ' ' ? { space: true } : {});
  return {
    runs: [{ start: 0, glyphs }],
    segments: ({ start }) => [{ rect: { x: positions[start] ?? start * 8, y: 2, width: 8, height: 12 } }],
  };
}

test('keeps real spaces and joins generated syllable gaps without moving selection boundaries', () => {
  for (const [split, word] of [['रा जस्व', 'राजस्व'], ['রা জস্ব', 'রাজস্ব'], ['வருவா ய்', 'வருவாய்'], ['ආදා යම', 'ආදායම'],
    ['สำ นัก', 'สำนัก'], ['ರಾ ಜ', 'ರಾಜ'], ['వా రం', 'వారం']]) {
    const text = split + ' ' + split;
    const snapshot = { text, charCount: text.length };
    const layout = glyphLayout(text, [split.indexOf(' ')]);
    assert.equal(cleanScriptSpacing(snapshot, layout), word + ' ' + split);
    assert.equal(cleanScriptSpacing(snapshot, layout, { start: split.length + 1, count: split.length }), split);
  }
  const text = 'a b\nरा जस्व';
  assert.equal(cleanScriptSpacing({ text, charCount: text.length }, glyphLayout(text, [1, 6])), 'a b\nराजस्व');
});

test('retains a second word but removes duplicate /ActualText overprinted at the same location', () => {
  const text = 'รายได้เด้ รายได้';
  const snapshot = { text, charCount: text.length };
  const layout = glyphLayout(text, [], { 7: 33 });
  assert.deepEqual(overprintedClusters(snapshot, layout), [{ first: { start: 4, count: 2 }, second: { start: 7, count: 2 } }]);
  assert.equal(cleanScriptSpacing(snapshot, layout), 'รายได้เ รายได้');
  assert.equal(cleanScriptSpacing(snapshot, layout, { start: 7, count: 2 }), 'ด้');
  assert.equal(cleanScriptSpacing({ ...snapshot }, glyphLayout(text)), text);
});

test('reader folds dotted I by default without losing offsets, accents or exact-case filtering', () => {
  const text = 'İstanbul İzmir ılık';
  assert.equal(locateText(text, 'istanbul').count, 1);
  assert.deepEqual(textOccurrence(text, 'izmir', 0), { start: 9, end: 14 });
  assert.equal(locateText(text, 'ILIK').count, 1);
  assert.equal(locateText(text, 'istanbul', { matchCase: true }), null);
  assert.equal(locateText('İzmiré', 'izmire'), null);
  assert.equal(locateText('İz mir', 'izmir', { ignoreWhitespace: true }).count, 1);
});
