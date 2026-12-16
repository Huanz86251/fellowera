import { pastRecoveryIdentityDigest, readPastRecoveryCandidate } from './latex-account-past-recovery-worklist.mjs';
import { isMatchingPrivateRecoveryRestore } from './latex-account-private-recovery-binding.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';
import { isRecoveryByteLimit } from './latex-account-recovery-limits.mjs';

const operationPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const held = reason => ({ status: 'held', reason });

const receiptSchema = `
  CREATE TABLE IF NOT EXISTS latex_inline_purge_receipts (
    project_id TEXT PRIMARY KEY REFERENCES latex_deleted_projects(project_id),
    owner_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    identity_sha256 TEXT NOT NULL CHECK (length(identity_sha256) = 64),
    archive_bytes INTEGER NOT NULL CHECK (archive_bytes > 0),
    archive_sha256 TEXT NOT NULL CHECK (length(archive_sha256) = 64),
    coverage_sha256 TEXT NOT NULL CHECK (length(coverage_sha256) = 64),
    proof_sha256 TEXT NOT NULL CHECK (length(proof_sha256) = 64),
    owner_generation INTEGER NOT NULL CHECK (owner_generation > 0),
    committed_at INTEGER NOT NULL CHECK (committed_at >= 0),
    UNIQUE(owner_id, operation_id)
  ) STRICT;
`;

function validPin(pin) {
  return isRecoveryByteLimit(pin?.bytes) &&
    typeof pin.sha256 === 'string' && digestPattern.test(pin.sha256);
}

function purgeIntent({ identity, operationId, expectedArchive } = {}) {
  if (typeof operationId !== 'string' || !operationPattern.test(operationId) || !validPin(expectedArchive)) {
    throw new TypeError('Supply an inline purge operation and exact archive pin.');
  }
  const subject = Object.freeze({ ...identity });
  return { identity: subject, identitySha256: pastRecoveryIdentityDigest(subject), operationId,
    archive: { bytes: expectedArchive.bytes, sha256: expectedArchive.sha256 } };
}

function readReceipt(db, { identity, identitySha256, operationId, archive }) {
  const rows = db.prepare(`SELECT receipt.project_id AS projectId, receipt.owner_id AS ownerId,
      receipt.operation_id AS operationId, receipt.revision, receipt.identity_sha256 AS identitySha256,
      receipt.archive_bytes AS archiveBytes, receipt.archive_sha256 AS archiveSha256,
      receipt.coverage_sha256 AS coverageSha256, receipt.proof_sha256 AS proofSha256,
      receipt.owner_generation AS ownerGeneration, receipt.committed_at AS committedAt,
      deleted.owner_id IS receipt.owner_id AND deleted.revision IS receipt.revision AND
      deleted.operation_id IS receipt.operation_id AND project.id IS NULL AS verifiedTombstone
    FROM main.latex_inline_purge_receipts AS receipt
    LEFT JOIN main.latex_deleted_projects AS deleted ON deleted.project_id = receipt.project_id
    LEFT JOIN main.latex_projects AS project ON project.id = receipt.project_id
    WHERE receipt.project_id = ? OR (receipt.owner_id = ? AND receipt.operation_id = ?)`)
    .all(identity.projectId, identity.ownerId, operationId);
  if (!rows.length) return null;
  const { ownerId, identitySha256: archivedIdentity, verifiedTombstone, ...receipt } = rows[0];
  if (rows.length !== 1 || !verifiedTombstone || receipt.projectId !== identity.projectId ||
      ownerId !== identity.ownerId || receipt.revision !== identity.revision || receipt.operationId !== operationId ||
      archivedIdentity !== identitySha256 || receipt.archiveBytes !== archive.bytes || receipt.archiveSha256 !== archive.sha256 ||
      !digestPattern.test(receipt.coverageSha256) || !digestPattern.test(receipt.proofSha256)) {
    return held('purge-operation-conflict');
  }
  return { status: 'committed', ...receipt };
}

export function readInlinePurgeReceipt(database, input) {
  const intent = purgeIntent(input);
  return readLatexAccountReportDatabase(database, db => {
    const schema = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = 'latex_inline_purge_receipts'");
    return (schema.get() && readReceipt(db, intent)) || { status: 'missing' };
  }).value;
}

export function inlinePurgeRestoreGuard(database, { restoreReceipt, expectedArchive } = {}) {
  const restoredPin = { bytes: expectedArchive?.bytes, sha256: expectedArchive?.sha256 };
  const boundRestore = () => {
    try { return isMatchingPrivateRecoveryRestore(restoreReceipt, database, restoredPin); }
    catch { return false; }
  };
  if (!validPin(restoredPin) || !boundRestore()) {
    throw new TypeError('Inline purge rehearsal requires a current in-process restored database.');
  }
  return boundRestore;
}

export function prepareInlinePurgeRehearsal(db, { database, restoreReceipt, expectedArchive, capability, now,
  quotaBefore, deleteAndSettle }) {
  const boundRestore = inlinePurgeRestoreGuard(database, { restoreReceipt, expectedArchive });
  db.exec(receiptSchema);
  const record = db.prepare(`INSERT INTO main.latex_inline_purge_receipts
    (project_id, owner_id, operation_id, revision, identity_sha256, archive_bytes, archive_sha256,
      coverage_sha256, proof_sha256, owner_generation, committed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  return async input => {
    const intent = purgeIntent(input);
    const { identity, operationId } = intent;
    const { archive, keyFile, databaseByteLimit, signal } = input;
    if (typeof archive !== 'string' || !archive || typeof keyFile !== 'string' || !keyFile ||
        (databaseByteLimit !== undefined && !isRecoveryByteLimit(databaseByteLimit))) {
      throw new TypeError('Supply a pinned backup and a bounded SQLite unpack limit.');
    }
    const { readInlinePurgeFence } = await import('./latex-account-server.mjs');
    const fence = () => readInlinePurgeFence(capability, database, restoreReceipt);
    const at = fence();
    if (at === undefined || signal?.aborted || !boundRestore()) return held('purge-writer-unavailable');
    if (db.isTransaction) return held('purge-writer-busy');

    let committed = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      const previous = readReceipt(db, intent);
      if (previous) return previous;
      const candidate = readPastRecoveryCandidate(db, identity, { observedAt: now() });
      if (candidate.status !== 'due-awaiting-proof') return held(candidate.reason ?? candidate.reasons?.[0] ?? 'purge-candidate-unavailable');
      const { recheckVerifiedPastRecoveryInlineBackup, verifyPastRecoveryInlineBackup } = await import('./latex-account-past-recovery-escrow.mjs');
      const { verifyInlineDeleteCoverage } = await import('./latex-account-inline-delete-coverage.mjs');
      const pin = { archive, keyFile, expectedArchive: intent.archive, databaseByteLimit };
      const proof = await verifyPastRecoveryInlineBackup({ ...pin, database, identity, now });
      if (proof.status !== 'verified-inline') return proof;
      if (Date.parse(proof.capture.from) <= at) return held('purge-backup-before-fence');
      const coverage = await verifyInlineDeleteCoverage(db, pin);
      if (coverage.status !== 'covered') return coverage;
      if (fence() !== at || signal?.aborted || !boundRestore()) return held('purge-writer-unavailable');
      const recheck = recheckVerifiedPastRecoveryInlineBackup(db, proof, { observedAt: now() });
      if (recheck.status !== 'verified-inline') return recheck;
      const previousQuota = quotaBefore(identity.ownerId);
      if (!previousQuota) return held('purge-quota-unavailable');
      const ownerGeneration = deleteAndSettle(identity, operationId, previousQuota);
      record.run(identity.projectId, identity.ownerId, operationId, identity.revision, intent.identitySha256,
        proof.archiveBytes, proof.archiveSha256, coverage.databaseSha256, proof.proofSha256, ownerGeneration, now());
      const receipt = readReceipt(db, intent);
      if (receipt?.status !== 'committed') throw new Error('Inline purge receipt could not be confirmed.');
      db.exec('COMMIT');
      committed = true;
      return receipt;
    } catch { return held('purge-transaction-failed'); }
    finally {
      if (!committed) {
        try { if (db.isTransaction) db.exec('ROLLBACK'); }
        catch { /* Closing the isolated account connection already releases its transaction. */ }
      }
    }
  };
}
