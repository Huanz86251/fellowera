import { createHash, randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { maxCloudTaskEvidenceBytes } from '../src/latex/cloudTaskEvidence.js';
import { mcpEvidenceProposalId, normalizeMcpEvidenceProposal } from '../src/latex/mcpEvidenceProposal.js';
import { gitHubRepositorySource } from '../src/latex/repositoryEvidence.js';
import { accountProjectMemberId } from './latex-account-sessions.mjs';

export const cloudEvidenceProposalSchema = `
  CREATE TABLE IF NOT EXISTS latex_cloud_evidence_proposals (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    snapshot_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'declined', 'revoked')),
    receipt TEXT NOT NULL,
    payload TEXT,
    decision TEXT,
    withdrawal TEXT,
    byte_length INTEGER NOT NULL CHECK (byte_length > 0),
    PRIMARY KEY (project_id, task_id, id),
    UNIQUE (project_id, task_id, operation_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE,
    CHECK ((state IN ('pending', 'approved')) = (payload IS NOT NULL)),
    CHECK (payload IS NULL OR length(CAST(payload AS BLOB)) <= ${maxCloudTaskEvidenceBytes})
  );
  CREATE INDEX IF NOT EXISTS latex_cloud_evidence_proposals_owner ON latex_cloud_evidence_proposals(owner_id);
`;

const digest = input => createHash('sha256').update(input).digest('hex');
const decisions = { approve: 'approved', decline: 'declined', revoke: 'revoked' };
const displayNameLimit = 120;
const reasonLimit = 300;

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

function boundedLabel(value, limit) {
  return typeof value === 'string' && value.length <= limit && value.isWellFormed() && Boolean(value.trim()) &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value);
}

function verifiedActor(projectId, accountId, role, displayName) {
  return { id: accountProjectMemberId(projectId, accountId), role, displayName: boundedLabel(displayName, displayNameLimit) ? displayName : null };
}

function validId(value) {
  return typeof value === 'string' && value.length === 36 && mcpEvidenceProposalId.test(value);
}

function parseReview(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['decision', 'expectedRevision', 'reason'].includes(key))) fail('cloud-evidence-input');
  const { decision, expectedRevision, reason } = input;
  const needsRevision = decision === 'approve' || expectedRevision !== undefined;
  if (typeof decision !== 'string' || !Object.hasOwn(decisions, decision) ||
      (needsRevision && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) ||
      (reason !== undefined && !boundedLabel(reason, reasonLimit))) fail('cloud-evidence-input');
  return { decision, expectedRevision, ...(reason !== undefined && { reason: reason.trim() }) };
}

function decisionRecord(decision, actor, reason, time) {
  return JSON.stringify({ decision, actor, ...(reason && { reason }), decidedAt: new Date(time).toISOString() });
}

// boundedLabel excludes controls and lone surrogates. Each UTF-16 unit therefore costs at most
// three UTF-8 bytes in JSON (even escaped quotes and backslashes cost only two). Include the
// longer editor role and a signed six-digit ISO year when measuring the actual receipt format.
function maximumDecisionBytes(decision) {
  const actor = verifiedActor('', '', 'editor', '名'.repeat(displayNameLimit));
  return Buffer.byteLength(decisionRecord(decision, actor, '理'.repeat(reasonLimit), Date.UTC(10000, 0, 1)));
}
const pendingDecisionBytes = Math.max(maximumDecisionBytes('approve'), maximumDecisionBytes('decline'));
const withdrawalBytes = maximumDecisionBytes('revoke');

function proposalBytes(receipt, payload, decision, withdrawal) {
  const reviewed = decision ? Buffer.byteLength(decision) : pendingDecisionBytes;
  // Withdrawal atomically replaces the evidence payload, so the two never need space together.
  const remaining = payload === null ? Buffer.byteLength(withdrawal ?? '') : Math.max(Buffer.byteLength(payload), withdrawalBytes);
  return Buffer.byteLength(receipt) + reviewed + remaining + 256;
}

function visibleReceipt(row) {
  return { ...JSON.parse(row.receipt), state: row.state, ...(row.decision && { decision: JSON.parse(row.decision) }),
    ...(row.withdrawal && { withdrawal: JSON.parse(row.withdrawal) }) };
}

function visibleRecord(row) {
  if (!row?.payload) fail('cloud-evidence-missing');
  const record = { ...visibleReceipt(row), ...JSON.parse(row.payload) };
  const repositorySource = record.kind === 'link' && gitHubRepositorySource(record.data?.url);
  return repositorySource ? { ...record, repositorySource } : record;
}

function savedAnchor(head, resolveThread) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, head.payload);
    const { path, source, from, to } = resolveThread(doc);
    if (!/\.(?:tex|bib)$/iu.test(path) || typeof source !== 'string' || from < 0 || to > source.length || from >= to) {
      fail('cloud-evidence-source-changed');
    }
    return { path, from, to, fileDigest: digest(source) };
  } finally { doc.destroy(); }
}

export function prepareCloudEvidenceProposals(db, {
  transaction, authorTask, access, getTask, readTask, snapshotWithBytes, sourceFormat, resolveThread, checkQuota, now, requireReviewWrite,
}) {
  const list = db.prepare(`SELECT state, receipt, payload, decision, withdrawal FROM latex_cloud_evidence_proposals
    WHERE project_id = ? AND task_id = ? AND (state = 'approved' OR (? = 1 AND state = 'pending')) ORDER BY rowid`);
  const found = db.prepare(`SELECT state, receipt, payload, decision, withdrawal, snapshot_id FROM latex_cloud_evidence_proposals
    WHERE project_id = ? AND task_id = ? AND id = ?`);
  const replay = db.prepare(`SELECT state, receipt, decision, withdrawal, digest FROM latex_cloud_evidence_proposals
    WHERE project_id = ? AND task_id = ? AND operation_id = ?`);
  const insert = db.prepare(`INSERT INTO latex_cloud_evidence_proposals
    (project_id, task_id, id, owner_id, operation_id, digest, snapshot_id, state, receipt, payload, byte_length)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`);
  const review = db.prepare(`UPDATE latex_cloud_evidence_proposals SET state = ?, payload = ?, decision = ?, withdrawal = ?,
    byte_length = ?
    WHERE project_id = ? AND task_id = ? AND id = ?`);

  function task(projectId, taskId) {
    const row = getTask(projectId, taskId);
    if (!row) fail('ai-task-missing');
    return row;
  }

  function titleOnly(row) {
    return { ...visibleReceipt(row), title: JSON.parse(row.payload).title };
  }

  function attachments(projectId, taskId, pending = false) {
    return list.all(projectId, taskId, Number(pending)).map(titleOnly);
  }

  return {
    approvedMcpEvidenceProposals(projectId, taskId) {
      return attachments(projectId, taskId);
    },
    readMcpEvidenceProposal(projectId, taskId, attachmentId) {
      const row = validId(attachmentId) && found.get(projectId, taskId, attachmentId);
      if (row?.state !== 'approved') fail('cloud-evidence-missing');
      return visibleRecord(row);
    },

    // The connection must establish a dedicated grant before entering this write transaction.
    submitMcpEvidenceProposal(context, input, writer) {
      if (!db.isTransaction) throw new TypeError('MCP evidence proposals require the authorization write transaction.');
      const { accountId, projectId, role, wholeProject, allowEvidenceProposals } = context;
      if (wholeProject !== true || allowEvidenceProposals !== true || !writer || !validId(writer.grantId) ||
          !['oauth', 'personal'].includes(writer.kind) || !boundedLabel(writer.name, 120)) fail('access-denied');
      const { taskId, threadId, expectedRevision: revision, operationId, title, why, kind, data, origin } = normalizeMcpEvidenceProposal(input);
      const { project, row } = authorTask({ accountId }, projectId, taskId);
      const liveRole = project.owner_id === accountId ? 'owner' : project.role;
      if (role !== liveRole || row.canceled_at) fail('access-denied');
      if (!readTask(row).threadIds.includes(threadId)) fail('review-thread-not-authorized');

      const fingerprint = digest(JSON.stringify([accountId, writer.kind, writer.grantId, threadId, revision, title, why, kind, data, origin ?? null]));
      const previous = replay.get(projectId, taskId, operationId);
      if (previous) {
        if (previous.digest !== fingerprint) fail('operation-conflict');
        return { receipt: visibleReceipt(previous) };
      }
      requireReviewWrite(project.owner_id, projectId);
      if (project.revision !== revision) fail('revision-conflict', { currentRevision: project.revision });
      const head = snapshotWithBytes.get(projectId, project.head_snapshot_id);
      if (head?.format !== sourceFormat || head.revision !== revision) fail('review-source-unavailable');
      const anchor = savedAnchor(head, doc => resolveThread(doc, projectId, threadId));
      const payload = JSON.stringify({ title, why, data, anchor, ...(origin && { reportedOrigin: origin }) });
      if (Buffer.byteLength(payload) > maxCloudTaskEvidenceBytes) fail('cloud-evidence-size');

      const id = randomUUID();
      const receipt = JSON.stringify({ id, projectId, taskId, threadId, revision, kind, verification: 'unverified',
        submittedAt: new Date(now()).toISOString(), submittedBy: verifiedActor(projectId, accountId, liveRole, writer.displayName),
        mcpClient: { kind: writer.kind, name: writer.name } });
      const bytes = proposalBytes(receipt, payload);
      checkQuota(projectId, taskId, project.owner_id, bytes);
      insert.run(projectId, taskId, id, project.owner_id, operationId, fingerprint, head.id, receipt, payload, bytes);
      return { receipt: visibleReceipt({ state: 'pending', receipt }), changed: true };
    },

    readCloudEvidenceProposals(principal, projectId, taskId, attachmentId) {
      return transaction('BEGIN', () => {
        const { accountId } = principal;
        const project = access(accountId, projectId);
        const row = task(projectId, taskId);
        const mayReview = project.owner_id === accountId || (project.role === 'editor' && row.actor_id === accountId);
        if (attachmentId === undefined) return { projectId, taskId, currentRevision: project.revision,
          mayReview, attachments: attachments(projectId, taskId, mayReview) };
        const proposal = validId(attachmentId) && found.get(projectId, taskId, attachmentId);
        if (proposal?.state === 'pending' && !mayReview) fail('cloud-evidence-missing');
        return visibleRecord(proposal);
      });
    },

    reviewCloudEvidenceProposal(principal, projectId, taskId, attachmentId, input, displayName) {
      if (!validId(attachmentId)) fail('cloud-evidence-input');
      const { decision, expectedRevision, reason } = parseReview(input);
      return transaction('BEGIN IMMEDIATE', () => {
        const { accountId } = principal;
        const { project, row: taskRow } = authorTask(principal, projectId, taskId);
        const row = found.get(projectId, taskId, attachmentId);
        if (!row) fail('cloud-evidence-missing');
        const resultState = decisions[decision];
        const previous = visibleReceipt(row);
        const actor = verifiedActor(projectId, accountId, project.owner_id === accountId ? 'owner' : project.role, displayName);
        if (row.state === resultState) {
          const decisionReceipt = decision === 'revoke' ? previous.withdrawal : previous.decision;
          if (decisionReceipt?.actor.id !== actor.id || decisionReceipt.reason !== reason) fail('operation-conflict');
          if (decision === 'approve' && previous.revision !== expectedRevision) fail('revision-conflict', { currentRevision: project.revision });
          return { receipt: previous };
        }
        if (row.state !== 'pending' && !(row.state === 'approved' && decision === 'revoke')) fail('ai-task-state-conflict');
        if (decision === 'approve') {
          requireReviewWrite(project.owner_id, projectId);
          if (taskRow.canceled_at || !readTask(taskRow).threadIds.includes(previous.threadId)) fail('ai-task-state-conflict');
          if (project.revision !== expectedRevision || previous.revision !== expectedRevision || project.head_snapshot_id !== row.snapshot_id) {
            fail('revision-conflict', { currentRevision: project.revision });
          }
        }
        const recorded = decisionRecord(decision, actor, reason, now());
        const humanDecision = decision === 'revoke' ? row.decision : recorded;
        const withdrawal = decision === 'revoke' ? recorded : null;
        const payload = decision === 'approve' ? row.payload : null;
        const bytes = proposalBytes(row.receipt, payload, humanDecision, withdrawal);
        review.run(resultState, payload, humanDecision, withdrawal, bytes, projectId, taskId, attachmentId);
        return { receipt: visibleReceipt({ ...row, state: resultState, decision: humanDecision, withdrawal }), changed: true };
      });
    },
  };
}
