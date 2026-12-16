import { prepareDetachedPrivateRecoveryStages } from './latex-account-private-recovery-stage.mjs';

const unsupportedOrdinaryDebtTables = ['latex_private_asset_write_attempts', 'latex_private_upload_closures',
  'latex_private_upload_release_claims', 'latex_private_upload_release_receipts', 'latex_private_asset_retirement_receipts',
  'latex_private_asset_retirement_preparations'];

function hold() {
  throw Object.assign(new Error('account-recovery-copy-held: unverified-ordinary-private-debt'), {
    code: 'account-recovery-copy-held', reason: 'unverified-ordinary-private-debt',
  });
}

// Shared by the recovery proofs. Only the verified stage proof can admit disjoint tracking rows.
export function prepareOrdinaryDebtWithVerifiedStages(db, capturedAt, stages) {
  if (!db.isTransaction || !Number.isSafeInteger(capturedAt)) {
    throw new TypeError('Ordinary debt recovery requires the archive clock and writer transaction.');
  }
  const schema = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?");
  const required = ['latex_private_assets', 'latex_private_asset_write_tracking', 'latex_private_asset_write_attempts',
    'latex_private_asset_retirements', 'latex_private_asset_retirement_projects'];
  if (!required.every(name => schema.get(name)) ||
      unsupportedOrdinaryDebtTables.some(table => schema.get(table) && db.prepare('SELECT 1 FROM main.' + table + ' LIMIT 1').get())) hold();
  const ambiguous = db.prepare(`SELECT tracked.object_id AS id, asset.id AS allocation_id, retired.object_id AS retirement_id
    FROM main.latex_private_asset_write_tracking AS tracked
    LEFT JOIN main.latex_private_assets AS asset ON asset.id = tracked.object_id
    LEFT JOIN main.latex_private_asset_retirements AS retired ON retired.object_id = tracked.object_id
    WHERE (asset.id IS NULL AND retired.object_id IS NULL) OR (asset.id IS NOT NULL AND retired.object_id IS NOT NULL)
      OR tracked.bytes IS NOT coalesce(asset.bytes, retired.bytes) OR tracked.sha256 IS NOT coalesce(asset.sha256, retired.sha256)
      OR tracked.registered_at > $capture
      OR (tracked.settled_count = 0 AND tracked.last_settled_at IS NOT NULL)
      OR (tracked.settled_count > 0 AND (tracked.last_settled_at IS NULL OR tracked.last_settled_at < tracked.registered_at
        OR tracked.last_settled_at > $capture))`);
  const untracked = db.prepare(`SELECT 1 FROM main.latex_private_assets AS asset
    JOIN main.latex_projects AS project ON project.id = asset.project_id
    LEFT JOIN main.latex_private_asset_write_tracking AS tracked ON tracked.object_id = asset.id
    LEFT JOIN main.latex_project_lifecycle_owners AS enrolled ON enrolled.owner_id = project.owner_id
    WHERE asset.r2_version IS NULL AND (tracked.object_id IS NULL OR enrolled.owner_id IS NULL
      OR asset.id GLOB 'create-*' OR asset.expires_at < tracked.registered_at) LIMIT 1`);
  const retirement = db.prepare(`SELECT 1 FROM main.latex_private_asset_retirements AS retired
    LEFT JOIN main.latex_private_asset_write_tracking AS tracked ON tracked.object_id = retired.object_id
    LEFT JOIN main.latex_private_asset_retirement_projects AS journal USING (project_id, owner_id)
    LEFT JOIN main.latex_deleted_projects AS deleted ON deleted.project_id = retired.project_id AND deleted.owner_id = retired.owner_id
      AND deleted.operation_id = journal.operation_id AND deleted.revision = journal.revision
    LEFT JOIN main.latex_project_lifecycle_owners AS enrolled ON enrolled.owner_id = retired.owner_id
    WHERE tracked.object_id IS NULL OR deleted.project_id IS NULL OR enrolled.owner_id IS NULL OR retired.object_id GLOB 'create-*'
      OR journal.retired_at > $capture OR journal.retired_at < tracked.registered_at OR retired.upload_expires_at < tracked.registered_at
      OR EXISTS (SELECT 1 FROM main.latex_projects AS live WHERE live.id = retired.project_id) LIMIT 1`);
  for (const { id, allocation_id: allocation, retirement_id: retired } of ambiguous.iterate({ $capture: capturedAt })) {
    if (allocation !== null || retired !== null || !stages?.hasTrackedPart(id)) hold();
  }
  if (untracked.get() || retirement.get({ $capture: capturedAt })) hold();

  const unconfirmedTotal = db.prepare(`SELECT coalesce(sum(asset.bytes), 0) AS bytes
    FROM main.latex_projects AS project JOIN main.latex_private_assets AS asset ON asset.project_id = project.id
    WHERE project.owner_id = ? AND asset.r2_version IS NULL AND asset.etag IS NULL`);
  const retirementTotal = db.prepare(`SELECT coalesce(sum(bytes), 0) AS bytes
    FROM main.latex_private_asset_retirements WHERE owner_id = ?`);
  return (ownerId, usage) => {
    if (!db.isTransaction || (!stages && (usage.detachedPendingBytes !== 0 || usage.detachedExpiredBytes !== 0)) ||
        usage.unrootedBytes !== unconfirmedTotal.get(ownerId).bytes ||
        usage.pendingReleaseBytes !== retirementTotal.get(ownerId).bytes) hold();
    stages?.verify(ownerId, usage);
  };
}

export function prepareOrdinaryPrivateRecoveryDebt(db, capturedAt) {
  return prepareOrdinaryDebtWithVerifiedStages(db, capturedAt);
}

// Both proofs use the same archive transaction. Only the stage validator can admit
// a tracking row that lacks an ordinary allocation or retirement record.
export function prepareCombinedPrivateRecoveryDebt(db, capturedAt, accountIds) {
  const stages = prepareDetachedPrivateRecoveryStages(db, capturedAt, accountIds);
  return Object.freeze({ verify: prepareOrdinaryDebtWithVerifiedStages(db, capturedAt, stages), stageSha256: stages.sha256 });
}
