import { createHash } from 'node:crypto';
import { privateAssetMaxBytes } from '../src/latex/privateAssetReference.js';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const isId = value => typeof value === 'string' && idPattern.test(value);
const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;

export const latexPrivateRetirementSchema = `
  CREATE TABLE IF NOT EXISTS latex_private_asset_retirement_projects (
    project_id TEXT PRIMARY KEY REFERENCES latex_deleted_projects(project_id) DEFERRABLE INITIALLY DEFERRED,
    owner_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 0),
    retired_at INTEGER NOT NULL CHECK (retired_at >= 0),
    UNIQUE(project_id, owner_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_asset_retirements (
    object_id TEXT PRIMARY KEY CHECK(length(object_id) BETWEEN 1 AND 128 AND object_id NOT GLOB '*[^A-Za-z0-9_-]*'),
    project_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND ${privateAssetMaxBytes}),
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
    r2_version TEXT,
    etag TEXT,
    upload_expires_at INTEGER NOT NULL CHECK(upload_expires_at >= 0),
    state TEXT NOT NULL CHECK(
      (state = 'pending-observed' AND r2_version IS NOT NULL AND etag IS NOT NULL) OR
      (state = 'pending-unobserved' AND r2_version IS NULL AND etag IS NULL)
    ),
    FOREIGN KEY (project_id, owner_id) REFERENCES latex_private_asset_retirement_projects(project_id, owner_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS latex_private_asset_retirements_by_owner ON latex_private_asset_retirements(owner_id, object_id);
  CREATE INDEX IF NOT EXISTS latex_deleted_projects_by_owner ON latex_deleted_projects(owner_id, project_id);
`;

const confirmedReleaseTable = 'latex_private_confirmed_attachment_release_claims';
const otherReleaseClaims = [
  ['upload_claim', 'latex_private_upload_release_claims'],
  ['retirement_preparation', 'latex_private_asset_retirement_preparations'],
  ['retirement_receipt', 'latex_private_asset_retirement_receipts'],
];
const confirmedReleaseExclusions = otherReleaseClaims.map(([name, table]) => `
  CREATE TRIGGER IF NOT EXISTS latex_${name}_excludes_confirmed_attachment_claim
  BEFORE INSERT ON ${table}
  WHEN EXISTS (SELECT 1 FROM ${confirmedReleaseTable} WHERE object_id = NEW.object_id)
  BEGIN
    SELECT RAISE(ABORT, 'confirmed attachment release claim already owns this object');
  END;`).join('\n');

export const latexPrivateRetirementReceiptSchema = `
  CREATE TABLE IF NOT EXISTS latex_private_asset_retirement_receipts (
    object_id TEXT PRIMARY KEY REFERENCES latex_private_asset_retirements(object_id),
    attempt_id TEXT NOT NULL,
    identity_sha256 TEXT NOT NULL CHECK(length(identity_sha256) = 64),
    charge_sha256 TEXT NOT NULL CHECK(length(charge_sha256) = 64),
    namespace_sha256 TEXT NOT NULL CHECK(length(namespace_sha256) = 64),
    writer_sha256 TEXT NOT NULL CHECK(length(writer_sha256) = 64),
    backup_sha256 TEXT NOT NULL CHECK(length(backup_sha256) = 64),
    marker_sha256 TEXT NOT NULL CHECK(length(marker_sha256) = 64),
    marker_version TEXT NOT NULL,
    marker_etag TEXT NOT NULL CHECK(length(marker_etag) = 32),
    confirmed_at INTEGER NOT NULL CHECK(confirmed_at >= 0)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_upload_release_claims (
    object_id TEXT PRIMARY KEY REFERENCES latex_private_upload_closures(object_id),
    identity_sha256 TEXT NOT NULL CHECK(length(identity_sha256) = 64),
    charge_sha256 TEXT NOT NULL CHECK(length(charge_sha256) = 64),
    namespace_sha256 TEXT NOT NULL CHECK(length(namespace_sha256) = 64),
    attempt_id TEXT NOT NULL,
    original_version TEXT,
    original_etag TEXT,
    prepared_at INTEGER NOT NULL CHECK(prepared_at >= 0),
    writer_sha256 TEXT CHECK(length(writer_sha256) = 64),
    backup_sha256 TEXT CHECK(length(backup_sha256) = 64),
    marker_sha256 TEXT CHECK(length(marker_sha256) = 64),
    marker_version TEXT,
    marker_etag TEXT CHECK(length(marker_etag) = 32),
    confirmed_at INTEGER,
    CHECK((original_version IS NULL) = (original_etag IS NULL)),
    CHECK((confirmed_at IS NULL AND writer_sha256 IS NULL AND backup_sha256 IS NULL AND marker_sha256 IS NULL
        AND marker_version IS NULL AND marker_etag IS NULL) OR
      (confirmed_at IS NOT NULL AND confirmed_at >= prepared_at AND writer_sha256 IS NOT NULL AND backup_sha256 IS NOT NULL
        AND marker_sha256 IS NOT NULL AND marker_version IS NOT NULL AND marker_etag IS NOT NULL))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_asset_retirement_preparations (
    object_id TEXT PRIMARY KEY REFERENCES latex_private_asset_retirements(object_id),
    identity_sha256 TEXT NOT NULL CHECK(length(identity_sha256) = 64 AND length(CAST(identity_sha256 AS BLOB)) = 64
      AND identity_sha256 NOT GLOB '*[^a-f0-9]*'),
    charge_sha256 TEXT NOT NULL CHECK(length(charge_sha256) = 64 AND length(CAST(charge_sha256 AS BLOB)) = 64
      AND charge_sha256 NOT GLOB '*[^a-f0-9]*'),
    namespace_sha256 TEXT NOT NULL CHECK(length(namespace_sha256) = 64 AND length(CAST(namespace_sha256 AS BLOB)) = 64
      AND namespace_sha256 NOT GLOB '*[^a-f0-9]*'),
    attempt_id TEXT NOT NULL CHECK(length(attempt_id) BETWEEN 1 AND 128 AND instr(attempt_id, char(0)) = 0
      AND attempt_id NOT GLOB '*[^A-Za-z0-9_-]*'),
    original_version TEXT CHECK(length(original_version) BETWEEN 1 AND 128 AND instr(original_version, char(0)) = 0
      AND original_version NOT GLOB '*[^A-Za-z0-9_.:-]*'),
    original_etag TEXT CHECK(length(original_etag) = 32 AND length(CAST(original_etag AS BLOB)) = 32
      AND original_etag NOT GLOB '*[^a-f0-9]*'),
    prepared_at INTEGER NOT NULL CHECK(prepared_at BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER}),
    CHECK((original_version IS NULL) = (original_etag IS NULL))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${confirmedReleaseTable} (
    object_id TEXT PRIMARY KEY REFERENCES latex_private_confirmed_attachment_seals(object_id),
    identity_sha256 TEXT NOT NULL CHECK(length(identity_sha256) = 64),
    charge_sha256 TEXT NOT NULL CHECK(length(charge_sha256) = 64),
    namespace_sha256 TEXT NOT NULL CHECK(length(namespace_sha256) = 64),
    attempt_id TEXT NOT NULL,
    original_version TEXT NOT NULL,
    original_etag TEXT NOT NULL CHECK(length(original_etag) = 32),
    prepared_at INTEGER NOT NULL CHECK(prepared_at >= 0),
    writer_sha256 TEXT CHECK(length(writer_sha256) = 64),
    backup_sha256 TEXT CHECK(length(backup_sha256) = 64),
    marker_sha256 TEXT CHECK(length(marker_sha256) = 64),
    marker_version TEXT,
    marker_etag TEXT CHECK(length(marker_etag) = 32),
    confirmed_at INTEGER,
    CHECK((confirmed_at IS NULL AND writer_sha256 IS NULL AND backup_sha256 IS NULL AND marker_sha256 IS NULL
        AND marker_version IS NULL AND marker_etag IS NULL) OR
      (confirmed_at IS NOT NULL AND confirmed_at >= prepared_at AND writer_sha256 IS NOT NULL AND backup_sha256 IS NOT NULL
        AND marker_sha256 IS NOT NULL AND marker_version IS NOT NULL AND marker_etag IS NOT NULL))
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS latex_confirmed_attachment_claim_excludes_other_releases
  BEFORE INSERT ON ${confirmedReleaseTable}
  WHEN ${otherReleaseClaims.map(([, table]) => `EXISTS (SELECT 1 FROM ${table} WHERE object_id = NEW.object_id)`).join('\n    OR ')}
  BEGIN
    SELECT RAISE(ABORT, 'another release claim already owns this object');
  END;
  ${confirmedReleaseExclusions}
  CREATE TRIGGER IF NOT EXISTS latex_retirement_receipt_excludes_upload_claim
  BEFORE INSERT ON latex_private_asset_retirement_receipts
  WHEN EXISTS (SELECT 1 FROM latex_private_upload_release_claims WHERE object_id = NEW.object_id)
  BEGIN
    SELECT RAISE(ABORT, 'ordinary release claim already owns this object');
  END;
  CREATE TRIGGER IF NOT EXISTS latex_upload_claim_excludes_retirement_receipt
  BEFORE INSERT ON latex_private_upload_release_claims
  WHEN EXISTS (SELECT 1 FROM latex_private_asset_retirement_receipts WHERE object_id = NEW.object_id)
  BEGIN
    SELECT RAISE(ABORT, 'retirement receipt already owns this object');
  END;
  CREATE TRIGGER IF NOT EXISTS latex_retirement_preparation_excludes_upload_claim
  BEFORE INSERT ON latex_private_asset_retirement_preparations
  WHEN EXISTS (SELECT 1 FROM latex_private_upload_release_claims WHERE object_id = NEW.object_id)
  BEGIN
    SELECT RAISE(ABORT, 'ordinary release claim already owns this object');
  END;
  CREATE TRIGGER IF NOT EXISTS latex_upload_claim_excludes_retirement_preparation
  BEFORE INSERT ON latex_private_upload_release_claims
  WHEN EXISTS (SELECT 1 FROM latex_private_asset_retirement_preparations WHERE object_id = NEW.object_id)
  BEGIN
    SELECT RAISE(ABORT, 'retirement preparation already owns this object');
  END;
  CREATE TRIGGER IF NOT EXISTS latex_retirement_preparation_excludes_receipt
  BEFORE INSERT ON latex_private_asset_retirement_preparations
  WHEN EXISTS (SELECT 1 FROM latex_private_asset_retirement_receipts WHERE object_id = NEW.object_id)
  BEGIN
    SELECT RAISE(ABORT, 'retirement receipt already owns this object');
  END;
  CREATE TRIGGER IF NOT EXISTS latex_retirement_receipt_matches_preparation
  BEFORE INSERT ON latex_private_asset_retirement_receipts
  WHEN EXISTS (
    SELECT 1 FROM latex_private_asset_retirement_preparations AS preparation
    WHERE preparation.object_id = NEW.object_id
      AND (NEW.identity_sha256 IS NOT preparation.identity_sha256 OR NEW.charge_sha256 IS NOT preparation.charge_sha256
        OR NEW.namespace_sha256 IS NOT preparation.namespace_sha256 OR NEW.attempt_id IS NOT preparation.attempt_id
        OR NEW.confirmed_at < preparation.prepared_at)
  )
  BEGIN
    SELECT RAISE(ABORT, 'retirement receipt does not match its preparation');
  END;
`;

export function privateOrdinaryChargeFingerprint({ objectId, ownerId, projectId, bytes, sha256, uploadExpiresAt }) {
  return createHash('sha256').update(JSON.stringify(['fellow-era/private-ordinary-upload-charge/v1',
    objectId, ownerId, projectId, bytes, sha256, uploadExpiresAt,
  ])).digest('hex');
}

export function privateConfirmedAttachmentChargeFingerprint({ objectId, ownerId, projectId, bytes, sha256, uploadExpiresAt, r2Version, etag }) {
  return createHash('sha256').update(JSON.stringify(['fellow-era/private-confirmed-attachment-charge/v1',
    objectId, ownerId, projectId, bytes, sha256, uploadExpiresAt, r2Version, etag,
  ])).digest('hex');
}

export function privateRetirementChargeFingerprint(object, deletion) {
  return createHash('sha256').update(JSON.stringify(['fellow-era/private-retirement-charge/v1',
    object.objectId, object.ownerId, object.projectId, object.bytes, object.sha256, object.state,
    object.r2Version, object.etag, object.uploadExpiresAt, deletion.operationId, deletion.revision, deletion.retiredAt,
  ])).digest('hex');
}

export function prepareLatexPrivateRetirement(db, { now = Date.now } = {}) {
  const live = db.prepare('SELECT owner_id AS ownerId, revision FROM latex_projects WHERE id = ?');
  const deleted = db.prepare(`
    SELECT owner_id AS ownerId, operation_id AS operationId, revision
    FROM latex_deleted_projects WHERE project_id = ?
  `);
  const recorded = db.prepare(`
    SELECT project_id AS projectId, owner_id AS ownerId, operation_id AS operationId, revision, retired_at AS retiredAt
    FROM latex_private_asset_retirement_projects WHERE project_id = ?
  `);
  const mark = db.prepare(`
    INSERT INTO latex_private_asset_retirement_projects (project_id, owner_id, operation_id, revision, retired_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  // An older database may never have enabled private attachments. Existing allocations still count after the pilot is disabled.
  const hasAssets = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='latex_private_assets'").get();
  const captureAssets = hasAssets && db.prepare(`
    INSERT INTO latex_private_asset_retirements
      (object_id, project_id, owner_id, bytes, sha256, r2_version, etag, upload_expires_at, state)
    SELECT id, project_id, ?, bytes, sha256, r2_version, etag, expires_at,
      CASE WHEN r2_version IS NULL THEN 'pending-unobserved' ELSE 'pending-observed' END
    FROM latex_private_assets WHERE project_id = ?
  `);
  const usage = db.prepare(`
    SELECT count(*) AS objects, coalesce(sum(bytes), 0) AS bytes,
      count(*) FILTER (WHERE state = 'pending-unobserved') AS unobservedObjects,
      coalesce(sum(bytes) FILTER (WHERE state = 'pending-unobserved'), 0) AS unobservedBytes
    FROM latex_private_asset_retirements
    WHERE owner_id = ? AND state IN ('pending-observed', 'pending-unobserved')
  `);
  const pending = db.prepare(`
    SELECT asset.object_id AS objectId, 'staged/' || asset.object_id AS key, asset.project_id AS projectId,
      asset.bytes, asset.sha256, asset.r2_version AS r2Version, asset.etag,
      asset.upload_expires_at AS uploadExpiresAt, asset.state,
      retirement.operation_id AS operationId, retirement.revision, retirement.retired_at AS retiredAt
    FROM latex_private_asset_retirements AS asset
    JOIN latex_private_asset_retirement_projects AS retirement USING (project_id, owner_id)
    WHERE asset.owner_id = ? AND asset.object_id > ? AND asset.state IN ('pending-observed', 'pending-unobserved')
    ORDER BY asset.object_id LIMIT ?
  `);

  return {
    recordProjectDeletion({ projectId, ownerId, operationId, revision }) {
      if (!db.isTransaction) throw new Error('Private asset retirement requires the project deletion transaction.');
      if (![projectId, ownerId, operationId].every(isId) || !nonnegativeInteger(revision)) {
        throw new TypeError('Private asset retirement requires the exact project deletion.');
      }
      const project = live.get(projectId);
      const previous = recorded.get(projectId);
      const target = project ?? (previous && deleted.get(projectId));
      if (target?.ownerId !== ownerId || target.revision !== revision ||
          (!project && target.operationId !== operationId) ||
          (previous && (previous.ownerId !== ownerId || previous.operationId !== operationId || previous.revision !== revision))) {
        throw new Error('Private asset retirement does not match this project deletion.');
      }
      if (previous) return { ...previous };
      const retiredAt = now();
      if (!nonnegativeInteger(retiredAt)) throw new TypeError('Private asset retirement requires a valid timestamp.');
      mark.run(projectId, ownerId, operationId, revision, retiredAt);
      captureAssets?.run(ownerId, projectId);
      return { projectId, ownerId, operationId, revision, retiredAt };
    },
    pendingOwnerUsage(ownerId) {
      if (!isId(ownerId)) throw new TypeError('Private asset usage requires an owner.');
      return { ...usage.get(ownerId) };
    },
    pendingObjects(ownerId, { after = '', limit = 100 } = {}) {
      if (!isId(ownerId) || (after !== '' && !isId(after)) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new TypeError('Private asset retirement requires an owner and a valid page.');
      }
      return pending.all(ownerId, after, limit).map(row => ({ ...row }));
    },
  };
}
