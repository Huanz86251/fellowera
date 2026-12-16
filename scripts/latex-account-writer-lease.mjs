import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, statSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { privateProjectAssets } from '../src/latex/privateAssetReference.js';
import { admitAccountDispositions } from './latex-account-dispositions.mjs';
import { readLatexAccountDatabaseCoverage } from './latex-account-database-coverage.mjs';
import { inlineArchivedSourceHold } from './latex-account-inline-sources.mjs';
import { prepareCombinedPrivateRecoveryDebt, prepareOrdinaryPrivateRecoveryDebt } from './latex-account-private-recovery-debt.mjs';
import { prepareDetachedPrivateRecoveryStages } from './latex-account-private-recovery-stage.mjs';
import { archivedPublicFontHold, matchesPublicFontRecoverySlot, normalizePublicFontRecovery, verifyPublicFontRecovery } from
  './latex-account-public-font-recovery.mjs';
import { accountQuotaBytes, defaultRecoveryDays, keptProjectBytes, projectQuotaPhase, temporaryDays } from
  './latex-account-quota-allocation.mjs';
import { prepareLatexProjectLifecycle } from './latex-account-project-lifecycle.mjs';
import { latexQuotaSourceFootprint } from './latex-account-quota-footprint.mjs';
import { prepareLatexQuotaInline } from './latex-account-quota-inline.mjs';
import { prepareLatexQuotaObjects } from './latex-account-quota-objects.mjs';
import { combineLatexQuotaUsage, lifecycleInventory } from './latex-account-quota-summary.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';
import { prepareLatexAccountWriterState } from './latex-account-writer-state.mjs';
import { installArchivedComparisonProtection } from './latex-snapshot-retention.mjs';

const leases = new WeakMap();
const unconfirmedDispositionLocks = new Set();
const ledgerBytes = 36;
const ledgerPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function writerError(code, reason) {
  return Object.assign(new Error(reason ? code + ': ' + reason : code), { code });
}

function canonicalPath(database) {
  const path = database instanceof URL ? fileURLToPath(database) : database;
  if (!path || path === ':memory:') return null;
  if (typeof path !== 'string' || /^file:/iu.test(path)) throw writerError('account-writer-path-invalid');
  try { return realpathSync(path); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Distinguish a not-yet-created database from a dangling alias.
    if (lstatSync(path, { throwIfNoEntry: false })) throw error;
    return join(realpathSync(dirname(path)), basename(path));
  }
}

function sameFile(left, right) {
  return left && right && left.dev === right.dev && left.ino === right.ino;
}

function safeLock(stat) {
  return stat?.isFile() && stat.nlink === 1n && (stat.mode & 0o077n) === 0n &&
    stat.uid === BigInt(process.geteuid());
}

function requireCurrentLock(lease, path) {
  const record = leases.get(lease);
  if (!record || record.path !== path) throw writerError('account-writer-lease-required');
  const current = lstatSync(record.lockPath, { bigint: true, throwIfNoEntry: false });
  if (!safeLock(current) || !sameFile(current, record.lockStat)) throw writerError('account-writer-lease-unavailable');
  if (record.databaseStat) {
    const currentDatabase = statSync(path, { bigint: true, throwIfNoEntry: false });
    if (!sameFile(currentDatabase, record.databaseStat) || currentDatabase.nlink !== 1n) {
      throw writerError('account-writer-lease-unavailable', 'database-file-changed');
    }
  }
  return record;
}

function acquire(database, { existing = false } = {}) {
  const path = canonicalPath(database);
  if (!path || process.platform !== 'linux') throw writerError('account-writer-lease-unavailable');
  const databaseStat = statSync(path, { bigint: true, throwIfNoEntry: false });
  if (existing && !databaseStat) throw writerError('account-writer-lease-unavailable', 'database-file-missing');
  if (databaseStat && (!databaseStat.isFile() || databaseStat.nlink !== 1n)) throw writerError('account-writer-path-invalid');
  const lockPath = path + '.writer-lease';
  let fd;
  try {
    const flags = constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    fd = openSync(lockPath, existing ? flags : flags | constants.O_CREAT, 0o600);
    const lockStat = fstatSync(fd, { bigint: true });
    if (!safeLock(lockStat)) throw writerError('account-writer-lease-unavailable', 'unsafe-lock-file');
    // The child locks the same open file description as the parent. The parent
    // retains the descriptor, including after the child exits.
    const result = spawnSync('/usr/bin/flock', ['-n', '-x', '-E', '75', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 2_000,
    });
    if (result.status === 75) throw writerError('account-writer-busy');
    if (result.status !== 0) throw writerError('account-writer-lease-unavailable');
    const lease = Object.freeze({});
    leases.set(lease, { path, lockPath, lockStat, fd, connections: new Set(),
      ...(existing && { databaseStat }),
    });
    requireCurrentLock(lease, path);
    return lease;
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    throw typeof error.code === 'string' && error.code.startsWith('account-writer-')
      ? error : writerError('account-writer-lease-unavailable');
  }
}

function closeWriterLease(lease, db) {
  const record = leases.get(lease);
  const connections = [...record.connections, ...(db ? [db] : [])];
  for (const writer of connections) {
    try { if (writer.isOpen) writer.close(); }
    catch { /* Check all handles before deciding that shutdown is unsafe. */ }
  }
  if (connections.some(writer => writer.isOpen)) {
    if (record.dispositions) unconfirmedDispositionLocks.add(record.dispositions);
    throw writerError('account-writer-close-unconfirmed');
  }
  leases.delete(lease);
  try { closeSync(record.fd); } finally { record.dispositions?.close(); }
}

function lockLedger(record) {
  const { size } = fstatSync(record.fd);
  if (size === 0) return null;
  const bytes = Buffer.alloc(ledgerBytes);
  if (size !== ledgerBytes || readSync(record.fd, bytes, 0, bytes.length, 0) !== ledgerBytes ||
      !ledgerPattern.test(bytes.toString('latin1'))) {
    throw writerError('account-writer-state-held', 'writer-lock-ledger-invalid');
  }
  return bytes.toString('latin1');
}

function sealLockLedger(record, ledgerId) {
  const bytes = Buffer.from(ledgerId, 'ascii');
  if (writeSync(record.fd, bytes, 0, bytes.length, 0) !== bytes.length) {
    throw writerError('account-writer-state-held', 'writer-lock-ledger-incomplete');
  }
  fsyncSync(record.fd);
  const parent = openSync(dirname(record.lockPath), constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(parent); }
  finally { closeSync(parent); }
}

function inTransaction(db, write, run) {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

export function readManagedLatexWriterState(database) {
  const path = canonicalPath(database);
  if (!path) return { status: 'unmanaged' };
  if (!statSync(path, { throwIfNoEntry: false })) {
    return lstatSync(path + '.writer-lease', { throwIfNoEntry: false })
      ? { status: 'held', reason: 'writer-database-missing' } : { status: 'unmanaged' };
  }
  const { value } = readLatexAccountReportDatabase(path, db => prepareLatexAccountWriterState(db).observe());
  if (value.status === 'unmanaged' && lstatSync(path + '.writer-lease', { throwIfNoEntry: false })) {
    return { status: 'held', reason: 'writer-state-missing' };
  }
  return value;
}

function hasWriterState(path) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1n) throw writerError('account-writer-path-invalid');
  if (!stat.size) return false;
  return readLatexAccountReportDatabase(path, db =>
    Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE tbl_name IN ('latex_account_writer_state', 'latex_account_disposition_origin')").get())).value;
}

export function requireLatexAccountWriter(database, lease) {
  const path = canonicalPath(database);
  if (lease !== undefined) {
    const record = requireCurrentLock(lease, path);
    if (!record.databaseStat) throw writerError('account-writer-lease-required');
    return path;
  }
  if (path && (lstatSync(path + '.writer-lease', { throwIfNoEntry: false }) || hasWriterState(path))) {
    throw writerError('account-writer-lease-required');
  }
  return path;
}

export function privateRecoveryWriterScope(lease) {
  const record = leases.get(lease);
  if (!record?.privateRecovery) return null;
  requireCurrentLock(lease, record.path);
  return record.privateRecovery;
}

export function publicFontRecoveryWriterScope(lease) {
  const record = leases.get(lease);
  if (!record?.publicFontRecovery) return null;
  requireCurrentLock(lease, record.path);
  return record.publicFontRecovery;
}

export function openLatexAccountWriterDatabase(database, lease) {
  const path = requireLatexAccountWriter(database, lease);
  const db = new DatabaseSync(path ?? database);
  leases.get(lease)?.connections.add(db);
  return db;
}

export function closeLatexAccountWriterDatabase(db, lease) {
  db.close();
  leases.get(lease)?.connections.delete(db);
}

export function requireAccountDispositionMaintenance(database, lease) {
  const record = requireCurrentLock(lease, canonicalPath(database));
  if (!record.dispositionMaintenance || record.connections.size) throw writerError('account-disposition-held');
}

export function requireUnmanagedLatexMaintenance(db) {
  const main = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main');
  requireLatexAccountWriter(main?.file);
}

export function requireUnreservedLatexRestorePath(database) {
  const path = canonicalPath(database);
  if (path && lstatSync(path + '.writer-lease', { throwIfNoEntry: false })) {
    throw writerError('account-writer-lease-required');
  }
}

// Inspect a stopped writer under the same kernel lease without opening an
// epoch or creating a file. Every read verifies the persisted file binding.
export async function withStoppedManagedLatexWriter(database, run) {
  const lease = acquire(database, { existing: true });
  const record = leases.get(lease);
  try {
    const pinnedLedger = lockLedger(record);
    if (!pinnedLedger) throw writerError('account-writer-state-held', 'writer-lock-ledger-missing');
    function read(inspect) {
      requireCurrentLock(lease, record.path);
      return readLatexAccountReportDatabase(record.path, db => {
        const writer = prepareLatexAccountWriterState(db).observe();
        if (writer.ledgerId !== pinnedLedger) throw writerError('account-writer-state-held', 'writer-lock-ledger-mismatch');
        return inspect(db, writer);
      }).value;
    }
    return await run(read);
  } catch (error) {
    // A recovery process with a live target handle must retain its source
    // lease as well. The kernel releases both when the process exits.
    if (error?.code === 'account-writer-close-unconfirmed') record.recoveryCloseUnconfirmed = true;
    throw error;
  } finally {
    if (!record.recoveryCloseUnconfirmed) closeWriterLease(lease);
  }
}

function normalizeLifecycleRecoveryPolicy(policy, at) {
  if (policy === undefined) return undefined;
  if (!policy || Object.keys(policy).some(key => !['accountIds', 'enforce', 'recoveryDays'].includes(key)) ||
      policy.enforce !== true || !Array.isArray(policy.accountIds) || !policy.accountIds.length || policy.accountIds.length > 128 ||
      !policy.accountIds.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(id)) ||
      new Set(policy.accountIds).size !== policy.accountIds.length) {
    throw writerError('account-recovery-quota-policy-mismatch');
  }
  const accountIds = Object.freeze([...policy.accountIds].sort());
  const recoveryDays = policy.recoveryDays === undefined ? defaultRecoveryDays : policy.recoveryDays;
  try { projectQuotaPhase({ temporaryCycle: { temporarySince: at, recoveryDays } }, at); }
  catch { throw writerError('account-recovery-quota-policy-mismatch'); }
  const sha256 = createHash('sha256').update(JSON.stringify(['fellowera-inline-lifecycle-rehearsal-v1',
    accountIds, recoveryDays, temporaryDays, keptProjectBytes, accountQuotaBytes])).digest('hex');
  return Object.freeze({ accountIds, recoveryDays, sha256 });
}

export function requireRecoveryWriterQuotaPolicy(lease, policy) {
  const record = leases.get(lease);
  if (!record?.quotaRecovery) return;
  requireCurrentLock(lease, record.path);
  const verified = record.quotaRecovery.readOnly ? policy === undefined :
    normalizeLifecycleRecoveryPolicy(policy, record.quotaRecovery.captureThrough)?.sha256 === record.quotaRecovery.sha256;
  if (!verified) {
    throw writerError('account-recovery-quota-policy-mismatch');
  }
}

// Preserve the source capture as a time floor without shortening any saved cycle.
export function recoveryQuotaClock(lease, now) {
  const floor = leases.get(lease)?.quotaRecovery?.captureThrough;
  return floor === undefined ? now : () => Math.max(floor, now());
}

export function recoveryComparisonClock(lease, now) {
  const record = leases.get(lease);
  if (record?.comparisonObservedAt === undefined) return now;
  return () => {
    record.comparisonObservedAt = Math.max(record.comparisonObservedAt, now());
    return record.comparisonObservedAt;
  };
}

function requireVerifiedQuotaRoots(db, inline, { accountIds, recoveryDays, captureThrough, readOnly, ordinaryPrivateDebt,
  detachedPrivateStages, creditedStagePolicy }, hasTracking, prepareCredit) {
  const credit = prepareCredit?.(db, captureThrough, accountIds, creditedStagePolicy);
  // Only this transaction's proof reader uses the archived provider namespace.
  const objects = prepareLatexQuotaObjects(db, { now: () => captureThrough, ...(credit && {
    retirementReceiptNamespace: creditedStagePolicy.sourceNamespaceSha256, stageBalance: credit.stageBalance,
  }) });
  const lifecycle = prepareLatexProjectLifecycle(db, { ownerEnabled: id => accountIds.includes(id), recoveryDays });
  const combined = ordinaryPrivateDebt && detachedPrivateStages && prepareCombinedPrivateRecoveryDebt(db, captureThrough, accountIds);
  const verifyDebt = ordinaryPrivateDebt &&
    (credit?.verify ?? combined?.verify ?? prepareOrdinaryPrivateRecoveryDebt(db, captureThrough));
  const stages = credit ?? (detachedPrivateStages && !combined ? prepareDetachedPrivateRecoveryStages(db, captureThrough, accountIds) : undefined);
  if (readOnly && !verifyDebt && hasTracking) {
    const unmatched = db.prepare(`SELECT tracked.object_id AS id FROM main.latex_private_asset_write_tracking AS tracked
      LEFT JOIN main.latex_private_assets AS asset ON asset.id = tracked.object_id AND asset.bytes = tracked.bytes
      AND asset.sha256 = tracked.sha256 AND asset.r2_version IS NOT NULL AND asset.etag IS NOT NULL
      WHERE asset.id IS NULL`);
    for (const { id } of unmatched.iterate()) {
      if (!stages || !stages.hasTrackedPart(id)) throw writerError('account-recovery-copy-held', 'requires-original-storage-policy');
    }
  }
  const debtHash = ordinaryPrivateDebt && createHash('sha256').update(JSON.stringify(['fellowera-ordinary-private-recovery-debt-v1', captureThrough]));
  for (const ownerId of accountIds) {
    const privateUsage = objects.read(ownerId);
    const ordinaryBytes = privateUsage.unrootedBytes + privateUsage.pendingReleaseBytes;
    const stagedBytes = privateUsage.detachedPendingBytes + privateUsage.detachedExpiredBytes;
    if (privateUsage.releaseCoverage !== 'complete' || (!verifyDebt && ordinaryBytes !== 0) ||
        (!detachedPrivateStages && !credit && stagedBytes !== 0) || (!readOnly && privateUsage.totalBytes !== 0)) {
      throw writerError('account-recovery-copy-held', 'requires-original-storage-policy');
    }
    const account = combineLatexQuotaUsage(inline.read(ownerId), privateUsage);
    if (!lifecycle.verifyRecoveredInventory(ownerId, lifecycleInventory(account), captureThrough)) {
      throw writerError('account-recovery-copy-held', 'unverified-lifecycle-heads');
    }
    if (verifyDebt) {
      verifyDebt(ownerId, privateUsage);
      debtHash.update(JSON.stringify([ownerId, account.ledgerDigest, account.totalBytes,
        privateUsage.unrootedBytes, privateUsage.pendingReleaseBytes]));
    } else stages?.verify(ownerId, privateUsage);
  }
  return { objects, privateDebtSha256: debtHash ? debtHash.digest('hex') : undefined,
    privateStageDebtSha256: combined ? combined.stageSha256 : stages && !credit ? stages.sha256 : undefined,
    privateStageCreditSha256: credit?.sha256 };
}

function requireRecoveryInventory(db, retainedReads, quotaRecovery, selectedPublicFont, prepareCredit) {
  const state = prepareLatexAccountWriterState(db).observe();
  if (state.status !== 'held' || state.reason !== 'writer-file-mismatch') {
    throw writerError('account-recovery-copy-held', 'expected-detached-ledger');
  }
  const schema = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?");
  const ownerTable = 'latex_project_lifecycle_owners';
  const owners = schema.get(ownerTable) ? db.prepare('SELECT owner_id AS id FROM main.' + ownerTable +
    ' ORDER BY owner_id COLLATE BINARY LIMIT 129').all().map(({ id }) => id) : [];
  if (quotaRecovery) {
    if (owners.length !== quotaRecovery.accountIds.length || owners.some((owner, i) => owner !== quotaRecovery.accountIds[i])) {
      throw writerError('account-recovery-quota-policy-mismatch', 'enrolled-owners-changed');
    }
  } else if (owners.length) {
    throw writerError('account-recovery-copy-held', 'requires-original-storage-policy');
  }
  const credit = quotaRecovery?.creditedStagePolicy;
  const unsupportedPolicy = credit ? [] : ['latex_private_stage_balance_scope'];
  if (!retainedReads) unsupportedPolicy.push('latex_private_assets', 'latex_working_draft_asset_refs');
  if (!retainedReads || quotaRecovery) unsupportedPolicy.push('latex_private_creation_projects');
  const stages = quotaRecovery?.detachedPrivateStages || credit;
  if (!stages && (!retainedReads || quotaRecovery)) unsupportedPolicy.push('latex_private_creation_stages');
  if (quotaRecovery) {
    if (!retainedReads) unsupportedPolicy.push('latex_private_asset_snapshot_refs', 'latex_private_asset_write_tracking');
    if (quotaRecovery.ordinaryPrivateDebt) unsupportedPolicy.push('latex_private_upload_closures');
    else unsupportedPolicy.push('latex_private_asset_retirements');
    unsupportedPolicy.push('latex_private_asset_write_attempts',
      'latex_private_asset_retirement_receipts', 'latex_private_asset_retirement_preparations',
      'latex_private_upload_release_claims', 'latex_private_upload_release_receipts');
    if (!credit) unsupportedPolicy.push('latex_private_creation_release_claims', 'latex_private_creation_release_receipts');
  }
  for (const table of unsupportedPolicy) {
    if (schema.get(table) && db.prepare('SELECT 1 FROM main.' + table + ' LIMIT 1').get()) {
      throw writerError('account-recovery-copy-held', 'requires-original-storage-policy');
    }
  }
  if ((retainedReads || selectedPublicFont) && !quotaRecovery) return;
  const inline = quotaRecovery && prepareLatexQuotaInline(db);
  const quotas = inline && requireVerifiedQuotaRoots(db, inline, quotaRecovery,
    Boolean(schema.get('latex_private_asset_write_tracking')), prepareCredit);
  const snapshotFormat = db.prepare("SELECT 1 FROM pragma_table_info('latex_snapshots','main') WHERE name = 'format'").get();
  const snapshotRows = db.prepare("SELECT " + (snapshotFormat ? "s.format = 'yjs-v1'" : "0") + " AS supported," +
    ' s.id, s.project_id, p.owner_id, CASE WHEN length(s.payload) BETWEEN 1 AND ? THEN s.payload END AS project' +
    ' FROM main.latex_snapshots AS s LEFT JOIN main.latex_projects AS p ON p.id = s.project_id WHERE s.payload IS NOT NULL');
  const sources = [['snapshot', snapshotRows]];
  if (schema.get('latex_working_drafts')) {
    sources.push(['working', db.prepare('SELECT 1 AS supported, w.project_id AS id, w.project_id, p.owner_id,' +
      ' CASE WHEN length(w.payload) BETWEEN 1 AND ? THEN w.payload END AS project' +
      ' FROM main.latex_working_drafts AS w LEFT JOIN main.latex_projects AS p ON p.id = w.project_id')]);
  }
  const enrolled = new Set(owners);
  for (const [kind, records] of sources) {
    for (const { supported, id, project_id: projectId, owner_id: owner, project } of records.iterate(maxRoomUpdateBytes)) {
      // A mixed receiver stays read-only and authenticates the quota of the enrolled owners.
      if (retainedReads && !enrolled.has(owner)) continue;
      const inspect = inline && enrolled.has(owner) ? (doc, source) => {
        if (selectedPublicFont) {
          const fontHold = archivedPublicFontHold(doc, source);
          if (fontHold) return fontHold;
        }
        const footprint = latexQuotaSourceFootprint(doc, project);
        if (!inline.matchesRetainedFootprint(kind, id, footprint)) return 'unverified-quota-footprint';
        if (retainedReads && !quotas.objects.matchesRetainedFootprint(kind, projectId, id, privateProjectAssets(source))) {
          return 'unverified-private-quota-footprint';
        }
        return null;
      } : undefined;
      const unsupported = supported && project ? inlineArchivedSourceHold(project, inspect,
        { allowPrivate: retainedReads, allowPublicFont: Boolean(selectedPublicFont) }) : 'retained-sources-unsupported';
      if (unsupported) throw writerError('account-recovery-copy-held', unsupported);
    }
  }
  return quotas;
}

// A rehearsal writer has its own durable lineage but cannot start under the
// ordinary account launcher. The imported writer state remains intact.
export async function runWithIsolatedLatexRecoveryWriter(verified, run,
  { privateAssetRecovery, quotaUsagePilot, publicFontRecovery, ordinaryPrivateDebt = false, detachedPrivateStages = false,
    creditedStagePolicy, dispositionLedger } = {}) {
  if (typeof run !== 'function') throw new TypeError('Recovery writer requires an isolated action.');
  const { takeManagedRecoveryRehearsal } = await import('./latex-account-backup.mjs');
  const authority = takeManagedRecoveryRehearsal(verified);
  if (!authority) throw writerError('account-recovery-proof-required');
  return authority.track(async () => {
    const database = authority.target.location;
    const quotaPolicy = normalizeLifecycleRecoveryPolicy(quotaUsagePilot, authority.captureThrough);
    const credited = creditedStagePolicy !== undefined;
    if (typeof ordinaryPrivateDebt !== 'boolean' || typeof detachedPrivateStages !== 'boolean' ||
        ((ordinaryPrivateDebt || detachedPrivateStages || credited) && (!quotaPolicy || privateAssetRecovery === undefined)) ||
        (credited && (detachedPrivateStages || publicFontRecovery !== undefined))) {
      throw writerError('account-recovery-copy-held', 'requires-original-storage-policy');
    }
    const selectedPublicFont = publicFontRecovery !== undefined && normalizePublicFontRecovery(publicFontRecovery);
    if (selectedPublicFont && (privateAssetRecovery !== undefined) !== Boolean(quotaPolicy)) {
      throw writerError('account-recovery-copy-held', 'requires-original-storage-policy');
    }
    const retainComparisons = (privateAssetRecovery === undefined && !selectedPublicFont) || Boolean(quotaPolicy);
    if (retainComparisons && authority.comparisonProtection.hold) {
      throw writerError('account-recovery-copy-held', authority.comparisonProtection.hold);
    }
    let privateScope, privateBinding;
    if (privateAssetRecovery !== undefined) {
      const { verifiedPrivateRecoveryBinding } = await import('./latex-account-private-recovery-map.mjs');
      privateBinding = verifiedPrivateRecoveryBinding(privateAssetRecovery, database, verified);
      if (!privateBinding) throw writerError('account-private-recovery-proof-required');
      if (quotaPolicy && (privateBinding.completeSnapshots !== true ||
          privateBinding.records.some(({ ownerId }) => !quotaPolicy.accountIds.includes(ownerId)))) {
        throw writerError('account-recovery-copy-held', 'requires-complete-enrolled-private-map');
      }
      if (selectedPublicFont && !matchesPublicFontRecoverySlot(selectedPublicFont, privateBinding.records)) {
        throw writerError('account-recovery-copy-held', 'public-font-private-selection-mismatch');
      }
      privateScope = Object.freeze({ proof: verified, binding: privateAssetRecovery, bindingSha256: privateBinding.bindingSha256 });
    }
    const quotaRecovery = quotaPolicy && Object.freeze({ ...quotaPolicy, captureThrough: authority.captureThrough,
      readOnly: Boolean(privateScope), ordinaryPrivateDebt, detachedPrivateStages,
      ...(credited && { creditedStagePolicy: Object.freeze({ ...creditedStagePolicy, targetNamespaceSha256: privateBinding.targetNamespaceSha256 }) }) });
    const creditModule = credited ? await import('./latex-account-private-recovery-stage-credit.mjs') : undefined;
    const prepareCredit = ordinaryPrivateDebt ? creditModule?.prepareCreditedPrivateRecoveryDebt :
      creditModule?.prepareCreditedPrivateRecoveryStage;
    requireUnreservedLatexRestorePath(database);
    const lease = acquire(database);
    const record = leases.get(lease);
    let db;
    let fontScope;
    try {
      record.databaseStat = statSync(database, { bigint: true });
      if (!sameFile(record.databaseStat, authority.target)) {
        throw writerError('account-recovery-copy-held', 'target-file-changed');
      }
      await authority.confirm();
      requireCurrentLock(lease, database);
      db = new DatabaseSync(database, { timeout: 5_000 });
      db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF;');
      record.dispositions = admitAccountDispositions(db, dispositionLedger);
      const lineage = { id: randomUUID(), sourceLedgerId: authority.sourceLedgerId,
        sourceEpoch: authority.sourceEpoch, sourceInterruptedEpoch: authority.sourceInterruptedEpoch,
        archiveSha256: authority.archiveSha256, databaseSha256: authority.databaseSha256,
        ...(privateScope && { privateBindingSha256: privateScope.bindingSha256 }),
        ...(quotaRecovery && { quotaPolicySha256: quotaRecovery.sha256 }) };
      inTransaction(db, true, () => {
        const coverage = readLatexAccountDatabaseCoverage(db);
        if (coverage.databaseSha256 !== authority.recoveredCoverageSha256) {
          throw writerError('account-recovery-copy-held', 'target-state-changed');
        }
        const { privateDebtSha256, privateStageDebtSha256, privateStageCreditSha256 } =
          requireRecoveryInventory(db, Boolean(privateScope), quotaRecovery, selectedPublicFont, prepareCredit) || {};
        if (privateDebtSha256) lineage.privateDebtSha256 = privateDebtSha256;
        if (privateStageDebtSha256) lineage.privateStageDebtSha256 = privateStageDebtSha256;
        if (privateStageCreditSha256) lineage.privateStageCreditSha256 = privateStageCreditSha256;
        if (selectedPublicFont) {
          fontScope = verifyPublicFontRecovery(db, selectedPublicFont, authority.archiveSha256, privateBinding);
          lineage.publicFontBindingSha256 = fontScope.bindingSha256;
        }
        const comparisonPinsSha256 = retainComparisons ? installArchivedComparisonProtection(db, authority.comparisonProtection.pins) : undefined;
        if (comparisonPinsSha256) lineage.comparisonPinsSha256 = comparisonPinsSha256;
        db.exec(`CREATE TABLE main.latex_account_isolated_recovery_lineage (
          singleton INTEGER PRIMARY KEY CHECK(singleton=1),
          id TEXT NOT NULL, source_ledger_id TEXT NOT NULL, source_epoch INTEGER NOT NULL, source_interrupted_epoch INTEGER NOT NULL,
          archive_sha256 TEXT NOT NULL, database_sha256 TEXT NOT NULL, private_binding_sha256 TEXT, quota_policy_sha256 TEXT,
          started_at INTEGER NOT NULL, closed_at INTEGER, comparison_pins_sha256 TEXT, public_font_binding_sha256 TEXT,
          private_debt_sha256 TEXT, private_stage_debt_sha256 TEXT, private_stage_credit_sha256 TEXT
        ) STRICT`);
        db.prepare('INSERT INTO main.latex_account_isolated_recovery_lineage VALUES (1,?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?)').run(
          lineage.id, lineage.sourceLedgerId, lineage.sourceEpoch, lineage.sourceInterruptedEpoch,
          lineage.archiveSha256, lineage.databaseSha256, lineage.privateBindingSha256 ?? null, lineage.quotaPolicySha256 ?? null,
          Date.now(), comparisonPinsSha256 ?? null, fontScope?.bindingSha256 ?? null, privateDebtSha256 ?? null,
          privateStageDebtSha256 ?? null, privateStageCreditSha256 ?? null);
      });
      const checkpoint = db.prepare('PRAGMA wal_checkpoint(FULL)').get();
      if (checkpoint.busy || checkpoint.log !== checkpoint.checkpointed) {
        throw writerError('account-recovery-copy-held', 'recovery-checkpoint-incomplete');
      }
      sealLockLedger(record, lineage.id);
      record.privateRecovery = privateScope;
      record.publicFontRecovery = fontScope;
      record.quotaRecovery = quotaRecovery;
      if (lineage.comparisonPinsSha256) record.comparisonObservedAt = authority.captureThrough;
      const result = await run(database, lease);
      if (record.connections.size) throw writerError('account-writer-shutdown-held', 'writer-connections-open');
      requireCurrentLock(lease, database);
      inTransaction(db, true, () =>
        db.prepare('UPDATE main.latex_account_isolated_recovery_lineage SET closed_at = ? WHERE singleton = 1').run(Date.now()));
      return { lineage, result };
    } finally {
      closeWriterLease(lease, db);
    }
  });
}

// Hold the OS lease through every writable connection and begin the durable
// epoch before opening the service. A crash never calls finish.
export async function runWithLatexAccountWriter(database, run, { dispositionLedger } = {}) {
  const lease = acquire(database);
  const record = leases.get(lease);
  let db;
  try {
    const previous = statSync(record.path, { bigint: true, throwIfNoEntry: false });
    if (previous && (!previous.isFile() || previous.nlink !== 1n)) {
      throw writerError('account-writer-lease-unavailable', 'unsafe-database-file');
    }
    db = new DatabaseSync(record.path, { timeout: 5_000 });
    record.databaseStat = statSync(record.path, { bigint: true });
    if (!record.databaseStat.isFile() || record.databaseStat.nlink !== 1n ||
        (previous && !sameFile(previous, record.databaseStat))) {
      throw writerError('account-writer-lease-unavailable', 'database-file-changed');
    }
    const { dev, ino } = record.databaseStat;
    const scope = { databasePath: record.path, device: dev.toString(), inode: ino.toString(),
      lockDevice: record.lockStat.dev.toString(), lockInode: record.lockStat.ino.toString() };
    requireCurrentLock(lease, record.path);
    const state = prepareLatexAccountWriterState(db);
    const observed = inTransaction(db, false, () => state.observe());
    if (observed.status === 'held') throw writerError('account-writer-state-held', observed.reason);
    const pinnedLedger = lockLedger(record);
    if (pinnedLedger !== (observed.ledgerId ?? null)) {
      throw writerError('account-writer-state-held', 'writer-lock-ledger-mismatch');
    }
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    record.dispositions = admitAccountDispositions(db, dispositionLedger);
    const begun = inTransaction(db, true, () => state.begin({ scope }));
    if (begun.status !== 'begun') throw writerError('account-writer-state-held', begun.reason);
    if (!pinnedLedger) {
      const result = db.prepare('PRAGMA wal_checkpoint(FULL)').get();
      if (result.busy || result.log !== result.checkpointed) {
        throw writerError('account-writer-state-held', 'writer-state-checkpoint-incomplete');
      }
      sealLockLedger(record, begun.ledgerId);
    }
    // A resolved action has already closed its writers. A rejection leaves
    // the current epoch open for the next writer to detect.
    record.dispositions?.start(begun);
    record.dispositionMaintenance = Boolean(record.dispositions);
    await run(record.path, lease);
    if (record.connections.size) throw writerError('account-writer-shutdown-held', 'writer-connections-open');
    requireCurrentLock(lease, record.path);
    const finished = inTransaction(db, true, () => state.finish(begun.lease));
    if (finished.status !== 'finished') throw writerError('account-writer-state-held', finished.reason);
    record.dispositions?.finish();
  } finally {
    closeWriterLease(lease, db);
  }
}
