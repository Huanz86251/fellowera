import { createHash } from 'node:crypto';
import { projectFileLimit } from '../src/latex/project.js';
import { maxPendingOwnerStages, maxPendingServiceStages, maxPrivateCreationManifestBytes,
  preparePrivateStageClosureGuardCheck, readStoredPrivateCreationManifest } from './latex-account-private-creation.mjs';
import { expiredReservationFingerprint } from './latex-account-private-reclamation-report.mjs';

const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const partIdentifier = /^create-[A-Za-z0-9_-]{1,121}$/u;
const digest = /^[a-f0-9]{64}$/u;
const version = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etag = /^[a-f0-9]{32}$/u;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const whole = value => Number.isSafeInteger(value) && value >= 0;
const stageTables = ['latex_private_creation_stages', 'latex_private_creation_parts',
  'latex_private_creation_projects', 'latex_private_creation_stage_closures'];
const unsupported = ['latex_private_creation_projects', 'latex_private_asset_write_attempts',
  'latex_private_upload_release_claims', 'latex_private_upload_release_receipts', 'latex_private_asset_retirement_receipts',
  'latex_private_asset_retirement_preparations'];
const stageSettlement = ['latex_private_creation_release_claims', 'latex_private_creation_release_receipts',
  'latex_private_stage_balance_scope', 'latex_private_stage_balances',
  'latex_private_stage_balance_receipts', 'latex_private_stage_balance_owners'];
const aliases = [
  ['latex_private_assets', 'id'], ['latex_private_asset_retirements', 'object_id'],
  ['latex_private_asset_snapshot_refs', 'asset_id'], ['latex_working_draft_asset_refs', 'asset_id'],
  ['latex_private_upload_closures', 'object_id'],
];

function hold() {
  throw Object.assign(new Error('account-recovery-copy-held: unverified-detached-private-stage-debt'), {
    code: 'account-recovery-copy-held', reason: 'unverified-detached-private-stage-debt',
  });
}

function checkAliases(db) {
  for (const [table, column] of aliases) {
    if (db.prepare(`SELECT 1 FROM main.${table} AS linked
      WHERE EXISTS (SELECT 1 FROM main.latex_private_creation_parts AS part WHERE part.id = linked.${column}) LIMIT 1`).get()) hold();
  }
  for (const table of ['latex_private_creation_parts', 'latex_private_creation_stage_closures']) {
    if (db.prepare(`SELECT 1 FROM main.${table} AS linked
      WHERE NOT EXISTS (SELECT 1 FROM main.latex_private_creation_stages AS stage WHERE stage.id = linked.stage_id)
      LIMIT 1`).get()) hold();
  }
}

function readStages(db, capturedAt, totals, partsSeen, record, inspected) {
  checkAliases(db);
  const stages = db.prepare(`SELECT stage.id, stage.owner_id, stage.operation_id, stage.channel, stage.binding_digest,
    CASE WHEN octet_length(stage.manifest) <= ${maxPrivateCreationManifestBytes} THEN stage.manifest END AS manifest,
    stage.manifest_digest, stage.bytes, stage.expires_at, stage.promoted_project_id,
    closed.stage_id AS closed_id, closed.identity_sha256, closed.closed_at,
    EXISTS (SELECT 1 FROM main.latex_project_creations AS created
      WHERE created.owner_id = stage.owner_id AND created.operation_id = stage.operation_id)
    OR EXISTS (SELECT 1 FROM main.latex_deleted_projects AS deleted
      WHERE deleted.creator_id = stage.owner_id AND deleted.creation_operation_id = stage.operation_id) AS operation_used
    FROM main.latex_private_creation_stages AS stage
    LEFT JOIN main.latex_private_creation_stage_closures AS closed ON closed.stage_id = stage.id
    ORDER BY stage.owner_id COLLATE BINARY, stage.id COLLATE BINARY LIMIT ${maxPendingServiceStages + 1}`);
  const readParts = db.prepare(`SELECT part.id, part.path, part.bytes, part.sha256, part.r2_version, part.etag,
    tracked.bytes AS registered_bytes, tracked.sha256 AS registered_sha256, tracked.registered_at,
    tracked.settled_count, tracked.last_settled_at
    FROM main.latex_private_creation_parts AS part
    LEFT JOIN main.latex_private_asset_write_tracking AS tracked ON tracked.object_id = part.id
    WHERE part.stage_id = ? ORDER BY part.path COLLATE BINARY LIMIT ${projectFileLimit + 1}`);
  const guarded = preparePrivateStageClosureGuardCheck(db);
  let count = 0;
  for (const stage of stages.iterate()) {
    const { id, owner_id: owner, operation_id: operation, channel, binding_digest: bindingDigest,
      manifest, manifest_digest: manifestDigest, bytes, expires_at: expiresAt,
      promoted_project_id: promoted, closed_id: closedId, identity_sha256: closedIdentity, closed_at: closedAt } = stage;
    const ownerTotals = totals.get(owner);
    if (++count > maxPendingServiceStages || !ownerTotals || ++ownerTotals.count > maxPendingOwnerStages ||
        !matches(id, identifier) || !matches(operation, identifier) || !matches(bindingDigest, digest) ||
        !whole(expiresAt) || expiresAt === 0 || promoted !== null || stage.operation_used) hold();
    const plan = readStoredPrivateCreationManifest(manifest, manifestDigest, channel);
    if (!plan || plan.assetBytes !== bytes) hold();
    if (closedId !== null && (!whole(closedAt) || closedAt < expiresAt || closedAt > capturedAt ||
        !matches(closedIdentity, digest) || !guarded())) hold();
    record([id, owner, operation, channel, bindingDigest, manifestDigest, bytes, expiresAt, closedIdentity, closedAt]);
    const assets = new Map(plan.assets.map(part => [part.path, part]));
    const rows = readParts.all(id);
    // Closure fingerprints use the worklist's SQLite path order and exact public fields.
    const sealObjects = closedId === null && !inspected ? null : [];
    let latestSettlement = 0;
    if (rows.length !== assets.size) hold();
    for (const part of rows) {
      const { id: partId, path, bytes: partBytes, sha256, r2_version: r2Version, etag: r2Etag,
        registered_at: registeredAt, settled_count: settledCount, last_settled_at: lastSettledAt } = part;
      const expected = assets.get(path);
      if (!expected || expected.bytes !== partBytes || expected.sha256 !== sha256 ||
          !matches(partId, partIdentifier) || partsSeen.has(partId) ||
          (!(r2Version === null && r2Etag === null) && (!matches(r2Version, version) || !matches(r2Etag, etag))) ||
          part.registered_bytes !== partBytes || part.registered_sha256 !== sha256 ||
          !whole(registeredAt) || registeredAt > capturedAt || registeredAt >= expiresAt || !whole(settledCount) ||
          (settledCount === 0 ? lastSettledAt !== null :
            !whole(lastSettledAt) || lastSettledAt < registeredAt || lastSettledAt > capturedAt)) hold();
      assets.delete(path);
      partsSeen.add(partId);
      record([partId, path, partBytes, sha256, r2Version, r2Etag, registeredAt, settledCount, lastSettledAt]);
      sealObjects?.push({ objectId: partId, key: 'staged/' + partId, path, bytes: partBytes, sha256, r2Version, etag: r2Etag });
      if (inspected) latestSettlement = Math.max(latestSettlement, lastSettledAt ?? 0);
    }
    if (sealObjects) {
      const source = { kind: 'expired-detached-stage', stageId: id, ownerId: owner, operationId: operation,
        channel, manifestDigest, expiresAt };
      if (closedId !== null && expiredReservationFingerprint(source, sealObjects) !== closedIdentity) hold();
      inspected?.push({ source, identitySha256: closedIdentity, closedAt, bytes, objects: sealObjects,
        lastSettledAt: latestSettlement });
    }
    ownerTotals[expiresAt <= capturedAt ? 'expired' : 'pending'] += bytes;
  }
}

// Run inside the recovery transaction, after authenticating the archived database.
// The stage payloads remain outside the confirmed private snapshot mapping.
function prepareStages(db, capturedAt, accountIds, inspected) {
  if (!db.isTransaction || !whole(capturedAt) || !Array.isArray(accountIds) || !accountIds.length ||
      accountIds.length > 128 || accountIds.some(id => !matches(id, identifier)) ||
      new Set(accountIds).size !== accountIds.length) {
    throw new TypeError('Detached stage recovery requires the archive clock, enrolled accounts and writer transaction.');
  }
  const hasTable = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?");
  const present = table => Boolean(hasTable.get(table));
  const unsupportedTables = inspected ? unsupported : [...unsupported, ...stageSettlement];
  if (db.prepare("SELECT 1 FROM temp.sqlite_schema WHERE lower(name) GLOB 'latex_*' LIMIT 1").get() ||
      unsupportedTables.some(table => present(table) && db.prepare('SELECT 1 FROM main.' + table + ' LIMIT 1').get())) hold();
  const owners = [...accountIds].sort();
  const enrolled = present('latex_project_lifecycle_owners') &&
    db.prepare('SELECT 1 FROM main.latex_project_lifecycle_owners WHERE owner_id = ?');
  if (!enrolled || owners.some(id => !enrolled.get(id))) hold();
  const totals = new Map(owners.map(id => [id, { count: 0, pending: 0, expired: 0 }]));
  const partsSeen = new Set();
  const proof = createHash('sha256');
  const record = value => proof.update(JSON.stringify(value) + '\n');
  record(['fellowera-detached-private-recovery-debt-v1', capturedAt, owners]);
  if (stageTables.some(present)) {
    if (!stageTables.every(present)) hold();
    const hasStages = db.prepare('SELECT 1 FROM main.latex_private_creation_stages LIMIT 1').get();
    if (hasStages) {
      const required = [...aliases.map(([table]) => table), 'latex_project_creations', 'latex_deleted_projects',
        'latex_private_asset_write_tracking', 'latex_private_asset_write_attempts'];
      if (!required.every(present)) hold();
      readStages(db, capturedAt, totals, partsSeen, record, inspected);
    } else if (stageTables.slice(1).some(table => db.prepare('SELECT 1 FROM main.' + table + ' LIMIT 1').get())) hold();
  }

  return Object.freeze({
    sha256: proof.digest('hex'),
    hasTrackedPart: objectId => db.isTransaction && partsSeen.has(objectId),
    verify(ownerId, usage) {
      const expected = totals.get(ownerId);
      if (!db.isTransaction || !expected || usage?.detachedPendingBytes !== expected.pending ||
          usage?.detachedExpiredBytes !== expected.expired) hold();
    },
  });
}

export function prepareDetachedPrivateRecoveryStages(db, capturedAt, accountIds) {
  return prepareStages(db, capturedAt, accountIds);
}

// This census proves source identity only. The caller separately verifies any
// recorded credits before projecting reduced balances.
export function inspectArchivedPrivateRecoveryStages(db, capturedAt, accountIds) {
  const stages = [];
  const { sha256, hasTrackedPart } = prepareStages(db, capturedAt, accountIds, stages);
  return { stages, sha256, hasTrackedPart };
}
