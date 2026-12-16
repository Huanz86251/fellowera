import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import * as Y from 'yjs';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { privateAssetMaxBytes, samePrivateAssetReference } from '../src/latex/privateAssetReference.js';
import { projectPath } from '../src/latex/projectPaths.js';
import { inspectVerifiedLatexAccountBackup, matchesLiveManagedRecoveryArchive } from './latex-account-backup.mjs';
import { isMatchingPrivateRecoveryRestore } from './latex-account-private-recovery-binding.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';
import { isRecoveryByteLimit } from './latex-account-recovery-limits.mjs';

const verifiedBindings = new WeakMap();
const maxRecords = 128;
const maxSourceBytes = 96 * 1024 * 1024;
const maxTargetBytes = 96 * 1024 * 1024;
const managedTargetDeadlineMs = 30_000;
const id = /^[A-Za-z0-9_-]{1,128}$/u;
const sha256 = /^[0-9a-f]{64}$/u;
const r2Version = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etag = /^[a-f0-9]{32}$/u;
const fields = ['projectId', 'ownerId', 'historyId', 'snapshotId', 'snapshotRevision', 'snapshotSha256', 'path', 'assetId', 'bytes', 'sha256',
  'oldR2Version', 'oldEtag', 'newR2Version', 'newEtag'];
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const bounded = (value, max) => Number.isSafeInteger(value) && value > 0 && value <= max;
const hash = value => createHash('sha256').update(value).digest('hex');
const held = reason => ({ status: 'held', reason });

function validPath(path) {
  try {
    return typeof path === 'string' && path.isWellFormed() && projectPath(path) === path;
  } catch { return false; }
}

function normalizeRecords(records, targetNamespaceSha256) {
  if (!Array.isArray(records) || !bounded(records.length, maxRecords)) return null;
  const scopes = new Map();
  const targets = new Map();
  let targetBytes = 0;
  for (const record of records) {
    if (!record || typeof record !== 'object' || Object.keys(record).length !== fields.length ||
        !fields.every(field => Object.hasOwn(record, field))) return null;
    const row = Object.freeze(Object.fromEntries(fields.map(field => [field, record[field]])));
    const { projectId, ownerId, historyId, snapshotId, snapshotRevision, snapshotSha256, path, assetId, bytes, sha256: digest,
      oldR2Version, oldEtag, newR2Version, newEtag } = row;
    if (![projectId, ownerId, historyId, snapshotId, assetId].every(value => matches(value, id)) ||
        !bounded(snapshotRevision, Number.MAX_SAFE_INTEGER) ||
        ![snapshotSha256, digest].every(value => matches(value, sha256)) ||
        ![oldR2Version, newR2Version].every(value => matches(value, r2Version)) ||
        ![oldEtag, newEtag].every(value => matches(value, etag)) ||
        !validPath(path) || !bounded(bytes, privateAssetMaxBytes)) return null;
    const scope = JSON.stringify([projectId, snapshotId, path]);
    if (scopes.has(scope)) return null;
    scopes.set(scope, row);

    const identity = JSON.stringify([projectId, ownerId, historyId, path, bytes, digest, oldR2Version, oldEtag, newR2Version, newEtag]);
    const previous = targets.get(assetId);
    if (previous) {
      if (previous.identity !== identity) return null;
    } else {
      targetBytes += bytes;
      if (targetBytes > maxTargetBytes) return null;
      targets.set(assetId, { identity, target: Object.freeze({
        key: 'staged/' + assetId, bytes, sha256: digest, r2Version: newR2Version, etag: newEtag, targetNamespaceSha256,
      }) });
    }
  }
  const normalized = Object.freeze([...scopes.keys()].sort().map(scope => scopes.get(scope)));
  const snapshots = new Map();
  for (const row of normalized) {
    if (!snapshots.has(row.snapshotId)) snapshots.set(row.snapshotId, []);
    snapshots.get(row.snapshotId).push(row);
  }
  return { records: normalized, snapshots, targets: [...targets].sort(([a], [b]) => a < b ? -1 : 1).map(([, entry]) => entry.target) };
}

function rootCoverageIssue(db, snapshots, authenticatedArchive, requireCompleteSnapshots = false) {
  const mismatch = authenticatedArchive ? 'archive-scope-mismatch' : 'recovered-scope-mismatch';
  const saved = db.prepare('SELECT p.id AS projectId,p.owner_id AS ownerId,p.history_id AS historyId,s.owner_id AS snapshotOwnerId,' +
    's.revision AS snapshotRevision,s.digest,s.byte_length AS bytes,s.payload FROM latex_snapshots AS s JOIN latex_projects AS p ON p.id=s.project_id ' +
    "WHERE s.id=? AND p.history_revision=p.revision AND s.format='yjs-v1' AND s.payload IS NOT NULL AND s.byte_length BETWEEN 1 AND ?");
  const asset = db.prepare('SELECT a.bytes,a.sha256,a.r2_version AS oldR2Version,a.etag AS oldEtag ' +
    'FROM latex_private_asset_snapshot_refs AS ref JOIN latex_private_assets AS a ' +
    'ON a.project_id=ref.project_id AND a.id=ref.asset_id AND a.path=ref.path ' +
    'WHERE ref.project_id=? AND ref.snapshot_id=? AND ref.path=? AND ref.asset_id=?');
  let sourceBytes = 0;
  for (const [snapshotId, records] of snapshots) {
    const snapshot = saved.get(snapshotId, Math.min(maxRoomUpdateBytes, maxSourceBytes - sourceBytes));
    if (!snapshot || !(snapshot.payload instanceof Uint8Array) || snapshot.payload.length !== snapshot.bytes ||
        (!authenticatedArchive && hash(snapshot.payload) !== snapshot.digest)) return mismatch;
    sourceBytes += snapshot.bytes;
    for (const row of records) {
      if (row.projectId !== snapshot.projectId || row.ownerId !== snapshot.ownerId ||
          row.ownerId !== snapshot.snapshotOwnerId || row.historyId !== snapshot.historyId ||
          row.snapshotRevision !== snapshot.snapshotRevision || row.snapshotSha256 !== snapshot.digest) return mismatch;
      const old = asset.get(row.projectId, snapshotId, row.path, row.assetId);
      if (old?.bytes !== row.bytes || old.sha256 !== row.sha256 ||
          old.oldR2Version !== row.oldR2Version || old.oldEtag !== row.oldEtag) return mismatch;
    }
    if (authenticatedArchive) {
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, snapshot.payload);
        if (doc.store.pendingStructs || doc.store.pendingDs) return mismatch;
        const files = projectFiles(doc);
        for (const { path, assetId, sha256, bytes } of records) {
          if (!samePrivateAssetReference(files.get(path), { kind: 'private-asset-v1', assetId, sha256, bytes })) return mismatch;
        }
        if (requireCompleteSnapshots) {
          // Every listed path is unique and exactly matched above. Count siblings from the saved Yjs file map.
          let privatePaths = 0;
          for (const value of files.values()) {
            if (value?.kind === 'private-asset-v1') privatePaths++;
          }
          if (privatePaths !== records.length) return 'incomplete-snapshot-coverage';
        }
      } finally { doc.destroy(); }
    }
  }
  return null;
}

async function discardBody(body) {
  if (typeof body?.cancel === 'function') await body.cancel();
  else if (typeof body?.destroy === 'function') body.destroy();
  else if (typeof body?.[Symbol.asyncIterator] === 'function') await body[Symbol.asyncIterator]().return?.();
}

async function targetVerified(readTarget, expected, signal) {
  try {
    const observed = signal ? await readTarget(expected, signal) : await readTarget(expected);
    const body = observed?.body;
    if (signal?.aborted || !observed || ['key', 'bytes', 'sha256', 'r2Version', 'etag'].some(key => observed[key] !== expected[key])) {
      await discardBody(body);
      return false;
    }
    if (body instanceof Uint8Array) return body.length === expected.bytes && hash(body) === expected.sha256;
    if (typeof body?.[Symbol.asyncIterator] !== 'function') return false;
    const digest = createHash('sha256');
    let bytes = 0;
    for await (const chunk of body) {
      if (signal?.aborted || !(chunk instanceof Uint8Array) || chunk.length > expected.bytes - bytes) return false;
      bytes += chunk.length;
      digest.update(chunk);
    }
    return !signal?.aborted && bytes === expected.bytes && digest.digest('hex') === expected.sha256;
  } catch { return false; }
}

async function targetsVerified(readTarget, targets, signal) {
  let abort;
  const read = async () => {
    for (const target of targets) {
      if (signal?.aborted || !await targetVerified(readTarget, target, signal)) return false;
    }
    return true;
  };
  if (!signal) return read();
  if (signal.aborted) return false;
  const deadline = new Promise(resolve => { abort = () => resolve(false); });
  signal.addEventListener('abort', abort, { once: true });
  try { return await Promise.race([read(), deadline]); }
  finally { signal.removeEventListener('abort', abort); }
}

function fileIdentity(database) {
  const info = statSync(database, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n) return null;
  return info.dev.toString() + ':' + info.ino.toString();
}

export function verifiedPrivateRecoveryBinding(result, database, managedProof) {
  const entry = verifiedBindings.get(result);
  if (!entry || entry.managedProof !== managedProof) return null;
  if (database !== undefined) {
    try {
      if (realpathSync(database) !== entry.path || fileIdentity(database) !== entry.identity) return null;
    } catch { return null; }
  }
  return entry.binding;
}

// The operator authenticates the archive and supplies a reader bound to the selected private target namespace and deadline.
// A verified result covers the explicit snapshot/path records. Complete mode additionally proves every private path in each mapped snapshot.
export async function verifyPrivateRecoveryMap({
  database, restoreReceipt, archive, keyFile, expectedArchive, databaseByteLimit, targetNamespaceSha256, records, readTarget,
  requireCompleteSnapshots = false,
} = {}) {
  if (![database, archive, keyFile].every(path => typeof path === 'string' && path) ||
      (databaseByteLimit !== undefined && !isRecoveryByteLimit(databaseByteLimit)) || !isRecoveryByteLimit(expectedArchive?.bytes) ||
      !matches(expectedArchive.sha256, sha256) || !matches(targetNamespaceSha256, sha256) ||
      typeof readTarget !== 'function' || typeof requireCompleteSnapshots !== 'boolean') return held('invalid-recovery-map');
  const normalized = normalizeRecords(records, targetNamespaceSha256);
  if (!normalized) return held('invalid-recovery-map');
  const pin = { bytes: expectedArchive.bytes, sha256: expectedArchive.sha256 };
  const managed = matchesLiveManagedRecoveryArchive(restoreReceipt, database, pin);
  if (requireCompleteSnapshots && !managed) return held('restore-receipt-mismatch');
  if (managed && normalized.records.some(row => row.oldR2Version === row.newR2Version)) {
    return held('target-generation-not-separated');
  }
  try {
    if (!managed && !isMatchingPrivateRecoveryRestore(restoreReceipt, database, pin)) return held('restore-receipt-mismatch');
  } catch { return held('restore-receipt-mismatch'); }
  const recovered = () => readLatexAccountReportDatabase(database, db =>
    !db.prepare('SELECT 1 FROM latex_account_sessions LIMIT 1').get() && rootCoverageIssue(db, normalized.snapshots, false) === null).value;
  let identity;
  try {
    const verified = await inspectVerifiedLatexAccountBackup({ archive, keyFile, expectedArchive: pin, databaseByteLimit },
      db => rootCoverageIssue(db, normalized.snapshots, true, requireCompleteSnapshots));
    if (verified.observation !== null) return held(verified.observation);
  } catch { return held('archive-unverified'); }
  try {
    identity = fileIdentity(database);
    if (!identity || !recovered() || fileIdentity(database) !== identity) return held('recovered-scope-mismatch');
  } catch { return held('recovered-scope-mismatch'); }
  const signal = managed ? AbortSignal.timeout(managedTargetDeadlineMs) : undefined;
  if (!await targetsVerified(readTarget, normalized.targets, signal)) {
    return held(signal?.aborted ? 'target-object-timeout' : 'target-object-unverified');
  }
  try {
    if (fileIdentity(database) !== identity || !recovered() || fileIdentity(database) !== identity) return held('recovered-scope-mismatch');
    if (managed && !matchesLiveManagedRecoveryArchive(restoreReceipt, database, pin)) return held('restore-receipt-mismatch');
    const binding = { schemaVersion: 1, targetNamespaceSha256, archiveSha256: pin.sha256, records: normalized.records,
      ...(requireCompleteSnapshots && { completeSnapshots: true }) };
    binding.bindingSha256 = hash(JSON.stringify(['fellowera-private-recovery-map-v1', binding]));
    const result = Object.freeze({ status: 'verified', bindingSha256: binding.bindingSha256 });
    verifiedBindings.set(result, { path: realpathSync(database), identity, binding: Object.freeze(binding),
      managedProof: managed ? restoreReceipt : undefined });
    return result;
  } catch { return held('recovered-scope-mismatch'); }
}
