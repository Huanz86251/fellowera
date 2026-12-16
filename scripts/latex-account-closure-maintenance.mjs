import { finalizeAccountClosure } from './latex-account-closure-finalize.mjs';
import { closeLatexAccountWriterDatabase, openLatexAccountWriterDatabase,
  requireAccountDispositionMaintenance } from './latex-account-writer-lease.mjs';

// Offline rehearsal only. Run one bounded page under an enrolled writer with
// the service stopped. A held request does not starve later requests. Start a
// fresh sweep after the last page to retry holds and pick up newly due work.
export function processDueAccountClosures(database, lease, at, { limit = 10, after } = {}) {
  if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (after !== undefined && (!Number.isSafeInteger(after?.deadline) || !Number.isSafeInteger(after?.version)))) {
    throw new TypeError('Closure maintenance requires a cutoff and a bounded page.');
  }
  requireAccountDispositionMaintenance(database, lease);
  const db = openLatexAccountWriterDatabase(database, lease);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL; BEGIN IMMEDIATE');
    const rows = db.prepare(`SELECT request_id AS requestId, withdraw_until AS deadline, version
      FROM latex_account_closure_requests WHERE withdrawn_at IS NULL AND finalized_at IS NULL
        AND withdraw_until <= ? AND (withdraw_until, version) > (?, ?)
      ORDER BY withdraw_until, version LIMIT ?`).all(at, after?.deadline ?? -1, after?.version ?? 0, limit + 1);
    const results = [];
    for (const { requestId } of rows.slice(0, limit)) {
      try {
        const result = finalizeAccountClosure(db, requestId, at);
        if (!result) throw new Error('The pending closure is inconsistent with its deadline or generation.');
        results.push(result);
      } catch (error) {
        if (!db.isTransaction || error.statusCode !== 409) throw error;
        results.push({ requestId, held: error.code });
      }
    }
    db.exec('COMMIT');
    const { deadline, version } = rows[limit - 1] ?? {};
    return { results, next: rows.length > limit ? { deadline, version } : null };
  } finally {
    closeLatexAccountWriterDatabase(db, lease);
  }
}
