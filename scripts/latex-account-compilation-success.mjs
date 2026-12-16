import { createHash, randomUUID } from 'node:crypto';
import { accountProjectMemberId } from './latex-account-sessions.mjs';

export const projectCompilationSuccessSchema = `
  CREATE TABLE IF NOT EXISTS latex_project_compilation_successes (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    history_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0),
    saved_digest TEXT NOT NULL,
    receipt_id TEXT NOT NULL UNIQUE,
    reported_at TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    actor_role TEXT NOT NULL CHECK (actor_role IN ('owner', 'editor')),
    actor_name TEXT,
    operation_id TEXT NOT NULL,
    operation_hash TEXT NOT NULL
  );
`;

const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const digest = /^[a-f0-9]{64}$/u;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function parseReport(input, operationId) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
      typeof operationId !== 'string' || !identifier.test(operationId)) fail('compilation-success-input');
  const { revision, savedDigest, roomEpoch } = input;
  if (!Number.isSafeInteger(revision) || revision < 1 || typeof savedDigest !== 'string' || !digest.test(savedDigest) ||
      typeof roomEpoch !== 'string' || !identifier.test(roomEpoch)) fail('compilation-success-input');
  return { revision, savedDigest, roomEpoch };
}

function matchesHead(row, head) {
  return row?.snapshot_id === head.snapshotId && row.history_id === head.historyId &&
    row.revision === head.revision && row.saved_digest === head.savedDigest;
}

function receipt(projectId, row) {
  return { projectId, id: row.receipt_id, revision: row.revision, savedDigest: row.saved_digest, reportedAt: row.reported_at,
    actor: { id: row.actor_id, role: row.actor_role, displayName: row.actor_name } };
}

export function prepareProjectCompilationSuccess(db, { transaction, memberProjectFor, projectHistory, snapshotMeta, sourceFormat, now }) {
  const read = db.prepare('SELECT * FROM latex_project_compilation_successes WHERE project_id = ?');
  const write = db.prepare(`INSERT INTO latex_project_compilation_successes
    (project_id, snapshot_id, history_id, revision, saved_digest, receipt_id, reported_at, actor_id, actor_role, actor_name,
     operation_id, operation_hash)
    VALUES ($projectId, $snapshot_id, $history_id, $revision, $saved_digest, $receipt_id, $reported_at, $actor_id, $actor_role,
      $actor_name, $operation_id, $operation_hash)
    ON CONFLICT(project_id) DO UPDATE SET
      (snapshot_id, history_id, revision, saved_digest, receipt_id, reported_at, actor_id, actor_role, actor_name, operation_id, operation_hash)
      = (excluded.snapshot_id, excluded.history_id, excluded.revision, excluded.saved_digest, excluded.receipt_id, excluded.reported_at,
        excluded.actor_id, excluded.actor_role, excluded.actor_name, excluded.operation_id, excluded.operation_hash)`);

  function eligibleProject(principal, projectId) {
    if (!principal?.accountId || principal.projectId !== undefined) fail('access-denied');
    const project = memberProjectFor(principal.accountId, projectId);
    if (!project) fail('access-denied');
    if (project.role !== 'owner' && project.role !== 'editor') fail('compilation-success-access');
    return project;
  }

  function savedHead(projectId, project) {
    const { revision, head_snapshot_id: snapshotId } = project;
    if (!snapshotId || !Number.isSafeInteger(revision) || revision < 1) return null;
    const snapshot = snapshotMeta.get(projectId, snapshotId);
    if (snapshot?.format !== sourceFormat || !Number.isSafeInteger(snapshot.revision) ||
        snapshot.revision < 1 || snapshot.revision > revision || !digest.test(snapshot.digest)) return null;
    const historyId = projectHistory.get(projectId)?.history_id;
    return historyId ? { revision, snapshotId, savedDigest: snapshot.digest, historyId } : null;
  }

  return {
    readProjectCompilationSuccess(principal, projectId, inRoom) {
      return transaction('BEGIN', () => {
        const project = eligibleProject(principal, projectId);
        if (inRoom() !== true) fail('compilation-success-room');
        const head = savedHead(projectId, project);
        if (!head) return null;
        const previous = read.get(projectId);
        return matchesHead(previous, head) ? receipt(projectId, previous) : null;
      });
    },

    reportProjectCompilationSuccess(principal, projectId, operationId, input, displayName, inRoom) {
      const action = parseReport(input, operationId);
      const { revision, savedDigest, roomEpoch } = action;
      const operationHash = createHash('sha256').update(JSON.stringify(action)).digest('hex');
      return transaction('BEGIN IMMEDIATE', () => {
        const project = eligibleProject(principal, projectId);
        const head = savedHead(projectId, project);
        if (head?.revision !== revision || head.savedDigest !== savedDigest) fail('compilation-success-version');
        if (inRoom(roomEpoch) !== true) fail('compilation-success-room');

        const actorId = accountProjectMemberId(projectId, principal.accountId);
        const previous = read.get(projectId);
        if (previous?.actor_id === actorId && previous.operation_id === operationId && previous.operation_hash !== operationHash) {
          fail('operation-conflict');
        }
        if (matchesHead(previous, head)) return { receipt: receipt(projectId, previous), changed: false };

        const row = { snapshot_id: head.snapshotId, history_id: head.historyId, revision, saved_digest: savedDigest,
          receipt_id: randomUUID(), reported_at: new Date(now()).toISOString(), actor_id: actorId, actor_role: project.role,
          actor_name: displayName ?? null, operation_id: operationId, operation_hash: operationHash };
        write.run({ projectId, ...row });
        return { receipt: receipt(projectId, row), changed: true };
      });
    },
  };
}
