import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { inlineArchivedSourceHold } from './latex-account-inline-sources.mjs';
import { inspectVerifiedLatexAccountBackup } from './latex-account-backup.mjs';
import { readPastRecoveryCandidate } from './latex-account-past-recovery-worklist.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digestPattern = /^[0-9a-f]{64}$/u;
const archiveFailureCodes = new Set(['backup-archive-mismatch', 'backup-archive-invalid', 'backup-archive-authentication',
  'backup-database-invalid', 'backup-database-too-large', 'backup-archive-too-large', 'backup-recovery-space-unavailable']);
const held = (reason, location) => ({ status: 'held', reason, ...(location && { location }) });
const verifiedProofs = new WeakMap();

function databaseIdentity(path) {
  if (!path) return null;
  try {
    const location = realpathSync(path);
    const file = statSync(location, { bigint: true });
    return file.isFile() ? { location, device: file.dev, inode: file.ino } : null;
  } catch { return null; }
}

function sameDatabase(expected, actual) {
  return actual?.location === expected.location && actual.device === expected.device && actual.inode === expected.inode;
}

function transactionDatabase(db) {
  const main = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main');
  return databaseIdentity(main?.file);
}

function hasPrivateAllocations(db, projectId) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  return [
    ['latex_private_assets', 'project_id'],
    ['latex_private_asset_snapshot_refs', 'project_id'],
    ['latex_private_creation_projects', 'project_id'],
    ['latex_private_creation_stages', 'promoted_project_id'],
  ].some(([name, column]) => table.get(name) && db.prepare(`SELECT 1 FROM ${name} WHERE ${column} = ? LIMIT 1`).get(projectId));
}

function readProjection(db, identity, observedAt, location, rehash = false) {
  const candidate = readPastRecoveryCandidate(db, identity, { observedAt });
  if (candidate.status !== 'due-awaiting-proof') {
    return held(candidate.reason ?? candidate.reasons?.[0] ?? 'candidate-unavailable', location);
  }
  if (hasPrivateAllocations(db, identity.projectId)) return held('private-provider-proof-needed', location);
  const archive = location === 'archive';
  const withPayload = archive || rehash;
  const rows = db.prepare(`SELECT id, revision, owner_id AS ownerId, format, digest, byte_length AS bytes
    ${withPayload ? ', CASE WHEN length(payload) BETWEEN 1 AND ? THEN payload END AS payload' : ''}
    FROM latex_snapshots INDEXED BY latex_snapshot_retained_history
    WHERE project_id = ? AND payload IS NOT NULL ORDER BY revision, id`);
  const args = withPayload ? [maxRoomUpdateBytes, identity.projectId] : [identity.projectId];
  const manifest = createHash('sha256');
  let snapshots = 0;
  for (const { id, revision, ownerId, format, digest, bytes, payload } of rows.iterate(...args)) {
    if (ownerId !== identity.ownerId || format !== 'yjs-v1' || !digestPattern.test(digest) ||
        !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maxRoomUpdateBytes ||
        !Number.isSafeInteger(revision) || revision < 1) return held('retained-sources-unsupported', location);
    if (archive) {
      const reason = inlineArchivedSourceHold(payload);
      if (reason) return held(reason, location);
    }
    if (rehash && (!(payload instanceof Uint8Array) || payload.byteLength !== bytes ||
        createHash('sha256').update(payload).digest('hex') !== digest)) return held('retained-source-bytes-mismatch', location);
    manifest.update(JSON.stringify([id, revision, ownerId, format, digest, bytes]) + '\n');
    snapshots++;
  }
  if (!snapshots) return held('retained-sources-unsupported', location);
  return { status: 'exact', identity: candidate.identity, snapshots, manifestSha256: manifest.digest('hex') };
}

// This is saved-source evidence only. It neither closes writers nor grants deletion authority.
export async function verifyPastRecoveryInlineBackup({ database, identity, archive, keyFile,
  expectedArchive, databaseByteLimit, now = Date.now }) {
  const started = now();
  const file = databaseIdentity(database);
  const liveProjection = (at, location) => {
    if (!file || !sameDatabase(file, databaseIdentity(database))) return held('live-database-mismatch', location);
    const { value } = readLatexAccountReportDatabase(database, db => sameDatabase(file, transactionDatabase(db))
      ? readProjection(db, identity, at, location) : held('live-database-mismatch', location));
    return sameDatabase(file, databaseIdentity(database)) ? value : held('live-database-mismatch', location);
  };
  const live = liveProjection(started, 'live');
  if (live.status !== 'exact') return live;
  let inspected;
  try {
    inspected = await inspectVerifiedLatexAccountBackup({ archive, keyFile, expectedArchive, databaseByteLimit }, (db, capture) => {
      const from = Date.parse(capture.from);
      const through = Date.parse(capture.through);
      if (from < live.identity.recoveryUntil || through > started) return held('capture-window-unverified', 'archive');
      const archived = readProjection(db, live.identity, from, 'archive');
      if (archived.status !== 'exact') return archived;
      if (archived.manifestSha256 !== live.manifestSha256) return held('retained-history-changed', 'archive');
      return { ...archived, capture };
    });
  } catch (error) {
    if (archiveFailureCodes.has(error.code)) return held(error.code, 'archive');
    throw error;
  }
  const { observation, archive: archivePin } = inspected;
  if (observation.status !== 'exact') return observation;
  const finished = now();
  if (finished < started) return held('verification-clock-moved-backward', 'live-after-verification');
  const final = liveProjection(finished, 'live-after-verification');
  if (final.status !== 'exact') return final;
  if (final.manifestSha256 !== live.manifestSha256) return held('live-retained-history-changed', 'live-after-verification');
  const { snapshots, manifestSha256, capture } = observation;
  const proof = Object.freeze({ status: 'verified-inline', snapshots, capture: Object.freeze(capture), archiveBytes: archivePin.bytes,
    archiveSha256: archivePin.sha256, manifestSha256,
    proofSha256: sha(['fellowera-inline-project-escrow-v1', live.identity, capture, manifestSha256, archivePin]) });
  verifiedProofs.set(proof, { file, identity: live.identity, observedAt: finished });
  return proof;
}

// The caller holds its own SQLite transaction and separately fences active writers.
export function recheckVerifiedPastRecoveryInlineBackup(db, proof, { observedAt = Date.now() } = {}) {
  if (!db.isTransaction) throw new TypeError('A caller-owned SQLite transaction is required.');
  const location = 'precommit';
  const verified = verifiedProofs.get(proof);
  if (!verified) return held('unverified-inline-proof', location);
  if (!Number.isSafeInteger(observedAt) || observedAt < 0 || observedAt > 8_640_000_000_000_000) {
    return held('invalid-observation-time', location);
  }
  try {
    if (!sameDatabase(verified.file, transactionDatabase(db))) return held('live-database-mismatch', location);
    if (observedAt < verified.observedAt) return held('verification-clock-moved-backward', location);
    // SQLite resolves TEMP tables and views before the persistent main tables.
    const shadow = db.prepare("SELECT 1 FROM temp.sqlite_schema WHERE type IN ('table','view') AND lower(name) GLOB 'latex_*' LIMIT 1").get();
    if (shadow) return held('temporary-schema-shadow', location);
    verified.observedAt = observedAt;
    const current = readProjection(db, verified.identity, observedAt, location, true);
    if (!sameDatabase(verified.file, transactionDatabase(db))) return held('live-database-mismatch', location);
    if (current.status !== 'exact') return current;
    if (current.manifestSha256 !== proof.manifestSha256) return held('live-retained-history-changed', location);
    return proof;
  } catch { return held('precommit-read-unavailable', location); }
}
