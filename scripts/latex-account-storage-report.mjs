import { realpathSync, statfsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { backupSpacePlan } from './latex-account-recovery-limits.mjs';
import { keptProjectBytes, accountQuotaBytes } from './latex-account-quota-allocation.mjs';
import { prepareLatexQuotaInline } from './latex-account-quota-inline.mjs';
import { prepareLatexQuotaObjects } from './latex-account-quota-objects.mjs';

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function fileStat(path) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  if (stat && !stat.isFile()) fail('storage-report-database-invalid');
  return stat;
}

function fileSizes(path) {
  const database = fileStat(path);
  if (!database) fail('storage-report-database-invalid');
  return {
    database, wal: fileStat(path + '-wal'), sharedMemory: fileStat(path + '-shm'), journal: fileStat(path + '-journal'),
  };
}

function unchangedFile(initial, latest) {
  return initial.dev === latest.dev && initial.ino === latest.ino && initial.size === latest.size &&
    initial.mtimeNs === latest.mtimeNs && initial.ctimeNs === latest.ctimeNs;
}

function fileUsage(stat) {
  if (!stat) return { bytes: 0, allocatedBytes: 0 };
  return { bytes: Number(stat.size), allocatedBytes: stat.blocks === undefined ? null : Number(stat.blocks * 512n) };
}

function availableBytes(path) {
  try {
    const fs = statfsSync(dirname(path), { bigint: true });
    return Number(fs.bavail * fs.bsize);
  } catch (error) {
    if (['ENOSYS', 'ENOTSUP'].includes(error.code)) return null;
    throw error;
  }
}

function accountUsage(db, utcDay) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table'");
  if (!table.get('latex_snapshots') || !table.get('latex_projects')) fail('storage-report-database-invalid');
  const retained = db.prepare(`
    SELECT count(*) AS count, coalesce(sum(byte_length), 0) AS bytes
    FROM latex_snapshots WHERE payload IS NOT NULL
  `).get();
  const zero = { count: 0, bytes: 0 };
  let currentBase = zero;
  let staleBase = zero;
  if (table.get('latex_working_drafts')) {
    const working = db.prepare(`
      SELECT count(*) AS count, coalesce(sum(draft.byte_length), 0) AS bytes,
        count(*) FILTER (WHERE draft.base_snapshot_id IS NOT project.head_snapshot_id) AS staleCount,
        coalesce(sum(draft.byte_length) FILTER (WHERE draft.base_snapshot_id IS NOT project.head_snapshot_id), 0) AS staleBytes
      FROM latex_working_drafts AS draft LEFT JOIN latex_projects AS project ON project.id = draft.project_id
    `).get();
    staleBase = { count: working.staleCount, bytes: working.staleBytes };
    currentBase = { count: working.count - working.staleCount, bytes: working.bytes - working.staleBytes };
  }
  const { count: snapshotReceipts } = db.prepare('SELECT count(*) AS count FROM latex_snapshots WHERE utc_day = ?').get(utcDay);
  const deletedProjectReceipts = table.get('latex_deleted_project_saves') ? db.prepare(`
    SELECT coalesce(sum(used), 0) AS count FROM latex_deleted_project_saves WHERE utc_day = ?
  `).get(utcDay).count : 0;
  return {
    snapshots: { count: retained.count, bytes: retained.bytes },
    workingDrafts: { currentBase, staleBase, total: { count: currentBase.count + staleBase.count, bytes: currentBase.bytes + staleBase.bytes } },
    utcDaySaves: { utcDay, snapshotReceipts, deletedProjectReceipts, total: snapshotReceipts + deletedProjectReceipts },
  };
}

function mcpActivityUsage(db) {
  const lanes = { read: 'latex_mcp_read_activity', write: 'latex_mcp_write_activity', adoption: 'latex_mcp_adoption_activity' };
  const structures = db.prepare(`SELECT name FROM main.sqlite_schema
    WHERE tbl_name = ? AND type IN ('table', 'index') AND rootpage > 0`);
  const { enabled } = db.prepare("SELECT sqlite_compileoption_used('ENABLE_DBSTAT_VTAB') AS enabled").get();
  const pages = enabled && db.prepare("SELECT pgsize AS bytes FROM temp.dbstat('main', 1) WHERE name = ?");
  // Filter dbstat by each B-tree name so this optional report does not walk the manuscript tables.
  return Object.fromEntries(Object.entries(lanes).map(([lane, table]) => {
    const names = structures.all(table);
    if (!names.some(({ name }) => name === table)) return [lane, null];
    const { records } = db.prepare(`SELECT count(*) AS records FROM main.${table}`).get();
    const sqlitePageBytes = pages ? names.reduce((total, { name }) => total + (pages.get(name)?.bytes ?? 0), 0) : null;
    return [lane, { records, sqlitePageBytes }];
  }));
}

function quotaDistribution(db, measuredAt) {
  const columns = db.prepare("SELECT 1 FROM pragma_table_info('latex_projects') WHERE name = 'owner_id'").get();
  if (!columns) return { state: 'owner-schema-unavailable' };
  const savedOwners = db.prepare(`SELECT DISTINCT owner_id FROM latex_projects WHERE head_snapshot_id IS NOT NULL ORDER BY owner_id`);
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table'");
  const inlineTables = ['latex_quota_inline_snapshots', 'latex_quota_inline_snapshot_items',
    'latex_quota_inline_working', 'latex_quota_inline_working_items'];
  const available = inlineTables.every(name => hasTable.get(name)) && hasTable.get('latex_working_drafts');
  const source = available && prepareLatexQuotaInline(db);
  const objects = available && prepareLatexQuotaObjects(db, { now: () => Date.parse(measuredAt) });
  const result = { state: available ? 'measured' : 'inventory-unavailable', savedOwners: 0, verifiedOwners: 0,
    incompleteSourceOwners: 0, incompleteObjectOwners: 0, incompleteReleaseOwners: 0,
    verifiedOwnersByBytes: { upTo50MB: 0, above50Below100MB: 0, exactly100MB: 0, above100MB: 0 },
    verifiedTotalBytes: 0 };
  for (const { owner_id: ownerId } of savedOwners.iterate()) {
    result.savedOwners++;
    if (!available) continue;
    try {
      const inline = source.read(ownerId);
      const privateObjects = objects.read(ownerId);
      if (privateObjects.releaseCoverage !== 'complete') {
        result.incompleteReleaseOwners++;
        continue;
      }
      const bytes = inline.totalBytes + privateObjects.totalBytes;
      if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(result.verifiedTotalBytes + bytes)) fail('storage-report-usage-overflow');
      if (bytes <= keptProjectBytes) result.verifiedOwnersByBytes.upTo50MB++;
      else if (bytes < accountQuotaBytes) result.verifiedOwnersByBytes.above50Below100MB++;
      else if (bytes === accountQuotaBytes) result.verifiedOwnersByBytes.exactly100MB++;
      else result.verifiedOwnersByBytes.above100MB++;
      result.verifiedOwners++;
      result.verifiedTotalBytes += bytes;
    } catch (error) {
      if (error.code === 'quota-source-unavailable') result.incompleteSourceOwners++;
      else if (error.code === 'quota-objects-unavailable') result.incompleteObjectOwners++;
      else throw error;
    }
  }
  return result;
}

// Run the synchronous reader in the same read transaction used for the file observation.
export function readLatexAccountReportDatabase(database, read) {
  if (typeof database !== 'string' || !database) fail('storage-report-input');
  const path = realpathSync(database);
  const files = fileSizes(path);
  const activeWal = Boolean(files.wal && files.sharedMemory);
  // A read-only SQLite connection can create missing WAL sidecars. An immutable connection ignores WAL data.
  // Use it only for a stable file with no sidecars, and reject incomplete journal state.
  if (files.journal || Boolean(files.wal) !== Boolean(files.sharedMemory)) fail('storage-report-journal-unavailable');
  const location = activeWal ? path : pathToFileURL(path).href + '?mode=ro&immutable=1';
  const db = new DatabaseSync(location, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 5000; BEGIN');
    const value = read(db);
    const observed = fileSizes(path);
    if (!activeWal && (observed.wal || observed.sharedMemory || observed.journal || !unchangedFile(files.database, observed.database))) {
      fail('storage-report-database-changed');
    }
    return {
      value, mode: activeWal ? 'wal' : 'standalone',
      files: { database: fileUsage(observed.database), wal: fileUsage(observed.wal), sharedMemory: fileUsage(observed.sharedMemory) },
      filesystemAvailableBytes: availableBytes(path),
    };
  } finally { db.close(); }
}

export function latexAccountStorageReport(database, { now = Date.now, projectQuotaDistribution = false, mcpActivityStorage = false, backupDirectory } = {}) {
  const { value: { measuredAt, ...usageReport }, ...dbReport } = readLatexAccountReportDatabase(database, db => {
    const measuredAt = new Date(now()).toISOString();
    const { page_size: pageSize } = db.prepare('PRAGMA page_size').get();
    const { page_count: pageCount } = db.prepare('PRAGMA page_count').get();
    const { freelist_count: freelistCount } = db.prepare('PRAGMA freelist_count').get();
    const { auto_vacuum: autoVacuum } = db.prepare('PRAGMA auto_vacuum').get();
    const usage = accountUsage(db, measuredAt.slice(0, 10));
    const distribution = projectQuotaDistribution ? quotaDistribution(db, measuredAt) : undefined;
    return {
      measuredAt, sqlite: { pageSize, pageCount, freelistCount, reclaimableBytes: pageSize * freelistCount, autoVacuum },
      ...usage,
      ...(distribution && { projectQuotaDistribution: distribution }),
      ...(mcpActivityStorage && { mcpActivityStorage: mcpActivityUsage(db) }),
    };
  });
  const report = { measuredAt, ...dbReport, ...usageReport };
  if (backupDirectory !== undefined) {
    if (!backupDirectory || !statSync(backupDirectory).isDirectory()) fail('storage-report-input');
    const { pageSize, pageCount } = report.sqlite;
    report.backupSpace = backupSpacePlan(pageSize * pageCount, statfsSync(backupDirectory, { bigint: true }));
  }
  return report;
}

const reportErrors = new Set(['storage-report-input', 'storage-report-database-invalid',
  'storage-report-journal-unavailable', 'storage-report-database-changed', 'storage-report-usage-overflow']);

async function main(args) {
  let values;
  try { ({ values } = parseArgs({ args, options: {
    database: { type: 'string' }, 'backup-directory': { type: 'string' },
    'project-quota-distribution': { type: 'boolean' }, 'mcp-activity-storage': { type: 'boolean' },
    'past-recovery-owner': { type: 'string' }, 'past-recovery-after': { type: 'string' },
    'past-recovery-limit': { type: 'string' }, 'include-recovery-metadata': { type: 'boolean' },
  } })); }
  catch { fail('storage-report-input'); }
  const ownerId = values['past-recovery-owner'];
  const after = values['past-recovery-after'];
  const limit = values['past-recovery-limit'];
  const includeMetadata = values['include-recovery-metadata'];
  if (ownerId !== undefined || after !== undefined || limit !== undefined || includeMetadata) {
    const id = /^[A-Za-z0-9_-]{1,128}$/u;
    if (!ownerId || !id.test(ownerId) || (after !== undefined && !id.test(after)) ||
        (limit !== undefined && (!/^[1-9][0-9]{0,2}$/u.test(limit) || Number(limit) > 100)) ||
        values['backup-directory'] !== undefined || values['project-quota-distribution'] || values['mcp-activity-storage']) fail('storage-report-input');
    const { observePastRecoveryWorklist } = await import('./latex-account-past-recovery-worklist.mjs');
    const report = observePastRecoveryWorklist(values.database, { ownerId, after, limit: limit && Number(limit) });
    if (includeMetadata) {
      console.log(JSON.stringify(report));
    } else {
      const { items, nextAfter, ...summary } = report;
      const counts = {};
      for (const { status } of items) counts[status] = (counts[status] ?? 0) + 1;
      console.log(JSON.stringify({ ...summary, counts, hasMore: nextAfter !== null }));
    }
    return;
  }
  console.log(JSON.stringify(latexAccountStorageReport(values.database, {
    backupDirectory: values['backup-directory'],
    projectQuotaDistribution: values['project-quota-distribution'], mcpActivityStorage: values['mcp-activity-storage'],
  })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).catch(error => {
    console.error(JSON.stringify({ error: reportErrors.has(error.code) ? error.code : 'storage-report-unavailable' }));
    process.exitCode = 1;
  });
}
