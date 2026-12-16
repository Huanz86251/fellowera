import assert from 'node:assert/strict';
import { copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  openLatexAccountWriterDatabase, readManagedLatexWriterState, runWithLatexAccountWriter,
} from '../../scripts/latex-account-writer-lease.mjs';
import { prepareLatexAccountWriterState } from '../../scripts/latex-account-writer-state.mjs';

function identity(databasePath) {
  const file = statSync(databasePath, { bigint: true });
  const lock = statSync(databasePath + '.writer-lease', { bigint: true });
  return { databasePath, device: file.dev.toString(), inode: file.ino.toString(),
    lockDevice: lock.dev.toString(), lockInode: lock.ino.toString() };
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'latex-account-writer-state-'));
  const path = join(dir, 'account.sqlite');
  writeFileSync(path + '.writer-lease', '', { mode: 0o600 });
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE latex_fixture (payload TEXT)');
  db.close();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { path, scope: identity(path) };
}

function transaction(db, run, { readonly = false, commit = true } = {}) {
  db.exec(readonly ? 'BEGIN' : 'BEGIN IMMEDIATE');
  try {
    const result = run(prepareLatexAccountWriterState(db));
    db.exec(commit ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function open(path, work, opts = {}) {
  const db = new DatabaseSync(path, opts);
  try { return work(db); }
  finally { db.close(); }
}

const observe = path => open(path, db => transaction(db, state => state.observe(), { readonly: true }), { readOnly: true });
const begin = (path, scope) => open(path, db => transaction(db, state => state.begin({ scope })));
const finish = (path, lease, options) => open(path, db => transaction(db, state => state.finish(lease), options));

test('readonly observation is side-effect-free and a genuine lease can finish after reopening', t => {
  const { path, scope } = fixture(t);
  const initial = readFileSync(path);
  assert.deepEqual(observe(path), { status: 'unmanaged' });
  assert.deepEqual(readFileSync(path), initial);
  const first = begin(path, scope);
  assert.equal(first.status, 'begun');
  const { ledgerId, lease } = first;
  assert.deepEqual(observe(path), { status: 'dirty', ledgerId, epoch: 1, active: true, interruptedEpoch: null });
  assert.deepEqual(finish(path, { ...lease }), { status: 'held', reason: 'writer-lease-mismatch' });
  assert.equal(finish(path, lease, { commit: false }).status, 'finished');
  assert.equal(observe(path).active, true);
  assert.deepEqual(finish(path, lease), { status: 'finished', ledgerId, epoch: 1, interruptedEpoch: null });
  assert.deepEqual(observe(path), { status: 'clean', ledgerId, epoch: 1, active: false, interruptedEpoch: null });
  assert.deepEqual(finish(path, lease), { status: 'held', reason: 'writer-lease-mismatch' });
});

test('restart over a durable active epoch keeps the first interruption sticky after later finishes', t => {
  const { path, scope } = fixture(t);
  // The first connection closes without a finish, as it would after losing the writer process.
  const first = begin(path, scope);
  const second = begin(path, scope);
  assert.equal(second.status, 'begun');
  assert.equal(second.ledgerId, first.ledgerId);
  assert.equal(second.interruptedEpoch, 1);
  assert.equal(observe(path).active, true);
  assert.deepEqual(finish(path, first.lease), { status: 'held', reason: 'writer-lease-mismatch' });
  assert.equal(finish(path, second.lease).interruptedEpoch, 1);
  assert.deepEqual(observe(path), { status: 'dirty', ledgerId: first.ledgerId, epoch: 2, active: false, interruptedEpoch: 1 });
  const third = begin(path, scope);
  assert.equal(third.interruptedEpoch, 1);
  assert.equal(finish(path, third.lease).interruptedEpoch, 1);
  assert.deepEqual(observe(path), { status: 'dirty', ledgerId: first.ledgerId, epoch: 3, active: false, interruptedEpoch: 1 });
  open(path, db => {
    assert.throws(() => db.exec('UPDATE latex_account_writer_state SET interrupted_epoch=NULL'), /invalid account writer state transition/u);
    assert.throws(() => db.exec('DELETE FROM latex_account_writer_state'), /account writer ledger cannot be deleted/u);
    assert.throws(() => db.exec('INSERT OR REPLACE INTO latex_account_writer_state SELECT * FROM latex_account_writer_state'),
      /account writer ledger already exists/u);
  });
});

test('an unmatched scope, a hard link and a byte-identical replacement cannot start a writer', t => {
  const { path, scope } = fixture(t);
  assert.deepEqual(begin(path, { ...scope, inode: '0' }), { status: 'held', reason: 'writer-file-mismatch' });
  assert.deepEqual(observe(path), { status: 'unmanaged' });
  const first = begin(path, scope);
  const alias = path + '.alias';
  linkSync(path, alias);
  try {
    assert.deepEqual(begin(path, scope), { status: 'held', reason: 'writer-file-mismatch' });
    assert.deepEqual(finish(path, first.lease), { status: 'held', reason: 'writer-file-mismatch' });
  } finally { unlinkSync(alias); }
  const old = path + '.old';
  renameSync(path, old);
  copyFileSync(old, path);
  assert.deepEqual(readFileSync(path), readFileSync(old));
  assert.deepEqual(observe(path), { status: 'held', reason: 'writer-file-mismatch' });
  assert.deepEqual(begin(path, identity(path)), { status: 'held', reason: 'writer-file-mismatch' });
});

test('schema installation rolls back and missing guards hold without replacing the ledger', t => {
  const { path, scope } = fixture(t);
  const rolledBack = open(path, db => transaction(db, state => state.begin({ scope }), { commit: false }));
  assert.equal(rolledBack.status, 'begun');
  assert.deepEqual(observe(path), { status: 'unmanaged' });
  const active = begin(path, scope);
  assert.equal(active.epoch, 1);
  assert.notEqual(active.ledgerId, rolledBack.ledgerId);
  open(path, db => db.exec('DROP TRIGGER latex_account_writer_state_keep_ledger'));
  const changed = readFileSync(path);
  assert.deepEqual(observe(path), { status: 'held', reason: 'writer-state-schema-mismatch' });
  assert.deepEqual(begin(path, scope), { status: 'held', reason: 'writer-state-schema-mismatch' });
  assert.deepEqual(readFileSync(path), changed);
});

test('an enrolled writer owns every branded database connection until close', { skip: process.platform !== 'linux' }, async t => {
  const { path } = fixture(t);
  unlinkSync(path + '.writer-lease');

  let escaped;
  await assert.rejects(runWithLatexAccountWriter(path, (database, lease) => {
    escaped = openLatexAccountWriterDatabase(database, lease);
  }), { code: 'account-writer-shutdown-held' });
  assert.throws(() => escaped.prepare('SELECT count(*) FROM latex_fixture'), { code: 'ERR_INVALID_STATE' });
  const interrupted = readManagedLatexWriterState(path);
  assert.equal(interrupted.status, 'dirty');
  assert.equal(interrupted.active, true);
  await runWithLatexAccountWriter(path, () => {});
  const recovered = readManagedLatexWriterState(path);
  assert.equal(recovered.active, false);
  assert.equal(recovered.interruptedEpoch, interrupted.epoch);

  const alias = join(dirname(path), 'hardlink.sqlite');
  linkSync(path, alias);
  assert.throws(() => openLatexAccountWriterDatabase(alias), { code: 'account-writer-path-invalid' });
  await assert.rejects(runWithLatexAccountWriter(alias, () => assert.fail('admitted through a hard link')),
    { code: 'account-writer-path-invalid' });
  assert.equal(existsSync(alias + '.writer-lease'), false);
  unlinkSync(alias);
  assert.throws(() => openLatexAccountWriterDatabase('file:fixture.sqlite'), { code: 'account-writer-path-invalid' });
});

test('a replaced lock file cannot admit a second writer even with a copied ledger ID', { skip: process.platform !== 'linux' }, async t => {
  const { path } = fixture(t);
  const lock = path + '.writer-lease';
  unlinkSync(lock);
  await assert.rejects(runWithLatexAccountWriter(path, async () => {
    renameSync(lock, lock + '.original');
    copyFileSync(lock + '.original', lock);
    await assert.rejects(runWithLatexAccountWriter(path, () => assert.fail('admitted through a replaced lock')),
      { code: 'account-writer-state-held' });
  }), { code: 'account-writer-lease-unavailable' });
  renameSync(lock + '.original', lock);
  const original = readManagedLatexWriterState(path);
  assert.equal(original.active, true);
  assert.equal(original.interruptedEpoch, null);
});
