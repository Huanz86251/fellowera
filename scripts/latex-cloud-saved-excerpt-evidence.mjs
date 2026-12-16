import { createHash, randomUUID } from 'node:crypto';
import { accountProjectMemberId } from './latex-account-sessions.mjs';
import { readSavedExcerptIdentities, readSavedExcerptSource } from './latex-cloud-file-evidence.mjs';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/u;
const snapshotPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const positive = value => Number.isSafeInteger(value) && value > 0;

export function cloudSavedExcerptEvidenceSchema(table, maxProjectionBytes) {
  return `
  CREATE TABLE IF NOT EXISTS ${table} (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    source_identity TEXT NOT NULL,
    receipt TEXT NOT NULL,
    payload TEXT,
    revoked_at TEXT,
    byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
    PRIMARY KEY (project_id, task_id, id),
    UNIQUE (project_id, task_id, actor_id, operation_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE,
    CHECK ((payload IS NULL) = (revoked_at IS NOT NULL)),
    CHECK (payload IS NULL OR (json_valid(payload) AND length(CAST(payload AS BLOB)) <= ${maxProjectionBytes}))
  );
  CREATE INDEX IF NOT EXISTS ${table}_owner ON ${table}(owner_id);
`;
}

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

export function savedExcerptSelection(input, confirm, validPath, details) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('cloud-evidence-input');
  const { threadId, snapshotId, revision, epoch, path, sha256: sourceHash, projectionSha256 } = input;
  const fields = details(input, confirm);
  if (Object.keys(input).length !== (confirm ? 7 : 5) + Object.keys(fields).length || !positive(threadId) || !positive(revision) ||
      !Number.isSafeInteger(epoch) || epoch < 0 || typeof snapshotId !== 'string' || !snapshotPattern.test(snapshotId) ||
      !validPath(path)) fail('cloud-evidence-input');
  if (confirm && (typeof sourceHash !== 'string' || !digestPattern.test(sourceHash) ||
      typeof projectionSha256 !== 'string' || !digestPattern.test(projectionSha256))) fail('cloud-evidence-input');
  return { threadId, snapshotId, revision, epoch, path, ...fields,
    ...(confirm && { sha256: sourceHash, projectionSha256 }) };
}

const projectionDigest = (projectId, taskId, payload) => sha256(JSON.stringify([projectId, taskId, payload]));

export function prepareCloudSavedExcerptEvidence(db, {
  transaction, ownerAccess, memberProjectFor, getTask, readTask, snapshotWithBytes, sourceFormat,
  fileVisibility, visibleSavedFileVisibility, checkQuota, now, requireReviewWrite,
}, { table, sourceKind, maxProjectionBytes, selection, projectExcerpt, receiptFields, projectedField, teamAudience }) {
  const rows = db.prepare(`SELECT receipt, source_identity FROM ${table}
    WHERE project_id = ? AND task_id = ? AND payload IS NOT NULL ORDER BY rowid`);
  const ownerRows = teamAudience && db.prepare(`SELECT receipt, json_extract(payload, '$.audience') AS audience FROM ${table}
    WHERE project_id = ? AND task_id = ? AND payload IS NOT NULL ORDER BY rowid`);
  const teamRows = teamAudience && db.prepare(`SELECT receipt, source_identity, payload FROM ${table}
    WHERE project_id = ? AND task_id = ? AND payload IS NOT NULL AND json_extract(payload, '$.audience') = ? ORDER BY rowid`);
  const byId = db.prepare(`SELECT receipt, source_identity, payload, revoked_at FROM ${table}
    WHERE project_id = ? AND task_id = ? AND id = ?`);
  const byOperation = db.prepare(`SELECT receipt, digest, revoked_at FROM ${table}
    WHERE project_id = ? AND task_id = ? AND actor_id = ? AND operation_id = ?`);
  const insert = db.prepare(`INSERT INTO ${table}
    (project_id, task_id, id, owner_id, actor_id, operation_id, digest, source_identity, receipt, payload, byte_length)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const revoke = db.prepare(`UPDATE ${table} SET revoked_at = ?, payload = NULL,
    byte_length = length(CAST(receipt AS BLOB)) + 256
    WHERE project_id = ? AND task_id = ? AND id = ? AND payload IS NOT NULL`);
  const head = db.prepare('SELECT revision, head_snapshot_id FROM latex_projects WHERE id = ?');
  const headMeta = db.prepare(`SELECT id AS snapshotId, revision FROM latex_snapshots
    WHERE project_id = ? AND id = ? AND revision = ? AND format = ? AND payload IS NOT NULL`);

  function authorized(principal, projectId, taskId, threadId) {
    const project = ownerAccess(principal.accountId, projectId);
    const task = getTask(projectId, taskId);
    if (!task) fail('ai-task-missing');
    if (threadId !== undefined) {
      if (task.canceled_at) fail('ai-task-state-conflict');
      if (!readTask(task).threadIds.includes(threadId)) fail('review-thread-missing');
    }
    return { project, task };
  }

  function savedHead(projectId, project) {
    const saved = snapshotWithBytes.get(projectId, project.head_snapshot_id);
    return saved?.format === sourceFormat && saved.revision === project.revision && saved.payload ? saved : null;
  }

  function admit(principal, projectId, taskId, input) {
    const { project } = authorized(principal, projectId, taskId, input.threadId);
    if (project.revision !== input.revision || project.head_snapshot_id !== input.snapshotId) {
      fail('revision-conflict', { currentRevision: project.revision });
    }
    const policy = fileVisibility(projectId);
    if ((policy?.epoch ?? 0) !== input.epoch) fail('mcp-file-visibility-conflict');
    if (policy && !policy.sources.has(input.path)) fail('cloud-evidence-missing');
    const saved = savedHead(projectId, project);
    if (!saved) fail('review-source-unavailable');
    const source = readSavedExcerptSource(saved, input.path, sourceKind);
    if (policy && policy.sources.get(input.path) !== source.identity) fail('cloud-evidence-missing');
    if (input.sha256 !== undefined && source.evidenceHash !== input.sha256) fail('cloud-evidence-source-changed');
    return source;
  }

  async function prepare(input, source) {
    const { threadId, revision, snapshotId, epoch, path, audience } = input;
    const { sha256, ...fields } = await projectExcerpt(source.content, input);
    if (sha256 !== source.evidenceHash) fail('cloud-evidence-source-changed');
    return { threadId, revision, snapshotId, epoch, path, sha256, ...fields, ...(audience && { audience }) };
  }

  function reaffirm(principal, refreshPrincipal, projectId, taskId, input, original) {
    const current = refreshPrincipal();
    if (!current || current.accountId !== principal.accountId) fail('review-session-changed');
    const source = admit(current, projectId, taskId, input);
    if (source.identity !== original.identity || source.evidenceHash !== original.evidenceHash) fail('cloud-evidence-source-changed');
  }

  function confirmedRows(projectId, records, visibility) {
    const receipts = records.map(row => ({ row, receipt: JSON.parse(row.receipt) }));
    if (!receipts.length) return [];
    let identities = visibility?.evidenceFiles;
    if (!identities) {
      const project = head.get(projectId);
      const saved = project && savedHead(projectId, project);
      if (!saved) return [];
      try { identities = readSavedExcerptIdentities(saved, receipts.map(({ receipt }) => receipt.path), sourceKind); }
      catch (error) { if (error.code === 'cloud-evidence-source-changed') return []; throw error; }
    }
    return receipts.filter(({ row, receipt }) => {
      const source = identities.get(receipt.path);
      return source?.identity === row.source_identity && source.evidenceHash === receipt.sha256;
    });
  }

  function confirmedProjection(projectId, taskId, { row, receipt }) {
    return projectionDigest(projectId, taskId, row.payload) === receipt.projectionSha256 ? JSON.parse(row.payload) : null;
  }

  function readProjection(projectId, taskId, id, visibility) {
    const row = byId.get(projectId, taskId, id);
    if (!row) return undefined;
    if (!row.payload) fail('cloud-evidence-missing');
    const [visible] = confirmedRows(projectId, [row], visibility);
    const projection = visible && confirmedProjection(projectId, taskId, visible);
    if (!projection) fail('cloud-evidence-missing');
    return { ...visible.receipt, [projectedField]: projection[projectedField] };
  }

  function ownerReceipt(receipt, audience) {
    return audience && audience === teamAudience ? { ...receipt, audience } : receipt;
  }

  function readForTeam(principal, projectId, taskId, id) {
    return transaction('BEGIN', () => {
      const project = memberProjectFor(principal.accountId, projectId);
      if (!['owner', 'editor'].includes(project?.role)) fail('access-denied');
      const task = getTask(projectId, taskId);
      if (!task || task.canceled_at) fail('ai-task-missing');
      const { threadIds } = readTask(task);
      const records = id === undefined ? teamRows.all(projectId, taskId, teamAudience) :
        [byId.get(projectId, taskId, id)].filter(row => row?.payload);
      const visible = confirmedRows(projectId, records, visibleSavedFileVisibility(projectId));
      const allowed = visible.flatMap(entry => {
        const { receipt } = entry;
        if (receipt.projectId !== projectId || receipt.taskId !== taskId ||
            id !== undefined && receipt.id !== id || !threadIds.includes(receipt.threadId)) return [];
        const projection = confirmedProjection(projectId, taskId, entry);
        if (projection?.audience !== teamAudience || projection.threadId !== receipt.threadId || projection.revision !== receipt.revision ||
            projection.path !== receipt.path || projection.sha256 !== receipt.sha256 || typeof projection.snapshotId !== 'string' ||
            !snapshotPattern.test(projection.snapshotId) || !Object.hasOwn(projection, projectedField)) return [];
        return [{ receipt: { ...receipt, audience: projection.audience, snapshotId: projection.snapshotId },
          [projectedField]: projection[projectedField] }];
      });
      if (id === undefined) return { attachments: allowed.map(({ receipt }) => receipt) };
      if (!allowed.length) fail('cloud-evidence-missing');
      const saved = headMeta.get(projectId, project.head_snapshot_id, project.revision, sourceFormat);
      return { ...allowed[0], ...(saved && { savedHead: saved }) };
    });
  }

  return {
    list(principal, projectId, taskId) {
      return transaction('BEGIN', () => {
        const { project, task } = authorized(principal, projectId, taskId);
        const saved = !task.canceled_at && headMeta.get(projectId, project.head_snapshot_id, project.revision, sourceFormat);
        const attachments = (ownerRows || rows).all(projectId, taskId).map(({ receipt, audience }) => ownerReceipt(JSON.parse(receipt), audience));
        return { projectId, taskId, attachments,
          ...(saved && { savedHead: saved }), epoch: fileVisibility(projectId)?.epoch ?? 0 };
      });
    },
    async preview(principal, projectId, taskId, action, refreshPrincipal) {
      const input = selection(action);
      const origin = transaction('BEGIN', () => admit(principal, projectId, taskId, input));
      const preview = await prepare(input, origin);
      return transaction('BEGIN', () => {
        reaffirm(principal, refreshPrincipal, projectId, taskId, input, origin);
        return Object.hasOwn(preview, projectedField) ? { ...preview, projectionSha256: projectionDigest(projectId, taskId, JSON.stringify(preview)) } : preview;
      });
    },
    async share(principal, projectId, taskId, operationId, action, displayName, refreshPrincipal) {
      const input = selection(action, true);
      const operation = [projectId, taskId, principal.accountId, operationId];
      const digest = sha256(JSON.stringify(input));
      const existing = () => {
        const previous = byOperation.get(...operation);
        if (!previous) return null;
        if (previous.digest !== digest) fail('operation-conflict');
        const receipt = { ...JSON.parse(previous.receipt), ...(previous.revoked_at && { revokedAt: previous.revoked_at }) };
        return { receipt: ownerReceipt(receipt, input.audience) };
      };
      const start = transaction('BEGIN', () => {
        authorized(principal, projectId, taskId, input.threadId);
        const previous = existing();
        if (previous) return previous;
        requireReviewWrite(principal.accountId, projectId);
        return { origin: admit(principal, projectId, taskId, input) };
      });
      if (start.receipt) return start;
      const preview = await prepare(input, start.origin);
      const payload = JSON.stringify(preview);
      if (Buffer.byteLength(payload) > maxProjectionBytes) fail('cloud-evidence-size');
      if (projectionDigest(projectId, taskId, payload) !== input.projectionSha256) fail('cloud-evidence-source-changed');
      return transaction('BEGIN IMMEDIATE', () => {
        reaffirm(principal, refreshPrincipal, projectId, taskId, input, start.origin);
        const previous = existing();
        if (previous) return previous;
        requireReviewWrite(principal.accountId, projectId);
        const id = randomUUID();
        const { path, revision, threadId, sha256 } = preview;
        const receipt = { id, projectId, taskId, path, revision, threadId, sha256, ...receiptFields(preview),
          projectionSha256: input.projectionSha256, sharedAt: new Date(now()).toISOString(),
          actor: { id: accountProjectMemberId(projectId, principal.accountId), role: 'owner', displayName } };
        const json = JSON.stringify(receipt);
        const bytes = Buffer.byteLength(json) + Buffer.byteLength(payload) + 256;
        checkQuota(projectId, taskId, principal.accountId, bytes);
        insert.run(projectId, taskId, id, principal.accountId, principal.accountId, operationId, digest, start.origin.identity, json, payload, bytes);
        return { receipt: ownerReceipt(receipt, preview.audience), changed: true };
      });
    },
    revokeEvidence(principal, projectId, taskId, id) {
      return transaction('BEGIN IMMEDIATE', () => {
        authorized(principal, projectId, taskId);
        const revokedAt = new Date(now()).toISOString();
        if (revoke.run(revokedAt, projectId, taskId, id).changes) return { id, revokedAt, changed: true };
        const row = byId.get(projectId, taskId, id);
        if (!row?.revoked_at) fail('cloud-evidence-missing');
        return { id, revokedAt: row.revoked_at };
      });
    },
    listForMcp(projectId, taskId, visibility) {
      return confirmedRows(projectId, rows.all(projectId, taskId), visibility).map(({ receipt }) => receipt);
    },
    readForOwner(principal, projectId, taskId, id) {
      return transaction('BEGIN', () => {
        authorized(principal, projectId, taskId);
        const detail = readProjection(projectId, taskId, id, visibleSavedFileVisibility(projectId));
        if (!detail) fail('cloud-evidence-missing');
        const { [projectedField]: projection, ...receipt } = detail;
        return { receipt, [projectedField]: projection };
      });
    },
    readForMcp: readProjection,
    ...(teamRows && { readForTeam }),
  };
}
