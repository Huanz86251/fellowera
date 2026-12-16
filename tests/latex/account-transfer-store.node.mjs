import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { inspectTransferStore, transferProjectStore } from '../../scripts/latex-account-transfer-store.mjs';
import { defaultSnapshotBytes, openLatexCloudStore, validateRoomSnapshot } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const projectId = 'shared';
const ownerId = 'original';
const recipientId = 'recipient';
const a = { accountId: ownerId };
const b = { accountId: recipientId };
const sha = value => createHash('sha256').update(value).digest('hex');
const day = Date.UTC(2026, 11, 12);

async function fixture(t, { metering = 'enforced', maxAutoSaves = 20, assets = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'transfer-store-'));
  const path = join(dir, 'account.sqlite');
  let elapsed = 0;
  const now = () => day + elapsed;
  openLatexAccountSessions(path, now).close();
  const db = new DatabaseSync(path);
  const doc = new Y.Doc();
  const options = { maxAutoSaves, now, maxStoredBytes: defaultSnapshotBytes, maxWorkingDraftBytes: defaultSnapshotBytes,
    quotaUsagePilot: metering === 'legacy' ? undefined : { accountIds: [ownerId, recipientId], enforce: metering === 'enforced' },
    privateAssetAuthority: assets ? createPrivateAssetAuthority({ controlKey: randomBytes(32), intentKey: randomBytes(32),
      projectIds: [projectId, 'side'], trackWrites: true }, { now, audience: 'https://isolated.test' }) : undefined };
  const store = openLatexCloudStore(path, options);
  t.after(async () => {
    store.close();
    db.close();
    doc.destroy();
    await rm(dir, { recursive: true, force: true });
  });
  db.exec(`INSERT INTO latex_account_identities VALUES ('issuer','one','original'),('issuer','two','recipient'),
    ('issuer','three','reader')`);
  const bytes = () => Y.encodeStateAsUpdate(doc);
  function provision(id, owner, target, members = []) {
    putProject(target, { title: id, main: 'main.tex', files: { 'main.tex': 'First text.\n' } });
    return store.provisionProject({ projectId: id, ownerId: owner, title: id, members, payload: Y.encodeStateAsUpdate(target) }).receipt;
  }
  const first = provision(projectId, ownerId, doc, [{ ...b, role: 'editor' }, { accountId: 'reader', role: 'viewer' }]);
  const other = new Y.Doc();
  const side = provision('side', recipientId, other);
  other.destroy();
  const files = doc.getMap('files');
  function asset(id, assetId, size, ready = true) {
    const reference = { kind: 'private-asset-v1', assetId, sha256: sha(assetId), bytes: size };
    db.prepare(`INSERT INTO latex_private_assets
      SELECT id, ?, ?, owner_id, 'session', ?, revision, head_snapshot_id, history_id, ?, ?, ?, ?, ?
      FROM latex_projects WHERE id = ?`).run(assetId, assetId + '.png', assetId, size, reference.sha256, day + 60_000,
      ready ? assetId + '-version' : null, ready ? reference.sha256.slice(0, 32) : null, id);
    if (ready && id === projectId) files.set(assetId + '.png', reference);
    return reference;
  }
  const save = (actor, revision) => store.commitSnapshot(actor, { projectId, operationId: 'version-' + revision,
    expectedRevision: revision, payload: bytes(), format: 'yjs-v1', requireHeadCoverage: true });
  files.get('main.tex').insert(0, 'Second text.\n');
  if (assets) asset(projectId, 'earlier', 23);
  save(b, 1);
  if (assets) {
    files.delete('earlier.png');
    asset(projectId, 'current', 31);
    if (assets === 'large') {
      asset(projectId, 'figure', 25_000_000);
      asset(projectId, 'input', 25_000_000);
    }
  }
  files.get('main.tex').insert(0, 'Third text.\n');
  const head = save(a, 2);
  if (assets) asset(projectId, 'draft', 41);
  files.set('work.txt', 'Not saved in history.');
  const base = { headRevision: 3, snapshotId: head.snapshotId };
  const draftDigest = store.saveWorkingDraft(b, projectId, base, undefined, bytes);
  const opts = { ...options, validateRoomSnapshot, projectId, ownerId, recipientId };
  function execute(action, commit = true) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      assert.equal(db.isTransaction, true);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      db.exec(commit ? 'COMMIT' : 'ROLLBACK');
      return result;
    } finally { if (db.isTransaction) db.exec('ROLLBACK'); }
  }
  const inspect = overrides => execute(() => inspectTransferStore(db, { ...opts, ...overrides }));
  const move = overrides => execute(() => transferProjectStore(db, { ...opts, ...overrides }));
  return { store, db, path, options, execute, opts, inspect, move, asset, save, head, first, draftDigest, base, side, bytes, files,
    advance(ms) { elapsed += ms; } };
}

for (const metering of ['legacy', 'measured', 'enforced']) {
  test(metering + ' preserves the physical project, named authors, working draft and both storage accounts', async t => {
    const { store, db, path, options, execute, opts, inspect, move, head, first, draftDigest, bytes } = await fixture(t, { metering });
    store.commitReviewAction(a, projectId, 'review', { type: 'thread', revision: 3, body: 'Revise this text.',
      anchor: { path: 'main.tex', from: 0, to: 5, quote: 'Third' } }, 'Original');
    const receipts = () => db.prepare(`SELECT id, actor_id, revision, digest, committed_at, utc_day
      FROM latex_snapshots WHERE project_id = ? ORDER BY revision`).all(projectId);
    const original = receipts();
    const old = store.readProjectStorage(a, { projectId });
    const next = store.readProjectStorage(b, { projectId: 'side' });
    const plan = inspect();
    assert.equal(plan.metering, metering);
    assert.equal(plan.snapshotId, head.snapshotId);
    assert.equal(plan.digest, head.digest);
    assert.equal(plan.draftDigest, draftDigest);
    assert.equal(plan.retainedVersions, 3);
    assert.equal(plan.retainedBytes, old.usedBytes);
    assert.equal(plan.workingDraftBytes, bytes().byteLength);
    assert.equal(plan.discussion.reviews, 1);
    assert.equal(plan.recipient.temporaryChange, false);
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), JSON.parse(JSON.stringify(inspect({ now: day + 1000 }))));
    assert.throws(() => transferProjectStore(db, opts), /caller-owned/u);
    assert.deepEqual(execute(() => transferProjectStore(db, opts), false), plan);
    assert.deepEqual(inspect(), plan);
    assert.deepEqual(move({ verifyPlan: observed => assert.deepEqual(observed, plan) }), plan);
    assert.deepEqual(receipts(), original);
    assert.equal(receipts()[0].id, first.snapshotId);
    assert.deepEqual(receipts().map(row => row.actor_id), [ownerId, recipientId, ownerId]);
    assert.equal(db.prepare('SELECT owner_id FROM latex_review_events').get().owner_id, recipientId);
    assert.equal(db.prepare('SELECT actor_id FROM latex_review_events').get().actor_id, ownerId);
    assert.equal(db.prepare("SELECT role FROM latex_project_members WHERE account_id='original'").get().role, 'editor');
    assert.equal(db.prepare("SELECT role FROM latex_project_members WHERE account_id='reader'").get().role, 'viewer');
    assert.equal(db.prepare("SELECT 1 FROM latex_project_members WHERE account_id='recipient'").get(), undefined);
    const cold = openLatexCloudStore(path, options);
    try {
      assert.equal(cold.readProjectStorage(b, { projectId }).usedBytes, old.usedBytes + next.usedBytes);
      assert.throws(() => cold.readProjectStorage(a, { projectId }), { code: 'access-denied' });
      assert.deepEqual(cold.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true }).update, bytes());
      if (metering !== 'legacy') {
        assert.equal(cold.readProjectQuota(a).totalBytes, 0);
        assert.equal(cold.readProjectQuota(b).totalBytes, plan.recipient.afterBytes);
      }
    } finally { cold.close(); }
    if (metering === 'enforced') {
      const phases = db.prepare('SELECT owner_id, state FROM latex_project_lifecycle_projects WHERE project_id = ?').all(projectId);
      assert.deepEqual(phases.map(row => [row.owner_id, row.state]), [[recipientId, 'kept']]);
    }
  });
}

test('historical, current and working private roots move once without changing any provider identity', async t => {
  const f = await fixture(t, { assets: true });
  const identities = () => f.db.prepare('SELECT * FROM latex_private_assets ORDER BY id').all();
  const originals = identities();
  const plan = f.inspect();
  assert.equal(plan.privateBytes, 23 + 31 + 41);
  assert.ok(plan.currentBytes > 31 && plan.historyBytes > 23 && plan.workingBytes > 41);
  assert.equal(plan.totalBytes, plan.currentBytes + plan.historyBytes + plan.workingBytes);
  assert.equal(plan.totalBytes, f.store.readProjectQuota(a).totalBytes);
  assert.deepEqual(f.move(), plan);
  assert.deepEqual(identities(), originals);
  assert.equal(f.store.readProjectQuota(b).totalBytes, plan.recipient.afterBytes);
  const reverse = { ownerId: recipientId, recipientId: ownerId };
  assert.equal(f.move(reverse).totalBytes, plan.totalBytes);
  assert.equal(f.store.readProjectQuota(a).totalBytes, plan.totalBytes);
  assert.deepEqual(identities(), originals);
});

test('already spent daily saves stay with the original payer through later saves, return and deletion', async t => {
  const f = await fixture(t, { maxAutoSaves: 3 });
  f.move();
  f.files.set('note.txt', 'After transfer');
  f.save(a, 3);
  f.files.set('note.txt', 'Second save');
  f.save(b, 4);
  f.files.set('note.txt', 'At the limit');
  assert.throws(() => f.save(b, 5), { code: 'daily-limit' });
  f.move({ ownerId: recipientId, recipientId: ownerId });
  assert.throws(() => f.save(a, 5), { code: 'daily-limit' });
  const { deletionToken } = f.store.previewProjectDeletion(a, projectId);
  f.store.deleteProject(a, { projectId, expectedRevision: 5, operationId: 'remove', deletionToken });
  const charges = f.db.prepare('SELECT owner_id, used FROM latex_deleted_project_saves ORDER BY owner_id').all();
  assert.deepEqual(charges.map(row => [row.owner_id, row.used]), [[ownerId, 3], [recipientId, 2]]);
});

test('private reservations count towards the exact recipient ceiling and unresolved project uploads prevent transfer', async t => {
  const f = await fixture(t, { assets: true });
  const remaining = 100_000_000 - f.inspect().recipient.afterBytes;
  for (let i = 0; i < 3; i++) f.asset('side', 'reserved-' + i, 32_000_000, false);
  f.asset('side', 'last', remaining - 96_000_000, false);
  const full = f.inspect();
  assert.equal(full.recipient.afterBytes, 100_000_000);
  f.asset('side', 'over', 1, false);
  assert.throws(() => f.move(), { code: 'account-quota-limit' });
  f.db.exec("DELETE FROM latex_private_assets WHERE id = 'over'");
  f.asset(projectId, 'upload', 1, false);
  assert.throws(() => f.move(), { code: 'transfer-unsupported' });
  f.db.exec("DELETE FROM latex_private_assets WHERE id = 'upload'");
  assert.deepEqual(f.move(), full);
  assert.equal(f.store.readProjectQuota(b).totalBytes, 100_000_000);
});

test('retained and working physical allowances use independent exact byte boundaries', async t => {
  const f = await fixture(t, { metering: 'measured' });
  const { afterRetainedBytes, afterDraftBytes } = f.inspect().recipient;
  assert.throws(() => f.inspect({ maxStoredBytes: afterRetainedBytes - 1 }), { code: 'account-quota-limit' });
  assert.throws(() => f.move({ maxWorkingDraftBytes: afterDraftBytes - 1 }), { code: 'working-draft-limit' });
  f.move({ maxStoredBytes: afterRetainedBytes, maxWorkingDraftBytes: afterDraftBytes });
});

test('the recipient allocation preserves an existing temporary clock, rejects expiration and advances generations', async t => {
  const f = await fixture(t, { assets: 'large' });
  const plan = f.inspect();
  assert.equal(plan.previousState, 'temporary');
  assert.equal(plan.state, 'temporary');
  assert.equal(plan.persisted.since, day);
  const expiresAt = day + 30 * 86_400_000;
  assert.throws(() => f.move({ now: expiresAt }), { code: 'transfer-unsupported' });
  assert.deepEqual(f.move({ now: expiresAt - 1 }), plan);
  const reverse = { now: expiresAt - 1, ownerId: recipientId, recipientId: ownerId };
  const returned = f.move(reverse);
  assert.equal(returned.persisted.since, day);
  assert.ok(returned.persisted.generation > plan.persisted.generation);
  assert.ok(f.inspect().persisted.generation > returned.persisted.generation);
  assert.throws(() => f.inspect({ now: expiresAt }), { code: 'transfer-unsupported' });
});

test('rejects stale approvals, broken physical roots and unverified memberships before any ownership change', async t => {
  const f = await fixture(t, { assets: true });
  const plan = f.inspect();
  assert.throws(() => f.inspect({ recipientId: ownerId }), { code: 'transfer-unavailable' });
  assert.throws(() => f.inspect({ recipientId: 'reader' }), { code: 'transfer-unavailable' });
  assert.throws(() => f.inspect({ ownerId: 'reader' }), { code: 'transfer-unavailable' });
  assert.throws(() => f.move({ quotaUsagePilot: { accountIds: [ownerId] } }), { code: 'transfer-unsupported' });
  const corrupt = (sql) => f.execute(() => {
    f.db.exec(sql);
    assert.throws(() => transferProjectStore(f.db, f.opts), { code: 'transfer-storage-unavailable' });
  }, false);
  corrupt("UPDATE latex_snapshots SET payload = zeroblob(byte_length) WHERE project_id = 'shared' AND revision = 1");
  corrupt('UPDATE latex_working_drafts SET payload = zeroblob(byte_length)');
  corrupt("UPDATE latex_working_drafts SET owner_id = 'reader'");
  corrupt("UPDATE latex_private_assets SET sha256 = lower(hex(randomblob(32))) WHERE id = 'current'");
  corrupt('DELETE FROM latex_working_draft_asset_refs');
  corrupt("DELETE FROM latex_private_asset_snapshot_refs WHERE asset_id = 'earlier'");
  corrupt('DELETE FROM latex_quota_inline_working_items');
  assert.deepEqual(f.inspect(), plan);
  f.files.set('new.txt', 'A different working draft.');
  f.store.saveWorkingDraft(b, projectId, f.base, f.draftDigest, f.bytes);
  assert.throws(() => f.move({ verifyPlan(result) {
    assert.notEqual(result.draftDigest, plan.draftDigest);
    throw Object.assign(new Error('stale confirmation'), { code: 'transfer-changed' });
  } }), { code: 'transfer-changed' });
  assert.equal(f.inspect().ownerId, ownerId);
  assert.deepEqual(f.store.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true }).update, f.bytes());
});

test('a failed lifecycle write rolls the already moved memberships, storage and draft back with the enclosing transaction', async t => {
  const f = await fixture(t);
  const before = f.inspect();
  f.db.exec(`CREATE TRIGGER stop_move BEFORE INSERT ON latex_project_lifecycle_projects
    WHEN NEW.project_id = 'shared' AND NEW.owner_id = 'recipient' BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
  assert.throws(() => f.move(), /injected failure/u);
  assert.deepEqual(f.inspect(), before);
  assert.deepEqual(f.store.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true }).update, f.bytes());
});

test('a rollback keeps the older physical head, newer project revision and its own independent draft', async t => {
  const f = await fixture(t);
  const fourth = f.save(a, 3);
  assert.equal(f.store.deleteSnapshot(a, fourth), true);
  const beforeDraft = f.inspect();
  assert.equal(beforeDraft.revision, 5);
  assert.equal(beforeDraft.snapshotRevision, 3);
  assert.equal(beforeDraft.snapshotId, f.head.snapshotId);
  assert.equal(beforeDraft.draftDigest, null);
  f.files.set('later.tex', 'New draft after rollback');
  const draft = f.store.saveWorkingDraft(a, projectId, { headRevision: 5, snapshotId: f.head.snapshotId }, undefined, f.bytes);
  const moved = f.move();
  assert.equal(moved.snapshotId, f.head.snapshotId);
  assert.equal(moved.draftDigest, draft);
  assert.equal(moved.revision, 5);
  const after = f.store.readHead(b, { projectId });
  assert.equal(after.snapshot.snapshotId, f.head.snapshotId);
  assert.equal(after.snapshot.snapshotRevision, 3);
  assert.deepEqual(f.store.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true }).update, f.bytes());
  f.save(b, 5);
  const returned = f.move({ ownerId: recipientId, recipientId: ownerId });
  assert.equal(returned.snapshotRevision, 6);
  assert.equal(returned.draftDigest, null);
});

test('a rollback with a draft still on the discarded base must not discard those edits', async t => {
  const f = await fixture(t);
  assert.equal(f.store.deleteSnapshot(a, f.head), true);
  assert.throws(() => f.move(), { code: 'transfer-storage-unavailable' });
  const draft = f.db.prepare('SELECT owner_id, digest, payload FROM latex_working_drafts WHERE project_id = ?').get(projectId);
  assert.equal(draft.owner_id, ownerId);
  assert.equal(draft.digest, f.draftDigest);
  assert.deepEqual(draft.payload, f.bytes());
});

test('task, proposal and evidence charges move together while the historical actor stays unchanged', async t => {
  const f = await fixture(t);
  f.db.exec(`INSERT INTO latex_ai_tasks (project_id, task_id, owner_id, actor_id, create_operation, create_digest, byte_length, waiting_task)
      VALUES ('shared', 1, 'original', 'original', 'create', 'digest', 1024, '{}'),
             ('side', 1, 'recipient', 'recipient', 'other', 'other-digest', 1024, '{}');
    INSERT INTO latex_ai_task_proposals VALUES ('shared', 1, 1, 'proposal', 'digest', '2026-12-12', 256, '{}');
    INSERT INTO latex_cloud_task_evidence
      (project_id, task_id, id, thread_id, owner_id, actor_id, operation_id, digest, payload, byte_length, receipt)
      VALUES ('shared', 1, 1, 1, 'original', 'original', 'share', 'digest', '{}', 64, '{}'),
             ('side', 1, 1, 1, 'recipient', 'recipient', 'share', 'digest', '{}', 511937, '{}');`);
  assert.throws(() => f.move(), { code: 'account-quota-limit' });
  f.db.exec("UPDATE latex_cloud_task_evidence SET byte_length = 511936 WHERE project_id = 'side'");
  const plan = f.move();
  assert.deepEqual(plan.discussion, { tasks: 1, taskBytes: 1024, proposalBytes: 256, evidenceBytes: 64, reviews: 0, reviewBytes: 0 });
  for (const table of ['latex_ai_tasks', 'latex_cloud_task_evidence']) {
    const { owner_id, actor_id } = f.db.prepare(`SELECT owner_id, actor_id FROM ${table} WHERE project_id = ?`).get(projectId);
    assert.equal(owner_id, recipientId);
    assert.equal(actor_id, ownerId);
  }
});

test('project transfer counts retained proposal bytes once against the new owner at the exact limit', async t => {
  const f = await fixture(t);
  f.db.exec(`INSERT INTO latex_ai_tasks (project_id, task_id, owner_id, actor_id, create_operation, create_digest, byte_length, waiting_task)
      VALUES ('shared', 1, 'original', 'original', 'create', 'digest', 1024, '{}'),
             ('side', 1, 'recipient', 'recipient', 'other', 'other-digest', 1024, '{}');
    INSERT INTO latex_ai_task_proposals VALUES
      ('shared', 1, 1, 'first', 'digest', '2026-12-12', 300000, '{}'),
      ('shared', 1, 2, 'second', 'digest', '2026-12-13', 300000, '{}'),
      ('side', 1, 1, 'other', 'digest', '2026-12-12', 3400001, '{}');`);
  assert.throws(() => f.move(), { code: 'account-quota-limit' });
  f.db.exec("UPDATE latex_ai_task_proposals SET byte_length = 3400000 WHERE project_id = 'side'");
  const plan = f.move();
  assert.equal(plan.discussion.proposalBytes, 600000);
  assert.equal(f.db.prepare(`SELECT sum(s.byte_length) AS charged FROM latex_ai_tasks t
    JOIN latex_ai_task_proposals s USING (project_id, task_id) WHERE t.owner_id = ?`).get(recipientId).charged, 4000000);
});

test('disabled private access, unresolved writes and retired object records cannot be silently adopted', async t => {
  const f = await fixture(t, { assets: true });
  const before = f.inspect();
  assert.throws(() => f.inspect({ privateAssetAuthority: undefined }), { code: 'transfer-unsupported' });
  assert.throws(() => f.inspect({ readOnly: true }), { code: 'transfer-unsupported' });
  f.execute(() => {
    f.db.prepare('INSERT INTO latex_private_asset_write_attempts VALUES (?, ?, ?)').run('r'.repeat(43), 'current', day);
    assert.throws(() => transferProjectStore(f.db, f.opts), { code: 'transfer-unsupported' });
  }, false);
  f.execute(() => {
    f.db.prepare('INSERT INTO latex_private_upload_closures VALUES (?, ?, ?)').run('draft', sha('draft'), day);
    f.db.exec(`INSERT INTO latex_private_confirmed_attachment_seals
      SELECT id, project_id, 'original', r2_version, etag FROM latex_private_assets WHERE id = 'draft'`);
    assert.throws(() => transferProjectStore(f.db, f.opts), { code: 'transfer-unsupported' });
  }, false);
  assert.deepEqual(f.inspect(), before);
});

test('recipient previews account for the long-term boundary and warn if a different project becomes temporary', async t => {
  const f = await fixture(t, { assets: true });
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  Y.applyUpdate(doc, f.store.readHead(b, { projectId: 'side' }).snapshot.payload);
  const files = doc.getMap('files');
  const toLimit = 50_000_000 - f.inspect().currentBytes - f.store.readProjectQuota(b).currentBytes;
  files.set('one.png', f.asset('side', 'one', 25_000_000));
  files.set('two.png', f.asset('side', 'two', toLimit - 25_000_000));
  const save = revision => f.store.commitSnapshot(b, { projectId: 'side', expectedRevision: revision,
    operationId: 'side-' + revision, payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
  save(1);
  const exact = f.inspect();
  assert.equal(exact.state, 'kept');
  assert.equal(exact.recipient.afterKeptBytes, 50_000_000);
  files.get('main.tex').insert(0, 'x');
  save(2);
  const later = f.inspect();
  assert.equal(later.state, 'temporary');
  assert.equal(later.recipient.temporaryChange, false);
  // A previously indexed account may have no confirmed edits since enrollment.
  f.db.exec("UPDATE latex_project_lifecycle_projects SET last_edited_ordinal = 0 WHERE project_id = 'side'");
  const moved = f.move();
  assert.equal(moved.state, 'kept');
  assert.equal(moved.recipient.temporaryChange, true);
  const phases = f.db.prepare('SELECT project_id, state FROM latex_project_lifecycle_projects ORDER BY project_id').all();
  assert.deepEqual(phases.map(row => [row.project_id, row.state]), [['shared', 'kept'], ['side', 'temporary']]);
});

test('an expired request disappears from both signed catalogs and cannot transfer a project or replay consent', async t => {
  const { store, advance } = await fixture(t);
  const status = (account) => {
    const { projects } = store.listProjects(account);
    store.catalogTransfers(account.accountId, projects);
    return projects.find(row => row.id === projectId)?.transfer;
  };
  const act = (actor, body) => store.projectTransfer(actor, projectId, body, () => true);
  const memberId = store.listProjectSharing(a, projectId).members.find(row => row.role === 'editor').removalId;
  const { fingerprint } = act(a, { action: 'preview', memberId });
  const offer = { action: 'offer', memberId, fingerprint };
  const { id } = act(a, offer);
  advance(7 * 86400_000 - 1);
  assert.equal(status(a), 'offered');
  assert.equal(status(b), 'incoming');
  assert.equal(status({ accountId: 'reader' }), undefined);
  assert.equal(act(b).fingerprint, fingerprint);
  advance(1);
  assert.equal(status(a), 'available');
  assert.equal(status(b), undefined);
  assert.throws(() => act(b, { action: 'accept', id, fingerprint }), { code: 'transfer-changed' });
  assert.throws(() => act(a, offer), { code: 'transfer-changed' });
  assert.equal(store.projectRole(a, projectId), 'owner');
});
