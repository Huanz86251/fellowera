import { createHash } from 'node:crypto';
import { inspectClosedPrivateStagePart, inspectExpiredPrivateStage } from './latex-account-private-reclamation-report.mjs';
import { preparePrivateStageClosureGuardCheck, preparePrivateStagePartOriginalPinCheck,
  privateStagePartOriginalPinColumns } from './latex-account-private-creation.mjs';
import { confirmPrivateRetirementMarker } from './latex-account-private-retirement-settlement.mjs';
import { privateStagePartMarkerDigest } from '../tools/latex-private-retirement-marker.mjs';
import { requireUnmanagedLatexMaintenance } from './latex-account-writer-lease.mjs';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const versionPattern = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etagPattern = /^[a-f0-9]{32}$/u;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const held = reason => ({ status: 'held', reason });

function inWriteTransaction(db, run) {
  requireUnmanagedLatexMaintenance(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function preparePrivateStageClosure(db, { now = Date.now } = {}) {
  if (typeof now !== 'function') throw new TypeError('Stage closure requires a clock.');
  const existing = db.prepare(`SELECT identity_sha256 AS identitySha256, closed_at AS closedAt
    FROM latex_private_creation_stage_closures WHERE stage_id = ?`);
  const hasTracking = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'latex_private_asset_write_tracking'").get();
  const registered = hasTracking && db.prepare(`SELECT bytes, sha256, registered_at AS registeredAt
    FROM latex_private_asset_write_tracking WHERE object_id = ?`);
  const insert = db.prepare('INSERT INTO latex_private_creation_stage_closures VALUES (?, ?, ?)');
  const guarded = preparePrivateStageClosureGuardCheck(db);

  return function close({ stageId, identitySha256 }) {
    if (!matches(stageId, idPattern) || !matches(identitySha256, digestPattern) || db.isTransaction) {
      throw new TypeError('Stage closure requires an exact stage, worklist identity and a separate transaction.');
    }
    return inWriteTransaction(db, () => recordClosure(stageId, identitySha256));
  };

  function recordClosure(stageId, identitySha256) {
    const previous = existing.get(stageId);
    if (previous) {
      if (previous.identitySha256 !== identitySha256) return held('different-closure-identity');
      if (!guarded()) return held('closure-guards-unproven');
      return { status: 'closed', stageId, identitySha256, closedAt: previous.closedAt, replayed: true };
    }
    const closedAt = now();
    const item = inspectExpiredPrivateStage(db, stageId, closedAt);
    if (item?.identitySha256 !== identitySha256) return held('expired-stage-unproven');
    for (const object of item.objects) {
      const registration = registered?.get(object.objectId);
      if (registration?.bytes !== object.bytes || registration.sha256 !== object.sha256 ||
          registration.registeredAt >= item.source.expiresAt) return held('write-registration-unproven');
    }
    if (!guarded()) return held('closure-guards-unproven');

    // Earlier accepted writes still settle independently. Closure leaves every object and charge in place.
    insert.run(stageId, identitySha256, closedAt);
    return { status: 'closed', stageId, identitySha256, closedAt, replayed: false };
  }
}

export function privateStagePartFingerprint({ source, object, identitySha256, closedAt }) {
  return createHash('sha256').update(JSON.stringify(['fellow-era/private-stage-part-claim/v1', identitySha256, closedAt,
    source.stageId, source.ownerId, source.operationId, source.channel, source.manifestDigest, source.expiresAt,
    object.objectId, object.key, object.path, object.bytes, object.sha256, object.r2Version, object.etag,
  ])).digest('hex');
}

function originalFor(object, r2Version, etag) {
  if (r2Version === null && etag === null) return null;
  if (!matches(r2Version, versionPattern) || !matches(etag, etagPattern)) return undefined;
  const { key, bytes, sha256 } = object;
  return { key, bytes, sha256, r2Version, etag };
}

// A retry supplies the attested original observation again. It need not be the current HEAD after a marker was written.
function observedOriginal(object, observation) {
  if (observation?.key !== object.key) return undefined;
  if (observation.status === 'absent') return null;
  if (observation.status !== 'present' || observation.bytes !== object.bytes || observation.sha256 !== object.sha256) return undefined;
  return originalFor(object, observation.r2Version, observation.etag) ?? undefined;
}

export function preparePrivateStageWriteCoverage(db) {
  const incompleteWrites = db.prepare(`SELECT 1 FROM latex_private_creation_parts AS part
    LEFT JOIN latex_private_asset_write_tracking AS registered ON registered.object_id = part.id
    WHERE part.stage_id = ? AND (registered.bytes IS NOT part.bytes OR registered.sha256 IS NOT part.sha256
      OR registered.registered_at >= ? OR EXISTS (
        SELECT 1 FROM latex_private_asset_write_attempts AS attempt WHERE attempt.object_id = part.id
      )) LIMIT 1`);
  return ({ stageId, expiresAt }) => !incompleteWrites.get(stageId, expiresAt);
}

function prepareStagePartClaims(db, { namespaceSha256, verifyBoundary, now = Date.now }) {
  if (!matches(namespaceSha256, digestPattern) || typeof verifyBoundary !== 'function' || typeof now !== 'function') {
    throw new TypeError('Stage part claims require an exact namespace, an operator boundary and a clock.');
  }
  const writerCovered = preparePrivateStageWriteCoverage(db);
  const originalGuarded = preparePrivateStagePartOriginalPinCheck(db);
  function claimFor(objectId, columns) {
    const pin = columns === 'present' ? 'original_version' : 'NULL';
    const etag = columns === 'present' ? 'original_etag' : 'NULL';
    return db.prepare(`SELECT stage_id AS stageId, identity_sha256 AS identitySha256, part_sha256 AS partSha256,
      namespace_sha256 AS namespaceSha256, attempt_id AS attemptId, writer_sha256 AS writerSha256,
      backup_sha256 AS backupSha256, prepared_at AS preparedAt, ${pin} AS originalVersion, ${etag} AS originalEtag
      FROM latex_private_creation_release_claims WHERE object_id = ?`).get(objectId);
  }
  const attemptUsed = db.prepare('SELECT 1 FROM latex_private_creation_release_claims WHERE namespace_sha256 = ? AND attempt_id = ?');

  function exactRequest({ stageId, objectId, identitySha256, attemptId }) {
    if (![stageId, objectId, attemptId].every(value => matches(value, idPattern)) ||
        !matches(identitySha256, digestPattern) || db.isTransaction) {
      throw new TypeError('Stage part claims require an exact closure, part and attempt in a separate transaction.');
    }
    return { stageId, objectId, identitySha256, attemptId };
  }

  function inspect(request) {
    const { stageId, objectId, identitySha256, attemptId } = request;
    const item = inspectClosedPrivateStagePart(db, { stageId, objectId, identitySha256 });
    if (!item) return held('closed-stage-part-unproven');
    const columns = privateStagePartOriginalPinColumns(db);
    if (columns === 'incomplete') return held('stage-original-storage-unavailable');
    const partSha256 = privateStagePartFingerprint(item);
    const existing = claimFor(objectId, columns);
    if (existing && (existing.stageId !== stageId || existing.identitySha256 !== identitySha256 ||
        existing.partSha256 !== partSha256 || existing.namespaceSha256 !== namespaceSha256 || existing.attemptId !== attemptId)) {
      return held('different-stage-part-claim');
    }
    if (!existing && attemptUsed.get(namespaceSha256, attemptId)) return held('different-stage-part-claim');
    const original = existing ? originalFor(item.object, existing.originalVersion, existing.originalEtag) : null;
    if (original === undefined) return held('stage-part-claim-unverified');
    if (original && !originalGuarded()) return held('stage-original-storage-unavailable');
    return { status: 'exact', item, partSha256, existing, original, columns };
  }

  function boundaryFor({ item, partSha256, existing, original, columns }, { attemptId }) {
    const at = now();
    if (!Number.isSafeInteger(at) || at <= item.source.expiresAt || at < item.closedAt || (existing && at < existing.preparedAt)) {
      return held('stage-part-claim-time-unproven');
    }
    if (!writerCovered(item.source)) return held('stage-writer-coverage-incomplete');
    const prepared = existing ? Object.freeze({ original: original ? Object.freeze(original) : null }) : undefined;
    const boundary = verifyBoundary(Object.freeze({ ...item, partSha256, attemptId,
      object: Object.freeze({ ...item.object }), source: Object.freeze({ ...item.source }), ...(prepared && { prepared }) }));
    const observed = observedOriginal(item.object, boundary?.observation);
    if (boundary?.namespaceSha256 !== namespaceSha256 || !matches(boundary.writerSha256, digestPattern) ||
        !matches(boundary.backupSha256, digestPattern) || observed === undefined ||
        (existing && (existing.writerSha256 !== boundary.writerSha256 || existing.backupSha256 !== boundary.backupSha256 ||
          observed?.r2Version !== original?.r2Version || observed?.etag !== original?.etag))) {
      return held('stage-part-boundary-unverified');
    }
    if (observed && (columns !== 'present' || !originalGuarded())) return held('stage-original-storage-unavailable');
    return { status: 'qualified', at, writerSha256: boundary.writerSha256, backupSha256: boundary.backupSha256, original: observed };
  }

  function record(request, partSha256, { writerSha256, backupSha256, at, original }) {
    const { objectId, stageId, identitySha256, attemptId } = request;
    const pinColumns = original ? ', original_version, original_etag' : '';
    const pinValues = original ? [original.r2Version, original.etag] : [];
    db.prepare(`INSERT INTO latex_private_creation_release_claims
      (object_id, stage_id, identity_sha256, part_sha256, namespace_sha256, attempt_id, writer_sha256, backup_sha256, prepared_at${pinColumns})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?${original ? ', ?, ?' : ''})`)
      .run(objectId, stageId, identitySha256, partSha256, namespaceSha256, attemptId, writerSha256, backupSha256, at, ...pinValues);
  }
  return { exactRequest, inspect, boundaryFor, record };
}

// Preparation records intent. Every part and its allocation continue to count.
export function preparePrivateStagePartClaim(db, options) {
  const claims = prepareStagePartClaims(db, options);
  return function prepare(input) {
    const request = claims.exactRequest(input);
    return inWriteTransaction(db, () => {
      const matched = claims.inspect(request);
      if (matched.status !== 'exact') return matched;
      const boundary = claims.boundaryFor(matched, request);
      if (boundary.status !== 'qualified') return boundary;
      const { partSha256, existing } = matched;
      if (!existing) claims.record(request, partSha256, boundary);
      return { ...request, status: 'prepared', partSha256, preparedAt: existing?.preparedAt ?? boundary.at,
        replayed: Boolean(existing) };
    });
  };
}

// Revalidate an exact existing intent without creating or updating a claim.
export function preparePrivateStagePartReauthorization(db, options) {
  const claims = prepareStagePartClaims(db, options);
  return input => {
    const request = claims.exactRequest(input);
    db.exec('BEGIN');
    try {
      const matched = claims.inspect(request);
      if (matched.status !== 'exact') return matched;
      if (!matched.existing) return held('stage-part-claim-required');
      const boundary = claims.boundaryFor(matched, request);
      return boundary.status === 'qualified' ? { status: 'authorized' } : boundary;
    } finally { db.exec('ROLLBACK'); }
  };
}

// The operator holds the writer and restore boundary across both transactions and provider readback.
// Confirmation records an exact marker without changing the source part, the project or quota.
export function preparePrivateStagePartSettlement(db, options) {
  const { namespaceSha256, writeMarker } = options;
  if (typeof writeMarker !== 'function') throw new TypeError('Stage settlement requires a marker adapter.');
  const claims = prepareStagePartClaims(db, options);
  const receiptFor = db.prepare(`SELECT marker_sha256 AS markerSha256, marker_version AS r2Version, marker_etag AS etag,
    confirmed_at AS confirmedAt FROM latex_private_creation_release_receipts WHERE object_id = ?`);
  const confirm = db.prepare('INSERT INTO latex_private_creation_release_receipts VALUES (?, ?, ?, ?, ?)');

  function inspect(request) {
    const matched = claims.inspect(request);
    if (matched.status !== 'exact') return matched;
    if (!matched.existing) return held('stage-part-claim-required');
    const { item, existing } = matched;
    if (!Number.isSafeInteger(existing.preparedAt) || existing.preparedAt < item.closedAt ||
        existing.preparedAt <= item.source.expiresAt || !matches(existing.writerSha256, digestPattern) ||
        !matches(existing.backupSha256, digestPattern)) return held('stage-part-claim-unverified');
    const receipt = receiptFor.get(request.objectId);
    if (receipt) return { ...matched, receipt };
    const boundary = claims.boundaryFor(matched, request);
    return boundary.status === 'qualified' ? { ...matched, ...boundary } : boundary;
  }

  function confirmation(request, matched, observed, replayed) {
    return { status: 'confirmed', ...request, partSha256: matched.partSha256, markerVersion: observed.r2Version,
      confirmedAt: observed.confirmedAt, replayed };
  }

  function replay(request, matched, markerSha256, observation) {
    const receipt = matched.receipt;
    if (receipt.markerSha256 !== markerSha256 || !matches(receipt.r2Version, versionPattern) || !matches(receipt.etag, etagPattern) ||
        receipt.r2Version === matched.original?.r2Version ||
        !Number.isSafeInteger(receipt.confirmedAt) || receipt.confirmedAt < matched.existing.preparedAt ||
        (observation && (receipt.r2Version !== observation.r2Version || receipt.etag !== observation.etag))) {
      return held('stage-part-receipt-unverified');
    }
    return confirmation(request, matched, receipt, true);
  }

  return async function settle(input) {
    requireUnmanagedLatexMaintenance(db);
    const request = claims.exactRequest(input);
    const before = inWriteTransaction(db, () => inspect(request));
    if (!before.receipt && before.status !== 'qualified') return before;
    const subject = { stageId: request.stageId, identitySha256: request.identitySha256, attemptId: request.attemptId,
      partSha256: before.partSha256, object: Object.freeze({ ...before.item.object }),
      ...(before.original && { namespaceSha256, original: Object.freeze(before.original) }) };
    const markerSha256 = await privateStagePartMarkerDigest(subject);
    if (before.receipt) return replay(request, before, markerSha256);

    const observation = await confirmPrivateRetirementMarker(writeMarker, namespaceSha256, subject, markerSha256);
    if (observation.status !== 'verified') return observation;
    return inWriteTransaction(db, () => {
      const current = inspect(request);
      if (!current.receipt && current.status !== 'qualified') return current;
      if (JSON.stringify(current.existing) !== JSON.stringify(before.existing)) return held('stage-part-claim-changed');
      if (current.receipt) return replay(request, current, markerSha256, observation);
      if (current.at < before.at) return held('stage-part-claim-time-unproven');
      confirm.run(request.objectId, markerSha256, observation.r2Version, observation.etag, current.at);
      return confirmation(request, current, { r2Version: observation.r2Version, confirmedAt: current.at }, false);
    });
  };
}
