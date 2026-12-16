import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { accountCheckpointOwner, accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { latexPrivateRetirementReceiptSchema, latexPrivateRetirementSchema, prepareLatexPrivateRetirement,
  privateConfirmedAttachmentChargeFingerprint } from
  '../../scripts/latex-account-private-retirement.mjs';
import { inspectExpiredConfirmedAttachment } from '../../scripts/latex-account-private-reclamation-report.mjs';
import { prepareConfirmedPrivateAttachmentClosure } from '../../scripts/latex-account-private-upload-closure.mjs';
import { prepareLatexQuotaObjects } from '../../scripts/latex-account-quota-objects.mjs';

const hash = input => createHash('sha256').update(input).digest('hex');
const subject = 'https://identity.example.test';
const projectIds = ['primary', 'sibling', 'outside', 'inline-only'];
const initialTime = 1_800_000_000_000;
const title = 'Synthetic quota manuscript';

function identity(sessions, name) {
  const { token, state } = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(token, state));
  const sessionToken = sessions.completeLogin(token, { issuer: subject, subject: name, displayName: name }, { state });
  const principal = sessions.principal(sessionToken);
  assert.ok(principal);
  return { principal, credential: { kind: 'browser', sessionToken, checkpointOwner: accountCheckpointOwner(sessionToken, principal) } };
}

function fixture(t, { trackWrites = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fellow-object-quota-'));
  const databasePath = join(dir, 'quota.sqlite');
  let time = initialTime;
  const now = () => time;
  const sessions = openLatexAccountSessions(databasePath, now);
  const owner = identity(sessions, 'fixture-owner');
  const editor = identity(sessions, 'fixture-editor');
  const authority = createPrivateAssetAuthority({ controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds, trackWrites },
    { now, audience: 'https://account.example.test' });
  const store = openLatexCloudStore(databasePath, { now, privateAssetAuthority: authority,
    privateCreationPilot: { accountIds: [owner.principal.accountId], maxPendingOwnerBytes: 1_000_000, maxPendingServiceBytes: 2_000_000 } });
  const db = new DatabaseSync(databasePath);
  db.exec(`PRAGMA foreign_keys = ON;
    CREATE INDEX IF NOT EXISTS latex_deleted_projects_by_owner ON latex_deleted_projects(owner_id, project_id);`);
  t.after(() => { db.close(); store.close(); sessions.close(); rmSync(dir, { recursive: true, force: true }); });

  function installRetirementSchema() { db.exec(latexPrivateRetirementSchema); }

  function read(actor = owner, connection = db) {
    const quota = prepareLatexQuotaObjects(connection, { now });
    if (connection.isTransaction) return quota.read(actor.principal.accountId);
    connection.exec('BEGIN');
    try { return quota.read(actor.principal.accountId); }
    finally { connection.exec('ROLLBACK'); }
  }

  function project(id, author = owner, collaborators = []) {
    return store.provisionProject({ projectId: id, ownerId: author.principal.accountId,
      members: collaborators.map(({ principal }) => ({ accountId: principal.accountId, role: 'editor' })),
      title, payload: blankLatexAccountStarter(title) }).receipt;
  }

  function head(actor, projectId) {
    return store.readHead(actor.principal, { projectId });
  }

  function confirm(send, upload) {
    const { uploadId, bytes, sha256 } = upload;
    const { intent } = send({ action: 'authorize-confirm', uploadId });
    const observed = { key: 'staged/' + uploadId, bytes, sha256, r2Version: 'synthetic-version-' + uploadId, etag: sha256.slice(0, 32) };
    assert.deepEqual(send({ action: 'commit-upload', uploadId, intent, observed }), { ...observed, assetId: uploadId });
    return { kind: 'private-asset-v1', assetId: uploadId, bytes, sha256 };
  }

  function stage(actor, projectId, path, bytes, { confirmed = true, seed = bytes } = {}) {
    const { revision, snapshot } = head(actor, projectId);
    const session = accountSessionDigest(actor.credential.sessionToken);
    const sha256 = hash(Buffer.alloc(bytes, seed));
    const { uploadId } = store.privateAssets.reserveUpload(actor.principal, session, projectId, revision,
      'upload-' + path.replaceAll(/[^a-z0-9]/gu, '-'), { path, byteLength: bytes, sha256, snapshotId: snapshot.snapshotId });
    const send = scope => store.privateAssets.uploadDecision(actor.principal, session, scope);
    return confirmed ? confirm(send, { uploadId, bytes, sha256 }) : null;
  }

  function edit(actor, projectId, apply, { working = false } = {}) {
    const { revision, snapshot: saved } = head(actor, projectId);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, saved.payload);
      apply(doc.getMap('files'));
      const payload = Y.encodeStateAsUpdate(doc);
      return working ? store.saveWorkingDraft(actor.principal, projectId, { headRevision: revision, snapshotId: saved.snapshotId },
        undefined, () => payload) : store.commitSnapshot(actor.principal, { projectId, operationId: 'edit-' + revision,
        expectedRevision: revision, payload, format: 'yjs-v1', requireHeadCoverage: true });
    } finally { doc.destroy(); }
  }

  const api = store.privateProjectCreation;
  const text = String.raw`\documentclass{article}
\begin{document}
Synthetic quota input.
\end{document}
`;
  const texts = [{ path: 'paper.tex', text }];
  function reserve(operationId, bytes) {
    const manifest = { title, main: 'paper.tex', engine: 'pdflatex', files: [
      { path: 'paper.tex', kind: 'text', bytes: Buffer.byteLength(text), sha256: hash(text) },
      { path: 'initial.bin', kind: 'asset', bytes, sha256: hash(Buffer.alloc(bytes, 4)) },
    ] };
    return { ...api.reserve(owner.credential, { operationId, manifest }), operationId };
  }
  return { owner, editor, store, db, now, read, project, head, stage, edit, reserve, installRetirementSchema,
    confirmDetached(reservation) { return confirm(scope => api.uploadDecision(owner.credential, scope), reservation.uploads[0]); },
    promote({ stageId, operationId }) { return api.commit(owner.credential, { stageId, operationId, texts }); },
    advance(ms) { time += ms; },
  };
}

function roots(f) {
  f.project('primary', f.owner, [f.editor]);
  const current = f.stage(f.editor, 'primary', 'current.bin', 13);
  const historical = f.stage(f.editor, 'primary', 'historical.bin', 17);
  const old = f.edit(f.editor, 'primary', files => { files.set('current.bin', current); files.set('historical.bin', historical); });
  const latest = f.edit(f.editor, 'primary', files => files.delete('historical.bin'));
  const working = f.stage(f.editor, 'primary', 'working.bin', 19);
  f.stage(f.editor, 'primary', 'pending.bin', 23, { confirmed: false });
  f.stage(f.editor, 'primary', 'unbound.bin', 29);
  const workingDigest = f.edit(f.editor, 'primary', files => files.set('working.bin', working), { working: true });
  return { old, latest, workingDigest };
}

test('attributes distinct current, retained, working and unrooted objects to the billing owner', t => {
  const f = fixture(t);
  const { old } = roots(f);
  f.project('sibling');
  const sameBytesNewStorage = f.stage(f.owner, 'sibling', 'copy.bin', 13);
  f.edit(f.owner, 'sibling', files => files.set('copy.bin', sameBytesNewStorage));
  f.project('outside', f.editor);
  const outsider = f.stage(f.editor, 'outside', 'outside.bin', 31);
  f.edit(f.editor, 'outside', files => files.set('outside.bin', outsider));
  f.project('inline-only');

  const initial = f.read();
  const { ledgerDigest, ...usage } = initial;
  assert.match(ledgerDigest, /^[a-f0-9]{64}$/u);
  assert.equal(f.read().ledgerDigest, ledgerDigest);
  assert.deepEqual(usage, {
    currentBytes: 26, historyBytes: 17, workingBytes: 19, unrootedBytes: 52,
    detachedPendingBytes: 0, detachedExpiredBytes: 0, pendingReleaseBytes: 0, totalBytes: 114, releaseCoverage: 'complete',
    projects: [
      { projectId: 'inline-only', currentBytes: 0, historyBytes: 0, workingBytes: 0, unrootedBytes: 0, totalBytes: 0 },
      { projectId: 'primary', currentBytes: 13, historyBytes: 17, workingBytes: 19, unrootedBytes: 52, totalBytes: 101 },
      { projectId: 'sibling', currentBytes: 13, historyBytes: 0, workingBytes: 0, unrootedBytes: 0, totalBytes: 13 },
    ],
  });
  assert.equal(f.read(f.editor).totalBytes, 31);
  assert.deepEqual(f.read(f.editor).projects.map(project => project.projectId), ['outside']);

  f.store.releaseHistoricalSnapshot(f.owner.principal, { projectId: 'primary', snapshotId: old.snapshotId });
  const released = f.read();
  assert.equal(released.historyBytes, 0);
  assert.equal(released.unrootedBytes, 69);
  assert.equal(released.totalBytes, initial.totalBytes);
  assert.notEqual(released.ledgerDigest, initial.ledgerDigest);
});

test('uses the exact physical head and preserves a verified older-base working allocation', t => {
  const f = fixture(t);
  const { old, latest } = roots(f);
  assert.equal(f.store.deleteSnapshot(f.owner.principal, { projectId: 'primary', snapshotId: latest.snapshotId }), true);
  const restored = f.head(f.owner, 'primary');
  assert.equal(restored.revision, 4);
  assert.equal(restored.snapshot.snapshotId, old.snapshotId);
  assert.equal(restored.snapshot.snapshotRevision, 2);
  const usage = f.read();
  assert.equal(usage.currentBytes, 30);
  assert.equal(usage.workingBytes, 19);
  assert.equal(usage.totalBytes, 101);
});

test('defers an owner with missing or stale working roots and leaves another owner readable', t => {
  const f = fixture(t);
  roots(f);
  for (const statement of [
    "DELETE FROM latex_working_draft_asset_index WHERE project_id = 'primary'",
    "UPDATE latex_working_draft_asset_index SET digest = printf('%064d', 0) WHERE project_id = 'primary'",
  ]) {
    f.db.exec('BEGIN IMMEDIATE');
    try {
      f.db.exec(statement);
      assert.throws(() => f.read(), { code: 'quota-objects-unavailable', reason: 'working-index' });
      assert.equal(f.read(f.editor).totalBytes, 0);
    } finally { f.db.exec('ROLLBACK'); }
  }
  assert.equal(f.read().totalBytes, 101);
  const quota = prepareLatexQuotaObjects(f.db, { now: f.now });
  assert.throws(() => quota.read(f.owner.principal.accountId), TypeError);
});

test('counts detached lease and expired bytes once and observes an atomic promotion', t => {
  const f = fixture(t);
  const expired = f.reserve('expired-detached', 33);
  f.confirmDetached(expired);
  f.advance(15 * 60_000);
  const active = f.reserve('promoted-detached', 39);
  f.confirmDetached(active);
  f.db.exec('BEGIN');
  try {
    const before = f.read();
    assert.equal(before.detachedExpiredBytes, 33);
    assert.equal(before.detachedPendingBytes, 39);
    assert.equal(before.totalBytes, 72);
    f.promote(active);
    assert.deepEqual(f.read(), before);
  } finally { f.db.exec('ROLLBACK'); }
  const after = f.read();
  assert.equal(after.detachedExpiredBytes, 33);
  assert.equal(after.detachedPendingBytes, 0);
  assert.equal(after.currentBytes, 39);
  assert.equal(after.totalBytes, 72);
});

test('changes the ledger digest when an equal-size unconfirmed reservation is replaced', t => {
  const f = fixture(t);
  const original = f.reserve('first-equal-size-reservation', 59);
  const before = f.read();
  // Substitute one unused metadata reservation in this disposable fixture. No part was uploaded.
  f.db.prepare('DELETE FROM latex_private_creation_stages WHERE id = ?').run(original.stageId);
  const other = f.reserve('second-equal-size-reservation', 59);
  const after = f.read();
  assert.notEqual(other.uploads[0].uploadId, original.uploads[0].uploadId);
  assert.equal(after.totalBytes, 59);
  assert.equal(after.detachedPendingBytes, before.detachedPendingBytes);
  assert.notEqual(after.ledgerDigest, before.ledgerDigest);
  assert.equal(f.read().ledgerDigest, after.ledgerDigest);
});

test('keeps known legacy deletion bytes and deduplicates a covered retirement record', t => {
  const f = fixture(t);
  const stage = f.reserve('deleted-detached', 41);
  const reference = f.confirmDetached(stage);
  const { projectId } = f.promote(stage);
  const operationId = 'delete-private-quota-fixture';
  f.store.deleteProject(f.owner.principal, { projectId, operationId, expectedRevision: 1 });
  assert.equal(f.read().releaseCoverage, 'complete');
  assert.equal(f.read().pendingReleaseBytes, 41);
  // Simulate a deletion from an older service, before retirement records were written.
  f.db.prepare('DELETE FROM latex_private_asset_retirements WHERE project_id = ?').run(projectId);
  f.db.prepare('DELETE FROM latex_private_asset_retirement_projects WHERE project_id = ?').run(projectId);
  const old = f.read();
  assert.equal(old.pendingReleaseBytes, 41);
  assert.equal(old.totalBytes, 41);
  assert.equal(old.releaseCoverage, 'legacy-unverified');

  f.installRetirementSchema();
  const ownerId = f.owner.principal.accountId;
  f.db.prepare('INSERT INTO latex_private_asset_retirement_projects VALUES (?, ?, ?, ?, ?)').run(projectId, ownerId, operationId, 1, f.now());
  f.db.prepare(`INSERT INTO latex_private_asset_retirements
    (object_id, project_id, owner_id, bytes, sha256, r2_version, etag, upload_expires_at, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending-observed')`).run(reference.assetId, projectId, ownerId, reference.bytes,
    reference.sha256, 'synthetic-version-' + reference.assetId, reference.sha256.slice(0, 32), f.now());
  const covered = f.read();
  assert.equal(covered.pendingReleaseBytes, 41);
  assert.equal(covered.totalBytes, 41);
  assert.equal(covered.releaseCoverage, 'complete');

  // Model the durable retirement-adapter outcome. The quota helper never deletes a row or an object.
  f.db.prepare('DELETE FROM latex_private_asset_retirements WHERE object_id = ?').run(reference.assetId);
  const finalized = f.read();
  assert.equal(finalized.totalBytes, 0);
  assert.equal(finalized.releaseCoverage, 'complete');
});

test('keeps an unobserved object charged once while deletion records coexist with the live project', t => {
  const f = fixture(t);
  f.project('primary');
  f.stage(f.owner, 'primary', 'pending.bin', 47, { confirmed: false });
  f.installRetirementSchema();
  const ownerId = f.owner.principal.accountId;
  f.db.exec('BEGIN IMMEDIATE');
  try {
    // Exercise the peer capture helper at the coherent intermediate point in a disposable deletion transaction.
    prepareLatexPrivateRetirement(f.db, { now: f.now }).recordProjectDeletion({
      projectId: 'primary', ownerId, operationId: 'prepare-retirement', revision: 1,
    });
    f.db.prepare('INSERT INTO latex_deleted_projects (project_id, owner_id, revision, operation_id) VALUES (?, ?, ?, ?)').run(
      'primary', ownerId, 1, 'prepare-retirement');
    const usage = f.read();
    assert.equal(usage.unrootedBytes, 47);
    assert.equal(usage.pendingReleaseBytes, 0);
    assert.equal(usage.totalBytes, 47);
    assert.equal(usage.releaseCoverage, 'complete');
  } finally { f.db.exec('ROLLBACK'); }
  assert.equal(f.read().totalBytes, 47);
});

test('scopes traversal through project, retained history and staging indexes', t => {
  const f = fixture(t);
  roots(f);
  f.reserve('indexed-plan-stage', 47);
  f.db.exec('BEGIN');
  const plans = new Set();
  const ownerId = f.owner.principal.accountId;
  const instrumented = {
    isTransaction: f.db.isTransaction,
    prepare(sql) {
      for (const [needle, parameters, expected] of [
        ['FROM latex_projects WHERE owner_id', [ownerId], 'latex_projects_by_owner'],
        ['FROM latex_snapshots AS saved', ['primary'], 'latex_snapshot_retained_history'],
        ['FROM latex_private_creation_stages AS stage', [ownerId], 'sqlite_autoindex_latex_private_creation_stages'],
        ['FROM latex_deleted_projects AS deleted', [ownerId], 'latex_deleted_projects_by_owner'],
      ]) {
        if (!sql.includes(needle)) continue;
        const plan = f.db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...parameters);
        assert.ok(plan.some(({ detail }) => detail.startsWith('SEARCH ') && detail.includes(expected)));
        plans.add(expected);
      }
      return f.db.prepare(sql);
    },
  };
  try {
    const usage = prepareLatexQuotaObjects(instrumented, { now: f.now }).read(ownerId);
    assert.equal(plans.size, 4);
    assert.equal(usage.totalBytes, 148);
  } finally { f.db.exec('ROLLBACK'); }
});

test('reuses a project scan in canonical owner order and discards an unused admission read', t => {
  const f = fixture(t);
  f.db.exec(latexPrivateRetirementReceiptSchema);
  roots(f);
  f.project('inline-only');
  f.project('sibling');
  f.stage(f.owner, 'sibling', 'side.bin', 37);
  f.project('outside', f.editor);
  f.stage(f.editor, 'outside', 'outside.bin', 43);
  const detached = f.reserve('promoted-in-owner-scan', 59);
  f.confirmDetached(detached);
  const promoted = f.promote(detached);
  f.reserve('pending-in-owner-scan', 61);
  const ownerId = f.owner.principal.accountId;
  const otherOwner = f.editor.principal.accountId;
  const reader = prepareLatexQuotaObjects(f.db, { now: f.now, retirementReceiptNamespace: hash('scoped namespace') });
  let endedRead;
  f.db.exec('BEGIN IMMEDIATE');
  try {
    const expected = reader.read(ownerId);
    assert.ok(expected.currentBytes > 0 && expected.historyBytes > 0 && expected.workingBytes > 0);
    assert.equal(expected.detachedPendingBytes, 61);
    for (const id of ['inline-only', 'primary', 'sibling', promoted.projectId]) {
      const allocation = reader.projectAllocation(ownerId, id);
      reader.withProjectAllocation(ownerId, id, (actual, readOwner) => {
        assert.deepEqual(actual, allocation);
        assert.deepEqual(readOwner(), expected);
        assert.throws(() => readOwner(), /allocation read has ended/u);
      });
    }
    assert.deepEqual(reader.withProjectAllocation(otherOwner, 'outside', (_, readOwner) => readOwner()), reader.read(otherOwner));
    assert.throws(() => reader.withProjectAllocation(otherOwner, 'primary', () => assert.fail('owner scope')), {
      reason: 'project-allocation',
    });
    reader.withProjectAllocation(ownerId, 'primary', (_, readOwner) => { endedRead = readOwner; });
  } finally { f.db.exec('ROLLBACK'); }
  f.stage(f.owner, 'sibling', 'new-side.bin', 71);
  f.db.exec('BEGIN IMMEDIATE');
  try {
    assert.throws(() => endedRead(), /allocation read has ended/u);
    const fresh = reader.withProjectAllocation(ownerId, 'primary', (_, readOwner) => readOwner());
    assert.deepEqual(fresh, reader.read(ownerId));
    assert.equal(fresh.unrootedBytes, 23 + 29 + 37 + 71);
  } finally { f.db.exec('ROLLBACK'); }
});

const attachmentNamespace = hash('synthetic confirmed attachment provider namespace');
const otherAttachmentNamespace = hash('different synthetic provider namespace');

function withAttachmentQuota(f, use, retirementReceiptNamespace = attachmentNamespace) {
  const quota = prepareLatexQuotaObjects(f.db, { now: f.now, retirementReceiptNamespace });
  const ownerId = f.owner.principal.accountId;
  if (f.db.isTransaction) return use(quota, ownerId);
  f.db.exec('BEGIN');
  try { return use(quota, ownerId); }
  finally { f.db.exec('ROLLBACK'); }
}

function prepareAttachmentClaim(f) {
  f.db.exec(latexPrivateRetirementReceiptSchema);
  f.db.exec(readFileSync(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8'));
  const projectId = 'primary';
  const path = 'obsolete.bin';
  f.project(projectId, f.owner, [f.editor]);
  const { assetId: objectId } = f.stage(f.editor, projectId, path, 53);
  f.edit(f.editor, projectId, files => files.set('notes.tex', '% Advance the upload base.\n'));
  f.advance(15 * 60_000 + 1);
  let item;
  f.db.exec('BEGIN');
  try { item = inspectExpiredConfirmedAttachment(f.db, objectId, f.now()); }
  finally { f.db.exec('ROLLBACK'); }
  assert.ok(item);
  const { object, source, identitySha256 } = item;
  const closure = prepareConfirmedPrivateAttachmentClosure(f.db, { now: f.now });
  assert.equal(closure({ objectId, identitySha256 }).status, 'closed');

  const charge = privateConfirmedAttachmentChargeFingerprint({ ...object, ownerId: source.ownerId, projectId,
    uploadExpiresAt: source.expiresAt });
  // Model the durable operator claim and receipt in this accounting-only fixture.
  f.advance(1);
  f.db.prepare(`INSERT INTO latex_private_confirmed_attachment_release_claims
    (object_id, identity_sha256, charge_sha256, namespace_sha256, attempt_id, original_version, original_etag, prepared_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(objectId, identitySha256, charge, attachmentNamespace, 'fixture-attachment-claim',
    object.r2Version, object.etag, f.now());
  return { ...object, projectId, identitySha256, confirm() {
    f.advance(1);
    const result = f.db.prepare(`UPDATE latex_private_confirmed_attachment_release_claims
      SET writer_sha256=?, backup_sha256=?, marker_sha256=?, marker_version=?, marker_etag=?, confirmed_at=?
      WHERE object_id=? AND confirmed_at IS NULL`).run(hash('fixture writer'), hash('fixture backup'), hash('fixture marker'),
      'synthetic-attachment-marker', 'd41d8cd98f00b204e9800998ecf8427e', f.now(), objectId);
    assert.equal(result.changes, 1);
  } };
}

test('credits a confirmed attachment only in its provider namespace and restores its live allocation slot', t => {
  const f = fixture(t, { trackWrites: true });
  const claim = prepareAttachmentClaim(f);
  f.stage(f.owner, claim.projectId, 'charged-sibling.bin', 37, { confirmed: false });
  const unscoped = f.read();
  const otherOwner = f.read(f.editor);
  const prepared = withAttachmentQuota(f, (quota, ownerId) => {
    assert.deepEqual(quota.projectAllocation(ownerId, claim.projectId), { objects: 2, bytes: 90 });
    return quota.read(ownerId);
  });
  assert.equal(prepared.unrootedBytes, 90);
  assert.notEqual(prepared.ledgerDigest, unscoped.ledgerDigest);

  claim.confirm();
  const settled = withAttachmentQuota(f, (quota, ownerId) => {
    const observed = quota.read(ownerId);
    quota.withProjectAllocation(ownerId, claim.projectId, (allocation, readOwner) => {
      assert.deepEqual(allocation, { objects: 1, bytes: 37 });
      assert.deepEqual(readOwner(), observed);
    });
    assert.deepEqual(quota.read(f.editor.principal.accountId), otherOwner);
    return observed;
  });
  assert.equal(settled.totalBytes, 37);
  assert.equal(settled.unrootedBytes, 37);
  assert.notEqual(settled.ledgerDigest, prepared.ledgerDigest);
  assert.deepEqual(withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId)), settled);
  assert.deepEqual(f.read(), unscoped);
  assert.deepEqual(withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId), otherAttachmentNamespace), unscoped);

  const { revision } = f.head(f.owner, claim.projectId);
  f.advance(1);
  f.store.deleteProject(f.owner.principal, { projectId: claim.projectId, operationId: 'delete-after-attachment-credit',
    expectedRevision: revision });
  assert.equal(withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId)).pendingReleaseBytes, 37);
  assert.equal(f.read().pendingReleaseBytes, 90);
});

test('keeps a prepared confirmed attachment charged after project deletion until its matching receipt is confirmed', t => {
  const f = fixture(t, { trackWrites: true });
  const claim = prepareAttachmentClaim(f);
  const { revision } = f.head(f.owner, claim.projectId);
  f.advance(1);
  f.store.deleteProject(f.owner.principal, { projectId: claim.projectId, operationId: 'delete-confirmed-attachment',
    expectedRevision: revision });
  const unscoped = f.read();
  const prepared = withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId));
  assert.equal(unscoped.pendingReleaseBytes, claim.bytes);
  assert.equal(prepared.pendingReleaseBytes, claim.bytes);
  assert.deepEqual(prepared.projects, []);
  assert.equal(prepared.releaseCoverage, 'complete');

  claim.confirm();
  const settled = withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId));
  assert.equal(settled.totalBytes, 0);
  assert.equal(settled.pendingReleaseBytes, 0);
  assert.equal(settled.releaseCoverage, 'complete');
  assert.notEqual(settled.ledgerDigest, prepared.ledgerDigest);
  assert.deepEqual(withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId)), settled);
  assert.deepEqual(f.read(), unscoped);
  assert.deepEqual(withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId), otherAttachmentNamespace), unscoped);

  f.db.exec('BEGIN IMMEDIATE');
  try {
    f.db.prepare(`UPDATE latex_private_asset_retirement_projects
      SET retired_at = (SELECT closed_at FROM latex_private_upload_closures WHERE object_id=?) WHERE project_id=?`)
      .run(claim.objectId, claim.projectId);
    assert.throws(() => withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId)), {
      code: 'quota-objects-unavailable', reason: 'confirmed-attachment-release-receipt',
    });
  } finally { f.db.exec('ROLLBACK'); }
});

test('refuses confirmed attachment credit for inconsistent scope, storage generation, roots or competing claims', t => {
  const f = fixture(t, { trackWrites: true });
  const claim = prepareAttachmentClaim(f);
  claim.confirm();
  const read = () => withAttachmentQuota(f, (quota, ownerId) => quota.read(ownerId));
  const { objectId, projectId } = claim;
  const { snapshot } = f.head(f.owner, projectId);
  const invalidReceipt = { code: 'quota-objects-unavailable', reason: 'confirmed-attachment-release-receipt' };
  const invalidConflict = { code: 'quota-objects-unavailable', reason: 'confirmed-attachment-release-conflict' };
  const mutations = [
    ['UPDATE latex_private_confirmed_attachment_seals SET owner_id=? WHERE object_id=?', f.editor.principal.accountId],
    ['UPDATE latex_private_confirmed_attachment_seals SET project_id=? WHERE object_id=?', 'sibling'],
    ['UPDATE latex_private_confirmed_attachment_release_claims SET identity_sha256=? WHERE object_id=?', hash('different closure')],
    ['UPDATE latex_private_confirmed_attachment_release_claims SET charge_sha256=? WHERE object_id=?', hash('different charge')],
    ['UPDATE latex_private_confirmed_attachment_release_claims SET original_version=? WHERE object_id=?', 'wrong-generation'],
    ['UPDATE latex_private_confirmed_attachment_release_claims SET marker_version=? WHERE object_id=?', claim.r2Version],
  ];
  for (const [sql, value] of mutations) {
    f.db.exec('BEGIN IMMEDIATE');
    try {
      assert.equal(f.db.prepare(sql).run(value, objectId).changes, 1);
      assert.throws(read, invalidReceipt);
      assert.equal(f.read().totalBytes, claim.bytes);
    } finally { f.db.exec('ROLLBACK'); }
  }

  f.db.exec('BEGIN IMMEDIATE');
  try {
    // Simulate the reader encountering corrupt state despite the ordinary write guards.
    f.db.exec('DROP TRIGGER latex_private_confirmed_attachment_snapshot_insert');
    f.db.prepare('INSERT INTO latex_private_asset_snapshot_refs VALUES (?, ?, ?, ?)').run(projectId, snapshot.snapshotId, claim.path, objectId);
    assert.throws(read, invalidReceipt);
  } finally { f.db.exec('ROLLBACK'); }

  f.db.exec('BEGIN IMMEDIATE');
  try {
    f.db.exec('DROP TRIGGER latex_upload_claim_excludes_confirmed_attachment_claim');
    f.db.prepare(`INSERT INTO latex_private_upload_release_claims
      (object_id, identity_sha256, charge_sha256, namespace_sha256, attempt_id, prepared_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(objectId, claim.identitySha256, hash('old charge'), otherAttachmentNamespace, 'old-claim', f.now());
    assert.throws(read, invalidConflict);
  } finally { f.db.exec('ROLLBACK'); }
  assert.equal(read().totalBytes, 0);
});

const projectionNamespace = hash('synthetic stage provider namespace');

function readWithStageBalance(f, stageBalance, retirementReceiptNamespace = projectionNamespace) {
  const reader = prepareLatexQuotaObjects(f.db, { now: f.now, retirementReceiptNamespace, stageBalance });
  f.db.exec('BEGIN');
  try { return reader.read(f.owner.principal.accountId); }
  finally { f.db.exec('ROLLBACK'); }
}

test('charges the verified active stage balances and keeps promoted and deleted aliases', t => {
  const f = fixture(t);
  f.db.exec(latexPrivateRetirementReceiptSchema);
  const retained = f.reserve('stage-with-live-project', 41);
  f.confirmDetached(retained);
  f.promote(retained);
  const removed = f.reserve('stage-with-deleted-project', 27);
  f.confirmDetached(removed);
  const deleted = f.promote(removed);
  f.store.deleteProject(f.owner.principal, { projectId: deleted.projectId, operationId: 'delete-stage-project', expectedRevision: 1 });

  const text = '\\documentclass{article}\n\\begin{document}\nTest.\n\\end{document}\n';
  const partial = f.store.privateProjectCreation.reserve(f.owner.credential, { operationId: 'mixed-partial-stage', manifest: {
    title, main: 'paper.tex', engine: 'pdflatex', files: [
      { path: 'paper.tex', kind: 'text', bytes: Buffer.byteLength(text), sha256: hash(text) },
      { path: 'a-ready.bin', kind: 'asset', bytes: 23, sha256: hash(Buffer.alloc(23, 4)) },
      { path: 'b-pending.bin', kind: 'asset', bytes: 19, sha256: hash(Buffer.alloc(19, 4)) },
    ],
  } });
  f.confirmDetached(partial);
  const cleared = f.reserve('stage-with-zero-projected-bytes', 31);
  f.advance(2);
  const fresh = f.reserve('stage-with-unexpired-charge', 13);
  f.advance(15 * 60_000 - 2);
  const original = f.read();
  assert.equal(original.detachedExpiredBytes, 73);
  assert.equal(original.detachedPendingBytes, 13);

  const active = [{ id: partial.stageId, bytes: 23 }, { id: fresh.stageId, bytes: 13 }]
    .sort((left, right) => left.id < right.id ? -1 : 1);
  let digest = hash('first applied receipt chain');
  let projectedReads = 0;
  const stageBalance = { namespaceSha256: projectionNamespace, readOwnerStages(ownerId) {
    assert.ok(f.db.isTransaction);
    assert.equal(ownerId, f.owner.principal.accountId);
    projectedReads++;
    return { stages: active, ledgerDigest: digest };
  } };
  f.db.exec(`CREATE INDEX latex_private_creation_promoted_owner ON latex_private_creation_stages(owner_id, operation_id)
    WHERE promoted_project_id IS NOT NULL`);
  const visitedAliases = new Set();
  const visitedActive = new Set();
  const instrumented = {
    get isTransaction() { return f.db.isTransaction; },
    prepare(sql) {
      const statement = f.db.prepare(sql);
      if (sql.includes('WHERE id = ? AND owner_id = ? AND promoted_project_id IS NULL')) {
        return { get(id, owner) {
          visitedActive.add(id);
          return statement.get(id, owner);
        } };
      }
      if (!sql.includes('FROM latex_private_creation_stages AS stage')) return statement;
      return { *iterate(...args) {
        assert.ok(f.db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).some(row =>
          row.detail.includes('latex_private_creation_promoted_owner')));
        for (const row of statement.iterate(...args)) {
          visitedAliases.add(row.id);
          yield row;
        }
      } };
    },
  };
  f.db.exec('BEGIN');
  let first;
  try {
    first = prepareLatexQuotaObjects(instrumented, { now: f.now, retirementReceiptNamespace: projectionNamespace, stageBalance })
      .read(f.owner.principal.accountId);
  }
  finally { f.db.exec('ROLLBACK'); }
  assert.deepEqual(visitedAliases, new Set([retained.stageId, removed.stageId]));
  assert.deepEqual(visitedActive, new Set([partial.stageId, fresh.stageId]));
  assert.ok(!visitedActive.has(cleared.stageId));
  assert.equal(projectedReads, 1);
  assert.deepEqual(Object.keys(first), Object.keys(original));
  assert.deepEqual(first.projects, original.projects);
  assert.equal(first.currentBytes, 41);
  assert.equal(first.pendingReleaseBytes, 27);
  assert.equal(first.detachedExpiredBytes, 23);
  assert.equal(first.detachedPendingBytes, 13);
  assert.equal(first.totalBytes, 104);
  assert.equal(first.releaseCoverage, original.releaseCoverage);
  assert.deepEqual(readWithStageBalance(f, stageBalance), first);
  assert.deepEqual(readWithStageBalance(f, stageBalance, hash('other stage provider')), original);
  active.find(entry => entry.id === partial.stageId).bytes = 22;
  assert.deepEqual(readWithStageBalance(f, stageBalance), original);
  active.find(entry => entry.id === partial.stageId).bytes = 23;

  digest = hash('changed receipt chain with the same debt');
  const next = readWithStageBalance(f, stageBalance);
  assert.equal(next.totalBytes, first.totalBytes);
  assert.notEqual(next.ledgerDigest, first.ledgerDigest);
  f.advance(2);
  const expired = readWithStageBalance(f, stageBalance);
  assert.equal(expired.detachedPendingBytes, 0);
  assert.equal(expired.detachedExpiredBytes, 36);
  assert.notEqual(expired.ledgerDigest, next.ledgerDigest);
});

test('keeps the legacy debt and digest when stage projection coverage is absent or inconsistent', t => {
  const f = fixture(t);
  f.db.exec(latexPrivateRetirementReceiptSchema);
  const stage = f.reserve('unproven-stage-projection', 71);
  const original = f.read();
  const digest = hash('proposed applied receipt chain');
  const correct = { id: stage.stageId, bytes: 17 };
  for (const snapshot of [
    null,
    { stages: [correct], ledgerDigest: 'invalid' },
    { stages: [{ ...correct, bytes: 0 }], ledgerDigest: digest },
    { stages: [{ ...correct, bytes: 72 }], ledgerDigest: digest },
    { stages: [{ ...correct, id: 'unknown-owner-stage' }], ledgerDigest: digest },
    { stages: [correct, correct], ledgerDigest: digest },
  ]) {
    assert.deepEqual(readWithStageBalance(f, { namespaceSha256: projectionNamespace, readOwnerStages: () => snapshot }), original);
  }
  assert.deepEqual(readWithStageBalance(f, { readPending: () => ({ stages: 0, bytes: 0 }) }), original);

  const other = f.project('outside', f.editor);
  const peerId = f.editor.principal.accountId;
  const upload = stage.uploads[0];
  const historyId = f.db.prepare('SELECT history_id FROM latex_projects WHERE id = ?').get('outside').history_id;
  f.db.prepare(`INSERT INTO latex_private_assets
    (project_id,id,path,actor_id,session_digest,operation_id,base_revision,base_snapshot_id,base_history_id,bytes,sha256,expires_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run('outside', upload.uploadId, upload.path, peerId,
    hash('synthetic cross-owner alias'), 'existing-peer-object', other.headRevision, other.snapshotId, historyId, upload.bytes, upload.sha256, f.now());
  const balance = { namespaceSha256: projectionNamespace, readOwnerStages: () => ({ stages: [correct], ledgerDigest: digest }) };
  assert.deepEqual(readWithStageBalance(f, balance), original);
  f.store.deleteProject(f.editor.principal, { projectId: 'outside', operationId: 'remove-peer-object', expectedRevision: other.headRevision });
  assert.equal(f.db.prepare('SELECT owner_id FROM latex_private_asset_retirements WHERE object_id = ?').get(upload.uploadId).owner_id, peerId);
  assert.deepEqual(readWithStageBalance(f, balance), original);
});
