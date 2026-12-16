import { prepareConfirmedAttachmentSealGuardCheck } from './latex-account-private-assets.mjs';
import { inspectExpiredConfirmedAttachment, inspectExpiredPrivateUpload,
  inspectPrivateReclamationItem } from './latex-account-private-reclamation-report.mjs';
import { scanPrivateProjectAttachmentReferences } from './latex-account-private-reference-scan.mjs';
import { requireUnmanagedLatexMaintenance } from './latex-account-writer-lease.mjs';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const held = reason => ({ status: 'held', reason });

function inClosureTransaction(db, objectId, identitySha256, record) {
  requireUnmanagedLatexMaintenance(db);
  if (!matches(objectId, idPattern) || !matches(identitySha256, digestPattern) || db.isTransaction) {
    throw new TypeError('Upload closure requires an exact object, worklist identity and a separate transaction.');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = record();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function preparePrivateUploadClosure(db, { now = Date.now } = {}) {
  if (typeof now !== 'function') throw new TypeError('Upload closure requires a clock.');
  const existing = db.prepare(`SELECT identity_sha256 AS identitySha256, closed_at AS closedAt
    FROM latex_private_upload_closures WHERE object_id = ?`);
  const registered = db.prepare(`SELECT bytes, sha256, registered_at AS registeredAt
    FROM latex_private_asset_write_tracking WHERE object_id = ?`);
  const insert = db.prepare('INSERT INTO latex_private_upload_closures VALUES (?, ?, ?)');

  return function close({ objectId, identitySha256 }) {
    return inClosureTransaction(db, objectId, identitySha256, () => recordClosure(objectId, identitySha256));
  };

  function recordClosure(objectId, identitySha256) {
    const previous = existing.get(objectId);
    if (previous) {
      return previous.identitySha256 === identitySha256
        ? { status: 'closed', objectId, identitySha256, closedAt: previous.closedAt, replayed: true }
        : held('different-closure-identity');
    }
    const closedAt = now();
    const item = inspectExpiredPrivateUpload(db, objectId, closedAt);
    if (item?.identitySha256 !== identitySha256) return held('expired-upload-unproven');
    const registration = registered.get(objectId);
    if (registration?.bytes !== item.object.bytes || registration.sha256 !== item.object.sha256 ||
        registration.registeredAt >= item.source.expiresAt) return held('write-registration-unproven');

    // A previously admitted writer can still finish. Its receipt and charge remain in their own ledgers.
    insert.run(objectId, identitySha256, closedAt);
    return { status: 'closed', objectId, identitySha256, closedAt, replayed: false };
  }
}

export function prepareConfirmedPrivateAttachmentClosure(db, { now = Date.now } = {}) {
  if (typeof now !== 'function') throw new TypeError('Confirmed attachment closure requires a clock.');
  const guarded = prepareConfirmedAttachmentSealGuardCheck(db);
  const temporaryShadow = db.prepare("SELECT 1 FROM temp.sqlite_schema WHERE type IN ('table', 'view') AND name GLOB 'latex_*' LIMIT 1");

  return function close({ objectId, identitySha256 }) {
    return inClosureTransaction(db, objectId, identitySha256, () => recordClosure(objectId, identitySha256));
  };

  function recordClosure(objectId, identitySha256) {
    if (temporaryShadow.get()) return held('temporary-schema-shadow');
    if (!guarded()) return held('attachment-closure-guard-unverified');
    const previous = db.prepare(`SELECT closed.identity_sha256 AS identitySha256, closed.closed_at AS closedAt,
        sealed.object_id IS NOT NULL AS confirmed
      FROM main.latex_private_upload_closures AS closed LEFT JOIN main.latex_private_confirmed_attachment_seals AS sealed USING (object_id)
      WHERE closed.object_id = ?`).get(objectId);
    if (previous) {
      return previous.confirmed && previous.identitySha256 === identitySha256
        ? { status: 'closed', objectId, identitySha256, closedAt: previous.closedAt, replayed: true }
        : held('different-closure-identity');
    }

    const closedAt = now();
    const item = inspectExpiredConfirmedAttachment(db, objectId, closedAt);
    if (item?.identitySha256 !== identitySha256) return held('confirmed-attachment-unproven');
    const { object, source } = item;
    const registration = db.prepare(`SELECT bytes, sha256, registered_at AS registeredAt
      FROM main.latex_private_asset_write_tracking WHERE object_id = ?`).get(objectId);
    if (registration?.bytes !== object.bytes || registration.sha256 !== object.sha256 ||
        registration.registeredAt >= source.expiresAt) return held('write-registration-unproven');
    if (db.prepare('SELECT 1 FROM main.latex_private_asset_write_attempts WHERE object_id = ? LIMIT 1').get(objectId)) {
      return held('write-coverage-incomplete');
    }

    const roots = scanPrivateProjectAttachmentReferences(db, source.projectId, objectId);
    if (roots.status === 'referenced') return held('attachment-still-referenced');
    if (roots.status !== 'checked') return held('attachment-source-unproven');

    db.prepare('INSERT INTO main.latex_private_upload_closures (object_id, identity_sha256, closed_at) VALUES (?, ?, ?)')
      .run(objectId, identitySha256, closedAt);
    db.prepare(`INSERT INTO main.latex_private_confirmed_attachment_seals (object_id, project_id, owner_id, r2_version, etag)
      VALUES (?, ?, ?, ?, ?)`).run(objectId, source.projectId, source.ownerId, object.r2Version, object.etag);
    return { status: 'closed', objectId, identitySha256, closedAt, replayed: false };
  }
}

export function prepareSealedConfirmedPrivateAttachment(db) {
  const guarded = prepareConfirmedAttachmentSealGuardCheck(db);
  return (objectId, identitySha256, { allowRetired = false } = {}) => {
    if (!db.isTransaction || !guarded()) return null;
    const seal = db.prepare(`SELECT closed.identity_sha256 AS identitySha256, closed.closed_at AS closedAt,
        sealed.project_id AS projectId, sealed.owner_id AS ownerId, sealed.r2_version AS r2Version, sealed.etag
      FROM main.latex_private_confirmed_attachment_seals AS sealed
      JOIN main.latex_private_upload_closures AS closed USING (object_id) WHERE sealed.object_id = ?`).get(objectId);
    if (seal?.identitySha256 !== identitySha256 || !Number.isSafeInteger(seal.closedAt) || seal.closedAt < 0) return null;
    const unavailable = { object: null, closedAt: seal.closedAt };

    const live = inspectExpiredConfirmedAttachment(db, objectId, seal.closedAt);
    if (live) {
      const { projectId, ownerId, expiresAt: uploadExpiresAt } = live.source;
      if (live.identitySha256 !== identitySha256 || projectId !== seal.projectId || ownerId !== seal.ownerId ||
          live.object.r2Version !== seal.r2Version || live.object.etag !== seal.etag) return unavailable;
      const resident = { ...live.object, state: 'pending-observed', projectId, ownerId, uploadExpiresAt };
      return { object: resident, closedAt: seal.closedAt };
    }

    if (!allowRetired) return unavailable;
    const retired = inspectPrivateReclamationItem(db, objectId);
    if (retired?.source.kind !== 'project-allocation') return unavailable;
    const { object, deletion } = retired;
    if (object.state !== 'pending-observed' || object.projectId !== seal.projectId || object.ownerId !== seal.ownerId ||
        object.r2Version !== seal.r2Version || object.etag !== seal.etag || object.uploadExpiresAt <= 0 ||
        object.uploadExpiresAt > seal.closedAt || deletion.retiredAt < seal.closedAt) return unavailable;
    return { object, closedAt: seal.closedAt, retiredAt: deletion.retiredAt };
  };
}
