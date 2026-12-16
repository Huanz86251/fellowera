import { createHash } from 'node:crypto';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';

const digestPattern = /^[a-f0-9]{64}$/u;
const inlineKinds = new Set(['text', 'binary', 'metadata']);
const rebuildBatchSize = 8;
const rebuildBatchBytes = 2 * maxRoomUpdateBytes;

export const latexQuotaInlineSchema = `
  CREATE TABLE IF NOT EXISTS latex_quota_inline_snapshots (
    snapshot_id TEXT PRIMARY KEY REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    digest TEXT NOT NULL CHECK (length(digest) = 64),
    logical_digest TEXT NOT NULL CHECK (length(logical_digest) = 64)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_quota_inline_snapshot_items (
    snapshot_id TEXT NOT NULL REFERENCES latex_quota_inline_snapshots(snapshot_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('text', 'binary', 'metadata')),
    content_key TEXT NOT NULL CHECK (length(content_key) = 64),
    bytes INTEGER NOT NULL CHECK (bytes > 0),
    PRIMARY KEY (snapshot_id, kind, content_key, bytes)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS latex_quota_inline_release_snapshot
    AFTER UPDATE OF payload ON latex_snapshots WHEN NEW.payload IS NULL AND OLD.payload IS NOT NULL
    BEGIN
      DELETE FROM latex_quota_inline_snapshots WHERE snapshot_id = NEW.id;
    END;
  CREATE TABLE IF NOT EXISTS latex_quota_inline_working (
    project_id TEXT PRIMARY KEY REFERENCES latex_working_drafts(project_id) ON DELETE CASCADE,
    digest TEXT NOT NULL CHECK (length(digest) = 64)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_quota_inline_working_items (
    project_id TEXT NOT NULL REFERENCES latex_quota_inline_working(project_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('text', 'binary', 'metadata')),
    content_key TEXT NOT NULL CHECK (length(content_key) = 64),
    bytes INTEGER NOT NULL CHECK (bytes > 0),
    PRIMARY KEY (project_id, kind, content_key, bytes)
  ) STRICT;
`;

function unavailable() {
  return Object.assign(new Error('The account source usage inventory is incomplete.'), { code: 'quota-source-unavailable' });
}

function verifyFootprint(footprint) {
  if (!footprint || !digestPattern.test(footprint.logicalDigest) || !Array.isArray(footprint.inline) ||
      footprint.inline.some(item => !item || !inlineKinds.has(item.kind) || !digestPattern.test(item.key) ||
        !Number.isSafeInteger(item.bytes) || item.bytes <= 0)) throw unavailable();
}

// Called inside the Cloud Store transaction that owns the source row. Only a trusted
// billing owner reaches the usage and backfill queries.
export function prepareLatexQuotaInline(db) {
  const findSnapshot = db.prepare(`SELECT digest FROM latex_snapshots
    WHERE id = ? AND format = 'yjs-v1' AND payload IS NOT NULL`);
  const findWorking = db.prepare('SELECT digest FROM latex_working_drafts WHERE project_id = ?');
  const removeSnapshotIndex = db.prepare('DELETE FROM latex_quota_inline_snapshots WHERE snapshot_id = ?');
  const insertSnapshot = db.prepare('INSERT INTO latex_quota_inline_snapshots VALUES (?, ?, ?)');
  const snapshotItem = db.prepare('INSERT INTO latex_quota_inline_snapshot_items VALUES (?, ?, ?, ?)');
  const removeWorkingIndex = db.prepare('DELETE FROM latex_quota_inline_working WHERE project_id = ?');
  const insertWorking = db.prepare('INSERT INTO latex_quota_inline_working VALUES (?, ?)');
  const workingItem = db.prepare('INSERT INTO latex_quota_inline_working_items VALUES (?, ?, ?, ?)');
  const snapshotIndex = db.prepare('SELECT logical_digest AS digest FROM latex_quota_inline_snapshots WHERE snapshot_id = ?');
  const indexedSnapshotItems = db.prepare(`SELECT kind, content_key AS key, bytes
    FROM latex_quota_inline_snapshot_items WHERE snapshot_id = ?`);
  const indexedWorkingItems = db.prepare(`SELECT kind, content_key AS key, bytes
    FROM latex_quota_inline_working_items WHERE project_id = ?`);
  const missingHead = db.prepare(`SELECT 1 FROM latex_projects AS p
    LEFT JOIN latex_snapshots AS s ON s.id = p.head_snapshot_id AND s.project_id = p.id AND s.payload IS NOT NULL
    WHERE p.owner_id = ? AND p.head_snapshot_id IS NOT NULL AND s.id IS NULL LIMIT 1`);
  const missingSnapshots = db.prepare(`SELECT s.id AS id, s.digest, s.byte_length AS bytes
    FROM latex_projects AS p JOIN latex_snapshots AS s ON s.project_id = p.id
    LEFT JOIN latex_quota_inline_snapshots AS i ON i.snapshot_id = s.id AND i.digest = s.digest
    WHERE p.owner_id = ? AND s.payload IS NOT NULL AND s.format = 'yjs-v1' AND i.snapshot_id IS NULL
    ORDER BY p.id, s.revision LIMIT ?`);
  const missingWorking = db.prepare(`SELECT w.project_id AS id, w.digest, w.byte_length AS bytes
    FROM latex_projects AS p JOIN latex_working_drafts AS w ON w.project_id = p.id
    LEFT JOIN latex_quota_inline_working AS i ON i.project_id = w.project_id AND i.digest = w.digest
    WHERE p.owner_id = ? AND i.project_id IS NULL ORDER BY p.id LIMIT ?`);
  const snapshotPayload = db.prepare('SELECT payload FROM latex_snapshots WHERE id = ?');
  const workingPayload = db.prepare('SELECT payload FROM latex_working_drafts WHERE project_id = ?');
  const rootIdentities = db.prepare(`
    WITH owner_projects AS (
      SELECT id, head_snapshot_id FROM latex_projects WHERE owner_id = ?
    )
    SELECT p.id AS project, s.id AS root, s.format AS kind, s.revision, s.digest, s.byte_length AS bytes,
      s.id = p.head_snapshot_id AS current_head
    FROM owner_projects AS p JOIN latex_snapshots AS s ON s.project_id = p.id AND s.payload IS NOT NULL
    UNION ALL
    SELECT p.id, w.base_snapshot_id, 'working', NULL, w.digest, w.byte_length, 0
    FROM owner_projects AS p JOIN latex_working_drafts AS w ON w.project_id = p.id
    ORDER BY project, kind, root`);
  const usage = db.prepare(`
    WITH owner_projects AS (
      SELECT id, revision, head_snapshot_id FROM latex_projects WHERE owner_id = ?
    ), roots AS (
      SELECT p.id AS project_id, i.kind, i.content_key, i.bytes,
        CASE WHEN s.id = p.head_snapshot_id THEN 0 ELSE 1 END AS category
      FROM owner_projects AS p JOIN latex_snapshots AS s ON s.project_id = p.id AND s.payload IS NOT NULL
      JOIN latex_quota_inline_snapshot_items AS i ON i.snapshot_id = s.id
      UNION ALL
      SELECT p.id, 'opaque', s.id, s.byte_length, CASE WHEN s.id = p.head_snapshot_id THEN 0 ELSE 1 END
      FROM owner_projects AS p JOIN latex_snapshots AS s ON s.project_id = p.id AND s.payload IS NOT NULL
      WHERE s.format <> 'yjs-v1'
      UNION ALL
      SELECT p.id, i.kind, i.content_key, i.bytes, 2
      FROM owner_projects AS p JOIN latex_quota_inline_working_items AS i ON i.project_id = p.id
    ), counted AS (
      SELECT project_id, bytes, min(category) AS category FROM roots
      GROUP BY project_id, kind, content_key, bytes
    ), breakdown AS (
      SELECT project_id,
        sum(CASE WHEN category = 0 THEN bytes ELSE 0 END) AS current_bytes,
        sum(CASE WHEN category = 1 THEN bytes ELSE 0 END) AS history_bytes,
        sum(CASE WHEN category = 2 THEN bytes ELSE 0 END) AS working_bytes
      FROM counted GROUP BY project_id
    )
    SELECT p.id AS projectId, p.revision,
      coalesce(q.logical_digest, s.digest) AS logicalDigest,
      coalesce(b.current_bytes, 0) AS currentBytes, coalesce(b.history_bytes, 0) AS historyBytes,
      coalesce(b.working_bytes, 0) AS workingBytes
    FROM owner_projects AS p LEFT JOIN breakdown AS b ON b.project_id = p.id
    LEFT JOIN latex_snapshots AS s ON s.id = p.head_snapshot_id AND s.project_id = p.id
    LEFT JOIN latex_quota_inline_snapshots AS q ON q.snapshot_id = s.id
    ORDER BY p.id`);

  function requireTransaction() {
    if (!db.isTransaction) throw new TypeError('Source usage must share the Cloud Store transaction.');
  }

  function recordSnapshot(id, digest, footprint) {
    requireTransaction();
    verifyFootprint(footprint);
    if (findSnapshot.get(id)?.digest !== digest) throw unavailable();
    removeSnapshotIndex.run(id);
    insertSnapshot.run(id, digest, footprint.logicalDigest);
    for (const { kind, key, bytes } of footprint.inline) snapshotItem.run(id, kind, key, bytes);
  }

  function recordWorking(id, digest, footprint) {
    requireTransaction();
    verifyFootprint(footprint);
    if (findWorking.get(id)?.digest !== digest) throw unavailable();
    removeWorkingIndex.run(id);
    insertWorking.run(id, digest);
    for (const { kind, key, bytes } of footprint.inline) workingItem.run(id, kind, key, bytes);
  }

  function complete(ownerId) {
    return !missingHead.get(ownerId) && !missingSnapshots.all(ownerId, 1).length && !missingWorking.all(ownerId, 1).length;
  }

  return {
    recordSnapshot,
    recordWorking,
    matchesRetainedFootprint(kind, id, footprint) {
      requireTransaction();
      verifyFootprint(footprint);
      if (kind === 'snapshot' && snapshotIndex.get(id)?.digest !== footprint.logicalDigest) return false;
      const items = (kind === 'snapshot' ? indexedSnapshotItems : indexedWorkingItems).all(id);
      if (items.length !== footprint.inline.length) return false;
      const key = ({ kind, key, bytes }) => `${kind}:${key}:${bytes}`;
      const observed = new Set(items.map(key));
      return footprint.inline.every(item => observed.has(key(item)));
    },
    read(ownerId) {
      requireTransaction();
      if (!complete(ownerId)) throw unavailable();
      const totals = { currentBytes: 0, historyBytes: 0, workingBytes: 0, totalBytes: 0 };
      const projects = usage.all(ownerId).map(project => {
        const totalBytes = project.currentBytes + project.historyBytes + project.workingBytes;
        totals.currentBytes += project.currentBytes;
        totals.historyBytes += project.historyBytes;
        totals.workingBytes += project.workingBytes;
        totals.totalBytes += totalBytes;
        if (!Number.isSafeInteger(totals.totalBytes)) throw unavailable();
        return { ...project, totalBytes };
      });
      const hash = createHash('sha256').update('quota-inline-ledger-v1\n');
      for (const root of rootIdentities.iterate(ownerId)) hash.update(JSON.stringify(root)).update('\n');
      return { projects, ...totals, ledgerDigest: hash.digest('hex') };
    },
    rebuild(ownerId, deriveFootprint) {
      requireTransaction();
      if (missingHead.get(ownerId)) throw unavailable();
      let roots = 0;
      let bytes = 0;
      const lanes = [[missingSnapshots, snapshotPayload, recordSnapshot], [missingWorking, workingPayload, recordWorking]];
      for (const [missing, payload, record] of lanes) {
        for (const source of missing.all(ownerId, rebuildBatchSize - roots)) {
          if (source.bytes > maxRoomUpdateBytes) throw unavailable();
          if (source.bytes > rebuildBatchBytes - bytes) return { complete: false, roots, bytes };
          const value = payload.get(source.id)?.payload;
          if (value?.byteLength !== source.bytes || createHash('sha256').update(value).digest('hex') !== source.digest) throw unavailable();
          record(source.id, source.digest, deriveFootprint(value));
          roots++;
          bytes += value.byteLength;
        }
      }
      return { complete: complete(ownerId), roots, bytes };
    },
  };
}
