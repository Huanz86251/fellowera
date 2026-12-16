import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { availableParallelism } from 'node:os';

export const authRateMinute = 60_000;
export const defaultAccountAuthRates = Object.freeze({
  loginPerIp: 20,
  loginPerAccount: 12,
  oauth: 60,
  oauthPerIp: 20,
  oauthPerAccount: 12,
  password: 60,
  passwordPerEmail: 10,
  passwordPerIp: 20,
  emailCooldownSeconds: 60,
  emailPerAddress: 5,
  emailPerTenMinutes: 60,
  emailPerDay: 200,
  emailPerIpPerTenMinutes: 20,
  emailPerIpPerDay: 80,
  requests: 24,
  requestsPerIp: 12,
  passwordWorkers: Math.min(availableParallelism(), 4),
  passwordQueueMs: 2_000,
});

export function accountAuthRatePolicy(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !Object.hasOwn(defaultAccountAuthRates, key))) {
    throw new TypeError('Unknown account authentication admission option.');
  }
  const policy = { ...defaultAccountAuthRates, ...input };
  if (Object.entries(policy).some(([key, value]) => !Number.isSafeInteger(value) ||
      (key === 'passwordQueueMs' ? value < 0 || value > 2_147_483_647 : value < 1))) {
    throw new TypeError('Invalid account authentication admission limit.');
  }
  return policy;
}

export function authRateClock(wallNow, elapsedNow = () => performance.now()) {
  const wall = wallNow();
  const elapsed = elapsedNow();
  return () => Math.floor(wall + elapsedNow() - elapsed);
}

export function minuteRateBudget(previous, time, limit) {
  const observed = Math.floor(time / authRateMinute);
  // A recent durable write from the preceding process can be one minute ahead.
  // Older wall-clock outliers cannot disable authentication for their original duration.
  const minute = previous?.minute === observed + 1 ? previous.minute : observed;
  const starts = previous?.minute === minute ? previous.starts : 0;
  const retryAfterSeconds = starts >= limit ? Math.ceil(((minute + 1) * authRateMinute - time) / 1000) : 0;
  return { minute, starts, retryAfterSeconds };
}

export function trustedCloudflareAddress(request, enabled) {
  const remote = request.socket.remoteAddress;
  if (!enabled || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return undefined;
  const address = request.headers['cf-connecting-ip'];
  if (typeof address !== 'string' || !isIP(address) || address.includes('%')) return undefined;
  return isIP(address) === 6 ? new URL('http://[' + address + ']').hostname.slice(1, -1) : address;
}

const schema = `
  CREATE TABLE IF NOT EXISTS latex_auth_source_key (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    secret BLOB NOT NULL CHECK (length(secret) = 32)
  );
  CREATE TABLE IF NOT EXISTS latex_auth_source_hits (
    kind TEXT NOT NULL,
    subject_hash TEXT NOT NULL,
    received_ms INTEGER NOT NULL,
    expiry_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_auth_source_subject
    ON latex_auth_source_hits(kind, subject_hash, received_ms);
  CREATE INDEX IF NOT EXISTS latex_auth_source_expiry
    ON latex_auth_source_hits(expiry_ms);
`;

export function prepareAuthSourceRates(db) {
  db.exec(schema);
  const readKey = db.prepare('SELECT secret FROM latex_auth_source_key WHERE id = 1');
  const makeKey = db.prepare('INSERT INTO latex_auth_source_key VALUES (1, ?) ON CONFLICT DO NOTHING');
  const recent = db.prepare(`SELECT received_ms AS hit FROM latex_auth_source_hits
    WHERE kind = ? AND subject_hash = ? AND received_ms > ? AND received_ms <= ?
    ORDER BY received_ms DESC LIMIT 1 OFFSET ?`);
  const insert = db.prepare('INSERT INTO latex_auth_source_hits VALUES (?, ?, ?, ?)');
  const prune = db.prepare('DELETE FROM latex_auth_source_hits WHERE expiry_ms <= ?');
  const digest = (secret, kind, subject) => createHmac('sha256', secret).update(JSON.stringify([kind, subject])).digest('base64url');
  return (kind, subject, time, windows) => {
    if (!subject) return null;
    const secret = readKey.get()?.secret;
    const knownHash = secret && digest(secret, kind, subject);
    let retryAt = 0;
    let maxWindow = 0;
    for (const [duration, limit] of windows) {
      maxWindow = Math.max(maxWindow, duration);
      if (!knownHash) continue;
      const hit = recent.get(kind, knownHash, time - duration, time, limit - 1);
      if (hit) retryAt = Math.max(retryAt, hit.hit + duration);
    }
    return {
      retryAfterSeconds: Math.max(0, Math.ceil((retryAt - time) / 1000)),
      record() {
        if (!db.isTransaction) throw new TypeError('Authentication admission requires a transaction.');
        if (!secret && !readKey.get()) makeKey.run(randomBytes(32));
        prune.run(time);
        insert.run(kind, knownHash ?? digest(readKey.get().secret, kind, subject), time, time + maxWindow);
      },
    };
  };
}
