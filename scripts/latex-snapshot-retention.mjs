import { createHash } from 'node:crypto';
import { savedComparisonApprovalMs } from './latex-account-mcp-saved-changes.mjs';
import { reviewEventRows } from './latex-review-archive-storage.mjs';

const keepVersions = 3;
const previewPattern = /^[0-9a-f]{64}$/u;

const comparisonPinTable = 'latex_snapshot_recovery_comparison_pins';
const capacityResolutionTable = 'latex_review_capacity_resolutions';

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

// Read physical retention roots before the recovery projection retires the OAuth grant and report.
export function readArchivedComparisonProtection(db, capturedAt) {
  if (!hasTable(db, 'latex_mcp_saved_change_reports')) return { pins: [] };
  const reports = db.prepare(`SELECT project_id, grant_id, owner_id, state, pins, CAST(expires_ms AS TEXT) AS deadline
    FROM main.latex_mcp_saved_change_reports WHERE expires_ms > ?`);
  const stored = db.prepare(`SELECT s.id, s.revision AS save, s.digest, s.byte_length AS bytes, s.committed_at AS savedAt
    FROM main.latex_snapshots AS s JOIN main.latex_projects AS p ON p.id = s.project_id
    WHERE s.project_id = ? AND p.owner_id = ? AND s.id = ? AND s.format = 'yjs-v1'
      AND typeof(s.payload) = 'blob' AND s.byte_length > 0 AND length(s.payload) = s.byte_length`);
  const pins = new Map();
  for (const report of reports.iterate(capturedAt)) {
    if (report.state === 'pending') return { hold: 'pending-comparison-capture' };
    const expiresAt = Number(report.deadline);
    if (report.state !== 'ready' || !Number.isSafeInteger(expiresAt) || expiresAt > capturedAt + savedComparisonApprovalMs) {
      return { hold: 'invalid-comparison-pins' };
    }
    const input = JSON.parse(report.pins);
    if (input.projectId !== report.project_id || input.grantId !== report.grant_id ||
        input.fromSave !== input.from?.save || input.toSave !== input.to?.save || input.fromSave === input.toSave) {
      return { hold: 'invalid-comparison-pins' };
    }
    for (const pin of [input.from, input.to]) {
      if (typeof pin?.id !== 'string' || !previewPattern.test(pin.digest)) return { hold: 'invalid-comparison-pins' };
      const physical = stored.get(report.project_id, report.owner_id, pin.id);
      if (!physical || physical.save !== pin.save || physical.digest !== pin.digest || physical.bytes !== pin.bytes ||
          physical.savedAt !== pin.savedAt) return { hold: 'invalid-comparison-pins' };
      pins.set(pin.id, Math.max(pins.get(pin.id) ?? 0, expiresAt));
    }
  }
  const ordered = [...pins.keys()].sort().map(snapshotId => Object.freeze({ snapshotId, expiresAt: pins.get(snapshotId) }));
  return Object.freeze({ pins: Object.freeze(ordered) });
}

export function installArchivedComparisonProtection(db, pins) {
  if (!db.isTransaction || hasTable(db, comparisonPinTable)) fail('account-recovery-comparison-ledger-conflict');
  if (!pins.length) return undefined;
  db.exec(`CREATE TABLE main.${comparisonPinTable} (
    snapshot_id TEXT PRIMARY KEY REFERENCES latex_snapshots(id) ON DELETE CASCADE,
    expires_ms INTEGER NOT NULL CHECK (expires_ms > 0)
  ) STRICT`);
  const insert = db.prepare(`INSERT INTO main.${comparisonPinTable} VALUES (?, ?)`);
  for (const { snapshotId, expiresAt } of pins) insert.run(snapshotId, expiresAt);
  return createHash('sha256').update(JSON.stringify(['fellowera-recovery-comparison-pins-v1', pins])).digest('hex');
}

export const snapshotRetentionSchema = `
  CREATE TABLE IF NOT EXISTS latex_snapshot_retention (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE
  );
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

const protectionTables = ['latex_working_drafts', 'latex_ai_tasks', 'latex_ai_task_proposals',
  'latex_ai_proposal_decisions', 'latex_review_events'];

const latestReview = `FROM latex_ai_tasks AS task
    LEFT JOIN latex_ai_task_proposals AS proposal ON proposal.project_id = task.project_id
      AND proposal.task_id = task.task_id AND proposal.round = (
        SELECT max(r.round) FROM latex_ai_task_proposals AS r WHERE r.project_id = task.project_id AND r.task_id = task.task_id
      )
    LEFT JOIN latex_ai_proposal_decisions AS decision
      ON decision.project_id = proposal.project_id AND decision.task_id = proposal.task_id AND decision.round = proposal.round
    WHERE task.project_id = $project AND task.canceled_at IS NULL`;
const openReview = (hasCapacityResolutions, rootRows = 'main.latex_review_events') => `FROM ${rootRows} AS root
    WHERE root.project_id = $project AND root.type = 'thread'
      ${hasCapacityResolutions ? `AND NOT EXISTS (SELECT 1 FROM main.${capacityResolutionTable} AS closure
        WHERE closure.project_id = root.project_id AND closure.thread_id = root.event_id)` : ''}
      AND (SELECT state.type FROM latex_review_events AS state
        WHERE state.project_id = root.project_id AND state.thread_id = root.event_id
          AND state.type IN ('resolve', 'reopen') ORDER BY state.event_id DESC LIMIT 1) IS NOT 'resolve'`;
const workingDraft = 'FROM latex_working_drafts WHERE project_id = $project';
const liveComparison = 'FROM latex_mcp_saved_change_reports WHERE project_id = $project AND expires_ms > $now';
const archivedComparison = timeParameter => `FROM main.${comparisonPinTable} AS pin
    JOIN main.latex_snapshots AS pinned ON pinned.id = pin.snapshot_id
    WHERE pinned.project_id = $project AND pin.expires_ms > ${timeParameter}`;

function retentionReferences(hasComparisons, hasCapacityResolutions) {
  return `latest_proposal AS (
    SELECT task.task_id, task.waiting_task, proposal.proposal, decision.decision ${latestReview}
  ), active_review AS (
    SELECT proposal FROM latest_proposal WHERE decision IS NULL OR (
      json_extract(decision, '$.revision') = $revision AND json_extract(decision, '$.snapshotId') IS NULL
      AND $preserveReconsideration
    )
  ), open_thread AS (
    SELECT root.event_frame AS event ${openReview(hasCapacityResolutions, reviewEventRows)}
  ), working_base AS (
    SELECT base_snapshot_id AS id ${workingDraft}
  ), saved_comparison AS (
    ${hasComparisons ? `SELECT pins ${liveComparison}` : 'SELECT NULL AS pins WHERE 0'}
  )`;
}

// Whole-project planning holds active references even if an old payload is already gone.
// Completed reviews remain part of the archive inventory after the recovery period.
export function prepareLatexProjectRetentionHolds(db) {
  if (!protectionTables.every(name => hasTable(db, name))) return null;
  const capacityResolutions = hasTable(db, capacityResolutionTable);
  const comparisons = hasTable(db, 'latex_mcp_saved_change_reports');
  const archived = hasTable(db, comparisonPinTable);
  const query = db.prepare(`SELECT
    EXISTS (SELECT 1 ${workingDraft}) AS workingDraft,
    EXISTS (SELECT 1 ${latestReview} AND decision.task_id IS NULL) AS reviewTask,
    EXISTS (SELECT 1 ${openReview(capacityResolutions)}) AS reviewThread,
    (${comparisons ? `EXISTS (SELECT 1 ${liveComparison})` : '0'} OR
      ${archived ? `EXISTS (SELECT 1 ${archivedComparison('$now')})` : '0'}) AS comparison`);
  return (projectId, observedAt) => {
    if (!db.isTransaction) throw new TypeError('Project retention holds require one read snapshot.');
    const holds = query.get({ $project: projectId, ...((comparisons || archived) && { $now: observedAt }) });
    return [
      ...(holds.workingDraft ? ['working-draft'] : []),
      ...(holds.reviewTask ? ['review-task-open'] : []),
      ...(holds.reviewThread ? ['review-thread-open'] : []),
      ...(holds.comparison ? ['saved-comparison-pinned'] : []),
    ];
  };
}

// Plans inspect payload metadata only. Every change runs in the cloud store's write transaction.
export function prepareLatexSnapshotRetention(db, { removePayload, now, archivedNow = now }) {
  const read = db.prepare('SELECT 1 FROM latex_snapshot_retention WHERE project_id = ?');
  const enable = db.prepare('INSERT INTO latex_snapshot_retention (project_id) VALUES (?)');
  const disable = db.prepare('DELETE FROM latex_snapshot_retention WHERE project_id = ?');
  const exists = hasTable(db, 'latex_mcp_saved_change_reports');
  const capacityResolutions = hasTable(db, capacityResolutionTable);
  const archived = hasTable(db, comparisonPinTable);
  const archivedRuntime = archivedComparison('$archivedNow');
  const archivedPin = archived && db.prepare(`SELECT 1 ${archivedRuntime} AND pin.snapshot_id = $snapshotId`);
  const eligible = `WITH recent AS (
    SELECT id FROM latex_snapshots
    WHERE project_id = $project AND payload IS NOT NULL AND id IS NOT $head
    ORDER BY revision DESC LIMIT $previousVersions
  ), ${retentionReferences(exists, capacityResolutions)}, citation_revisions(task_id, thread_id, revision) AS (
    SELECT task_id, thread_id, revision FROM latex_ai_task_citation_reads WHERE project_id = $project
    UNION ALL
    SELECT task_id, thread_id, logical_revision FROM latex_ai_restored_citations WHERE project_id = $project
  ), protected_revisions(revision) AS (
    SELECT json_extract(waiting_task, '$.revision') FROM latest_proposal WHERE decision IS NULL
    UNION
    SELECT source.revision FROM latex_ai_task_source_reads AS source JOIN latest_proposal USING (task_id)
      WHERE source.project_id = $project AND latest_proposal.decision IS NULL
    UNION
    SELECT max(citation.revision) FROM citation_revisions AS citation JOIN latest_proposal USING (task_id)
      WHERE latest_proposal.decision IS NULL GROUP BY citation.task_id, citation.thread_id
    UNION
    SELECT json_extract(proposal, '$.baseRevision') FROM active_review
    UNION
    SELECT json_extract(event, '$.revision') FROM open_thread
  ), protected_ids(id) AS (
    SELECT id FROM working_base
    UNION
    SELECT archive.snapshot_id FROM latex_ai_restored_citation_saves AS archive
      JOIN protected_revisions ON protected_revisions.revision = archive.logical_revision
      WHERE archive.project_id = $project
    UNION
    SELECT json_extract(pins, '$.from.id') FROM saved_comparison
    UNION
    SELECT json_extract(pins, '$.to.id') FROM saved_comparison
    ${archived ? `UNION SELECT pin.snapshot_id ${archivedRuntime}` : ''}
  )
  SELECT snapshot.id, snapshot.byte_length AS byteLength FROM latex_snapshots AS snapshot INDEXED BY latex_snapshot_retained_history
  WHERE snapshot.project_id = $project AND snapshot.payload IS NOT NULL AND snapshot.byte_length > 0
    AND snapshot.id IS NOT $head
    AND NOT EXISTS (SELECT 1 FROM recent WHERE recent.id = snapshot.id)
    AND NOT EXISTS (SELECT 1 FROM protected_revisions WHERE protected_revisions.revision = snapshot.revision)
    AND NOT EXISTS (SELECT 1 FROM protected_ids WHERE protected_ids.id = snapshot.id)`;
  const historical = db.prepare(eligible + ' ORDER BY snapshot.revision');
  const firstManual = db.prepare(eligible + ' ORDER BY snapshot.revision LIMIT 1');
  const selectedManual = db.prepare(eligible + ' AND snapshot.id = $snapshotId');
  function isArchivedComparisonPinned(projectId, snapshotId) {
    return Boolean(archivedPin && archivedPin.get({ $project: projectId, $snapshotId: snapshotId, $archivedNow: archivedNow() }));
  }

  function bindings(project, addingVersion, keepRecent = true) {
    return { $project: project.id, $revision: project.revision, $head: project.head_snapshot_id,
      $previousVersions: keepRecent ? keepVersions - 1 - Number(addingVersion) : 0, $preserveReconsideration: Number(!addingVersion),
      ...(exists && { $now: now() }), ...(archived && { $archivedNow: archivedNow() }) };
  }

  function plan(project, addingVersion) {
    const versions = historical.all(bindings(project, addingVersion));
    const byteLength = versions.reduce((sum, version) => sum + version.byteLength, 0);
    return { versions, byteLength };
  }

  function configured(project) {
    return Boolean(read.get(project.id));
  }

  function preview(project, candidate) {
    if (!candidate.versions.length) return undefined;
    const token = createHash('sha256').update(JSON.stringify([project.id, project.revision, project.head_snapshot_id,
      candidate.versions])).digest('hex');
    return { count: candidate.versions.length, byteLength: candidate.byteLength, token };
  }

  function release(project, candidate) {
    for (const { id } of candidate.versions) removePayload.run(project.id, id);
  }

  return {
    status(project) {
      const enabled = configured(project);
      const pending = enabled ? undefined : preview(project, plan(project, false));
      return { enabled, keepVersions, ...(pending && { preview: pending }) };
    },

    configure(project, input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.enabled !== 'boolean' ||
          !Object.keys(input).every(key => key === 'enabled' || key === 'previewToken') ||
          (input.previewToken !== undefined && (!input.enabled || typeof input.previewToken !== 'string' ||
            !previewPattern.test(input.previewToken)))) fail('storage-retention-input');
      if (configured(project) === input.enabled) return;
      if (!input.enabled) {
        disable.run(project.id);
        return;
      }
      const candidate = plan(project, false);
      if (preview(project, candidate)?.token !== input.previewToken) fail('storage-retention-conflict');
      enable.run(project.id);
      release(project, candidate);
    },

    beforeSave(project) {
      return configured(project) ? plan(project, true) : null;
    },

    oldestManualVersion(project, keepRecent) {
      return firstManual.get(bindings(project, false, keepRecent));
    },

    canReleaseVersion(project, snapshotId, keepRecent) {
      return Boolean(selectedManual.get({ ...bindings(project, false, keepRecent), $snapshotId: snapshotId }));
    },

    isArchivedComparisonPinned,
    release,
  };
}
