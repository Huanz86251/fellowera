import { createHash, randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readLatexAccountDatabaseCoverage } from './latex-account-database-coverage.mjs';

const table = 'latex_account_disposition_origin';

function hold() {
  throw Object.assign(new Error('Account dispositions require a matching independently sealed writer.'),
    { code: 'account-disposition-held' });
}

// Run only at admission and clean shutdown. Stream authority records in a stable
// order. Do not load manuscript bytes, enumerate attachments, or copy personal
// details to the independent ledger. Member nonces distinguish leave/rejoin.
function digest(db) {
  const hash = createHash('sha256').update('fellowera-dispositions-v1');
  for (const query of [
    'id, ledger_file FROM latex_account_disposition_origin',
    'version, account_id, request_id, requested_at, withdraw_until, withdrawn_at, finalized_at FROM latex_account_closure_requests ORDER BY version',
    'account_id, issuer, subject FROM latex_account_identities ORDER BY account_id',
    'account_id, issuer, subject FROM latex_account_google_links ORDER BY account_id',
    'account_id, email FROM latex_account_verified_emails ORDER BY account_id',
    'account_id, email FROM latex_account_google_emails ORDER BY account_id',
    'account_id, scheme, hex(salt), hex(digest) FROM latex_account_passwords ORDER BY account_id',
    'id, owner_id FROM latex_projects ORDER BY id',
    'project_id, owner_id, operation_id FROM latex_deleted_projects ORDER BY project_id',
    `m.project_id, m.account_id, m.role, hex(g.nonce) FROM latex_project_members m
      LEFT JOIN latex_project_member_grants g USING (project_id, account_id) ORDER BY m.project_id, m.account_id`,
  ]) {
    hash.update('\n');
    const rows = db.prepare('SELECT ' + query);
    rows.setReturnArrays(true);
    for (const row of rows.iterate()) hash.update(JSON.stringify(row));
  }
  return hash.digest('hex');
}

function fileIdentity(path) {
  if (!isAbsolute(path)) hold();
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!file?.isFile() || file.nlink !== 1n || (file.mode & 0o077n) !== 0n ||
      file.uid !== BigInt(process.geteuid())) hold();
  return [file.dev, file.ino, file.birthtimeNs].join('/');
}

function openLedger(path, pinned) {
  if (fileIdentity(path) !== pinned) hold();
  const ledger = new DatabaseSync(path);
  try {
    ledger.exec('PRAGMA trusted_schema = OFF; PRAGMA synchronous = FULL; BEGIN IMMEDIATE');
    if (fileIdentity(path) !== pinned) hold();
    return ledger;
  } catch (error) {
    ledger.close();
    throw error;
  }
}

// Isolated, stopped, previously initialized fixtures only. No startup path
// enrolls a missing ledger or replaces a lost one from a restored database.
export function enrollAccountDispositions(db, path) {
  if (!db.isTransaction || !isAbsolute(path)) hold();
  db.exec(`CREATE TABLE main.${table} (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, ledger_file TEXT NOT NULL) STRICT`);
  closeSync(openSync(path, 'wx', 0o600));
  const pinned = fileIdentity(path);
  db.prepare(`INSERT INTO main.${table} VALUES (1, ?, ?)`).run(randomUUID(), pinned);
  const seal = digest(db);
  const ledger = openLedger(path, pinned);
  try {
    ledger.exec(`CREATE TABLE disposition (singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      seal TEXT NOT NULL, running TEXT) STRICT`);
    ledger.prepare('INSERT INTO disposition VALUES (1, ?, NULL)').run(seal);
    ledger.exec('COMMIT');
  } finally { ledger.close(); }
}

// Keep the independent lock through publication or a non-promotable isolated
// receiver. A live writer commits a busy marker before its first mutation.
// A crash or a failed drain leaves that marker in place for reconciliation.
export function admitAccountDispositions(db, path) {
  const marked = db.prepare('SELECT 1 FROM main.sqlite_schema WHERE name = ?').get(table);
  if (!marked && path === undefined) return;
  if (!marked || typeof path !== 'string') hold();
  const pinned = db.prepare(`SELECT ledger_file FROM main.${table} WHERE singleton = 1`).get()?.ledger_file;
  const ledger = openLedger(path, pinned);
  try {
    const row = ledger.prepare('SELECT seal, running FROM disposition WHERE singleton = 1').get();
    if (!row || row.running !== null || row.seal !== digest(db)) hold();
    let run;
    return {
      start({ ledgerId, epoch }) {
        run = ledgerId + '/' + epoch;
        if (fileIdentity(path) !== pinned) hold();
        ledger.prepare('UPDATE disposition SET running = ? WHERE singleton = 1').run(run);
        ledger.exec('COMMIT');
      },
      finish() {
        if (fileIdentity(path) !== pinned) hold();
        const seal = digest(db);
        ledger.exec('BEGIN IMMEDIATE');
        if (ledger.prepare('UPDATE disposition SET seal = ?, running = NULL WHERE singleton = 1 AND running = ?')
          .run(seal, run).changes !== 1) hold();
        ledger.exec('COMMIT');
      },
      close() { ledger.close(); },
    };
  } catch (error) {
    ledger.close();
    throw error;
  }
}

// An interrupted writer may have committed changes after its previous seal.
// Only reconcile the original, stopped file against a separately reviewed,
// pinned encrypted capture. This never installs an archive or starts a server.
export async function reconcileInterruptedDispositions({ database, dispositionLedger, ...archive }) {
  const { withStoppedManagedLatexWriter } = await import('./latex-account-writer-lease.mjs');
  const { inspectVerifiedLatexAccountBackup } = await import('./latex-account-backup.mjs');
  function coverage(db) {
    const state = readLatexAccountDatabaseCoverage(db);
    if (state.status !== 'covered') hold();
    return state.databaseSha256;
  }
  return withStoppedManagedLatexWriter(database, async read => {
    const verified = await inspectVerifiedLatexAccountBackup(archive, coverage);
    return read((db, writer) => {
      if (verified.observation !== coverage(db)) hold();
      const pinned = db.prepare(`SELECT ledger_file FROM main.${table} WHERE singleton = 1`).get()?.ledger_file;
      const ledger = openLedger(dispositionLedger, pinned);
      try {
        const changed = ledger.prepare('UPDATE disposition SET seal = ?, running = NULL WHERE singleton = 1 AND running = ?')
          .run(digest(db), writer.ledgerId + '/' + writer.epoch);
        if (changed.changes !== 1 || fileIdentity(dispositionLedger) !== pinned) hold();
        ledger.exec('COMMIT');
        return { status: 'reconciled', epoch: writer.epoch, archive: verified.archive, databaseSha256: verified.observation };
      } finally { ledger.close(); }
    });
  });
}
