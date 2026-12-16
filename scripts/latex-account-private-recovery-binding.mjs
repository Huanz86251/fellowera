import { realpathSync, statSync } from 'node:fs';

const restored = new WeakMap();

function databaseIdentity(path) {
  const location = realpathSync(path);
  const file = statSync(location, { bigint: true });
  if (!file.isFile()) throw new TypeError('Recovery requires an existing SQLite file.');
  return { location, device: file.dev, inode: file.ino };
}

function sameDatabase(path, { location, device, inode }) {
  const actual = databaseIdentity(path);
  return actual.location === location && actual.device === device && actual.inode === inode;
}

export function registerPrivateRecoveryRestore(receipt) {
  restored.set(receipt, { target: databaseIdentity(receipt.database.path),
    archiveBytes: receipt.archive.bytes, archiveSha256: receipt.archive.sha256 });
  return receipt;
}

export function isMatchingPrivateRecoveryRestore(receipt, database, archive) {
  const entry = restored.get(receipt);
  return Boolean(entry && archive.bytes === entry.archiveBytes && archive.sha256 === entry.archiveSha256 &&
    sameDatabase(database, entry.target));
}
