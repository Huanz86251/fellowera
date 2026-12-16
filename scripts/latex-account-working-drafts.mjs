import { createHash } from 'node:crypto';

export const workingDraftSchema = `
  CREATE TABLE IF NOT EXISTS latex_working_drafts (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id),
    owner_id TEXT NOT NULL,
    base_snapshot_id TEXT NOT NULL REFERENCES latex_snapshots(id),
    digest TEXT NOT NULL,
    byte_length INTEGER NOT NULL CHECK (byte_length > 0),
    payload BLOB NOT NULL CHECK (length(payload) = byte_length)
  );
  CREATE INDEX IF NOT EXISTS latex_working_draft_owner_bytes ON latex_working_drafts(owner_id, byte_length);
`;

// Keep the total with the rows so older Account writers also update it in their transactions.
export function installWorkingDraftStorageTotal(db) {
  const table = db.prepare(`SELECT 1 FROM main.sqlite_schema
    WHERE type = 'table' AND name = 'latex_working_draft_storage_total'`).get();
  const { total: triggers } = db.prepare(`SELECT count(*) AS total FROM main.sqlite_schema
    WHERE type = 'trigger' AND tbl_name = 'latex_working_drafts'
      AND name IN ('latex_working_draft_storage_insert', 'latex_working_draft_storage_update', 'latex_working_draft_storage_delete')`).get();
  if (table && triggers === 3 && db.prepare('SELECT 1 FROM main.latex_working_draft_storage_total WHERE singleton = 1').get()) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS main.latex_working_draft_storage_total (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      retained_bytes INTEGER NOT NULL CHECK (retained_bytes >= 0)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS main.latex_working_draft_storage_insert
    AFTER INSERT ON latex_working_drafts BEGIN
      UPDATE latex_working_draft_storage_total SET retained_bytes = retained_bytes + NEW.byte_length WHERE singleton = 1;
    END;
    CREATE TRIGGER IF NOT EXISTS main.latex_working_draft_storage_update
    AFTER UPDATE OF byte_length ON latex_working_drafts WHEN NEW.byte_length <> OLD.byte_length BEGIN
      UPDATE latex_working_draft_storage_total SET retained_bytes = retained_bytes - OLD.byte_length + NEW.byte_length WHERE singleton = 1;
    END;
    CREATE TRIGGER IF NOT EXISTS main.latex_working_draft_storage_delete
    AFTER DELETE ON latex_working_drafts BEGIN
      UPDATE latex_working_draft_storage_total SET retained_bytes = retained_bytes - OLD.byte_length WHERE singleton = 1;
    END;
    INSERT INTO main.latex_working_draft_storage_total (singleton, retained_bytes)
    SELECT 1, coalesce(sum(byte_length), 0) FROM main.latex_working_drafts WHERE true
    ON CONFLICT(singleton) DO UPDATE SET retained_bytes = excluded.retained_bytes;
  `);
}

export const privateAssetDraftRootsSchema = `
  CREATE TABLE IF NOT EXISTS latex_working_draft_asset_index (
    project_id TEXT PRIMARY KEY REFERENCES latex_working_drafts(project_id) ON DELETE CASCADE,
    digest TEXT NOT NULL CHECK (length(digest) = 64)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_working_draft_asset_refs (
    project_id TEXT NOT NULL REFERENCES latex_working_draft_asset_index(project_id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    PRIMARY KEY (project_id, path),
    FOREIGN KEY (project_id, asset_id) REFERENCES latex_private_assets(project_id, id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS latex_working_draft_asset_id ON latex_working_draft_asset_refs(project_id, asset_id);
`;

// All writes run within the cloud store's transaction and use its live membership and saved head checks.
export function prepareLatexWorkingDrafts(db, { ownerLimit, serviceLimit, validateCoverage, indexesPrivateAssets, recordSourceUsage }) {
  const metadata = db.prepare('SELECT owner_id, base_snapshot_id, digest, byte_length FROM latex_working_drafts WHERE project_id = ?');
  const payload = db.prepare('SELECT payload FROM latex_working_drafts WHERE project_id = ?');
  const verifiedSizePayload = db.prepare(`SELECT payload FROM latex_working_drafts
    WHERE project_id = ? AND length(payload) = ?`);
  const ownerBytes = db.prepare('SELECT coalesce(sum(byte_length), 0) AS total FROM latex_working_drafts WHERE owner_id = ?');
  const serviceBytes = db.prepare('SELECT retained_bytes AS total FROM main.latex_working_draft_storage_total WHERE singleton = 1');
  const remove = db.prepare('DELETE FROM latex_working_drafts WHERE project_id = ?');
  const upsert = db.prepare(`
    INSERT INTO latex_working_drafts (project_id, owner_id, base_snapshot_id, digest, byte_length, payload)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (project_id) DO UPDATE SET owner_id = excluded.owner_id, base_snapshot_id = excluded.base_snapshot_id,
      digest = excluded.digest, byte_length = excluded.byte_length, payload = excluded.payload
  `);
  const removeAssetIndex = indexesPrivateAssets && db.prepare('DELETE FROM latex_working_draft_asset_index WHERE project_id = ?');
  const addAssetIndex = indexesPrivateAssets && db.prepare('INSERT INTO latex_working_draft_asset_index (project_id, digest) VALUES (?, ?)');
  const addAssetRef = indexesPrivateAssets && db.prepare('INSERT INTO latex_working_draft_asset_refs (project_id, path, asset_id) VALUES (?, ?, ?)');

  // Draft references are replaced atomically with the working bytes. Check the
  // index marker on both sides of the object read, even when no room is open.
  const draftRef = indexesPrivateAssets && db.prepare(`SELECT 1 FROM latex_working_drafts AS draft
    JOIN latex_working_draft_asset_index AS marker ON marker.project_id = draft.project_id AND marker.digest = draft.digest
    JOIN latex_working_draft_asset_refs AS ref ON ref.project_id = draft.project_id
    WHERE draft.project_id = ? AND draft.owner_id = ? AND draft.base_snapshot_id = ? AND draft.digest = ?
      AND ref.path = ? AND ref.asset_id = ?`);

  function withinBudget(ownerId, growth) {
    return ownerBytes.get(ownerId).total + growth <= ownerLimit &&
      serviceBytes.get().total + growth <= serviceLimit;
  }

  function checkCapacity(projectId, ownerId, byteLength) {
    const growth = byteLength - (metadata.get(projectId)?.byte_length ?? 0);
    return growth <= 0 || withinBudget(ownerId, growth);
  }

  function covered(projectId, previous, digest, bytes) {
    // A byte-identical opaque upload still cannot reopen as a working draft.
    if (!bytes) return false;
    if (previous.digest === digest) return true;
    try { validateCoverage(bytes, () => payload.get(projectId).payload); }
    catch (error) {
      if (error.code === 'snapshot-head-not-covered') return false;
      throw error;
    }
    return true;
  }

  return {
    referencesAsset(ownerId, { projectId, snapshotId, draftDigest, path, assetId }) {
      return Boolean(draftRef && draftRef.get(projectId, ownerId, snapshotId, draftDigest, path, assetId));
    },

    read(projectId, headId, { maxBytes = Infinity, expectedDigest, expectedOwner } = {}) {
      const draft = metadata.get(projectId);
      if (!draft) return null;
      if (draft.base_snapshot_id !== headId || expectedOwner !== undefined && draft.owner_id !== expectedOwner) return { stale: true };
      if (expectedDigest !== undefined && expectedDigest !== draft.digest) return { changed: true };
      if (draft.byte_length > maxBytes) {
        throw Object.assign(new Error('The stored working draft exceeds the read limit.'), { code: 'working-draft-unavailable' });
      }
      const bytes = verifiedSizePayload.get(projectId, draft.byte_length)?.payload;
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== draft.digest) {
        throw Object.assign(new Error('The stored working draft failed its integrity check.'), { code: 'working-draft-unavailable' });
      }
      return { digest: draft.digest, payload: bytes };
    },

    save(project, head, observedDigest, bytes, readHeadBytes, inspectState, { deferOnLimit = false } = {}) {
      const previous = metadata.get(project.id);
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (previous?.base_snapshot_id === head.id && previous.digest === digest) return digest;

      const growth = digest === head.digest ? 0 : bytes.byteLength - (previous?.byte_length ?? 0);
      if (growth > 0 && !withinBudget(project.owner_id, growth)) {
        // No row, asset reference or usage counter has been changed for this item.
        // Only a timer batch may leave it pending for a fresh, individual check.
        if (deferOnLimit) return null;
        const canFit = bytes.byteLength <= ownerLimit && bytes.byteLength <= serviceLimit;
        // Give the vacant-room scheduler a read-only capacity check without retaining the draft bytes.
        throw Object.assign(new Error('The working draft storage allowance is exhausted.'), {
          code: 'working-draft-limit',
          ...(canFit && { checkWorkingDraftCapacity: checkCapacity.bind(null, project.id, project.owner_id, bytes.byteLength) }),
        });
      }

      // A second server or a legacy save may have advanced the base. Never replace an unseen draft
      // unless the submitted full state also contains that draft's edits and deletions.
      const verifyPrior = previous && (previous.base_snapshot_id !== head.id || previous.digest !== observedDigest);
      const state = validateCoverage(bytes, readHeadBytes, verifyPrior ? () => payload.get(project.id).payload : undefined, project);
      inspectState?.(state);
      if (digest === head.digest) {
        if (previous) remove.run(project.id);
      } else {
        upsert.run(project.id, project.owner_id, head.id, digest, bytes.byteLength, bytes);
        if (indexesPrivateAssets?.(project.id)) {
          // Readers must match the draft's digest. A previous writer may have stored an unindexed draft.
          removeAssetIndex.run(project.id);
          addAssetIndex.run(project.id, digest);
          for (const { path, assetId } of state.privateReferences) addAssetRef.run(project.id, path, assetId);
        }
        if (state.sourceUsage) recordSourceUsage(project.id, digest, state.sourceUsage);
      }
      return digest;
    },

    requireCoverage(projectId, headId, digest, bytes) {
      const previous = metadata.get(projectId);
      if (!previous || previous.base_snapshot_id !== headId) return;
      if (!covered(projectId, previous, digest, bytes)) {
        throw Object.assign(new Error('The submitted version is missing part of the durable working draft.'), { code: 'snapshot-head-not-covered' });
      }
      return { projectId, digest, bytes, draft: previous };
    },

    releaseCovered(projectId, digest, bytes, coverage) {
      const previous = metadata.get(projectId);
      if (!previous) return;
      // The save transaction can reuse coverage only for the same input and draft row.
      const verified = coverage?.projectId === projectId && coverage.digest === digest && coverage.bytes === bytes &&
        coverage.draft.base_snapshot_id === previous.base_snapshot_id && coverage.draft.digest === previous.digest &&
        coverage.draft.byte_length === previous.byte_length;
      if (verified || covered(projectId, previous, digest, bytes)) remove.run(projectId);
    },
  };
}
