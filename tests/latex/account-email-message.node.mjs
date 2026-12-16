import assert from 'node:assert/strict';
import test from 'node:test';
import { webLocales } from '../../src/app/web-locales.js';
import { accountEmailLifetimeSeconds } from '../../scripts/latex-account-email.mjs';
import { accountVerificationCopy, accountVerificationMessage } from '../../scripts/latex-account-email-message.mjs';

const code = '01234567';
const reference = '4d5a8719a56c';
const purposes = ['sign-in', 'register-password', 'reset-password', 'link-email'];

test('the four verified operations are distinct in every supported mail locale', () => {
  const english = accountVerificationCopy('en', code, purposes[0], reference);
  for (const { id, tag, dir } of webLocales) {
    const minutes = new Intl.NumberFormat(tag).format(accountEmailLifetimeSeconds / 60);
    const operations = new Set();
    for (const purpose of purposes) {
      const detail = accountVerificationCopy(id, code, purpose, reference);
      const label = id + ' ' + purpose;
      assert.equal(detail.locale, id, label);
      assert.equal(detail.lang, tag, label);
      assert.equal(detail.dir, dir, label);
      assert.ok(detail.operation.includes('FellowEra'), label);
      assert.ok(detail.instructions.includes(minutes), label);
      assert.ok(detail.instructions.includes('fellowera.com'), label);
      assert.ok(!detail.instructions.includes('{minutes}'), label);
      assert.ok(detail.unexpected.length > 0 && detail.referenceLabel.length > 0, label);
      if (id !== 'en') {
        assert.notEqual(detail.instructions, english.instructions, label);
        assert.notEqual(detail.unexpected, english.unexpected, label);
        assert.notEqual(detail.referenceLabel, english.referenceLabel, label);
      }
      assert.equal(detail.code, code, label);
      assert.equal(detail.reference, reference, label);
      operations.add(detail.operation);

      const { subject, text } = accountVerificationMessage(id, code, purpose, reference);
      assert.equal(subject, detail.subject, label);
      assert.match(subject, /FellowEra/u, label);
      assert.ok(!/[\r\n]/u.test(subject), label);
      assert.ok(!subject.includes(code) && !subject.includes(reference), label);
      assert.deepEqual(text.split('\n\n'), [
        code, detail.operation, detail.instructions, detail.unexpected, detail.referenceLabel + ' ' + reference,
      ], label);
      assert.equal(text.split(code).length, 2, label);
      assert.equal(text.split(reference).length, 2, label);
    }
    assert.equal(operations.size, purposes.length, id);
  }
});

test('purpose wording identifies the operation and keeps regional and RTL mail language', () => {
  assert.match(accountVerificationCopy('en', code, 'sign-in').operation, /sign in/u);
  assert.match(accountVerificationCopy('en', code, 'register-password').operation, /verify your email address/u);
  assert.match(accountVerificationCopy('en', code, 'reset-password').operation, /reset your .*password/u);
  assert.match(accountVerificationCopy('en', code, 'link-email').operation, /add or change the verified email/u);
  assert.match(accountVerificationCopy('en', code).instructions, /only on the official FellowEra site.*Do not forward or share/u);
  assert.match(accountVerificationCopy('zh-CN', code, 'register-password').operation, /验证邮箱.*密码/u);
  assert.match(accountVerificationCopy('zh-TW', code, 'reset-password').operation, /重設.*密碼/u);
  assert.match(accountVerificationCopy('fr-FR', code, 'sign-in').operation, /vous connecter/u);
  assert.match(accountVerificationCopy('es-AR', code, 'link-email').operation, /Usá.*agregar/u);
  assert.match(accountVerificationCopy('es-ES', code, 'link-email').operation, /Usa.*añadir/u);
  assert.match(accountVerificationCopy('pt-PT', code, 'reset-password').operation, /palavra-passe/u);
  assert.match(accountVerificationCopy('pt-BR', code, 'reset-password').operation, /senha/u);
  assert.match(accountVerificationCopy('ar', code, 'sign-in').operation, /تسجيل الدخول/u);
  assert.match(accountVerificationCopy('fa', code, 'reset-password').instructions, /۱۰.*رسمی/u);
});

test('legacy calls preserve the plain message shape and omit untrusted reference data', () => {
  const legacy = accountVerificationMessage('fr', code);
  assert.deepEqual(Object.keys(legacy), ['subject', 'text']);
  assert.match(legacy.subject, /vérification/u);
  assert.equal(legacy.text.split('\n\n').length, 3);
  assert.equal(legacy.text.split('\n\n')[0], code);
  for (const locale of [undefined, 'unrecognized', 'toString']) {
    assert.deepEqual(accountVerificationMessage(locale, code, 'sign-in'), accountVerificationMessage('en', code, 'sign-in'));
  }
  for (const purpose of [undefined, 'toString', '__proto__', ['sign-in']]) {
    assert.deepEqual(accountVerificationMessage('fr', code, purpose), legacy);
  }
  const expected = accountVerificationMessage('en', code, purposes[0]);
  for (const candidate of [null, code, 'private@exam.ple', 'abc123def456\nCc:', 123456789012]) {
    assert.deepEqual(accountVerificationMessage('en', code, purposes[0], candidate), expected);
  }
});
