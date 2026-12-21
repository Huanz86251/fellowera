import { createHash } from 'node:crypto';

const endpoint = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const minute = 60_000;
const replayWindow = 10 * minute;

export const accountChallengeSchema = `
  CREATE TABLE IF NOT EXISTS latex_account_challenge_uses (
    token_hash TEXT PRIMARY KEY,
    checked_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_account_challenge_checked ON latex_account_challenge_uses(checked_at);
`;

export function accountChallengeToken(value) {
  return typeof value === 'string' && /^[\x21-\x7e]{1,2048}$/u.test(value);
}

export function accountChallengeSiteKey(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/u.test(value);
}

export function createLatexAccountTurnstile({ siteKey, secret, origin, request = fetch }) {
  if (!accountChallengeSiteKey(siteKey) || !accountChallengeToken(secret) || typeof request !== 'function') {
    throw new TypeError('Configure both account challenge keys.');
  }
  const hostname = new URL(origin).hostname;
  return { siteKey, async verify(token, action) {
    const response = await request(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
      body: new URLSearchParams({ secret, response: token }) });
    if (!response.ok) throw new Error('Account challenge verification is unavailable.');
    const result = await response.json();
    if (result?.success === true) return result.hostname === hostname && result.action === action;
    if (result?.success !== false || result['error-codes']?.some?.(code => ['invalid-input-secret', 'missing-input-secret', 'internal-error'].includes(code))) {
      throw new Error('Account challenge verification is unavailable.');
    }
    return false;
  } };
}

export function prepareAccountChallengeUses(db) {
  const prune = db.prepare('DELETE FROM latex_account_challenge_uses WHERE checked_at <= ?');
  const seen = db.prepare('SELECT 1 FROM latex_account_challenge_uses WHERE token_hash = ?');
  const recent = db.prepare('SELECT count(*) AS count, min(checked_at) AS first FROM latex_account_challenge_uses WHERE checked_at > ?');
  const insert = db.prepare('INSERT INTO latex_account_challenge_uses VALUES (?, ?)');
  return (token, time, verified = false) => {
    prune.run(time - replayWindow);
    const digest = createHash('sha256').update(token).digest('base64url');
    if (seen.get(digest)) return { replay: true };
    const usage = recent.get(time - minute);
    if (usage.count >= 120) return { retryAfterSeconds: Math.ceil((usage.first + minute - time) / 1000) };
    if (verified) insert.run(digest, time);
    return {};
  };
}
