// Reopen synthetic production messages in a separate MIME implementation.
// The account sender writes only to this in-memory stream. Invitations use
// the same wire formatter directly, without creating a receipt ledger.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Duplex } from 'node:stream';
import { mock } from 'node:test';
import tls from 'node:tls';
import { accountVerificationMessage } from '../../scripts/latex-account-email-message.mjs';
import { projectInvitationMessage } from '../../scripts/latex-invitation-email.mjs';
import { createLatexPostfixAccountEmail, directMailFromEnv, formatLatexPostfixMessage } from '../../scripts/latex-postfix-invitation.mjs';
import { webLocales } from '../../src/app/web-locales.js';

const sender = 'invite@fellowera.com';
const smtp = directMailFromEnv({ SMTP_PROVIDER: 'aliyun', SMTP_USERNAME: sender, SMTP_PASSWORD: randomBytes(24).toString('hex') });
const recipients = [
  'review+copy', '=?utf-8?q?report?=+copy', '=?utf-8?b?enp6?=', '=?utf-8?q?one?=.=?utf-8?q?two?=',
  'research=?tag', '=?notes', 'team.=?utf-8?q?literal?=',
].map(local => local + '@fixture.invalid');
const code = '01234567', challengeId = '42ab'.repeat(16);
const title = 'Night sky “test” — αβγ 🧑🏾‍🔬 次 & <Éléonore>';
const messages = [];
let wire, to;
mock.method(console, 'info', () => {});
mock.method(tls, 'connect', () => {
  const replies = ['250-fixture\r\n250 AUTH PLAIN', '235 OK', '250 OK', '250 OK', '354 Continue', '250 OK'];
  const socket = new Duplex({
    read() {},
    write(chunk, encoding, done) {
      const line = chunk.toString('utf8');
      if (replies.length === 3) assert.equal(line, 'RCPT TO:<' + to + '>\r\n');
      if (replies.length === 1) {
        assert.ok(line.endsWith('\r\n.\r\n'));
        wire = line.slice(0, -5).replace(/(^|\r\n)\.\./gu, '$1.');
      }
      socket.push(replies.shift() + '\r\n');
      done();
    },
  });
  socket.authorized = true;
  socket.push('220 fixture\r\n');
  return socket;
});

for (const [index, { id, tag, dir }] of webLocales.entries()) {
  to = recipients[index % recipients.length];
  const send = createLatexPostfixAccountEmail({ testRecipient: to, smtp });
  for (const purpose of ['sign-in', 'register-password', 'reset-password', 'link-email']) {
    wire = undefined;
    await send({ to, locale: id, code, challengeId, purpose });
    assert.ok(wire);
    const reference = challengeId.slice(0, 12);
    messages.push({ tag, dir, to, wire, code, reference, ...accountVerificationMessage(id, code, purpose, reference) });
  }
  const link = 'https://fixture.invalid/latex/?view=invite&lang=' + id + '#project-invite=fe_invite_' + 'A'.repeat(43);
  for (const role of ['editor', 'viewer', 'commenter']) {
    const message = projectInvitationMessage(link, { role, messageVersion: 2, projectTitle: title,
      inviterName: 'Casey & Co.', expiresAt: Date.parse('2031-11-18T16:48:37Z') });
    const formatted = formatLatexPostfixMessage(to, {
      ...message, messageId: 'fellowera-invite.' + challengeId, legacyBody: false,
    }, smtp);
    messages.push({ tag, dir, to, wire: formatted, link, title, ...message });
  }
}
mock.restoreAll();
const headers = messages.map(({ wire, subject }) => [
  /^Subject: [^\r\n]+(?:\r\n [^\r\n]+)*/mu.exec(wire)[0], subject,
]);
execFileSync('perl', ['.github/format-checks/mail-headers.pl'], {
  input: JSON.stringify(headers), stdio: ['pipe', 'inherit', 'inherit'],
});
execFileSync('python3', ['-I', '.github/format-checks/mail.py'], {
  input: JSON.stringify(messages), stdio: ['pipe', 'inherit', 'inherit'],
});
