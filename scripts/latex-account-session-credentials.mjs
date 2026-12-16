import { createHash, createHmac, randomBytes } from 'node:crypto';

export const sessionLifetimeSeconds = 30 * 24 * 60 * 60;
export const sessionRotationMs = 24 * 60 * 60 * 1000;
const previousCredentialGraceMs = 5 * 60 * 1000;
const sessionLifetimeMs = sessionLifetimeSeconds * 1000;
const liveSessions = 'latex_account_live_sessions';
const legacySessions = 'latex_account_sessions';
const admitted = new WeakMap();

export const accountSessionActivitySchema = `
  CREATE TABLE IF NOT EXISTS latex_account_session_activity (
    session_hash TEXT PRIMARY KEY REFERENCES latex_account_sessions(token_hash) ON DELETE CASCADE,
    scope_hash TEXT NOT NULL,
    checkpoint_owner TEXT NOT NULL,
    pilot_key TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    rotated_at INTEGER NOT NULL,
    current_token_hash TEXT NOT NULL UNIQUE,
    previous_token_hash TEXT UNIQUE,
    rotation_nonce TEXT,
    device_label TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS latex_account_session_activity_expiry ON latex_account_session_activity(expires_at);
  CREATE INDEX IF NOT EXISTS latex_account_session_activity_scope ON latex_account_session_activity(scope_hash);
  CREATE VIEW IF NOT EXISTS latex_account_live_sessions AS
    SELECT session.token_hash, session.account_id, COALESCE(activity.expires_at, session.expires_at) AS expires_at,
      session.expires_at AS original_expiry, activity.scope_hash, activity.pilot_key
    FROM latex_account_sessions AS session
    LEFT JOIN latex_account_session_activity AS activity ON activity.session_hash = session.token_hash;
  CREATE TRIGGER IF NOT EXISTS latex_account_session_retire_rotated_original BEFORE DELETE ON latex_account_sessions
    WHEN EXISTS (SELECT 1 FROM latex_account_session_activity WHERE session_hash = OLD.token_hash AND current_token_hash <> OLD.token_hash)
    BEGIN
      DELETE FROM latex_account_revocation_tokens WHERE kind = 'session' AND token_hash = OLD.token_hash;
    END;
`;

export function accountToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
}

export function accountBrowserTokenDigest(token) {
  return accountToken(token) ? createHash('sha256').update(token).digest('base64url') : null;
}

export function accountDeviceLabel(value) {
  if (typeof value !== 'string') return null;
  const agent = value.slice(0, 512);
  const browser = /(?:Edg|EdgiOS|EdgA)\//u.test(agent) ? 'Edge'
    : /(?:OPR|OPT|Opera)\//u.test(agent) ? 'Opera'
    : /(?:Firefox|FxiOS)\//u.test(agent) ? 'Firefox'
    : /(?:Chrome|CriOS)\//u.test(agent) ? 'Chrome'
    : /Version\/[^ ]+.*Safari\//u.test(agent) ? 'Safari' : null;
  if (!browser) return null;
  const system = /(?:iPhone|iPad|iPod)/u.test(agent) ? 'iOS'
    : /Android/u.test(agent) ? 'Android'
    : /Windows NT/u.test(agent) ? 'Windows'
    : /(?:Macintosh|Mac OS X)/u.test(agent) ? 'macOS'
    : /CrOS/u.test(agent) ? 'ChromeOS'
    : /Linux/u.test(agent) ? 'Linux' : null;
  return system ? browser + ' · ' + system : browser;
}

// Internal requests and established room peers carry the verified sign-in, including its stable upload and checkpoint bindings.
export function accountSessionDigest(token) {
  return admitted.get(token)?.hash ?? accountBrowserTokenDigest(token);
}

export function accountCheckpointOwner(token, principal) {
  const binding = admitted.get(token);
  if (binding && binding.accountId === principal.accountId) return binding.checkpointOwner;
  return createHmac('sha256', token)
    .update('strata/latex/checkpoint-owner/v2\0').update(principal.accountId).digest('base64url');
}

export function activeAccountSessionTable(db) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'view' AND name = ?").get(liveSessions) ? liveSessions : legacySessions;
}

export function prepareAccountSessionRead(db) {
  const table = activeAccountSessionTable(db);
  const readSession = db.prepare(`SELECT account_id AS accountId, expires_at AS expiresAt FROM ${table}
    WHERE token_hash = ? AND expires_at > ?`);
  const readBrowser = table === legacySessions ? null : db.prepare(`
    SELECT activity.session_hash AS hash, session.account_id AS accountId, activity.expires_at AS expiresAt,
      activity.checkpoint_owner AS checkpointOwner, activity.rotated_at AS rotatedAt, activity.rotation_nonce AS rotationNonce,
      activity.scope_hash AS scopeHash, activity.current_token_hash AS currentHash
    FROM latex_account_session_activity AS activity JOIN latex_account_sessions AS session ON session.token_hash = activity.session_hash
    WHERE activity.current_token_hash = ?1 AND activity.expires_at > ?2
    UNION ALL
    SELECT activity.session_hash, session.account_id, activity.expires_at,
      activity.checkpoint_owner, activity.rotated_at, activity.rotation_nonce, activity.scope_hash, activity.current_token_hash
    FROM latex_account_session_activity AS activity JOIN latex_account_sessions AS session ON session.token_hash = activity.session_hash
    WHERE activity.previous_token_hash = ?1 AND activity.expires_at > ?2 AND activity.rotated_at > ?3 AND activity.rotated_at <= ?2
    UNION ALL
    SELECT session.token_hash, session.account_id, session.expires_at, NULL, NULL, NULL, NULL, session.token_hash
    FROM latex_account_sessions AS session LEFT JOIN latex_account_session_activity AS activity ON activity.session_hash = session.token_hash
    WHERE session.token_hash = ?1 AND session.expires_at > ?2 AND activity.session_hash IS NULL
  `);
  const browser = (token, time) => {
    const hash = accountBrowserTokenDigest(token);
    if (!hash) return null;
    if (readBrowser) {
      const row = readBrowser.get(hash, time, time - previousCredentialGraceMs);
      return row && { ...row, presentedHash: hash, checkpointOwner: row.checkpointOwner ?? accountCheckpointOwner(token, row) };
    }
    const row = readSession.get(hash, time);
    return row && { ...row, hash, checkpointOwner: accountCheckpointOwner(token, row) };
  };
  return {
    browser,
    bind(token, time) {
      const row = browser(token, time);
      if (!row) return undefined;
      const credential = Object.freeze({});
      admitted.set(credential, { hash: row.hash, accountId: row.accountId, checkpointOwner: row.checkpointOwner });
      return credential;
    },
    current(token, time) {
      const binding = admitted.get(token);
      if (!binding) return browser(token, time) ?? null;
      const session = readSession.get(binding.hash, time);
      return session?.accountId === binding.accountId ? { ...binding, expiresAt: session.expiresAt } : null;
    },
    hash(token, time) {
      // The caller checks the current session in its own query or transaction.
      return admitted.get(token)?.hash ?? browser(token, time)?.hash ?? null;
    },
  };
}

function nextCredential(token, nonce) {
  return createHmac('sha256', token).update('fellowera/latex/browser-session/v1\0').update(nonce).digest('base64url');
}

export function prepareAccountSessionActivity(db, { read, transact, sessionScope, rememberCredential, shortenCredential }) {
  const initialize = db.prepare(`INSERT INTO latex_account_session_activity
    (session_hash, scope_hash, checkpoint_owner, pilot_key, expires_at, rotated_at, current_token_hash, device_label)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const rotate = db.prepare(`UPDATE latex_account_session_activity SET expires_at = ?, rotated_at = ?,
    current_token_hash = ?, previous_token_hash = ?, rotation_nonce = ? WHERE session_hash = ?`);
  const extend = db.prepare('UPDATE latex_account_session_activity SET expires_at = ? WHERE session_hash = ?');

  function issue(token, hash, accountId, scope, time, issuedAt = time, deviceLabel = null) {
    const expiresAt = time + sessionLifetimeMs;
    initialize.run(hash, scope, accountCheckpointOwner(token, { accountId }),
      randomBytes(32).toString('base64url'), expiresAt, issuedAt, hash, deviceLabel);
    rememberCredential(hash, scope, expiresAt);
  }

  function refresh(token, time) {
    const initial = read.browser(token, time);
    if (!initial) return null;
    if (initial.currentHash !== initial.presentedHash) {
      // Concurrent requests and a lost first reply receive the same successor within the grace window.
      return nextCredential(token, initial.rotationNonce);
    }
    if (initial.expiresAt >= time + sessionLifetimeMs) return null;
    return transact(() => {
      const current = read.browser(token, time);
      if (!current) return null;
      if (current.currentHash !== current.presentedHash) return nextCredential(token, current.rotationNonce);
      if (current.expiresAt >= time + sessionLifetimeMs) return null;
      if (current.rotatedAt === null) {
        issue(token, current.hash, current.accountId, sessionScope(current.hash, time), time,
          current.expiresAt - sessionRotationMs);
        return token;
      }
      const expiresAt = time + sessionLifetimeMs;
      if (time - current.rotatedAt < sessionRotationMs) {
        extend.run(expiresAt, current.hash);
        rememberCredential(current.currentHash, current.scopeHash, expiresAt);
        if (current.currentHash !== current.hash) rememberCredential(current.hash, current.scopeHash, expiresAt);
        return token;
      }
      const nonce = randomBytes(32).toString('base64url');
      const next = nextCredential(token, nonce);
      const hash = accountBrowserTokenDigest(next);
      rotate.run(expiresAt, time, hash, current.currentHash, nonce, current.hash);
      // A rolled-back account service still needs a stable scope entry to revoke the sign-in.
      if (current.currentHash !== current.hash) shortenCredential(current.currentHash, time + previousCredentialGraceMs);
      rememberCredential(current.hash, current.scopeHash, expiresAt);
      rememberCredential(hash, current.scopeHash, expiresAt);
      return next;
    });
  }

  return { issue, refresh };
}
