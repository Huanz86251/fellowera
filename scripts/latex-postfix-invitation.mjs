import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import tls from 'node:tls';
import { normalizeInvitationEmail } from './latex-account-invitations.mjs';
import { invitationFrom, projectInvitationMessage } from './latex-invitation-email.mjs';
import { accountVerificationCopy, accountVerificationMessage } from './latex-account-email-message.mjs';

const defaultPort = 10025;
const sender = 'invite@fellowera.com';
const hash = (contents) => createHash('sha256').update(contents).digest('hex');
const directMailHost = 'smtpdm-us-east-1.aliyuncs.com';
const directMailReply = 'support@fellowera.com';
// Keep credentials out of serialized settings, receipts and diagnostics.
const passwords = new WeakMap();

export function directMailFromEnv(env) {
  const {
    SMTP_PROVIDER: provider, SMTP_USERNAME: username, SMTP_PASSWORD: inline, SMTP_PASSWORD_FILE: file,
    SMTP_HOST: host = directMailHost, SMTP_PORT: port = '465', SMTP_FROM_ADDRESS: fromAddress = sender,
    SMTP_FROM_NAME: fromName = 'FellowEra', SMTP_REPLY_TO: replyTo = directMailReply,
  } = env;
  if (provider === undefined && [username, inline, file, env.SMTP_HOST, env.SMTP_PORT, env.SMTP_FROM_ADDRESS,
    env.SMTP_FROM_NAME, env.SMTP_REPLY_TO].every(value => value === undefined)) return undefined;
  if (provider !== 'aliyun' || host !== directMailHost || port !== '465' || username !== sender ||
      fromAddress !== sender || fromName !== 'FellowEra' || replyTo !== directMailReply) {
    throw new TypeError('Configure the approved Aliyun DirectMail endpoint and sender.');
  }
  if ((inline === undefined) === (file === undefined) ||
      (file !== undefined && (typeof file !== 'string' || !isAbsolute(file)))) {
    throw new TypeError('Set either SMTP_PASSWORD or an absolute SMTP_PASSWORD_FILE.');
  }
  let password = inline;
  if (file !== undefined) {
    try { password = readFileSync(file, 'utf8').replace(/\r?\n$/u, ''); }
    catch { throw new TypeError('Cannot read SMTP_PASSWORD_FILE.'); }
  }
  if (typeof password !== 'string' || !password || /[\s\p{Cc}]/u.test(password) || Buffer.byteLength(password) > 256) {
    throw new TypeError('Configure a valid SMTP password.');
  }
  const smtp = Object.freeze({ provider, host, port: 465, username, fromAddress, fromName, replyTo });
  passwords.set(smtp, password);
  return smtp;
}

class SubmissionUnconfirmed extends Error {
  constructor(retryable, transient = false) {
    super('Mail submission could not be confirmed.');
    // The existing callers use retryable to mean that no delivery took place.
    // Only transient errors also permit an immediate second SMTP attempt.
    this.retryable = retryable;
    this.transient = transient;
  }
}

function reportSubmission(attempt, result) {
  // A broken log sink must never change the outcome of an SMTP transaction.
  try { console.info(JSON.stringify({ event: 'mail-submission', provider: 'aliyun', attempt, result })); }
  catch { /* best effort */ }
}

async function submit(to, message, port, smtp) {
  if (!smtp) return submitOnce(to, message, port, smtp);
  for (let attempt = 1; ; attempt++) {
    try {
      const receipt = await submitOnce(to, message, port, smtp);
      reportSubmission(attempt, 'accepted');
      return receipt;
    } catch (error) {
      const retry = attempt === 1 && error.retryable && error.transient;
      reportSubmission(attempt, retry ? 'retrying' : error.retryable ? 'failed' : 'unconfirmed');
      if (!retry) throw error;
      await pause(300);
    }
  }
}

async function submitOnce(to, message, port, smtp) {
  let socket, chunks, timeout, buffer = '', bodyWritten = false;

  async function readReply(expected) {
    let code;
    const lines = [];
    for (let line = 0; line < 64; line++) {
      while (!buffer.includes('\r\n')) {
        const next = await chunks.next();
        if (next.done) throw new SubmissionUnconfirmed(!bodyWritten, !bodyWritten);
        buffer += next.value;
        if (buffer.length > 32_768) throw new SubmissionUnconfirmed(!bodyWritten);
      }
      const end = buffer.indexOf('\r\n');
      const row = /^(\d{3})(?:([ -])(.*))?$/u.exec(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (!row || code && code !== row[1]) throw new SubmissionUnconfirmed(!bodyWritten);
      code = row[1];
      lines.push(row[3] ?? '');
      if (row[2] !== '-') {
        if (Number(code) === expected) return lines;
        // A final SMTP rejection explicitly leaves the message unaccepted.
        throw new SubmissionUnconfirmed(!bodyWritten || /^[45]/u.test(code), code.startsWith('4'));
      }
    }
    throw new SubmissionUnconfirmed(!bodyWritten);
  }

  async function command(line, expected) {
    socket.write(line + '\r\n');
    return readReply(expected);
  }

  try {
    socket = smtp
      ? tls.connect({ host: smtp.host, port: smtp.port, servername: smtp.host, rejectUnauthorized: true, minVersion: 'TLSv1.2' })
      : createConnection({ host: '127.0.0.1', port });
    socket.setEncoding('ascii');
    chunks = socket[Symbol.asyncIterator]();
    timeout = setTimeout(() => socket.destroy(new SubmissionUnconfirmed(!bodyWritten, !bodyWritten)), smtp ? 5_500 : 8_000);
    await readReply(220);
    const features = await command(smtp ? 'EHLO fellowera.com' : 'EHLO [127.0.0.1]', 250);
    if (smtp) {
      if (!socket.authorized) throw new SubmissionUnconfirmed(true);
      const mechanisms = features.filter(row => /^AUTH[ =]/iu.test(row))
        .flatMap(row => row.slice(5).toUpperCase().split(/\s+/u));
      const encode = value => Buffer.from(value, 'utf8').toString('base64');
      if (mechanisms.includes('LOGIN')) {
        await command('AUTH LOGIN', 334);
        await command(encode(smtp.username), 334);
        await command(encode(passwords.get(smtp)), 235);
      } else if (mechanisms.includes('PLAIN')) {
        await command('AUTH PLAIN ' + encode('\0' + smtp.username + '\0' + passwords.get(smtp)), 235);
      } else throw new SubmissionUnconfirmed(true);
    }
    await command('MAIL FROM:<' + (smtp?.fromAddress ?? sender) + '>', 250);
    await command('RCPT TO:<' + to + '>', 250);
    await command('DATA', 354);
    bodyWritten = true;
    const response = await command(message.replace(/(^|\r\n)\./gu, '$1..') + '\r\n.', 250);
    // Only the local queue has a trusted Postfix queue ID.
    return smtp ? null : /\bqueued as ([a-z0-9]{1,40})$/iu.exec(response.at(-1))?.[1] ?? null;
  } catch (error) {
    if (error instanceof SubmissionUnconfirmed) throw error;
    const temporary = ['ETIMEDOUT', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'EHOSTUNREACH',
      'ENETUNREACH', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code);
    throw new SubmissionUnconfirmed(!bodyWritten, !bodyWritten && temporary);
  } finally {
    clearTimeout(timeout);
    socket?.destroy();
  }
}

async function synchronize(folder) {
  const directory = await open(folder, 'r');
  try { await directory.sync(); }
  finally { await directory.close(); }
}

async function saveNew(folder, name, value) {
  const file = await open(join(folder, name), 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value) + '\n');
    await file.sync();
  } finally { await file.close(); }
  await synchronize(folder);
}

async function readReceipt(folder, name) {
  try { return JSON.parse(await readFile(join(folder, name), 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function mimeHeader(value, encodeAll = false) {
  if (!encodeAll && value.length <= 69 && /^[\x20-\x7e]+$/u.test(value)) return value;
  const words = [];
  let chunk = '';
  const encode = (word) => '=?UTF-8?B?' + Buffer.from(word).toString('base64') + '?=';
  // RFC 2047 counts "Subject: " and the 12-character wrapper in the
  // 76-column limit. The first line fits 13 complete Base64 groups.
  for (const character of value) {
    const budget = words.length === 0 ? 39 : 42;
    if (Buffer.byteLength(chunk + character) > budget) {
      words.push(encode(chunk));
      chunk = '';
    }
    chunk += character;
  }
  words.push(encode(chunk));
  return words.join('\r\n ');
}

function recipientHeader(address) {
  // Some MIME readers decode a leading encoded word even in an addr-spec.
  // Protect the literal equals sign with an RFC 5322 quoted pair in To only.
  if (!/^=\?[^?]+\?[bq]\?[^?]+\?=/u.test(address)) return address;
  const [local, domain] = address.split('@');
  return '"' + local.replaceAll('=?', '\\=?') + '"@' + domain;
}

function base64Part(type, body) {
  const encoded = Buffer.from(body, 'utf8').toString('base64').match(/.{1,76}/gu) ?? [];
  return ['Content-Type: ' + type + '; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', ...encoded];
}

function quotedPrintable(lines) {
  const output = [];
  for (const line of lines) {
    const bytes = Buffer.from(line, 'utf8');
    let physical = '';
    for (let index = 0; index < bytes.length; index++) {
      const byte = bytes[index];
      const literal = byte >= 33 && byte <= 126 && byte !== 61 || byte === 32 && index + 1 < bytes.length;
      const token = literal ? String.fromCharCode(byte) : '=' + byte.toString(16).toUpperCase().padStart(2, '0');
      if (physical.length + token.length > 75) {
        output.push(physical + '=');
        physical = '';
      }
      physical += token;
    }
    output.push(physical);
  }
  return output;
}

function bodyPart(type, body, legacyBody) {
  if (legacyBody) return base64Part(type, body);
  const lines = body.split(/\r\n?|\n/u);
  const ascii = lines.every(line => line.length <= 998 && /^[\x20-\x7e]*$/u.test(line));
  return ['Content-Type: ' + type + '; charset=UTF-8', 'Content-Transfer-Encoding: ' + (ascii ? '7bit' : 'quoted-printable'),
    '', ...(ascii ? lines : quotedPrintable(lines))];
}

export function formatLatexPostfixMessage(to, { subject, text, html, fromName, messageId, legacyBody = true }, smtp) {
  if ((smtp !== undefined && !passwords.has(smtp)) || typeof to !== 'string' ||
      normalizeInvitationEmail(to) !== to || !/^[a-z0-9][a-z0-9.-]{1,160}$/iu.test(messageId ?? '')) {
    throw new TypeError('Invalid local mail envelope.');
  }
  const date = new Date().toUTCString().replace(/ GMT$/u, ' +0000');
  const from = smtp ? smtp.fromName + ' <' + smtp.fromAddress + '>'
    : fromName ? mimeHeader(fromName, true) + '\r\n <' + sender + '>' : invitationFrom;
  const headers = [
    'From: ' + from, ...(smtp ? ['Reply-To: ' + smtp.replyTo] : []),
    'To: ' + recipientHeader(to), 'Subject: ' + mimeHeader(subject), 'Date: ' + date,
    'Message-ID: <' + messageId + '@fellowera.com>', 'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
  ];
  const plain = bodyPart('text/plain', text, legacyBody);
  if (!html) return [...headers, ...plain].join('\r\n');
  const boundary = 'fellowera_' + hash(messageId).slice(0, 32);
  return [...headers, 'Content-Type: multipart/alternative;', ' boundary="' + boundary + '"', '',
    '--' + boundary, ...plain, '--' + boundary, ...bodyPart('text/html', html, legacyBody), '--' + boundary + '--'].join('\r\n');
}

export function createLatexPostfixInvitationEmail({ ledger, testRecipient, production = false, port = defaultPort, smtp }) {
  const test = typeof testRecipient === 'string' && normalizeInvitationEmail(testRecipient) === testRecipient && testRecipient.endsWith('.invalid');
  if ((smtp !== undefined && !passwords.has(smtp)) || typeof ledger !== 'string' || !isAbsolute(ledger) || typeof production !== 'boolean' ||
      (production ? testRecipient !== undefined : !test) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TypeError('Configure local project invitation mail.');
  }
  const accepts = (address) => production ? typeof address === 'string' && normalizeInvitationEmail(address) === address : address === testRecipient;
  const deliver = async ({ to, link, idempotencyKey, context }) => {
    if (!accepts(to) || typeof link !== 'string' ||
        !/^fellowera-invitation-[A-Za-z0-9_-]{1,128}$/u.test(idempotencyKey ?? '')) {
      throw new TypeError('Invalid local invitation submission.');
    }
    const message = projectInvitationMessage(link, context);
    const id = hash(idempotencyKey), digest = hash(to + '\0' + link);
    const started = id + '.started.json', accepted = id + '.accepted.json';
    await mkdir(ledger, { recursive: true, mode: 0o700 });
    const alreadyAccepted = async () => {
      const previous = await readReceipt(ledger, accepted);
      if (!previous) return false;
      if (previous.digest !== digest) throw new SubmissionUnconfirmed(false);
      return true;
    };
    if (await alreadyAccepted()) return;
    try { await saveNew(ledger, started, { digest, startedAt: Date.now() }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (await alreadyAccepted()) return;
      // An interrupted submission may have reached the queue. Keep its claim for reconciliation.
      throw new SubmissionUnconfirmed(false);
    }
    let queueId;
    try {
      const formatted = formatLatexPostfixMessage(to, {
        ...message, messageId: 'fellowera-invite.' + id, legacyBody: context?.messageVersion !== 2,
      }, smtp);
      queueId = await submit(to, formatted, port, smtp);
    }
    catch (error) {
      if (error.retryable) {
        await unlink(join(ledger, started));
        await synchronize(ledger);
      }
      throw error;
    }
    await saveNew(ledger, accepted, { digest, queueId, acceptedAt: Date.now() });
  };
  deliver.accepts = accepts;
  deliver.workbenchEnabled = production;
  deliver.supportsCommenterInvitations = true;
  // Bind to the same receipt ledger across transport migrations and password rotations.
  deliver.binding = hash('strata/latex/loopback-postfix/v1\0' + ledger + '\0' + (production ? 'production' : testRecipient) + '\0' + port);
  return deliver;
}

const mailHtmlCharacters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeMailHtml = (value) => value.replace(/[&<>"']/gu, character => mailHtmlCharacters[character]);

function accountVerificationHtml({ lang, dir, subject, operation, code, instructions, unexpected, referenceLabel, reference }) {
  const paragraph = (value) => `<p style="margin:0 0 16px">${escapeMailHtml(value)}</p>`;
  const officialInstructions = escapeMailHtml(instructions)
    .replace('fellowera.com', '<a href="https://fellowera.com/" style="color:#263e35">fellowera.com</a>');
  return `<!doctype html><html lang="${escapeMailHtml(lang)}" dir="${escapeMailHtml(dir)}"><body ` +
    'style="margin:0;padding:24px;background:#f5f3ee;color:#24342d;font:16px/1.55 Arial,sans-serif">' +
    '<main style="max-width:540px;margin:auto;padding:24px;border:1px solid #d9e2da;background:#ffffff">' +
    '<div style="font-weight:bold;color:#244737">FellowEra</div>' +
    `<h1 style="margin:12px 0 18px;font-size:21px">${escapeMailHtml(subject)}</h1>` +
    (operation ? paragraph(operation) : '') +
    `<p style="margin:0 0 16px"><code dir="ltr" style="background:#edf3ee;padding:8px 12px;font-size:23px">${escapeMailHtml(code)}</code></p>` +
    `<p style="margin:0 0 16px">${officialInstructions}</p>` + paragraph(unexpected) +
    (reference ? `<p style="margin:0;color:#52635a;font-size:13px">${escapeMailHtml(referenceLabel)} <bdi dir="ltr">${reference}</bdi></p>` : '') +
    '</main></body></html>';
}

export function createLatexPostfixAccountEmail({ testRecipient, production = false, port = defaultPort, smtp }) {
  const test = typeof testRecipient === 'string' && normalizeInvitationEmail(testRecipient) === testRecipient && testRecipient.endsWith('.invalid');
  if ((smtp !== undefined && !passwords.has(smtp)) || !Number.isInteger(port) || port < 1 || port > 65535 || typeof production !== 'boolean' ||
      (production ? testRecipient !== undefined : !test)) throw new TypeError('Configure local account email delivery.');
  const accepts = (address) => production || address === testRecipient;
  const deliver = async ({ to, code, locale, purpose, challengeId }) => {
    if (normalizeInvitationEmail(to) !== to || !accepts(to) || !/^\d{8}$/u.test(code) || !/^[a-f0-9]{64}$/u.test(challengeId)) {
      throw new TypeError('Invalid local account email.');
    }
    const reference = challengeId.slice(0, 12);
    const { subject, text } = accountVerificationMessage(locale, code, purpose, reference);
    const html = accountVerificationHtml(accountVerificationCopy(locale, code, purpose, reference));
    const formatted = formatLatexPostfixMessage(to, {
      subject, text, html, messageId: 'fellowera-code.' + challengeId, legacyBody: false,
    }, smtp);
    await submit(to, formatted, port, smtp);
  };
  deliver.accepts = accepts;
  return deliver;
}
