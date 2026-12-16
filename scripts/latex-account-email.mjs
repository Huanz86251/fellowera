import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { defaultAccountAuthRates } from './latex-account-auth-rate.mjs';
import { accountPasswordPurposes } from './latex-account-password.mjs';

export const accountEmailLifetimeSeconds = 600;
export const accountEmailIssuer = 'urn:fellowera:verified-email';
export const accountEmailRateLimits = Object.freeze({
  cooldownSeconds: defaultAccountAuthRates.emailCooldownSeconds,
  perAddressPerHour: defaultAccountAuthRates.emailPerAddress,
  servicePerTenMinutes: defaultAccountAuthRates.emailPerTenMinutes,
  servicePerDay: defaultAccountAuthRates.emailPerDay,
});
const minute = 60_000;
const lifetime = accountEmailLifetimeSeconds * 1000;
const hour = 60 * minute;
const day = 24 * hour;
const hash = (value) => createHash('sha256').update(value).digest('base64url');
const proof = (token, code) => createHmac('sha256', token).update('fellowera/account-code/v1\0' + code).digest();

export const accountEmailSchema = `
  CREATE TABLE IF NOT EXISTS latex_account_verified_emails (
    account_id TEXT PRIMARY KEY REFERENCES latex_account_identities(account_id),
    email TEXT NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS latex_account_google_links (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    account_id TEXT NOT NULL UNIQUE REFERENCES latex_account_identities(account_id),
    PRIMARY KEY (issuer, subject)
  );
  CREATE TABLE IF NOT EXISTS latex_account_google_emails (
    account_id TEXT PRIMARY KEY REFERENCES latex_account_identities(account_id),
    email TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_account_google_email ON latex_account_google_emails(email);
  CREATE INDEX IF NOT EXISTS latex_account_session_email ON latex_account_session_emails(email);
  CREATE TABLE IF NOT EXISTS latex_account_email_challenges (
    hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    session_hash TEXT,
    purpose TEXT NOT NULL CHECK (purpose IN ('sign-in', 'link-email')),
    expires_at INTEGER NOT NULL,
    proof BLOB NOT NULL CHECK (length(proof) = 32),
    attempts INTEGER NOT NULL CHECK (attempts BETWEEN 0 AND 5)
  );
  CREATE INDEX IF NOT EXISTS latex_account_email_challenge_expiry ON latex_account_email_challenges(expires_at);
  CREATE TABLE IF NOT EXISTS latex_account_password_challenges (
    hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    session_hash TEXT,
    purpose TEXT NOT NULL CHECK (purpose IN ('register-password', 'reset-password')),
    expires_at INTEGER NOT NULL,
    proof BLOB NOT NULL CHECK (length(proof) = 32),
    attempts INTEGER NOT NULL CHECK (attempts BETWEEN 0 AND 5),
    target_account_id TEXT REFERENCES latex_account_identities(account_id)
  );
  CREATE INDEX IF NOT EXISTS latex_account_password_challenge_expiry ON latex_account_password_challenges(expires_at);
  CREATE TABLE IF NOT EXISTS latex_account_email_delivery_budget (
    id INTEGER PRIMARY KEY,
    address_hash TEXT NOT NULL,
    sent_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_account_email_budget_time ON latex_account_email_delivery_budget(sent_at);
  CREATE INDEX IF NOT EXISTS latex_account_email_budget_address ON latex_account_email_delivery_budget(address_hash, sent_at);
`;

export function prepareAccountEmailChallenges(db, { policy = defaultAccountAuthRates, sourceRate = () => null } = {}) {
  const cooldown = policy.emailCooldownSeconds * 1000;
  const sourceBudget = (address, time) => sourceRate('email-ip', address, time, [
    [10 * minute, policy.emailPerIpPerTenMinutes], [day, policy.emailPerIpPerDay],
  ]);
  const prune = db.prepare('DELETE FROM latex_account_email_challenges WHERE expires_at <= ?');
  const clear = db.prepare('DELETE FROM latex_account_email_challenges WHERE hash = ?');
  const clearEmail = db.prepare('DELETE FROM latex_account_email_challenges WHERE email = ?');
  const read = db.prepare('SELECT * FROM latex_account_email_challenges WHERE hash = ?');
  const miss = db.prepare('UPDATE latex_account_email_challenges SET attempts = attempts - 1 WHERE hash = ?');
  const insert = db.prepare('INSERT INTO latex_account_email_challenges VALUES (?, ?, ?, ?, ?, ?, 5)');
  const prunePassword = db.prepare('DELETE FROM latex_account_password_challenges WHERE expires_at <= ?');
  const clearPassword = db.prepare('DELETE FROM latex_account_password_challenges WHERE hash = ?');
  const clearPasswordEmail = db.prepare('DELETE FROM latex_account_password_challenges WHERE email = ?');
  const readPassword = db.prepare('SELECT * FROM latex_account_password_challenges WHERE hash = ?');
  const missPassword = db.prepare('UPDATE latex_account_password_challenges SET attempts = attempts - 1 WHERE hash = ?');
  const insertPassword = db.prepare('INSERT INTO latex_account_password_challenges VALUES (?, ?, ?, ?, ?, ?, 5, ?)');
  const pruneBudget = db.prepare('DELETE FROM latex_account_email_delivery_budget WHERE sent_at <= ?');
  const issue = db.prepare('INSERT INTO latex_account_email_delivery_budget (address_hash, sent_at) VALUES (?, ?)');
  const addressBudget = db.prepare(`SELECT sent_at AS at FROM latex_account_email_delivery_budget
    WHERE address_hash = ? AND sent_at > ? ORDER BY sent_at DESC LIMIT 1 OFFSET ?`);
  const serviceBudget = db.prepare(`SELECT sent_at AS at FROM latex_account_email_delivery_budget
    WHERE sent_at > ? ORDER BY sent_at DESC LIMIT 1 OFFSET ?`);
  function clearChallenge(token) {
    if (!token) return;
    const digest = hash(token);
    clear.run(digest);
    clearPassword.run(digest);
  }
  function activeChallenge(token, sessionHash, time) {
    if (!token) return null;
    const digest = hash(token);
    const row = read.get(digest) ?? readPassword.get(digest);
    if (!row || row.session_hash !== sessionHash || row.expires_at <= time || !row.attempts) return null;
    return row;
  }
  const describe = (row) => ({ email: row.email, purpose: row.purpose, expiresAt: row.expires_at });
  const matches = (row, token, code) => timingSafeEqual(row.proof, proof(token, code));
  const acceptsPurpose = (row, expected) => expected === undefined ? !accountPasswordPurposes.has(row.purpose) : row.purpose === expected;

  function retryAfterSeconds(addressHash, time) {
    const last = addressBudget.get(addressHash, time - cooldown, 0);
    const address = addressBudget.get(addressHash, time - hour, policy.emailPerAddress - 1);
    const service = serviceBudget.get(time - day, policy.emailPerDay - 1);
    const recent = serviceBudget.get(time - 10 * minute, policy.emailPerTenMinutes - 1);
    const retryAt = Math.max(last ? last.at + cooldown : 0, address ? address.at + hour : 0,
      recent ? recent.at + 10 * minute : 0, service ? service.at + day : 0);
    return Math.max(0, Math.ceil((retryAt - time) / 1000));
  }

  return {
    start({ email, purpose, previous, sessionHash, targetAccountId, time, rateTime = time, clientAddress, mailQuota }) {
      prune.run(time);
      prunePassword.run(time);
      pruneBudget.run(rateTime - day);
      const addressHash = hash(email);
      // The standalone server uses a single budget shared with invitations. Keep
      // the older policy for embedded stores without an external delivery budget.
      const network = mailQuota ? null : sourceBudget(clientAddress, rateTime);
      const admission = mailQuota?.reserve(email, clientAddress);
      if (admission?.error) return admission;
      if (!mailQuota) {
        const retry = Math.max(retryAfterSeconds(addressHash, rateTime), network?.retryAfterSeconds ?? 0);
        if (retry) return { error: 'email-code-rate', retryAfterSeconds: retry };
      }

      const token = randomBytes(32).toString('base64url');
      const code = String(randomInt(100_000_000)).padStart(8, '0');
      clearChallenge(previous);
      const parameters = [hash(token), email, sessionHash, purpose, time + lifetime, proof(token, code)];
      if (accountPasswordPurposes.has(purpose)) insertPassword.run(...parameters, targetAccountId);
      else insert.run(...parameters);
      if (!mailQuota) issue.run(addressHash, rateTime);
      network?.record();
      return { token, code, expiresAt: time + lifetime, ...admission };
    },
    status(token, sessionHash, time, rateTime = time, clientAddress, mailQuota) {
      const active = activeChallenge(token, sessionHash, time);
      if (active && mailQuota) {
        const { error, retryAfterSeconds = 0 } = mailQuota.check(active.email, clientAddress);
        return { ...describe(active), retryAfterSeconds, ...(error && { rateError: error }) };
      }
      return active ? { ...describe(active), retryAfterSeconds: Math.max(retryAfterSeconds(hash(active.email), rateTime),
        sourceBudget(clientAddress, rateTime)?.retryAfterSeconds ?? 0) } : null;
    },
    verifiedDetails(token, code, sessionHash, time, expectedPurpose) {
      const active = activeChallenge(token, sessionHash, time);
      if (!active || !acceptsPurpose(active, expectedPurpose) || !matches(active, token, code)) return null;
      return { ...describe(active), targetAccountId: active.target_account_id ?? null };
    },
    verify(token, code, sessionHash, time, expectedPurpose) {
      const active = activeChallenge(token, sessionHash, time);
      if (!active) return { error: 'email-code-unavailable' };
      if (!acceptsPurpose(active, expectedPurpose)) return { error: 'email-code-purpose' };
      const password = accountPasswordPurposes.has(active.purpose);
      if (!matches(active, token, code)) {
        const recordMiss = password ? missPassword : miss;
        recordMiss.run(active.hash);
        return { error: 'email-code-invalid' };
      }
      const remove = password ? clearPassword : clear;
      remove.run(active.hash);
      return { ...describe(active), targetAccountId: active.target_account_id ?? null };
    },
    clear: clearChallenge,
    clearMailbox(email) {
      clearEmail.run(email);
      clearPasswordEmail.run(email);
    },
  };
}
