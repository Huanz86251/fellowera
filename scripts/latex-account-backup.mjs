import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { constants, createReadStream, createWriteStream, lstatSync, realpathSync } from 'node:fs';
import { appendFile, chmod, link, lstat, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createGzip, createGunzip } from 'node:zlib';
import { maxRoomUpdateBytes } from '../src/latex/accountRoomLimits.js';
import { admitAccountDispositions } from './latex-account-dispositions.mjs';
import { readLatexAccountDatabaseCoverage } from './latex-account-database-coverage.mjs';
import { registerPrivateRecoveryRestore } from './latex-account-private-recovery-binding.mjs';
import { requireUnreservedLatexRestorePath, withStoppedManagedLatexWriter } from './latex-account-writer-lease.mjs';
import { readArchivedReviewFrames } from './latex-review-archive-storage.mjs';
import { readArchivedComparisonProtection } from './latex-snapshot-retention.mjs';
import { backupCreationBudget, isRecoveryByteLimit, recoveryByteLimit, recoveryUnpackBudget } from './latex-account-recovery-limits.mjs';

const format = 'fellowera-sqlite-backup-v1';
const magic = Buffer.from(format + '\n');
const nonceBytes = 12;
const tagBytes = 16;
const timesOffset = magic.length + nonceBytes;
const headerBytes = timesOffset + 16;
const archiveReceiptLimit = 256 * 1024;
const openForRead = constants.O_RDONLY | constants.O_NONBLOCK;
const managedRecoveryRehearsals = new WeakMap();
const accessRowsToClear = [
  ['latex_account_revocation_tokens', 'revocationTokens'],
  ['latex_account_sessions', 'sessions'],
  ['latex_account_login_flows', 'loginFlows'],
  ['latex_ai_task_hosts', 'hostGrants'],
  ['latex_ai_project_hosts', 'hostGrants'],
  ['latex_mcp_personal_tokens', 'hostGrants'],
  ['latex_mcp_oauth_intents'],
  ['latex_mcp_oauth_grants', 'hostGrants'],
  ['latex_mcp_oauth_project_replacement_codes'],
  ['latex_mcp_oauth_project_grants', 'hostGrants'],
  ['latex_account_email_challenges', 'loginFlows'],
  ['latex_account_password_challenges', 'loginFlows'],
  ['latex_ai_mcp_client_observations'],
  ['latex_project_share_sessions', 'sessions'],
  ['latex_project_transfers'],
];
const accessLinksToRevoke = [
  ['latex_project_invitations', 'invitations'],
  ['latex_project_share_links', 'shareLinks'],
];

// The remaining account policy and project data must survive the restore unchanged.
const recoveredAccessProjection = {
  revokeLinks: new Set(accessLinksToRevoke.map(([name]) => name)),
  emptyRows: new Set([
    ...accessRowsToClear.map(([name]) => name),
    'latex_account_login_retirements',
    'latex_account_session_emails',
    'latex_account_session_activity',
    'latex_ai_project_host_tasks',
    'latex_mcp_compile_devices',
    'latex_mcp_compile_approvals',
    'latex_mcp_compile_editor_approvals',
    'latex_mcp_trusted_pdf_approvals',
    'latex_mcp_saved_change_reports',
    'latex_mcp_oauth_granted_projects',
    ...['token_projects', 'all_projects', 'discovery', 'project_limits', 'proposal_permissions', 'evidence_permissions',
      'working_draft_permissions', 'evidence_proposal_permissions', 'comment_permissions', 'reply_permissions',
      'comment_create_permissions', 'workspace_permissions', 'history_permissions'].map(name => 'latex_mcp_personal_' + name),
    ...['codes', 'tokens', 'refresh', 'granted_tasks', 'granted_files'].map(name => 'latex_mcp_oauth_' + name),
    ...['codes', 'tokens', 'refresh', 'verifications', 'usage', 'limits', 'exclusions', 'evidence_permissions',
      'evidence_proposal_permissions', 'comment_permissions', 'reply_permissions', 'comment_create_permissions',
      'history_permissions', 'mutation_permissions', 'working_draft_permissions'].map(name => 'latex_mcp_oauth_project_' + name),
  ]),
};

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

async function exists(path) {
  try { await lstat(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function checkTarget(path, database) {
  const names = database ? [path, path + '-wal', path + '-shm', path + '-journal'] : [path];
  for (const name of names) if (await exists(name)) fail('backup-target-exists');
}

async function withPrivateDirectory(parent, run) {
  const directory = await mkdtemp(join(parent, '.fellowera-backup-'));
  try { return await run(directory); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function readKey(path) {
  const file = await open(path, openForRead);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== 32) fail('backup-key-invalid');
    const key = Buffer.alloc(32);
    if ((await file.read(key, 0, key.length, 0)).bytesRead !== key.length) fail('backup-key-invalid');
    return key;
  } finally { await file.close(); }
}

async function readArchiveReceipt(path) {
  const file = await open(resolve(path), openForRead);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > archiveReceiptLimit) fail('backup-archive-receipt-invalid');
    const data = Buffer.alloc(stat.size);
    if ((await file.read(data, 0, data.length, 0)).bytesRead !== data.length) fail('backup-archive-receipt-invalid');
    let receipt;
    try { receipt = JSON.parse(data.toString('utf8')); }
    catch { fail('backup-archive-receipt-invalid'); }
    const { bytes, sha256 } = receipt?.archive ?? {};
    if (receipt?.command !== 'create' || receipt.format !== format || !Number.isSafeInteger(bytes) ||
        bytes <= headerBytes + tagBytes || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(sha256)) {
      fail('backup-archive-receipt-invalid');
    }
    return { bytes, sha256 };
  } finally { await file.close(); }
}

async function syncFile(path) {
  const file = await open(path, 'r');
  try { await file.sync(); } finally { await file.close(); }
}

async function publish(source, target, database = false) {
  await chmod(source, 0o600);
  await syncFile(source);
  await checkTarget(target, database);
  if (database) requireUnreservedLatexRestorePath(target);
  try { await link(source, target); }
  catch (error) { if (error.code === 'EEXIST') fail('backup-target-exists'); throw error; }
  await syncFile(dirname(target));
}

async function fingerprint(path) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const part of createReadStream(path)) {
    bytes += part.byteLength;
    hash.update(part);
  }
  return { bytes, sha256: hash.digest('hex') };
}

export function retainedLatexPayloadsMatch(rows) {
  for (const { payload, byte_length: bytes, digest } of rows) {
    if (!(payload instanceof Uint8Array) || payload.byteLength !== bytes ||
        createHash('sha256').update(payload).digest('hex') !== digest) return false;
  }
  return true;
}

function requireAccountDatabase(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table'");
  for (const name of ['latex_projects', 'latex_project_members', 'latex_snapshots',
    'latex_account_identities', 'latex_account_sessions', 'latex_account_login_flows']) {
    if (!table.get(name)) fail('backup-database-invalid');
  }
  if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    fail('backup-database-invalid');
  }
  // Deleting the head advances the logical revision and exposes the newest
  // remaining payload. Released receipts still reserve their revision numbers.
  const brokenHead = db.prepare(`SELECT 1 FROM latex_projects AS p
    LEFT JOIN latex_snapshots AS s ON s.id = p.head_snapshot_id AND s.project_id = p.id
    WHERE (p.head_snapshot_id IS NULL AND EXISTS (
             SELECT 1 FROM latex_snapshots AS saved WHERE saved.project_id = p.id AND saved.payload IS NOT NULL
           ))
       OR (p.head_snapshot_id IS NOT NULL AND (s.id IS NULL OR s.payload IS NULL))
       OR EXISTS (
             SELECT 1 FROM latex_snapshots AS newer
             WHERE newer.project_id = p.id AND newer.revision > s.revision AND newer.payload IS NOT NULL
           )
       OR EXISTS (
             SELECT 1 FROM latex_snapshots AS receipt WHERE receipt.project_id = p.id AND receipt.revision > p.revision
           )
    LIMIT 1`).get();
  if (brokenHead) fail('backup-database-invalid');
  if (table.get('latex_working_drafts')) {
    const brokenDraft = db.prepare(`SELECT 1 FROM latex_working_drafts AS draft
      LEFT JOIN latex_projects AS p ON p.id = draft.project_id AND p.owner_id = draft.owner_id
      LEFT JOIN latex_snapshots AS s ON s.id = draft.base_snapshot_id AND s.project_id = draft.project_id
      WHERE p.id IS NULL OR s.id IS NULL OR s.format <> 'yjs-v1' LIMIT 1`).get();
    if (brokenDraft) fail('backup-database-invalid');
    if (!retainedLatexPayloadsMatch(db.prepare('SELECT payload, byte_length, digest FROM latex_working_drafts').iterate())) {
      fail('backup-database-invalid');
    }
  }
  const restoredSaves = Boolean(table.get('latex_ai_restored_citation_saves'));
  const restoredCitations = Boolean(table.get('latex_ai_restored_citations'));
  if (restoredSaves !== restoredCitations) fail('backup-database-invalid');
  if (restoredSaves && db.prepare('SELECT 1 FROM latex_ai_restored_citation_saves LIMIT 1').get()) {
    const broken = db.prepare(`SELECT 1 FROM latex_ai_restored_citation_saves AS binding
      JOIN latex_projects AS project ON project.id = binding.project_id
      LEFT JOIN latex_snapshots AS snapshot ON snapshot.project_id = binding.project_id AND snapshot.revision = binding.snapshot_revision
      WHERE snapshot.id IS NOT binding.snapshot_id OR snapshot.digest IS NOT binding.snapshot_digest
        OR snapshot.format IS NOT 'yjs-v1' OR snapshot.byte_length NOT BETWEEN 1 AND ?
        OR binding.logical_revision > project.revision OR EXISTS (
          SELECT 1 FROM latex_snapshots AS physical
          WHERE physical.project_id = binding.project_id AND physical.revision = binding.logical_revision
        ) OR (binding.logical_revision = project.revision AND (project.head_snapshot_id IS NOT binding.snapshot_id
          OR project.history_id IS NOT binding.history_id OR project.history_revision IS NOT project.revision))
        OR (snapshot.payload IS NULL AND EXISTS (
          SELECT 1 FROM latex_ai_restored_citations AS r
          WHERE r.project_id = binding.project_id AND r.logical_revision = binding.logical_revision AND r.grants <> '[]'
        )) LIMIT 1`).get(maxRoomUpdateBytes);
    if (broken) fail('backup-database-invalid');
  }
  if (!retainedLatexPayloadsMatch(db.prepare('SELECT payload, byte_length, digest FROM latex_snapshots WHERE payload IS NOT NULL').iterate())) {
    fail('backup-database-invalid');
  }
  try {
    for (const frame of readArchivedReviewFrames(db)) {
      if (!frame.event) fail('backup-database-invalid');
    }
  } catch { fail('backup-database-invalid'); }
  return table;
}

function checkSnapshot(path, inspect) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema = OFF');
    requireAccountDatabase(db);
    if (inspect) {
      db.exec('PRAGMA query_only = ON; BEGIN');
      const result = inspect(db);
      if (typeof result?.then === 'function') throw new TypeError('Backup database inspection must be synchronous.');
      return result;
    }
  } catch (error) {
    if ([1, 11, 26].includes(error.errcode)) fail('backup-database-invalid');
    throw error;
  } finally { db.close(); }
}

function clearRestoredAccess(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF; PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON;');
    const table = requireAccountDatabase(db);
    db.exec('BEGIN IMMEDIATE');
    const invalidated = { sessions: 0, loginFlows: 0, revocationTokens: 0, hostGrants: 0 };
    // Saved proposals and replies retain their own copy of the client report.
    for (const [name, field] of accessRowsToClear) {
      if (!table.get(name)) continue;
      const changes = Number(db.prepare('DELETE FROM ' + name).run().changes);
      if (field) invalidated[field] += changes;
    }
    for (const [name, field] of accessLinksToRevoke) {
      if (!table.get(name)) continue;
      const changes = Number(db.prepare('UPDATE ' + name + ' SET revoked = 1 WHERE revoked = 0').run().changes);
      if (field === 'invitations' || changes) invalidated[field] = changes;
    }
    db.exec('COMMIT');
    return invalidated;
  } catch (error) {
    if ([1, 11, 26].includes(error.errcode)) fail('backup-database-invalid');
    throw error;
  } finally { db.close(); }
}

function captureOf(header) {
  const from = new Date(Number(header.readBigUInt64BE(timesOffset)));
  const through = new Date(Number(header.readBigUInt64BE(timesOffset + 8)));
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(through.getTime()) || from > through) fail('backup-archive-invalid');
  return { from: from.toISOString(), through: through.toISOString() };
}

export async function createLatexAccountBackup({ database, archive, keyFile }) {
  const target = resolve(archive);
  await checkTarget(target, false);
  const key = await readKey(keyFile);
  try {
    return await withPrivateDirectory(dirname(target), async (directory) => {
      const snapshot = join(directory, 'snapshot.sqlite');
      const encrypted = join(directory, 'archive');
      const source = new DatabaseSync(resolve(database), { readOnly: true });
      let from;
      let through;
      let budget;
      try {
        source.exec('PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF;');
        const { page_size: pageSize } = source.prepare('PRAGMA page_size').get();
        const { page_count: pageCount } = source.prepare('PRAGMA page_count').get();
        budget = await backupCreationBudget(directory, pageSize, pageCount);
        from = Date.now();
        await backup(source, snapshot, { progress: budget.progress });
        through = Math.max(from, Date.now());
      } catch (error) {
        if (error.errcode === 11 || error.errcode === 26) fail('backup-database-invalid');
        throw error;
      } finally { source.close(); }
      const archiveBudget = await budget.archive((await lstat(snapshot)).size, headerBytes + tagBytes);
      checkSnapshot(snapshot);
      const nonce = randomBytes(nonceBytes);
      const header = Buffer.concat([magic, nonce, Buffer.alloc(16)]);
      header.writeBigUInt64BE(BigInt(from), timesOffset);
      header.writeBigUInt64BE(BigInt(through), timesOffset + 8);
      const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: tagBytes });
      cipher.setAAD(header);
      await writeFile(encrypted, header, { flag: 'wx', mode: 0o600 });
      await pipeline(createReadStream(snapshot), createGzip(), cipher, chunks => limitBytes(chunks, archiveBudget),
        createWriteStream(encrypted, { flags: 'a' }));
      await appendFile(encrypted, cipher.getAuthTag());
      const result = await fingerprint(encrypted);
      await publish(encrypted, target);
      return { command: 'create', format, capture: captureOf(header), archive: { path: target, ...result } };
    });
  } catch (error) {
    if (error.code === 'ENOSPC' || error.code === 'EDQUOT' || (error.errcode & 0xff) === 13) fail('backup-create-space-unavailable');
    throw error;
  } finally { key.fill(0); }
}

async function unpackArchive(archive, output, key, expected, budget) {
  const file = await open(archive, openForRead);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size <= headerBytes + tagBytes) fail('backup-archive-invalid');
    const { size } = stat;
    if (expected && size !== expected.bytes) fail('backup-archive-mismatch');
    if (size > recoveryByteLimit('archive')) fail('backup-archive-too-large');
    const header = Buffer.alloc(headerBytes);
    const tag = Buffer.alloc(tagBytes);
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length ||
        !header.subarray(0, magic.length).equals(magic) ||
        (await file.read(tag, 0, tag.length, size - tagBytes)).bytesRead !== tag.length) fail('backup-archive-invalid');

    async function decrypt(...destination) {
      const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(magic.length, timesOffset), { authTagLength: tagBytes });
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      const hash = createHash('sha256').update(header);
      try {
        async function* ciphertext() {
          const end = size - tagBytes;
          for (let offset = headerBytes; offset < end;) {
            const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, end - offset));
            const { bytesRead } = await file.read(chunk, 0, chunk.length, offset);
            if (!bytesRead) fail('backup-archive-invalid');
            offset += bytesRead;
            const bytes = chunk.subarray(0, bytesRead);
            hash.update(bytes);
            yield bytes;
          }
        }
        await pipeline(ciphertext(), decipher, ...destination);
      } catch (error) {
        if (!error.code || ['ERR_OSSL_EVP_BAD_DECRYPT', 'ERR_CRYPTO_INVALID_AUTH_TAG'].includes(error.code)) {
          fail('backup-archive-authentication');
        }
        throw error;
      }
      const sha256 = hash.update(tag).digest('hex');
      if (expected && sha256 !== expected.sha256) fail('backup-archive-mismatch');
      return sha256;
    }

    let sha256;
    try {
      sha256 = await decrypt(createGunzip(), chunks => limitBytes(chunks, budget),
        createWriteStream(output, { flags: 'wx', mode: 0o600 }));
    } catch (error) {
      if (!['Z_DATA_ERROR', 'Z_BUF_ERROR'].includes(error.code)) throw error;
      // A damaged ciphertext can fail decompression before GCM reaches its tag.
      await decrypt(new Writable({ write(_chunk, _encoding, done) { done(); } }));
      fail('backup-archive-invalid');
    }
    return { capture: captureOf(header), archiveProof: { bytes: size, sha256 } };
  } finally { await file.close(); }
}

async function* limitBytes(chunks, { bytes: limit, code }) {
  let bytes = 0;
  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > limit) fail(code);
    yield chunk;
  }
}

async function withUnpackedArchive({ archive, keyFile, archiveReceipt }, parent, run, { expectedArchive, databaseByteLimit } = {}) {
  const input = resolve(archive);
  const expected = expectedArchive ?? (archiveReceipt === undefined ? undefined : await readArchiveReceipt(archiveReceipt));
  const budget = await recoveryUnpackBudget(parent, databaseByteLimit);
  const key = await readKey(keyFile);
  try {
    return await withPrivateDirectory(parent, async directory => {
      const snapshot = join(directory, 'snapshot.sqlite');
      const { capture, archiveProof } = await unpackArchive(input, snapshot, key, expected, budget);
      return await run(snapshot, { format, capture, archive: { path: input, ...archiveProof } });
    });
  } finally { key.fill(0); }
}

export async function verifyLatexAccountBackup(options) {
  return withUnpackedArchive(options, tmpdir(), (snapshot, proof) => {
    checkSnapshot(snapshot);
    return { command: 'verify', ...proof };
  });
}

export async function inspectVerifiedLatexAccountBackup({ archive, keyFile, expectedArchive, databaseByteLimit }, inspect) {
  const { bytes, sha256 } = expectedArchive ?? {};
  if (!Number.isSafeInteger(bytes) || bytes <= headerBytes + tagBytes || typeof sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(sha256) || (databaseByteLimit !== undefined && !isRecoveryByteLimit(databaseByteLimit)) ||
      typeof inspect !== 'function') throw new TypeError('Backup inspection needs an exact archive, database size limit and reader.');
  return withUnpackedArchive({ archive, keyFile }, tmpdir(), (snapshot, proof) => ({
    observation: checkSnapshot(snapshot, db => inspect(db, proof.capture)),
    archive: { bytes: proof.archive.bytes, sha256: proof.archive.sha256 },
  }), { expectedArchive: { bytes, sha256 }, databaseByteLimit });
}

export async function restoreLatexAccountBackup({ database, dispositionLedger, ...options }) {
  const target = resolve(database);
  await checkTarget(target, true);
  requireUnreservedLatexRestorePath(target);
  return withUnpackedArchive(options, dirname(target), async (snapshot, proof) => {
    const invalidated = clearRestoredAccess(snapshot);
    const restored = new DatabaseSync(snapshot, { readOnly: true });
    let dispositions;
    try {
      restored.exec('PRAGMA trusted_schema = OFF');
      dispositions = admitAccountDispositions(restored, dispositionLedger);
    } finally { restored.close(); }
    try {
      const databaseProof = await fingerprint(snapshot);
      await publish(snapshot, target, true);
      return registerPrivateRecoveryRestore({ command: 'restore', ...proof, database: { path: target, ...databaseProof }, invalidated });
    } finally { dispositions?.close(); }
  });
}

function recoveryCoverage(db, projection) {
  const coverage = readLatexAccountDatabaseCoverage(db, projection);
  if (coverage.status !== 'covered') fail('backup-managed-coverage-unavailable');
  return coverage;
}

async function proveManagedRecovery({
  database, archive, keyFile, expectedArchive, restoreDatabase, databaseByteLimit,
}, rehearse) {
  if (![database, archive, keyFile, restoreDatabase].every(input => typeof input === 'string' && input.length > 0) ||
      !Number.isSafeInteger(expectedArchive?.bytes) || expectedArchive.bytes <= headerBytes + tagBytes ||
      !/^[a-f0-9]{64}$/u.test(expectedArchive?.sha256 ?? '') ||
      (databaseByteLimit !== undefined && !isRecoveryByteLimit(databaseByteLimit))) {
    fail('backup-managed-input');
  }
  const target = resolve(restoreDatabase);
  await checkTarget(target, true);
  requireUnreservedLatexRestorePath(target);
  const archivePin = { bytes: expectedArchive.bytes, sha256: expectedArchive.sha256 };
  return withStoppedManagedLatexWriter(database, async read => {
    const source = read((db, writer) => {
      if (!writer.active && writer.interruptedEpoch === null) fail('backup-managed-source-not-interrupted');
      return { writer, coverage: recoveryCoverage(db) };
    });
    function confirmSource() {
      if (read(db => recoveryCoverage(db)).databaseSha256 !== source.coverage.databaseSha256) fail('backup-managed-source-changed');
    }
    let verifiedFile, comparisonProtection;
    const receipt = await withUnpackedArchive({ archive, keyFile }, dirname(target), async (snapshot, proof) => {
      const projected = checkSnapshot(snapshot, db => {
        if (recoveryCoverage(db).databaseSha256 !== source.coverage.databaseSha256) fail('backup-managed-source-mismatch');
        if (rehearse) comparisonProtection = readArchivedComparisonProtection(db, Date.parse(proof.capture.through));
        return recoveryCoverage(db, recoveredAccessProjection);
      });
      const invalidated = clearRestoredAccess(snapshot);
      const recoveredCoverage = checkSnapshot(snapshot, db => recoveryCoverage(db));
      if (recoveredCoverage.databaseSha256 !== projected.databaseSha256) fail('backup-managed-restore-projection-mismatch');

      const databaseProof = await fingerprint(snapshot);
      if (rehearse) verifiedFile = await lstat(snapshot, { bigint: true });
      confirmSource();
      await publish(snapshot, target, true);
      return { command: 'prove-managed-writer-recovery', status: 'verified-held', ...proof, sourceWriter: source.writer,
        sourceCoverage: source.coverage, recoveredCoverage, database: { path: target, ...databaseProof }, invalidated };
    }, { expectedArchive: archivePin, databaseByteLimit });
    if (!rehearse) return receipt;

    // The temporary publication link has been removed before acquiring a writer.
    const { bytes, sha256 } = receipt.database;
    const release = await registerManagedRecoveryRehearsal(receipt, verifiedFile, comparisonProtection, async () => {
      confirmSource();
      const current = await fingerprint(target);
      if (current.bytes !== bytes || current.sha256 !== sha256) fail('backup-managed-recovery-copy-changed');
    });
    let result;
    try { result = await rehearse(receipt); }
    finally { await release(); }
    confirmSource();
    return result;
  });
}

async function registerManagedRecoveryRehearsal(receipt, file, comparisonProtection, confirm) {
  const location = await realpath(receipt.database.path);
  const verified = await lstat(location, { bigint: true });
  if (!verified.isFile() || verified.nlink !== 1n || verified.dev !== file.dev || verified.ino !== file.ino) {
    fail('backup-managed-recovery-copy-changed');
  }
  const { dev, ino } = verified;
  let pending;
  const scope = Object.freeze({
    target: Object.freeze({ location, dev, ino }), confirm,
    archiveSha256: receipt.archive.sha256,
    archiveBytes: receipt.archive.bytes,
    captureThrough: Date.parse(receipt.capture.through),
    comparisonProtection,
    databaseSha256: receipt.database.sha256,
    recoveredCoverageSha256: receipt.recoveredCoverage.databaseSha256,
    sourceLedgerId: receipt.sourceWriter.ledgerId,
    sourceEpoch: receipt.sourceWriter.epoch,
    sourceInterruptedEpoch: receipt.sourceWriter.interruptedEpoch ?? receipt.sourceWriter.epoch,
    track(run) {
      pending = Promise.resolve().then(run);
      // The source guard waits even if the application's callback returns first.
      void pending.catch(() => {});
      return pending;
    },
  });
  managedRecoveryRehearsals.set(receipt, scope);
  return async () => {
    managedRecoveryRehearsals.delete(receipt);
    await pending;
  };
}

export function matchesLiveManagedRecoveryArchive(receipt, database, archive) {
  const scope = managedRecoveryRehearsals.get(receipt);
  if (!scope || scope.archiveSha256 !== archive.sha256 || scope.archiveBytes !== archive.bytes) return false;
  try {
    const location = realpathSync(database);
    const file = lstatSync(location, { bigint: true });
    return location === scope.target.location && file.isFile() && file.nlink === 1n &&
      file.dev === scope.target.dev && file.ino === scope.target.ino;
  } catch { return false; }
}

// The map is private to the live offline verifier. A retained, copied or
// ordinary proof receipt does not have an account-writer capability.
export function takeManagedRecoveryRehearsal(receipt) {
  const scope = managedRecoveryRehearsals.get(receipt);
  managedRecoveryRehearsals.delete(receipt);
  return scope;
}

export function proveManagedLatexWriterRecovery(options) {
  return proveManagedRecovery(options);
}

export function withVerifiedManagedLatexRecoveryCopy(options, rehearse) {
  if (typeof rehearse !== 'function') throw new TypeError('A copy rehearsal requires an isolated exercise.');
  return proveManagedRecovery(options, rehearse);
}

async function main(args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    database: { type: 'string' }, archive: { type: 'string' }, 'key-file': { type: 'string' }, 'archive-receipt': { type: 'string' },
    'source-database': { type: 'string' }, 'database-byte-limit': { type: 'string' },
  } });
  const [command] = positionals;
  const { database, archive, 'key-file': keyFile, 'archive-receipt': archiveReceipt,
    'source-database': sourceDatabase, 'database-byte-limit': byteLimit } = values;
  if (command === 'prove-managed-recovery') {
    if (positionals.length !== 1 || !archiveReceipt || (byteLimit !== undefined && !/^\d+$/u.test(byteLimit))) fail('backup-managed-input');
    const expectedArchive = await readArchiveReceipt(archiveReceipt);
    const result = await proveManagedLatexWriterRecovery({ database: sourceDatabase, archive, keyFile, expectedArchive,
      restoreDatabase: database, databaseByteLimit: byteLimit === undefined ? undefined : Number(byteLimit) });
    console.log(JSON.stringify(result));
    return;
  }
  if (sourceDatabase !== undefined || byteLimit !== undefined) fail('backup-input');
  const run = new Map([['create', createLatexAccountBackup], ['verify', verifyLatexAccountBackup],
    ['restore', restoreLatexAccountBackup]]).get(command);
  if (positionals.length !== 1 || !run || !archive || !keyFile ||
      (command === 'verify' ? database !== undefined : !database) ||
      (command === 'create' && archiveReceipt !== undefined)) fail('backup-input');
  console.log(JSON.stringify(await run({ database, archive, keyFile, archiveReceipt })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    console.error(JSON.stringify({ error: error.code ?? 'backup-operation-failed' }));
    process.exitCode = 1;
  }
}
