import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';

const maxEpoch = Number.MAX_SAFE_INTEGER;
const held = reason => ({ status: 'held', reason });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const digest = /^[a-f0-9]{64}$/u;
const table = 'latex_account_writer_state';
const updateGuard = 'latex_account_writer_state_transition';
const insertGuard = 'latex_account_writer_state_single_ledger';
const deleteGuard = 'latex_account_writer_state_keep_ledger';
const schema = [
  ['table', table, 'CREATE TABLE main.' + table + ' (' +
    'singleton INTEGER PRIMARY KEY CHECK(singleton=1),' +
    'ledger_id TEXT NOT NULL CHECK(length(ledger_id)=36),' +
    'scope_sha256 TEXT NOT NULL CHECK(length(scope_sha256)=64),' +
    'epoch INTEGER NOT NULL CHECK(epoch BETWEEN 1 AND ' + maxEpoch + '),' +
    'active_nonce TEXT CHECK(length(active_nonce)=36),' +
    'interrupted_epoch INTEGER CHECK(interrupted_epoch >= 1 AND interrupted_epoch < epoch)' +
    ') STRICT'],
  ['trigger', updateGuard, 'CREATE TRIGGER main.' + updateGuard + ' BEFORE UPDATE ON ' + table +
    ' WHEN NOT (NEW.singleton IS OLD.singleton AND NEW.ledger_id IS OLD.ledger_id AND NEW.scope_sha256 IS OLD.scope_sha256 AND (' +
    '(NEW.epoch=OLD.epoch+1 AND NEW.active_nonce IS NOT NULL AND NEW.active_nonce IS NOT OLD.active_nonce AND ' +
    'NEW.interrupted_epoch IS (CASE WHEN OLD.active_nonce IS NULL THEN OLD.interrupted_epoch ELSE coalesce(OLD.interrupted_epoch,OLD.epoch) END)) OR ' +
    '(NEW.epoch=OLD.epoch AND OLD.active_nonce IS NOT NULL AND NEW.active_nonce IS NULL AND NEW.interrupted_epoch IS OLD.interrupted_epoch)' +
    ")) BEGIN SELECT RAISE(ABORT,'invalid account writer state transition'); END"],
  ['trigger', insertGuard, 'CREATE TRIGGER main.' + insertGuard + ' BEFORE INSERT ON ' + table +
    ' WHEN EXISTS (SELECT 1 FROM ' + table + ')' +
    " BEGIN SELECT RAISE(ABORT,'account writer ledger already exists'); END"],
  ['trigger', deleteGuard, 'CREATE TRIGGER main.' + deleteGuard + ' BEFORE DELETE ON ' + table +
    " BEGIN SELECT RAISE(ABORT,'account writer ledger cannot be deleted'); END"],
];
const leases = new WeakMap();

function fileIdentity(path) {
  if (typeof path !== 'string' || !path) return null;
  try {
    const databasePath = realpathSync(path);
    const stat = statSync(databasePath, { bigint: true });
    const lock = lstatSync(databasePath + '.writer-lease', { bigint: true, throwIfNoEntry: false });
    if (!stat.isFile() || stat.nlink !== 1n || !lock?.isFile() || lock.nlink !== 1n) return null;
    return { databasePath, device: stat.dev.toString(), inode: stat.ino.toString(),
      lockDevice: lock.dev.toString(), lockInode: lock.ino.toString() };
  } catch { return null; }
}

function mainIdentity(db) {
  const main = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main');
  return fileIdentity(main?.file);
}

function matchesScope(file, scope) {
  return file && scope && file.databasePath === scope.databasePath &&
    file.device === scope.device && file.inode === scope.inode &&
    file.lockDevice === scope.lockDevice && file.lockInode === scope.lockInode;
}

function scopeDigest({ databasePath, device, inode, lockDevice, lockInode }) {
  const identity = ['fellowera-account-writer-scope-v1', databasePath, device, inode, lockDevice, lockInode];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function schemaStatus(db) {
  const lookup = db.prepare('SELECT type,sql,tbl_name AS source FROM main.sqlite_schema WHERE name=?');
  const installed = schema.map(([, name]) => lookup.get(name));
  if (installed.every(entry => !entry)) return 'absent';
  return schema.every(([type, name, statement], index) => {
    const entry = installed[index];
    return entry?.type === type && entry.source === table && entry.sql === statement.replace(' main.' + name, ' ' + name);
  }) ? 'ready' : 'unknown';
}

function validState(row) {
  return row?.singleton === 1 && uuid.test(row.ledgerId ?? '') && digest.test(row.scopeSha256 ?? '') &&
    Number.isSafeInteger(row.epoch) && row.epoch > 0 &&
    (row.activeNonce === null || uuid.test(row.activeNonce ?? '')) &&
    (row.interruptedEpoch === null || Number.isSafeInteger(row.interruptedEpoch) &&
      row.interruptedEpoch > 0 && row.interruptedEpoch < row.epoch);
}

// The caller holds the exclusive external writer lease, commits begin before opening writers,
// and calls finish only after the matching writer has shut down and drained successfully.
export function prepareLatexAccountWriterState(db) {
  function requireTransaction() {
    if (!db.isTransaction) throw new TypeError('Account writer state requires a caller-owned SQLite transaction.');
  }

  function read(file) {
    const installed = schemaStatus(db);
    if (installed === 'absent') return { status: 'unmanaged' };
    if (installed !== 'ready') return held('writer-state-schema-mismatch');
    const row = db.prepare('SELECT singleton,ledger_id AS ledgerId,scope_sha256 AS scopeSha256,epoch,' +
      'active_nonce AS activeNonce,interrupted_epoch AS interruptedEpoch FROM main.' + table + ' LIMIT 2').all();
    if (row.length !== 1 || !validState(row[0])) return held('writer-state-missing-or-invalid');
    if (!file || row[0].scopeSha256 !== scopeDigest(file)) return held('writer-file-mismatch');
    return { status: 'current', row: row[0] };
  }

  return {
    observe() {
      requireTransaction();
      const current = read(mainIdentity(db));
      if (current.status !== 'current') return current;
      const { ledgerId, epoch, activeNonce, interruptedEpoch } = current.row;
      const active = activeNonce !== null;
      return { status: active || interruptedEpoch !== null ? 'dirty' : 'clean', ledgerId, epoch, active, interruptedEpoch };
    },
    begin({ scope } = {}) {
      requireTransaction();
      const file = mainIdentity(db);
      if (!matchesScope(file, scope)) return held('writer-file-mismatch');
      const scopeSha256 = scopeDigest(file);
      const state = read(file);
      if (state.status === 'held') return state;
      const nonce = randomUUID();
      let ledgerId, epoch, interruptedEpoch;
      if (state.status === 'unmanaged') {
        db.exec(schema.map(([, , statement]) => statement).join(';\n'));
        ledgerId = randomUUID();
        epoch = 1;
        interruptedEpoch = null;
        db.prepare('INSERT INTO main.' + table + ' VALUES (1,?,?,1,?,NULL)').run(ledgerId, scopeSha256, nonce);
      } else {
        const current = state.row;
        if (current.epoch === maxEpoch) return held('writer-epoch-exhausted');
        ledgerId = current.ledgerId;
        epoch = current.epoch + 1;
        interruptedEpoch = current.interruptedEpoch ?? (current.activeNonce === null ? null : current.epoch);
        db.prepare('UPDATE main.' + table + ' SET epoch=?,active_nonce=?,interrupted_epoch=? WHERE singleton=1')
          .run(epoch, nonce, interruptedEpoch);
      }
      const lease = Object.freeze({ ledgerId, epoch });
      leases.set(lease, { ledgerId, epoch, nonce, scopeSha256 });
      return { status: 'begun', lease, ledgerId, epoch, interruptedEpoch };
    },
    finish(lease) {
      requireTransaction();
      const expected = leases.get(lease);
      if (!expected) return held('writer-lease-mismatch');
      const file = mainIdentity(db);
      if (!file || scopeDigest(file) !== expected.scopeSha256) return held('writer-file-mismatch');
      const current = read(file);
      if (current.status !== 'current') return held('writer-lease-mismatch');
      const { ledgerId, epoch, activeNonce, interruptedEpoch } = current.row;
      if (ledgerId !== expected.ledgerId || epoch !== expected.epoch || activeNonce !== expected.nonce) {
        return held('writer-lease-mismatch');
      }
      db.prepare('UPDATE main.' + table + ' SET active_nonce=NULL WHERE singleton=1').run();
      return { status: 'finished', ledgerId, epoch, interruptedEpoch };
    },
  };
}
