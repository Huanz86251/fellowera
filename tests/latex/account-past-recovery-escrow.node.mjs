import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { createLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { observePastRecoveryWorklist } from '../../scripts/latex-account-past-recovery-worklist.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject, snapshot } from '../../src/latex/project.js';
import { recheckVerifiedPastRecoveryInlineBackup, verifyPastRecoveryInlineBackup } from '../../scripts/latex-account-past-recovery-escrow.mjs';

const day = 86_400_000;
const projectId = 'escrow-manuscript';
const marker = 'isolated-source-canary-5c903c';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const options = { timeout: 8000 };

function inTransaction(db, check) {
  db.exec('BEGIN IMMEDIATE');
  try { return check(); }
  finally { db.exec('ROLLBACK'); }
}

async function fixture(t, { privateHistory = false, cutoffInFuture = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'inline-escrow-witness-'));
  const database = join(dir, 'account.sqlite');
  const keyFile = join(dir, 'escrow.key');
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const since = Date.now() - (cutoffInFuture ? 36 : 38) * day;
  let at = since;
  const now = () => at;
  const sessions = openLatexAccountSessions(database, now);
  function signIn() {
    const login = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(login.token, login.state));
    const token = sessions.completeLogin(login.token, {
      issuer: 'https://escrow-id.fixture.invalid', subject: 'synthetic-owner', displayName: 'Escrow owner',
    }, { state: login.state });
    const actor = sessions.principal(token);
    assert.ok(actor?.accountId);
    return { actor, token };
  }
  let { actor, token } = signIn();
  const privateAssetAuthority = privateHistory ? createPrivateAssetAuthority({
    projectIds: [projectId], controlKey: randomBytes(32), intentKey: randomBytes(32), trackWrites: true,
  }, { now, audience: 'https://account.fixture.invalid' }) : undefined;
  const app = openLatexCloudStore(database, { now, privateAssetAuthority,
    quotaUsagePilot: { accountIds: [actor.accountId], enforce: true } });
  const doc = new Y.Doc();
  const db = new DatabaseSync(database);
  t.after(async () => { db.close(); app.close(); sessions.close(); doc.destroy(); await rm(dir, { recursive: true, force: true }); });
  const title = 'Local verification of escrow';
  putProject(doc, { title, engine: 'pdflatex', main: 'main.tex', files: {
    'main.tex': '\\documentclass{article}\r\n% ' + marker + '\r\n\\begin{document}First proof.\\end{document}\r\n',
    'figures/inline.bin': Uint8Array.of(21, 51, 61, 71),
  } });
  const { receipt: original } = app.provisionProject({ projectId, ownerId: actor.accountId, title, members: [],
    payload: Y.encodeStateAsUpdate(doc) });
  const capture = label => createLatexAccountBackup({ database, archive: join(dir, label + '.archive'), keyFile });
  const old = await capture('valid-but-older-save');
  if (privateHistory) {
    const bytes = Buffer.from('synthetic provider metadata for escrow hold');
    const sha256 = sha(bytes);
    const digest = accountSessionDigest(token);
    const path = 'figures/private-history.bin';
    const { uploadId } = app.privateAssets.reserveUpload(actor, digest, projectId, 1, 'private-reference-for-proof',
      { path, byteLength: bytes.length, sha256, snapshotId: original.snapshotId });
    const decide = operation => app.privateAssets.uploadDecision(actor, digest, { uploadId, ...operation });
    const { intent } = decide({ action: 'authorize-confirm' });
    const object = { key: 'staged/' + uploadId, bytes: bytes.length, sha256, r2Version: 'fixture:metadata-only', etag: sha256.slice(0, 32) };
    assert.deepEqual(decide({ action: 'commit-upload', intent, observed: object }), { ...object, assetId: uploadId });
    const privateRef = { kind: 'private-asset-v1', assetId: uploadId, bytes: bytes.length, sha256 };
    doc.getMap('files').set(path, privateRef);
  }
  at = since + 1000;
  doc.getMap('files').get('main.tex').insert(0, '% Second retained save.\n');
  let head = app.commitSnapshot(actor, { projectId, expectedRevision: 1, operationId: 'second-source-save',
    format: 'yjs-v1', payload: Y.encodeStateAsUpdate(doc), requireHeadCoverage: true });
  if (privateHistory) {
    doc.getMap('files').delete('figures/private-history.bin');
    head = app.commitSnapshot(actor, { projectId, expectedRevision: 2, operationId: 'inline-current-save',
      format: 'yjs-v1', payload: Y.encodeStateAsUpdate(doc), requireHeadCoverage: true });
    assert.ok(!Object.hasOwn(snapshot(doc).files, 'figures/private-history.bin'));
  }
  // Seed the calendar of one existing temporary project. Normal Cloud Store reads own the phase transition.
  assert.equal(db.prepare("UPDATE latex_project_lifecycle_projects SET state = 'temporary', temporary_since = ?, recovery_days = 7 " +
    'WHERE owner_id = ? AND project_id = ?').run(since, actor.accountId, projectId).changes, 1);
  const accepted = app.quotaRoomAccess(projectId);
  assert.equal(accepted, at);
  const savedPayload = Y.encodeStateAsUpdate(doc);
  at = Math.max(Date.now(), since + 38 * day);
  const fresh = signIn().actor;
  assert.equal(fresh.accountId, actor.accountId);
  actor = fresh;
  const quota = app.readProjectQuota(actor);
  assert.equal(quota.releaseCoverage, 'complete');
  const due = quota.projects.find(project => project.id === projectId);
  assert.equal(due.state, 'purge-due');
  assert.equal(due.recoveryUntil, since + 37 * day);
  const candidate = observePastRecoveryWorklist(database, { ownerId: actor.accountId, observedAt: at }).items[0];
  assert.equal(candidate.status, 'due-awaiting-proof');
  assert.equal(candidate.identity.snapshotId, head.snapshotId);
  assert.equal(candidate.identity.snapshotSha256, sha(savedPayload));
  assert.equal(candidate.identity.snapshotBytes, savedPayload.byteLength);
  assert.ok(!JSON.stringify(candidate).includes(marker));
  const readProof = (receipt, changes = {}) => verifyPastRecoveryInlineBackup({
    database, keyFile, identity: candidate.identity, archive: receipt.archive.path,
    expectedArchive: receipt.archive, databaseByteLimit: 8 * 1024 * 1024,
    ...(cutoffInFuture && { now }), ...changes,
  });
  function addDelayedWorkingDraft() {
    doc.getMap('files').get('main.tex').insert(0, '% Accepted before cutoff and still awaiting persistence.\n');
    const payload = Y.encodeStateAsUpdate(doc);
    const base = { headRevision: head.snapshotRevision, snapshotId: head.snapshotId };
    assert.throws(() => app.saveWorkingDraft(actor, projectId, base, undefined, () => payload),
      { code: 'project-recovery-read-only' });
    assert.equal(app.saveWorkingDraft(actor, projectId, base, undefined, () => payload, accepted), sha(payload));
    const work = app.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true });
    assert.equal(work.workingDigest, sha(payload));
    assert.equal(work.snapshotId, head.snapshotId);
  }
  return { db, database, actor, capture, old, candidate, quota, addDelayedWorkingDraft, readProof };
}

test('exact encrypted due-project readback verifies retained inline saves and holds wrong archive, cutoff and late draft', options, async t => {
  const f = await fixture(t);
  const receipt = await f.capture('valid-exact-and-due');
  assert.ok(Date.parse(receipt.capture.from) >= f.candidate.identity.recoveryUntil);
  assert.ok(!Buffer.from(await readFile(receipt.archive.path)).includes(Buffer.from(marker)));
  const before = sha(await readFile(f.database));
  const success = await f.readProof(receipt);
  assert.equal(success.status, 'verified-inline');
  assert.equal(success.snapshots, 2);
  assert.equal(success.archiveBytes, receipt.archive.bytes);
  assert.equal(success.archiveSha256, receipt.archive.sha256);
  assert.match(success.proofSha256, /^[0-9a-f]{64}$/u);
  assert.deepEqual(await f.readProof(receipt), success);
  assert.ok(!JSON.stringify(success).includes(marker));
  assert.ok(!JSON.stringify(success).includes(projectId));
  const old = await f.readProof(f.old);
  assert.deepEqual(old, { status: 'held', reason: 'lifecycle-generation-changed', location: 'archive' });
  assert.deepEqual(success.capture, receipt.capture);
  const wrong = await f.readProof(receipt, { expectedArchive: f.old.archive });
  assert.deepEqual(wrong, { status: 'held', reason: 'backup-archive-mismatch', location: 'archive' });
  const modified = await readFile(receipt.archive.path);
  modified[modified.length - 1] ^= 1;
  const modifiedPath = receipt.archive.path + '.modified';
  await writeFile(modifiedPath, modified, { mode: 0o600 });
  assert.deepEqual(await f.readProof(receipt, { archive: modifiedPath, expectedArchive: {
    bytes: modified.length, sha256: sha(modified),
  } }), { status: 'held', reason: 'backup-archive-authentication', location: 'archive' });
  assert.deepEqual(await f.readProof(receipt, { databaseByteLimit: 1024 }),
    { status: 'held', reason: 'backup-database-too-large', location: 'archive' });
  const rollback = await f.readProof(receipt, { now: () => f.candidate.identity.recoveryUntil - 1 });
  assert.deepEqual(rollback, { status: 'held', reason: 'clock-before-recovery-cutoff', location: 'live' });
  assert.equal(sha(await readFile(f.database)), before);

  let observed = false;
  const concurrent = await f.readProof(receipt, { now: () => {
    if (observed) f.addDelayedWorkingDraft();
    observed = true;
    return Date.now();
  } });
  assert.equal(concurrent.status, 'held');
  assert.equal(concurrent.location, 'live-after-verification');
  const live = observePastRecoveryWorklist(f.database, { ownerId: f.actor.accountId, observedAt: Date.now() }).items[0];
  assert.equal(live.status, 'held');
  assert.ok(live.reasons.includes('working-draft'));
  const delayed = await f.readProof(receipt);
  assert.equal(delayed.status, 'held');
  assert.equal(delayed.location, 'live');
  assert.ok(['lifecycle-generation-changed', 'working-draft'].includes(delayed.reason));
});

test('private provider data present only in retained history remains held during inline escrow readback', options, async t => {
  const f = await fixture(t, { privateHistory: true });
  const current = f.db.prepare('SELECT count(*) AS count FROM latex_private_asset_snapshot_refs WHERE snapshot_id = ?')
    .get(f.candidate.identity.snapshotId).count;
  assert.equal(current, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_asset_snapshot_refs WHERE project_id = ?').get(projectId).count, 1);
  const receipt = await f.capture('private-reference-only-in-retained-history');
  const held = await f.readProof(receipt);
  assert.deepEqual(held, { status: 'held', reason: 'private-provider-proof-needed', location: 'live' });

  // Model an older ledger with incomplete private allocations while leaving all saved bytes intact.
  assert.equal(f.db.prepare('DELETE FROM latex_private_asset_snapshot_refs WHERE project_id = ?').run(projectId).changes, 1);
  assert.equal(f.db.prepare('DELETE FROM latex_private_assets WHERE project_id = ?').run(projectId).changes, 1);
  const incomplete = await f.capture('private-attachment-without-index');
  assert.deepEqual(await f.readProof(incomplete),
    { status: 'held', reason: 'private-provider-proof-needed', location: 'archive' });
});

test('changing the create receipt cannot turn a pre-cutoff authenticated archive into due-project evidence', options, async t => {
  const f = await fixture(t, { cutoffInFuture: true });
  const receipt = await f.capture('captured-before-cutoff');
  assert.ok(Date.parse(receipt.capture.through) < f.candidate.identity.recoveryUntil);
  const forged = { ...receipt, capture: {
    from: new Date(f.candidate.identity.recoveryUntil).toISOString(),
    through: new Date(f.candidate.identity.recoveryUntil).toISOString(),
  } };
  assert.deepEqual(await f.readProof(forged), { status: 'held', reason: 'capture-window-unverified', location: 'archive' });
});

test('inline proof recheck requires the original branded result and a nondecreasing clock in the caller transaction', options, async t => {
  const f = await fixture(t);
  const capture = await f.capture('inline-proof-precommit');
  const issuedAt = Date.now();
  const proof = await f.readProof(capture, { now: () => issuedAt });
  assert.equal(proof.status, 'verified-inline');
  assert.ok(Object.isFrozen(proof) && Object.isFrozen(proof.capture));
  assert.throws(() => recheckVerifiedPastRecoveryInlineBackup(f.db, proof), /caller-owned SQLite transaction/u);
  const before = await readFile(f.database);
  inTransaction(f.db, () => {
    const check = (candidate, observedAt) => recheckVerifiedPastRecoveryInlineBackup(f.db, candidate, { observedAt });
    assert.deepEqual(check(structuredClone(proof), issuedAt), { status: 'held', reason: 'unverified-inline-proof', location: 'precommit' });
    assert.deepEqual(check(proof, issuedAt - 1), { status: 'held', reason: 'verification-clock-moved-backward', location: 'precommit' });
    assert.equal(check(proof, issuedAt), proof);
    assert.equal(check(proof, issuedAt + 2), proof);
    assert.deepEqual(check(proof, issuedAt + 1), { status: 'held', reason: 'verification-clock-moved-backward', location: 'precommit' });
    assert.equal(f.db.isTransaction, true);
  });
  assert.deepEqual(await readFile(f.database), before);
});

test('an identical database at a different path or a replacement inode cannot consume a proof', options, async t => {
  const f = await fixture(t);
  const capture = await f.capture('inline-proof-file-identity');
  const proof = await f.readProof(capture);
  assert.equal(proof.status, 'verified-inline');
  const otherPath = join(dirname(capture.archive.path), 'identical.sqlite');
  await backup(f.db, otherPath);
  const other = new DatabaseSync(otherPath);
  try {
    other.prepare('ATTACH DATABASE ? AS original').run(f.database);
    assert.deepEqual(inTransaction(other, () => recheckVerifiedPastRecoveryInlineBackup(other, proof)),
      { status: 'held', reason: 'live-database-mismatch', location: 'precommit' });
  } finally { other.close(); }

  const rewrapped = await f.readProof(capture, { database: otherPath });
  assert.equal(rewrapped.status, 'verified-inline');
  const moved = otherPath + '.moved';
  await rename(otherPath, moved);
  await copyFile(moved, otherPath);
  assert.deepEqual(await readFile(otherPath), await readFile(moved));
  const replacement = new DatabaseSync(otherPath);
  try {
    assert.deepEqual(inTransaction(replacement, () => recheckVerifiedPastRecoveryInlineBackup(replacement, rewrapped)),
      { status: 'held', reason: 'live-database-mismatch', location: 'precommit' });
  } finally { replacement.close(); }
});

test('inline proof recheck rejects temporary account tables and views on the genuine main database', options, async t => {
  const f = await fixture(t);
  const capture = await f.capture('inline-proof-temporary-schema');
  const proof = await f.readProof(capture);
  assert.equal(proof.status, 'verified-inline');
  inTransaction(f.db, () => {
    const check = () => recheckVerifiedPastRecoveryInlineBackup(f.db, proof);
    const denied = { status: 'held', reason: 'temporary-schema-shadow', location: 'precommit' };
    f.db.exec('CREATE TEMP TABLE operator_scratch (value TEXT)');
    assert.equal(check(), proof);
    f.db.exec('CREATE TEMP TABLE "LaTeX_Working_Drafts" (project_id TEXT)');
    assert.deepEqual(check(), denied);
    f.db.exec('DROP TABLE temp."LaTeX_Working_Drafts"');
    f.db.exec('CREATE TEMP VIEW latex_review_events AS SELECT * FROM main.latex_review_events');
    assert.deepEqual(check(), denied);
    f.db.exec('DROP VIEW temp.latex_review_events');
    assert.equal(check(), proof);
    assert.equal(f.db.isTransaction, true);
  });
});

test('inline proof recheck rejects stale generations, altered retained bytes and changed history without a new head', options, async t => {
  const f = await fixture(t);
  const capture = await f.capture('inline-proof-retained-history');
  const proof = await f.readProof(capture);
  assert.equal(proof.status, 'verified-inline');
  const head = () => f.db.prepare('SELECT p.revision,p.head_snapshot_id,s.digest,p.history_id FROM latex_projects AS p ' +
    'JOIN latex_snapshots AS s ON s.id=p.head_snapshot_id WHERE p.id=?').get(projectId);
  const initial = head();
  const older = f.db.prepare('SELECT id,digest,payload FROM latex_snapshots WHERE project_id=? AND revision=1').get(projectId);
  const check = (makeChange, reason) => inTransaction(f.db, () => {
    makeChange();
    assert.deepEqual(head(), initial);
    assert.deepEqual(recheckVerifiedPastRecoveryInlineBackup(f.db, proof), { status: 'held', reason, location: 'precommit' });
  });
  check(() => f.db.prepare('UPDATE latex_project_lifecycle_owners SET generation=generation+1 WHERE owner_id=?').run(f.actor.accountId),
    'lifecycle-generation-changed');
  const replaced = Buffer.from(older.payload);
  replaced[replaced.length - 1] ^= 1;
  check(() => {
    f.db.prepare('UPDATE latex_snapshots SET payload=? WHERE id=?').run(replaced, older.id);
    assert.equal(f.db.prepare('SELECT digest FROM latex_snapshots WHERE id=?').get(older.id).digest, older.digest);
  }, 'retained-source-bytes-mismatch');
  check(() => f.db.prepare('UPDATE latex_snapshots SET payload=NULL WHERE id=?').run(older.id), 'live-retained-history-changed');
  assert.equal(inTransaction(f.db, () => recheckVerifiedPastRecoveryInlineBackup(f.db, proof)), proof);
});

test('new protected work holds an inline proof inside the caller transaction', options, async t => {
  const f = await fixture(t);
  const capture = await f.capture('inline-proof-new-protection');
  const proof = await f.readProof(capture);
  assert.equal(proof.status, 'verified-inline');
  const { accountId } = f.actor;
  inTransaction(f.db, () => {
    f.db.prepare("INSERT INTO latex_review_events (project_id,event_id,owner_id,actor_id,operation_id,digest,thread_id,type,byte_length,event) " +
      "VALUES (?,1,?,?,?, ?,1,'thread',?,?)")
      .run(projectId, accountId, accountId, 'new-protected-thread', sha('{}'), 2, '{}');
    assert.deepEqual(recheckVerifiedPastRecoveryInlineBackup(f.db, proof),
      { status: 'held', reason: 'review-thread-open', location: 'precommit' });
  });
  f.addDelayedWorkingDraft();
  assert.deepEqual(inTransaction(f.db, () => recheckVerifiedPastRecoveryInlineBackup(f.db, proof)),
    { status: 'held', reason: 'lifecycle-generation-changed', location: 'precommit' });
});
