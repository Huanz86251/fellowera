import { createHmac, randomUUID } from 'node:crypto';
import { prepareAccountClosureInventory } from './latex-account-closure-inventory.mjs';
import { retireAccountMcpAccess } from './latex-account-closure-mcp.mjs';
import { accountBrowserTokenDigest } from './latex-account-session-credentials.mjs';

export const closedAccountIssuer = 'urn:fellowera:closed-account';
export const withdrawalWindow = 7 * 24 * 60 * 60_000;
const operationIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;

export const accountClosureSchema = `
  CREATE TABLE IF NOT EXISTS latex_account_closure_requests (
    version INTEGER PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES latex_account_identities(account_id),
    operation_id TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    requested_at INTEGER NOT NULL,
    withdraw_until INTEGER NOT NULL,
    withdrawn_at INTEGER,
    finalized_at INTEGER,
    UNIQUE (account_id, operation_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS latex_account_closure_account ON latex_account_closure_requests(account_id, version);
  CREATE UNIQUE INDEX IF NOT EXISTS latex_account_closure_pending ON latex_account_closure_requests(account_id)
    WHERE withdrawn_at IS NULL;
  CREATE TRIGGER IF NOT EXISTS latex_account_closure_block_session BEFORE INSERT ON latex_account_sessions
    WHEN EXISTS (SELECT 1 FROM latex_account_closure_requests WHERE account_id = NEW.account_id AND withdrawn_at IS NULL)
    BEGIN SELECT RAISE(ABORT, 'account-closure-pending'); END;

  CREATE TABLE IF NOT EXISTS latex_account_login_retirements (
    token_hash TEXT NOT NULL REFERENCES latex_account_login_flows(token_hash) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    PRIMARY KEY (token_hash, fingerprint)
  ) STRICT, WITHOUT ROWID;

  -- A restart or a different server connection requires a fresh proof. Backups never carry these credentials.
  CREATE TEMP TABLE latex_account_closure_proofs (
    token_hash TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    verified_email TEXT,
    issued_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
`;

function accountMailboxes(db, accountId) {
  return db.prepare(`SELECT email FROM latex_account_verified_emails WHERE account_id = ?1
    UNION SELECT provider.email FROM latex_account_google_emails AS provider WHERE provider.account_id = ?1
      AND NOT EXISTS (SELECT 1 FROM latex_account_verified_emails WHERE email = provider.email AND account_id <> ?1)`).all(accountId);
}

// The owner can retain a receipt, but a pending invitation must never keep a
// mailbox open or admit a different account that later verifies this address.
export function retireMailboxInvitations(db, addresses) {
  const revoke = db.prepare(`UPDATE latex_project_invitations SET revoked = 1
    WHERE email = ? AND revoked = 0 AND accepted_by IS NULL`);
  for (const { email } of addresses) revoke.run(email);
}

// Provider callbacks are anonymous at start. Only pending flows need to remember
// retired subjects and mailboxes. Consume these per-flow comparisons with the flow.
function fingerprint(flow, ...parts) {
  return createHmac('sha256', flow).update(JSON.stringify(parts)).digest('base64url');
}

export function rememberClosingLoginFlows(db, accountId, at) {
  const identities = db.prepare(`SELECT issuer, subject FROM latex_account_identities WHERE account_id = ?1
    UNION SELECT issuer, subject FROM latex_account_google_links WHERE account_id = ?1`).all(accountId);
  const addresses = accountMailboxes(db, accountId);
  const remember = db.prepare('INSERT OR IGNORE INTO latex_account_login_retirements VALUES (?, ?)');
  for (const { token_hash: flow } of db.prepare('SELECT token_hash FROM latex_account_login_flows WHERE expires_at > ?').iterate(at)) {
    for (const { issuer, subject } of identities) remember.run(flow, fingerprint(flow, issuer, subject));
    for (const { email } of addresses) remember.run(flow, fingerprint(flow, email));
  }
  return addresses;
}

function receipt(row) {
  return { requestId: row.request_id, requestedAt: new Date(row.requested_at).toISOString(),
    withdrawUntil: new Date(row.withdraw_until).toISOString() };
}

export function prepareAccountClosure(db, { secret, proofLifetime, challenges, provedAddress, readDisplayName,
  removeAccountFlows, removeAccountSessions, issueSession }) {
  // An anonymous provider callback has no account ID at login start. A monotone version distinguishes
  // logins started before either transition, even when request and withdrawal use the same millisecond.
  const version = db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM latex_account_closure_requests');
  const retired = db.prepare('SELECT 1 FROM latex_account_login_retirements WHERE token_hash = ? AND fingerprint IN (?, ?)');
  const latest = db.prepare('SELECT * FROM latex_account_closure_requests WHERE account_id = ? ORDER BY version DESC LIMIT 1');
  const repeated = db.prepare('SELECT 1 FROM latex_account_closure_requests WHERE account_id = ? AND operation_id = ?');
  const insert = db.prepare(`INSERT INTO latex_account_closure_requests
    (account_id, operation_id, request_id, requested_at, withdraw_until) VALUES (?, ?, ?, ?, ?) RETURNING *`);
  const withdraw = db.prepare(`UPDATE latex_account_closure_requests SET withdrawn_at = ?,
    version = (SELECT MAX(version) + 1 FROM latex_account_closure_requests) WHERE request_id = ?`);
  const addProof = db.prepare('INSERT INTO temp.latex_account_closure_proofs VALUES (?, ?, ?, ?, ?)');
  const readProof = db.prepare(`SELECT request.*, proof.verified_email, proof.issued_at FROM temp.latex_account_closure_proofs AS proof
    JOIN latex_account_closure_requests AS request USING (request_id)
    WHERE proof.token_hash = ?1 AND proof.issued_at <= ?2 AND proof.expires_at > ?2 AND request.withdrawn_at IS NULL AND request.finalized_at IS NULL`);
  const discardProof = db.prepare('DELETE FROM temp.latex_account_closure_proofs WHERE token_hash = ?');
  const clearProofs = db.prepare('DELETE FROM temp.latex_account_closure_proofs WHERE request_id = ? OR expires_at <= ?');
  const clearAliases = db.prepare(`DELETE FROM latex_account_revocation_tokens WHERE scope_hash IN (
    SELECT COALESCE(activity.scope_hash, alias.scope_hash, session.token_hash)
    FROM latex_account_sessions AS session LEFT JOIN latex_account_session_activity AS activity
      ON activity.session_hash = session.token_hash
    LEFT JOIN latex_account_revocation_tokens AS alias ON alias.kind = 'session' AND alias.token_hash = session.token_hash
    WHERE session.account_id = ?)`);
  const clearSessionEmail = db.prepare(`DELETE FROM latex_account_email_challenges WHERE session_hash IN
    (SELECT token_hash FROM latex_account_sessions WHERE account_id = ?)`);
  const clearSessionPassword = db.prepare(`DELETE FROM latex_account_password_challenges WHERE target_account_id = ?1 OR
    session_hash IN (SELECT token_hash FROM latex_account_sessions WHERE account_id = ?1)`);

  function clearMailbox(accountId) {
    const address = provedAddress.get(accountId);
    if (address) challenges.clearMailbox(address.email);
  }

  return {
    retiredLogin(flow, issuer, subject, email) {
      return Boolean(retired.get(flow, fingerprint(flow, issuer, subject), email ? fingerprint(flow, email) : null));
    },
    version() { return version.get().version; },
    request(accountId, operationId, time) {
      if (typeof operationId !== 'string' || !operationIdPattern.test(operationId) || repeated.get(accountId, operationId)) {
        return { error: 'account-closure-input' };
      }
      prepareAccountClosureInventory(db, accountId, time);
      const row = insert.get(accountId, operationId, randomUUID(), time, time + withdrawalWindow);
      retireMailboxInvitations(db, accountMailboxes(db, accountId));
      clearMailbox(accountId);
      clearSessionEmail.run(accountId);
      clearSessionPassword.run(accountId);
      removeAccountFlows.run(accountId);
      clearAliases.run(accountId);
      removeAccountSessions.run(accountId);
      retireAccountMcpAccess(db, accountId, time);
      return receipt(row);
    },
    signIn(accountId, time, { version, allowProof, email }) {
      const row = latest.get(accountId);
      if (!row) return null;
      if (version !== undefined && version < row.version) return { error: 'account-session-changed' };
      if (row.withdrawn_at !== null) return null;
      if (row.finalized_at !== null || time >= row.withdraw_until) return { error: 'account-closure-expired' };
      if (!allowProof || time < row.requested_at) return { error: 'account-closure-pending' };
      const closureToken = secret();
      clearProofs.run(null, time);
      addProof.run(accountBrowserTokenDigest(closureToken), row.request_id, email ?? null, time, time + proofLifetime);
      return { closureToken, closure: receipt(row) };
    },
    status(token, time) {
      const row = readProof.get(accountBrowserTokenDigest(token), time);
      if (!row || time >= row.withdraw_until) return null;
      return { ...receipt(row), displayName: readDisplayName.get(row.account_id)?.displayName ?? null,
        verifiedEmail: provedAddress.get(row.account_id)?.email ?? row.verified_email };
    },
    discard(token) {
      discardProof.run(accountBrowserTokenDigest(token));
    },
    withdraw(token, requestId, time, userAgent) {
      const row = readProof.get(accountBrowserTokenDigest(token), time);
      if (!row || row.request_id !== requestId) return { error: 'account-closure-proof' };
      if (row.finalized_at !== null || time >= row.withdraw_until) return { error: 'account-closure-expired' };
      withdraw.run(time, row.request_id);
      clearProofs.run(row.request_id, time);
      clearMailbox(row.account_id);
      // Confirmation does not reset the age of the interactive proof.
      return { token: issueSession(row.account_id, row.verified_email, null, time, userAgent, row.issued_at) };
    },
  };
}
