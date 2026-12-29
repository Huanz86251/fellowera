import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { repairExcerpt, reviewText, threadChoiceQuote, versionExcerpt } from '../../src/latex/reviewText.js';

test('review prose keeps punctuation, code, mathematical powers and line boundaries intact', () => {
  const render = text => renderToStaticMarkup(reviewText(text));
  assert.equal(render('**均值** is `x**2`.\n**Check**'), '<strong>均值</strong> is <code>x**2</code>.\n<strong>Check</strong>');
  assert.equal(render('a ** b ** c\n**unfinished'), 'a ** b ** c\n**unfinished');
  assert.equal(render('**<em>** [url](https://example.org) `<img>`'),
    '<strong>&lt;em&gt;</strong> [url](https://example.org) <code>&lt;img&gt;</code>');
  assert.equal(render('\\**original**'), '\\**original**');
});

test('a pair of unquoted powers stays literal before genuine emphasis in a review', () => {
  const render = text => renderToStaticMarkup(reviewText(text));
  for (const formula of ['x**2 + y**2', '(x + 1)**2 / z**2', 'a[i]**k + b[i]**k', 'α**2 + β**2']) {
    assert.equal(render(formula + '. **Check units**'), formula + '. <strong>Check units</strong>');
  }
  assert.equal(render('x**2 and **another term**'), 'x**2 and <strong>another term</strong>');
  assert.equal(render('Check ** x ** and **valid**.'), 'Check ** x ** and <strong>valid</strong>.');
  assert.equal(render('请**复核**结果。再看`x**2`。'), '请<strong>复核</strong>结果。再看<code>x**2</code>。');
});

test('thread and version labels respect their code point budgets without cutting a grapheme', () => {
  const scientist = '👩🏾‍🔬';
  const quote = '𐐀'.repeat(78);
  assert.equal(threadChoiceQuote('  ' + quote + scientist), quote + '…');
  assert.equal(threadChoiceQuote(quote + ' e'), quote + ' e');
  assert.equal(threadChoiceQuote('First\n  line'), 'First line');
  const version = '𐐀'.repeat(107);
  assert.equal(versionExcerpt(version + scientist), version + '…');
  assert.equal(versionExcerpt(version + '😀'), version + '😀');
  assert.equal(versionExcerpt(' \t\r\n', true), '·⇥↵');
  assert.equal(versionExcerpt(' ' + version + 'e\u0301 original '), version + '…');
});

test('a repair preview stops before a split character and keeps a complete one at the edge', () => {
  const prefix = 'a'.repeat(359);
  assert.equal(repairExcerpt(prefix + '😀'), prefix + '…');
  assert.equal(repairExcerpt(prefix + 'e\u0301'), prefix + '…');
  assert.equal(repairExcerpt('a'.repeat(358) + '😀'), 'a'.repeat(358) + '😀');
});
