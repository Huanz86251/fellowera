function hasPendingAttachment(db, hasTable, actor) {
  if (!hasTable('latex_private_assets')) return false;
  const openReservation = hasTable('latex_private_upload_closures') ? `AND NOT EXISTS (
    SELECT 1 FROM main.latex_private_upload_closures AS closed WHERE closed.object_id = asset.id
  )` : '';
  const durableDraft = hasTable('latex_working_draft_asset_refs') ? `AND NOT EXISTS (
    SELECT 1 FROM main.latex_working_draft_asset_refs AS ref
    WHERE ref.project_id = asset.project_id AND ref.asset_id = asset.id
  )` : '';
  // A confirmed upload can still be waiting to enter the manuscript. An attachment
  // already present in a saved version or durable working draft is project work.
  return Boolean(db.prepare(`SELECT 1 FROM main.latex_private_assets AS asset
    JOIN main.latex_projects AS project ON project.id = asset.project_id
      AND project.revision = asset.base_revision AND project.head_snapshot_id = asset.base_snapshot_id
      AND project.history_id = asset.base_history_id
    WHERE asset.actor_id = $account AND asset.expires_at > $at ${openReservation}
      AND NOT EXISTS (
        SELECT 1 FROM main.latex_private_asset_snapshot_refs AS ref
        WHERE ref.project_id = asset.project_id AND ref.asset_id = asset.id
      ) ${durableDraft}
    LIMIT 1`).get(actor));
}

function hasPendingPrivateCreation(db, hasTable, actor) {
  if (!hasTable('latex_private_creation_stages')) return false;
  const openStage = hasTable('latex_private_creation_stage_closures') ? `AND NOT EXISTS (
    SELECT 1 FROM main.latex_private_creation_stage_closures AS closed WHERE closed.stage_id = stage.id
  )` : '';
  return Boolean(db.prepare(`SELECT 1 FROM main.latex_private_creation_stages AS stage
    WHERE stage.owner_id = $account AND stage.promoted_project_id IS NULL AND stage.expires_at > $at ${openStage}
    LIMIT 1`).get(actor));
}

function hasUnsettledAssetWrite(db, hasTable, accountId) {
  if (!hasTable('latex_private_asset_write_attempts')) return false;
  // An admitted Worker operation can outlive its reservation. Keep the attempt and
  // quota ledgers under the existing settlement authority, including after project deletion.
  return [
    ['latex_private_assets', `JOIN main.latex_private_assets AS asset ON asset.id = attempt.object_id
      WHERE asset.actor_id = ?`],
    ['latex_private_creation_stages', `JOIN main.latex_private_creation_parts AS part ON part.id = attempt.object_id
      JOIN main.latex_private_creation_stages AS stage ON stage.id = part.stage_id WHERE stage.owner_id = ?`],
    ['latex_private_asset_retirements', `JOIN main.latex_private_asset_retirements AS retired ON retired.object_id = attempt.object_id
      WHERE retired.owner_id = ?`],
  ].some(([table, match]) => hasTable(table) && db.prepare(`SELECT 1
    FROM main.latex_private_asset_write_attempts AS attempt ${match} LIMIT 1`).get(accountId));
}

function conflict(code, message) {
  throw Object.assign(new Error(message), { statusCode: 409, code });
}

// The caller holds BEGIN IMMEDIATE from revalidating the session through recording closure.
export function prepareAccountClosureInventory(db, accountId, at) {
  if (!db.isTransaction || typeof accountId !== 'string' || !accountId || !Number.isSafeInteger(at) || at < 0) {
    throw new TypeError('Account closure inventory requires the account, server time and a write transaction.');
  }
  if (db.prepare('SELECT 1 FROM main.latex_projects WHERE owner_id = ? LIMIT 1').get(accountId)) {
    conflict('owned-projects', 'Resolve ownership of all projects before closing the account.');
  }
  const table = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?");
  const hasTable = name => Boolean(table.get(name));
  const actor = { $account: accountId, $at: at };
  if (hasPendingAttachment(db, hasTable, actor) || hasPendingPrivateCreation(db, hasTable, actor) ||
      hasUnsettledAssetWrite(db, hasTable, accountId)) {
    conflict('asset-work-in-flight', 'Wait for the account’s private asset work to settle before closing the account.');
  }
  db.prepare(`UPDATE main.latex_project_transfers SET state = 'cancelled'
    WHERE state = 'offered' AND (owner_id = ? OR recipient_id = ?)`).run(accountId, accountId);
}
