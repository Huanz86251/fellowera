import { clientNetworkKey } from '../src/shared/client-network.js';
import { minimumRatings } from './rating-policy.mjs';

const origin = 'https://fellowera.com';
const bodyLimit = 4096;
const encoder = new TextEncoder();

// The deployed Worker is standalone. Tests keep these public IDs in sync with
// the site, so a caller cannot submit a URL or document name as a tool label.
const locales = new Set(`zh en zh-hant fr es-es es-ar pt-pt pt-br vi fil-ph ms-my ar de it ja ko hi id ru th tr nl pl
  uk bn fa ur he sw ta`.split(/\s+/u));
const tools = new Set(`home latex pdf latex-editor
  add-image-to-pdf add-page-numbers-to-pdf add-pdf-bookmarks add-pdf-table-of-contents add-text-to-pdf
  add-watermark-to-pdf attach-files-to-pdf batch-compress-pdf batch-replace-pdf-text compare-pdf compress-pdf
  copy-pages-within-one-pdf create-pdf-booklet crop-pdf csv-to-excel csv-viewer delete-pdf-pages diagram-editor
  edit-pdf-text excel-to-csv excel-to-pdf excel-viewer extract-images-from-pdf extract-pdf-attachments extract-pdf-pages
  fill-pdf fill-pdf-from-spreadsheet flatten-pdf-annotations flatten-pdf-form-fields image-converter insert-pdf-pages
  jpg-to-pdf json-diff json-formatter json-schema-generator json-validator json-viewer jsonl-viewer latex-citations
  latex-pdf-appendix latex-templates latex-word-import latex-zip-to-pdf magnet-link-parser merge-pdf ocr-pdf
  office-to-pdf organize-pdf pdf-bates-numbering pdf-document-title pdf-editor pdf-form-responses-to-excel
  pdf-opening-view pdf-page-labels pdf-to-excel pdf-to-jpg pdf-to-pdfa pdf-to-png pdf-to-text pdf-to-word pdf-viewer
  powerpoint-to-pdf protect-pdf unlock-pdf redact-pdf remove-blank-pdf-pages remove-duplicate-pdf-pages remove-pdf-metadata
  replace-image-in-pdf replace-pdf-pages resize-pdf-pages rotate-pdf search-pdf sign-pdf split-pdf split-pdf-spreads
  straighten-pdf word-to-pdf yaml-json`.split(/\s+/u));

function reply(status, retry, reason) {
  const headers = { 'Cache-Control': 'no-store' };
  if (status === 405) headers.Allow = 'POST';
  if (reason) headers['X-Feedback-Limit'] = reason;
  if (retry) headers['Retry-After'] = String(retry);
  return new Response(null, { status, headers });
}

async function readSubmission(body) {
  const reader = body.getReader();
  const bytes = new Uint8Array(bodyLimit);
  let count = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > bodyLimit) {
        await reader.cancel();
        return;
      }
      bytes.set(value, count - value.byteLength);
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count)));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const { message = '' } = data;
    if (typeof message !== 'string' || [...message].length > 500 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]/u.test(message)) return;
    if (Object.hasOwn(data, 'receipt')) {
      if (Object.keys(data).length !== 2 || !message.trim() || typeof data.receipt !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(data.receipt)) return;
      return { receipt: data.receipt, message: message.trim() };
    }
    if (Object.keys(data).some(key => !['rating', 'message', 'locale', 'tool', 'shareRating', 'quick'].includes(key))) return;
    const { rating, locale, tool } = data;
    const shareRating = Object.hasOwn(data, 'shareRating') ? data.shareRating : false;
    const quick = Object.hasOwn(data, 'quick');
    if (!Number.isInteger(rating) || rating < 1 || rating > 5 || !locales.has(locale) || !tools.has(tool) ||
        typeof shareRating !== 'boolean' || (quick && (data.quick !== true || !shareRating || message !== ''))) return;
    return { rating, message: message.trim(), locale, tool, shareRating, quick };
  } catch {
    return;
  } finally {
    reader.releaseLock();
  }
}

const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

async function tagsFor(db, address) {
  // Use the primary database clock at UTC rollover. Retain yesterday's key
  // until even a rating sent at 23:59:59 has left the rolling 24-hour window.
  const [, keys] = await db.batch([
    db.prepare('INSERT OR IGNORE INTO feedback_keys VALUES (unixepoch() / 86400, ?)')
      .bind(hex(crypto.getRandomValues(new Uint8Array(32)))),
    db.prepare(`SELECT utc_day, secret FROM feedback_keys
      WHERE utc_day BETWEEN unixepoch() / 86400 - 1 AND unixepoch() / 86400 ORDER BY utc_day DESC`),
  ]);
  const tags = await Promise.all(keys.results.map(async ({ secret }) => {
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(address)));
  }));
  return { day: keys.results[0].utc_day, current: tags[0], previous: tags[1] ?? tags[0] };
}

// The 100th / 500th most recent reservations bound rolling global windows.
// On a busy day a request only needs the expiry index and the two daily tags.
// Leave 20 hourly and 100 daily slots for substantive feedback, including
// private reports. The two paths still share one rolling network allowance.
// Existing reservations (created before the prefix was introduced) count
// conservatively as star-only until they expire.
function windowDeadlines(filter, hourly, daily) {
  return `coalesce((SELECT expires_at FROM feedback_limits WHERE ${filter}expires_at > unixepoch() + 82800
      ORDER BY expires_at DESC LIMIT 1 OFFSET ${hourly - 1}) - 82800, 0),
    coalesce((SELECT expires_at FROM feedback_limits WHERE ${filter}expires_at > unixepoch()
      ORDER BY expires_at DESC LIMIT 1 OFFSET ${daily - 1}), 0)`;
}

function waitFor(hasComment) {
  return `max(
    coalesce((SELECT max(expires_at) FROM feedback_limits WHERE tag IN (?1, ?2)), 0),
    ${windowDeadlines('', 100, 500)}
    ${hasComment ? '' : ', ' + windowDeadlines("reservation NOT LIKE 'comment:%' AND ", 80, 400)}
  ) - unixepoch()`;
}

const removeExpiredTags = 'DELETE FROM feedback_limits WHERE expires_at <= unixepoch()';

async function receiptDigest(receipt) {
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(receipt)));
}

async function addComment(db, { receipt, message }) {
  const digest = await receiptDigest(receipt);
  // Only a live receipt can fill an empty comment. It cannot grant a read,
  // replace a comment or change the public score. Consume it in the same batch.
  const [updated] = await db.batch([
    db.prepare(`UPDATE feedback SET message = ?
      WHERE message = '' AND id = (SELECT feedback_id FROM feedback_followups
        WHERE digest = ? AND expires_at > unixepoch()) RETURNING 1 AS saved`).bind(message, digest),
    db.prepare('DELETE FROM feedback_followups WHERE digest = ? AND changes() = 1').bind(digest),
  ]);
  return reply(updated.results[0]?.saved === 1 ? 201 : 400);
}

async function save(db, address, { rating, message, locale, tool, shareRating, quick }) {
  const receipt = quick ? crypto.randomUUID() : null;
  const digest = quick ? await receiptDigest(receipt) : null;
  const { current, previous, day } = await tagsFor(db, address);
  const reservation = (message ? 'comment:' : '') + crypto.randomUUID();
  const waitSeconds = waitFor(Boolean(message));
  // D1 runs the batch in one transaction. Only this request's reservation
  // may insert a rating. A failed insert rolls the reservation back too.
  const [, , blocked, saved] = await db.batch([
    db.prepare(removeExpiredTags),
    db.prepare(`INSERT INTO feedback_limits (tag, expires_at, reservation)
      SELECT ?1, unixepoch() + 86400, ?3 WHERE unixepoch() / 86400 = ?4 AND (${waitSeconds}) <= 0`)
      .bind(current, previous, reservation, day),
    db.prepare(`SELECT ${waitSeconds} AS seconds,
      EXISTS (SELECT 1 FROM feedback_limits WHERE tag IN (?1, ?2)) AS duplicate
      WHERE NOT EXISTS (SELECT 1 FROM feedback_limits WHERE tag = ?1 AND reservation = ?3)`)
      .bind(current, previous, reservation),
    db.prepare(`INSERT INTO feedback (rating, message, locale, tool)
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM feedback_limits WHERE tag = ? AND reservation = ?)
      RETURNING 1 AS saved`).bind(rating, message, locale, tool, current, reservation),
    // Read the inserted feedback ID before any other insert in this batch.
    // Each conditional insert must follow a single successful write. A blocked
    // request never issues a receipt and never changes the aggregate.
    ...(quick ? [db.prepare(`INSERT INTO feedback_followups (digest, feedback_id, expires_at)
      SELECT ?, last_insert_rowid(), unixepoch() + 86400 WHERE changes() = 1
        AND EXISTS (SELECT 1 FROM feedback_limits WHERE tag = ? AND reservation = ?)`)
      .bind(digest, current, reservation)] : []),
    ...(shareRating ? [db.prepare(`INSERT INTO app_rating_days (day, votes, stars)
      SELECT ?, 1, ? WHERE changes() = 1
        AND EXISTS (SELECT 1 FROM feedback_limits WHERE tag = ? AND reservation = ?)
      ON CONFLICT(day) DO UPDATE SET votes = votes + 1, stars = stars + excluded.stars`)
      .bind(day, rating, current, reservation)] : []),
  ]);
  if (saved.results[0]?.saved === 1) {
    const response = reply(201);
    if (receipt) response.headers.set('X-Feedback-Receipt', receipt);
    return response;
  }
  const retry = blocked.results[0]?.seconds;
  // If midnight fell between the two transactions, don't commit an old tag.
  return retry > 0 ? reply(429, retry, blocked.results[0].duplicate ? 'network' : 'capacity') : reply(503, 1);
}

// Each shared rating has the same weight across all entry points and languages.
// Publish one FellowEra score over complete UTC days, excluding today's votes.
export async function readPublicRating(db) {
  const row = await db.prepare(`SELECT sum(votes) AS votes, sum(stars) AS stars
    FROM app_rating_days
    WHERE day >= unixepoch() / 86400 - 90 AND day < unixepoch() / 86400
    HAVING sum(votes) >= ?
      AND min(votes BETWEEN 1 AND 500 AND stars BETWEEN votes AND 5 * votes) = 1`)
    .bind(minimumRatings).first();
  if (!row) return null;
  const { votes, stars } = row;
  if (!Number.isSafeInteger(votes) || votes < minimumRatings || votes > 90 * 500 ||
      !Number.isSafeInteger(stars) || stars < votes || stars > 5 * votes) return null;
  return { count: votes, value: Math.round(10 * stars / votes) / 10 };
}

export async function cleanupFeedback(env) {
  const db = env.FEEDBACK_DB;
  await db.batch([
    db.prepare(removeExpiredTags),
    db.prepare('DELETE FROM feedback_followups WHERE expires_at <= unixepoch()'),
    db.prepare('DELETE FROM feedback_keys WHERE utc_day < unixepoch() / 86400 - 1'),
    db.prepare('DELETE FROM feedback WHERE created_at <= unixepoch() - 7776000'),
    db.prepare('DELETE FROM app_rating_days WHERE day < unixepoch() / 86400 - 90'),
  ]);
}

// The public site key is sent on demand. No third-party script is needed
// until the visitor chooses to submit. The token never enters storage.
async function challenge(request, config) {
  const { sitekey, secret } = JSON.parse(config);
  if (!sitekey || !secret) return reply(503, 60);
  const token = request.headers.get('X-Feedback-Verification');
  if (!token) {
    const result = reply(428);
    result.headers.set('X-Feedback-Site-Key', sitekey);
    return result;
  }
  if (token.length > 2048) return reply(400);
  const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body: new URLSearchParams({ secret, response: token }),
    signal: AbortSignal.timeout(6000), redirect: 'error',
  });
  if (!result.ok) return reply(503, 60);
  const check = await result.json();
  if (check.success !== true || check.action !== 'feedback' || check.hostname !== 'fellowera.com') return reply(403);
}

export async function handleFeedback(request, env) {
  if (request.method !== 'POST') return reply(405);
  const { headers } = request;
  const length = headers.get('Content-Length');
  if (request.url !== origin + '/api/feedback' || headers.get('Origin') !== origin ||
      (headers.has('Sec-Fetch-Site') && headers.get('Sec-Fetch-Site') !== 'same-origin') ||
      !/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(headers.get('Content-Type') ?? '') ||
      headers.has('Content-Encoding') || !request.body ||
      (length !== null && (!/^\d+$/u.test(length) || Number(length) > bodyLimit))) return reply(400);

  // Cloudflare supplies this field. Never accept a forwarded chain, cookie,
  // device ID or arbitrary IP supplied inside a request body.
  const address = clientNetworkKey(headers.get('CF-Connecting-IP'));
  if (!address) return reply(503, 60);
  try {
    const key = hex(await crypto.subtle.digest('SHA-256',
      encoder.encode(Math.floor(Date.now() / 86400000) + ':' + address)));
    if (!(await env.FEEDBACK_RATE_LIMIT.limit({ key })).success) return reply(429, 60, 'busy');
    const submission = await readSubmission(request.body);
    if (!submission) return reply(400);
    // A one-use follow-up receipt was already issued after verification.
    if (!submission.receipt && env.FEEDBACK_TURNSTILE) {
      const blocked = await challenge(request, env.FEEDBACK_TURNSTILE);
      if (blocked) return blocked;
    }
    if (!(await env.FEEDBACK_BURST_LIMIT.limit({ key: 'feedback' })).success) return reply(429, 60, 'busy');
    if (submission.receipt) return await addComment(env.FEEDBACK_DB, submission);
    return await save(env.FEEDBACK_DB, address, submission);
  } catch {
    // Do not include user input, D1 diagnostics or stack traces in responses or logs.
    return reply(503, 60);
  }
}

// Only the production build with an explicit isolated database uses this wrapper.
export function withFeedback(site) {
  return {
    fetch(request, env, ctx) {
      if (new URL(request.url).pathname === '/api/feedback') {
        if (request.method === 'POST' && !env.FEEDBACK_TURNSTILE) return reply(503, 60);
        return handleFeedback(request, env);
      }
      return site.fetch(request, env, ctx);
    },
    async scheduled(_event, env) {
      await cleanupFeedback(env);
    },
  };
}
