import { createHmac, randomBytes } from 'node:crypto';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { clientNetworkKey } from '../src/shared/client-network.js';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const hour = 3_600_000;
const day = 24 * hour;
const busyTimeout = 5000;
const settings = {
  cooldownSeconds: ['MAIL_COOLDOWN_SECONDS', 60],
  emailHourlyLimit: ['MAIL_EMAIL_HOURLY_LIMIT', 5],
  ipHourlyLimit: ['MAIL_IP_HOURLY_LIMIT', 20],
  inviterDailyLimit: ['MAIL_INVITER_DAILY_LIMIT', 50],
  dailyLimit: ['MAIL_DAILY_LIMIT', 10_000],
  monthlyLimit: ['MAIL_MONTHLY_LIMIT', 50_000],
};

function validateLimits(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !Object.hasOwn(settings, key))) throw new TypeError('Invalid mail quota settings.');
  const limits = {};
  for (const [key, [name, fallback]] of Object.entries(settings)) {
    const value = Object.hasOwn(input, key) ? input[key] : fallback;
    if (!Number.isSafeInteger(value) || value < 1 || (key === 'cooldownSeconds' && !Number.isSafeInteger(value * 1000))) {
      throw new TypeError(name + ' must be a positive safe integer.');
    }
    limits[key] = value;
  }
  return limits;
}

export function mailLimitsFromEnv(env = process.env) {
  const input = {};
  for (const [key, [name]] of Object.entries(settings)) {
    if (env[name] !== undefined) input[key] = /^\d+$/u.test(env[name]) ? Number(env[name]) : NaN;
  }
  return validateLimits(input);
}

function quotaPath(filename) {
  if (typeof filename !== 'string' || !filename.trim() || filename.startsWith('file:')) {
    throw new TypeError('Supply a private SQLite file for mail quotas.');
  }
  if (filename === ':memory:') return filename;
  const path = resolve(filename);
  try { closeSync(openSync(path, 'wx', 0o600)); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const file = lstatSync(path);
  if (!file.isFile() || (process.platform !== 'win32' && (file.mode & 0o077))) {
    throw new TypeError('The mail quota database must be a regular file with private permissions.');
  }
  return path;
}

function sourceAddress(ip) {
  const address = typeof ip === 'string' ? ip.trim() : '';
  return clientNetworkKey(address) ?? (address || 'unknown');
}

function enableWal(db) {
  // Simultaneous first opens can return SQLITE_BUSY before SQLite's busy handler runs.
  const deadline = performance.now() + busyTimeout;
  for (;;) {
    try {
      if (db.prepare('PRAGMA journal_mode = WAL').get().journal_mode !== 'wal') {
        throw new Error('The mail quota database requires WAL support.');
      }
      return;
    } catch (error) {
      if (error.errcode !== 5 || performance.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

const schema = `
  CREATE TABLE IF NOT EXISTS latex_mail_quota (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    secret BLOB NOT NULL CHECK (length(secret) = 32),
    latest_ms INTEGER NOT NULL,
    day_used INTEGER NOT NULL,
    month_used INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS latex_mail_attempts (
    email_hash BLOB NOT NULL, ip_hash BLOB NOT NULL, reserved_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_mail_email_time ON latex_mail_attempts(email_hash, reserved_ms);
  CREATE INDEX IF NOT EXISTS latex_mail_ip_time ON latex_mail_attempts(ip_hash, reserved_ms);
  CREATE INDEX IF NOT EXISTS latex_mail_expiry ON latex_mail_attempts(reserved_ms);
  CREATE TABLE IF NOT EXISTS latex_mail_invites (
    inviter_hash BLOB NOT NULL, reserved_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_mail_inviter_time ON latex_mail_invites(inviter_hash, reserved_ms);
  CREATE INDEX IF NOT EXISTS latex_mail_invite_expiry ON latex_mail_invites(reserved_ms);
`;

export function createMailQuota({ filename, now = Date.now, limits = {} }) {
  const policy = validateLimits(limits);
  const cooldown = policy.cooldownSeconds * 1000;
  const db = new DatabaseSync(quotaPath(filename));
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeout}; PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL;`);
    if (filename !== ':memory:') enableWal(db);
    db.exec('BEGIN IMMEDIATE');
    db.exec(schema);
    db.prepare('INSERT INTO latex_mail_quota VALUES (1, ?, 0, 0, 0) ON CONFLICT(id) DO NOTHING').run(randomBytes(32));
    db.exec('COMMIT');
    const state = db.prepare('SELECT secret, latest_ms, day_used, month_used FROM latex_mail_quota WHERE id = 1');
    const advance = db.prepare('UPDATE latex_mail_quota SET latest_ms = ?, day_used = ?, month_used = ? WHERE id = 1');
    const recent = column => db.prepare(`SELECT reserved_ms AS at FROM latex_mail_attempts
      WHERE ${column} = ? AND reserved_ms > ? ORDER BY reserved_ms DESC LIMIT 1 OFFSET ?`);
    const emailHit = recent('email_hash');
    const ipHit = recent('ip_hash');
    const insert = db.prepare('INSERT INTO latex_mail_attempts VALUES (?, ?, ?)');
    const prune = db.prepare(`DELETE FROM latex_mail_attempts WHERE rowid IN (
      SELECT rowid FROM latex_mail_attempts WHERE reserved_ms <= ? ORDER BY reserved_ms LIMIT 256)`);

    const inviterHit = db.prepare(`SELECT reserved_ms AS at FROM latex_mail_invites
      WHERE inviter_hash = ? AND reserved_ms > ? ORDER BY reserved_ms DESC LIMIT 1 OFFSET ?`);
    const invite = db.prepare('INSERT INTO latex_mail_invites VALUES (?, ?)');
    const pruneInvites = db.prepare('DELETE FROM latex_mail_invites WHERE reserved_ms <= ?');

    function admit(email, ip, reserve, inviterId) {
      if (typeof email !== 'string' || !email.trim()) throw new TypeError('A mail recipient is required.');
      db.exec(reserve ? 'BEGIN IMMEDIATE' : 'BEGIN');
      try {
        const { secret, latest_ms: latest, day_used: daily, month_used: monthly } = state.get();
        const wall = now();
        if (!Number.isSafeInteger(wall) || wall < 0) throw new TypeError('Invalid mail quota clock.');
        // Keep reservations ordered even if the wall clock moves backwards between processes.
        const time = Math.max(wall, latest);
        const today = Math.floor(time / day) * day;
        const date = new Date(time);
        const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
        const dayUsed = latest >= today ? daily : 0;
        const monthUsed = latest >= month ? monthly : 0;
        const digest = (kind, value) => createHmac('sha256', secret).update(kind).update(value).digest();
        const recipient = digest('email:', email.trim().toLowerCase());
        const source = digest('ip:', sourceAddress(ip));
        const inviter = inviterId && digest('inviter:', inviterId);
        let error, retryAt = 0;
        function defer(code, until) {
          if (until > retryAt) { error = code; retryAt = until; }
        }
        function rolling(code, statement, hash, duration, limit) {
          const hit = statement.get(hash, time - duration, limit - 1);
          if (hit) defer(code, hit.at + duration);
        }
        rolling('mail-cooldown', emailHit, recipient, cooldown, 1);
        rolling('mail-email-hour', emailHit, recipient, hour, policy.emailHourlyLimit);
        rolling('mail-ip-hour', ipHit, source, hour, policy.ipHourlyLimit);
        if (inviter) rolling('mail-inviter-day', inviterHit, inviter, day, policy.inviterDailyLimit);
        if (dayUsed >= policy.dailyLimit) defer('mail-day', today + day);
        if (monthUsed >= policy.monthlyLimit) defer('mail-month', Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
        if (reserve) {
          prune.run(time - Math.max(hour, cooldown));
          pruneInvites.run(time - day);
          if (!error) {
            // Commit before the caller sends. Failures and unknown delivery outcomes still consume quota.
            insert.run(recipient, source, time);
            if (inviter) invite.run(inviter, time);
            advance.run(time, dayUsed + 1, monthUsed + 1);
          }
        }
        db.exec('COMMIT');
        return error ? { error, retryAfterSeconds: Math.ceil((retryAt - wall) / 1000) } : { mailCooldownSeconds: policy.cooldownSeconds };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    return {
      check: (email, ip) => admit(email, ip, false),
      reserve: (email, ip, inviterId) => admit(email, ip, true, inviterId),
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
