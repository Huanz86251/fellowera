import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { reviewEventLimit } from '../src/latex/cloudReviewAudience.js';
import { inspectVerifiedLatexAccountBackup, retainedLatexPayloadsMatch } from './latex-account-backup.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';
import { closeLatexAccountWriterDatabase, openLatexAccountWriterDatabase, readManagedLatexWriterState,
  runWithLatexAccountWriter } from './latex-account-writer-lease.mjs';
import { activateReviewArchiveLayout, packArchivedReviewEvent, readCanonicalReviewRows, rehydrateReviewArchiveLayout,
  reviewArchiveLayout } from './latex-review-archive-storage.mjs';
import { prepareLatexProjectRetentionHolds } from './latex-snapshot-retention.mjs';

const projectPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const historyTables = [
  ['latex_review_events', '*', 'event_id'],
  ['latex_review_capacity_resolutions', '*', 'thread_id'],
  ['latex_review_ai_withdrawals', '*', 'thread_id, after_event_id'],
  ['latex_mcp_review_comment_writers', '*', 'event_id'],
  ['latex_mcp_review_reply_writers', '*', 'event_id'],
  ['latex_mcp_review_reply_details', '*', 'event_id'],
  ['latex_mcp_review_reply_conclusions', '*', 'event_id'],
];
const contextTables = [
  ['latex_project_members', 'account_id, role', 'account_id'],
  ['latex_mcp_file_visibility', '*', 'project_id'],
];
const requiredTables = [
  'latex_projects', 'latex_ai_tasks', 'latex_snapshots',
  ...historyTables.map(([table]) => table), ...contextTables.map(([table]) => table),
];

const held = (projectId, reason) => ({ status: 'held', reason, projectId });
const fullArchivePlan = { requiresFullJournal: true, readStatus: 'ready', matchStatus: 'verified' };
const closedHistoryObservation = { requiresFullJournal: false, readStatus: 'observed', matchStatus: 'matched' };

function measureRows(db, projectId, tables, seed) {
  const hash = createHash('sha256').update(JSON.stringify(seed) + '\n');
  let bytes = 0;
  for (const [table, columns, order] of tables) {
    hash.update(JSON.stringify(table) + '\n');
    const rows = table === 'latex_review_events' ? readCanonicalReviewRows(db, projectId) :
      db.prepare(`SELECT ${columns} FROM ${table} WHERE project_id = ? ORDER BY ${order}`).iterate(projectId);
    for (const row of rows) {
      const encoded = JSON.stringify(row) + '\n';
      hash.update(encoded);
      bytes += Buffer.byteLength(encoded);
    }
  }
  return { bytes, sha256: hash.digest('hex') };
}

function readReviewHistory(db, { requiresFullJournal, readStatus }, { projectId, observedAt = Date.now(), verifySourceBytes = false } = {}) {
  if (typeof projectId !== 'string' || !projectPattern.test(projectId) || !Number.isSafeInteger(observedAt) || observedAt < 0) {
    throw new TypeError('Supply one account project ID and a valid observation time.');
  }
  if (!db.isTransaction) throw new TypeError('Review archive planning requires one SQLite read transaction.');
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  if (requiredTables.some(name => !table.get(name))) return held(projectId, 'required-schema-missing');

  const project = db.prepare(`SELECT id, owner_id, revision, head_snapshot_id, history_id, history_revision
    FROM latex_projects WHERE id = ?`).get(projectId);
  if (!project) return held(projectId, 'project-missing');
  const { eventCount, first, last, eventBytes } = db.prepare(`SELECT count(*) AS eventCount, min(event_id) AS first,
    max(event_id) AS last, coalesce(sum(byte_length), 0) AS eventBytes FROM latex_review_events WHERE project_id = ?`).get(projectId);
  if (requiresFullJournal && (last === null || last < reviewEventLimit)) return held(projectId, 'journal-not-full');
  if (last === null) return held(projectId, 'journal-empty');
  const brokenThread = db.prepare(`SELECT 1 FROM latex_review_events AS entry
    LEFT JOIN latex_review_events AS root ON root.project_id = entry.project_id AND root.event_id = entry.thread_id AND root.type = 'thread'
    WHERE entry.project_id = ? AND (root.event_id IS NULL OR
      (entry.type = 'thread' AND entry.thread_id <> entry.event_id) OR
      (entry.type <> 'thread' AND entry.thread_id >= entry.event_id)) LIMIT 1`);
  if (first !== 1 || last > reviewEventLimit || eventCount !== last || brokenThread.get(projectId)) {
    return held(projectId, 'journal-sequence-invalid');
  }

  // Closed-state accounting uses the indexed columns, while the reader replays the JSON receipts.
  const { column } = reviewArchiveLayout(db);
  const inconsistentReceipt = db.prepare(`WITH receipts(event, expected_id, thread_id, expected_type) AS (
    SELECT ${column}, event_id, thread_id, type FROM latex_review_events WHERE project_id = $project
    UNION ALL SELECT event, NULL, thread_id, 'resolve-at-capacity'
      FROM latex_review_capacity_resolutions WHERE project_id = $project
    UNION ALL SELECT event, after_event_id + ${reviewEventLimit}, thread_id, 'ai-access'
      FROM latex_review_ai_withdrawals WHERE project_id = $project
  ) SELECT 1 FROM receipts WHERE CASE WHEN NOT json_valid(event) THEN 1 ELSE
    json_type(event) IS NOT 'object' OR json_extract(event, '$.type') IS NOT expected_type OR
    json_type(event, '$.threadId') IS NOT 'integer' OR json_extract(event, '$.threadId') IS NOT thread_id OR
    (expected_id IS NULL AND json_type(event, '$.id') IS NOT NULL) OR
    (expected_id IS NOT NULL AND (json_type(event, '$.id') IS NOT 'integer' OR json_extract(event, '$.id') IS NOT expected_id)) OR
    (expected_type = 'resolve-at-capacity' AND $tail < ${reviewEventLimit}) OR
    (expected_type = 'ai-access' AND json_type(event, '$.aiAccess') IS NOT 'false') OR
    EXISTS (SELECT 1 FROM json_tree(receipts.event) WHERE typeof(key) = 'text' GROUP BY parent, key HAVING count(*) > 1)
    END LIMIT 1`);
  if (inconsistentReceipt.get({ $project: projectId, $tail: last })) return held(projectId, 'journal-event-invalid');

  const open = db.prepare(`SELECT 1 FROM latex_review_events AS root WHERE root.project_id = ? AND root.type = 'thread'
    AND NOT EXISTS (SELECT 1 FROM latex_review_capacity_resolutions AS resolution
      WHERE resolution.project_id = root.project_id AND resolution.thread_id = root.event_id)
    AND (SELECT state.type FROM latex_review_events AS state WHERE state.project_id = root.project_id
      AND state.thread_id = root.event_id AND state.type IN ('resolve', 'reopen')
      ORDER BY state.event_id DESC LIMIT 1) IS NOT 'resolve' LIMIT 1`);
  if (open.get(projectId)) return held(projectId, 'review-thread-open');
  if (db.prepare('SELECT 1 FROM latex_ai_tasks WHERE project_id = ? LIMIT 1').get(projectId)) {
    return held(projectId, 'review-task-linked');
  }
  const retentionHolds = prepareLatexProjectRetentionHolds(db);
  if (!retentionHolds) return held(projectId, 'required-schema-missing');
  if (retentionHolds(projectId, observedAt).includes('saved-comparison-pinned')) return held(projectId, 'review-comparison-linked');

  if (verifySourceBytes) {
    const retained = db.prepare(`SELECT payload, byte_length, digest FROM latex_snapshots
      WHERE project_id = ? AND payload IS NOT NULL`);
    if (!retainedLatexPayloadsMatch(retained.iterate(projectId))) return held(projectId, 'live-source-invalid');
  }

  const { threadCount } = db.prepare("SELECT count(*) AS threadCount FROM latex_review_events WHERE project_id = ? AND type = 'thread'").get(projectId);
  const history = measureRows(db, projectId, historyTables, ['review-history-v1', projectId]);
  // A review can have been anchored while an older physical save was the logical head.
  // Legacy roots record the logical revision, so compare all surviving project sources.
  const snapshots = db.prepare(`WITH revisions(revision) AS (
    SELECT revision FROM latex_projects WHERE id = $project
    UNION SELECT json_extract(${column}, '$.revision') FROM latex_review_events WHERE project_id = $project
    UNION SELECT revision FROM latex_snapshots WHERE project_id = $project AND payload IS NOT NULL
  )
  SELECT saved.id, saved.owner_id, saved.revision, saved.format, saved.byte_length, saved.digest, saved.payload IS NOT NULL AS retained
  FROM revisions JOIN latex_snapshots AS saved ON saved.project_id = $project AND saved.revision = revisions.revision
  ORDER BY saved.revision`);
  const sources = createHash('sha256');
  for (const saved of snapshots.iterate({ $project: projectId })) {
    sources.update(JSON.stringify(saved) + '\n');
  }
  const state = measureRows(db, projectId, contextTables,
    ['review-archive-plan-v2', project, history.sha256, sources.digest('hex')]);
  return { status: readStatus, projectId, eventCount, threadCount, eventBytes, encodedHistoryBytes: history.bytes,
    historySha256: history.sha256, stateSha256: state.sha256 };
}

export function readReviewArchivePlan(db, options) {
  return readReviewHistory(db, fullArchivePlan, options);
}

export function readClosedReviewHistory(db, options) {
  return readReviewHistory(db, closedHistoryObservation, options);
}

export function verifyReviewArchivePlan(options) {
  return matchReviewHistoryArchive(options, fullArchivePlan);
}

export function matchClosedReviewHistoryArchive(options) {
  return matchReviewHistoryArchive(options, closedHistoryObservation);
}

// The caller receives an observation only. A later move must recheck it in its writer transaction.
async function matchReviewHistoryArchive({ database, projectId, archive, keyFile, expectedArchive, databaseByteLimit }, profile) {
  const observedAt = Date.now();
  const read = at => readLatexAccountReportDatabase(database,
    db => readReviewHistory(db, profile, { projectId, observedAt: at, verifySourceBytes: true })).value;
  const before = read(observedAt);
  if (before.status !== profile.readStatus) return before;
  let verified;
  try {
    verified = await inspectVerifiedLatexAccountBackup({ archive, keyFile, expectedArchive, databaseByteLimit },
      db => readReviewHistory(db, profile, { projectId, observedAt }));
  } catch (error) {
    if (error.code?.startsWith('backup-') || error.code === 'ENOENT') return held(projectId, 'archive-unverified');
    throw error;
  }
  if (verified.observation.stateSha256 !== before.stateSha256) return held(projectId, 'archive-state-mismatch');
  if (read(Date.now()).stateSha256 !== before.stateSha256) return held(projectId, 'live-state-changed');
  return { ...before, status: profile.matchStatus, archive: verified.archive };
}

async function withReviewArchiveWriter(database, run) {
  const { status } = readManagedLatexWriterState(database);
  if (status !== 'clean' && status !== 'dirty') return { status: 'held', reason: 'managed-writer-required' };
  let result;
  try {
    await runWithLatexAccountWriter(database, (path, lease) => {
      const db = openLatexAccountWriterDatabase(path, lease);
      try {
        db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; BEGIN IMMEDIATE');
        result = run(db);
        db.exec('COMMIT');
      } catch (error) {
        if (error.code !== 'review-archive-unavailable') throw error;
        result = { status: 'held', reason: error.code };
      } finally {
        try { if (db.isTransaction) db.exec('ROLLBACK'); }
        finally { closeLatexAccountWriterDatabase(db, lease); }
      }
    });
  } catch (error) {
    if (error.code === 'account-writer-busy') return { status: 'held', reason: 'account-writer-busy' };
    throw error;
  }
  return result;
}

export async function compactClosedReviewHistory(options) {
  const { database, projectId, expectedArchive } = options;
  if (!Number.isSafeInteger(expectedArchive?.bytes) || expectedArchive.bytes <= 0 ||
      !/^[a-f0-9]{64}$/u.test(expectedArchive.sha256)) throw new TypeError('Supply the exact encrypted archive size and digest.');
  const matched = await matchClosedReviewHistoryArchive(options);
  if (matched.status !== 'matched') return matched;
  return withReviewArchiveWriter(database, db => {
    const current = readClosedReviewHistory(db, { projectId, verifySourceBytes: true });
    if (current.stateSha256 !== matched.stateSha256) return held(projectId, 'live-state-changed');
    activateReviewArchiveLayout(db);
    const candidates = db.prepare(`SELECT event_id, event_frame, byte_length FROM main.latex_review_events
      WHERE project_id = ? AND archive_event_sha256 IS NULL ORDER BY event_id`).all(projectId);
    const store = db.prepare(`UPDATE main.latex_review_events SET event_frame = ?, archive_body = ?, archive_event_sha256 = ?
      WHERE project_id = ? AND event_id = ? AND archive_event_sha256 IS NULL`);
    let chargedBytes = 0;
    let packedBodies = 0;
    let bodyBytesSaved = 0;
    for (const { event_id: id, event_frame: event, byte_length: bytes } of candidates) {
      const { frame, packed, digest } = packArchivedReviewEvent(event);
      if (store.run(frame, packed, digest, projectId, id).changes !== 1) throw new Error('Review archive ledger changed.');
      chargedBytes += bytes;
      if (packed) {
        packedBodies++;
        bodyBytesSaved += Buffer.byteLength(event) - Buffer.byteLength(frame) - packed.byteLength;
      }
    }
    const archived = readClosedReviewHistory(db, { projectId });
    if (archived.historySha256 !== matched.historySha256) throw new Error('Review archive readback changed.');
    return { status: candidates.length ? 'archived' : 'already-archived', projectId, events: candidates.length,
      chargedBytes, packedBodies, bodyBytesSaved, historySha256: matched.historySha256, archive: matched.archive };
  });
}

export function rehydrateReviewArchives({ database }) {
  return withReviewArchiveWriter(database, db => ({ status: 'rehydrated', events: rehydrateReviewArchiveLayout(db) }));
}

async function main(args) {
  const { values } = parseArgs({ args, options: {
    database: { type: 'string' }, project: { type: 'string' }, archive: { type: 'string' }, 'key-file': { type: 'string' },
    'archive-bytes': { type: 'string' }, 'archive-sha256': { type: 'string' }, 'database-byte-limit': { type: 'string' },
    'observe-closed-history': { type: 'boolean' },
    'compact-closed-history': { type: 'boolean' }, 'rehydrate-all': { type: 'boolean' },
  } });
  const { database, project: projectId, archive } = values;
  const keyFile = values['key-file'];
  const sha256 = values['archive-sha256'];
  const bytes = values['archive-bytes'];
  const limit = values['database-byte-limit'];
  const verify = [archive, keyFile, sha256, bytes, limit].some(value => value !== undefined);
  const compact = values['compact-closed-history'];
  const observe = values['observe-closed-history'];
  if (values['rehydrate-all']) {
    if (!database || projectId || verify || compact || observe) throw new TypeError('Supply only the database for rehydration.');
    const result = await rehydrateReviewArchives({ database });
    console.log(JSON.stringify(result));
    if (result.status === 'held') process.exitCode = 2;
    return;
  }
  if (compact && (!verify || observe)) throw new TypeError('Compaction requires one verified closed history.');
  if (!database || !projectId || verify && (!archive || !keyFile || !/^[a-f0-9]{64}$/u.test(sha256) ||
      !/^[1-9]\d*$/u.test(bytes) || !/^[1-9]\d*$/u.test(limit))) {
    throw new TypeError('Supply the database and project, and all verification inputs when checking an archive.');
  }
  const profile = observe ? closedHistoryObservation : fullArchivePlan;
  const options = { database, projectId, archive, keyFile,
    expectedArchive: { bytes: Number(bytes), sha256 }, databaseByteLimit: Number(limit) };
  const result = compact ? await compactClosedReviewHistory(options) : verify ? await matchReviewHistoryArchive(options, profile)
    : readLatexAccountReportDatabase(database, db => readReviewHistory(db, profile, { projectId })).value;
  console.log(JSON.stringify(result));
  if (compact ? result.status === 'held' : verify && result.status !== profile.matchStatus) process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).catch(() => {
    console.error(JSON.stringify({ error: 'review-archive-plan-unavailable' }));
    process.exitCode = 1;
  });
}
