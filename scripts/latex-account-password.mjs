import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { defaultAccountAuthRates } from './latex-account-auth-rate.mjs';

const derive = promisify(scrypt);
const scheme = 'scrypt-1';
const options = { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummySalt = randomBytes(16);
const dummyDigest = Buffer.alloc(32);
const minute = 60_000;
const addressWindow = 15 * minute;

export const accountPasswordPurposes = new Set(['register-password', 'reset-password']);
export const accountPasswordSchema = `
  CREATE TABLE IF NOT EXISTS latex_account_passwords (
    account_id TEXT PRIMARY KEY REFERENCES latex_account_identities(account_id) ON DELETE CASCADE,
    scheme TEXT NOT NULL,
    salt BLOB NOT NULL CHECK (length(salt) = 16),
    digest BLOB NOT NULL CHECK (length(digest) = 32)
  );
  CREATE TABLE IF NOT EXISTS latex_account_password_attempts (
    id INTEGER PRIMARY KEY,
    address_hash TEXT NOT NULL,
    attempted_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_account_password_attempt_time ON latex_account_password_attempts(attempted_at);
  CREATE INDEX IF NOT EXISTS latex_account_password_attempt_address ON latex_account_password_attempts(address_hash, attempted_at);
`;

export function validAccountPassword(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 256 || !value.isWellFormed() ||
      Buffer.byteLength(value) > 512 || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) return false;
  const characters = [...value].length;
  return characters >= 12 && characters <= 128;
}

export async function hashAccountPassword(value) {
  const salt = randomBytes(16);
  return { scheme, salt, digest: await derive(value, salt, 32, options) };
}

export async function verifyAccountPassword(value, credential) {
  const available = credential?.scheme === scheme;
  const result = await derive(value, available ? credential.salt : dummySalt, 32, options);
  return timingSafeEqual(result, available ? credential.digest : dummyDigest) && available;
}

export function sameAccountPassword(left, right) {
  return Boolean(left && right && left.accountId === right.accountId && left.scheme === right.scheme &&
    timingSafeEqual(left.salt, right.salt) && timingSafeEqual(left.digest, right.digest));
}

export function prepareAccountPasswords(db, { policy = defaultAccountAuthRates, sourceRate = () => null } = {}) {
  const read = db.prepare(`SELECT password.account_id AS accountId, password.scheme, password.salt, password.digest
    FROM latex_account_verified_emails AS address JOIN latex_account_passwords AS password USING (account_id) WHERE address.email = ?`);
  const configured = db.prepare('SELECT 1 FROM latex_account_passwords WHERE account_id = ?');
  const write = db.prepare(`INSERT INTO latex_account_passwords (account_id, scheme, salt, digest) VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET scheme = excluded.scheme, salt = excluded.salt, digest = excluded.digest`);
  const prune = db.prepare('DELETE FROM latex_account_password_attempts WHERE attempted_at <= ?');
  const record = db.prepare('INSERT INTO latex_account_password_attempts (address_hash, attempted_at) VALUES (?, ?)');
  const address = db.prepare(`SELECT attempted_at AS at FROM latex_account_password_attempts
    WHERE address_hash = ? AND attempted_at > ? ORDER BY attempted_at DESC LIMIT 1 OFFSET ?`);
  const service = db.prepare(`SELECT attempted_at AS at FROM latex_account_password_attempts
    WHERE attempted_at > ? ORDER BY attempted_at DESC LIMIT 1 OFFSET ?`);
  return {
    read(email) { return read.get(email); },
    configured(accountId) { return Boolean(configured.get(accountId)); },
    write(accountId, credential) { write.run(accountId, credential.scheme, credential.salt, credential.digest); },
    reserve(email, time, clientAddress) {
      prune.run(time - addressWindow);
      const addressHash = createHash('sha256').update('fellowera/password-attempt/v1\0' + email).digest('base64url');
      const local = address.get(addressHash, time - addressWindow, policy.passwordPerEmail - 1);
      const total = service.get(time - minute, policy.password - 1);
      const network = sourceRate('password-ip', clientAddress, time, [[minute, policy.passwordPerIp]]);
      const until = Math.max(local ? local.at + addressWindow : 0, total ? total.at + minute : 0);
      const retryAfterSeconds = Math.max(Math.ceil((until - time) / 1000), network?.retryAfterSeconds ?? 0);
      if (retryAfterSeconds) return { retryAfterSeconds };
      record.run(addressHash, time);
      network?.record();
      return { credential: read.get(email) };
    },
  };
}
