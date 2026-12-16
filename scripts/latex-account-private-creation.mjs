import { createHash, randomUUID } from 'node:crypto';
import * as Y from 'yjs';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { privateAssetMaxBytes } from '../src/latex/privateAssetReference.js';
import { engines, projectByteLimit, projectFileLimit, projectTitle as canonicalProjectTitle, putProject, textByteLimit, textFile, texFile, validateFiles } from '../src/latex/project.js';
import { publicFontVersion } from '../src/latex/publicFont.js';
import { currentMcpProjectCreateApproval } from './latex-account-mcp-authorization.mjs';
import { maxMcpWorkspaceInputBytes } from './latex-account-mcp-project-files.mjs';
import { privateAssetControlAction } from './latex-account-private-assets.mjs';
import { prepareAccountSessionRead } from './latex-account-session-credentials.mjs';

const reservationMs = 15 * 60_000;
export const maxPendingOwnerStages = 3;
export const maxPendingServiceStages = 64;
export const maxPrivateCreationManifestBytes = 768 * 1024;
const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const sha256 = /^[a-f0-9]{64}$/u;
const uploadActions = new Set(['authorize-upload', 'begin-upload', 'authorize-confirm', 'commit-upload']);
const id = (value) => typeof value === 'string' && identifier.test(value);
const sorted = (values) => [...values].sort();
const hash = (value, encoding = 'hex') => createHash('sha256').update(value).digest(encoding);
const digest = (value, encoding) => hash(JSON.stringify(value), encoding);
const shape = (value, required, optional = []) => value && typeof value === 'object' && !Array.isArray(value) &&
  required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

function reject(code, message) {
  throw Object.assign(new Error(message), { code });
}
const invalid = () => reject('private-creation-input', 'Supply a bounded, exact source manifest.');
const unavailable = () => reject('access-denied', 'Private project creation is unavailable.');
const conflict = () => reject('operation-conflict', 'This private project creation belongs to different input.');

export function privateCreationPolicy(options, authority) {
  if (options === undefined) return null;
  const clients = options?.nativeClientIds ?? [];
  if (!authority || !shape(options, ['accountIds', 'maxPendingOwnerBytes', 'maxPendingServiceBytes'], ['nativeClientIds']) ||
      !Array.isArray(options.accountIds) || !options.accountIds.length || options.accountIds.length > 128 ||
      !options.accountIds.every(id) || new Set(options.accountIds).size !== options.accountIds.length ||
      (options.nativeClientIds !== undefined && !Array.isArray(options.nativeClientIds)) || clients.length > 128 ||
      !clients.every(clientId => typeof clientId === 'string' && clientId.length >= 1 && clientId.length <= 2048 &&
        clientId.isWellFormed() && !/[\s\p{Cc}]/u.test(clientId)) || new Set(clients).size !== clients.length ||
      !Number.isSafeInteger(options.maxPendingOwnerBytes) || options.maxPendingOwnerBytes < 1 ||
      !Number.isSafeInteger(options.maxPendingServiceBytes) || options.maxPendingServiceBytes < options.maxPendingOwnerBytes) {
    throw new TypeError('Private project creation requires private assets, selected accounts and bounded pending byte budgets.');
  }
  return { accountIds: new Set(options.accountIds), nativeClientIds: new Set(clients), maxPendingOwnerBytes: options.maxPendingOwnerBytes,
    maxPendingServiceBytes: options.maxPendingServiceBytes };
}

export const latexPrivateCreationClosedConfirmationSchema = `CREATE TRIGGER IF NOT EXISTS latex_private_creation_closed_confirmation
  BEFORE UPDATE OF r2_version, etag ON latex_private_creation_parts
  WHEN (NEW.r2_version IS NOT OLD.r2_version OR NEW.etag IS NOT OLD.etag)
    AND EXISTS (SELECT 1 FROM latex_private_creation_stage_closures WHERE stage_id = OLD.stage_id)
  BEGIN
    SELECT RAISE(ABORT, 'private creation stage closed');
  END;`;

export const latexPrivateCreationClosedPromotionSchema = `CREATE TRIGGER IF NOT EXISTS latex_private_creation_closed_promotion
  BEFORE UPDATE OF promoted_project_id ON latex_private_creation_stages
  WHEN NEW.promoted_project_id IS NOT OLD.promoted_project_id
    AND EXISTS (SELECT 1 FROM latex_private_creation_stage_closures WHERE stage_id = OLD.id)
  BEGIN
    SELECT RAISE(ABORT, 'private creation stage closed');
  END;`;

export const latexPrivateCreationPendingOwnerIndex = `CREATE INDEX IF NOT EXISTS latex_private_creation_pending_owner
  ON latex_private_creation_stages(owner_id) WHERE promoted_project_id IS NULL;`;

export const latexPrivateCreationSchema = `
  CREATE TABLE IF NOT EXISTS latex_private_creation_stages (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('browser', 'oauth')),
    binding_digest TEXT NOT NULL CHECK(length(binding_digest) = 64),
    manifest TEXT NOT NULL CHECK(json_valid(manifest)),
    manifest_digest TEXT NOT NULL CHECK(length(manifest_digest) = 64),
    bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND ${projectByteLimit}),
    expires_at INTEGER NOT NULL,
    promoted_project_id TEXT,
    UNIQUE(owner_id, operation_id)
  ) STRICT;
  ${latexPrivateCreationPendingOwnerIndex}
  CREATE TABLE IF NOT EXISTS latex_private_creation_parts (
    id TEXT PRIMARY KEY,
    stage_id TEXT NOT NULL REFERENCES latex_private_creation_stages(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND ${privateAssetMaxBytes}),
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
    r2_version TEXT,
    etag TEXT,
    CHECK ((r2_version IS NULL) = (etag IS NULL)),
    UNIQUE(stage_id, path)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_creation_projects (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_creation_stage_closures (
    stage_id TEXT PRIMARY KEY,
    identity_sha256 TEXT NOT NULL CHECK(length(identity_sha256) = 64 AND identity_sha256 NOT GLOB '*[^a-f0-9]*'),
    closed_at INTEGER NOT NULL CHECK(closed_at >= 0)
  ) STRICT;
  ${latexPrivateCreationClosedConfirmationSchema}
  ${latexPrivateCreationClosedPromotionSchema}
`;

// Installed only when the shared attempt ledger and detached creation tables both exist.
export const latexPrivateCreationClosedAttemptSchema = `
  CREATE TRIGGER IF NOT EXISTS latex_private_creation_closed_write
  BEFORE INSERT ON latex_private_asset_write_attempts
  WHEN EXISTS (SELECT 1 FROM latex_private_creation_parts AS part
    JOIN latex_private_creation_stage_closures AS closed USING (stage_id) WHERE part.id = NEW.object_id)
  BEGIN
    SELECT RAISE(ABORT, 'private creation stage closed');
  END;
`;

export const latexPrivateStagePartClaimSchema = `
  CREATE TABLE IF NOT EXISTS latex_private_creation_release_claims (
    object_id TEXT PRIMARY KEY REFERENCES latex_private_creation_parts(id),
    stage_id TEXT NOT NULL REFERENCES latex_private_creation_stage_closures(stage_id),
    identity_sha256 TEXT NOT NULL CHECK(length(identity_sha256) = 64),
    part_sha256 TEXT NOT NULL CHECK(length(part_sha256) = 64),
    namespace_sha256 TEXT NOT NULL CHECK(length(namespace_sha256) = 64),
    attempt_id TEXT NOT NULL,
    writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256) = 64),
    backup_sha256 TEXT NOT NULL CHECK(length(backup_sha256) = 64),
    prepared_at INTEGER NOT NULL CHECK(prepared_at >= 0),
    UNIQUE(namespace_sha256, attempt_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_creation_release_receipts (
    object_id TEXT PRIMARY KEY REFERENCES latex_private_creation_release_claims(object_id),
    marker_sha256 TEXT NOT NULL CHECK(length(marker_sha256) = 64),
    marker_version TEXT NOT NULL,
    marker_etag TEXT NOT NULL CHECK(length(marker_etag) = 32),
    confirmed_at INTEGER NOT NULL CHECK(confirmed_at >= 0)
  ) STRICT;
`;

const triggerSQL = sql => sql?.trim().replace(/^CREATE TRIGGER IF NOT EXISTS /u, 'CREATE TRIGGER ').replace(/;$/u, '');
const stageOriginalPinGuard = `CREATE TRIGGER IF NOT EXISTS latex_private_creation_original_pin
  BEFORE UPDATE OF original_version, original_etag ON latex_private_creation_release_claims
  WHEN NEW.original_version IS NOT OLD.original_version OR NEW.original_etag IS NOT OLD.original_etag
  BEGIN
    SELECT RAISE(ABORT, 'private stage original generation pinned');
  END;`;

export function privateStagePartOriginalPinColumns(db) {
  const columns = db.prepare('PRAGMA table_info(latex_private_creation_release_claims)').all();
  const versionColumn = columns.some(column => column.name === 'original_version');
  const etagColumn = columns.some(column => column.name === 'original_etag');
  return versionColumn && etagColumn ? 'present' : versionColumn || etagColumn ? 'incomplete' : 'legacy';
}

export function preparePrivateStagePartOriginalPinCheck(db) {
  const guard = db.prepare(`SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'latex_private_creation_original_pin'
    AND tbl_name = 'latex_private_creation_release_claims'`);
  return () => triggerSQL(guard.get()?.sql) === triggerSQL(stageOriginalPinGuard);
}

export function installPrivateStagePartClaimSchema(db) {
  if (!db.isTransaction) throw new TypeError('Stage part claim setup requires a SQLite transaction.');
  db.exec(latexPrivateStagePartClaimSchema);
  const columns = privateStagePartOriginalPinColumns(db);
  if (columns === 'incomplete') throw new Error('Private stage original generation columns are incomplete.');
  if (columns === 'legacy') db.exec(`
    ALTER TABLE latex_private_creation_release_claims ADD COLUMN original_version TEXT;
    ALTER TABLE latex_private_creation_release_claims ADD COLUMN original_etag TEXT
      CHECK((original_version IS NULL) = (original_etag IS NULL));
  `);
  db.exec(stageOriginalPinGuard);
}

const stageClosureTriggers = [
  ['latex_private_creation_closed_write', 'latex_private_asset_write_attempts', latexPrivateCreationClosedAttemptSchema],
  ['latex_private_creation_closed_confirmation', 'latex_private_creation_parts', latexPrivateCreationClosedConfirmationSchema],
  ['latex_private_creation_closed_promotion', 'latex_private_creation_stages', latexPrivateCreationClosedPromotionSchema],
].map(([name, table, sql]) => [name, table, triggerSQL(sql)]);

export function preparePrivateStageClosureGuardCheck(db) {
  const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = ? AND tbl_name = ?");
  return () => stageClosureTriggers.every(([name, table, sql]) => triggerSQL(guard.get(name, table)?.sql) === sql);
}

export function privateCreationRecords(db) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='latex_private_creation_projects'").get();
  const selected = exists && db.prepare('SELECT 1 FROM latex_private_creation_projects WHERE project_id=?');
  const reserved = exists && db.prepare('SELECT 1 FROM latex_private_creation_stages WHERE owner_id=? AND operation_id=?');
  return {
    projectEnabled: (projectId) => Boolean(selected && selected.get(projectId)),
    operationReserved: (ownerId, operationId) => Boolean(reserved && reserved.get(ownerId, operationId)),
  };
}

function sourceLimit(kind) {
  return kind === 'oauth' ? maxMcpWorkspaceInputBytes : maxRoomUpdateBytes;
}

function assetDescriptor(assetId, { bytes, sha256: digest }) {
  return { kind: 'private-asset-v1', assetId, sha256: digest, bytes };
}

function manifest(input, projectTitle, channel) {
  const title = projectTitle(input?.title);
  if (!shape(input, ['title', 'main', 'engine', 'files'], ['folders', 'publicFont', 'regenerateBibliography']) ||
      !title || !engines.includes(input.engine) || typeof input.main !== 'string' || !texFile(input.main) ||
      !Array.isArray(input.files) || input.files.length < 2 || input.files.length > projectFileLimit ||
      (input.folders !== undefined && (!Array.isArray(input.folders) || input.folders.length > projectFileLimit ||
        input.folders.some((path) => typeof path !== 'string' || !path.isWellFormed()))) ||
      (input.publicFont !== undefined && !publicFontVersion(input.publicFont)) ||
      (input.regenerateBibliography !== undefined && typeof input.regenerateBibliography !== 'boolean')) invalid();
  const files = Object.create(null);
  const specs = new Map();
  let assetBytes = 0;
  let textBytes = 0;
  const inlineSource = new Map();
  for (const entry of input.files) {
    if (!shape(entry, ['path', 'kind', 'bytes', 'sha256']) || typeof entry.path !== 'string' || !entry.path.isWellFormed() ||
        specs.has(entry.path) || !Number.isSafeInteger(entry.bytes) || typeof entry.sha256 !== 'string' || !sha256.test(entry.sha256)) invalid();
    const { path, kind, bytes, sha256: contentHash } = entry;
    if (kind === 'text' && bytes >= 0 && bytes <= textByteLimit) {
      textBytes += bytes;
      inlineSource.set(`${contentHash}:${bytes}`, bytes);
      files[path] = '';
    } else if (kind === 'asset' && !textFile(path) && bytes > 0 && bytes <= privateAssetMaxBytes) {
      assetBytes += bytes;
      files[path] = assetDescriptor('placeholder', entry);
    } else invalid();
    specs.set(path, { path, kind, bytes, sha256: contentHash });
  }
  if (!assetBytes || textBytes > sourceLimit(channel) || textBytes + assetBytes > projectByteLimit ||
      typeof files[input.main] !== 'string') invalid();
  const folders = sorted(input.folders ?? []);
  try { validateFiles(files, folders); }
  catch { invalid(); }
  const value = JSON.stringify({ title, main: input.main, engine: input.engine, folders,
    ...(input.publicFont && { publicFont: input.publicFont }), regenerateBibliography: input.regenerateBibliography === true,
    files: sorted(specs.keys()).map((path) => specs.get(path)) });
  if (Buffer.byteLength(value) > maxPrivateCreationManifestBytes) invalid();
  // Initial snapshot quota counts each distinct text body once within the new project.
  const initialBytes = assetBytes + [...inlineSource.values()].reduce((total, bytes) => total + bytes, 0);
  return { value, digest: hash(value), assetBytes, initialBytes, assets: [...specs.values()].filter(({ kind }) => kind === 'asset') };
}

export function readStoredPrivateCreationManifest(value, digest, channel) {
  if (!['browser', 'oauth'].includes(channel) || typeof value !== 'string' ||
      Buffer.byteLength(value) > maxPrivateCreationManifestBytes || typeof digest !== 'string' || !sha256.test(digest)) return null;
  try {
    const plan = manifest(JSON.parse(value), canonicalProjectTitle, channel);
    return plan.value === value && plan.digest === digest ? plan : null;
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'private-creation-input') return null;
    throw error;
  }
}

function sourceTexts(input) {
  if (!Array.isArray(input) || !input.length || input.length > projectFileLimit) invalid();
  const texts = new Map();
  let bytes = 0;
  for (const row of input) {
    if (!shape(row, ['path', 'text']) || typeof row.path !== 'string' || row.path.length > 240 ||
        typeof row.text !== 'string' || row.text.length > textByteLimit || !row.text.isWellFormed() || texts.has(row.path)) invalid();
    bytes += Buffer.byteLength(row.text);
    if (bytes > maxRoomUpdateBytes) invalid();
    texts.set(row.path, row.text);
  }
  return texts;
}

function encodeSource(project, channel) {
  const doc = new Y.Doc();
  try {
    putProject(doc, project);
    const bytes = Y.encodeStateAsUpdate(doc);
    if (bytes.byteLength > sourceLimit(channel)) reject('project-template-too-large', 'The initial source exceeds the saved project limit.');
    return bytes;
  } finally { doc.destroy(); }
}

function ready(part) {
  return part.r2_version !== null && part.etag !== null;
}

export function preparePrivateProjectCreation(db, { policy, authority, transaction, now, projectTitle, authorizeAllocation, writeAttempts, requireMcpProjectIncluded,
  stageBalance }) {
  const sessions = prepareAccountSessionRead(db);
  const stageSource = `SELECT stage.*, closed.stage_id AS closed_stage FROM latex_private_creation_stages AS stage
    LEFT JOIN latex_private_creation_stage_closures AS closed ON closed.stage_id = stage.id`;
  const stage = db.prepare(`${stageSource} WHERE stage.id=?`);
  const byOperation = db.prepare(`${stageSource} WHERE stage.owner_id=? AND stage.operation_id=?`);
  const part = db.prepare('SELECT * FROM latex_private_creation_parts WHERE id=?');
  const parts = db.prepare('SELECT * FROM latex_private_creation_parts WHERE stage_id=? ORDER BY path');
  // At the slot limit the request is refused. Below it the bounded sum includes every pending reservation.
  const pendingOwner = db.prepare(`SELECT count(*) AS stages, coalesce(sum(bytes),0) AS bytes FROM (
    SELECT bytes FROM latex_private_creation_stages WHERE promoted_project_id IS NULL AND owner_id=? LIMIT ${maxPendingOwnerStages}
  )`);
  const pendingService = db.prepare(`SELECT count(*) AS stages, coalesce(sum(bytes),0) AS bytes FROM (
    SELECT bytes FROM latex_private_creation_stages WHERE promoted_project_id IS NULL LIMIT ${maxPendingServiceStages}
  )`);
  const existingCreation = db.prepare('SELECT 1 FROM latex_project_creations WHERE owner_id=? AND operation_id=?');
  const deletedCreation = db.prepare('SELECT 1 FROM latex_deleted_projects WHERE creator_id=? AND creation_operation_id=?');
  const insertStage = db.prepare(`INSERT INTO latex_private_creation_stages
    (id,owner_id,operation_id,channel,binding_digest,manifest,manifest_digest,bytes,expires_at) VALUES (?,?,?,?,?,?,?,?,?)`);
  const insertPart = db.prepare('INSERT INTO latex_private_creation_parts (id,stage_id,path,bytes,sha256) VALUES (?,?,?,?,?)');
  const confirmPart = db.prepare('UPDATE latex_private_creation_parts SET r2_version=?,etag=? WHERE id=? AND r2_version IS NULL');
  const markPromoted = db.prepare(`UPDATE latex_private_creation_stages SET promoted_project_id=?
    WHERE id=? AND promoted_project_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM latex_private_creation_stage_closures AS closed WHERE closed.stage_id = latex_private_creation_stages.id
    )`);
  const selectProject = db.prepare('INSERT INTO latex_private_creation_projects (project_id) VALUES (?)');
  const adoptPart = db.prepare(`INSERT INTO latex_private_assets
    (project_id,id,path,actor_id,session_digest,operation_id,base_revision,base_snapshot_id,base_history_id,bytes,sha256,expires_at,r2_version,etag)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,?)`);
  const prepared = new WeakMap();
  const allowsManaged = ({ accountId, clientId }) => policy.accountIds.has(accountId) && policy.nativeClientIds.has(clientId);

  function withCredential(credential, action, denied = unavailable) {
    if (shape(credential, ['kind', 'sessionToken', 'checkpointOwner']) && credential.kind === 'browser') {
      if (typeof credential.checkpointOwner !== 'string') return denied();
      return transaction('BEGIN IMMEDIATE', () => {
        const principal = sessions.current(credential.sessionToken, now());
        if (!policy.accountIds.has(principal?.accountId) || principal.checkpointOwner !== credential.checkpointOwner) return denied();
        return action({ kind: 'browser', accountId: principal.accountId, binding: digest(['private-create-browser-v1', principal.hash]), checkpointOwner: credential.checkpointOwner });
      });
    }
    if (shape(credential, ['kind', 'scope']) && credential.kind === 'oauth') {
      const grant = currentMcpProjectCreateApproval(db, credential.scope);
      if (!grant || !allowsManaged(grant)) return denied();
      return action({ kind: 'oauth', accountId: grant.accountId, grantId: grant.grantId,
        binding: digest(['private-create-oauth-v1', grant.accountId, grant.resource, grant.grantId, grant.clientId, grant.epoch]),
        checkpointOwner: digest(['mcp-create-project', grant.accountId, 'oauth', grant.grantId], 'base64url') });
    }
    return denied();
  }

  function operation(bearer, operationId) {
    if (!id(operationId)) invalid();
    return bearer.kind === 'browser' ? operationId : digest([bearer.checkpointOwner, operationId], 'base64url');
  }

  function belongs(row, bearer) {
    return row && row.owner_id === bearer.accountId && row.channel === bearer.kind && row.binding_digest === bearer.binding;
  }

  function checkPromotedProject(row, bearer) {
    if (bearer.kind === 'oauth' && row.promoted_project_id) requireMcpProjectIncluded?.(bearer.grantId, row.promoted_project_id);
  }

  function reservation(row) {
    const replayed = Boolean(row.promoted_project_id);
    return { stageId: row.id, expiresAt: new Date(row.expires_at).toISOString(), status: replayed ? 'committed' : 'reserved',
      uploads: replayed ? [] : parts.all(row.id).map(({ id, path, bytes, sha256, r2_version }) => ({ uploadId: id, path, bytes, sha256,
        ...(r2_version !== null && { ready: true }) })) };
  }

  function reserve(credential, input, { reportExpired = false } = {}) {
    if (!shape(input, ['operationId', 'manifest'])) invalid();
    return withCredential(credential, (bearer) => {
      const operationId = operation(bearer, input.operationId);
      const plan = manifest(input.manifest, projectTitle, bearer.kind);
      if (deletedCreation.get(bearer.accountId, operationId)) reject('project-deleted', 'The project created by this operation was deleted.');
      const previous = byOperation.get(bearer.accountId, operationId);
      if (previous) {
        if (!belongs(previous, bearer)) conflict();
        checkPromotedProject(previous, bearer);
        if (previous.manifest_digest !== plan.digest) conflict();
        if (!previous.promoted_project_id && (previous.closed_stage || previous.expires_at <= now())) {
          if (reportExpired && bearer.kind === 'browser') reject('private-creation-stage-expired', 'The private creation reservation has expired.');
          unavailable();
        }
        return reservation(previous);
      }
      if (existingCreation.get(bearer.accountId, operationId)) conflict();
      const projectedOwner = stageBalance?.readPending(bearer.accountId);
      const projectedService = projectedOwner && stageBalance.readPending();
      const owner = projectedService ? projectedOwner : pendingOwner.get(bearer.accountId);
      const service = projectedService ?? pendingService.get();
      if (owner.stages >= maxPendingOwnerStages || service.stages >= maxPendingServiceStages ||
          plan.assetBytes > policy.maxPendingOwnerBytes - owner.bytes || plan.assetBytes > policy.maxPendingServiceBytes - service.bytes) {
        reject('private-asset-limit', 'The private creation reservation limit has been reached.');
      }
      // Avoid a guaranteed commit refusal before reserving or uploading any object.
      // Keep the installed charge at assetBytes until the snapshot transaction.
      authorizeAllocation?.(bearer.accountId, plan.initialBytes);
      const stageId = randomUUID();
      insertStage.run(stageId, bearer.accountId, operationId, bearer.kind, bearer.binding, plan.value, plan.digest, plan.assetBytes, now() + reservationMs);
      // Existing project uploads use plain UUIDs. The shared bucket key space stays disjoint.
      for (const asset of plan.assets) {
        const uploadId = 'create-' + randomUUID();
        insertPart.run(uploadId, stageId, asset.path, asset.bytes, asset.sha256);
        writeAttempts?.register(uploadId, asset.bytes, asset.sha256);
      }
      return reservation(stage.get(stageId));
    });
  }

  function uploadDecision(credential, input, observedWriteReceipt) {
    const scope = privateAssetControlAction(input);
    if (!scope || !uploadActions.has(scope.action)) return null;
    return withCredential(credential, (bearer) => {
      const asset = part.get(scope.uploadId);
      const row = asset && stage.get(asset.stage_id);
      if (!belongs(row, bearer) || row.promoted_project_id || row.closed_stage || row.expires_at <= now()) return null;
      const expected = { key: 'staged/' + asset.id, bytes: asset.bytes, sha256: asset.sha256,
        ...(ready(asset) && { r2Version: asset.r2_version, etag: asset.etag }) };
      if (scope.action === 'begin-upload') return writeAttempts?.authorize(scope, expected) ?? null;
      if (scope.action === 'authorize-upload') return writeAttempts ? writeAttempts.authorize(scope, expected) : expected;
      const material = [row.owner_id, row.channel, row.binding_digest, row.id, row.operation_id, row.manifest_digest,
        row.expires_at, asset.id, asset.path, expected.key, asset.bytes, asset.sha256];
      if (scope.action === 'authorize-confirm') return { ...expected, intent: authority.sign('private-create-upload', material) };
      if (!authority.verify(scope.intent, 'private-create-upload', material) ||
          Object.entries(expected).some(([field, value]) => scope.observed[field] !== value)) return null;
      if (!ready(asset)) confirmPart.run(scope.observed.r2Version, scope.observed.etag, asset.id);
      if (observedWriteReceipt) writeAttempts?.settleConfirmed(asset.id, observedWriteReceipt);
      return { ...scope.observed, assetId: asset.id };
    }, () => null);
  }

  function commit(credential, input, labels, createProject) {
    if (!shape(input, ['stageId', 'operationId', 'texts']) || !id(input.stageId)) invalid();
    const texts = sourceTexts(input.texts);
    return withCredential(credential, (bearer) => {
      const operationId = operation(bearer, input.operationId);
      const row = stage.get(input.stageId);
      if (!belongs(row, bearer)) unavailable();
      checkPromotedProject(row, bearer);
      if (row.operation_id !== operationId) conflict();
      const plan = JSON.parse(row.manifest);
      const uploads = parts.all(row.id);
      const byPath = new Map(uploads.map((asset) => [asset.path, asset]));
      const files = Object.create(null);
      let textCount = 0;
      for (const spec of plan.files) {
        if (spec.kind === 'text') {
          const text = texts.get(spec.path);
          if (typeof text !== 'string' || Buffer.byteLength(text) !== spec.bytes || hash(text) !== spec.sha256) conflict();
          files[spec.path] = text;
          textCount += 1;
        } else {
          const asset = byPath.get(spec.path);
          if (!asset || asset.bytes !== spec.bytes || asset.sha256 !== spec.sha256) unavailable();
          files[spec.path] = assetDescriptor(asset.id, asset);
        }
      }
      if (textCount !== texts.size) conflict();
      const { title, main, engine, folders, publicFont, regenerateBibliography } = plan;
      const sourceIdentity = digest(['private-create-source-v1', row.id, row.manifest_digest, uploads.map(({ path, id }) => [path, id])]);
      const actor = bearer.kind === 'oauth' ? { kind: 'oauth', grantId: bearer.grantId, name: labels?.name, displayName: labels?.displayName } : undefined;
      const ticket = {};
      prepared.set(ticket, { row, uploads });
      try {
        return createProject({ operationId, checkpointOwner: bearer.checkpointOwner, input: { title }, sourceIdentity,
          buildSource() {
            if (row.promoted_project_id || row.closed_stage || row.expires_at <= now()) unavailable();
            if (uploads.some((asset) => !ready(asset))) reject('private-asset-unavailable', 'The staged attachments still need confirmation.');
            return encodeSource({ title, files, main, engine, folders, publicFont, regenerateBibliography }, bearer.kind);
          } }, () => ({ accountId: bearer.accountId }), { withinTransaction: true, actor, privateCreationTicket: ticket });
      } finally { prepared.delete(ticket); }
    });
  }

  return {
    reserve, uploadDecision, commit, allowsManaged,
    allowsBrowser(accountId) { return policy.accountIds.has(accountId); },
    admits(ticket) { return prepared.has(ticket); },
    verifyReferences(ticket, references) {
      const plan = prepared.get(ticket);
      if (!plan || references.length !== plan.uploads.length || plan.uploads.some((asset) => !references.some((ref) =>
        ref.path === asset.path && ref.assetId === asset.id && ref.bytes === asset.bytes && ref.sha256 === asset.sha256))) unavailable();
    },
    promote(ticket, { projectId, snapshotId, revision, historyId }) {
      const plan = prepared.get(ticket);
      if (!plan || !db.isTransaction || revision !== 1 || !historyId || markPromoted.run(projectId, plan.row.id).changes !== 1) unavailable();
      selectProject.run(projectId);
      for (const asset of plan.uploads) adoptPart.run(projectId, asset.id, asset.path, plan.row.owner_id, plan.row.binding_digest,
        'private-create:' + asset.id, revision, snapshotId, historyId, asset.bytes, asset.sha256, asset.r2_version, asset.etag);
    },
  };
}
