import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { isPrivateAssetReference, privateAssetMaxBytes, privateAssetUploadProgressId, privateProjectAssets } from '../src/latex/privateAssetReference.js';
import { validateFiles } from '../src/latex/project.js';
import { projectPath } from '../src/latex/projectPaths.js';
import { latexPrivateUploadWriteGuard } from './latex-account-private-write-attempts.mjs';
import { activeAccountSessionTable } from './latex-account-session-credentials.mjs';

export const privateAssetControlPath = '/_internal/latex/private-assets';
export const privateAssetControlBytes = 2048;
const maxAllocatedProjectBytes = 256 * 1024 * 1024;
const maxAllocatedProjectObjects = 384;
const batchAttachReferencesAt = 16;
const reservationLifetime = 15 * 60_000;
const intentLifetime = 5_000;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const hexDigest = /^[a-f0-9]{64}$/u;
const etagPattern = /^[a-f0-9]{32}$/u;
const r2VersionPattern = /^[A-Za-z0-9_.:-]{1,128}$/u;
const objectFields = ['key', 'bytes', 'sha256', 'r2Version', 'etag'];
const readFields = ['action', 'method', 'projectId', 'assetId', 'snapshotId', 'revision', 'path', 'scope'];
const uploadStartActions = new Set(['begin-upload', 'authorize-upload', 'authorize-upload-parts']);

export const latexPrivateUploadConfirmationGuard = `CREATE TRIGGER IF NOT EXISTS latex_private_upload_closed_confirmation
  BEFORE UPDATE OF r2_version, etag ON latex_private_assets
  WHEN (NEW.r2_version IS NOT OLD.r2_version OR NEW.etag IS NOT OLD.etag)
    AND EXISTS (SELECT 1 FROM latex_private_upload_closures WHERE object_id = OLD.id)
  BEGIN
    SELECT RAISE(ABORT, 'private upload reservation closed');
  END;`;

const confirmedAttachmentSealTable = 'latex_private_confirmed_attachment_seals';
const confirmedAttachmentSealTableSchema = `CREATE TABLE IF NOT EXISTS ${confirmedAttachmentSealTable} (
    object_id TEXT PRIMARY KEY REFERENCES latex_private_upload_closures(object_id),
    project_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    r2_version TEXT NOT NULL CHECK(length(r2_version) BETWEEN 1 AND 128 AND instr(r2_version, char(0)) = 0
      AND r2_version NOT GLOB '*[^A-Za-z0-9_.:-]*'),
    etag TEXT NOT NULL CHECK(length(etag) = 32 AND length(CAST(etag AS BLOB)) = 32 AND etag NOT GLOB '*[^a-f0-9]*')
  ) STRICT;`;

function confirmedAttachmentReferenceGuards(table, kind) {
  return ['INSERT', 'UPDATE'].map((action) => {
    const name = `latex_private_confirmed_attachment_${kind}_${action.toLowerCase()}`;
    const sql = `CREATE TRIGGER IF NOT EXISTS ${name}
  BEFORE ${action} ON ${table}
  WHEN EXISTS (SELECT 1 FROM main.${confirmedAttachmentSealTable} WHERE object_id = NEW.asset_id)
  BEGIN
    SELECT RAISE(ABORT, 'private attachment is sealed');
  END;`;
    return { name, table, sql };
  });
}

const sealedSnapshotReferenceGuards = confirmedAttachmentReferenceGuards('latex_private_asset_snapshot_refs', 'snapshot');
const sealedWorkingReferenceGuards = confirmedAttachmentReferenceGuards('latex_working_draft_asset_refs', 'working');

// Install these guards after creating the working draft reference tables.
export const latexPrivateConfirmedAttachmentSealSchema = sealedWorkingReferenceGuards.map(({ sql }) => sql).join('\n');

function storedSchemaSQL(sql) {
  return sql?.trim().replace(/^CREATE (TABLE|TRIGGER) IF NOT EXISTS /u, 'CREATE $1 ').replace(/;$/u, '');
}

const confirmedAttachmentSealGuards = [
  { name: 'latex_private_upload_closed_confirmation', table: 'latex_private_assets', sql: latexPrivateUploadConfirmationGuard },
  { name: 'latex_private_upload_closed_write', table: 'latex_private_asset_write_attempts', sql: latexPrivateUploadWriteGuard },
  ...sealedSnapshotReferenceGuards,
  ...sealedWorkingReferenceGuards,
].map(({ name, table, sql }) => ({ name, table, sql: storedSchemaSQL(sql) }));

export function prepareConfirmedAttachmentSealGuardCheck(db) {
  const definition = db.prepare('SELECT sql FROM main.sqlite_schema WHERE type = ? AND name = ? AND tbl_name = ?');
  const tableSQL = storedSchemaSQL(confirmedAttachmentSealTableSchema);
  return () => storedSchemaSQL(definition.get('table', confirmedAttachmentSealTable, confirmedAttachmentSealTable)?.sql) === tableSQL &&
    confirmedAttachmentSealGuards.every(({ name, table, sql }) => storedSchemaSQL(definition.get('trigger', name, table)?.sql) === sql);
}

export const latexPrivateAssetSchema = `
  CREATE TABLE IF NOT EXISTS latex_private_asset_transfer_epochs (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE,
    epoch INTEGER NOT NULL CHECK (epoch > 0)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS latex_private_asset_owner_changed AFTER UPDATE OF owner_id ON latex_projects
  WHEN OLD.owner_id <> NEW.owner_id BEGIN
    INSERT INTO latex_private_asset_transfer_epochs (project_id, epoch) VALUES (NEW.id, 1)
      ON CONFLICT(project_id) DO UPDATE SET epoch = epoch + 1;
  END;
  CREATE TABLE IF NOT EXISTS latex_private_assets (
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    id TEXT NOT NULL UNIQUE,
    path TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    session_digest TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    base_revision INTEGER NOT NULL CHECK (base_revision >= 1),
    base_snapshot_id TEXT NOT NULL,
    base_history_id TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND ${privateAssetMaxBytes}),
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
    expires_at INTEGER NOT NULL,
    r2_version TEXT,
    etag TEXT,
    CHECK ((r2_version IS NULL) = (etag IS NULL)),
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, actor_id, operation_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_asset_snapshot_refs (
    project_id TEXT NOT NULL,
    snapshot_id TEXT NOT NULL REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    PRIMARY KEY (project_id, snapshot_id, path),
    FOREIGN KEY (project_id, asset_id) REFERENCES latex_private_assets(project_id, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_upload_closures (
    object_id TEXT PRIMARY KEY,
    identity_sha256 TEXT NOT NULL CHECK(length(identity_sha256) = 64 AND identity_sha256 NOT GLOB '*[^a-f0-9]*'),
    closed_at INTEGER NOT NULL CHECK(closed_at >= 0)
  ) STRICT;
  ${latexPrivateUploadConfirmationGuard}
  ${confirmedAttachmentSealTableSchema}
  ${sealedSnapshotReferenceGuards.map(({ sql }) => sql).join('\n')}
`;

const id = (value) => typeof value === 'string' && idPattern.test(value);
const digest = (value) => typeof value === 'string' && hexDigest.test(value);
const assetBytes = (value) => Number.isSafeInteger(value) && value > 0 && value <= privateAssetMaxBytes;
const revisionNumber = (value) => Number.isSafeInteger(value) && value >= 1;

function exact(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function validPath(value) {
  if (typeof value !== 'string' || !value.isWellFormed()) return false;
  try { return projectPath(value) === value; }
  catch { return false; }
}

function observedObject(value) {
  return exact(value, objectFields) && typeof value.key === 'string' && /^staged\/[A-Za-z0-9_-]{1,128}$/u.test(value.key) &&
    assetBytes(value.bytes) && digest(value.sha256) && typeof value.r2Version === 'string' &&
    r2VersionPattern.test(value.r2Version) && typeof value.etag === 'string' && etagPattern.test(value.etag);
}

export function privateAssetReservation(value) {
  return exact(value, ['path', 'byteLength', 'sha256', 'snapshotId']) &&
    validPath(value.path) && assetBytes(value.byteLength) && digest(value.sha256) && id(value.snapshotId);
}

// The inline digest is only a precondition. It is never a readable
// asset, a reservation or an acceptable value for the replacement.
function inlinePrecondition(value) {
  return exact(value, ['kind', 'bytes', 'sha256']) && value.kind === 'inline-binary-v1' &&
    assetBytes(value.bytes) && digest(value.sha256);
}

export function privateAssetReplacement(value) {
  return exact(value, ['path', 'roomEpoch', 'snapshotId', 'previous', 'replacement']) &&
    validPath(value.path) && id(value.roomEpoch) && id(value.snapshotId) &&
    (isPrivateAssetReference(value.previous) || inlinePrecondition(value.previous)) && isPrivateAssetReference(value.replacement) &&
    value.previous.assetId !== value.replacement.assetId;
}

export function privateAssetControlAction(value) {
  if (value?.action === 'report-upload-progress') {
    return exact(value, ['action', 'uploadId', 'transferId', 'bytes']) && id(value.uploadId) &&
      typeof value.transferId === 'string' && privateAssetUploadProgressId.test(value.transferId) && assetBytes(value.bytes) ? value : null;
  }
  if (value?.action === 'begin-upload') {
    return exact(value, ['action', 'uploadId', 'bytes']) && id(value.uploadId) && assetBytes(value.bytes) ? value : null;
  }
  if (value?.action === 'finish-upload') {
    const partial = value.outcome === 'input-incomplete';
    return exact(value, ['action', 'uploadId', 'writeReceipt', 'outcome', ...(partial ? ['inputBytes'] : [])]) && id(value.uploadId) &&
      typeof value.writeReceipt === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value.writeReceipt) &&
      (partial ? Number.isSafeInteger(value.inputBytes) && value.inputBytes >= 0 && value.inputBytes < privateAssetMaxBytes
        : ['settled', 'not-started'].includes(value.outcome)) ? value : null;
  }
  if (['authorize-upload', 'authorize-upload-parts', 'authorize-confirm', 'commit-upload'].includes(value?.action)) {
    const commit = value.action === 'commit-upload';
    const fields = commit ? ['action', 'uploadId', 'intent', 'observed'] : ['action', 'uploadId'];
    return exact(value, fields) && id(value.uploadId) &&
      (!commit || typeof value.intent === 'string' && observedObject(value.observed)) ? value : null;
  }
  const confirmation = value?.action === 'confirm-read';
  const working = value?.scope === 'working';
  const draftExport = value?.scope === 'draft-export';
  const fields = [...readFields, ...(working ? ['roomEpoch'] : []), ...(draftExport ? ['draftDigest'] : []), ...(confirmation ? ['intent', 'observed'] : [])];
  if (!exact(value, fields) || !(confirmation || value.action === 'authorize-read') ||
      !['GET', 'HEAD'].includes(value.method) || !['current', 'retained', 'working', 'draft-export'].includes(value.scope) ||
      ![value.projectId, value.assetId, value.snapshotId].every(id) || !revisionNumber(value.revision) || !validPath(value.path) ||
      working && !id(value.roomEpoch) || draftExport && !digest(value.draftDigest) ||
      confirmation && (typeof value.intent !== 'string' || !observedObject(value.observed))) return null;
  return value;
}

function equalText(left, right) {
  if (typeof left !== 'string' || left.length !== right.length) return false;
  const bytes = Buffer.from(left);
  return bytes.length === right.length && timingSafeEqual(bytes, Buffer.from(right));
}

export function createPrivateAssetAuthority({ controlKey, intentKey, projectIds, trackWrites = false } = {},
  { now, audience, workbench, recoveryBinding }) {
  if (!(controlKey instanceof Uint8Array) || controlKey.byteLength !== 32 ||
      !(intentKey instanceof Uint8Array) || intentKey.byteLength !== 32 || timingSafeEqual(controlKey, intentKey) ||
      !Array.isArray(projectIds) || !projectIds.length || projectIds.length > 128 || !projectIds.every(id) || typeof trackWrites !== 'boolean') {
    throw new TypeError('Private assets require selected project identifiers and separate 32-byte service and intent keys.');
  }
  const projects = new Set(projectIds);
  let recovery;
  if (recoveryBinding) {
    const { records, bindingSha256, targetNamespaceSha256 } = recoveryBinding;
    const mappedProjects = new Set(records.map(record => record.projectId));
    if (trackWrites || mappedProjects.size !== projects.size || !mappedProjects.size ||
        [...mappedProjects].some(projectId => !projects.has(projectId))) {
      throw new TypeError('Recovery requires exactly the mapped attachment projects and separate read-only configuration.');
    }
    const snapshots = new Map();
    const assets = new Map();
    const owners = new Map();
    for (const record of records) {
      owners.set(record.projectId, record.ownerId);
      snapshots.set(JSON.stringify([record.projectId, record.snapshotId]), record);
      assets.set(JSON.stringify([record.projectId, record.snapshotId, record.path, record.assetId]), record);
    }
    recovery = {
      bindingSha256,
      namespace: targetNamespaceSha256,
      material: [bindingSha256, targetNamespaceSha256, workbench],
      ownerFor(projectId) { return owners.get(projectId); },
      snapshotFor(projectId, snapshotId) { return snapshots.get(JSON.stringify([projectId, snapshotId])); },
      assetFor({ projectId, snapshotId, path, assetId }) { return assets.get(JSON.stringify([projectId, snapshotId, path, assetId])); },
    };
  }
  const control = 'Bearer ' + Buffer.from(controlKey).toString('base64url');
  const signing = Buffer.from(intentKey);
  function signature(expiresAt, purpose, material) {
    return createHmac('sha256', signing).update(JSON.stringify([
      'fellowera/latex/private-assets/v1', audience, expiresAt, purpose, material,
    ])).digest('base64url');
  }
  return {
    trackWrites,
    ...(recovery && { recovery }),
    projectEnabled(projectId) { return projects.has(projectId); },
    hasServiceProof(header) { return equalText(header, control); },
    sign(purpose, material) {
      const expiresAt = now() + intentLifetime;
      return expiresAt + '.' + signature(expiresAt, purpose, material);
    },
    verify(intent, purpose, material) {
      const token = /^([1-9]\d{0,15})\.([A-Za-z0-9_-]{43})$/u.exec(intent);
      if (!token) return false;
      const expiresAt = Number(token[1]);
      const time = now();
      return Number.isSafeInteger(expiresAt) && expiresAt > time && expiresAt <= time + intentLifetime &&
        equalText(token[2], signature(expiresAt, purpose, material));
    },
  };
}

function reject(code) {
  throw Object.assign(new Error(code), { code });
}

function isEditor(project) {
  return project?.role === 'owner' || project?.role === 'editor';
}

function ready(row) {
  return typeof row?.r2_version === 'string' && r2VersionPattern.test(row.r2_version) &&
    typeof row.etag === 'string' && etagPattern.test(row.etag);
}

function onBase(row, project) {
  return row.base_revision === project.revision && row.base_snapshot_id === project.head_snapshot_id &&
    row.base_history_id === project.history_id;
}

function describe(row) {
  return { key: 'staged/' + row.id, bytes: row.bytes, sha256: row.sha256,
    ...(ready(row) && { r2Version: row.r2_version, etag: row.etag }) };
}

function matchingUpload(observed, row) {
  const expected = describe(row);
  return observed.key === expected.key && observed.bytes === expected.bytes && observed.sha256 === expected.sha256 &&
    (!ready(row) || observed.r2Version === expected.r2Version && observed.etag === expected.etag);
}

export function prepareLatexPrivateAssets(db, { authority, transaction, memberProjectFor, snapshotMeta, now, roomSnapshotFormat,
  authorizeAllocation, withProjectAllocation, writeAttempts, canStartUpload, referencesDraftAsset }) {
  // A transfer can return to the original owner within one intent lifetime.
  // Read the epoch alongside the live role in each authorization transaction.
  const transfer = db.prepare('SELECT epoch FROM main.latex_private_asset_transfer_epochs WHERE project_id = ?');
  const currentSession = db.prepare(`SELECT 1 FROM ${activeAccountSessionTable(db)} WHERE token_hash = ? AND account_id = ? AND expires_at > ?`);
  const reservation = `SELECT asset.*, closed.object_id IS NOT NULL AS closed FROM latex_private_assets AS asset
    LEFT JOIN latex_private_upload_closures AS closed ON closed.object_id = asset.id`;
  const operation = db.prepare(reservation + ' WHERE asset.project_id = ? AND asset.actor_id = ? AND asset.operation_id = ?');
  const allocation = db.prepare('SELECT count(*) AS objects, coalesce(sum(bytes), 0) AS bytes FROM latex_private_assets WHERE project_id = ?');
  const reserve = db.prepare(`INSERT INTO latex_private_assets
    (project_id, id, path, actor_id, session_digest, operation_id, base_revision, base_snapshot_id, base_history_id, bytes, sha256, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const upload = db.prepare(reservation + ' WHERE asset.id = ?');
  const objectFor = db.prepare(`SELECT asset.* FROM latex_private_assets AS asset
    WHERE asset.project_id = ? AND asset.id = ? AND asset.path = ?
      AND NOT EXISTS (SELECT 1 FROM main.${confirmedAttachmentSealTable} WHERE object_id = asset.id)`);
  const markReady = db.prepare('UPDATE latex_private_assets SET r2_version = ?, etag = ? WHERE id = ? AND r2_version IS NULL');
  const savedRef = db.prepare(`SELECT 1 FROM latex_private_asset_snapshot_refs
    WHERE project_id = ? AND snapshot_id = ? AND path = ? AND asset_id = ?`);
  // Walk the requested IDs first so every lookup uses the project and object index.
  const attachmentCandidates = db.prepare(`
    SELECT a.id, a.path, a.bytes, a.sha256, a.r2_version, a.etag,
      a.base_revision, a.base_snapshot_id, a.base_history_id, saved.asset_id IS NOT NULL AS saved
    FROM json_each(?) AS requested
    CROSS JOIN latex_private_assets AS a ON a.project_id = ? AND a.id = requested.value
    LEFT JOIN latex_private_asset_snapshot_refs AS saved ON saved.project_id = a.project_id
      AND saved.snapshot_id = ? AND saved.path = a.path AND saved.asset_id = a.id
    WHERE NOT EXISTS (SELECT 1 FROM main.${confirmedAttachmentSealTable} WHERE object_id = a.id)`);
  const addRef = db.prepare('INSERT INTO latex_private_asset_snapshot_refs (project_id, snapshot_id, path, asset_id) VALUES (?, ?, ?, ?)');

  function projectFor(actor, sessionDigest, projectId) {
    if (!actor?.accountId || actor.projectId !== undefined || !sessionDigest || !authority.projectEnabled(projectId) ||
        !currentSession.get(sessionDigest, actor.accountId, now())) return null;
    const project = memberProjectFor(actor.accountId, projectId);
    return isEditor(project) ? project : null;
  }

  function matchesAttachment(row, reference) {
    return ready(row) && row.path === reference.path && row.bytes === reference.bytes && row.sha256 === reference.sha256;
  }

  function canAttachAll(project, references) {
    if (references.length < batchAttachReferencesAt) {
      return references.every(reference => {
        const { assetId, path } = reference;
        const row = objectFor.get(project.id, assetId, path);
        return matchesAttachment(row, reference) &&
          (onBase(row, project) || savedRef.get(project.id, project.head_snapshot_id, path, assetId));
      });
    }
    const ids = new Set(references.map(reference => reference.assetId));
    const rows = attachmentCandidates.all(JSON.stringify([...ids]), project.id, project.head_snapshot_id);
    const byId = new Map(rows.map(row => [row.id, row]));
    return references.every(reference => {
      const row = byId.get(reference.assetId);
      return matchesAttachment(row, reference) && (onBase(row, project) || row.saved === 1);
    });
  }

  function reserveUpload(actor, sessionDigest, projectId, expectedRevision, operationId, input) {
    return transaction('BEGIN IMMEDIATE', () => {
      const project = projectFor(actor, sessionDigest, projectId);
      if (!project) reject('access-denied');
      const previous = operation.get(projectId, actor.accountId, operationId);
      if (previous) {
        if (previous.closed || previous.session_digest !== sessionDigest || previous.path !== input.path || previous.sha256 !== input.sha256 ||
            previous.bytes !== input.byteLength || previous.base_revision !== expectedRevision ||
            previous.base_snapshot_id !== input.snapshotId || !onBase(previous, project) || previous.expires_at <= now()) {
          reject('private-asset-conflict');
        }
        return { status: 200, uploadId: previous.id, expiresAt: new Date(previous.expires_at).toISOString() };
      }
      if (project.revision !== expectedRevision || project.head_snapshot_id !== input.snapshotId || !project.history_id ||
          snapshotMeta.get(projectId, input.snapshotId)?.format !== roomSnapshotFormat) reject('private-asset-conflict');
      function checkAllocation(projectUsage, readOwnerObjects) {
        const usage = projectUsage ?? allocation.get(projectId);
        if (usage.objects >= maxAllocatedProjectObjects || usage.bytes + input.byteLength > maxAllocatedProjectBytes) {
          reject('private-asset-limit');
        }
        authorizeAllocation?.(project.owner_id, input.byteLength, project.id, readOwnerObjects);
      }
      if (withProjectAllocation) withProjectAllocation(project.owner_id, projectId, checkAllocation);
      else checkAllocation();
      const expiresAt = now() + reservationLifetime;
      const uploadId = randomUUID();
      reserve.run(projectId, uploadId, input.path, actor.accountId, sessionDigest, operationId,
        expectedRevision, input.snapshotId, project.history_id, input.byteLength, input.sha256, expiresAt);
      writeAttempts?.register(uploadId, input.byteLength, input.sha256);
      return { status: 201, uploadId, expiresAt: new Date(expiresAt).toISOString() };
    });
  }

  function uploadDecision(actor, sessionDigest, scope, observedWriteReceipt) {
    return transaction(['begin-upload', 'commit-upload'].includes(scope.action) ? 'BEGIN IMMEDIATE' : 'BEGIN', () => {
      const row = upload.get(scope.uploadId);
      const project = row && projectFor(actor, sessionDigest, row.project_id);
      if (!project || row.closed || row.actor_id !== actor.accountId || row.session_digest !== sessionDigest ||
          row.expires_at <= now() || !onBase(row, project)) return null;
      const object = describe(row);
      if (!object.r2Version && uploadStartActions.has(scope.action) && canStartUpload?.(project) === false) return null;
      if (scope.action === 'authorize-upload-parts') return writeAttempts?.hasRegistration(row.id, object) ? object : null;
      if (scope.action === 'begin-upload') return writeAttempts?.authorize(scope, object) ?? null;
      if (scope.action === 'authorize-upload') return writeAttempts ? writeAttempts.authorize(scope, object) : object;
      const material = [actor.accountId, sessionDigest, project.id, row.id, row.path, row.base_snapshot_id,
        row.base_revision, row.base_history_id, object.key, row.bytes, row.sha256, transfer.get(project.id)?.epoch ?? 0];
      if (scope.action === 'authorize-confirm') return { ...object, intent: authority.sign('upload', material) };
      if (!authority.verify(scope.intent, 'upload', material) || !matchingUpload(scope.observed, row)) return null;
      if (!ready(row)) markReady.run(scope.observed.r2Version, scope.observed.etag, row.id);
      if (observedWriteReceipt) writeAttempts?.settleConfirmed(row.id, observedWriteReceipt);
      return { ...scope.observed, assetId: row.id };
    });
  }

  function readDecision(actor, sessionDigest, scope, liveReference) {
    return transaction('BEGIN', () => {
      const project = projectFor(actor, sessionDigest, scope.projectId);
      if (!project) return null;
      const saved = snapshotMeta.get(project.id, scope.snapshotId);
      if (saved?.format !== roomSnapshotFormat) return null;
      if (scope.scope === 'retained') {
        if (scope.revision !== saved.revision) return null;
      } else if (scope.revision !== project.revision || scope.snapshotId !== project.head_snapshot_id) return null;
      const row = objectFor.get(project.id, scope.assetId, scope.path);
      if (!ready(row)) return null;
      const attached = savedRef.get(project.id, scope.snapshotId, scope.path, scope.assetId);
      if (scope.scope === 'working') {
        if (!isPrivateAssetReference(liveReference) || liveReference.assetId !== row.id ||
            liveReference.bytes !== row.bytes || liveReference.sha256 !== row.sha256 || !attached && !onBase(row, project)) return null;
      } else if (scope.scope === 'draft-export') {
        if (project.role !== 'owner' || project.owner_id !== actor.accountId ||
            !referencesDraftAsset?.(actor.accountId, scope)) return null;
      } else if (!attached) return null;
      const object = describe(row);
      const material = [actor.accountId, sessionDigest, project.id, scope.snapshotId, scope.revision, saved.digest, scope.scope,
        scope.roomEpoch ?? scope.draftDigest ?? null, scope.method, scope.path, row.id, object.key, row.bytes, row.sha256, row.r2_version, row.etag,
        transfer.get(project.id)?.epoch ?? 0];
      if (authority.recovery) {
        const record = scope.scope === 'retained' && project.role === 'owner' && authority.recovery.assetFor(scope);
        if (!record || record.ownerId !== actor.accountId || record.historyId !== project.history_id ||
            record.snapshotSha256 !== saved.digest || record.snapshotRevision !== saved.revision ||
            record.bytes !== row.bytes || record.sha256 !== row.sha256 ||
            record.oldR2Version !== row.r2_version || record.oldEtag !== row.etag) return null;
        const target = { ...object, r2Version: record.newR2Version, etag: record.newEtag };
        const recoveryMaterial = [...material, ...authority.recovery.material, target.r2Version, target.etag];
        if (scope.action === 'authorize-read') return { ...target, intent: authority.sign('recovery-read', recoveryMaterial) };
        return authority.verify(scope.intent, 'recovery-read', recoveryMaterial) &&
          objectFields.every(field => scope.observed[field] === target[field]) ? target : null;
      }
      if (scope.action === 'authorize-read') return { ...object, intent: authority.sign('read', material) };
      return authority.verify(scope.intent, 'read', material) && matchingUpload(scope.observed, row) ? object : null;
    });
  }

  return {
    reserveUpload,
    uploadDecision,
    readDecision,
    authorizeReplacement(actor, sessionDigest, projectId, { path, snapshotId, expectedRevision, replacement }) {
      return transaction('BEGIN', () => {
        const project = projectFor(actor, sessionDigest, projectId);
        if (!project) reject('access-denied');
        if (project.revision !== expectedRevision || project.head_snapshot_id !== snapshotId ||
            snapshotMeta.get(projectId, snapshotId)?.format !== roomSnapshotFormat) reject('private-asset-conflict');
        const row = objectFor.get(projectId, replacement.assetId, path);
        if (!ready(row) || row.actor_id !== actor.accountId || row.session_digest !== sessionDigest ||
            row.expires_at <= now() || !onBase(row, project) ||
            row.bytes !== replacement.bytes || row.sha256 !== replacement.sha256) reject('private-asset-unavailable');
      });
    },
    head(actor, sessionDigest, projectId) {
      return transaction('BEGIN', () => {
        const project = projectFor(actor, sessionDigest, projectId);
        if (project && snapshotMeta.get(project.id, project.head_snapshot_id)?.format === roomSnapshotFormat) {
          return { snapshotId: project.head_snapshot_id, revision: project.revision };
        }
        return null;
      });
    },
    validateUpdate(actor, sessionDigest, projectId, project) {
      if (Object.values(project.files).some((file) => file?.kind === 'private-asset-v1' && !isPrivateAssetReference(file))) return false;
      const references = privateProjectAssets(project);
      if (!references.length) return true;
      try { validateFiles(project.files, project.folders); }
      catch { return false; }
      return transaction('BEGIN', () => {
        const current = projectFor(actor, sessionDigest, projectId);
        return Boolean(current && canAttachAll(current, references));
      });
    },
    validateSave(actor, projectId, project, references) {
      const current = authority.projectEnabled(projectId) && actor.projectId === undefined && memberProjectFor(actor.accountId, projectId);
      if (!isEditor(current) || !canAttachAll({ ...project, id: projectId }, references)) {
        reject('private-asset-unavailable');
      }
    },
    bindSnapshot(projectId, snapshotId, references) {
      for (const { assetId, path } of references) addRef.run(projectId, snapshotId, path, assetId);
    },
  };
}
