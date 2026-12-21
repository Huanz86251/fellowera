import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { projectInvitationMessage } from '../../scripts/latex-invitation-email.mjs';
import { createLatexPostfixInvitationEmail } from '../../scripts/latex-postfix-invitation.mjs';
import { webLocales } from '../../src/app/web-locales.js';
import { workspaceAccountMessages } from '../../src/app/workspace-account-copy.js';

const context = { role: 'commenter', messageVersion: 2, expiresAt: Date.parse('2031-11-18T16:48:37Z'),
  projectTitle: 'Calibration <appendix> & figures', inviterName: 'Mira Chen' };
const token = 'fe_invite_' + randomBytes(32).toString('base64url');
const link = locale => `https://fellowera.com/latex/?view=invite&lang=${locale}#project-invite=${token}`;

test('renders a named Commenter invitation in every supported mail locale', () => {
  const inline = { en: 'Commenter', zh: '批注者' };
  const translatedPermissions = new Set();
  for (const { id, tag, dir } of webLocales) {
    const href = link(id);
    const { subject, text, html, fromName } = projectInvitationMessage(href, context);
    const role = inline[id] ?? workspaceAccountMessages(id).Commenter;
    assert.ok(role, id);
    assert.ok(subject.includes(context.projectTitle), id);
    assert.equal(fromName, undefined, id);
    assert.ok(!subject.includes(context.inviterName), id);
    assert.ok(text.includes('\n' + role + '\n\n'), id);
    assert.ok(html.includes(`<dd><bdi>${role}</bdi></dd>`), id);
    const permission = /<\/dl><p>([^<]+)<\/p>/u.exec(html)?.[1];
    assert.ok(permission && text.includes('\n\n' + permission + '\n\n'), id);
    assert.doesNotMatch(permission, /[{}\p{Bidi_Control}]/u);
    if (dir === 'rtl') assert.match(permission, id === 'he' ? /\p{Script=Hebrew}/u : /\p{Script=Arabic}/u);
    translatedPermissions.add(permission);
    const viewer = projectInvitationMessage(href, { ...context, role: 'viewer' });
    const editor = projectInvitationMessage(href, { ...context, role: 'editor' });
    for (const other of [viewer, editor]) {
      assert.equal(other.subject, subject, id);
      assert.ok(!other.html.includes(role + '</bdi>'), id);
      assert.ok(!other.text.includes(permission), id);
    }
    assert.ok(html.includes(`<html lang="${tag}" dir="${dir}">`), id);
    assert.ok(html.includes('<time datetime="2031-11-18T16:48:37.000Z">'), id);
    assert.ok(html.includes('Calibration &lt;appendix&gt; &amp; figures'), id);
    assert.equal(text.split('\n').filter(line => line === href).length, 1, id);
    assert.equal([...html.matchAll(/ href="([^"]+)"/gu)][0][1].replace('&amp;', '&'), href, id);
    assert.equal([...html.matchAll(/ href=/gu)].length, 1, id);
    assert.doesNotMatch(html, /<img|<script|\s(?:src|ping)=/u);
  }
  assert.equal(webLocales.length, 30);
  assert.equal(translatedPermissions.size, 30);
  const english = projectInvitationMessage(link('en'), context);
  assert.match(english.text, /You can view the saved source and add or reply to cloud comments\./u);
  assert.equal(projectInvitationMessage(link('unrecognized'), context).subject, english.subject);
  assert.throws(() => projectInvitationMessage(link('en'), { ...context, messageVersion: undefined }), /Invalid Commenter invitation context/);
});

function decodePart(part, media) {
  const separator = part.indexOf('\r\n\r\n');
  const headers = part.slice(0, separator);
  assert.match(headers, /Content-Transfer-Encoding: quoted-printable/u);
  assert.ok(headers.includes('Content-Type: ' + media + '; charset=UTF-8'));
  const encoded = part.slice(separator + 4).replace(/\r\n$/u, '').replace(/=\r\n/gu, '').replace(/\r\n/gu, '\n');
  const binary = encoded.replace(/=([0-9a-f]{2})/giu, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
  return Buffer.from(binary, 'latin1').toString('utf8');
}

test('native Postfix Commenter mail retains its one envelope, MIME link and accepted queue receipt', { timeout: 8_000 }, async t => {
  const ledger = await mkdtemp(join(tmpdir(), 'commenter-smtp-ledger-'));
  const to = 'named-commenter@fixture.invalid';
  const received = [];
  const commands = [];
  const socketServer = createServer(socket => {
    socket.setEncoding('ascii');
    let bytes = '';
    let writing = false;
    const reply = (line) => socket.write(line + '\r\n');
    reply('220 local synthetic SMTP');
    socket.on('data', chunk => {
      bytes += chunk;
      if (writing) {
        if (!bytes.endsWith('\r\n.\r\n')) return;
        received.push(bytes.slice(0, -5));
        reply('250 Ok: queued as LOCALCOMMENTER');
        return;
      }
      if (!bytes.endsWith('\r\n')) return;
      const command = bytes.slice(0, -2);
      bytes = '';
      commands.push(command);
      if (command === 'DATA') { writing = true; reply('354 continue'); }
      else if (['EHLO [127.0.0.1]', 'MAIL FROM:<invite@fellowera.com>', `RCPT TO:<${to}>`].includes(command)) reply('250 OK');
      else reply('550 outside the synthetic test');
    });
  });
  socketServer.listen(0, '127.0.0.1');
  await once(socketServer, 'listening');
  t.after(async () => {
    await new Promise(resolve => socketServer.close(resolve));
    await rm(ledger, { recursive: true, force: true });
  });
  const options = { ledger, testRecipient: to, port: socketServer.address().port };
  const mailer = createLatexPostfixInvitationEmail(options);
  const idempotencyKey = 'fellowera-invitation-commenter-proof';
  const submission = { to, link: link('ar'), idempotencyKey, context };
  assert.equal(mailer.supportsCommenterInvitations, true);
  await assert.rejects(mailer({ ...submission, to: 'other@fixture.invalid' }), TypeError);
  await assert.rejects(mailer({ ...submission, context: { ...context, expiresAt: null } }), /Invalid Commenter invitation context/);
  assert.deepEqual(commands, []);
  assert.deepEqual(await readdir(ledger), []);
  await mailer(submission);
  const restarted = createLatexPostfixInvitationEmail(options);
  assert.equal(restarted.binding, mailer.binding);
  await restarted(submission);
  assert.deepEqual(commands, ['EHLO [127.0.0.1]', 'MAIL FROM:<invite@fellowera.com>', `RCPT TO:<${to}>`, 'DATA']);
  assert.equal(received.length, 1);
  const [message] = received;
  const id = createHash('sha256').update(idempotencyKey).digest('hex');
  assert.deepEqual((await readdir(ledger)).sort(), [id + '.accepted.json', id + '.started.json']);
  assert.ok(message.includes(`\r\nMessage-ID: <fellowera-invite.${id}@fellowera.com>\r\n`));
  const boundary = /boundary="([^"]+)"/u.exec(message)?.[1];
  assert.ok(boundary);
  const [, plain, rich, end] = message.split('--' + boundary);
  assert.equal(end, '--');
  const expected = projectInvitationMessage(submission.link, context);
  assert.equal(decodePart(plain, 'text/plain'), expected.text);
  assert.equal(decodePart(rich, 'text/html'), expected.html);
});
