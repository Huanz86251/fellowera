import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { reviewText } from '../../src/latex/reviewText.js';

test('review prose keeps punctuation, code, mathematical powers and line boundaries intact', () => {
  const render = text => renderToStaticMarkup(reviewText(text));
  assert.equal(render('**均值** is `x**2`.\n**Check**'), '<strong>均值</strong> is <code>x**2</code>.\n<strong>Check</strong>');
  assert.equal(render('a ** b ** c\n**unfinished'), 'a ** b ** c\n**unfinished');
  assert.equal(render('**<em>** [url](https://example.org) `<img>`'),
    '<strong>&lt;em&gt;</strong> [url](https://example.org) <code>&lt;img&gt;</code>');
  assert.equal(render('\\**original**'), '\\**original**');
});
