import assert from 'node:assert/strict';
import test from 'node:test';
import { readingLayout, locateText, textMatches, textOccurrence } from '../src/pdf/layout.js';
import { findPageOccurrence, searchTextProjection } from '../src/pdf/reader-find.js';

function checkWord(source, term, options, expected) {
  const hit = locateText(source, term, options);
  assert.equal(hit?.count ?? 0, expected.length, JSON.stringify({ source, term, ...options }));
  assert.deepEqual([...textMatches(source, term, options)], expected);
  for (const [i, range] of expected.entries()) assert.deepEqual(textOccurrence(source, term, i, options), range);
  assert.equal(textOccurrence(source, term, expected.length, options), null);
}

test('whole-word PDF search keeps an accent attached to the letter before a hit', () => {
  for (const ignoreWhitespace of [false, true]) for (const ignoreAccents of [false, true]) {
    const options = { wholeWord: true, ignoreWhitespace, ignoreAccents };
    for (const prefix of ['école', 'e\u0301cole', 'école ß', 'e\u0301\u0327cole', '𐐀\u0301cole', 'e\u{1D165}cole']) {
      const source = prefix + ' cole';
      checkWord(source, 'cole', options, [{ start: source.length - 4, end: source.length }]);
    }
    checkWord('e\u0301cole', 'école', options, [{ start: 0, end: 6 }]);
    checkWord('e\u0301 cole', 'cole', options, [{ start: 3, end: 7 }]);
    checkWord('☀️cole', 'cole', options, [{ start: 2, end: 6 }]);
    checkWord('e\u0301cole', 'cole', { ...options, wholeWord: false }, [{ start: 2, end: 6 }]);
    checkWord('विज्ञान', 'ज्ञान', options, []);
  }
});

test('ignoring spaces does not create whole words inside a single expanded glyph', () => {
  for (const ignoreWhitespace of [false, true]) {
    const options = { wholeWord: true, ignoreWhitespace };
    for (const [source, partial, full] of [['ﬁsh', 'ish', 'fish'], ['oﬃ', 'of', 'offi'], ['Maß', 'mas', 'mass'], ['ß', 's', 'ss'], ['ﬃ', 'fi', 'ffi']]) {
      checkWord(source, partial, options, []);
      checkWord(source, partial, { ...options, wholeWord: false }, [{ start: 0, end: source.length }]);
      checkWord(source, full, options, [{ start: 0, end: source.length }]);
    }
    checkWord('see ﬁsh today', 'fish', options, [{ start: 4, end: 7 }]);
  }
  checkWord('A ﬁ sh B', 'fish', { wholeWord: true, ignoreWhitespace: true }, [{ start: 2, end: 6 }]);
});

test('PDF accent-sensitive matches inspect complete mark code points', () => {
  for (const ignoreWhitespace of [false, true]) for (const wholeWord of [false, true]) {
    const options = { wholeWord, ignoreWhitespace };
    const source = 'a\u{1D165}';
    checkWord(source, 'a', options, []);
    checkWord(source, 'a', { ...options, ignoreAccents: true }, [{ start: 0, end: 3 }]);
    checkWord(source, source, options, [{ start: 0, end: 3 }]);
  }
});

test('page counts, text layers and reading highlights agree on the surviving whole word', () => {
  const view = { transform: [1, 0, 0, -1, 0, 800], userUnit: 1, height: 800 };
  const pages = ['  e\u0301cole   ', '  école ß  ', '  e\u0301cole   cole  ', '  cole  '].map(str => {
    const items = [{ str, dir: 'ltr', fontName: 'F1', width: 120, transform: [10, 0, 0, 10, 36, 400] }];
    return readingLayout(items, 600, searchTextProjection(view, items), { retainRuns: true });
  });
  for (const ignoreWhitespace of [true, false]) {
    const options = { wholeWord: true, ignoreWhitespace };
    assert.deepEqual(pages.map(p => locateText(p.text, 'cole', options)?.count ?? 0), [0, 0, 1, 1]);
    for (const [index, page] of pages.entries()) {
      const hit = findPageOccurrence(page, 'cole', 0, options);
      if (index < 2) assert.equal(hit, null);
      else {
        const source = page.blocks[0].parts[0].source;
        const start = source.lastIndexOf('cole');
        assert.deepEqual(hit.ranges, [{ item: 0, source, start, end: start + 4 }]);
        const at = page.text.lastIndexOf('cole');
        assert.deepEqual(hit.reading, [{ index: 0, start: at, end: at + 4 }]);
      }
      assert.equal(findPageOccurrence(page, 'cole', 1, options), null);
    }
  }
});

test('formatting controls do not split words or let unrelated letters change PDF search results', () => {
  const joined = [
    ['می', '\u200c', 'روم'], ['کتاب', '\u200c', 'ها'], ['র্', '\u200d', 'যাব'],
    ['micro', '\u00ad', 'scope'], ['a', '\u200e', 'b'], ['a', '\u{e0001}', 'b'], ['a', '\ufeff', 'b'],
  ];
  for (const ignoreWhitespace of [true, false]) for (const ignoreAccents of [true, false]) {
    const options = { wholeWord: true, ignoreWhitespace, ignoreAccents };
    for (const [left, control, right] of joined) {
      const word = left + control + right;
      const range = [{ start: 0, end: word.length }];
      for (const source of [word, word + ' ß']) {
        checkWord(source, left, options, []);
        checkWord(source, right, options, []);
        checkWord(source, left + right, options, range);
        checkWord(source, word, options, range);
        checkWord(source, right, { ...options, wholeWord: false }, [{ start: left.length + control.length, end: word.length }]);
      }
      checkWord(left + control + ' ' + right, right, options, [{ start: left.length + control.length + 1, end: word.length + 1 }]);
    }
    for (const source of ['a\u200bb', 'a\u200bb ß']) {
      checkWord(source, 'a', options, [{ start: 0, end: 1 }]);
      checkWord(source, 'b', options, [{ start: 2, end: 3 }]);
      checkWord(source, 'ab', options, ignoreWhitespace ? [{ start: 0, end: 3 }] : []);
    }
  }
});
