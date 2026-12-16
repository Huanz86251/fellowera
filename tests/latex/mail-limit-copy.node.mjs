import assert from 'node:assert/strict';
import test from 'node:test';
import { webLocales } from '../../src/app/web-locales.js';
import { mailLimitMessage, mailRetryTimeThreshold } from '../../src/app/mail-limit-copy.js';

const limits = ['mail-cooldown', 'mail-email-hour', 'mail-ip-hour', 'mail-day', 'mail-month'];

test('distinguishes all mail limits, the resend timer and both delivery states in every workbench locale', () => {
  for (const { id, tag } of webLocales) {
    const codes = [...limits, 'mail-countdown', 'mail-sent', 'mail-unconfirmed'];
    const timed = codes.map(code => mailLimitMessage(id, code, 58));
    assert.equal(new Set(timed).size, codes.length, id);
    const digits = (58).toLocaleString(tag);
    for (const [index, code] of codes.entries()) {
      const text = timed[index];
      assert.ok(text.trim(), id + ' ' + code);
      assert.doesNotMatch(text, /[{}]|undefined|NaN/u);
      assert.equal(text.includes(digits), limits.includes(code) || code === 'mail-countdown', id + ' ' + code);
      assert.equal(mailLimitMessage(tag, code, 58), text);
      if (id !== 'en') assert.notEqual(text, mailLimitMessage('en', code, 58), id + ' ' + code);
    }
    assert.equal(new Set(limits.map(code => mailLimitMessage(id, code))).size, limits.length);
    for (const code of [...limits, 'mail-countdown']) {
      const later = mailLimitMessage(id, code);
      assert.ok(later.trim() && !later.includes(digits));
      for (const seconds of [0, -1, null, NaN, Infinity]) {
        assert.equal(mailLimitMessage(id, code, seconds), later);
      }
    }
  }
});

test('uses the supplied delay, rounds up and never guesses a quota or a reset time', () => {
  assert.equal(mailLimitMessage('en', 'mail-cooldown', 0.5),
    'An email was just requested for this address. Try again in 1 second.');
  assert.equal(mailLimitMessage('en', 'mail-email-hour', 57.1),
    'This address has reached its hourly email limit. Try again in 58 seconds.');
  assert.equal(mailLimitMessage('en', 'mail-ip-hour'),
    'This network has reached its hourly email limit. Try again later.');
  assert.match(mailLimitMessage('en', 'mail-day'), /site.*daily/u);
  assert.match(mailLimitMessage('en', 'mail-month'), /site.*monthly/u);
  assert.equal(mailLimitMessage('en', 'mail-countdown', 58), 'Resend in 58 s');
  assert.equal(mailLimitMessage('en', 'mail-sent'), 'Email sent. Check your inbox and spam folder.');
  assert.equal(mailLimitMessage('en', 'mail-unconfirmed'),
    'Delivery could not be confirmed. If a code arrives, you can still use it.');
  assert.equal(mailLimitMessage('en', 'mail-countdown'), 'Try again later.');
});

test('uses existing locale aliases, local digits and an empty result for unrelated errors', () => {
  assert.equal(mailLimitMessage('zh-TW', 'mail-countdown', 6), '6 秒後可重寄');
  assert.equal(mailLimitMessage('zh-CN', 'mail-countdown', 6), '6 秒后可重发');
  assert.match(mailLimitMessage('ja-JP', 'mail-cooldown', 13), /13 秒後/u);
  assert.match(mailLimitMessage('fa-IR', 'mail-countdown', 58), /۵۸/u);
  assert.equal(mailLimitMessage('unknown', 'mail-sent'), mailLimitMessage('en', 'mail-sent'));
  for (const code of ['network-error', 'constructor', 'later', undefined]) {
    assert.equal(mailLimitMessage('en', code, 20), '');
  }
});

test('shows a stable local deadline for longer waits in every locale', () => {
  const retryAt = Date.UTC(2030, 11, 18, 9, 32, 5);
  const delay = 28 * 24 * 3600;
  for (const { id, tag } of webLocales) {
    const time = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium' }).format(retryAt);
    const after = mailLimitMessage(id, 'mail-countdown', mailRetryTimeThreshold, retryAt);
    assert.ok(after.includes(time), id);
    assert.notEqual(after, mailLimitMessage(id, 'mail-countdown', mailRetryTimeThreshold - 1, retryAt));
    const message = mailLimitMessage(id, 'mail-month', delay, retryAt);
    assert.ok(message.endsWith(after), id);
    assert.equal(message, mailLimitMessage(id, 'mail-month', delay - 10, retryAt));
  }
  assert.equal(mailLimitMessage('en', 'mail-day', delay, Infinity), mailLimitMessage('en', 'mail-day'));
  assert.equal(mailLimitMessage('en', 'mail-day', Number.MAX_VALUE), mailLimitMessage('en', 'mail-day'));
});
