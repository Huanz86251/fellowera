import { createHash } from 'node:crypto';
import { privateAssetMaxBytes } from '../src/latex/privateAssetReference.js';
import { inspectVerifiedLatexAccountBackup } from './latex-account-backup.mjs';
import { latexPrivateUploadConfirmationGuard } from './latex-account-private-assets.mjs';
import { scanPrivateAttachmentReferences } from './latex-account-private-reference-scan.mjs';
import { prepareSealedConfirmedPrivateAttachment } from './latex-account-private-upload-closure.mjs';
import { latexPrivateUploadWriteGuard } from './latex-account-private-write-attempts.mjs';
import { inspectClosedPrivateStagePart, inspectExpiredPrivateUpload, inspectPrivateReclamationItem } from './latex-account-private-reclamation-report.mjs';
import { isRecoveryByteLimit } from './latex-account-recovery-limits.mjs';

const catalogFormat = 'fellowera-private-restore-catalog-v1';
const archiveFormat = 'fellowera-sqlite-backup-v1';
const maximumArchives = 64;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const r2VersionPattern = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etagPattern = /^[a-f0-9]{32}$/u;
const id = value => typeof value === 'string' && idPattern.test(value);
const digest = value => typeof value === 'string' && digestPattern.test(value);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const held = reason => ({ status: 'held', reason });

function hasFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

function catalogOf(value) {
  if (!hasFields(value, ['format', 'complete', 'namespaceSha256', 'lineageSha256', 'generation', 'archives']) ||
      value.format !== catalogFormat || value.complete !== true || !digest(value.namespaceSha256) ||
      !digest(value.lineageSha256) || !Number.isSafeInteger(value.generation) || value.generation < 1 ||
      !Array.isArray(value.archives) || value.archives.length < 1 || value.archives.length > maximumArchives) return null;

  const names = new Set();
  const fingerprints = new Set();
  const archives = [];
  for (const input of value.archives) {
    if (!hasFields(input, ['id', 'format', 'bytes', 'sha256']) || !id(input.id) || input.format !== archiveFormat ||
        !isRecoveryByteLimit(input.bytes) ||
        !digest(input.sha256) || names.has(input.id) || fingerprints.has(input.sha256)) return null;
    names.add(input.id);
    fingerprints.add(input.sha256);
    archives.push({ id: input.id, format: input.format, bytes: input.bytes, sha256: input.sha256 });
  }
  archives.sort((first, second) => first.id < second.id ? -1 : 1);
  return { format: value.format, complete: true, namespaceSha256: value.namespaceSha256, lineageSha256: value.lineageSha256,
    generation: value.generation, archives };
}

export function privateRetirementRestoreCatalogDigest(catalog) {
  const validated = catalogOf(catalog);
  if (!validated) throw new TypeError('A complete private retirement restore catalog is required.');
  return hash(validated);
}

function normalizeTrigger(sql) {
  return sql.trim().replace(/^CREATE TRIGGER IF NOT EXISTS /u, 'CREATE TRIGGER ').replace(/;$/u, '').replace(/\s+/gu, ' ');
}

function hasOrdinaryUploadClosure(db, objectId, identitySha256, expected) {
  const schema = db.prepare('SELECT sql FROM sqlite_schema WHERE type = ? AND name = ? AND tbl_name = ?');
  if (!schema.get('table', 'latex_private_upload_closures', 'latex_private_upload_closures')) return false;
  const confirmed = schema.get('trigger', 'latex_private_upload_closed_confirmation', 'latex_private_assets')?.sql;
  const tracked = schema.get('trigger', 'latex_private_upload_closed_write', 'latex_private_asset_write_attempts')?.sql;
  if (typeof confirmed !== 'string' || typeof tracked !== 'string' ||
      normalizeTrigger(confirmed) !== normalizeTrigger(latexPrivateUploadConfirmationGuard) ||
      normalizeTrigger(tracked) !== normalizeTrigger(latexPrivateUploadWriteGuard)) return false;

  const closed = db.prepare('SELECT identity_sha256 AS identity, closed_at AS at FROM latex_private_upload_closures WHERE object_id = ?').get(objectId);
  if (closed?.identity !== identitySha256 || !Number.isSafeInteger(closed.at) || closed.at < 0) return false;
  const live = inspectExpiredPrivateUpload(db, objectId, closed.at);
  if (live) return live.identitySha256 === identitySha256 && live.object.bytes === expected.bytes && live.object.sha256 === expected.sha256;
  const retired = inspectPrivateReclamationItem(db, objectId);
  return retired?.object.state === 'pending-unobserved' && retired.object.bytes === expected.bytes &&
    retired.object.sha256 === expected.sha256 && retired.object.uploadExpiresAt <= closed.at && retired.deletion.retiredAt >= closed.at;
}

function hasConfirmedAttachmentClosure(db, objectId, identitySha256, expected) {
  const sealed = prepareSealedConfirmedPrivateAttachment(db)(objectId, identitySha256, { allowRetired: true });
  const object = sealed?.object;
  return Boolean(object && sealed.closedAt === expected.closedAt && object.projectId === expected.projectId &&
    object.ownerId === expected.ownerId && object.bytes === expected.bytes && object.sha256 === expected.sha256 &&
    object.r2Version === expected.r2Version && object.etag === expected.etag);
}

function inspectArchive(db, objectId, identitySha256, closure, stage, confirmed) {
  if (confirmed) {
    if (!hasConfirmedAttachmentClosure(db, objectId, identitySha256, confirmed)) {
      return held('restore-archive-confirmed-closure-unproven');
    }
  } else if (stage) {
    const item = inspectClosedPrivateStagePart(db, { stageId: stage.stageId, objectId, identitySha256 });
    if (item?.closedAt !== stage.closedAt || item.object.bytes !== stage.bytes || item.object.sha256 !== stage.sha256) {
      return held('restore-archive-stage-closure-unproven');
    }
  } else if (closure) {
    if (!hasOrdinaryUploadClosure(db, objectId, identitySha256, closure)) return held('restore-archive-closure-unproven');
  } else {
    const item = inspectPrivateReclamationItem(db, objectId);
    if (item?.identitySha256 !== identitySha256) return held('restore-archive-retirement-unproven');
  }

  // An authenticated older writer or a stale index can leave an otherwise valid SQLite backup with a descriptor.
  const states = db.prepare(`SELECT format, payload FROM main.latex_snapshots WHERE payload IS NOT NULL
    UNION ALL SELECT 'yjs-v1', payload FROM main.latex_working_drafts`);
  const roots = scanPrivateAttachmentReferences(states.iterate(), objectId);
  if (roots.status === 'referenced') return held('restore-archive-private-root');
  if (roots.status !== 'checked') return held('restore-archive-source-unsupported');
  return roots;
}

// The caller independently seals and freezes the complete catalog and restricts restores to it.
// A ciphertext fingerprint identifies supplied archive bytes. The backup format carries no provider namespace.
export async function verifyPrivateRetirementRestoreCatalog({
  catalog, catalogSha256, namespaceSha256, lineageSha256, objectId, identitySha256, archiveFor,
  databaseByteLimit, ordinaryClosure, stageClosure, confirmedClosure,
}) {
  const validated = catalogOf(catalog);
  if (!validated) return held('restore-catalog-incomplete');
  if (!digest(catalogSha256) || hash(validated) !== catalogSha256 ||
      validated.namespaceSha256 !== namespaceSha256 || validated.lineageSha256 !== lineageSha256) return held('restore-catalog-mismatch');
  if (!id(objectId) || !digest(identitySha256) || typeof archiveFor !== 'function' ||
      (databaseByteLimit !== undefined && !isRecoveryByteLimit(databaseByteLimit))) return held('restore-catalog-input');
  if (ordinaryClosure !== undefined && (!hasFields(ordinaryClosure, ['bytes', 'sha256']) || !validClosureObject(ordinaryClosure) ||
      stageClosure !== undefined)) return held('restore-catalog-input');
  if (stageClosure !== undefined && (!hasFields(stageClosure, ['stageId', 'closedAt', 'bytes', 'sha256']) || !validClosureObject(stageClosure) ||
      !id(stageClosure.stageId) || !Number.isSafeInteger(stageClosure.closedAt) || stageClosure.closedAt < 0)) return held('restore-catalog-input');
  if (confirmedClosure !== undefined && (ordinaryClosure !== undefined || stageClosure !== undefined ||
      !hasFields(confirmedClosure, ['projectId', 'ownerId', 'closedAt', 'bytes', 'sha256', 'r2Version', 'etag']) ||
      !validClosureObject(confirmedClosure) || !id(confirmedClosure.projectId) || !id(confirmedClosure.ownerId) ||
      !Number.isSafeInteger(confirmedClosure.closedAt) || confirmedClosure.closedAt < 0 ||
      typeof confirmedClosure.r2Version !== 'string' || !r2VersionPattern.test(confirmedClosure.r2Version) ||
      typeof confirmedClosure.etag !== 'string' || !etagPattern.test(confirmedClosure.etag))) return held('restore-catalog-input');
  const closure = ordinaryClosure && { bytes: ordinaryClosure.bytes, sha256: ordinaryClosure.sha256 };
  const stage = stageClosure && { stageId: stageClosure.stageId, closedAt: stageClosure.closedAt,
    bytes: stageClosure.bytes, sha256: stageClosure.sha256 };
  const confirmed = confirmedClosure && { projectId: confirmedClosure.projectId, ownerId: confirmedClosure.ownerId,
    closedAt: confirmedClosure.closedAt, bytes: confirmedClosure.bytes, sha256: confirmedClosure.sha256,
    r2Version: confirmedClosure.r2Version, etag: confirmedClosure.etag };

  const proofs = [];
  let statesChecked = 0;
  for (const archive of validated.archives) {
    try {
      const source = archiveFor(archive.id);
      if (typeof source?.archive !== 'string' || typeof source.keyFile !== 'string') return held('restore-archive-missing');
      const proof = await inspectVerifiedLatexAccountBackup({
        archive: source.archive, keyFile: source.keyFile, expectedArchive: archive, databaseByteLimit,
      }, db => inspectArchive(db, objectId, identitySha256, closure, stage, confirmed));
      if (proof.observation.status !== 'checked') return proof.observation;
      statesChecked += proof.observation.statesChecked;
      proofs.push([archive.id, proof.archive.bytes, proof.archive.sha256, proof.observation.statesChecked]);
    } catch {
      return held('restore-archive-unverified');
    }
  }
  let proofDomain = 'fellowera-private-retirement-restore-coverage-v1';
  if (confirmed) proofDomain = 'fellowera-private-confirmed-attachment-closure-restore-coverage-v1';
  else if (stage) proofDomain = 'fellowera-private-stage-closure-restore-coverage-v1';
  else if (closure) proofDomain = 'fellowera-private-upload-closure-restore-coverage-v1';
  const scope = confirmed ?? stage ?? closure;
  return {
    status: 'verified', catalogSha256, namespaceSha256, lineageSha256, identitySha256, generation: validated.generation,
    archivesChecked: proofs.length, statesChecked,
    backupSha256: hash([proofDomain, catalogSha256, namespaceSha256, lineageSha256, objectId, identitySha256,
      ...(scope ? [scope] : []), proofs]),
  };
}

function validClosureObject({ bytes, sha256 }) {
  return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= privateAssetMaxBytes && digest(sha256);
}
