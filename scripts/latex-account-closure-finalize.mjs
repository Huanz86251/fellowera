import { prepareAccountClosureInventory } from './latex-account-closure-inventory.mjs';
import { retireAccountMcpAccess } from './latex-account-closure-mcp.mjs';
import { closedAccountIssuer, rememberClosingLoginFlows, withdrawalWindow } from './latex-account-closure.mjs';
import { prepareAccountEmailChallenges } from './latex-account-email.mjs';

function retireIdentity(db, accountId, requestId, at) {
  // Request acceptance must already have flushed the rooms and retired every device.
  if (db.prepare('SELECT 1 FROM main.latex_account_sessions WHERE account_id = ? LIMIT 1').get(accountId)) {
    throw new Error('The closing account still has browser sessions.');
  }
  const addresses = rememberClosingLoginFlows(db, accountId, at);
  // An outstanding invitation follows its mailbox. Wait for expiry or owner revocation.
  // Accepted invitations already require the original actor and a current membership.
  const pending = db.prepare(`SELECT 1 FROM main.latex_project_invitations
    WHERE email = ? AND revoked = 0 AND accepted_by IS NULL AND expires_ms > ? LIMIT 1`);
  if (addresses.some(({ email }) => pending.get(email, at))) {
    throw Object.assign(new Error('An outstanding project invitation still addresses this mailbox.'),
      { statusCode: 409, code: 'account-closure-invitation' });
  }

  const challenges = prepareAccountEmailChallenges(db);
  for (const { email } of addresses) challenges.clearMailbox(email);
  db.prepare('DELETE FROM main.latex_account_password_challenges WHERE target_account_id = ?').run(accountId);
  if (db.prepare("SELECT 1 FROM temp.sqlite_schema WHERE type = 'table' AND name = 'latex_account_closure_proofs'").get()) {
    db.prepare('DELETE FROM temp.latex_account_closure_proofs WHERE request_id = ?').run(requestId);
  }
  for (const table of ['latex_account_passwords', 'latex_account_google_links', 'latex_account_google_emails',
    'latex_account_verified_emails', 'latex_account_display_name_overrides', 'latex_account_display_names',
    'latex_account_onboarding_v1']) {
    db.prepare(`DELETE FROM main.${table} WHERE account_id = ?`).run(accountId);
  }
  // Keep the opaque actor referenced by the closure record and by immutable project history.
  const identity = db.prepare(`UPDATE main.latex_account_identities SET issuer = ?, subject = account_id
    WHERE account_id = ?`).run(closedAccountIssuer, accountId);
  if (identity.changes !== 1) throw new Error('The closing account has no identity record.');
}

// The isolated rehearsal caller owns BEGIN IMMEDIATE and the final commit. A savepoint
// keeps a blocked item pending if the caller continues with the next request in its batch.
export function finalizeAccountClosure(db, requestId, at) {
  if (!db.isTransaction || db.prepare('PRAGMA foreign_keys').get().foreign_keys !== 1 ||
      typeof requestId !== 'string' || !requestId || !Number.isSafeInteger(at) || at < 0) {
    throw new TypeError('Finalization requires a request, server time and a write transaction with foreign keys enabled.');
  }
  db.exec('SAVEPOINT finalize_account_closure');
  try {
    const row = db.prepare(`UPDATE main.latex_account_closure_requests AS request
      SET finalized_at = $at, version = (SELECT MAX(version) + 1 FROM main.latex_account_closure_requests)
      WHERE request_id = $request AND withdrawn_at IS NULL AND finalized_at IS NULL
        AND requested_at >= 0 AND withdraw_until >= requested_at + $window AND withdraw_until <= $at
        AND version = (SELECT MAX(version) FROM main.latex_account_closure_requests WHERE account_id = request.account_id)
      RETURNING account_id, version`).get({ $at: at, $request: requestId, $window: withdrawalWindow });
    if (!row) return null;
    prepareAccountClosureInventory(db, row.account_id, at);
    retireIdentity(db, row.account_id, requestId, at);
    retireAccountMcpAccess(db, row.account_id, at);
    db.prepare('DELETE FROM main.latex_project_members WHERE account_id = ?').run(row.account_id);
    return { requestId, finalizedAt: at, version: row.version };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK TO finalize_account_closure');
    throw error;
  } finally {
    if (db.isTransaction) db.exec('RELEASE finalize_account_closure');
  }
}
