import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { webLocales } from '../../src/app/web-locales.js';
import copy from '../../src/latex/source-find-copy.json' with { type: 'json' };
import { sourceFindPhrases } from '../../src/latex/sourceFind.js';

const labels = [
  'Find', 'Replace', 'next', 'previous', 'all', 'match case', 'regexp', 'by word', 'replace', 'replace all', 'close',
  'Go to line', 'go', 'current match', 'on line', 'replaced $ matches', 'replaced match on line $', 'Control character',
  'Diagnostics', 'No diagnostics', 'Completions', 'folded code', 'to', 'unfold', 'Toggle replacement', 'Match $ of $',
  '$ matches', 'No matches', 'Invalid regular expression', 'Undo replacement', 'Open find in source',
];

test('all 30 source find locales provide the CodeMirror labels and render independent index and count placeholders', () => {
  assert.deepEqual(Object.keys(copy).sort(), webLocales.map(({ id }) => id).sort());
  for (const { id, tag } of webLocales) {
    assert.deepEqual(Object.keys(copy[id]).sort(), labels.toSorted(), id);
    for (const key of labels) assert.ok(copy[id][key]?.trim(), `${id}: ${key}`);
    const state = EditorState.create({ extensions: EditorState.phrases.of(sourceFindPhrases(tag)) });
    const count = state.phrase('Match $ of $', '37', '119');
    assert.ok(count.includes('37') && count.includes('119') && !count.includes('$'), id);
    for (const key of ['$ matches', 'replaced $ matches', 'replaced match on line $']) {
      const message = state.phrase(key, '119');
      assert.ok(message.includes('119') && !message.includes('$'), `${id}: ${key}`);
    }
  }
  assert.equal(sourceFindPhrases('unsupported').Find, 'Find');
  const english = EditorState.create({ extensions: EditorState.phrases.of(sourceFindPhrases('unsupported')) });
  assert.equal(english.phrase('Match $ of $', 2, 19), 'Match 2 of 19');
});
