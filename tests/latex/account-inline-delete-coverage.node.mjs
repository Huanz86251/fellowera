import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { readInlineDeleteCoverage, verifyInlineDeleteCoverage } from '../../scripts/latex-account-inline-delete-coverage.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';

const projectId = 'fixture-coverage-paper';
const options = { timeout: 8000 };

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'inline-delete-coverage-'));
  const database = join(directory, 'coverage.sqlite');
  const keyFile = join(directory, 'backup.key');
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const sessions = openLatexAccountSessions(database);
  const login = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(login.token, login.state));
  const session = sessions.completeLogin(login.token, {
    issuer: 'https://coverage.fixture.invalid', subject: 'synthetic-owner', displayName: 'Coverage fixture',
  }, { state: login.state });
  const actor = sessions.principal(session);
  assert.ok(actor);
  sessions.close();
  const store = openLatexCloudStore(database);
  try {
    const title = 'Recovery coverage fixture';
    store.provisionProject({ projectId, title, ownerId: actor.accountId, members: [], payload: blankLatexAccountStarter(title) });
  } finally { store.close(); }
  const db = new DatabaseSync(database);
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  db.exec("CREATE TABLE fixture_scoped (name TEXT PRIMARY KEY, note TEXT, attachment BLOB, rank INTEGER, measurement REAL) WITHOUT ROWID; " +
    'CREATE TABLE fixture_rowid (rowid TEXT, note BLOB); ' +
    'CREATE TABLE fixture_events (name TEXT PRIMARY KEY, number INTEGER); ' +
    'CREATE INDEX fixture_scoped_rank ON fixture_scoped(rank); ' +
    'CREATE VIEW fixture_view AS SELECT name FROM fixture_scoped; ' +
    'CREATE TRIGGER fixture_guard BEFORE DELETE ON fixture_scoped BEGIN SELECT RAISE(ABORT,\'fixture kept\'); END; ' +
    'PRAGMA main.application_id=1179346244; PRAGMA main.user_version=4;');
  db.prepare('INSERT INTO fixture_scoped VALUES(?,?,?,?,?)')
    .run('retained', 'only a synthetic note', Uint8Array.of(4, 17, 31, 0), 9_223_372_036_854_775_806n, 0.125);
  db.prepare('INSERT INTO fixture_rowid (_rowid_,rowid,note) VALUES(?,?,?)').run(700, 'implicit-row-id', null);
  db.prepare('INSERT INTO fixture_events VALUES(?,?)').run('protected-state', 5);
  const archive = join(directory, 'coverage.backup');
  const capture = await createLatexAccountBackup({ database, archive, keyFile });
  const verify = (overrides = {}) => verifyInlineDeleteCoverage(db,
    { archive, keyFile, expectedArchive: capture.archive, databaseByteLimit: 8 * 1024 * 1024, ...overrides });
  return { db, database, directory, verify, capture };
}

async function writeWindow(db, check) {
  db.exec('BEGIN IMMEDIATE');
  try { return await check(); }
  finally { if (db.isTransaction) db.exec('ROLLBACK'); }
}

test('authenticated archive covers the complete main schema and rows under the same caller transaction', options, async t => {
  const f = await fixture(t);
  assert.throws(() => readInlineDeleteCoverage(f.db), /caller-owned SQLite transaction/u);
  const before = await readFile(f.database);
  await writeWindow(f.db, async () => {
    const live = readInlineDeleteCoverage(f.db);
    assert.equal(live.status, 'covered');
    assert.match(live.databaseSha256, /^[0-9a-f]{64}$/u);
    assert.ok(live.tables > 3 && live.rows > 3 && live.bytes > 0);
    f.db.exec('CREATE TEMP TABLE latex_projects (name TEXT); CREATE TEMP VIEW fixture_view AS SELECT 0;');
    f.db.exec("ATTACH DATABASE ':memory:' AS fixture_side; CREATE TABLE fixture_side.latex_projects (name TEXT);");
    assert.deepEqual(readInlineDeleteCoverage(f.db), live);
    const proof = await f.verify({ databaseByteLimit: 2 ** 31 });
    assert.deepEqual(proof, { ...live, archiveSha256: f.capture.archive.sha256 });
    assert.equal(f.db.isTransaction, true);
    assert.ok(!JSON.stringify(proof).includes(projectId));
    assert.ok(!JSON.stringify(proof).includes('synthetic note'));
  });
  assert.deepEqual(await readFile(f.database), before);
});

test('coverage refuses changed non-source rows, exact stored bytes and persisted safety hooks', options, async t => {
  const f = await fixture(t);
  const original = f.db.prepare('SELECT head_snapshot_id,revision FROM latex_projects WHERE id=?').get(projectId);
  for (const change of [
    'UPDATE fixture_events SET number=6',
    "UPDATE fixture_scoped SET attachment=X'04111F01'",
    "UPDATE fixture_scoped SET note=CAST(X'80' AS TEXT)",
    'UPDATE fixture_rowid SET _rowid_=701',
    'DROP TRIGGER fixture_guard',
    'PRAGMA main.user_version=5',
  ]) {
    await writeWindow(f.db, async () => {
      f.db.exec(change);
      assert.deepEqual(f.db.prepare('SELECT head_snapshot_id,revision FROM latex_projects WHERE id=?').get(projectId), original);
      assert.deepEqual(await f.verify(), { status: 'held', reason: 'coverage-archive-state-mismatch' });
    });
  }

  await writeWindow(f.db, async () => {
    const pending = f.verify();
    f.db.exec('UPDATE fixture_events SET number=7');
    assert.deepEqual(await pending, { status: 'held', reason: 'coverage-live-state-changed' });
  });
  await writeWindow(f.db, async () => {
    const pending = f.verify();
    f.db.exec('ROLLBACK');
    assert.deepEqual(await pending, { status: 'held', reason: 'coverage-transaction-ended' });
  });
});

test('coverage rejects a wrong authenticated pin, unsupported main virtual tables and a wide schema', options, async t => {
  const f = await fixture(t);
  await writeWindow(f.db, async () => {
    const pin = { ...f.capture.archive, sha256: 'f'.repeat(64) };
    assert.deepEqual(await f.verify({ expectedArchive: pin }), { status: 'held', reason: 'coverage-archive-unverified' });
  });
  await writeWindow(f.db, () => {
    f.db.exec('CREATE VIRTUAL TABLE fixture_unsupported USING fts5(sample)');
    assert.deepEqual(readInlineDeleteCoverage(f.db), { status: 'held', reason: 'coverage-schema-unsupported' });
  });
  await writeWindow(f.db, () => {
    const columns = Array.from({ length: 129 }, (_, index) => 'field' + index + ' TEXT').join(',');
    f.db.exec('CREATE TABLE fixture_too_wide (' + columns + ')');
    assert.deepEqual(readInlineDeleteCoverage(f.db), { status: 'held', reason: 'coverage-schema-unsupported' });
  });
});

test('whole-database coverage enforces explicit operator budgets without changing its receipt', options, async t => {
  const f = await fixture(t);
  const name = 'FELLOWERA_LATEX_RECOVERY_COVERAGE_BYTES';
  const prior = process.env[name];
  t.after(() => { if (prior === undefined) delete process.env[name]; else process.env[name] = prior; });
  await writeWindow(f.db, async () => {
    delete process.env[name];
    const live = readInlineDeleteCoverage(f.db);
    process.env[name] = String(live.bytes - 1);
    assert.deepEqual(await f.verify(), { status: 'held', reason: 'coverage-limit' });
    process.env[name] = String(live.bytes);
    assert.deepEqual(await f.verify(), { ...live, archiveSha256: f.capture.archive.sha256 });
  });
});
