import { randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { resolveDirectEditAnchor } from '../src/latex/directEditAnchor.js';
import { currentReviewPath } from '../src/latex/project.js';
import { accountProjectMemberId } from './latex-account-sessions.mjs';
import { prepareProposalApplication } from './latex-proposal-application.mjs';

// Snapshot retention may release the source payload. Keep the pending excerpt
// until the decision, then retain only the receipt alongside its write metadata.
export const directEditSchema = `
  CREATE TABLE IF NOT EXISTS latex_direct_edits (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES latex_mcp_project_writes(snapshot_id) ON DELETE CASCADE,
    history_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    detail TEXT CHECK (json_valid(detail)),
    receipt TEXT CHECK (json_valid(receipt)),
    CHECK ((detail IS NULL) <> (receipt IS NULL))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS latex_direct_edits_project ON latex_direct_edits(project_id, revision DESC, ordinal) WHERE receipt IS NULL;
  CREATE INDEX IF NOT EXISTS latex_direct_edits_snapshot ON latex_direct_edits(snapshot_id);
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function prepareInverse(change, savedPayload, livePayload, currentRevision) {
  const liveDoc = new Y.Doc();
  try {
    Y.applyUpdate(liveDoc, livePayload ?? savedPayload);
    // Merging the saved state can reintroduce an item missing in the live
    // room. Verify the room itself as well as both projections below.
    if (livePayload && !resolveDirectEditAnchor(liveDoc, change)) fail('direct-edit-conflict');
    return prepareProposalApplication({ savedPayload, liveDoc, currentRevision,
      resolveChanges(doc) {
        const match = resolveDirectEditAnchor(doc, change);
        if (!match) fail('direct-edit-conflict');
        return [{ id: 1, path: match.path, from: match.from, to: match.to, before: change.after, insert: change.before }];
      },
    });
  } catch (error) {
    if (error.code === 'proposal-apply-conflict' || error.code === 'proposal-room-changed') fail('direct-edit-conflict');
    throw error;
  } finally { liveDoc.destroy(); }
}

export function prepareDirectEdits(db, { transaction, editingAccess, requireReviewWrite, withSavedMcpWorkspaceDocument,
  verifiedProjectDraft, saveInverse, now }) {
  const pending = db.prepare(`SELECT edit.id, edit.history_id, edit.detail, edit.revision, write.actor, snapshot.committed_at
    FROM latex_direct_edits AS edit JOIN latex_mcp_project_writes AS write ON write.snapshot_id = edit.snapshot_id
    JOIN latex_snapshots AS snapshot ON snapshot.id = edit.snapshot_id
    WHERE edit.project_id = ? AND edit.receipt IS NULL ORDER BY edit.revision DESC, edit.ordinal`);
  const usage = db.prepare(`SELECT count(*) AS count, coalesce(sum(length(CAST(detail AS BLOB))), 0) AS bytes
    FROM latex_direct_edits WHERE project_id = ? AND receipt IS NULL`);
  const insert = db.prepare(`INSERT INTO latex_direct_edits (id, project_id, snapshot_id, history_id, revision, ordinal, detail)
    SELECT ?, id, ?, history_id, revision, ?, ? FROM latex_projects WHERE id = ?`);
  const selected = db.prepare('SELECT history_id, detail, receipt FROM latex_direct_edits WHERE project_id = ? AND id = ?');
  const resolve = db.prepare('UPDATE latex_direct_edits SET detail = NULL, receipt = ? WHERE project_id = ? AND id = ?');

  function editor(principal, projectId) {
    if (principal?.projectId !== undefined) fail('access-denied');
    return editingAccess(principal.accountId, projectId);
  }

  function withHead(project, read) {
    try { return withSavedMcpWorkspaceDocument(project, read, { materializeCanonical: false }); }
    catch (error) {
      if (error.code !== 'project-file-edit-head-unavailable') throw error;
      return read(null);
    }
  }

  return {
    record(projectId, snapshotId, changes) {
      if (!changes.length) return;
      const details = changes.map(change => JSON.stringify(change));
      const { count, bytes } = usage.get(projectId);
      // Bound both the pending review response and retained text. Roll back the
      // entire MCP transaction instead of silently dropping an unresolved edit.
      if (count + details.length > 1024 || details.reduce((sum, value) => sum + Buffer.byteLength(value), bytes) > 8 * 1024 * 1024) {
        fail('project-file-edit-review-limit');
      }
      details.forEach((detail, index) => insert.run(randomUUID(), snapshotId, index, detail, projectId));
    },
    read(principal, projectId) {
      return transaction('BEGIN', () => {
        const project = editor(principal, projectId);
        const edits = pending.all(projectId);
        const sources = new Map();
        const changes = edits.length ? withHead(project, doc => edits.map(row => {
          const change = JSON.parse(row.detail);
          const sameHistory = doc && row.history_id === project.history_id;
          const range = sameHistory && resolveDirectEditAnchor(doc, change, sources);
          const path = range?.path ?? (sameHistory && currentReviewPath(doc, { ...change.anchor, path: change.path }));
          return { id: row.id, revision: row.revision, createdAt: Date.parse(row.committed_at), actor: JSON.parse(row.actor),
            ...change, path: path || change.path, from: range?.from ?? null, to: range?.to ?? null, conflict: !range };
        })) : [];
        return { projectId, revision: project.revision, changes };
      });
    },
    decide(principal, projectId, input, getRoom) {
      const { id, decision } = input ?? {};
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/u.test(id) ||
          !['keep', 'reject'].includes(decision) || Object.keys(input).length !== 2) fail('review-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const project = editor(principal, projectId);
        const actor = accountProjectMemberId(projectId, principal.accountId);
        const row = selected.get(projectId, id);
        if (!row) fail('access-denied');
        if (row.receipt) {
          const receipt = JSON.parse(row.receipt);
          if (receipt.decision !== decision || receipt.actor !== actor) fail('direct-edit-conflict');
          return { projectId, id, decision, revision: receipt.revision, replayed: true };
        }
        requireReviewWrite(project.owner_id, projectId);
        let revision = project.revision;
        let publish;
        if (decision === 'reject') {
          if (row.history_id !== project.history_id) fail('direct-edit-conflict');
          const room = getRoom();
          const live = room ? room.capture() : verifiedProjectDraft(project)?.payload;
          const application = withHead(project, (doc, saved) => {
            if (!doc) fail('direct-edit-conflict');
            return prepareInverse(JSON.parse(row.detail), saved.payload, live, project.revision);
          });
          const snapshot = saveInverse(principal, project, id, application);
          if (snapshot.status !== 'committed' || snapshot.headRevision !== revision + 1) fail('direct-edit-conflict');
          revision = snapshot.headRevision;
          if (room) publish = () => room.publish(application, snapshot);
        }
        resolve.run(JSON.stringify({ actor, decision, revision, decidedAt: now() }), projectId, id);
        return { projectId, id, decision, revision, replayed: false, publish };
      });
    },
  };
}
