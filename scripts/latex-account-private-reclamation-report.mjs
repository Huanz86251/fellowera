import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { privateAssetMaxBytes } from '../src/latex/privateAssetReference.js';
import { projectByteLimit, projectFileLimit } from '../src/latex/project.js';
import { projectPath } from '../src/latex/projectPaths.js';
import { preparePrivateStageClosureGuardCheck } from './latex-account-private-creation.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';

const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const sha256 = /^[0-9a-f]{64}$/u;
const version = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etag = /^[0-9a-f]{32}$/u;
const maxPage = 100;
const scanLimit = 4096;
const stageManifestLimit = 768 * 1024;
const manifestPageBudget = 8 * 1024 * 1024;
const expiredUploadIndex = 'latex_unconfirmed_asset_expiry';
const confirmedAttachmentIndex = 'latex_confirmed_asset_expiry';
const expiredStageIndex = 'latex_unpromoted_stage_expiry';
const validText = (value, pattern) => typeof value === 'string' && pattern.test(value);
const id = value => validText(value, identifier);
const whole = value => Number.isSafeInteger(value) && value >= 0;
const objectBytes = value => Number.isSafeInteger(value) && value >= 1 && value <= privateAssetMaxBytes;
const bucket = () => ({ objects: 0, declaredBytes: 0, unknownBytes: 0 });

const journalTables = ['latex_private_asset_retirements', 'latex_private_asset_retirement_projects'];
const creationTables = ['latex_private_creation_parts', 'latex_private_creation_stages', 'latex_private_creation_projects'];
const rootTables = {
  liveProject: ['latex_projects', 'latex_project_members'],
  allocation: ['latex_private_assets'],
  saved: ['latex_snapshots', 'latex_private_asset_snapshot_refs'],
  working: ['latex_working_drafts', 'latex_working_draft_asset_index', 'latex_working_draft_asset_refs'],
  review: ['latex_review_events', 'latex_ai_tasks', 'latex_ai_task_proposals', 'latex_ai_proposal_decisions', 'latex_cloud_task_evidence'],
};
const additionalReviewRoots = ['latex_ai_task_evidence_origins', 'latex_ai_task_prepared_versions', 'latex_ai_task_source_reads',
  'latex_ai_task_citation_reads', 'latex_cloud_evidence_proposals', 'latex_cloud_file_evidence', 'latex_cloud_image_evidence',
  'latex_cloud_file_evidence_source_identity', 'latex_cloud_pdf_excerpt_evidence', 'latex_cloud_worksheet_evidence',
  'latex_ai_restored_citation_saves', 'latex_ai_restored_citations', 'latex_mcp_saved_change_reports', 'latex_snapshot_retention',
  'latex_ai_compilation_reports', 'latex_ai_task_hosts', 'latex_ai_project_hosts'];

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function add(total, bytes) {
  total.objects++;
  if (objectBytes(bytes)) total.declaredBytes += bytes;
  else total.unknownBytes++;
}

function firstIndexColumn(db, table, column) {
  return db.prepare(`SELECT 1 FROM pragma_index_list(?) AS indexes
    JOIN pragma_index_info(indexes.name) AS columns
    WHERE indexes.partial = 0 AND columns.seqno = 0 AND columns.name = ? LIMIT 1`).get(table, column);
}

function existenceCheck(db, table, column, group) {
  if (firstIndexColumn(db, table, column)) {
    const find = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`);
    return { group, complete: true, find: id => Boolean(find.get(id)) };
  }
  // Read a bounded fallback for older schemas lacking a reverse index. A truncated scan can never prove absence.
  const values = db.prepare(`SELECT ${column} AS value FROM ${table} LIMIT ?`).all(scanLimit + 1);
  const seen = new Set(values.map(row => row.value));
  return { group, complete: values.length <= scanLimit, find: id => seen.has(id) };
}

function prepareRoots(db, hasTable) {
  const checks = [];
  const missing = new Set();
  function append(group, name, column = 'project_id', scope = 'projectId') {
    if (!hasTable(name)) { missing.add(group); return; }
    checks.push({ ...existenceCheck(db, name, column, group), scope });
  }
  for (const [group, tables] of Object.entries(rootTables)) {
    for (const name of tables) append(group, name, name === 'latex_projects' ? 'id' : 'project_id');
  }
  append('allocation', 'latex_private_assets', 'id', 'objectId');
  append('saved', 'latex_private_asset_snapshot_refs', 'asset_id', 'objectId');
  append('working', 'latex_working_draft_asset_refs', 'asset_id', 'objectId');
  for (const name of additionalReviewRoots) {
    if (hasTable(name)) append('review', name);
  }
  if (hasTable('latex_ai_restored_citation_saves') !== hasTable('latex_ai_restored_citations')) missing.add('review');
  return { checks, missing };
}

function prepareAliases(db, hasTable) {
  const present = creationTables.filter(hasTable).length;
  if (present !== creationTables.length) return { state: present === 0 ? 'absent' : 'incomplete' };
  if (!firstIndexColumn(db, creationTables[0], 'id') || !firstIndexColumn(db, creationTables[1], 'id')) return { state: 'incomplete' };
  const getManifest = db.prepare(`SELECT manifest FROM latex_private_creation_stages WHERE id = ?
    AND length(CAST(manifest AS BLOB)) BETWEEN 1 AND ?`);
  const stages = new Map();
  let manifestBytesRemaining = manifestPageBudget;
  function checkManifest(part) {
    if (stages.has(part.stageId)) return stages.get(part.stageId);
    if (!whole(part.manifestBytes) || part.manifestBytes === 0 || part.manifestBytes > stageManifestLimit) return { conflict: true };
    if (part.manifestBytes > manifestBytesRemaining) return { incomplete: true };
    manifestBytesRemaining -= part.manifestBytes;
    const current = getManifest.get(part.stageId, stageManifestLimit);
    let result = { conflict: true };
    if (typeof current?.manifest === 'string' && createHash('sha256').update(current.manifest).digest('hex') === part.manifestDigest) {
      try {
        const files = JSON.parse(current.manifest)?.files;
        if (Array.isArray(files) && new Set(files.map(spec => spec?.path)).size === files.length) {
          result = { specs: new Map(files.map(spec => [spec?.path, spec])) };
        }
      } catch { /* Invalid stored manifests remain conflicting. */ }
    }
    stages.set(part.stageId, result);
    return result;
  }
  return { state: 'available', checkManifest,
    enrolled: existenceCheck(db, 'latex_private_creation_projects', 'project_id', 'allocation'),
    part: db.prepare(`SELECT part.stage_id AS stageId, part.path, part.bytes, part.sha256, part.r2_version AS r2Version, part.etag,
      stage.owner_id AS ownerId, stage.promoted_project_id AS projectId, stage.operation_id AS creationOperationId,
      stage.channel, stage.manifest_digest AS manifestDigest, length(CAST(stage.manifest AS BLOB)) AS manifestBytes,
      stage.expires_at AS stageExpiresAt
      FROM latex_private_creation_parts AS part LEFT JOIN latex_private_creation_stages AS stage ON stage.id = part.stage_id
      WHERE part.id = ?`),
  };
}

function canonicalPath(path) {
  try { return typeof path === 'string' && path.isWellFormed() && projectPath(path) === path; }
  catch { return false; }
}

function sourceIdentity(row, aliases) {
  const promoted = row.objectId.startsWith('create-');
  if (aliases.state === 'incomplete' || promoted && aliases.state === 'absent') return { incomplete: true };
  const part = aliases.part?.get(row.objectId);
  if (!part && !promoted) return { source: { kind: 'project-allocation' } };
  if (!part || !promoted || row.state !== 'pending-observed' || row.uploadExpiresAt !== 0 ||
      row.creatorId !== row.ownerId || row.creationOperationId !== part.creationOperationId || !id(part.creationOperationId) ||
      part.projectId !== row.projectId || part.ownerId !== row.ownerId || !id(part.stageId) || !canonicalPath(part.path) ||
      (part.channel !== 'browser' && part.channel !== 'oauth') || !validText(part.manifestDigest, sha256) || !whole(part.stageExpiresAt) ||
      part.bytes !== row.bytes || part.sha256 !== row.sha256 || part.r2Version !== row.r2Version || part.etag !== row.etag) {
    return { conflict: true };
  }
  const checked = aliases.checkManifest(part);
  if (!checked.specs) return checked;
  const spec = checked.specs.get(part.path);
  if (spec?.kind !== 'asset' || spec.bytes !== row.bytes || spec.sha256 !== row.sha256) return { conflict: true };
  return { source: { kind: 'promoted-stage', stageId: part.stageId, creationOperationId: part.creationOperationId,
    stageExpiresAt: part.stageExpiresAt, channel: part.channel, manifestDigest: part.manifestDigest, path: part.path } };
}

function prepareWriterObservations(db, hasTable, result) {
  const tracking = 'latex_private_asset_write_tracking';
  const attempts = 'latex_private_asset_write_attempts';
  if (![tracking, attempts].every(table => hasTable(table) && firstIndexColumn(db, table, 'object_id'))) return;
  const registration = db.prepare(`SELECT bytes, sha256 FROM ${tracking} WHERE object_id = ?`);
  const unresolved = db.prepare(`SELECT 1 FROM ${attempts} WHERE object_id = ? LIMIT 5`);
  result.state = 'read';
  return row => {
    const tracked = registration.get(row.objectId);
    const count = unresolved.all(row.objectId).length;
    const state = !tracked ? 'unknown' : tracked.bytes === row.bytes && tracked.sha256 === row.sha256 ? 'matching' : 'conflicting';
    result[state + 'Registration']++;
    if (count) {
      result.objectsWithUnresolvedAttempts++;
      result.unresolvedAttemptsAtLeast += count;
    }
    return { registration: state, unresolvedAttemptsAtLeast: count };
  };
}

function journalIdentity(row) {
  const observed = row.state === 'pending-observed' && validText(row.r2Version, version) && validText(row.etag, etag);
  const unobserved = row.state === 'pending-unobserved' && row.r2Version === null && row.etag === null;
  return (observed || unobserved) && id(row.projectId) && id(row.ownerId) && id(row.objectId) && id(row.operationId) &&
    objectBytes(row.bytes) && validText(row.sha256, sha256) && whole(row.revision) && whole(row.retiredAt) && whole(row.uploadExpiresAt);
}

function disposition(row, { roots, aliases, backlog }) {
  if (!row.matchedDeletion || !journalIdentity(row)) return { group: 'conflicting', reason: 'deletion-or-object-identity' };
  for (const check of roots.checks) {
    if (check.find(row[check.scope])) return { group: 'conflicting', reason: check.group };
  }
  if (aliases.enrolled?.find(row.projectId)) return { group: 'conflicting', reason: 'livePromotion' };
  const source = sourceIdentity(row, aliases);
  if (source.conflict) return { group: 'conflicting', reason: 'detachedAlias' };
  if (source.incomplete || roots.missing.size || backlog) return { group: 'incomplete', reason: 'referenceCoverage' };
  return { group: 'awaitingEvidence', source: source.source };
}

function workItem(row, source) {
  const object = { objectId: row.objectId, key: 'staged/' + row.objectId, projectId: row.projectId, ownerId: row.ownerId,
    state: row.state, bytes: row.bytes, sha256: row.sha256, r2Version: row.r2Version, etag: row.etag,
    uploadExpiresAt: row.uploadExpiresAt };
  const deletion = { operationId: row.operationId, revision: row.revision, retiredAt: row.retiredAt };
  const identitySha256 = createHash('sha256').update(JSON.stringify(['fellow-era/private-reclamation-report/v1', object, deletion, source])).digest('hex');
  return { object, deletion, source, identitySha256, disposition: 'held', reason: 'writer-and-provider-evidence-required' };
}

function reclamationCatalog(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  const hasTable = name => Boolean(table.get(name));
  const present = journalTables.filter(hasTable).length;
  const journalReady = present === journalTables.length && hasTable('latex_deleted_projects') &&
    firstIndexColumn(db, 'latex_deleted_projects', 'project_id') && firstIndexColumn(db, journalTables[0], 'object_id') &&
    firstIndexColumn(db, journalTables[1], 'project_id');
  return { hasTable, present, journalReady };
}

function prepareReclamationRoots(db, hasTable) {
  const roots = prepareRoots(db, hasTable);
  const aliases = prepareAliases(db, hasTable);
  const backlog = roots.checks.some(check => !check.complete) || aliases.enrolled?.complete === false;
  return { roots, aliases, backlog };
}

function prepareRetirementRows(db, page) {
  return db.prepare(`SELECT asset.object_id AS objectId, asset.project_id AS projectId, asset.owner_id AS ownerId,
      asset.state, asset.bytes, asset.sha256, asset.r2_version AS r2Version, asset.etag, asset.upload_expires_at AS uploadExpiresAt,
      marker.operation_id AS operationId, marker.revision, marker.retired_at AS retiredAt,
      deleted.project_id IS NOT NULL AS matchedDeletion, deleted.creator_id AS creatorId, deleted.creation_operation_id AS creationOperationId
    FROM latex_private_asset_retirements AS asset
    LEFT JOIN latex_private_asset_retirement_projects AS marker ON marker.project_id = asset.project_id AND marker.owner_id = asset.owner_id
    LEFT JOIN latex_deleted_projects AS deleted ON deleted.project_id = marker.project_id AND deleted.owner_id = marker.owner_id
      AND deleted.operation_id = marker.operation_id AND deleted.revision = marker.revision
    WHERE asset.object_id ${page ? '> ? ORDER BY asset.object_id LIMIT ?' : '= ?'}`);
}

export function inspectPrivateReclamationItem(db, objectId) {
  if (!db.isTransaction || !id(objectId)) throw new TypeError('Reclamation inspection needs an exact object and an active transaction.');
  const { hasTable, journalReady } = reclamationCatalog(db);
  if (!journalReady) return null;
  const row = prepareRetirementRows(db, false).get(objectId);
  if (!row) return null;
  const assessment = disposition(row, prepareReclamationRoots(db, hasTable));
  return assessment.source ? workItem(row, assessment.source) : null;
}

function deletionPage(db, hasTable, journalReady, { afterDeletion, limit, includeMetadata }) {
  if (!hasTable('latex_deleted_projects')) return { state: 'unavailable', scanned: 0, covered: 0, legacyUnknown: 0, conflicting: 0, hasMore: false };
  if (!firstIndexColumn(db, 'latex_deleted_projects', 'project_id')) {
    return { state: 'schema-incomplete', scanned: 0, covered: 0, legacyUnknown: 0, conflicting: 0, hasMore: false };
  }
  const fields = journalReady ? `marker.project_id AS marked, marker.owner_id IS deleted.owner_id
    AND marker.operation_id IS deleted.operation_id AND marker.revision IS deleted.revision AS matched, marker.retired_at AS retiredAt`
    : 'NULL AS marked, 0 AS matched, NULL AS retiredAt';
  const marker = journalReady ? 'LEFT JOIN latex_private_asset_retirement_projects AS marker ON marker.project_id = deleted.project_id' : '';
  const rows = db.prepare(`SELECT deleted.project_id AS id, ${fields} FROM latex_deleted_projects AS deleted ${marker}
    WHERE deleted.project_id > ? ORDER BY deleted.project_id LIMIT ?`).all(afterDeletion, limit + 1);
  const entries = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  const result = { state: journalReady ? 'read' : 'journal-unavailable', scanned: entries.length, covered: 0, legacyUnknown: 0, conflicting: 0, hasMore };
  for (const row of entries) {
    if (row.marked === null) result.legacyUnknown++;
    else if (row.matched && whole(row.retiredAt)) result.covered++;
    else result.conflicting++;
  }
  return includeMetadata ? { ...result, nextAfter: hasMore ? entries.at(-1).id : null } : result;
}

function expiredCursor(value, kind) {
  if (value === '') return null;
  if (!validText(value, /^[A-Za-z0-9_-]{1,360}$/u)) fail('private-reclamation-report-input');
  let fields;
  try { fields = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); }
  catch { fail('private-reclamation-report-input'); }
  if (!Array.isArray(fields) || fields.length !== 4 || fields[0] !== kind || !whole(fields[1]) ||
      !whole(fields[2]) || fields[2] === 0 || fields[2] > fields[1] || !id(fields[3]) || makeExpiredCursor(...fields) !== value) {
    fail('private-reclamation-report-input');
  }
  return { cutoff: fields[1], expiresAt: fields[2], id: fields[3] };
}

function makeExpiredCursor(kind, cutoff, expiresAt, id) {
  return Buffer.from(JSON.stringify([kind, cutoff, expiresAt, id])).toString('base64url');
}

function hasIndexOrder(db, table, columns, { name, partial = false } = {}) {
  const indexes = db.prepare('SELECT name, partial FROM pragma_index_list(?)').all(table);
  const keys = db.prepare(`SELECT name, "desc" AS descending, coll FROM pragma_index_xinfo(?) WHERE "key" = 1 ORDER BY seqno`);
  return indexes.some(index => {
    if ((name && index.name !== name) || Boolean(index.partial) !== partial) return false;
    const actual = keys.all(index.name);
    return columns.every((column, i) => actual[i]?.name === column && actual[i].descending === 0 && actual[i].coll === 'BINARY');
  });
}

function hasBoundedSeek(db, sql, bindings, index, range) {
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...bindings);
  const indexed = index ? ` INDEX ${index} (${range}` : ' INDEX ';
  return plan.some(({ detail }) => detail.startsWith('SEARCH ') && detail.includes(indexed)) &&
    !plan.some(({ detail }) => detail.includes('TEMP B-TREE'));
}

function readExpiryPage(db, index, select, columns, { cutoff, cursor, limit }) {
  const { expiresAt, id } = columns;
  const order = ` ORDER BY ${expiresAt}, ${id} LIMIT ?`;
  const pageSize = limit + 1;
  let tied = [];
  // Seek the remaining IDs at the previous date before seeking later dates. A tuple filter alone
  // can revisit all the rows already reported with the same timestamp.
  if (cursor) {
    const sql = `${select} AND ${expiresAt} = ? AND ${id} > ?${order}`;
    const bindings = [cursor.expiresAt, cursor.id, pageSize];
    if (!hasBoundedSeek(db, sql, bindings, index, 'expires_at=? AND id>?')) return null;
    tied = db.prepare(sql).all(...bindings);
    if (tied.length === pageSize) return tied;
  }
  const sql = `${select} AND ${expiresAt} > ? AND ${expiresAt} <= ?${order}`;
  const bindings = [cursor?.expiresAt ?? 0, cutoff, pageSize - tied.length];
  if (!hasBoundedSeek(db, sql, bindings, index, 'expires_at>? AND expires_at<?')) return null;
  return [...tied, ...db.prepare(sql).all(...bindings)];
}

function expiredWriterCounts() {
  return { state: 'unavailable', matchingRegistration: 0, conflictingRegistration: 0, unknownRegistration: 0,
    objectsWithUnresolvedAttempts: 0, unresolvedAttemptsAtLeast: 0 };
}

function collectExpiredPage(kind, rows, observeWriter, inspect, { cutoff, limit, includeMetadata }) {
  const confirmed = kind === 'confirmed';
  const result = { state: rows === null ? 'unavailable' : 'read', scanned: 0, hasMore: false,
    held: { awaitingEvidence: 0, conflicting: 0, incomplete: 0, ...(confirmed && { attachable: 0, referenced: 0 }) },
    declaredBytes: 0, ...(confirmed && { candidateBytes: 0 }) };
  if (rows === null) return includeMetadata ? { ...result, nextAfter: null, items: [] } : result;
  const entries = rows.slice(0, limit);
  const items = [];
  for (const row of entries) {
    if (whole(row.bytes) && row.bytes <= projectByteLimit) result.declaredBytes += row.bytes;
    const assessment = inspect(row);
    if (!assessment.source) { result.held[assessment.group]++; continue; }
    const { source, objects } = assessment;
    const writers = objects.map(object => observeWriter?.(object) ?? { registration: 'unavailable' });
    if (writers.some(writer => writer.registration === 'conflicting')) { result.held.conflicting++; continue; }
    result.held.awaitingEvidence++;
    if (confirmed) result.candidateBytes += row.bytes;
    if (includeMetadata) {
      const identitySha256 = expiredReservationFingerprint(source, objects);
      items.push({ source, objects: objects.map((object, i) => ({ ...object, writer: writers[i] })), identitySha256,
        disposition: 'held', reason: confirmed ? 'attachment-reclamation-evidence-required' : 'terminal-reservation-and-provider-evidence-required' });
    }
  }
  result.scanned = entries.length;
  result.hasMore = rows.length > limit;
  if (!includeMetadata) return result;
  const last = entries.at(-1);
  const nextAfter = result.hasMore && whole(last?.expiresAt) && last.expiresAt > 0 && last.expiresAt <= cutoff && id(last.id)
    ? makeExpiredCursor(kind, cutoff, last.expiresAt, last.id) : null;
  return { ...result, nextAfter, items };
}

export function expiredReservationFingerprint(source, objects) {
  return createHash('sha256').update(JSON.stringify(['fellow-era/expired-reservation-report/v1', source, objects])).digest('hex');
}

function expiredObject(row) {
  const unconfirmed = row.r2Version === null && row.etag === null;
  if (!id(row.objectId) || !canonicalPath(row.path) || !objectBytes(row.bytes) || !validText(row.sha256, sha256) ||
      (!unconfirmed && !(validText(row.r2Version, version) && validText(row.etag, etag)))) return null;
  return { objectId: row.objectId, key: 'staged/' + row.objectId, path: row.path, bytes: row.bytes, sha256: row.sha256,
    r2Version: row.r2Version, etag: row.etag };
}

function prepareExpiredRoots(db) {
  const indexes = [
    ['latex_projects', 'id'], ['latex_private_assets', 'id'], ['latex_private_asset_retirements', 'object_id'],
    ['latex_private_asset_snapshot_refs', 'asset_id'], ['latex_working_draft_asset_refs', 'asset_id'],
    ['latex_working_drafts', 'project_id'], ['latex_working_draft_asset_index', 'project_id'],
  ];
  if (!indexes.every(([table, key]) => hasIndexOrder(db, table, [key]))) return null;
  const saved = db.prepare('SELECT 1 FROM latex_private_asset_snapshot_refs WHERE asset_id = ? LIMIT 1');
  const working = db.prepare('SELECT 1 FROM latex_working_draft_asset_refs WHERE asset_id = ? LIMIT 1');
  const retirement = db.prepare('SELECT 1 FROM latex_private_asset_retirements WHERE object_id = ?');
  const draftIndexMissing = db.prepare(`SELECT 1 FROM latex_working_drafts AS draft
    LEFT JOIN latex_working_draft_asset_index AS refs ON refs.project_id = draft.project_id
    WHERE draft.project_id = ? AND refs.digest IS NOT draft.digest`);
  const allocation = db.prepare('SELECT 1 FROM latex_private_assets WHERE id = ?');
  const hasWorkingOrRetirement = objectId => Boolean(working.get(objectId) || retirement.get(objectId));
  return { hasReference: objectId => Boolean(saved.get(objectId)) || hasWorkingOrRetirement(objectId),
    hasWorkingOrRetirement, draftIndexMissing, allocation };
}

const expiredUploadFields = `SELECT asset.id, asset.id AS objectId, asset.project_id AS projectId,
    project.owner_id AS ownerId, asset.actor_id AS actorId, asset.operation_id AS operationId, asset.path, asset.bytes,
    asset.sha256, asset.r2_version AS r2Version, asset.etag, asset.expires_at AS expiresAt,
    asset.base_revision AS baseRevision, asset.base_snapshot_id AS baseSnapshotId, asset.base_history_id AS baseHistoryId`;
const unconfirmedUpload = `LEFT JOIN latex_projects AS project ON project.id = asset.project_id
    WHERE asset.r2_version IS NULL AND asset.etag IS NULL`;

function assessExpiredUpload(row, roots, aliases) {
  const object = expiredObject(row);
  if (!object || object.objectId.startsWith('create-') || !id(row.projectId) || !id(row.ownerId) || !id(row.actorId) ||
      !id(row.operationId) || !id(row.baseSnapshotId) || !id(row.baseHistoryId) || !whole(row.baseRevision) || row.baseRevision < 1 ||
      !whole(row.expiresAt) || roots.hasReference(row.objectId) || aliases.part?.get(row.objectId)) return { group: 'conflicting' };
  if (roots.draftIndexMissing.get(row.projectId)) return { group: 'incomplete' };
  return { objects: [object], source: { kind: 'expired-project-upload', projectId: row.projectId, ownerId: row.ownerId,
    actorId: row.actorId, operationId: row.operationId, baseRevision: row.baseRevision, baseSnapshotId: row.baseSnapshotId,
    baseHistoryId: row.baseHistoryId, expiresAt: row.expiresAt } };
}

export function inspectExpiredPrivateUpload(db, objectId, at) {
  if (!db.isTransaction || !id(objectId) || !whole(at)) throw new TypeError('Upload closure requires an exact object and a current transaction.');
  const { hasTable } = reclamationCatalog(db);
  const roots = prepareExpiredRoots(db);
  if (!roots) return null;
  const aliases = prepareAliases(db, hasTable);
  if (aliases.state === 'incomplete') return null;
  const row = db.prepare(`${expiredUploadFields} FROM latex_private_assets AS asset ${unconfirmedUpload}
    AND asset.id = ? AND asset.expires_at > 0 AND asset.expires_at <= ?`).get(objectId, at);
  if (!row) return null;
  const { source, objects } = assessExpiredUpload(row, roots, aliases);
  return source ? { object: objects[0], source, identitySha256: expiredReservationFingerprint(source, objects) } : null;
}

function expiredUploads(db, roots, aliases, observeWriter, options) {
  if (!roots || aliases.state === 'incomplete' ||
      !hasIndexOrder(db, 'latex_private_assets', ['expires_at', 'id'], { name: expiredUploadIndex, partial: true })) {
    return collectExpiredPage('upload', null, observeWriter, null, options);
  }
  const rows = readExpiryPage(db, expiredUploadIndex, `${expiredUploadFields}
    FROM latex_private_assets AS asset INDEXED BY ${expiredUploadIndex} ${unconfirmedUpload}`,
  { expiresAt: 'asset.expires_at', id: 'asset.id' }, options);
  return collectExpiredPage('upload', rows, observeWriter, row => assessExpiredUpload(row, roots, aliases), options);
}

const confirmedAttachmentFields = `${expiredUploadFields}, project.revision AS headRevision,
    project.head_snapshot_id AS headSnapshotId, project.history_id AS headHistoryId, project.history_revision AS headHistoryRevision`;
const expiredConfirmedAttachment = `LEFT JOIN latex_projects AS project ON project.id = asset.project_id
  WHERE asset.r2_version IS NOT NULL AND asset.etag IS NOT NULL AND asset.expires_at > 0`;

function prepareConfirmedAttachmentAssessment(db, roots, aliases) {
  if (!roots || aliases.state === 'incomplete') return null;
  // Seek retained snapshots first so a widely shared attachment does not read pruned history on every page.
  const retainedRef = db.prepare(`SELECT 1 FROM latex_snapshots AS saved INDEXED BY latex_snapshot_retained_history
    CROSS JOIN latex_private_asset_snapshot_refs AS ref
    WHERE saved.project_id = ? AND saved.payload IS NOT NULL
      AND ref.project_id = saved.project_id AND ref.snapshot_id = saved.id AND ref.asset_id = ? LIMIT 1`);
  const retainedHead = db.prepare(`SELECT 1 FROM latex_snapshots WHERE project_id = ? AND id = ?
    AND format = 'yjs-v1' AND payload IS NOT NULL`);
  return row => {
    const object = expiredObject(row);
    const { objectId, projectId, ownerId, actorId, operationId, baseRevision, baseSnapshotId, baseHistoryId, expiresAt,
      headRevision, headSnapshotId, headHistoryId, headHistoryRevision } = row;
    if (!object?.r2Version || objectId.startsWith('create-') || !id(projectId) || !id(ownerId) || !id(actorId) ||
        !id(operationId) || !id(baseSnapshotId) || !id(baseHistoryId) || !whole(baseRevision) || baseRevision < 1 ||
        !whole(expiresAt) || aliases.part?.get(objectId)) return { group: 'conflicting' };
    if (roots.hasWorkingOrRetirement(objectId) || retainedRef.get(projectId, objectId)) return { group: 'referenced' };
    if (baseRevision === headRevision && baseSnapshotId === headSnapshotId && baseHistoryId === headHistoryId) {
      // Confirmed attachments can still be added while their exact upload base is current.
      return { group: 'attachable' };
    }
    if (!whole(headRevision) || headRevision <= baseRevision || headHistoryRevision !== headRevision ||
        !id(headSnapshotId) || !id(headHistoryId) ||
        !retainedHead.get(projectId, headSnapshotId) || roots.draftIndexMissing.get(projectId)) return { group: 'incomplete' };
    return { objects: [object], source: { kind: 'obsolete-project-attachment', projectId, ownerId, actorId, operationId,
      baseRevision, baseSnapshotId, baseHistoryId, expiresAt } };
  };
}

export function inspectExpiredConfirmedAttachment(db, objectId, at) {
  if (!db.isTransaction || !id(objectId) || !whole(at)) throw new TypeError('Confirmed attachment closure requires an exact object and transaction.');
  const { hasTable } = reclamationCatalog(db);
  const assess = prepareConfirmedAttachmentAssessment(db, prepareExpiredRoots(db), prepareAliases(db, hasTable));
  if (!assess) return null;
  const row = db.prepare(`${confirmedAttachmentFields} FROM latex_private_assets AS asset ${expiredConfirmedAttachment}
    AND asset.id = ? AND asset.expires_at <= ?`).get(objectId, at);
  if (!row) return null;
  const { source, objects } = assess(row);
  return source ? { object: objects[0], source, identitySha256: expiredReservationFingerprint(source, objects) } : null;
}

function expiredConfirmedAttachments(db, roots, aliases, observeWriter, options) {
  const assess = prepareConfirmedAttachmentAssessment(db, roots, aliases);
  if (!assess || !hasIndexOrder(db, 'latex_private_assets', ['expires_at', 'id'], { name: confirmedAttachmentIndex, partial: true })) {
    return collectExpiredPage('confirmed', null, observeWriter, null, options);
  }
  const rows = readExpiryPage(db, confirmedAttachmentIndex, `${confirmedAttachmentFields}
    FROM latex_private_assets AS asset INDEXED BY ${confirmedAttachmentIndex} ${expiredConfirmedAttachment}`,
  { expiresAt: 'asset.expires_at', id: 'asset.id' }, options);
  return collectExpiredPage('confirmed', rows, observeWriter, assess, options);
}

const expiredStageFields = `SELECT id, id AS stageId, owner_id AS ownerId, operation_id AS operationId,
    channel, manifest_digest AS manifestDigest, octet_length(manifest) AS manifestBytes, bytes, expires_at AS expiresAt`;

function prepareExpiredStageAssessment(db, roots, aliases) {
  const indexes = [
    ['latex_private_creation_parts', ['stage_id', 'path']], ['latex_project_creations', ['owner_id', 'operation_id']],
    ['latex_deleted_projects', ['creator_id', 'creation_operation_id']],
  ];
  if (!roots || aliases.state !== 'available' || !indexes.every(([table, columns]) => hasIndexOrder(db, table, columns))) return null;
  const live = db.prepare('SELECT 1 FROM latex_project_creations WHERE owner_id = ? AND operation_id = ?');
  const removed = db.prepare('SELECT 1 FROM latex_deleted_projects WHERE creator_id = ? AND creation_operation_id = ?');
  const partsSql = `SELECT id AS objectId, path, bytes, sha256, r2_version AS r2Version, etag
    FROM latex_private_creation_parts WHERE stage_id = ? ORDER BY path LIMIT ?`;
  if (!hasBoundedSeek(db, partsSql, ['', 1])) return null;
  const parts = db.prepare(partsSql);
  let remainingParts = scanLimit;
  return row => {
    if (!id(row.stageId) || !id(row.ownerId) || !id(row.operationId) || !whole(row.expiresAt) ||
        !whole(row.bytes) || !row.bytes || row.bytes > projectByteLimit || !validText(row.manifestDigest, sha256) ||
        !['browser', 'oauth'].includes(row.channel) || live.get(row.ownerId, row.operationId) || removed.get(row.ownerId, row.operationId)) {
      return { group: 'conflicting' };
    }
    if (remainingParts === 0) return { group: 'incomplete' };
    const checked = aliases.checkManifest(row);
    if (!checked.specs) return { group: checked.conflict ? 'conflicting' : 'incomplete' };
    const assetCount = [...checked.specs.values()].filter(spec => spec?.kind === 'asset').length;
    if (assetCount === 0 || checked.specs.size > projectFileLimit) return { group: 'conflicting' };
    const maxParts = Math.min(remainingParts, projectFileLimit + 1);
    const candidates = parts.all(row.stageId, maxParts);
    remainingParts -= candidates.length;
    if (candidates.length === maxParts && maxParts <= projectFileLimit) return { group: 'incomplete' };
    if (candidates.length !== assetCount || candidates.reduce((sum, part) => sum + part.bytes, 0) !== row.bytes) return { group: 'conflicting' };
    const objects = [];
    for (const part of candidates) {
      const object = expiredObject(part);
      const spec = checked.specs.get(part.path);
      if (!object || !object.objectId.startsWith('create-') || !id(object.objectId.slice(7)) ||
          spec?.kind !== 'asset' || spec.bytes !== part.bytes || spec.sha256 !== part.sha256 ||
          roots.hasReference(object.objectId) || roots.allocation.get(object.objectId)) return { group: 'conflicting' };
      objects.push(object);
    }
    return { objects, source: { kind: 'expired-detached-stage', stageId: row.stageId, ownerId: row.ownerId, operationId: row.operationId,
      channel: row.channel, manifestDigest: row.manifestDigest, expiresAt: row.expiresAt } };
  };
}

export function inspectExpiredPrivateStage(db, stageId, at) {
  if (!db.isTransaction || !id(stageId) || !whole(at)) throw new TypeError('Stage closure requires an exact stage and a current transaction.');
  const { hasTable } = reclamationCatalog(db);
  const roots = prepareExpiredRoots(db);
  if (!roots || !hasIndexOrder(db, 'latex_private_creation_stages', ['id']) ||
      !hasIndexOrder(db, 'latex_private_creation_projects', ['project_id'])) return null;
  const row = db.prepare(`${expiredStageFields} FROM latex_private_creation_stages
    WHERE id = ? AND promoted_project_id IS NULL AND expires_at > 0 AND expires_at <= ?`).get(stageId, at);
  if (!row) return null;
  const assess = prepareExpiredStageAssessment(db, roots, prepareAliases(db, hasTable));
  if (!assess) return null;
  const { source, objects } = assess(row);
  return source ? { objects, source, identitySha256: expiredReservationFingerprint(source, objects) } : null;
}

export function inspectClosedPrivateStagePart(db, { stageId, objectId, identitySha256 } = {}) {
  if (!db.isTransaction || !id(stageId) || !id(objectId) || !validText(identitySha256, sha256)) {
    throw new TypeError('Stage part inspection requires an exact stage, part, closure fingerprint and a current transaction.');
  }
  try {
    if (!hasIndexOrder(db, 'latex_private_creation_stage_closures', ['stage_id'])) return null;
    const closure = db.prepare(`SELECT identity_sha256 AS identitySha256, closed_at AS closedAt
      FROM latex_private_creation_stage_closures WHERE stage_id = ?`).get(stageId);
    if (closure?.identitySha256 !== identitySha256 || !whole(closure.closedAt)) return null;
    // The durable closure time preserves the same membership and manifest proof on clock rollback.
    const stage = inspectExpiredPrivateStage(db, stageId, closure.closedAt);
    if (stage?.identitySha256 !== identitySha256 || !preparePrivateStageClosureGuardCheck(db)()) return null;
    const object = stage.objects.find(part => part.objectId === objectId);
    if (!object || object.r2Version !== null || object.etag !== null) return null;
    return { object, source: stage.source, identitySha256, closedAt: closure.closedAt };
  } catch (error) {
    if (error?.code === 'ERR_SQLITE_ERROR' && error.errcode === 1) return null;
    throw error;
  }
}

function expiredStages(db, roots, aliases, observeWriter, options) {
  const assess = prepareExpiredStageAssessment(db, roots, aliases);
  if (!assess || !hasIndexOrder(db, 'latex_private_creation_stages', ['expires_at', 'id'], { name: expiredStageIndex, partial: true })) {
    return collectExpiredPage('stage', null, observeWriter, null, options);
  }
  const rows = readExpiryPage(db, expiredStageIndex, `${expiredStageFields}
    FROM latex_private_creation_stages INDEXED BY ${expiredStageIndex}
    WHERE promoted_project_id IS NULL`, { expiresAt: 'expires_at', id: 'id' }, options);
  return collectExpiredPage('stage', rows, observeWriter, assess, options);
}

function readExpiredReservationPage(db, kind, readLane, pageOptions) {
  const { hasTable } = reclamationCatalog(db);
  const writerObservations = expiredWriterCounts();
  const unavailable = () => ({ ...collectExpiredPage(kind, null, null, null, pageOptions), writerObservations: expiredWriterCounts() });
  try {
    const roots = prepareExpiredRoots(db);
    if (!roots || (hasTable('latex_private_creation_projects') && !hasIndexOrder(db, 'latex_private_creation_projects', ['project_id']))) {
      return unavailable();
    }
    const aliases = prepareAliases(db, hasTable);
    const page = readLane(db, roots, aliases, prepareWriterObservations(db, hasTable, writerObservations), pageOptions);
    return { ...page, writerObservations };
  } catch (error) {
    if (error?.code !== 'ERR_SQLITE_ERROR' || error.errcode !== 1) throw error;
    // Legacy or mismatched index/schema declarations cannot supply bounded evidence.
    return unavailable();
  }
}

function readExpiredReservations(db, { cutoff, uploadCursor, stageCursor, confirmedCursor, ...options }) {
  return { cutoff: new Date(cutoff).toISOString(),
    uploads: readExpiredReservationPage(db, 'upload', expiredUploads, { ...options, cutoff, cursor: uploadCursor }),
    detachedStages: readExpiredReservationPage(db, 'stage', expiredStages, { ...options, cutoff, cursor: stageCursor }),
    confirmedAttachments: readExpiredReservationPage(db, 'confirmed', expiredConfirmedAttachments,
      { ...options, cutoff, cursor: confirmedCursor }) };
}

// Internal operator page. Its identifiers and reversible cursor need a redacting caller.
export function readPrivateExpiredStagePage(db, { afterExpiredStage = '', limit = 32, now = Date.now } = {}) {
  if (!db.isTransaction || !Number.isSafeInteger(limit) || limit < 1 || limit > maxPage || typeof now !== 'function') {
    fail('private-reclamation-report-input');
  }
  const cursor = expiredCursor(afterExpiredStage, 'stage');
  const at = now();
  const cutoff = cursor?.cutoff ?? at;
  if (!whole(at) || cutoff > at) fail('private-reclamation-report-input');
  return { cutoff: new Date(cutoff).toISOString(),
    ...readExpiredReservationPage(db, 'stage', expiredStages, { cutoff, cursor, limit, includeMetadata: true }) };
}

function readWorklist(db, options) {
  const { hasTable, present, journalReady } = reclamationCatalog(db);
  const { after, limit, includeMetadata } = options;
  const deletions = deletionPage(db, hasTable, journalReady, options);
  const result = { state: journalReady ? 'read' : present ? 'schema-incomplete' : 'journal-unavailable',
    pageSize: limit, scanned: 0, hasMore: false, states: { observed: 0, unobserved: 0, unknown: 0 },
    held: { awaitingEvidence: bucket(), conflicting: bucket(), incomplete: bucket() }, conflicts: {}, deletions,
    writerObservations: { state: 'unavailable', matchingRegistration: 0, conflictingRegistration: 0, unknownRegistration: 0,
      objectsWithUnresolvedAttempts: 0, unresolvedAttemptsAtLeast: 0 } };
  const observeWriter = journalReady ? prepareWriterObservations(db, hasTable, result.writerObservations) : undefined;
  const rows = journalReady ? prepareRetirementRows(db, true).all(after, limit + 1) : [];
  const entries = rows.slice(0, limit);
  const items = [];
  if (entries.length) {
    const roots = prepareReclamationRoots(db, hasTable);
    for (const row of entries) {
      const state = row.state === 'pending-observed' ? 'observed' : row.state === 'pending-unobserved' ? 'unobserved' : 'unknown';
      result.states[state]++;
      const assessment = disposition(row, roots);
      add(result.held[assessment.group], row.bytes);
      if (journalIdentity(row)) observeWriter?.(row);
      if (assessment.group === 'conflicting') result.conflicts[assessment.reason] = (result.conflicts[assessment.reason] ?? 0) + 1;
      if (includeMetadata && assessment.source) items.push(workItem(row, assessment.source));
    }
    result.scanned = entries.length;
    result.hasMore = rows.length > limit;
  }
  if (includeMetadata) return { ...result, nextAfter: result.hasMore ? entries.at(-1).objectId : null, items };
  return result;
}

export function latexAccountPrivateReclamationReport(database, {
  after = '', afterDeletion = '', limit = 32, includeMetadata = false, now = Date.now, includeExpiredReservations = false,
  afterExpiredUpload = '', afterExpiredStage = '', afterConfirmedAttachment = '',
} = {}) {
  if (after !== '' && !id(after) || afterDeletion !== '' && !id(afterDeletion) || !Number.isSafeInteger(limit) || limit < 1 || limit > maxPage ||
      typeof includeMetadata !== 'boolean' || typeof includeExpiredReservations !== 'boolean' ||
      (!includeExpiredReservations && (afterExpiredUpload !== '' || afterExpiredStage !== '' || afterConfirmedAttachment !== ''))) {
    fail('private-reclamation-report-input');
  }
  const uploadCursor = expiredCursor(afterExpiredUpload, 'upload');
  const stageCursor = expiredCursor(afterExpiredStage, 'stage');
  const confirmedCursor = expiredCursor(afterConfirmedAttachment, 'confirmed');
  const cutoffs = new Set([uploadCursor, stageCursor, confirmedCursor].filter(Boolean).map(cursor => cursor.cutoff));
  if (cutoffs.size > 1) fail('private-reclamation-report-input');
  const { mode, value } = readLatexAccountReportDatabase(database, db => {
    const at = now();
    const cutoff = cutoffs.values().next().value ?? at;
    if (includeExpiredReservations && (!whole(at) || cutoff > at)) fail('private-reclamation-report-input');
    return { measuredAt: new Date(at).toISOString(), ...readWorklist(db, { after, afterDeletion, limit, includeMetadata }),
      ...(includeExpiredReservations && { expiredReservations: readExpiredReservations(db,
        { cutoff, uploadCursor, stageCursor, confirmedCursor, limit, includeMetadata }) }) };
  });
  return { mode, ...value };
}

const reportErrors = new Set(['private-reclamation-report-input', 'storage-report-input', 'storage-report-database-invalid',
  'storage-report-journal-unavailable', 'storage-report-database-changed']);

function main(args) {
  let values;
  try { ({ values } = parseArgs({ args, options: {
    database: { type: 'string' }, after: { type: 'string' }, 'after-deletion': { type: 'string' }, limit: { type: 'string' },
    'include-metadata': { type: 'boolean' }, 'include-expired-reservations': { type: 'boolean' },
    'after-expired-upload': { type: 'string' }, 'after-expired-stage': { type: 'string' }, 'after-confirmed-attachment': { type: 'string' },
  } })); }
  catch { fail('private-reclamation-report-input'); }
  if (values.limit !== undefined && !/^\d{1,3}$/u.test(values.limit)) fail('private-reclamation-report-input');
  console.log(JSON.stringify(latexAccountPrivateReclamationReport(values.database, { after: values.after,
    afterDeletion: values['after-deletion'], limit: values.limit === undefined ? undefined : Number(values.limit),
    includeMetadata: values['include-metadata'], includeExpiredReservations: values['include-expired-reservations'],
    afterExpiredUpload: values['after-expired-upload'], afterExpiredStage: values['after-expired-stage'],
    afterConfirmedAttachment: values['after-confirmed-attachment'] })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(JSON.stringify({ error: reportErrors.has(error.code) ? error.code : 'private-reclamation-report-unavailable' }));
    process.exitCode = 1;
  }
}
