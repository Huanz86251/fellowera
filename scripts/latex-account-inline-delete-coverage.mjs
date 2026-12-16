import { inspectVerifiedLatexAccountBackup } from './latex-account-backup.mjs';
import { readLatexAccountDatabaseCoverage } from './latex-account-database-coverage.mjs';
import { isRecoveryByteLimit } from './latex-account-recovery-limits.mjs';

const digest = /^[a-f0-9]{64}$/u;
const held = reason => ({ status: 'held', reason });

export function readInlineDeleteCoverage(db) {
  if (!db.isTransaction) throw new TypeError('Inline deletion coverage requires a caller-owned SQLite transaction.');
  return readLatexAccountDatabaseCoverage(db);
}

// The caller holds the write fence throughout archive readback and the following commit.
export async function verifyInlineDeleteCoverage(db, { archive, keyFile, expectedArchive, databaseByteLimit }) {
  if (!db.isTransaction) throw new TypeError('Inline deletion coverage requires a caller-owned SQLite transaction.');
  if (!isRecoveryByteLimit(expectedArchive?.bytes) || typeof expectedArchive.sha256 !== 'string' || !digest.test(expectedArchive.sha256) ||
      (databaseByteLimit !== undefined && !isRecoveryByteLimit(databaseByteLimit))) return held('coverage-archive-input');
  const pin = { bytes: expectedArchive.bytes, sha256: expectedArchive.sha256 };
  const live = readInlineDeleteCoverage(db);
  if (live.status !== 'covered') return live;
  let proof;
  try {
    proof = await inspectVerifiedLatexAccountBackup({ archive, keyFile, expectedArchive: pin, databaseByteLimit }, readInlineDeleteCoverage);
  } catch { return held('coverage-archive-unverified'); }
  if (proof.observation.status !== 'covered') return proof.observation;
  if (live.databaseSha256 !== proof.observation.databaseSha256) return held('coverage-archive-state-mismatch');
  if (!db.isTransaction) return held('coverage-transaction-ended');
  const current = readInlineDeleteCoverage(db);
  if (current.status !== 'covered') return current;
  if (current.databaseSha256 !== live.databaseSha256) return held('coverage-live-state-changed');
  return { ...live, archiveSha256: proof.archive.sha256 };
}
