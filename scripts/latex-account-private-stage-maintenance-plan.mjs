import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { privateStageBalanceReceiptFingerprint } from './latex-account-private-stage-balance.mjs';
import { preparePrivateStageClosureGuardCheck, preparePrivateStagePartOriginalPinCheck, privateStagePartOriginalPinColumns } from './latex-account-private-creation.mjs';
import { inspectClosedPrivateStagePart, readPrivateExpiredStagePage } from './latex-account-private-reclamation-report.mjs';
import { privateStagePartFingerprint } from './latex-account-private-stage-closure.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';

const id = /^[A-Za-z0-9_-]{1,128}$/u;
const digest = /^[a-f0-9]{64}$/u;
const version = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etag = /^[a-f0-9]{32}$/u;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0;
const held = reason => ({ status: 'held', reason });
const phases = ['readySibling', 'unsealed', 'sealed', 'prepared', 'confirmed', 'applied', 'held'];

function maintenanceReads(db) {
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  const primary = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk > 0');
  function keyed(table, column) {
    const columns = primary.all(table);
    return columns.length === 1 && columns[0].name === column;
  }
  const projection = ['latex_private_stage_balance_scope', 'latex_private_stage_balances',
    'latex_private_stage_balance_receipts', 'latex_private_stage_balance_owners'].filter(name => exists.get(name)).length;

  if (!preparePrivateStageClosureGuardCheck(db)() || !keyed('latex_private_creation_stage_closures', 'stage_id') ||
      !keyed('latex_private_creation_release_claims', 'object_id') || !keyed('latex_private_creation_release_receipts', 'object_id') ||
      (projection !== 0 && (projection !== 4 || !keyed('latex_private_stage_balance_receipts', 'object_id')))) return null;
  const pins = privateStagePartOriginalPinColumns(db);
  if (pins === 'incomplete') return null;
  const columns = pins === 'present' ? 'original_version AS originalVersion, original_etag AS originalEtag' :
    'NULL AS originalVersion, NULL AS originalEtag';
  return {
    closureFor: db.prepare(`SELECT identity_sha256 AS identitySha256, closed_at AS closedAt
      FROM latex_private_creation_stage_closures WHERE stage_id = ?`),
    claimFor: db.prepare(`SELECT stage_id AS stageId, identity_sha256 AS identitySha256, part_sha256 AS partSha256,
      namespace_sha256 AS namespaceSha256, attempt_id AS attemptId, writer_sha256 AS writerSha256,
      backup_sha256 AS backupSha256, prepared_at AS preparedAt, ${columns}
      FROM latex_private_creation_release_claims WHERE object_id = ?`),
    receiptFor: db.prepare(`SELECT marker_sha256 AS markerSha256, marker_version AS markerVersion, marker_etag AS markerEtag,
      confirmed_at AS confirmedAt FROM latex_private_creation_release_receipts WHERE object_id = ?`),
    appliedFor: projection && db.prepare(`SELECT stage_id AS stageId, receipt_sha256 AS receiptSha256
      FROM latex_private_stage_balance_receipts WHERE object_id = ?`),
    originalPinned: preparePrivateStagePartOriginalPinCheck(db),
  };
}

function recordedPhase(dbReads, item) {
  const { object, source, identitySha256, closedAt } = item;
  const claim = dbReads.claimFor.get(object.objectId);
  const receipt = dbReads.receiptFor.get(object.objectId);
  const applied = dbReads.appliedFor && dbReads.appliedFor.get(object.objectId);
  if (!claim) return receipt || applied ? held('maintenance-record-conflict') : { status: 'sealed', item };

  const { originalVersion, originalEtag, ...receiptClaim } = claim;
  const present = originalVersion !== null || originalEtag !== null;
  if (claim.stageId !== source.stageId || claim.identitySha256 !== identitySha256 || claim.partSha256 !== privateStagePartFingerprint(item) ||
      ![claim.namespaceSha256, claim.writerSha256, claim.backupSha256].every(value => matches(value, digest)) ||
      !matches(claim.attemptId, id) || !time(claim.preparedAt) || claim.preparedAt < closedAt || claim.preparedAt <= source.expiresAt ||
      (present && (!matches(originalVersion, version) || !matches(originalEtag, etag) || !dbReads.originalPinned()))) {
    return held('maintenance-claim-unproven');
  }
  const { attemptId, namespaceSha256, writerSha256, backupSha256, partSha256 } = claim;
  const proof = { item, claim: { attemptId, namespaceSha256, writerSha256, backupSha256, partSha256, originalVersion, originalEtag } };
  if (!receipt) return applied ? held('maintenance-record-conflict') : { status: 'prepared', ...proof };
  if (!matches(receipt.markerSha256, digest) || !matches(receipt.markerVersion, version) || !matches(receipt.markerEtag, etag) ||
      !time(receipt.confirmedAt) || receipt.confirmedAt < claim.preparedAt || receipt.markerVersion === originalVersion) {
    return held('maintenance-receipt-unproven');
  }
  if (!applied) return { status: 'confirmed', ...proof };

  // This is the local recorded receipt fingerprint. Settlement and balance application verify the marker itself.
  const body = { ...receiptClaim, ...receipt };
  const original = present ? { ...object, r2Version: originalVersion, etag: originalEtag } : null;
  const appliedDigest = privateStageBalanceReceiptFingerprint(body, original);
  return applied.stageId === source.stageId && applied.receiptSha256 === appliedDigest ? { status: 'applied', ...proof }
    : held('maintenance-applied-receipt-unproven');
}

function readSupported(db, read) {
  try { return read(maintenanceReads(db)); }
  catch (error) {
    if (error?.code === 'ERR_SQLITE_ERROR' && error.errcode === 1) return null;
    throw error;
  }
}

// Trusted restart evidence. It contains exact IDs and must never be printed as the default report.
export function readPrivateStageMaintenancePart(db, request) {
  const item = inspectClosedPrivateStagePart(db, request);
  if (!item || !time(item.closedAt) || item.closedAt < item.source.expiresAt) return held('closed-stage-part-unproven');
  return readSupported(db, reads => reads && recordedPhase(reads, item)) ?? held('maintenance-schema-unavailable');
}

function summarizeParts(db, reads, items, { namespaceSha256, select }) {
  const parts = Object.fromEntries(phases.map(phase => [phase, { count: 0, bytes: 0 }]));
  let intent = null;
  for (const stage of items) {
    const { source, identitySha256 } = stage;
    const closure = reads?.closureFor.get(source.stageId);
    const closed = closure?.identitySha256 === identitySha256 && time(closure.closedAt) && closure.closedAt >= source.expiresAt;
    const writerReady = stage.objects.every(({ writer }) => writer.registration === 'matching' && writer.unresolvedAttemptsAtLeast === 0);
    for (const { writer, ...object } of stage.objects) {
      const selected = select?.stageId === source.stageId && select.objectId === object.objectId;
      let local = held('maintenance-local-evidence-unavailable');
      if (object.r2Version !== null) local = { status: 'readySibling' };
      else if (closed) local = selected
        ? readPrivateStageMaintenancePart(db, { stageId: source.stageId, objectId: object.objectId, identitySha256 })
        : recordedPhase(reads, { object, source, identitySha256, closedAt: closure.closedAt });
      else if (reads && !closure) local = { status: 'unsealed' };

      const wrongNamespace = namespaceSha256 !== undefined && local.claim && local.claim.namespaceSha256 !== namespaceSha256;
      const blocked = !writerReady && !['readySibling', 'applied'].includes(local.status);
      const status = wrongNamespace || blocked ? 'held' : local.status;
      parts[status].count++;
      parts[status].bytes += object.bytes;
      if (selected && status !== 'readySibling' && status !== 'held') {
        intent = { stageId: source.stageId, objectId: object.objectId, identitySha256, status,
          ...(local.claim && { attemptId: local.claim.attemptId }) };
      }
    }
  }
  return { parts, intent };
}

function pagePlan(db, page, options) {
  const { parts, intent } = readSupported(db, reads => summarizeParts(db, reads, page.items, options)) ??
    summarizeParts(db, null, page.items, options);
  const { cutoff, state, scanned, hasMore, held: inventoryHeld, nextAfter } = page;
  return { cutoff, state, scannedStages: scanned, hasMore, inventoryHeld, parts,
    ...(options.includeMetadata && { nextAfter, intent }) };
}

export function planLatexPrivateStageMaintenance(database, {
  afterExpiredStage = '', limit = 32, now = Date.now, namespaceSha256, includeMetadata = false, select,
} = {}) {
  if (typeof includeMetadata !== 'boolean' || (namespaceSha256 !== undefined && !matches(namespaceSha256, digest)) ||
      (select !== undefined && (!includeMetadata || !matches(select?.stageId, id) || !matches(select?.objectId, id)))) {
    throw new TypeError('Stage maintenance planning requires exact optional selection and namespace.');
  }
  const { mode, value } = readLatexAccountReportDatabase(database, db => {
    const page = readPrivateExpiredStagePage(db, { afterExpiredStage, limit, now });
    return pagePlan(db, page, { namespaceSha256, includeMetadata, select });
  });
  return { mode, ...value };
}

function main(args) {
  const { values } = parseArgs({ args, options: { database: { type: 'string' }, limit: { type: 'string' } } });
  if (!values.database || (values.limit !== undefined && !/^\d{1,3}$/u.test(values.limit))) {
    throw Object.assign(new Error('private-reclamation-report-input'), { code: 'private-reclamation-report-input' });
  }
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  console.log(JSON.stringify(planLatexPrivateStageMaintenance(values.database, { limit })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    const badInput = error.code === 'private-reclamation-report-input' || error.code?.startsWith('ERR_PARSE_ARGS_');
    console.error(JSON.stringify({ error: badInput ? 'private-reclamation-report-input' : 'private-stage-maintenance-plan-unavailable' }));
    process.exitCode = 1;
  }
}
