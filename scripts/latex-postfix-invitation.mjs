import { createHash } from 'node:crypto';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { normalizeInvitationEmail } from './latex-account-invitations.mjs';
import { invitationFrom, projectInvitationMessage } from './latex-invitation-email.mjs';
import { accountVerificationCopy, accountVerificationMessage } from './latex-account-email-message.mjs';

const defaultPort = 10025;
const sender = 'invite@fellowera.com';
const hash = (contents) => createHash('sha256').update(contents).digest('hex');

class SubmissionUnconfirmed extends Error {
  constructor(retryable) {
    super('Local mail submission could not be confirmed.');
    this.retryable = retryable;
  }
}

async function submit(to, message, port) {
  const socket = createConnection({ host: '127.0.0.1', port });
  socket.setEncoding('ascii');
  const chunks = socket[Symbol.asyncIterator]();
  const timeout = setTimeout(() => socket.destroy(), 8_000);
  let buffer = '', bodyWritten = false;

  async function readReply(expected) {
    let code;
    for (let line = 0; line < 64; line++) {
      while (!buffer.includes('\r\n')) {
        const next = await chunks.next();
        if (next.done) throw new SubmissionUnconfirmed(!bodyWritten);
        buffer += next.value;
        if (buffer.length > 32_768) throw new SubmissionUnconfirmed(!bodyWritten);
      }
      const end = buffer.indexOf('\r\n');
      const row = /^(\d{3})([ -])(.*)$/u.exec(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (!row || code && code !== row[1]) throw new SubmissionUnconfirmed(!bodyWritten);
      code = row[1];
      if (row[2] === ' ') {
        if (Number(code) === expected) return row[3];
        // A final SMTP rejection explicitly leaves the message unaccepted.
        throw new SubmissionUnconfirmed(!bodyWritten || /^[45]/u.test(code));
      }
    }
    throw new SubmissionUnconfirmed(!bodyWritten);
  }

  async function command(line, expected) {
    socket.write(line + '\r\n');
    return readReply(expected);
  }

  try {
    await readReply(220);
    await command('EHLO [127.0.0.1]', 250);
    await command('MAIL FROM:<' + sender + '>', 250);
    await command('RCPT TO:<' + to + '>', 250);
    await command('DATA', 354);
    bodyWritten = true;
    const response = await command(message.replace(/(^|\r\n)\./gu, '$1..') + '\r\n.', 250);
    return /\bqueued as ([a-z0-9]{1,40})$/iu.exec(response)?.[1] ?? null;
  } catch (error) {
    throw error instanceof SubmissionUnconfirmed ? error : new SubmissionUnconfirmed(!bodyWritten);
  } finally {
    clearTimeout(timeout);
    socket.destroy();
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
  for (const character of value) {
    if (Buffer.byteLength(chunk + character) > 42) {
      words.push(encode(chunk));
      chunk = '';
    }
    chunk += character;
  }
  words.push(encode(chunk));
  return words.join('\r\n ');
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

export function formatLatexPostfixMessage(to, { subject, text, html, fromName, messageId, legacyBody = true }) {
  if (typeof to !== 'string' || normalizeInvitationEmail(to) !== to || !/^[a-z0-9][a-z0-9.-]{1,160}$/iu.test(messageId ?? '')) {
    throw new TypeError('Invalid local mail envelope.');
  }
  const date = new Date().toUTCString().replace(/ GMT$/u, ' +0000');
  const from = fromName ? mimeHeader(fromName, true) + '\r\n <' + sender + '>' : invitationFrom;
  const headers = [
    'From: ' + from, 'To: ' + to, 'Subject: ' + mimeHeader(subject), 'Date: ' + date,
    'Message-ID: <' + messageId + '@fellowera.com>', 'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
  ];
  const plain = bodyPart('text/plain', text, legacyBody);
  if (!html) return [...headers, ...plain].join('\r\n');
  const boundary = 'fellowera_' + hash(messageId).slice(0, 32);
  return [...headers, 'Content-Type: multipart/alternative;', ' boundary="' + boundary + '"', '',
    '--' + boundary, ...plain, '--' + boundary, ...bodyPart('text/html', html, legacyBody), '--' + boundary + '--'].join('\r\n');
}

export function createLatexPostfixInvitationEmail({ ledger, testRecipient, production = false, port = defaultPort }) {
  const test = typeof testRecipient === 'string' && normalizeInvitationEmail(testRecipient) === testRecipient && testRecipient.endsWith('.invalid');
  if (typeof ledger !== 'string' || !isAbsolute(ledger) || typeof production !== 'boolean' ||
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
    try { queueId = await submit(to, formatLatexPostfixMessage(to, { ...message, messageId: 'fellowera-invite.' + id, legacyBody: context?.messageVersion !== 2 }), port); }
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

export function createLatexPostfixAccountEmail({ testRecipient, production = false, port = defaultPort }) {
  const test = typeof testRecipient === 'string' && normalizeInvitationEmail(testRecipient) === testRecipient && testRecipient.endsWith('.invalid');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof production !== 'boolean' ||
      (production ? testRecipient !== undefined : !test)) throw new TypeError('Configure local account email delivery.');
  const accepts = (address) => production || address === testRecipient;
  const deliver = async ({ to, code, locale, purpose, challengeId }) => {
    if (normalizeInvitationEmail(to) !== to || !accepts(to) || !/^\d{8}$/u.test(code) || !/^[a-f0-9]{64}$/u.test(challengeId)) {
      throw new TypeError('Invalid local account email.');
    }
    const reference = challengeId.slice(0, 12);
    const { subject, text } = accountVerificationMessage(locale, code, purpose, reference);
    const html = accountVerificationHtml(accountVerificationCopy(locale, code, purpose, reference));
    await submit(to, formatLatexPostfixMessage(to, { subject, text, html, messageId: 'fellowera-code.' + challengeId, legacyBody: false }), port);
  };
  deliver.accepts = accepts;
  return deliver;
}
