-- Optional indexes for a verified local rehearsal copy. The report never runs this file.
CREATE INDEX IF NOT EXISTS latex_unconfirmed_asset_expiry ON latex_private_assets(expires_at, id)
  WHERE r2_version IS NULL AND etag IS NULL;
CREATE INDEX IF NOT EXISTS latex_confirmed_asset_expiry ON latex_private_assets(expires_at, id)
  WHERE r2_version IS NOT NULL AND etag IS NOT NULL AND expires_at > 0;
CREATE INDEX IF NOT EXISTS latex_unpromoted_stage_expiry ON latex_private_creation_stages(expires_at, id)
  WHERE promoted_project_id IS NULL;
CREATE INDEX IF NOT EXISTS latex_snapshot_refs_by_asset ON latex_private_asset_snapshot_refs(asset_id, project_id, snapshot_id);
CREATE INDEX IF NOT EXISTS latex_working_refs_by_asset ON latex_working_draft_asset_refs(asset_id, project_id);
