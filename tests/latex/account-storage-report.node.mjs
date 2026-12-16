import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { latexMcpReadActivitySchema } from '../../scripts/latex-account-mcp-read-activity.mjs';
import { latexAccountStorageReport } from '../../scripts/latex-account-storage-report.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';

const cli = fileURLToPath(new URL('../../scripts/latex-account-storage-report.mjs', import.meta.url));
const measuredAt = '2026-03-09T00:30:19.000Z';
const now = () => Date.parse(measuredAt);
const utcDay = measuredAt.slice(0, 10);
const previousDay = '2026-03-08';
const project = 'private-rainfall-manuscript';
const other = 'private-inlet-manuscript';
const source = Buffer.from('Synthetic manuscript bytes that must stay private.');

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'latex-account-space-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'private account #1.sqlite');
}

function setup(database, optionalTables) {
  const writer = new DatabaseSync(database);
  writer.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE latex_projects (id TEXT PRIMARY KEY, head_snapshot_id TEXT);
    CREATE TABLE latex_snapshots (
      id TEXT PRIMARY KEY, project_id TEXT, utc_day TEXT, byte_length INTEGER, payload BLOB
    );
  `);
  if (optionalTables) writer.exec(`
    CREATE TABLE latex_working_drafts (project_id TEXT PRIMARY KEY, base_snapshot_id TEXT, byte_length INTEGER, payload BLOB);
    CREATE TABLE latex_deleted_project_saves (owner_id TEXT, utc_day TEXT, used INTEGER);
  `);
  return writer;
}

function addSnapshot(writer, id, projectId, date, payload = source) {
  writer.prepare('INSERT INTO latex_snapshots VALUES (?, ?, ?, ?, ?)').run(id, projectId, date, payload?.length ?? source.length, payload);
}

test('plans backup scratch space on the requested filesystem from live WAL pages without writing', t => {
  const database = fixture(t);
  const writer = setup(database, false);
  try {
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    writer.prepare('INSERT INTO latex_snapshots VALUES (?, ?, ?, ?, zeroblob(?))')
      .run('extra', project, utcDay, 256000, 256000);
    const main = readFileSync(database);
    const wal = readFileSync(database + '-wal');
    const command = [cli, '--database', database, '--backup-directory', dirname(database)];
    const json = execFileSync(process.execPath, command, { encoding: 'utf8' });
    const { sqlite, backupSpace } = JSON.parse(json);
    assert.equal(backupSpace.snapshotBytes, sqlite.pageCount * sqlite.pageSize);
    assert.ok(backupSpace.snapshotBytes > main.byteLength);
    assert.ok(backupSpace.availableBytes > backupSpace.archiveBudgetBytes);
    assert.equal(backupSpace.reserveBytes, Math.ceil(backupSpace.availableBytes / 8));
    assert.equal(backupSpace.status, 'fits-estimate');
    assert.equal(json.includes(dirname(database)), false);
    assert.equal(json.includes(project), false);
    assert.equal(latexAccountStorageReport(database).backupSpace, undefined);
    assert.deepEqual(readFileSync(database), main);
    assert.deepEqual(readFileSync(database + '-wal'), wal);
    assert.equal(spawnSync(process.execPath, [...command, '--past-recovery-owner', 'owner']).status, 1);
  } finally { writer.close(); }
});

test('reads committed SQLite WAL bytes and aggregate usage without checkpointing or disclosing project data', t => {
  const database = fixture(t);
  const writer = setup(database, true);
  try {
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const addProject = writer.prepare('INSERT INTO latex_projects VALUES (?, ?)');
    addProject.run(project, 'newer');
    addProject.run(other, 'another');
    addSnapshot(writer, 'earlier', project, previousDay);
    addSnapshot(writer, 'released', project, utcDay, null);
    addSnapshot(writer, 'newer', project, utcDay);
    addSnapshot(writer, 'another', other, utcDay);
    const draft = writer.prepare('INSERT INTO latex_working_drafts VALUES (?, ?, ?, ?)');
    draft.run(project, 'earlier', 5, Buffer.from('stale'));
    draft.run(other, 'another', 12, Buffer.from('current text'));
    const savedUsage = writer.prepare('INSERT INTO latex_deleted_project_saves VALUES (?, ?, ?)');
    savedUsage.run('private-account', utcDay, 7);
    savedUsage.run('another-private-account', utcDay, 2);
    savedUsage.run('private-account', previousDay, 1);
    const main = readFileSync(database);
    const wal = readFileSync(database + '-wal');
    assert.ok(wal.byteLength > 0);
    const report = latexAccountStorageReport(database, { now });
    assert.equal(report.mode, 'wal');
    assert.equal(report.measuredAt, measuredAt);
    assert.deepEqual(report.snapshots, { count: 3, bytes: 3 * source.length });
    assert.deepEqual(report.workingDrafts, {
      currentBase: { count: 1, bytes: 12 }, staleBase: { count: 1, bytes: 5 }, total: { count: 2, bytes: 17 },
    });
    assert.deepEqual(report.utcDaySaves, { utcDay, snapshotReceipts: 3, deletedProjectReceipts: 9, total: 12 });
    assert.equal(report.files.database.bytes, main.byteLength);
    assert.equal(report.files.wal.bytes, wal.byteLength);
    assert.equal(report.files.sharedMemory.bytes, statSync(database + '-shm').size);
    assert.ok(report.files.database.allocatedBytes === null || report.files.database.allocatedBytes > 0);
    assert.ok(report.filesystemAvailableBytes === null || report.filesystemAvailableBytes > 0);
    assert.equal(report.sqlite.reclaimableBytes, report.sqlite.pageSize * report.sqlite.freelistCount);
    const json = execFileSync(process.execPath, [cli, '--database', database], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(json).snapshots, report.snapshots);
    for (const privateValue of [database, project, other, 'private-account', source.toString()]) {
      assert.equal(json.includes(privateValue), false);
    }
    assert.deepEqual(readFileSync(database), main);
    assert.deepEqual(readFileSync(database + '-wal'), wal);
  } finally { writer.close(); }
});

test('reports free pages in a stopped older WAL database without creating SQLite sidecars', t => {
  const database = fixture(t);
  const writer = setup(database, false);
  try {
    writer.prepare('INSERT INTO latex_projects VALUES (?, ?)').run(project, 'head');
    addSnapshot(writer, 'head', project, utcDay);
    addSnapshot(writer, 'released', project, utcDay, Buffer.alloc(256 * 1024, 43));
    writer.prepare("UPDATE latex_snapshots SET payload = NULL WHERE id = 'released'").run();
  } finally { writer.close(); }
  const main = readFileSync(database);
  const report = latexAccountStorageReport(database, { now });
  assert.equal(report.mode, 'standalone');
  assert.deepEqual(report.snapshots, { count: 1, bytes: source.length });
  assert.deepEqual(report.workingDrafts.total, { count: 0, bytes: 0 });
  assert.deepEqual(report.utcDaySaves, { utcDay, snapshotReceipts: 2, deletedProjectReceipts: 0, total: 2 });
  assert.ok(report.sqlite.freelistCount > 0);
  assert.ok(report.sqlite.pageCount > report.sqlite.freelistCount);
  assert.equal(report.sqlite.reclaimableBytes, report.sqlite.freelistCount * report.sqlite.pageSize);
  assert.equal(report.files.database.bytes, main.length);
  assert.deepEqual(report.files.wal, { bytes: 0, allocatedBytes: 0 });
  assert.equal(Object.hasOwn(report, 'mcpActivityStorage'), false);
  assert.deepEqual(latexAccountStorageReport(database, { now, mcpActivityStorage: true }).mcpActivityStorage,
    { read: null, write: null, adoption: null });
  assert.equal(existsSync(database + '-wal'), false);
  assert.equal(existsSync(database + '-shm'), false);
  assert.deepEqual(readFileSync(database), main);
});

test('an incomplete journal is reported without creating shared memory or reading a stale copy', t => {
  const database = fixture(t);
  const writer = setup(database, true);
  try {
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    writer.prepare('INSERT INTO latex_projects VALUES (?, ?)').run(project, 'head');
    addSnapshot(writer, 'head', project, utcDay);
    const disconnected = database + '.copy';
    copyFileSync(database, disconnected);
    copyFileSync(database + '-wal', disconnected + '-wal');
    const wal = readFileSync(disconnected + '-wal');
    assert.throws(() => latexAccountStorageReport(disconnected, { now }), { code: 'storage-report-journal-unavailable' });
    assert.equal(existsSync(disconnected + '-shm'), false);
    assert.deepEqual(readFileSync(disconnected + '-wal'), wal);
  } finally { writer.close(); }
});

test('CLI failure remains machine-readable and omits the database location', t => {
  const database = fixture(t);
  const result = spawnSync(process.execPath, [cli, '--database', database], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), { error: 'storage-report-unavailable' });
  assert.equal(existsSync(database), false);
});

test('measures each opted-in MCP activity table and its indexes in live WAL and stopped SQLite', t => {
  const database = fixture(t);
  const writer = setup(database, false);
  const projectPath = 'private-activity-source.tex';
  const actorName = 'private-activity-actor';
  const connection = 'u'.repeat(43);
  const reference = 'ABCD-1234-ABCD-1234';
  const actor = JSON.stringify({ id: 'private-member-id', kind: 'ai', role: 'editor', displayName: actorName });
  const reviewer = JSON.stringify({ id: 'private-reviewer-id', role: 'owner', displayName: 'private-reviewer-name' });
  const locations = JSON.stringify(Array.from({ length: 8 }, (_, i) => ({
    path: `${'nested-activity-directory/'.repeat(7)}${projectPath}-${i}.tex`, identity: '42:0', fromLine: 1, toLine: 2,
  })));
  let expected;
  try {
    writer.exec(latexMcpReadActivitySchema);
    writer.exec('CREATE INDEX fixture_extra_path_index ON latex_mcp_read_activity(path); PRAGMA wal_checkpoint(TRUNCATE);');
    const empty = latexAccountStorageReport(database, { now, mcpActivityStorage: true }).mcpActivityStorage;
    assert.deepEqual(Object.values(empty).map(lane => lane.records), [0, 0, 0]);
    writer.prepare('INSERT INTO latex_projects VALUES (?, NULL)').run(project);
    const insertRead = writer.prepare(`INSERT INTO latex_mcp_read_activity
      (id, project_id, connection_id, connection_reference, actor, occurred_ms, status, revision, path, source_identity, from_line, to_line)
      VALUES (?, ?, ?, ?, ?, ?, 'read', 1, ?, '42:0', 1, 2)`);
    const insertWrite = writer.prepare(`INSERT INTO latex_mcp_write_activity
      (id, project_id, snapshot_id, connection_id, connection_reference, actor, occurred_ms, revision, locations)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertAdoption = writer.prepare(`INSERT INTO latex_mcp_adoption_activity
      (id, project_id, snapshot_id, connection_id, connection_reference, actor, confirmed_by, occurred_ms, revision, locations)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, '[]')`);
    for (let i = 0; i < 3; i++) insertRead.run('private-read-' + i, project, connection, reference, actor, now(), projectPath);
    for (let i = 0; i < 12; i++) insertWrite.run('private-write-' + i, project, 'private-write-snapshot-' + i,
      connection, reference, actor, now(), i + 1, locations);
    insertAdoption.run('private-adoption', project, 'private-adopted-snapshot', connection, reference, actor, reviewer, now());
    const module = writer.prepare("SELECT name FROM pragma_module_list WHERE name = 'dbstat'").get();
    const pageBytes = module && writer.prepare('SELECT sum(pgsize) AS bytes FROM dbstat WHERE name = ?');
    const indexList = writer.prepare('SELECT name FROM pragma_index_list(?)');
    const lanes = [['read', 'latex_mcp_read_activity', 3], ['write', 'latex_mcp_write_activity', 12],
      ['adoption', 'latex_mcp_adoption_activity', 1]];
    expected = Object.fromEntries(lanes.map(([lane, table, records]) => {
      const indexes = indexList.all(table).map(({ name }) => name);
      assert.ok(indexes.some(name => name.startsWith('sqlite_autoindex_')));
      const sqlitePageBytes = pageBytes ? [table, ...indexes].reduce((bytes, name) => bytes + pageBytes.get(name).bytes, 0) : null;
      if (pageBytes) assert.ok(sqlitePageBytes > pageBytes.get(table).bytes);
      return [lane, { records, sqlitePageBytes }];
    }));
    if (pageBytes) assert.ok(expected.write.sqlitePageBytes > expected.adoption.sqlitePageBytes);

    const main = readFileSync(database);
    const wal = readFileSync(database + '-wal');
    assert.ok(wal.byteLength > 0);
    const { mcpActivityStorage, ...measured } = latexAccountStorageReport(database, { now, mcpActivityStorage: true });
    assert.equal(measured.mode, 'wal');
    assert.deepEqual(mcpActivityStorage, expected);
    const ordinary = latexAccountStorageReport(database, { now });
    assert.deepEqual({ ...ordinary, filesystemAvailableBytes: null }, { ...measured, filesystemAvailableBytes: null });
    const stdout = execFileSync(process.execPath, [cli, '--database', database, '--mcp-activity-storage'], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(stdout).mcpActivityStorage, expected);
    for (const privateValue of [database, project, projectPath, actorName, connection, reference, 'private-adopted-snapshot']) {
      assert.equal(stdout.includes(privateValue), false);
    }
    assert.deepEqual(readFileSync(database), main);
    assert.deepEqual(readFileSync(database + '-wal'), wal);
  } finally { writer.close(); }

  const main = readFileSync(database);
  const stopped = latexAccountStorageReport(database, { now, mcpActivityStorage: true });
  assert.equal(stopped.mode, 'standalone');
  assert.deepEqual(stopped.mcpActivityStorage, expected);
  assert.equal(existsSync(database + '-wal'), false);
  assert.equal(existsSync(database + '-shm'), false);
  assert.deepEqual(readFileSync(database), main);
});

test('rejects combining MCP activity storage with the past-recovery worklist', t => {
  const database = fixture(t);
  const result = spawnSync(process.execPath, [cli, '--database', database, '--mcp-activity-storage',
    '--past-recovery-owner', 'private-recovery-owner', '--past-recovery-limit', '2', '--include-recovery-metadata'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), { error: 'storage-report-input' });
  assert.equal(existsSync(database), false);
});

test('reports quota size buckets only for owners whose complete ledgers can be verified', t => {
  const database = fixture(t);
  const sessions = openLatexAccountSessions(database, now);
  function login(name) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const verified = { issuer: 'https://accounts.example.invalid', subject: name, displayName: name };
    return sessions.principal(sessions.completeLogin(token, verified, { state })).accountId;
  }
  const owner = login('verified-quota-owner');
  const otherOwner = login('unverified-legacy-owner');
  const store = openLatexCloudStore(database, { now, quotaUsagePilot: { accountIds: [owner] } });
  t.after(() => { store.close(); sessions.close(); });
  for (const [suffix, ownerId] of [['keep', owner], ['no-index', otherOwner]]) {
    store.provisionProject({ projectId: 'sensitive-project-' + suffix, ownerId, members: [], title: 'Do not print this title',
      payload: blankLatexAccountStarter('Do not print this title') });
  }
  const measuredBytes = store.readProjectQuota({ accountId: owner }).totalBytes;
  const report = latexAccountStorageReport(database, { projectQuotaDistribution: true, now });
  assert.deepEqual(report.projectQuotaDistribution, { state: 'measured', savedOwners: 2, verifiedOwners: 1,
    incompleteSourceOwners: 1, incompleteObjectOwners: 0, incompleteReleaseOwners: 0,
    verifiedOwnersByBytes: { upTo50MB: 1, above50Below100MB: 0, exactly100MB: 0, above100MB: 0 },
    verifiedTotalBytes: measuredBytes });
  const stdout = execFileSync(process.execPath, [cli, '--database', database, '--project-quota-distribution'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(stdout).projectQuotaDistribution, report.projectQuotaDistribution);
  for (const value of [owner, otherOwner, database, 'sensitive-project', 'Do not print this title']) {
    assert.equal(stdout.includes(value), false);
  }
});
