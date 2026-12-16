import { fileAssignment, fileMapType } from '../src/latex/projectFiles.js';
import { createHash, randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { projectMaps, projectPath } from '../src/latex/project.js';
import {
  isSavedImageEvidencePath, maxSavedImageEvidenceBytes, maxSavedImageEvidenceReasonLength, savedImageEvidenceMediaType,
} from '../src/latex/savedImageEvidence.js';
import { isSavedWorksheetEvidencePath, maxSavedWorksheetEvidenceBytes } from '../src/latex/savedWorksheetEvidence.js';
import { isSavedPdfEvidencePath, maxSavedPdfEvidenceBytes } from '../src/latex/savedPdfEvidence.js';
import { accountProjectMemberId } from './latex-account-sessions.mjs';
import { validateSavedImagePng } from './latex-saved-image-png.mjs';

const textTable = 'latex_cloud_file_evidence';
const imageTable = 'latex_cloud_image_evidence';
const identityTable = 'latex_cloud_file_evidence_source_identity';
const maxTextEvidenceBytes = 4096;

function evidenceTableSchema(table, maxBytes) {
  return `
  CREATE TABLE IF NOT EXISTS ${table} (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    snapshot_id TEXT NOT NULL,
    receipt TEXT NOT NULL,
    content BLOB,
    revoked_at TEXT,
    byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
    PRIMARY KEY (project_id, task_id, id),
    UNIQUE (project_id, task_id, actor_id, operation_id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE,
    CHECK ((content IS NULL) = (revoked_at IS NOT NULL)),
    CHECK (content IS NULL OR (typeof(content) = 'blob' AND length(content) BETWEEN 1 AND ${maxBytes}))
  );
  CREATE INDEX IF NOT EXISTS ${table}_owner ON ${table}(owner_id);
  `;
}

// Older runtimes treat every row in the text table as UTF-8.
export const cloudFileEvidenceSchema = evidenceTableSchema(textTable, maxTextEvidenceBytes) +
  evidenceTableSchema(imageTable, maxSavedImageEvidenceBytes) + `
  CREATE TABLE IF NOT EXISTS ${identityTable} (
    project_id TEXT NOT NULL,
    task_id INTEGER NOT NULL,
    id TEXT NOT NULL,
    identity TEXT NOT NULL,
    PRIMARY KEY (project_id, task_id, id),
    FOREIGN KEY (project_id, task_id) REFERENCES latex_ai_tasks(project_id, task_id) ON DELETE CASCADE
  );
`;

const hash = input => createHash('sha256').update(input).digest('hex');
const positive = value => Number.isSafeInteger(value) && value > 0;
const fields = ['threadId', 'revision', 'snapshotId', 'path', 'sha256'];
const imageFields = [...fields, 'mediaType', 'why'];

function fail(code, details) {
  throw Object.assign(new Error(code), { code }, details);
}

function isSavedTextPath(path) {
  if (typeof path !== 'string' || !path.isWellFormed() || path.trim() !== path || !/\.txt$/iu.test(path) ||
      /\p{Cf}|%[a-f0-9]{2}/iu.test(path)) return false;
  try { projectPath(path); return true; } catch { return false; }
}

function parseShare(input, image) {
  const expected = image ? imageFields : fields;
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== expected.length ||
      expected.some(field => !Object.hasOwn(input, field))) fail('cloud-evidence-input');
  const { threadId, revision, snapshotId, path, sha256, mediaType, why } = input;
  if (!positive(threadId) || !positive(revision) || typeof snapshotId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/u.test(snapshotId) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256) ||
      !(image ? isSavedImageEvidencePath(path) : isSavedTextPath(path))) fail('cloud-evidence-input');
  if (image && (mediaType !== savedImageEvidenceMediaType || typeof why !== 'string' ||
      !why.isWellFormed() || !why.trim() || why.length > maxSavedImageEvidenceReasonLength ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(why))) fail('cloud-evidence-input');
  return { threadId, revision, snapshotId, path, sha256, ...(image && { why: why.trim() }) };
}

function evidenceFileContent(file, image) {
  if (image) {
    if (!(file instanceof Uint8Array)) fail('cloud-evidence-source-changed');
    if (!file.byteLength || file.byteLength > maxSavedImageEvidenceBytes) fail('cloud-evidence-size');
    return file;
  }
  if (!(file instanceof Y.Text)) fail('cloud-evidence-source-changed');
  if (file.length > maxTextEvidenceBytes) fail('cloud-evidence-size');
  const text = file.toString();
  if (!text || !text.isWellFormed() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) fail('cloud-evidence-input');
  const content = Buffer.from(text, 'utf8');
  if (content.length > maxTextEvidenceBytes) fail('cloud-evidence-size');
  return content;
}

function evidenceFileIdentity(files, path, file, kind) {
  // Yjs stores binary data in a map item instead of a nested text type.
  const item = fileAssignment(files, path);
  if (!item || item.deleted || item.parent !== fileMapType(files) || fileMapType(files)._map.get(item.parentSub) !== item ||
      item.content.getContent().at(-1) !== file || Y.getItem(files.doc.store, item.id) !== item) {
    fail('cloud-evidence-source-changed');
  }
  return kind + ':' + item.id.client + ':' + item.id.clock;
}

function evidenceFile(files, path, image) {
  const file = files.get(path);
  const content = evidenceFileContent(file, image);
  return { path, identity: evidenceFileIdentity(files, path, file, image ? 'png' : 'txt'), evidenceHash: hash(content), content };
}

const savedExcerptSizes = { xlsx: maxSavedWorksheetEvidenceBytes, pdf: maxSavedPdfEvidenceBytes };

function excerptFile(files, path, kind) {
  const content = files.get(path);
  if (!(content instanceof Uint8Array)) fail('cloud-evidence-source-changed');
  if (!content.length || content.length > savedExcerptSizes[kind]) fail('cloud-evidence-size');
  return { path, identity: evidenceFileIdentity(files, path, content, kind), evidenceHash: hash(content), content };
}

export function readSavedExcerptSource(saved, path, kind) {
  return withSavedEvidenceDoc(saved, doc => excerptFile(projectMaps(doc).files, path, kind));
}

export function readSavedExcerptIdentities(saved, paths, kind) {
  return withSavedEvidenceDoc(saved, doc => {
    const { files } = projectMaps(doc);
    const identities = new Map();
    for (const path of new Set(paths)) {
      try {
        const { content, ...source } = excerptFile(files, path, kind);
        identities.set(path, source);
      } catch (error) {
        if (!readableAttachmentError(error)) throw error;
      }
    }
    return identities;
  });
}

function readableAttachmentError(error) {
  return ['cloud-evidence-source-changed', 'cloud-evidence-size', 'cloud-evidence-input'].includes(error.code);
}

export function savedEvidenceFileEntries(doc) {
  const { files } = projectMaps(doc);
  const entries = [];
  for (const [path] of files) {
    const image = isSavedImageEvidencePath(path);
    const excerpt = isSavedWorksheetEvidencePath(path) ? 'xlsx' : isSavedPdfEvidencePath(path) ? 'pdf' : null;
    if (!image && !excerpt && !isSavedTextPath(path)) continue;
    try {
      const { content, ...entry } = excerpt ? excerptFile(files, path, excerpt) : evidenceFile(files, path, image);
      entries.push(entry);
    } catch (error) {
      if (!readableAttachmentError(error)) throw error;
    }
  }
  return entries;
}

function withSavedEvidenceDoc(saved, read) {
  const doc = new Y.Doc();
  try {
    try { Y.applyUpdate(doc, saved.payload); } catch { fail('cloud-evidence-source-changed'); }
    if (doc.store.pendingStructs || doc.store.pendingDs) fail('cloud-evidence-source-changed');
    return read(doc);
  } finally { doc.destroy(); }
}

function prepareFileRows(db, table) {
  return {
    list: db.prepare(`SELECT attachment.receipt, attachment.snapshot_id, source.identity, length(attachment.content) AS bytes
      FROM ${table} AS attachment LEFT JOIN ${identityTable} AS source USING (project_id, task_id, id)
      WHERE attachment.project_id = ? AND attachment.task_id = ? AND attachment.content IS NOT NULL ORDER BY attachment.rowid`),
    found: db.prepare(`SELECT attachment.receipt, attachment.content, attachment.revoked_at, attachment.snapshot_id, source.identity
      FROM ${table} AS attachment LEFT JOIN ${identityTable} AS source USING (project_id, task_id, id)
      WHERE attachment.project_id = ? AND attachment.task_id = ? AND attachment.id = ?`),
    replay: db.prepare(`SELECT digest, receipt, revoked_at FROM ${table} WHERE project_id = ? AND task_id = ? AND actor_id = ? AND operation_id = ?`),
    insert: db.prepare(`INSERT INTO ${table}
      (project_id, task_id, id, owner_id, actor_id, operation_id, digest, snapshot_id, receipt, content, byte_length)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    revoke: db.prepare(`UPDATE ${table} SET revoked_at = ?, content = NULL, byte_length = length(CAST(receipt AS BLOB)) + 256
      WHERE project_id = ? AND task_id = ? AND id = ? AND content IS NOT NULL`),
  };
}

export function prepareCloudFileEvidence(db, {
  transaction, authorTask, snapshotWithBytes, readTask, sourceFormat, checkQuota, now, requireReviewWrite,
}) {
  const texts = prepareFileRows(db, textTable);
  const images = prepareFileRows(db, imageTable);
  const confirmedHead = db.prepare(`SELECT id AS snapshotId, revision FROM latex_snapshots
    WHERE project_id = ? AND id = ? AND revision = ? AND format = ? AND payload IS NOT NULL`);
  const insertIdentity = db.prepare(`INSERT INTO ${identityTable} (project_id, task_id, id, identity) VALUES (?, ?, ?, ?)`);
  function attachmentVisible(projectId, visibility) {
    if (!visibility) return () => true;
    const originalBySavedHead = new Map();
    return (row, receipt) => {
      const current = visibility.evidenceFiles.get(receipt.path);
      const bytes = row.bytes ?? row.content?.byteLength;
      if (!current || current.evidenceHash !== receipt.sha256 || bytes !== receipt.byteLength) return false;
      if (row.identity !== null) return row.identity === current.identity;
      if (visibility.snapshotId === row.snapshot_id && visibility.revision === receipt.revision) return true;

      // Existing receipts predate the identity table. Reopen only their exact retained saved head.
      const key = JSON.stringify([row.snapshot_id, receipt.revision]);
      if (!originalBySavedHead.has(key)) {
        const saved = snapshotWithBytes.get(projectId, row.snapshot_id);
        let entries = [];
        if (saved?.format === sourceFormat && saved.revision === receipt.revision && saved.payload) {
          try { entries = withSavedEvidenceDoc(saved, savedEvidenceFileEntries); }
          catch (error) { if (!readableAttachmentError(error)) throw error; }
        }
        originalBySavedHead.set(key, new Map(entries.map(entry => [entry.path, entry])));
      }
      const original = originalBySavedHead.get(key).get(receipt.path);
      return original?.identity === current.identity && original.evidenceHash === receipt.sha256;
    };
  }
  function list(store, projectId, taskId, permitted = () => true) {
    return store.list.all(projectId, taskId).flatMap(row => {
      const receipt = JSON.parse(row.receipt);
      return permitted(row, receipt) ? [receipt] : [];
    });
  }

  return {
    listFileEvidence(projectId, taskId, visibility) {
      const permitted = attachmentVisible(projectId, visibility);
      return [...list(texts, projectId, taskId, permitted), ...list(images, projectId, taskId, permitted)];
    },
    readFileEvidence(projectId, taskId, attachmentId, visibility) {
      const text = texts.found.get(projectId, taskId, attachmentId);
      const row = text ?? images.found.get(projectId, taskId, attachmentId);
      if (!row) return undefined;
      if (!row.content) fail('cloud-evidence-missing');
      const receipt = JSON.parse(row.receipt);
      const expectedType = text ? 'text/plain' : savedImageEvidenceMediaType;
      if (receipt.mediaType !== expectedType || row.content.length !== receipt.byteLength ||
          !attachmentVisible(projectId, visibility)(row, receipt) || hash(row.content) !== receipt.sha256) {
        fail('cloud-evidence-missing');
      }
      return text ? { ...receipt, text: Buffer.from(row.content).toString('utf8') } : { ...receipt, image: row.content };
    },
    listCloudFileEvidence(principal, projectId, taskId, includeImages = false) {
      return transaction('BEGIN', () => {
        const { project, row } = authorTask(principal, projectId, taskId);
        const savedHead = !row.canceled_at && confirmedHead.get(projectId, project.head_snapshot_id, project.revision, sourceFormat);
        return { projectId, taskId, attachments: list(texts, projectId, taskId), ...(savedHead && { savedHead }),
          ...(includeImages && { imageAttachments: list(images, projectId, taskId) }) };
      });
    },
    shareCloudFileEvidence(principal, projectId, taskId, operationId, input, displayName, image = false) {
      const { threadId, revision, snapshotId, path, sha256, why } = parseShare(input, image);
      const digest = hash(JSON.stringify([threadId, revision, snapshotId, path, sha256,
        ...(image ? [savedImageEvidenceMediaType, why] : [])]));
      const { accountId } = principal;
      return transaction('BEGIN IMMEDIATE', () => {
        const { project, row } = authorTask(principal, projectId, taskId);
        if (row.canceled_at) fail('ai-task-state-conflict');
        if (!readTask(row).threadIds.includes(threadId)) fail('review-thread-missing');
        const store = image ? images : texts;
        const other = image ? texts : images;
        const operation = [projectId, taskId, accountId, operationId];
        const previous = store.replay.get(...operation);
        if (previous) {
          if (previous.digest !== digest) fail('operation-conflict');
          return { receipt: { ...JSON.parse(previous.receipt), ...(previous.revoked_at && { revokedAt: previous.revoked_at }) } };
        }
        if (other.replay.get(...operation)) fail('operation-conflict');
        requireReviewWrite(project.owner_id, projectId);
        if (project.revision !== revision || project.head_snapshot_id !== snapshotId) {
          fail('revision-conflict', { currentRevision: project.revision });
        }
        const saved = snapshotWithBytes.get(projectId, snapshotId);
        if (saved?.format !== sourceFormat || saved.revision !== revision) fail('review-source-unavailable');
        const { content, identity, evidenceHash } = withSavedEvidenceDoc(saved, doc => evidenceFile(projectMaps(doc).files, path, image));
        if (evidenceHash !== sha256) fail('cloud-evidence-source-changed');
        const type = image ? { mediaType: savedImageEvidenceMediaType, ...validateSavedImagePng(content), why } :
          { mediaType: 'text/plain', encoding: 'utf-8' };
        const id = randomUUID();
        const receipt = { id, projectId, taskId, threadId, revision, path, sha256, byteLength: content.length,
          kind: 'project_file', ...type, sharedAt: new Date(now()).toISOString(),
          actor: { id: accountProjectMemberId(projectId, accountId), role: project.owner_id === accountId ? 'owner' : project.role, displayName } };
        const receiptJson = JSON.stringify(receipt);
        const bytes = content.length + Buffer.byteLength(receiptJson) + 256;
        checkQuota(projectId, taskId, project.owner_id, bytes);
        store.insert.run(projectId, taskId, id, project.owner_id, accountId, operationId, digest, snapshotId, receiptJson, content, bytes);
        insertIdentity.run(projectId, taskId, id, identity);
        return { receipt, changed: true };
      });
    },
    revokeCloudFileEvidence(principal, projectId, taskId, id) {
      return transaction('BEGIN IMMEDIATE', () => {
        authorTask(principal, projectId, taskId);
        return texts.revoke.run(new Date(now()).toISOString(), projectId, taskId, id).changes > 0;
      });
    },
    revokeCloudImageEvidence(principal, projectId, taskId, id) {
      return transaction('BEGIN IMMEDIATE', () => {
        authorTask(principal, projectId, taskId);
        const revokedAt = new Date(now()).toISOString();
        const changed = images.revoke.run(revokedAt, projectId, taskId, id).changes > 0;
        if (changed) return { id, revokedAt, changed };
        const row = images.found.get(projectId, taskId, id);
        if (!row?.revoked_at) fail('cloud-evidence-missing');
        return { id, revokedAt: row.revoked_at, changed };
      });
    },
  };
}
