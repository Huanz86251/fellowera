import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { projectQuotaPhase } from './latex-account-quota-allocation.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';
import { prepareLatexProjectRetentionHolds } from './latex-snapshot-retention.mjs';

const maxPageSize = 100;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const validId = value => typeof value === 'string' && idPattern.test(value);
const validDigest = value => typeof value === 'string' && digestPattern.test(value);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const requiredTables = [
  'latex_project_lifecycle_owners', 'latex_project_lifecycle_projects', 'latex_projects', 'latex_snapshots', 'latex_quota_inline_snapshots',
];
const lifecycle = `SELECT lc.project_id AS projectId, lc.owner_id AS ownerId, lc.state, lc.revision AS lifecycleRevision,
  lc.logical_digest AS lifecycleDigest, lc.generation AS projectGeneration,
  lc.temporary_since AS temporarySince, lc.recovery_days AS recoveryDays,
  enrolled.generation AS ownerGeneration, enrolled.inventory_digest AS ownerInventoryDigest
  FROM latex_project_lifecycle_projects AS lc
  LEFT JOIN latex_project_lifecycle_owners AS enrolled ON enrolled.owner_id = lc.owner_id`;

function issue(projectId, status, reason) {
  return { projectId, status, reason };
}

function prepareWorklist(db) {
  const schema = db.prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?');
  if (requiredTables.some(table => !schema.get('table', table)) || !schema.get('index', 'latex_snapshot_retained_history')) return null;
  const retentionHolds = prepareLatexProjectRetentionHolds(db);
  if (!retentionHolds) return null;
  const page = db.prepare(`${lifecycle} WHERE lc.owner_id = ? AND lc.project_id > ? ORDER BY lc.project_id LIMIT ?`);
  const projectLifecycle = db.prepare(`${lifecycle} WHERE lc.owner_id = ? AND lc.project_id = ?`);
  const deletedProject = schema.get('table', 'latex_deleted_projects') && db.prepare(`SELECT 1 FROM main.latex_deleted_projects AS deleted
    WHERE deleted.project_id = ? AND deleted.owner_id = ? AND deleted.revision = ?
      AND NOT EXISTS (SELECT 1 FROM main.latex_projects WHERE id = deleted.project_id)`);

  function recordedDeletion(projectId, ownerId, revision) {
    if (positiveInteger(revision) && deletedProject?.get(projectId, ownerId, revision)) {
      return issue(projectId, 'already-deleted', 'project-deletion-recorded');
    }
    return null;
  }

  // The retained index gives exact payload presence and length without loading a payload column.
  const currentHead = db.prepare(`SELECT project.owner_id AS ownerId, project.revision, project.history_id AS historyId,
    project.history_revision AS historyRevision, project.head_snapshot_id AS snapshotId,
    snapshot.owner_id AS snapshotOwnerId, snapshot.revision AS snapshotRevision, snapshot.digest AS snapshotSha256, snapshot.format,
    (SELECT byte_length FROM latex_snapshots AS retained INDEXED BY latex_snapshot_retained_history
      WHERE retained.project_id = project.id AND retained.revision = project.revision
        AND retained.id = snapshot.id AND retained.payload IS NOT NULL) AS snapshotBytes,
    footprint.digest AS footprintSha256, footprint.logical_digest AS logicalSha256
    FROM latex_projects AS project
    LEFT JOIN latex_snapshots AS snapshot ON snapshot.id = project.head_snapshot_id AND snapshot.project_id = project.id
    LEFT JOIN latex_quota_inline_snapshots AS footprint ON footprint.snapshot_id = snapshot.id WHERE project.id = ?`);

  function inspect(row, observedAt) {
    const { projectId, ownerId, state, temporarySince, recoveryDays, projectGeneration, ownerGeneration,
      ownerInventoryDigest, lifecycleRevision, lifecycleDigest } = row;
    if (!validId(projectId)) return issue(null, 'held', 'invalid-lifecycle-metadata');
    let phase;
    try {
      phase = projectQuotaPhase({ state, temporaryCycle: temporarySince === null ? null : { temporarySince, recoveryDays } }, observedAt);
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
      return issue(projectId, 'held', 'invalid-lifecycle-metadata');
    }
    if (phase.state !== 'purge-due') return null;
    const { recoveryUntil } = phase.temporaryCycle;
    // The persisted write fence survives a backward clock correction. Scheduling requires both checks.
    if (observedAt < recoveryUntil) return issue(projectId, 'held', 'clock-before-recovery-cutoff');
    // An explicitly deleted project may no longer have a process to persist the due phase.
    const deletion = recordedDeletion(projectId, ownerId, lifecycleRevision);
    if (deletion) return deletion;
    if (state !== 'purge-due') return issue(projectId, 'held', 'lifecycle-phase-not-persisted');
    if (ownerGeneration === null) return issue(projectId, 'missing', 'owner-lifecycle-missing');
    if (!positiveInteger(ownerGeneration) || !positiveInteger(projectGeneration) || projectGeneration > ownerGeneration ||
        !validDigest(ownerInventoryDigest) || !positiveInteger(lifecycleRevision) || !validDigest(lifecycleDigest)) {
      return issue(projectId, 'held', 'invalid-lifecycle-metadata');
    }
    const head = currentHead.get(projectId);
    if (!head) return issue(projectId, 'missing', 'project-missing');
    if (head.ownerId !== ownerId) return issue(projectId, 'stale', 'owner-changed');
    const { revision, historyId, historyRevision, snapshotId, snapshotSha256, snapshotBytes, logicalSha256 } = head;
    if (revision !== lifecycleRevision || historyRevision !== revision || !validId(historyId)) return issue(projectId, 'stale', 'saved-head-moved');
    if (head.snapshotRevision !== null && head.snapshotRevision !== revision) return issue(projectId, 'stale', 'saved-head-revision-mismatch');
    if (!validId(snapshotId) || snapshotBytes === null) return issue(projectId, 'missing', 'retained-head-missing');
    if (head.snapshotOwnerId !== ownerId || head.format !== 'yjs-v1' || !validDigest(snapshotSha256) ||
        !positiveInteger(snapshotBytes) || snapshotBytes > maxRoomUpdateBytes) return issue(projectId, 'stale', 'saved-head-metadata-invalid');
    if (head.footprintSha256 === null || logicalSha256 === null) return issue(projectId, 'missing', 'verified-head-index-missing');
    if (head.footprintSha256 !== snapshotSha256 || logicalSha256 !== lifecycleDigest) {
      return issue(projectId, 'stale', 'verified-head-index-mismatch');
    }
    const reasons = retentionHolds(projectId, observedAt);
    if (reasons.length) return { projectId, status: 'held', reasons };
    return { projectId, status: 'due-awaiting-proof', identity: {
      ownerId, projectId, ownerGeneration, ownerInventoryDigest, projectGeneration, revision,
      historyId, snapshotId, snapshotSha256, snapshotBytes, logicalSha256, recoveryUntil,
    } };
  }
  return { page, projectLifecycle, currentHead, recordedDeletion, inspect };
}

function unavailablePage(observedAt, reason) {
  return { status: 'unavailable', reason, observedAt, items: [], scanned: 0, nextAfter: null };
}

export function readPastRecoveryWorklistPage(db, { ownerId, observedAt, after = '', limit = 25 }) {
  if (!validId(ownerId) || (after !== '' && !validId(after)) || !positiveInteger(limit) || limit > maxPageSize || !validTime(observedAt)) {
    throw new TypeError('Supply one exact owner, an optional project cursor, a page size from 1 to 100 and a valid observation time.');
  }
  if (!db.isTransaction) throw new TypeError('A single SQLite read transaction is required.');
  const reader = prepareWorklist(db);
  if (!reader) return unavailablePage(observedAt, 'required-schema-missing');
  const rows = reader.page.all(ownerId, after, limit + 1);
  const selected = rows.slice(0, limit);
  const nextAfter = rows.length > limit ? selected.at(-1).projectId : null;
  if (nextAfter !== null && !validId(nextAfter)) return unavailablePage(observedAt, 'invalid-lifecycle-cursor');
  return { status: 'available', observedAt, items: selected.map(row => reader.inspect(row, observedAt)).filter(Boolean),
    scanned: selected.length, nextAfter };
}

export function observePastRecoveryWorklist(database, { observedAt = Date.now(), ...query } = {}) {
  const { mode, value } = readLatexAccountReportDatabase(database, db => readPastRecoveryWorklistPage(db, { ...query, observedAt }));
  return { mode, ...value };
}

function validIdentity(identity) {
  if (!identity || typeof identity !== 'object') return false;
  const { ownerId, projectId, ownerGeneration, ownerInventoryDigest, projectGeneration, revision,
    historyId, snapshotId, snapshotSha256, snapshotBytes, logicalSha256, recoveryUntil } = identity;
  return Object.keys(identity).length === 12 && [ownerId, projectId, historyId, snapshotId].every(validId) &&
    [ownerGeneration, projectGeneration, revision, snapshotBytes].every(positiveInteger) && snapshotBytes <= maxRoomUpdateBytes &&
    [ownerInventoryDigest, snapshotSha256, logicalSha256].every(validDigest) && validTime(recoveryUntil);
}

export function pastRecoveryIdentityDigest(identity) {
  if (!validIdentity(identity)) throw new TypeError('An exact prior worklist identity is required.');
  const fields = Object.keys(identity).sort().map(key => [key, identity[key]]);
  return createHash('sha256').update(JSON.stringify(['fellowera-past-recovery-identity-v1', fields])).digest('hex');
}

export function readPastRecoveryCandidate(db, identity, { observedAt = Date.now() } = {}) {
  if (!validIdentity(identity) || !validTime(observedAt)) throw new TypeError('An exact prior worklist identity and valid observation time are required.');
  if (!db.isTransaction) throw new TypeError('A single SQLite read transaction is required.');
  const { ownerId, projectId } = identity;
  const reader = prepareWorklist(db);
  if (!reader) return issue(projectId, 'unavailable', 'required-schema-missing');
  const deletion = reader.recordedDeletion(projectId, ownerId, identity.revision);
  if (deletion) return deletion;
  const row = reader.projectLifecycle.get(ownerId, projectId);
  if (!row) {
    const head = reader.currentHead.get(projectId);
    if (head && head.ownerId !== ownerId) return issue(projectId, 'stale', 'owner-changed');
    return issue(projectId, 'missing', head ? 'project-lifecycle-missing' : 'project-missing');
  }
  if (row.ownerGeneration !== identity.ownerGeneration || row.projectGeneration !== identity.projectGeneration) {
    return issue(projectId, 'stale', 'lifecycle-generation-changed');
  }
  const candidate = reader.inspect(row, observedAt);
  if (!candidate) return issue(projectId, 'stale', 'lifecycle-phase-changed');
  if (candidate.status === 'due-awaiting-proof' && !isDeepStrictEqual(candidate.identity, identity)) {
    return issue(projectId, 'stale', 'exact-head-identity-changed');
  }
  return candidate;
}

export function recheckPastRecoveryCandidate(database, identity, { observedAt = Date.now() } = {}) {
  const { mode, value } = readLatexAccountReportDatabase(database, db => readPastRecoveryCandidate(db, identity, { observedAt }));
  return { mode, observedAt, ...value };
}
