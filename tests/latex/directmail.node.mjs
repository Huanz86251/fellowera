import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import test from 'node:test';
import tls from 'node:tls';
import { inspect } from 'node:util';
import {
  createLatexPostfixAccountEmail, createLatexPostfixInvitationEmail, directMailFromEnv, formatLatexPostfixMessage,
} from '../../scripts/latex-postfix-invitation.mjs';

const recipient = 'fixture@directmail.invalid';
const sender = 'invite@fellowera.com';
const host = 'smtpdm-us-east-1.aliyuncs.com';
const replyTo = 'support@fellowera.com';
const password = randomBytes(24).toString('base64url');
const config = { SMTP_PROVIDER: 'aliyun', SMTP_USERNAME: sender, SMTP_PASSWORD: password };
const account = { to: recipient, locale: 'en', purpose: 'sign-in', code: '12345678', challengeId: 'a'.repeat(64) };
const invite = {
  to: recipient, link: 'https://fellowera.com/latex/?lang=en#project-invite=fixture',
  idempotencyKey: 'fellowera-invitation-test-directmail',
  context: {
    messageVersion: 2, role: 'commenter', inviterName: 'Sample Owner', projectTitle: 'Study One',
    expiresAt: Date.parse('2031-11-18T16:48:37Z'),
  },
};

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(import.meta.dirname, '.directmail-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function assertRedacted(value) {
  const serialized = inspect(value) + JSON.stringify(value);
  for (const sensitive of [password, Buffer.from(password).toString('base64'), recipient, account.code, invite.link]) {
    assert.ok(!serialized.includes(sensitive), 'Sensitive data escaped the transport');
  }
}

// Replace the TLS boundary before invoking any mailer. No network connection or live credentials.
function fixture(t, ...outcomes) {
  const sessions = [];
  t.mock.method(tls, 'connect', options => {
    const outcome = outcomes.shift() ?? 'accept';
    const session = { options, authenticated: false, body: null };
    sessions.push(session);
    if (outcome === 'connect-error') throw Object.assign(new Error(password), { code: 'ECONNREFUSED' });
    const encode = value => Buffer.from(value).toString('base64');
    const auth = outcome === 'plain' ? 'PLAIN' : 'LOGIN PLAIN';
    const steps = [
      ['EHLO fellowera.com', '250-fixture\r\n250-AUTH ' + auth + '\r\n250 SIZE 500000'],
      ...(outcome === 'plain'
        ? [['AUTH PLAIN ' + encode('\0' + sender + '\0' + password), '235 OK']]
        : [['AUTH LOGIN', '334 username'], [encode(sender), '334 password'],
          [encode(password), outcome === 'denied' ? '535 ' + password : '235 OK']]),
      ['MAIL FROM:<' + sender + '>', '250 OK'],
      ['RCPT TO:<' + recipient + '>', outcome === 'temporary' ? '450 try later' : '250 OK'],
      ['DATA', '354 continue'],
    ];
    const socket = new Duplex({
      read() {},
      write(chunk, encoding, done) {
        const line = chunk.toString().slice(0, -2);
        if (steps.length) {
          const [expected, response] = steps.shift();
          if (line !== expected) return done(new Error('Unexpected mock SMTP command'));
          if (line.startsWith('AUTH ')) session.authStarted = true;
          if (response.startsWith('235')) session.authenticated = true;
          socket.push(response + '\r\n');
        } else {
          if (!session.authenticated || !line.endsWith('\r\n.')) return done(new Error('Invalid mock SMTP body'));
          session.body = line.slice(0, -3);
          if (outcome === 'lost') socket.push(null);
          else if (outcome === 'reject') socket.push('550 ' + password + '\r\n');
          else if (outcome === 'busy') socket.push('451 retry later\r\n');
          else if (outcome === 'invalid') socket.push('250-partial\r\n450 wrong status\r\n');
          else if (outcome !== 'timeout') socket.push('250 queued as ' + password + '\r\n');
        }
        done();
      },
    });
    socket.authorized = outcome !== 'untrusted';
    socket.push('220 fixture\r\n');
    return socket;
  });
  return sessions;
}

test('folds encoded subjects within 76 columns including the field name without splitting UTF-8', () => {
  for (const smtp of [undefined, directMailFromEnv(config)]) {
    for (const size of [35, 36, 37, 38, 39, 40, 41, 42]) {
      const subject = 'a'.repeat(size) + '🌎' + '検証'.repeat(16);
      const wire = formatLatexPostfixMessage(recipient, { messageId: 'fixture', subject, text: 'Body' }, smtp);
      const lines = /^Subject: [^\r\n]+(?:\r\n [^\r\n]+)*/mu.exec(wire)[0].split('\r\n');
      const parts = lines.map(line => {
        assert.ok(line.length <= 76, 'Encoded subject line used ' + line.length + ' columns');
        const word = /^(?:Subject:)? =\?UTF-8\?B\?([^?]+)\?=$/u.exec(line)[1];
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(word, 'base64'));
      });
      assert.equal(parts.join(''), subject);
    }
  }
});

test('DirectMail requires an explicit validated provider, fixed identity and one credential source', async t => {
  assert.equal(directMailFromEnv({}), undefined);
  const smtp = directMailFromEnv({
    ...config, SMTP_HOST: host, SMTP_PORT: '465', SMTP_FROM_ADDRESS: sender,
    SMTP_FROM_NAME: 'FellowEra', SMTP_REPLY_TO: replyTo,
  });
  assert.deepEqual(smtp, { provider: 'aliyun', host, port: 465, username: sender, fromAddress: sender,
    fromName: 'FellowEra', replyTo });
  assert.ok(Object.isFrozen(smtp));
  assertRedacted(smtp);
  for (const changes of [
    { SMTP_PROVIDER: undefined }, { SMTP_PROVIDER: 'other' }, { SMTP_HOST: 'other.invalid' }, { SMTP_PORT: '25' },
    { SMTP_USERNAME: undefined }, { SMTP_USERNAME: 'other@fellowera.com' }, { SMTP_FROM_ADDRESS: 'other@fellowera.com' },
    { SMTP_FROM_NAME: 'Example\r\nCc: ' + recipient }, { SMTP_REPLY_TO: recipient },
    { SMTP_PASSWORD: undefined }, { SMTP_PASSWORD: '' }, { SMTP_PASSWORD: password + '\n' },
    { SMTP_PASSWORD_FILE: '/unused' }, { SMTP_PASSWORD: undefined, SMTP_PASSWORD_FILE: 'relative' },
  ]) {
    assert.throws(() => directMailFromEnv({ ...config, ...changes }), error => {
      assertRedacted(error);
      return error instanceof TypeError;
    });
  }
  assert.throws(() => createLatexPostfixAccountEmail({ production: true, smtp: { ...smtp, host: 'other.invalid' } }), TypeError);
  const file = join(await temporaryDirectory(t), 'test-password');
  const env = { ...config, SMTP_PASSWORD: undefined, SMTP_PASSWORD_FILE: file };
  assert.throws(() => directMailFromEnv(env), /Cannot read SMTP_PASSWORD_FILE/u);
  await writeFile(file, password + '\nsecond-line', { mode: 0o600 });
  assert.throws(() => directMailFromEnv(env), /valid SMTP password/u);
  await writeFile(file, password + '\r\n');
  const sessions = fixture(t, 'plain');
  const deliver = createLatexPostfixAccountEmail({ testRecipient: recipient, smtp: directMailFromEnv(env) });
  await assert.rejects(deliver({ ...account, to: 'outside@directmail.invalid' }), TypeError);
  assert.equal(sessions.length, 0);
  await deliver(account);
  assert.equal(sessions.length, 1);
  assert.deepEqual(sessions[0].options, { host, port: 465, servername: host, rejectUnauthorized: true, minVersion: 'TLSv1.2' });
  assert.ok(sessions[0].authenticated);
  assert.match(sessions[0].body, /^From: FellowEra <invite@fellowera\.com>\r\nReply-To: support@fellowera\.com\r\n/u);
  assert.ok(sessions[0].body.includes(account.code));
  assert.ok(!sessions[0].body.includes(password));
});

test('DirectMail retries a definite temporary rejection only once and preserves the invitation receipt across transports', async t => {
  const ledger = await temporaryDirectory(t);
  const sessions = fixture(t, 'busy', 'accept');
  const options = { testRecipient: recipient, ledger };
  const deliver = createLatexPostfixInvitationEmail({ ...options, smtp: directMailFromEnv(config) });
  await assert.rejects(deliver({ ...invite, to: 'outside@directmail.invalid' }), TypeError);
  assert.equal(sessions.length, 0);
  await deliver(invite);
  assert.equal(sessions.length, 2);
  const [first, second] = sessions;
  assert.ok(first.authenticated && second.authenticated && first.body === second.body);
  assert.match(first.body, /^From: FellowEra <invite@fellowera\.com>\r\nReply-To: support@fellowera\.com\r\n/u);
  assert.ok(first.body.includes('Sample Owner') && first.body.includes('Study One'));
  const legacy = createLatexPostfixInvitationEmail(options);
  assert.equal(legacy.binding, deliver.binding);
  await legacy(invite);
  await deliver(invite);
  assert.equal(sessions.length, 2);
  const names = await readdir(ledger);
  assert.equal(names.length, 2);
  assert.ok(names.some(name => name.endsWith('.accepted.json')));
  for (const name of names) assertRedacted(await readFile(join(ledger, name), 'utf8'));
});

test('DirectMail stops after two transient attempts and does not repeat permanent failures', async t => {
  const ledger = await temporaryDirectory(t);
  const sessions = fixture(t, 'connect-error', 'temporary', 'denied', 'reject', 'untrusted');
  const smtp = directMailFromEnv(config);
  const deliver = createLatexPostfixInvitationEmail({ testRecipient: recipient, ledger, smtp });
  for (const count of [2, 3, 4, 5]) {
    await assert.rejects(deliver(invite), error => {
      assertRedacted(error);
      return error.retryable && error.transient === (count === 2);
    });
    assert.equal(sessions.length, count);
    assert.deepEqual(await readdir(ledger), []);
  }
  assert.ok(!sessions.at(-1).authStarted);
});

test('DirectMail holds uncertain DATA on disconnect, malformed reply or timeout across restarts', async t => {
  const ledger = await temporaryDirectory(t);
  const sessions = fixture(t, 'lost', 'invalid', 'timeout', 'lost');
  const realTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => realTimer(fn, ms === 5500 ? 10 : ms, ...args));
  const options = { ledger, testRecipient: recipient, smtp: directMailFromEnv(config) };
  for (let index = 0; index < 3; index++) {
    const item = { ...invite, idempotencyKey: invite.idempotencyKey + '-' + index };
    for (let run = 0; run < 2; run++) {
      await assert.rejects(createLatexPostfixInvitationEmail(options)(item), { retryable: false });
    }
    assert.equal(sessions.length, index + 1);
  }
  const files = await readdir(ledger);
  assert.equal(files.length, 3);
  assert.ok(files.every(name => name.endsWith('.started.json')));
  await assert.rejects(createLatexPostfixAccountEmail(options)(account), { retryable: false });
  assert.equal(sessions.length, 4);
});
