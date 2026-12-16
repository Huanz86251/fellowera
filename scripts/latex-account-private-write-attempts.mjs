import { randomBytes } from 'node:crypto';
import { privateAssetMaxBytes } from '../src/latex/privateAssetReference.js';

const maxUnresolvedWrites = 4;

export const latexPrivateUploadWriteGuard = `CREATE TRIGGER IF NOT EXISTS latex_private_upload_closed_write
  BEFORE INSERT ON latex_private_asset_write_attempts
  WHEN EXISTS (SELECT 1 FROM latex_private_upload_closures WHERE object_id = NEW.object_id)
  BEGIN
    SELECT RAISE(ABORT, 'private upload reservation closed');
  END;`;

export const latexPrivateWriteAttemptsSchema = `
  CREATE TABLE IF NOT EXISTS latex_private_asset_write_tracking (
    object_id TEXT PRIMARY KEY,
    bytes INTEGER NOT NULL CHECK(bytes BETWEEN 1 AND ${privateAssetMaxBytes}),
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
    registered_at INTEGER NOT NULL CHECK(registered_at >= 0),
    settled_count INTEGER NOT NULL DEFAULT 0 CHECK(settled_count >= 0),
    last_settled_at INTEGER
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_asset_write_attempts (
    receipt TEXT PRIMARY KEY CHECK(length(receipt) = 43),
    object_id TEXT NOT NULL,
    started_at INTEGER NOT NULL CHECK(started_at >= 0)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS latex_private_asset_write_attempts_by_object
    ON latex_private_asset_write_attempts(object_id);
  ${latexPrivateUploadWriteGuard}
`;

export function preparePrivateWriteAttempts(db, { now, transaction }) {
  const register = db.prepare('INSERT INTO latex_private_asset_write_tracking (object_id, bytes, sha256, registered_at) VALUES (?, ?, ?, ?)');
  const tracked = db.prepare('SELECT bytes, sha256 FROM latex_private_asset_write_tracking WHERE object_id = ?');
  const unresolved = db.prepare('SELECT count(*) AS count FROM latex_private_asset_write_attempts WHERE object_id = ?');
  const start = db.prepare('INSERT INTO latex_private_asset_write_attempts VALUES (?, ?, ?)');
  const close = db.prepare('DELETE FROM latex_private_asset_write_attempts WHERE receipt = ? AND object_id = ?');
  const settle = db.prepare(`UPDATE latex_private_asset_write_tracking SET settled_count = settled_count + 1,
    last_settled_at = max(coalesce(last_settled_at, 0), ?) WHERE object_id = ?`);

  function insideReservation() {
    if (!db.isTransaction) throw new Error('Private write tracking requires the upload authorization transaction.');
  }

  function closeAttempt(uploadId, writeReceipt, outcome) {
    const result = close.run(writeReceipt, uploadId);
    if (result.changes && outcome === 'settled') settle.run(now(), uploadId);
  }

  return {
    register(objectId, bytes, sha256) {
      insideReservation();
      register.run(objectId, bytes, sha256, now());
    },
    hasRegistration(objectId, { bytes, sha256 }) {
      const registered = tracked.get(objectId);
      return registered?.bytes === bytes && registered.sha256 === sha256;
    },
    authorize({ action, uploadId, bytes }, object) {
      if (action === 'authorize-upload') return object.r2Version ? object : null;
      insideReservation();
      if (bytes !== object.bytes) return null;
      if (object.r2Version) return object;
      const registered = tracked.get(uploadId);
      if (registered && (registered.bytes !== bytes || registered.sha256 !== object.sha256)) return null;
      if (unresolved.get(uploadId).count >= maxUnresolvedWrites) {
        // A lost settlement may leave complete bytes already on R2. Permit verification, but issue no new write.
        return { ...object, verifyOnly: true };
      }
      const writeReceipt = randomBytes(32).toString('base64url');
      start.run(writeReceipt, uploadId, now());
      return { ...object, writeReceipt };
    },
    settleConfirmed(uploadId, writeReceipt) {
      insideReservation();
      closeAttempt(uploadId, writeReceipt, 'settled');
    },
    finish({ uploadId, writeReceipt, outcome, inputBytes }) {
      return transaction('BEGIN IMMEDIATE', () => {
        if (outcome === 'input-incomplete') {
          const registration = tracked.get(uploadId);
          if (!Number.isSafeInteger(inputBytes) || inputBytes < 0 || !registration || inputBytes >= registration.bytes) return false;
        }
        closeAttempt(uploadId, writeReceipt, outcome);
        return true;
      });
    },
  };
}
