import { createHash } from 'node:crypto';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { privateAssetMaxBytes } from '../src/latex/privateAssetReference.js';
import { projectFileLimit } from '../src/latex/project.js';
import { maxPendingOwnerStages } from './latex-account-private-creation.mjs';
import { privateConfirmedAttachmentChargeFingerprint, privateOrdinaryChargeFingerprint, privateRetirementChargeFingerprint } from
  './latex-account-private-retirement.mjs';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const digestPattern = /^[0-9a-f]{64}$/u;
const versionPattern = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etagPattern = /^[0-9a-f]{32}$/u;
const isId = value => typeof value === 'string' && idPattern.test(value);
const projectCategories = ['unrootedBytes', 'workingBytes', 'historyBytes', 'currentBytes'];
const accountCategories = [...projectCategories, 'detachedPendingBytes', 'detachedExpiredBytes', 'pendingReleaseBytes'];
const retirementReceiptColumns = ['attempt_id', 'identity_sha256', 'charge_sha256', 'namespace_sha256',
  'writer_sha256', 'backup_sha256', 'marker_sha256', 'marker_version', 'marker_etag', 'confirmed_at'];
const ordinaryClaimColumns = [...retirementReceiptColumns, 'original_version', 'original_etag', 'prepared_at'];

function joinedProof(alias, columns) {
  const keys = columns.map(column => alias + '_' + column);
  const id = alias + '_object_id';
  return {
    select: [alias + '.object_id AS ' + id, ...columns.map((column, index) => alias + '.' + column + ' AS ' + keys[index])].join(', '),
    read(row) {
      if (row[id] === null) return null;
      const proof = {};
      for (let index = 0; index < columns.length; index++) proof[columns[index]] = row[keys[index]];
      return proof;
    },
  };
}

const joinedRetirementReceipt = joinedProof('receipt', retirementReceiptColumns);
const joinedOrdinaryClaim = joinedProof('claim', ordinaryClaimColumns);

function unavailable(reason) {
  throw Object.assign(new Error('Private object quota metadata is unavailable.'), { code: 'quota-objects-unavailable', reason });
}

function charge(usage, key, bytes) {
  const result = usage[key] + bytes;
  if (!Number.isSafeInteger(result)) unavailable('byte-overflow');
  usage[key] = result;
}

function hasReadyLocator(row) {
  return versionPattern.test(row.r2_version ?? '') && etagPattern.test(row.etag ?? '');
}

function allocation(row) {
  const ready = hasReadyLocator(row);
  if (!idPattern.test(row.id) || !digestPattern.test(row.sha256) ||
      !Number.isSafeInteger(row.bytes) || row.bytes < 1 || row.bytes > privateAssetMaxBytes ||
      (!ready && (row.r2_version !== null || row.etag !== null))) unavailable('object-metadata');
  return { ...row, ready };
}

function objectIdentity(object) {
  return [object.id, object.bytes, object.sha256,
    object.ready ? ['confirmed', object.r2_version, object.etag] : ['pending']];
}

function charged(seen, row) {
  const previous = seen.get(row.id);
  if (!previous) return false;
  if (previous.bytes !== row.bytes || previous.sha256 !== row.sha256 ||
      (previous.ready && row.ready && (previous.r2_version !== row.r2_version || previous.etag !== row.etag))) {
    unavailable('object-identity-conflict');
  }
  return true;
}

function trackProjectObject(seen, adopted, object) {
  if (charged(seen, object)) unavailable('duplicate-project-object');
  seen.set(object.id, object);
  if (object.id.startsWith('create-')) adopted.add(object.id);
}

function markRoot(objects, edge, category) {
  const object = objects.get(edge.asset_id);
  if (!object?.ready || object.path !== edge.path) unavailable('object-reference');
  object.category = Math.max(object.category, category);
}

function emptyProject(projectId) {
  return { projectId, currentBytes: 0, historyBytes: 0, workingBytes: 0, unrootedBytes: 0, totalBytes: 0 };
}

function releasedRetirement(ownerId, row, receipt) {
  const chargeSha256 = privateRetirementChargeFingerprint({
    objectId: row.id, ownerId, projectId: row.project_id, bytes: row.bytes, sha256: row.sha256,
    state: row.state, r2Version: row.r2_version, etag: row.etag, uploadExpiresAt: row.upload_expires_at,
  }, { operationId: row.retirement_operation, revision: row.retirement_revision, retiredAt: row.retired_at });
  const proofDigests = [receipt.identity_sha256, receipt.writer_sha256, receipt.backup_sha256, receipt.marker_sha256];
  if (row.live_owner_id !== null || receipt.charge_sha256 !== chargeSha256 ||
      !idPattern.test(receipt.attempt_id) || !proofDigests.every(digest => digestPattern.test(digest)) ||
      !versionPattern.test(receipt.marker_version) || !etagPattern.test(receipt.marker_etag) ||
      receipt.marker_version === row.r2_version || !Number.isSafeInteger(receipt.confirmed_at) ||
      receipt.confirmed_at < row.retired_at || receipt.confirmed_at <= row.upload_expires_at) unavailable('retirement-receipt');
  return ['retirement-receipt', row.id, receipt.attempt_id, receipt.namespace_sha256, chargeSha256, ...proofDigests,
    receipt.marker_version, receipt.marker_etag, receipt.confirmed_at];
}

function closedUploadRelease(kind, object, uploadExpiresAt, claim, expectedCharge) {
  const reason = kind + '-receipt';
  const { identity_sha256: identity, charge_sha256: chargeFingerprint, closed_identity: closedIdentity, closed_at: closedAt,
    prepared_at: preparedAt, confirmed_at: confirmedAt, original_version: originalVersion, original_etag: originalEtag,
    marker_version: markerVersion, marker_etag: markerEtag } = claim;
  const hasOriginal = originalVersion !== null || originalEtag !== null;
  if (object.category > 0 || object.id.startsWith('create-') || !isId(object.project_id) ||
      (object.source === 'retirement' && (!Number.isSafeInteger(object.retired_at) || object.retired_at < closedAt)) ||
      !Number.isSafeInteger(uploadExpiresAt) || uploadExpiresAt <= 0 || !Number.isSafeInteger(closedAt) || closedAt < uploadExpiresAt ||
      !Number.isSafeInteger(preparedAt) || preparedAt <= uploadExpiresAt || preparedAt < closedAt ||
      !digestPattern.test(identity) || identity !== closedIdentity || chargeFingerprint !== expectedCharge ||
      !isId(claim.attempt_id) || (hasOriginal && (!versionPattern.test(originalVersion ?? '') || !etagPattern.test(originalEtag ?? '')))) {
    unavailable(reason);
  }
  const evidence = [claim.writer_sha256, claim.backup_sha256, claim.marker_sha256];
  const confirmed = confirmedAt !== null;
  if (confirmed) {
    if (!Number.isSafeInteger(confirmedAt) || confirmedAt < preparedAt || !evidence.every(digest => digestPattern.test(digest)) ||
        !versionPattern.test(markerVersion ?? '') || !etagPattern.test(markerEtag ?? '') || markerVersion === originalVersion) {
      unavailable(reason);
    }
  } else if ([...evidence, markerVersion, markerEtag].some(field => field !== null)) {
    unavailable(reason);
  }
  return { confirmed, ledgerEntry: [kind, object.id, claim.namespace_sha256, claim.attempt_id, identity, expectedCharge,
    closedAt, preparedAt, originalVersion, originalEtag, ...evidence, markerVersion, markerEtag, confirmedAt] };
}

function ordinaryDisposition(ownerId, object, uploadExpiresAt, claim, conflict) {
  if (!claim) return null;
  if (conflict) unavailable('ordinary-release-conflict');
  if (object.ready) unavailable('ordinary-release-receipt');
  const expectedCharge = privateOrdinaryChargeFingerprint({
    objectId: object.id, ownerId, projectId: object.project_id, bytes: object.bytes, sha256: object.sha256, uploadExpiresAt,
  });
  return closedUploadRelease('ordinary-release', object, uploadExpiresAt, claim, expectedCharge);
}

function confirmedAttachmentDisposition(ownerId, object, uploadExpiresAt, claim, detachedAlias) {
  if (!claim) return null;
  if (claim.competing_proof || detachedAlias) unavailable('confirmed-attachment-release-conflict');
  const { r2_version: r2Version, etag } = object;
  if (!object.ready || claim.seal_owner_id !== ownerId || claim.seal_project_id !== object.project_id ||
      (object.source === 'retirement' && object.retired_at < claim.prepared_at) ||
      claim.seal_version !== r2Version || claim.seal_etag !== etag || claim.original_version !== r2Version || claim.original_etag !== etag) {
    unavailable('confirmed-attachment-release-receipt');
  }
  const expectedCharge = privateConfirmedAttachmentChargeFingerprint({
    objectId: object.id, ownerId, projectId: object.project_id, bytes: object.bytes, sha256: object.sha256, uploadExpiresAt, r2Version, etag,
  });
  return closedUploadRelease('confirmed-attachment-release', object, uploadExpiresAt, claim, expectedCharge);
}

export function prepareLatexQuotaObjects(db, { now = Date.now, retirementReceiptNamespace, stageBalance } = {}) {
  if (retirementReceiptNamespace !== undefined &&
      (typeof retirementReceiptNamespace !== 'string' || !digestPattern.test(retirementReceiptNamespace))) {
    throw new TypeError('Private retirement accounting needs an exact provider namespace digest.');
  }
  const catalog = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?");
  const hasTable = name => Boolean(catalog.get('table', name));
  function family(names) {
    const count = names.filter(hasTable).length;
    return count === names.length ? 'present' : count ? 'partial' : 'absent';
  }

  const objects = family(['latex_private_assets', 'latex_private_asset_snapshot_refs']);
  const workingIndex = family(['latex_working_draft_asset_index', 'latex_working_draft_asset_refs']);
  const creation = family(['latex_private_creation_stages', 'latex_private_creation_parts', 'latex_private_creation_projects']);
  const retirement = family(['latex_private_asset_retirements', 'latex_private_asset_retirement_projects']);
  const receiptTable = hasTable('latex_private_asset_retirement_receipts');
  if (retirementReceiptNamespace && (retirement !== 'present' || !receiptTable)) unavailable('retirement-receipt-schema');
  const ordinaryEnabled = Boolean(retirementReceiptNamespace && hasTable('latex_private_upload_release_claims'));
  if (ordinaryEnabled && (objects !== 'present' || !hasTable('latex_private_upload_closures'))) unavailable('ordinary-release-schema');
  const confirmedAttachmentEnabled = Boolean(retirementReceiptNamespace && hasTable('latex_private_confirmed_attachment_release_claims'));
  if (confirmedAttachmentEnabled && (!ordinaryEnabled || !hasTable('latex_private_confirmed_attachment_seals') ||
      !hasTable('latex_private_asset_retirement_preparations'))) unavailable('confirmed-attachment-release-schema');
  const ordinaryClaimFor = ordinaryEnabled && db.prepare(`
    SELECT ${ordinaryClaimColumns.map(column => 'claim.' + column).join(', ')},
      closed.identity_sha256 AS closed_identity, closed.closed_at, deleted.object_id AS competing_receipt
    FROM latex_private_upload_release_claims AS claim
    LEFT JOIN latex_private_upload_closures AS closed ON closed.object_id = claim.object_id
    LEFT JOIN latex_private_asset_retirement_receipts AS deleted ON deleted.object_id = claim.object_id
    WHERE claim.object_id = ? AND claim.namespace_sha256 = ?`);
  const confirmedAttachmentClaimFor = confirmedAttachmentEnabled && db.prepare(`
    SELECT ${ordinaryClaimColumns.map(column => 'claim.' + column).join(', ')},
      closed.identity_sha256 AS closed_identity, closed.closed_at,
      seal.owner_id AS seal_owner_id, seal.project_id AS seal_project_id, seal.r2_version AS seal_version, seal.etag AS seal_etag,
      (EXISTS (SELECT 1 FROM main.latex_private_upload_release_claims WHERE object_id = claim.object_id)
        OR EXISTS (SELECT 1 FROM main.latex_private_asset_retirement_preparations WHERE object_id = claim.object_id)
        OR EXISTS (SELECT 1 FROM main.latex_private_asset_retirement_receipts WHERE object_id = claim.object_id)) AS competing_proof
    FROM main.latex_private_confirmed_attachment_release_claims AS claim
    LEFT JOIN main.latex_private_confirmed_attachment_seals AS seal ON seal.object_id = claim.object_id
    LEFT JOIN main.latex_private_upload_closures AS closed ON closed.object_id = claim.object_id
    WHERE claim.object_id = ? AND claim.namespace_sha256 = ?`);
  const detachedAlias = ordinaryEnabled && creation === 'present' &&
    db.prepare('SELECT 1 FROM latex_private_creation_parts WHERE id = ?');
  const projects = db.prepare('SELECT id, head_snapshot_id, revision, history_id FROM latex_projects WHERE owner_id = ? ORDER BY id');
  const ownedProject = ordinaryEnabled &&
    db.prepare('SELECT id, head_snapshot_id, revision, history_id FROM latex_projects WHERE owner_id = ? AND id = ?');
  const projectObjects = objects === 'present' && db.prepare(`
    SELECT id, project_id, path, bytes, sha256, r2_version, etag, operation_id, expires_at
    FROM latex_private_assets WHERE project_id = ? ORDER BY id`);
  const currentSnapshot = objects === 'present' && db.prepare(`
    SELECT format FROM latex_snapshots WHERE project_id = ? AND id = ? AND payload IS NOT NULL`);
  const savedRoots = objects === 'present' && db.prepare(`
    SELECT ref.asset_id, ref.path, saved.id AS snapshot_id, saved.format
    FROM latex_snapshots AS saved INDEXED BY latex_snapshot_retained_history
    CROSS JOIN latex_private_asset_snapshot_refs AS ref
    WHERE saved.project_id = ? AND saved.payload IS NOT NULL
      AND ref.project_id = saved.project_id AND ref.snapshot_id = saved.id
    ORDER BY saved.revision, ref.path`);
  const work = objects === 'present' && hasTable('latex_working_drafts') && db.prepare(`
    SELECT draft.owner_id, draft.base_snapshot_id, draft.digest, draft.byte_length,
      ${workingIndex === 'present' ? 'marker.digest' : 'NULL'} AS indexed_digest
    FROM latex_working_drafts AS draft
    ${workingIndex === 'present' ? 'LEFT JOIN latex_working_draft_asset_index AS marker ON marker.project_id = draft.project_id' : ''}
    WHERE draft.project_id = ?`);
  const workingRoots = workingIndex === 'present' && db.prepare(`
    SELECT asset_id, path FROM latex_working_draft_asset_refs WHERE project_id = ? ORDER BY path`);
  let legacyWorkingPayload;
  let addWorkingIndex;
  const prepareFootprintEdges = (table, filter = '') => db.prepare(`
    SELECT ref.asset_id, ref.path, asset.path AS asset_path, asset.bytes, asset.sha256, asset.r2_version, asset.etag
    FROM main.${table} AS ref LEFT JOIN main.latex_private_assets AS asset
      ON asset.project_id = ref.project_id AND asset.id = ref.asset_id
    WHERE ref.project_id = ? ${filter}`);
  let snapshotFootprintEdges;
  let workingFootprintEdges;
  // Load the proofs in retirement order. A conflicting receipt is an object-wide check,
  // while the fields used for storage credit must come from the configured namespace.
  const retiringObjects = retirement === 'present' && db.prepare(`
    SELECT r.object_id AS id, r.project_id, r.bytes, r.sha256, r.r2_version, r.etag, r.state, r.upload_expires_at,
      project.owner_id AS live_owner_id, d.project_id AS retirement_proven,
      marker.operation_id AS retirement_operation, marker.revision AS retirement_revision, marker.retired_at
      ${retirementReceiptNamespace ? ', ' + joinedRetirementReceipt.select : ''}
      ${ordinaryEnabled ? ', ' + joinedOrdinaryClaim.select + `,
        closed.identity_sha256 AS closed_identity, closed.closed_at,
        EXISTS (SELECT 1 FROM latex_private_asset_retirement_receipts WHERE object_id = claim.object_id) AS competing_receipt
        ${detachedAlias ? ', EXISTS (SELECT 1 FROM latex_private_creation_parts WHERE id = claim.object_id) AS detached_alias' : ''}
      ` : ''}
    FROM latex_private_asset_retirements AS r
    LEFT JOIN latex_projects AS project ON project.id = r.project_id
    LEFT JOIN latex_private_asset_retirement_projects AS marker ON marker.project_id = r.project_id AND marker.owner_id = r.owner_id
    LEFT JOIN latex_deleted_projects AS d ON d.project_id = marker.project_id AND d.owner_id = marker.owner_id
      AND d.operation_id = marker.operation_id AND d.revision = marker.revision
    ${retirementReceiptNamespace ? `LEFT JOIN latex_private_asset_retirement_receipts AS receipt
      ON receipt.object_id = r.object_id AND receipt.namespace_sha256 = $namespace` : ''}
    ${ordinaryEnabled ? `LEFT JOIN latex_private_upload_release_claims AS claim
      ON claim.object_id = r.object_id AND claim.namespace_sha256 = $namespace
    LEFT JOIN latex_private_upload_closures AS closed ON closed.object_id = claim.object_id` : ''}
    WHERE r.owner_id = $ownerId ORDER BY r.object_id`);
  const retirementProof = retirement === 'present' ? `
    LEFT JOIN latex_private_asset_retirement_projects AS marker ON marker.project_id = deleted.project_id
      AND marker.owner_id = deleted.owner_id AND marker.operation_id = deleted.operation_id AND marker.revision = deleted.revision` : '';
  const uncoveredDeletes = catalog.get('index', 'latex_deleted_projects_by_owner') && db.prepare(`
    SELECT 1 FROM latex_deleted_projects AS deleted INDEXED BY latex_deleted_projects_by_owner
    ${retirementProof}
    WHERE deleted.owner_id = ? ${retirement === 'present' ? 'AND marker.project_id IS NULL' : ''} LIMIT 1`);
  const stageSource = `
    SELECT stage.id, stage.bytes, stage.expires_at, stage.promoted_project_id,
      CASE
        WHEN stage.promoted_project_id IS NULL THEN 'unpromoted'
        WHEN project.owner_id = stage.owner_id AND enrolled.project_id IS NOT NULL
          AND created.project_id IS NOT NULL THEN 'project'
        WHEN project.id IS NULL AND deleted.owner_id = stage.owner_id
          AND deleted.creator_id = stage.owner_id AND deleted.creation_operation_id = stage.operation_id THEN 'deleted'
      END AS status,
      ${retirement === 'present' ? 'marker.project_id IS NOT NULL' : '0'} AS retirement_proven
    FROM latex_private_creation_stages AS stage
    LEFT JOIN latex_projects AS project ON project.id = stage.promoted_project_id
    LEFT JOIN latex_private_creation_projects AS enrolled ON enrolled.project_id = project.id
    LEFT JOIN latex_project_creations AS created ON created.project_id = project.id
      AND created.owner_id = stage.owner_id AND created.operation_id = stage.operation_id
    LEFT JOIN latex_deleted_projects AS deleted ON deleted.project_id = stage.promoted_project_id
    ${retirementProof}
    WHERE stage.owner_id = ?`;
  const stages = creation === 'present' && db.prepare(stageSource + ' ORDER BY stage.operation_id');
  const parts = creation === 'present' && db.prepare(`
    SELECT id, path, bytes, sha256, r2_version, etag FROM latex_private_creation_parts WHERE stage_id = ? ORDER BY path`);
  const canProjectStages = creation === 'present' && objects === 'present' && retirementReceiptNamespace !== undefined &&
    stageBalance?.namespaceSha256 === retirementReceiptNamespace && typeof stageBalance.readOwnerStages === 'function';
  const promotedStages = canProjectStages && db.prepare(stageSource +
    ' AND stage.promoted_project_id IS NOT NULL ORDER BY stage.operation_id');
  const activeStage = canProjectStages && db.prepare(`
    SELECT bytes, expires_at FROM latex_private_creation_stages
    WHERE id = ? AND owner_id = ? AND promoted_project_id IS NULL`);
  const activeParts = canProjectStages && db.prepare(`
    SELECT part.id, part.path, part.bytes, part.sha256, part.r2_version, part.etag,
      asset.id AS live_alias, ${retirement === 'present' ? 'retired.object_id' : 'NULL'} AS retirement_alias
    FROM latex_private_creation_parts AS part
    LEFT JOIN latex_private_assets AS asset ON asset.id = part.id
    ${retirement === 'present' ? 'LEFT JOIN latex_private_asset_retirements AS retired ON retired.object_id = part.id' : ''}
    WHERE part.stage_id = ? ORDER BY part.path LIMIT ?`);

  function readProject(project, ownerId, seen, adopted, record) {
    const usage = emptyProject(project.id);
    if (!projectObjects) return { usage, objects: 0 };
    const allocated = new Map();
    for (const row of projectObjects.iterate(project.id)) {
      const object = { ...allocation(row), category: 0, source: 'project' };
      trackProjectObject(seen, adopted, object);
      allocated.set(object.id, object);
    }
    if (!allocated.size) return { usage, objects: 0 };

    record(['project', project.id, project.head_snapshot_id, project.revision, project.history_id]);
    if (project.head_snapshot_id !== null && !currentSnapshot.get(project.id, project.head_snapshot_id)) unavailable('current-snapshot');
    for (const edge of savedRoots.iterate(project.id)) {
      if (edge.format !== 'yjs-v1') unavailable('snapshot-reference');
      const current = edge.snapshot_id === project.head_snapshot_id;
      markRoot(allocated, edge, current ? 3 : 2);
      record(['saved-root', current, edge.snapshot_id, edge.path, edge.asset_id]);
    }
    const draft = work && work.get(project.id);
    if (draft) {
      if (draft.owner_id !== ownerId || draft.digest !== draft.indexed_digest || !digestPattern.test(draft.digest)) unavailable('working-index');
      record(['working-scope', draft.base_snapshot_id, draft.digest]);
      for (const edge of workingRoots.iterate(project.id)) {
        markRoot(allocated, edge, 1);
        record(['working-root', edge.path, edge.asset_id]);
      }
    }
    let objects = 0;
    for (const object of allocated.values()) {
      record(['project-object', object.path, projectCategories[object.category], object.expires_at, ...objectIdentity(object)]);
      const claim = ordinaryClaimFor && ordinaryClaimFor.get(object.id, retirementReceiptNamespace);
      const conflict = claim && (claim.competing_receipt !== null || detachedAlias && detachedAlias.get(object.id));
      const ordinary = ordinaryDisposition(ownerId, object, object.expires_at, claim, conflict);
      const attachment = readConfirmedAttachmentDisposition(ownerId, object, object.expires_at);
      const release = attachment ?? ordinary;
      if (release) record(release.ledgerEntry);
      if (release?.confirmed) continue;
      charge(usage, projectCategories[object.category], object.bytes);
      charge(usage, 'totalBytes', object.bytes);
      objects++;
    }
    return { usage, objects };
  }

  function readConfirmedAttachmentDisposition(ownerId, object, uploadExpiresAt) {
    const claim = confirmedAttachmentClaimFor && confirmedAttachmentClaimFor.get(object.id, retirementReceiptNamespace);
    return confirmedAttachmentDisposition(ownerId, object, uploadExpiresAt, claim, claim && detachedAlias && detachedAlias.get(object.id));
  }

  function readRetirements(ownerId, seen, account, record) {
    if (!retiringObjects) return;
    const parameters = { $ownerId: ownerId, ...(retirementReceiptNamespace && { $namespace: retirementReceiptNamespace }) };
    for (const row of retiringObjects.iterate(parameters)) {
      const { id, project_id, bytes, sha256, r2_version, etag, retired_at } = row;
      const retired = { ...allocation({ id, project_id, bytes, sha256, r2_version, etag, retired_at }), source: 'retirement' };
      const state = retired.ready ? 'pending-observed' : 'pending-unobserved';
      if (row.state !== state || !row.retirement_proven ||
          (row.live_owner_id !== null && row.live_owner_id !== ownerId)) unavailable('retirement');
      record(['retirement', retired.project_id, row.retirement_operation, row.retirement_revision, row.retired_at,
        row.state, row.upload_expires_at, ...objectIdentity(retired)]);
      const claim = ordinaryEnabled && joinedOrdinaryClaim.read(row);
      if (claim) {
        claim.closed_identity = row.closed_identity;
        claim.closed_at = row.closed_at;
      }
      const ordinary = ordinaryDisposition(ownerId, retired, row.upload_expires_at, claim, row.competing_receipt || row.detached_alias);
      const attachment = readConfirmedAttachmentDisposition(ownerId, retired, row.upload_expires_at);
      const release = attachment ?? ordinary;
      const receipt = retirementReceiptNamespace && joinedRetirementReceipt.read(row);
      if (receipt) record(releasedRetirement(ownerId, row, receipt));
      if (charged(seen, retired)) {
        if (seen.get(retired.id).project_id !== retired.project_id || receipt) unavailable('retirement-project');
      } else {
        if (release && row.live_owner_id !== null) unavailable(attachment ? 'confirmed-attachment-release-conflict' : 'ordinary-release-conflict');
        if (release) record(release.ledgerEntry);
        seen.set(retired.id, retired);
        if (!receipt && !release?.confirmed) charge(account, 'pendingReleaseBytes', retired.bytes);
      }
    }
  }

  function verifiedStageBalance(ownerId, seen) {
    if (!activeStage) return null;
    // An empty verified list means the projection has accounted for every unpromoted stage.
    const balance = stageBalance.readOwnerStages(ownerId);
    if (!Array.isArray(balance?.stages) || balance.stages.length > maxPendingOwnerStages ||
        typeof balance.ledgerDigest !== 'string' || !digestPattern.test(balance.ledgerDigest)) return null;
    const active = [];
    let previousId = '';
    for (const entry of balance.stages) {
      const { id, bytes } = entry ?? {};
      if (!isId(id) || id <= previousId || !Number.isSafeInteger(bytes) || bytes <= 0) return null;
      previousId = id;
      const source = activeStage.get(id, ownerId);
      if (!source || !Number.isSafeInteger(source.expires_at) || source.expires_at < 0 || bytes > source.bytes) return null;
      const rows = activeParts.all(id, projectFileLimit + 1);
      if (rows.length > projectFileLimit || rows.some(row => !row.id.startsWith('create-') ||
          row.live_alias !== null || row.retirement_alias !== null || seen.has(row.id))) return null;
      const objects = rows.map(allocation);
      let originalBytes = 0;
      let readyBytes = 0;
      for (const object of objects) {
        originalBytes += object.bytes;
        if (object.ready) readyBytes += object.bytes;
      }
      if (originalBytes !== source.bytes || bytes < readyBytes) return null;
      active.push({ id, bytes, originalBytes: source.bytes, expiresAt: source.expires_at, objects });
    }
    return { ledgerDigest: balance.ledgerDigest, active };
  }

  function readCreation(ownerId, time, seen, adopted, account, record) {
    if (!stages && adopted.size) unavailable('detached-schema');
    if (!stages) return;
    const balance = verifiedStageBalance(ownerId, seen);
    if (balance) {
      record(['detached-stage-balance', balance.ledgerDigest]);
      for (const { id, bytes, originalBytes, expiresAt, objects } of balance.active) {
        const expired = expiresAt <= time;
        record(['detached-active-stage', id, bytes, originalBytes, expiresAt, expired]);
        for (const object of objects) {
          seen.set(object.id, { ...object, source: 'detached' });
          record(['detached-object', object.path, ...objectIdentity(object)]);
        }
        charge(account, expired ? 'detachedExpiredBytes' : 'detachedPendingBytes', bytes);
      }
    }
    for (const stage of (balance ? promotedStages : stages).iterate(ownerId)) {
      if (!stage.status || !Number.isSafeInteger(stage.expires_at)) unavailable('detached-stage');
      const expired = stage.status === 'unpromoted' && stage.expires_at <= time;
      record(['detached-stage', stage.id, stage.status, stage.promoted_project_id, stage.bytes, stage.expires_at, expired]);
      let stageBytes = 0;
      for (const row of parts.iterate(stage.id)) {
        const part = allocation(row);
        stageBytes += part.bytes;
        const previous = seen.get(part.id);
        if (stage.status === 'project') {
          if (!part.ready || !previous?.ready || previous.source !== 'project' || previous.path !== part.path ||
              previous.project_id !== stage.promoted_project_id || previous.operation_id !== 'private-create:' + part.id ||
              !charged(seen, part) || !adopted.delete(part.id)) unavailable('detached-promotion');
          record(['promoted-alias', part.id]);
        } else if (stage.status === 'deleted') {
          if (!part.ready) unavailable('detached-retirement');
          if (previous && (previous.source !== 'retirement' || previous.project_id !== stage.promoted_project_id)) {
            unavailable('detached-retirement');
          }
          if (!charged(seen, part) && !stage.retirement_proven) {
            seen.set(part.id, { ...part, source: 'legacy-retirement', project_id: stage.promoted_project_id });
            record(['legacy-retirement', part.path, ...objectIdentity(part)]);
            charge(account, 'pendingReleaseBytes', part.bytes);
          }
        } else {
          if (previous && previous.source !== 'retirement') unavailable('detached-reservation');
          if (!charged(seen, part)) {
            seen.set(part.id, { ...part, source: 'detached' });
            record(['detached-object', part.path, ...objectIdentity(part)]);
            charge(account, expired ? 'detachedExpiredBytes' : 'detachedPendingBytes', part.bytes);
          }
        }
      }
      if (!Number.isSafeInteger(stageBytes) || stageBytes <= 0 || stage.bytes !== stageBytes) unavailable('detached-amount');
    }
    if (adopted.size) unavailable('detached-promotion');
  }

  function validateSchema() {
    if ([objects, workingIndex, creation, retirement].includes('partial') ||
        objects === 'present' && !work || creation === 'present' && objects !== 'present') unavailable('schema');
  }

  function indexLegacyWorkingDraft(ownerId, projectId, verifyNoReferences) {
    if (!db.isTransaction || !isId(ownerId) || !isId(projectId)) {
      throw new TypeError('Private working draft indexing requires a trusted owner, project and active SQLite transaction.');
    }
    if (!work || !workingRoots) unavailable('schema');
    const draft = work.get(projectId);
    if (!draft) return;
    if (draft.owner_id !== ownerId || !digestPattern.test(draft.digest) ||
        (draft.indexed_digest !== null && draft.indexed_digest !== draft.digest)) unavailable('working-index');
    if (draft.indexed_digest !== null) return;

    if (!Number.isSafeInteger(draft.byte_length) || draft.byte_length < 1 || draft.byte_length > maxRoomUpdateBytes ||
        workingRoots.get(projectId)) unavailable('working-index');
    legacyWorkingPayload ??= db.prepare(`SELECT payload FROM latex_working_drafts
      WHERE project_id = ? AND length(payload) = ?`);
    const payload = legacyWorkingPayload.get(projectId, draft.byte_length)?.payload;
    if (!payload || createHash('sha256').update(payload).digest('hex') !== draft.digest ||
        !verifyNoReferences(payload)) unavailable('working-index');

    // The next quota read will require a working index as soon as an object exists.
    // Only backfill an empty index after verifying the exact unindexed draft.
    addWorkingIndex ??= db.prepare('INSERT INTO latex_working_draft_asset_index (project_id, digest) VALUES (?, ?)');
    addWorkingIndex.run(projectId, draft.digest);
  }

  function matchesRetainedFootprint(kind, projectId, rootId, references) {
    if (!db.isTransaction) throw new TypeError('Private root verification requires an active SQLite transaction.');
    if (!isId(projectId) || !isId(rootId) || !Array.isArray(references) ||
        references.length > projectFileLimit || !['snapshot', 'working'].includes(kind) ||
        kind === 'working' && rootId !== projectId || objects === 'partial' || workingIndex === 'partial') return false;
    if (objects === 'absent') return workingIndex === 'absent' && references.length === 0;

    let edges;
    if (kind === 'snapshot') {
      if (currentSnapshot.get(projectId, rootId)?.format !== 'yjs-v1') return false;
      snapshotFootprintEdges ??= prepareFootprintEdges('latex_private_asset_snapshot_refs', 'AND ref.snapshot_id = ?');
      edges = snapshotFootprintEdges.iterate(projectId, rootId);
    } else {
      const draft = work && work.get(projectId);
      if (!draft || !digestPattern.test(draft.digest) ||
          ((references.length || draft.indexed_digest !== null) && draft.digest !== draft.indexed_digest)) return false;
      if (workingIndex === 'absent') return references.length === 0;
      workingFootprintEdges ??= prepareFootprintEdges('latex_working_draft_asset_refs');
      edges = workingFootprintEdges.iterate(projectId);
    }

    const remaining = new Map(references.map(reference => [reference.path, reference]));
    if (remaining.size !== references.length) return false;
    for (const edge of edges) {
      const reference = remaining.get(edge.path);
      if (!reference || reference.assetId !== edge.asset_id || edge.asset_path !== edge.path ||
          reference.bytes !== edge.bytes || reference.sha256 !== edge.sha256 || !hasReadyLocator(edge)) return false;
      remaining.delete(edge.path);
    }
    return remaining.size === 0;
  }

  function allocationProject(ownerId, projectId) {
    if (!db.isTransaction || !isId(ownerId) || !isId(projectId)) {
      throw new TypeError('Private project allocation requires a trusted owner, project and active SQLite transaction.');
    }
    if (!ownedProject) return null;
    validateSchema();
    const project = ownedProject.get(ownerId, projectId);
    if (!project) unavailable('project-allocation');
    return project;
  }

  function readOwner(ownerId, scanned) {
    if (!db.isTransaction || !isId(ownerId)) {
      throw new TypeError('Private object quota requires a trusted owner and an active SQLite transaction.');
    }
    validateSchema();
    const time = now();
    if (!Number.isSafeInteger(time) || time < 0) throw new TypeError('Invalid private object quota time.');
    const ledger = createHash('sha256');
    const record = data => ledger.update(JSON.stringify(data) + '\n');
    record(['latex-private-object-quota-v1', ownerId]);
    const seen = new Map();
    const adopted = new Set();
    const account = {
      currentBytes: 0, historyBytes: 0, workingBytes: 0, unrootedBytes: 0,
      detachedPendingBytes: 0, detachedExpiredBytes: 0, pendingReleaseBytes: 0, totalBytes: 0,
    };
    const ownerProjects = projects.all(ownerId).map(project => {
      if (project.id !== scanned?.project.id) return readProject(project, ownerId, seen, adopted, record).usage;
      const original = scanned.project;
      if (project.revision !== original.revision || project.head_snapshot_id !== original.head_snapshot_id ||
          project.history_id !== original.history_id) unavailable('project-allocation');
      for (const object of scanned.seen.values()) trackProjectObject(seen, adopted, object);
      for (const entry of scanned.entries) record(entry);
      return scanned.usage;
    });
    if (scanned && !ownerProjects.some(project => project.projectId === scanned.project.id)) unavailable('project-allocation');
    for (const project of ownerProjects) {
      for (const key of projectCategories) charge(account, key, project[key]);
    }
    readRetirements(ownerId, seen, account, record);
    readCreation(ownerId, time, seen, adopted, account, record);
    for (const key of accountCategories) charge(account, 'totalBytes', account[key]);
    const releaseCoverage = !uncoveredDeletes || uncoveredDeletes.get(ownerId) ? 'legacy-unverified' : 'complete';
    record(['release-coverage', releaseCoverage]);
    return { ...account, releaseCoverage, ledgerDigest: ledger.digest('hex'), projects: ownerProjects };
  }

  return {
    indexLegacyWorkingDraft,
    matchesRetainedFootprint,
    projectAllocation(ownerId, projectId) {
      const project = allocationProject(ownerId, projectId);
      if (!project) return null;
      const { usage, objects } = readProject(project, ownerId, new Map(), new Set(), () => {});
      return { objects, bytes: usage.totalBytes };
    },
    withProjectAllocation(ownerId, projectId, check) {
      const project = allocationProject(ownerId, projectId);
      if (!project) return check(null);
      const seen = new Map();
      const entries = [];
      const { usage, objects } = readProject(project, ownerId, seen, new Set(), entry => entries.push(entry));
      let scanned = { project, usage, seen, entries };
      // The admission callback runs synchronously in this transaction, before the allocation write.
      try {
        return check({ objects, bytes: usage.totalBytes }, () => {
          if (!scanned) throw new Error('The private project allocation read has ended.');
          const inventory = scanned;
          scanned = null;
          return readOwner(ownerId, inventory);
        });
      } finally { scanned = null; }
    },
    read(ownerId) { return readOwner(ownerId); },
  };
}
