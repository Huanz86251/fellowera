import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { matchesCloudTaskEvidenceAnchor, normalizeCloudTaskEvidence } from '../src/latex/cloudTaskEvidence.js';
import { textByteLimit, textFile } from '../src/latex/project.js';
import { accountProjectMemberId } from './latex-account-sessions.mjs';
import { cloudFileEvidenceSchema, prepareCloudFileEvidence } from './latex-cloud-file-evidence.mjs';
import { cloudWorksheetEvidenceSchema, prepareCloudWorksheetEvidence } from './latex-cloud-worksheet-evidence.mjs';
import { cloudPdfExcerptEvidenceSchema, prepareCloudPdfExcerptEvidence } from './latex-cloud-pdf-excerpt-evidence.mjs';
import { cloudEvidenceProposalSchema, prepareCloudEvidenceProposals } from './latex-cloud-evidence-proposals.mjs';

const maxTaskEvidence = 8;
export const maxOwnerEvidenceBytes = 512_000;
const maxServiceEvidenceBytes = 12_000_000;

export const cloudEvidenceTables = Object.freeze(['latex_cloud_task_evidence', 'latex_cloud_evidence_proposals',
  'latex_cloud_file_evidence', 'latex_cloud_image_evidence', 'latex_cloud_worksheet_evidence', 'latex_cloud_pdf_excerpt_evidence']);

export function evidenceUsageSql(scope) {
  const where = scope === 'owner' ? ' WHERE owner_id = $owner' : scope === 'project' ? ' WHERE project_id = $project' : '';
  const totals = cloudEvidenceTables.map(table => `(SELECT coalesce(sum(byte_length), 0) FROM ${table}${where})`);
  return 'SELECT ' + totals.join(' + ') + ' AS bytes';
}

export const cloudTaskEvidenceSchema = `
  CREATE TABLE IF NOT EXISTS latex_cloud_task_evidence (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    owner_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    revoked_at TEXT,
    payload TEXT,
    byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
    receipt TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, id),
    UNIQUE (project_id, task_id, actor_id, operation_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id)
  );
  CREATE INDEX IF NOT EXISTS latex_cloud_evidence_owner ON latex_cloud_task_evidence(owner_id);
  ${cloudEvidenceProposalSchema}
  ${cloudFileEvidenceSchema}
  ${cloudWorksheetEvidenceSchema}
  ${cloudPdfExcerptEvidenceSchema}
`;

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

const hash = (value) => createHash('sha256').update(value).digest('hex');
const positive = (value) => Number.isSafeInteger(value) && value > 0;

function withSavedDocument(saved, read) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, saved.payload);
    return read(doc);
  } finally { doc.destroy(); }
}

function sameAnchor(anchor, expected) {
  return anchor && anchor.path === expected.path && anchor.from === expected.from && anchor.to === expected.to &&
    anchor.fileDigest === expected.fileDigest;
}

function parseShare(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 4 ||
      input.type !== 'share' || !positive(input.threadId) || !positive(input.revision)) fail('cloud-evidence-input');
  try {
    return { type: 'share', threadId: input.threadId, revision: input.revision, evidence: normalizeCloudTaskEvidence(input.evidence) };
  } catch (error) {
    fail(error.code === 'cloud-evidence-size' ? error.code : 'cloud-evidence-input');
  }
}

export function prepareCloudTaskEvidence(db, {
  transaction, access, editingAccess, ownerAccess, memberProjectFor, snapshotWithBytes, getTask, readTask, claimedGrant, fileVisibility,
  visibleSavedFileVisibility = () => undefined, permittedMcpTask = () => true, resolveChartThread, resolveProposalThread, sourceFormat, now, requireReviewWrite,
}) {
  const records = db.prepare(`SELECT receipt FROM latex_cloud_task_evidence
    WHERE project_id = ? AND task_id = ? AND revoked_at IS NULL ORDER BY id`);
  const sharedIds = db.prepare(`SELECT id FROM latex_cloud_task_evidence
    WHERE project_id = ? AND task_id = ? AND revoked_at IS NULL ORDER BY id`);
  const record = db.prepare(`SELECT receipt, payload FROM latex_cloud_task_evidence
    WHERE project_id = ? AND task_id = ? AND id = ? AND revoked_at IS NULL`);
  const replay = db.prepare(`SELECT digest, receipt FROM latex_cloud_task_evidence
    WHERE project_id = ? AND task_id = ? AND actor_id = ? AND operation_id = ?`);
  const quota = db.prepare(`SELECT coalesce(max(id), 0) AS last, count(payload) +
    (SELECT count(payload) FROM latex_cloud_evidence_proposals WHERE project_id = $project AND task_id = $task) +
    (SELECT count(content) FROM latex_cloud_file_evidence WHERE project_id = $project AND task_id = $task) +
    (SELECT count(content) FROM latex_cloud_image_evidence WHERE project_id = $project AND task_id = $task) +
    (SELECT count(payload) FROM latex_cloud_worksheet_evidence WHERE project_id = $project AND task_id = $task) +
    (SELECT count(payload) FROM latex_cloud_pdf_excerpt_evidence WHERE project_id = $project AND task_id = $task) AS active
    FROM latex_cloud_task_evidence WHERE project_id = $project AND task_id = $task`);
  const bytesByOwner = db.prepare(evidenceUsageSql('owner'));
  const bytesAcrossService = db.prepare(evidenceUsageSql('service'));
  const insert = db.prepare(`INSERT INTO latex_cloud_task_evidence
    (project_id, task_id, id, thread_id, owner_id, actor_id, operation_id, digest, payload, byte_length, receipt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const revoke = db.prepare(`UPDATE latex_cloud_task_evidence SET revoked_at = ?, payload = NULL,
    byte_length = length(CAST(receipt AS BLOB)) + 256
    WHERE project_id = ? AND task_id = ? AND id = ? AND revoked_at IS NULL`);

  function memberTask(projectId, taskId) {
    const row = getTask(projectId, taskId);
    if (!row) fail('ai-task-missing');
    return row;
  }

  function manager(principal, projectId, taskId) {
    const { accountId } = principal;
    const project = editingAccess(accountId, projectId);
    const row = memberTask(projectId, taskId);
    if (project.owner_id !== accountId && row.actor_id !== accountId) fail('cloud-evidence-access');
    return { project, row };
  }

  function requireShareThread(row, threadId) {
    if (row.canceled_at) fail('ai-task-state-conflict');
    if (!readTask(row).threadIds.includes(threadId)) fail('review-thread-missing');
  }

  function currentSavedSource(projectId, project) {
    const saved = snapshotWithBytes.get(projectId, project.head_snapshot_id);
    return saved?.format === sourceFormat && saved.revision === project.revision ? saved : null;
  }

  function requiredSavedSource(projectId, project, revision) {
    if (project.revision !== revision) fail('revision-conflict', { currentRevision: project.revision });
    const saved = currentSavedSource(projectId, project);
    if (!saved) fail('review-source-unavailable');
    return saved;
  }

  function savedChartAnchor(doc, scope) {
    const range = resolveChartThread(doc, scope);
    if (!range || !textFile(range.path) || range.from < 0 || range.to <= range.from || range.to > textByteLimit) return null;
    const { path, from, to, source } = range;
    const fileDigest = hash(source);
    const anchor = { path, from, to, fileDigest };
    return matchesCloudTaskEvidenceAnchor(anchor, source, fileDigest) ? anchor : null;
  }

  function checkQuota(projectId, taskId, ownerId, bytes, state = quota.get({ $project: projectId, $task: taskId })) {
    if (state.active >= maxTaskEvidence || bytesByOwner.get({ $owner: ownerId }).bytes + bytes > maxOwnerEvidenceBytes ||
        bytesAcrossService.get().bytes + bytes > maxServiceEvidenceBytes) fail('cloud-evidence-limit');
  }

  function list(projectId, taskId) {
    return { projectId, taskId, evidence: records.all(projectId, taskId).map(({ receipt }) => JSON.parse(receipt)) };
  }

  function byId(projectId, taskId, id) {
    const found = record.get(projectId, taskId, id);
    if (!found) fail('cloud-evidence-missing');
    return { ...JSON.parse(found.receipt), evidence: JSON.parse(found.payload) };
  }

  function read(projectId, taskId, id) {
    return id === undefined ? list(projectId, taskId) : byId(projectId, taskId, id);
  }

  const { approvedMcpEvidenceProposals, readMcpEvidenceProposal, submitMcpEvidenceProposal, ...proposalActions } = prepareCloudEvidenceProposals(db, {
    transaction, authorTask: manager, access, getTask, readTask, snapshotWithBytes, sourceFormat, resolveThread: resolveProposalThread, checkQuota, now, requireReviewWrite,
  });
  const { listFileEvidence, readFileEvidence, ...fileActions } = prepareCloudFileEvidence(db, {
    transaction, authorTask: manager, snapshotWithBytes, readTask, sourceFormat, checkQuota, now, requireReviewWrite,
  });
  const excerptDependencies = {
    transaction, ownerAccess, memberProjectFor, getTask, readTask, snapshotWithBytes, sourceFormat,
    fileVisibility, visibleSavedFileVisibility, checkQuota, now, requireReviewWrite,
  };
  const { listMcpWorksheetEvidence, readMcpWorksheetEvidence, ...worksheetActions } = prepareCloudWorksheetEvidence(db, excerptDependencies);
  const { listMcpPdfExcerptEvidence, readMcpPdfExcerptEvidence, ...pdfExcerptActions } = prepareCloudPdfExcerptEvidence(db, excerptDependencies);

  function savedAttachments(projectId, taskId, visibility) {
    return [...listFileEvidence(projectId, taskId, visibility), ...listMcpWorksheetEvidence(projectId, taskId, visibility),
      ...listMcpPdfExcerptEvidence(projectId, taskId, visibility)];
  }

  function readSavedAttachment(projectId, taskId, attachmentId, visibility) {
    return readFileEvidence(projectId, taskId, attachmentId, visibility) ?? readMcpWorksheetEvidence(projectId, taskId, attachmentId, visibility) ??
      readMcpPdfExcerptEvidence(projectId, taskId, attachmentId, visibility);
  }

  return {
    ...proposalActions,
    ...fileActions,
    ...worksheetActions,
    ...pdfExcerptActions,
    sharedEvidenceIds(projectId, taskId) {
      return sharedIds.all(projectId, taskId).map(({ id }) => id);
    },
    readCloudTaskChartAnchor(principal, projectId, taskId, { threadId, revision }) {
      if (!positive(threadId) || !positive(revision)) fail('cloud-evidence-input');
      return transaction('BEGIN', () => {
        const { project, row } = manager(principal, projectId, taskId);
        requireShareThread(row, threadId);
        const saved = requiredSavedSource(projectId, project, revision);
        const scope = { projectId, taskId, threadId, revision };
        const anchor = withSavedDocument(saved, doc => savedChartAnchor(doc, scope));
        if (!anchor) fail('cloud-evidence-source-changed');
        return { ...scope, anchor };
      });
    },
    readCloudTaskEvidence(principal, projectId, taskId, id) {
      return transaction('BEGIN', () => {
        const project = access(principal.accountId, projectId);
        const task = memberTask(projectId, taskId);
        const result = read(projectId, taskId, id);
        const { kind, revision, threadId } = result;
        if (kind !== 'chart' || revision !== project.revision || !readTask(task).threadIds.includes(threadId)) return result;
        const saved = currentSavedSource(projectId, project);
        if (saved && withSavedDocument(saved, doc => sameAnchor(
          savedChartAnchor(doc, { projectId, taskId, threadId, revision }), result.evidence.anchor,
        ))) return { ...result, chartAnchorVerified: true };
        return result;
      });
    },
    readMcpConnectionEvidence({ projectId, taskIds, wholeProject }, { taskId, evidenceId, attachmentId }) {
      if (!db.isTransaction) throw new TypeError('MCP evidence reads require the authorization transaction.');
      if (wholeProject !== true && !taskIds?.includes(taskId)) fail('access-denied');
      const task = getTask(projectId, taskId);
      if (!task || task.canceled_at || !permittedMcpTask(projectId, taskId)) fail('access-denied');
      // Only a directly shared saved attachment has a verifiable file identity.
      const visibility = visibleSavedFileVisibility(projectId);
      if (visibility) {
        if (evidenceId !== undefined) fail('cloud-evidence-missing');
        if (attachmentId !== undefined) {
          if (wholeProject !== true) fail('access-denied');
          const attachment = readSavedAttachment(projectId, taskId, attachmentId, visibility);
          if (!attachment) fail('cloud-evidence-missing');
          return attachment;
        }
        const attachments = wholeProject === true ? savedAttachments(projectId, taskId, visibility) : [];
        return { projectId, taskId, evidence: [], withheld: true, ...(attachments.length && { attachments }) };
      }
      if (attachmentId !== undefined) {
        if (wholeProject !== true || evidenceId !== undefined) fail('access-denied');
        return readSavedAttachment(projectId, taskId, attachmentId) ?? readMcpEvidenceProposal(projectId, taskId, attachmentId);
      }
      const result = read(projectId, taskId, evidenceId);
      if (wholeProject !== true || evidenceId !== undefined) return result;
      const attachments = [...approvedMcpEvidenceProposals(projectId, taskId), ...savedAttachments(projectId, taskId)];
      return attachments.length ? { ...result, attachments } : result;
    },
    submitMcpEvidenceProposal(context, input, writer) {
      if (!permittedMcpTask(context.projectId, input.taskId)) fail('access-denied');
      return submitMcpEvidenceProposal(context, input, writer);
    },
    listHostTaskEvidence(audience, credential) {
      return transaction('BEGIN', () => {
        const { project_id, task_id, mcpFileRestricted } = claimedGrant(audience, credential);
        return mcpFileRestricted ? { projectId: project_id, taskId: task_id, evidence: [], withheld: true } : list(project_id, task_id);
      });
    },
    readHostTaskEvidence(audience, credential, id) {
      return transaction('BEGIN', () => {
        const { project_id, task_id, mcpFileRestricted } = claimedGrant(audience, credential);
        if (mcpFileRestricted) fail('cloud-evidence-missing');
        return byId(project_id, task_id, id);
      });
    },
    shareCloudTaskEvidence(principal, projectId, taskId, operationId, input, displayName) {
      const { threadId, revision, evidence } = parseShare(input);
      const payload = JSON.stringify(evidence);
      const digest = hash(JSON.stringify({ threadId, revision, evidence }));
      const { accountId } = principal;
      return transaction('BEGIN IMMEDIATE', () => {
        const { project, row } = manager(principal, projectId, taskId);
        requireShareThread(row, threadId);
        const previous = replay.get(projectId, taskId, accountId, operationId);
        if (previous) {
          if (previous.digest !== digest) fail('operation-conflict');
          return { receipt: JSON.parse(previous.receipt) };
        }
        requireReviewWrite(project.owner_id, projectId);
        const saved = requiredSavedSource(projectId, project, revision);
        withSavedDocument(saved, doc => {
          if (evidence.source.kind === 'chart') {
            const anchor = savedChartAnchor(doc, { projectId, taskId, threadId, revision });
            if (!sameAnchor(anchor, evidence.anchor)) fail('cloud-evidence-source-changed');
            return;
          }
          const file = projectFiles(doc).get(evidence.anchor.path);
          const text = file instanceof Y.Text ? file.toString() : undefined;
          if (text === undefined || !matchesCloudTaskEvidenceAnchor(evidence.anchor, text, hash(text))) {
            fail('cloud-evidence-source-changed');
          }
        });
        const state = quota.get({ $project: projectId, $task: taskId });
        const id = state.last + 1;
        const receipt = { id, projectId, taskId, threadId, revision, label: evidence.label, kind: evidence.source.kind,
          sharedAt: new Date(now()).toISOString(),
          actor: { id: accountProjectMemberId(projectId, accountId), role: project.owner_id === accountId ? 'owner' : project.role, displayName } };
        const receiptJson = JSON.stringify(receipt);
        const bytes = Buffer.byteLength(payload) + Buffer.byteLength(receiptJson) + 256;
        checkQuota(projectId, taskId, project.owner_id, bytes, state);
        insert.run(projectId, taskId, id, threadId, project.owner_id, accountId, operationId, digest, payload, bytes, receiptJson);
        return { receipt, changed: true };
      });
    },
    revokeCloudTaskEvidence(principal, projectId, taskId, id) {
      return transaction('BEGIN IMMEDIATE', () => {
        manager(principal, projectId, taskId);
        return revoke.run(new Date(now()).toISOString(), projectId, taskId, id).changes > 0;
      });
    },
  };
}
