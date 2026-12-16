import assert from 'node:assert/strict';
import test from 'node:test';
import { webLocales } from '../../src/app/web-locales.js';
import copy from '../../src/latex/source-status-copy.json' with { type: 'json' };
import { sourceCompileDuration, sourceStatusText } from '../../src/latex/sourceStatusCopy.js';

test('makes each status action and count available in all workbench languages', () => {
  assert.equal(webLocales.length, 30);
  for (const { id, tag } of webLocales) {
    const local = copy[id];
    assert.deepEqual(Object.keys(local).sort(), Object.keys(copy.en).sort());
    const formatted = new Intl.NumberFormat(tag).format(1204);
    for (const key of ['wordsMany', 'cjkMany']) {
      const label = sourceStatusText(tag, key, { count: formatted });
      assert.ok(label.includes(formatted), id + ' ' + key);
      assert.doesNotMatch(label, /\{count\}/u);
    }
    assert.notEqual(local.autoOn, local.autoOff, id);
    assert.ok(local.draftAutosavedShort.trim() && local.draftUnconfirmedShort.trim(), id);
    assert.notEqual(local.draftAutosavedShort, local.draftUnconfirmedShort, id);
  }
});

test('displays actual elapsed milliseconds with locale precision and no guessed duration', () => {
  assert.equal(sourceCompileDuration('en-US', 2460), '2.5 s');
  assert.match(sourceCompileDuration('de-DE', 2460), /2,5/u);
  assert.ok(sourceCompileDuration('fa-IR', 2460).includes('۲٫۵'));
  assert.equal(sourceCompileDuration('en-US', null), null);
  assert.equal(sourceCompileDuration('en-US', -1), null);
  assert.equal(sourceCompileDuration('en-US', Number.NaN), null);
  assert.equal(sourceCompileDuration('en-US', 0), '0.0 s');
});
