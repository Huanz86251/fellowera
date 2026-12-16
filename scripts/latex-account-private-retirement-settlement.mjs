import { createHash } from 'node:crypto';
import { inspectExpiredPrivateUpload, inspectPrivateReclamationItem } from './latex-account-private-reclamation-report.mjs';
import { scanPrivateProjectAttachmentReferences } from './latex-account-private-reference-scan.mjs';
import { privateConfirmedAttachmentChargeFingerprint, privateOrdinaryChargeFingerprint,
  privateRetirementChargeFingerprint } from './latex-account-private-retirement.mjs';
import { prepareSealedConfirmedPrivateAttachment } from './latex-account-private-upload-closure.mjs';
import { privateRetirementMarkerDigest } from '../tools/latex-private-retirement-marker.mjs';
import { requireUnmanagedLatexMaintenance } from './latex-account-writer-lease.mjs';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const versionPattern = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etagPattern = /^[a-f0-9]{32}$/u;
const durableJournalModes = new Set(['wal', 'delete', 'truncate', 'persist']);
const emptyDigest = createHash('sha256').digest('hex');
const isText = (value, pattern) => typeof value === 'string' && pattern.test(value);
const held = reason => ({ status: 'held', reason });
const confirmedClaimsTable = 'latex_private_confirmed_attachment_release_claims';

function confirmedClaimExists(db) {
  const available = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?").get(confirmedClaimsTable);
  return available && db.prepare(`SELECT 1 FROM main.${confirmedClaimsTable} WHERE object_id = ?`);
}

function qualifiedBoundary(value, object) {
  const { namespaceSha256, writerSha256, backupSha256, original } = value ?? {};
  if (![namespaceSha256, writerSha256, backupSha256].every(digest => isText(digest, digestPattern))) return null;
  if (original === null && object.state === 'pending-unobserved') return { namespaceSha256, writerSha256, backupSha256, original };
  if (!original || original.key !== object.key || original.bytes !== object.bytes || original.sha256 !== object.sha256 ||
      !isText(original.r2Version, versionPattern) || !isText(original.etag, etagPattern) ||
      (object.state === 'pending-observed' && (original.r2Version !== object.r2Version || original.etag !== object.etag))) return null;
  const { key, bytes, sha256, r2Version, etag } = original;
  return { namespaceSha256, writerSha256, backupSha256, original: { key, bytes, sha256, r2Version, etag } };
}

function verifiedMarker(result, key, markerSha256, original) {
  const { marker } = result ?? {};
  return result?.status === 'verified' && result.key === key && result.retirementSha256 === markerSha256 &&
    marker?.bytes === 0 && marker.sha256 === emptyDigest && isText(marker.r2Version, versionPattern) &&
    isText(marker.etag, etagPattern) && marker.r2Version !== original?.r2Version;
}

export async function confirmPrivateRetirementMarker(writeMarker, namespaceSha256, subject, markerSha256) {
  let observation;
  try {
    observation = await writeMarker({ ...subject, approved: true, writerBarrierVerified: true, backupCoverageCleared: true },
      namespaceSha256);
  } catch { return held('marker-unavailable'); }
  if (!verifiedMarker(observation, subject.object.key, markerSha256, subject.original)) return held('marker-unverified');
  const { r2Version, etag } = observation.marker;
  return { status: 'verified', markerSha256, r2Version, etag };
}

function releaseSupport(db, namespaceSha256, verifyBoundary, writeMarker, now) {
  if (!isText(namespaceSha256, digestPattern) || typeof verifyBoundary !== 'function' ||
      typeof writeMarker !== 'function' || typeof now !== 'function') {
    throw new TypeError('Private retirement requires a provider namespace, an operator boundary, a marker adapter and a clock.');
  }
  const tracked = db.prepare('SELECT bytes, sha256, registered_at AS registeredAt FROM main.latex_private_asset_write_tracking WHERE object_id = ?');
  const outstanding = db.prepare('SELECT 1 FROM main.latex_private_asset_write_attempts WHERE object_id = ? LIMIT 1');
  const shadow = db.prepare("SELECT 1 FROM temp.sqlite_schema WHERE type IN ('table','view') AND lower(name) GLOB 'latex_*' LIMIT 1");

  function durableWrites() {
    const database = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main');
    return Boolean(database?.file) && db.prepare('PRAGMA main.synchronous').get().synchronous >= 2 &&
      durableJournalModes.has(db.prepare('PRAGMA main.journal_mode').get().journal_mode);
  }

  function transaction(mode, run) {
    if (db.isTransaction) throw new Error('Private retirement settlement needs its own SQLite transaction.');
    db.exec(mode);
    try {
      const value = run();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  function writerCovered(object, registeredBy) {
    const row = tracked.get(object.objectId);
    return row?.bytes === object.bytes && row.sha256 === object.sha256 && row.registeredAt <= registeredBy &&
      !outstanding.get(object.objectId);
  }

  async function marker(subject, boundary) {
    const markerSha256 = await privateRetirementMarkerDigest(subject);
    return confirmPrivateRetirementMarker(writeMarker, boundary.namespaceSha256, subject, markerSha256);
  }

  return { transaction, writerCovered, marker, durableWrites, hasTemporaryShadow: () => Boolean(shadow.get()) };
}

// The operator owns both callbacks and the dedicated provider namespace. The boundary must prevent restoration
// and competing writes throughout the operation. A zero-attempt ledger is additional evidence, not that boundary.
export function preparePrivateRetirementSettlement(db, { namespaceSha256, verifyBoundary, observeOriginal, writeMarker, now = Date.now }) {
  const { transaction, writerCovered, marker, durableWrites, hasTemporaryShadow } = releaseSupport(db, namespaceSha256, verifyBoundary, writeMarker, now);
  const ordinaryClaim = db.prepare('SELECT 1 FROM main.latex_private_upload_release_claims WHERE object_id = ?');
  const confirmedClaim = confirmedClaimExists(db);
  const readPreparation = db.prepare(`SELECT identity_sha256 AS identitySha256, charge_sha256 AS chargeSha256,
    namespace_sha256 AS namespaceSha256, attempt_id AS attemptId, original_version AS originalVersion,
    original_etag AS originalEtag, prepared_at AS preparedAt
    FROM main.latex_private_asset_retirement_preparations WHERE object_id = ?`);
  const insertPreparation = db.prepare(`INSERT INTO main.latex_private_asset_retirement_preparations
    (object_id, identity_sha256, charge_sha256, namespace_sha256, attempt_id, original_version, original_etag, prepared_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const read = db.prepare(`SELECT attempt_id AS attemptId, identity_sha256 AS identitySha256, charge_sha256 AS chargeSha256,
    namespace_sha256 AS namespaceSha256, marker_version AS markerVersion, confirmed_at AS confirmedAt
    FROM main.latex_private_asset_retirement_receipts WHERE object_id = ?`);
  const insert = db.prepare(`INSERT INTO main.latex_private_asset_retirement_receipts
    (object_id, attempt_id, identity_sha256, charge_sha256, namespace_sha256, writer_sha256, backup_sha256,
     marker_sha256, marker_version, marker_etag, confirmed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  function inspect({ objectId, identitySha256, attemptId }) {
    // The reclamation worklist reader resolves unqualified tables in the operator connection.
    if (hasTemporaryShadow()) return held('temporary-schema-shadow');
    if (ordinaryClaim.get(objectId)) return held('ordinary-release-claim-owns-object');
    if (confirmedClaim?.get(objectId)) return held('confirmed-release-claim-owns-object');
    const item = inspectPrivateReclamationItem(db, objectId);
    if (!item || item.identitySha256 !== identitySha256) return held('reclamation-identity-changed');
    const chargeSha256 = privateRetirementChargeFingerprint(item.object, item.deletion);
    const receipt = read.get(objectId);
    if (receipt) {
      const sameReceipt = receipt.namespaceSha256 === namespaceSha256 && receipt.attemptId === attemptId &&
        receipt.identitySha256 === identitySha256 && receipt.chargeSha256 === chargeSha256;
      return sameReceipt ? { status: 'settled', releasedBytes: item.object.bytes, markerVersion: receipt.markerVersion,
          confirmedAt: receipt.confirmedAt, replayed: true }
        : held('different-retirement-receipt');
    }
    const prepared = readPreparation.get(objectId);
    if (prepared && (prepared.namespaceSha256 !== namespaceSha256 || prepared.attemptId !== attemptId ||
        prepared.identitySha256 !== identitySha256 || prepared.chargeSha256 !== chargeSha256)) {
      return held('different-retirement-preparation');
    }
    const at = now();
    const lastLease = Math.max(item.object.uploadExpiresAt, item.source.stageExpiresAt ?? 0);
    if (!Number.isSafeInteger(at) || at <= lastLease || at < item.deletion.retiredAt || (prepared && at < prepared.preparedAt)) {
      return held('reservation-still-valid');
    }
    if (!writerCovered(item.object, item.deletion.retiredAt)) return held('write-coverage-incomplete');
    const pinned = prepared && pinnedOriginal(prepared, item.object);
    const boundary = qualifiedBoundary(verifyBoundary(prepared ? { ...item, prepared: { attemptId, original: pinned } } : item), item.object);
    if (boundary?.namespaceSha256 !== namespaceSha256 || (prepared && (boundary.original?.r2Version !== pinned?.r2Version ||
        boundary.original?.etag !== pinned?.etag))) return held('writer-or-backup-boundary-unverified');
    return { status: 'qualified', item, chargeSha256, boundary, prepared, at };
  }

  function sameQualification(before, current) {
    return before.chargeSha256 === current.chargeSha256 && JSON.stringify(before.boundary) === JSON.stringify(current.boundary);
  }

  return async function settle({ objectId, identitySha256, attemptId }) {
    requireUnmanagedLatexMaintenance(db);
    if (!isText(objectId, idPattern) || !isText(identitySha256, digestPattern) || !isText(attemptId, idPattern)) {
      throw new TypeError('Private retirement requires an exact object, worklist fingerprint and attempt.');
    }
    const request = { objectId, identitySha256, attemptId };
    const before = transaction('BEGIN', () => inspect(request));
    if (before.status !== 'qualified') return before;
    if (!durableWrites()) return held('retirement-durability-unavailable');
    if (!before.prepared) {
      if (typeof observeOriginal !== 'function') return held('original-observation-unavailable');
      let originalObservation;
      try {
        originalObservation = await observeOriginal({ object: { ...before.item.object }, identitySha256, attemptId,
          original: before.boundary.original && { ...before.boundary.original } }, namespaceSha256);
      } catch { return held('original-observation-unavailable'); }
      if (originalObservation?.status !== 'verified') return held('original-unverified');
    }

    const prepared = transaction('BEGIN IMMEDIATE', () => {
      requireUnmanagedLatexMaintenance(db);
      if (!durableWrites()) return held('retirement-durability-unavailable');
      const current = inspect(request);
      if (current.status !== 'qualified') return current;
      if (!sameQualification(before, current) || current.at < before.at || (before.prepared && !current.prepared)) {
        return held('writer-or-backup-boundary-changed');
      }
      if (!current.prepared) {
        const { original } = current.boundary;
        insertPreparation.run(objectId, identitySha256, current.chargeSha256, namespaceSha256, attemptId,
          original?.r2Version ?? null, original?.etag ?? null, current.at);
      }
      return { ...current, preparedAt: current.prepared?.preparedAt ?? current.at };
    });
    if (prepared.status !== 'qualified') return prepared;
    const subject = { object: prepared.item.object, identitySha256, attemptId, original: prepared.boundary.original };
    const observation = await marker(subject, prepared.boundary);
    if (observation.status !== 'verified') return observation;

    return transaction('BEGIN IMMEDIATE', () => {
      requireUnmanagedLatexMaintenance(db);
      if (!durableWrites()) return held('retirement-durability-unavailable');
      const current = inspect(request);
      if (current.status !== 'qualified') return current;
      if (!sameQualification(prepared, current) || current.prepared?.preparedAt !== prepared.preparedAt) {
        return held('writer-or-backup-boundary-changed');
      }
      const confirmedAt = current.at;
      if (confirmedAt < prepared.at) return held('invalid-confirmation-time');
      const { namespaceSha256, writerSha256, backupSha256 } = current.boundary;
      const { r2Version, etag, markerSha256 } = observation;
      insert.run(objectId, attemptId, identitySha256, current.chargeSha256, namespaceSha256, writerSha256, backupSha256,
        markerSha256, r2Version, etag, confirmedAt);
      return { status: 'settled', releasedBytes: current.item.object.bytes, markerVersion: r2Version, confirmedAt, replayed: false };
    });
  };
}

function liveOrdinarySubject(item) {
  const { objectId, key, bytes, sha256 } = item.object;
  const { projectId, ownerId, expiresAt: uploadExpiresAt } = item.source;
  return { objectId, key, bytes, sha256, projectId, ownerId, uploadExpiresAt,
    state: 'pending-unobserved', r2Version: null, etag: null };
}

function pinnedOriginal(claim, object) {
  if (!claim || claim.originalVersion === null) return null;
  const { key, bytes, sha256 } = object;
  return { key, bytes, sha256, r2Version: claim.originalVersion, etag: claim.originalEtag };
}

function uploadReleaseClaims(db, table) {
  const read = db.prepare(`SELECT identity_sha256 AS identitySha256, charge_sha256 AS chargeSha256, namespace_sha256 AS namespaceSha256,
    attempt_id AS attemptId, original_version AS originalVersion, original_etag AS originalEtag, prepared_at AS preparedAt,
    marker_version AS markerVersion, confirmed_at AS confirmedAt FROM main.${table} WHERE object_id = ?`);
  const insert = db.prepare(`INSERT INTO main.${table}
    (object_id, identity_sha256, charge_sha256, namespace_sha256, attempt_id, original_version, original_etag, prepared_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const confirm = db.prepare(`UPDATE main.${table}
    SET writer_sha256 = ?, backup_sha256 = ?, marker_sha256 = ?, marker_version = ?, marker_etag = ?, confirmed_at = ?
    WHERE object_id = ? AND confirmed_at IS NULL`);
  return { read, insert, confirm };
}

function settleClosedAttachment(db, namespaceSha256, support, claims, inspect) {
  const { transaction, marker, durableWrites } = support;
  const { insert, confirm } = claims;
  return async function settle({ objectId, identitySha256, attemptId }) {
    requireUnmanagedLatexMaintenance(db);
    if (!isText(objectId, idPattern) || !isText(identitySha256, digestPattern) || !isText(attemptId, idPattern)) {
      throw new TypeError('Attachment release requires an exact closure and attempt.');
    }
    const request = { objectId, identitySha256, attemptId };
    const before = transaction('BEGIN IMMEDIATE', () => {
      const observed = inspect(request);
      if (observed.status !== 'qualified') return observed;
      if (!durableWrites()) return held('retirement-durability-unavailable');
      if (!observed.claim) {
        const { original } = observed.boundary;
        insert.run(objectId, identitySha256, observed.chargeSha256, namespaceSha256, attemptId,
          original?.r2Version ?? null, original?.etag ?? null, observed.at);
      }
      return observed;
    });
    if (before.status !== 'qualified') return before;

    const subject = { object: before.object, identitySha256, attemptId, original: before.boundary.original };
    const observation = await marker(subject, before.boundary);
    if (observation.status !== 'verified') return observation;

    return transaction('BEGIN IMMEDIATE', () => {
      requireUnmanagedLatexMaintenance(db);
      const current = inspect(request);
      if (current.status !== 'qualified') return current;
      if (!durableWrites()) return held('retirement-durability-unavailable');
      if (!current.claim || current.chargeSha256 !== before.chargeSha256 ||
          JSON.stringify(current.boundary) !== JSON.stringify(before.boundary)) return held('writer-or-backup-boundary-changed');
      if (current.at < before.at) return held('invalid-confirmation-time');
      const { writerSha256, backupSha256 } = current.boundary;
      const { r2Version, etag, markerSha256 } = observation;
      confirm.run(writerSha256, backupSha256, markerSha256, r2Version, etag, current.at, objectId);
      return { status: 'settled', releasedBytes: current.object.bytes, markerVersion: r2Version,
        confirmedAt: current.at, replayed: false };
    });
  };
}

export function prepareOrdinaryPrivateRetirementSettlement(db, { namespaceSha256, verifyBoundary, writeMarker, now = Date.now }) {
  const support = releaseSupport(db, namespaceSha256, verifyBoundary, writeMarker, now);
  const { writerCovered, hasTemporaryShadow } = support;
  const closure = db.prepare(`SELECT identity_sha256 AS identitySha256, closed_at AS closedAt
    FROM main.latex_private_upload_closures WHERE object_id = ?`);
  const deletedReceipt = db.prepare('SELECT 1 FROM main.latex_private_asset_retirement_receipts WHERE object_id = ?');
  const deletedPreparation = db.prepare('SELECT 1 FROM main.latex_private_asset_retirement_preparations WHERE object_id = ?');
  const claims = uploadReleaseClaims(db, 'latex_private_upload_release_claims');
  const confirmedClaim = confirmedClaimExists(db);

  function inspect({ objectId, identitySha256, attemptId }) {
    if (hasTemporaryShadow()) return held('temporary-schema-shadow');
    if (confirmedClaim?.get(objectId)) return held('confirmed-release-claim-owns-object');
    const sealed = closure.get(objectId);
    if (sealed?.identitySha256 !== identitySha256) return held('ordinary-closure-unproven');
    const claim = claims.read.get(objectId);
    if (deletedReceipt.get(objectId) || deletedPreparation.get(objectId)) return held('deleted-retirement-owns-object');
    if (claim && (claim.namespaceSha256 !== namespaceSha256 || claim.identitySha256 !== identitySha256 || claim.attemptId !== attemptId)) {
      return held('different-ordinary-release-claim');
    }

    const live = inspectExpiredPrivateUpload(db, objectId, sealed.closedAt);
    if (live && live.identitySha256 !== identitySha256) return held('ordinary-release-identity-changed');
    // A copied deletion is eligible only to finish a claim made while the original allocation was live.
    const retired = !live && claim ? inspectPrivateReclamationItem(db, objectId) : null;
    if (!live && (retired?.object.state !== 'pending-unobserved' || retired.deletion.retiredAt < sealed.closedAt)) {
      return held('ordinary-release-identity-changed');
    }
    const object = live ? liveOrdinarySubject(live) : retired.object;
    const chargeSha256 = privateOrdinaryChargeFingerprint(object);
    if (claim && claim.chargeSha256 !== chargeSha256) return held('ordinary-release-identity-changed');
    if (claim && claim.confirmedAt !== null) {
      return { status: 'settled', releasedBytes: object.bytes, markerVersion: claim.markerVersion,
        confirmedAt: claim.confirmedAt, replayed: true };
    }

    const at = now();
    if (!Number.isSafeInteger(at) || at <= object.uploadExpiresAt || at < sealed.closedAt || (claim && at < claim.preparedAt)) {
      return held('reservation-still-valid');
    }
    if (!writerCovered(object, object.uploadExpiresAt - 1)) return held('write-coverage-incomplete');
    const pinned = claim && pinnedOriginal(claim, object);
    const boundary = qualifiedBoundary(verifyBoundary({
      object, identitySha256, closedAt: sealed.closedAt, ...(claim && { prepared: { attemptId, original: pinned } }),
    }), object);
    if (boundary?.namespaceSha256 !== namespaceSha256 ||
        (claim && (boundary.original?.r2Version !== pinned?.r2Version || boundary.original?.etag !== pinned?.etag))) {
      return held('writer-or-backup-boundary-unverified');
    }
    return { status: 'qualified', object, boundary, chargeSha256, at, claim };
  }

  return settleClosedAttachment(db, namespaceSha256, support, claims, inspect);
}

export function prepareConfirmedPrivateAttachmentSettlement(db, { namespaceSha256, verifyBoundary, writeMarker, now = Date.now }) {
  const support = releaseSupport(db, namespaceSha256, verifyBoundary, writeMarker, now);
  const { writerCovered, hasTemporaryShadow } = support;
  const claims = uploadReleaseClaims(db, confirmedClaimsTable);
  const inspectSeal = prepareSealedConfirmedPrivateAttachment(db);
  const ordinaryClaim = db.prepare('SELECT 1 FROM main.latex_private_upload_release_claims WHERE object_id = ?');
  const deletedReceipt = db.prepare('SELECT 1 FROM main.latex_private_asset_retirement_receipts WHERE object_id = ?');
  const deletedPreparation = db.prepare('SELECT 1 FROM main.latex_private_asset_retirement_preparations WHERE object_id = ?');

  function inspect({ objectId, identitySha256, attemptId }) {
    if (hasTemporaryShadow()) return held('temporary-schema-shadow');
    if (ordinaryClaim.get(objectId)) return held('ordinary-release-claim-owns-object');
    if (deletedReceipt.get(objectId) || deletedPreparation.get(objectId)) return held('deleted-retirement-owns-object');
    const claim = claims.read.get(objectId);
    if (claim && (claim.namespaceSha256 !== namespaceSha256 || claim.identitySha256 !== identitySha256 || claim.attemptId !== attemptId)) {
      return held('different-confirmed-release-claim');
    }

    // After deletion, only a claim already made while the project was live can continue on this path.
    const sealed = inspectSeal(objectId, identitySha256, { allowRetired: Boolean(claim) });
    if (!sealed) return held('confirmed-closure-unproven');
    const { object, closedAt, retiredAt } = sealed;
    if (!object || (retiredAt !== undefined && retiredAt < claim.preparedAt)) return held('confirmed-release-identity-changed');
    const chargeSha256 = privateConfirmedAttachmentChargeFingerprint(object);
    if (claim && (claim.chargeSha256 !== chargeSha256 || claim.originalVersion !== object.r2Version || claim.originalEtag !== object.etag)) {
      return held('confirmed-release-identity-changed');
    }
    if (claim && claim.confirmedAt !== null) {
      return { status: 'settled', releasedBytes: object.bytes, markerVersion: claim.markerVersion,
        confirmedAt: claim.confirmedAt, replayed: true };
    }

    const at = now();
    if (!Number.isSafeInteger(at) || at <= object.uploadExpiresAt || at < closedAt ||
        (claim && at < claim.preparedAt) || (retiredAt !== undefined && at < retiredAt)) return held('reservation-still-valid');
    if (!writerCovered(object, object.uploadExpiresAt - 1)) return held('write-coverage-incomplete');
    if (retiredAt === undefined) {
      const roots = scanPrivateProjectAttachmentReferences(db, object.projectId, objectId);
      if (roots.status === 'referenced') return held('attachment-still-referenced');
      if (roots.status !== 'checked') return held('attachment-source-unproven');
    }
    const boundary = qualifiedBoundary(verifyBoundary({
      object, identitySha256, closedAt, ...(claim && { prepared: { attemptId, original: pinnedOriginal(claim, object) } }),
    }), object);
    if (boundary?.namespaceSha256 !== namespaceSha256) return held('writer-or-backup-boundary-unverified');
    return { status: 'qualified', object, boundary, chargeSha256, at, claim };
  }

  return settleClosedAttachment(db, namespaceSha256, support, claims, inspect);
}
