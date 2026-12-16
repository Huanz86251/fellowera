import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { prepareLatexWorkingDrafts } from '../../scripts/latex-account-working-drafts.mjs';
import { openLatexCloudStore, roomSnapshotFormat } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const title = 'Account source usage fixture';
const main = 'main.tex';
const sharedImage = Uint8Array.of(1, 3, 5, 7, 9);
const firstText = '旧稿 · XeLaTeX\n';
const secondText = '第二次修订 😀\n';
const notes = 'Draft only notes.\n';
const utf8 = text => Buffer.byteLength(text, 'utf8');

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'latex-quota-usage-'));
  const database = join(directory, 'quota.sqlite');
  const stores = [];
  const docs = [];
  const now = () => 1_800_000_000_000;
  const sessions = openLatexAccountSessions(database, now);
  t.after(() => {
    for (const store of stores) store.close();
    for (const doc of docs) doc.destroy();
    sessions.close();
    rmSync(directory, { recursive: true, force: true });
  });
  function browser(subject) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const signed = sessions.completeLogin(token, { issuer: 'https://identity.quota.invalid', subject, displayName: subject }, { state });
    return { principal: sessions.principal(signed), sessionDigest: accountSessionDigest(signed) };
  }
  const signIn = subject => browser(subject).principal;
  function open(quotaUsagePilot, privateAssetAuthority) {
    const store = openLatexCloudStore(database, { now, quotaUsagePilot, privateAssetAuthority, maxAutoSaves: 100 });
    stores.push(store);
    return store;
  }
  function newDoc(value = firstText) {
    const doc = new Y.Doc();
    docs.push(doc);
    putProject(doc, { title, main, engine: 'xelatex', files: { [main]: value, 'figure.png': sharedImage } });
    return doc;
  }
  function save(store, actor, projectId, expectedRevision, doc, suffix = '') {
    return store.commitSnapshot(actor, { projectId, operationId: 'quota-edit-' + expectedRevision + suffix, expectedRevision,
      payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  }
  function provision(store, owner, editor, projectId, doc) {
    return store.provisionProject({ projectId, ownerId: owner.accountId, title, payload: Y.encodeStateAsUpdate(doc),
      members: editor ? [{ accountId: editor.accountId, role: 'editor' }] : [] }).receipt;
  }
  return { database, now, signIn, browser, open, newDoc, save, provision };
}

function replaceMain(doc, value) {
  const text = doc.getMap('files').get(main);
  doc.transact(() => {
    text.delete(0, text.length);
    text.insert(0, value);
  });
}

function counts(usage) {
  const { currentBytes, historyBytes, workingBytes, totalBytes } = usage;
  return { currentBytes, historyBytes, workingBytes, totalBytes };
}

test('the first shared private reservation indexes an exact legacy draft without rewriting it', t => {
  const f = fixture(t);
  const owner = f.signIn('owner');
  const { principal: editor, sessionDigest } = f.browser('editor');
  const pilot = { accountIds: [owner.accountId, editor.accountId], enforce: true };
  const doc = f.newDoc();
  const beforePrivate = f.open(pilot);
  const initial = f.provision(beforePrivate, owner, editor, 'paper', doc);
  const base = { headRevision: 1, snapshotId: initial.snapshotId };
  doc.getMap('files').set('notes.txt', new Y.Text(notes));
  const legacyPayload = Y.encodeStateAsUpdate(doc);
  const legacyDigest = beforePrivate.saveWorkingDraft(editor, 'paper', base, undefined, () => legacyPayload);
  const initialEditorUsage = beforePrivate.readProjectQuota(editor);
  const authority = createPrivateAssetAuthority({
    controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: ['paper'],
  }, { now: f.now, audience: 'https://account.quota.invalid' });
  const store = f.open(pilot, authority);
  const ownerUsage = store.readProjectQuota(owner);
  const db = new DatabaseSync(f.database);
  t.after(() => db.close());
  const draft = db.prepare("SELECT * FROM latex_working_drafts WHERE project_id = 'paper'");
  const marker = db.prepare("SELECT digest FROM latex_working_draft_asset_index WHERE project_id = 'paper'");
  const exactDraft = draft.get();
  assert.deepEqual(exactDraft.payload, legacyPayload);
  assert.equal(marker.get(), undefined);
  assert.equal(ownerUsage.workingBytes, utf8(notes));

  const byteLength = 6_000_000;
  const path = 'private-figure.bin';
  const sha256 = createHash('sha256').update(path).digest('hex');
  const reserve = () => store.privateAssets.reserveUpload(editor, sessionDigest, 'paper', 1,
    'editor-first-private-object', { path, byteLength, sha256, snapshotId: initial.snapshotId });
  const insertMarker = db.prepare("INSERT INTO latex_working_draft_asset_index VALUES ('paper', ?)");
  const staleDigest = '0'.repeat(64);
  insertMarker.run(staleDigest);
  assert.throws(reserve, { code: 'quota-objects-unavailable', reason: 'working-index' });
  assert.equal(marker.get().digest, staleDigest);
  db.exec("DELETE FROM latex_working_draft_asset_index WHERE project_id = 'paper'");

  db.exec(`CREATE TRIGGER reject_private_reservation BEFORE INSERT ON latex_private_assets
    BEGIN SELECT RAISE(ABORT, 'simulated reservation rollback'); END`);
  assert.throws(reserve, /simulated reservation rollback/);
  assert.equal(marker.get(), undefined);
  assert.deepEqual(draft.get(), exactDraft);
  db.exec('DROP TRIGGER reject_private_reservation');

  const reservation = reserve();
  assert.equal(reservation.status, 201);
  assert.deepEqual(reserve(), { ...reservation, status: 200 });
  assert.deepEqual(draft.get(), exactDraft);
  assert.equal(marker.get().digest, legacyDigest);
  const withReservation = store.readProjectQuota(owner);
  assert.equal(withReservation.totalBytes, ownerUsage.totalBytes + byteLength);
  assert.equal(withReservation.unrootedBytes, byteLength);
  assert.equal(withReservation.workingBytes, utf8(notes));
  assert.deepEqual(store.readProjectQuota(editor), initialEditorUsage);

  const { uploadId } = reservation;
  const upload = scope => store.privateAssets.uploadDecision(editor, sessionDigest, { uploadId, ...scope });
  const { intent, ...data } = upload({ action: 'authorize-confirm' });
  assert.ok(upload({ action: 'commit-upload', intent, observed: { ...data, r2Version: 'fixture-version', etag: sha256.slice(0, 32) } }));
  doc.getMap('files').set(path, { kind: 'private-asset-v1', assetId: uploadId, bytes: byteLength, sha256 });
  const saved = f.save(store, editor, 'paper', 1, doc);
  assert.equal(saved.snapshotRevision, 2);
  const afterSave = store.readProjectQuota(owner);
  assert.equal(afterSave.totalBytes, withReservation.totalBytes);
  assert.equal(afterSave.currentBytes, withReservation.totalBytes);
  assert.equal(afterSave.workingBytes, 0);
  assert.equal(afterSave.unrootedBytes, 0);
  assert.deepEqual(store.readProjectQuota(editor), initialEditorUsage);
});

test('snapshot release reuses working coverage only for the same submitted bytes and draft row', t => {
  const f = fixture(t);
  const owner = f.signIn('owner');
  const store = f.open();
  const doc = f.newDoc();
  const initial = f.provision(store, owner, undefined, 'paper', doc);
  const base = { headRevision: 1, snapshotId: initial.snapshotId };
  const files = doc.getMap('files');
  const missingDraft = Y.encodeStateAsUpdate(doc);
  files.set('notes.txt', new Y.Text(notes));
  const pending = Y.encodeStateAsUpdate(doc);
  store.saveWorkingDraft(owner, 'paper', base, undefined, () => pending);
  const digest = value => createHash('sha256').update(value).digest('hex');
  files.set('confirmed.txt', new Y.Text('Also save this additional edit.'));
  const candidate = Y.encodeStateAsUpdate(doc);
  files.set('next.txt', new Y.Text('Still pending in a later draft.'));
  const nextDraft = Y.encodeStateAsUpdate(doc);

  const db = new DatabaseSync(f.database);
  t.after(() => db.close());
  const row = db.prepare("SELECT digest FROM latex_working_drafts WHERE project_id = 'paper'");
  const replace = db.prepare("UPDATE latex_working_drafts SET digest = ?, byte_length = ?, payload = ? WHERE project_id = 'paper'");
  let validations = 0;
  const drafts = prepareLatexWorkingDrafts(db, { validateCoverage(bytes, readDraft) {
    validations++;
    if (bytes === candidate && digest(readDraft()) === digest(pending)) return;
    throw Object.assign(new Error('The inspected state does not cover the draft.'), { code: 'snapshot-head-not-covered' });
  } });

  for (const scenario of ['matching', 'different candidate', 'different working draft']) {
    db.exec('BEGIN IMMEDIATE');
    try {
      validations = 0;
      const coverage = drafts.requireCoverage('paper', base.snapshotId, digest(candidate), candidate);
      assert.equal(validations, 1);
      if (scenario === 'different working draft') replace.run(digest(nextDraft), nextDraft.byteLength, nextDraft);
      const submitted = scenario === 'different candidate' ? missingDraft : candidate;
      drafts.releaseCovered('paper', digest(submitted), submitted, coverage);
      if (scenario === 'matching') {
        assert.equal(validations, 1);
        assert.equal(row.get(), undefined);
      } else {
        assert.equal(validations, 2);
        assert.equal(row.get().digest, digest(scenario === 'different working draft' ? nextDraft : pending));
      }
    } finally { db.exec('ROLLBACK'); }
  }
});

test('an exact quota restore retry survives an unavailable inventory', t => {
  const f = fixture(t);
  const owner = f.signIn('owner');
  const other = f.signIn('other account');
  const pilot = { accountIds: [owner.accountId], enforce: true };
  const store = f.open(pilot);
  const initial = f.provision(store, owner, undefined, 'paper', f.newDoc());
  const db = new DatabaseSync(f.database);
  try {
    const start = f.now() - 30 * 86_400_000;
    assert.equal(db.prepare(`UPDATE latex_project_lifecycle_projects SET state='temporary', temporary_since=?, recovery_days=7
      WHERE owner_id=? AND project_id='paper'`).run(start, owner.accountId).changes, 1);
    const action = { type: 'restore', projectId: 'paper', priority: 0 };
    const preview = store.previewProjectQuotaChange(owner, action);
    assert.equal(preview.kind, 'preview');
    const confirmation = { action, expectedGeneration: preview.generation, previewToken: preview.token, operationId: 'restore-paper' };
    const applied = store.applyProjectQuotaChange(owner, confirmation);
    assert.equal(applied.kind, 'applied');
    assert.equal(applied.replayed, false);

    const priority = { type: 'priority', projectId: 'paper', priority: 1 };
    const fresh = store.previewProjectQuotaChange(owner, priority);
    assert.equal(fresh.kind, 'preview');
    // A deletion from an older service has no private retirement coverage.
    db.prepare('INSERT INTO latex_deleted_projects (project_id,owner_id,revision,operation_id) VALUES (?,?,?,?)')
      .run('legacy-deleted', owner.accountId, 1, 'legacy-delete');
    const reopened = f.open(pilot);
    assert.equal(reopened.readProjectQuota(owner).releaseCoverage, 'legacy-unverified');

    assert.deepEqual(reopened.applyProjectQuotaChange(owner, confirmation), { ...applied, replayed: true });
    assert.deepEqual(reopened.applyProjectQuotaChange(owner, { ...confirmation, action: { ...action, priority: 1 } }),
      { kind: 'operation-conflict' });
    assert.throws(() => reopened.applyProjectQuotaChange(other, confirmation), { code: 'access-denied' });
    assert.throws(() => reopened.applyProjectQuotaChange(owner, { action: priority, expectedGeneration: fresh.generation,
      previewToken: fresh.token, operationId: 'new-priority' }), { code: 'quota-objects-unavailable' });
    assert.equal(db.prepare('SELECT count(*) AS count FROM latex_project_lifecycle_operations WHERE owner_id=?')
      .get(owner.accountId).count, 1);
    assert.equal(reopened.readHead(owner, { projectId: 'paper' }).snapshot.snapshotId, initial.snapshotId);
  } finally { db.close(); }
});

test('verified owner source usage deduplicates current, retained, and working content in real Cloud Store writes', t => {
  const f = fixture(t);
  const owner = f.signIn('manuscript owner');
  const editor = f.signIn('collaborator');
  const outsider = f.signIn('another account');
  const pilot = { accountIds: [owner.accountId] };
  const doc = f.newDoc();
  const old = f.open();
  const initial = f.provision(old, owner, editor, 'paper', doc);
  f.provision(old, outsider, undefined, 'other-paper', f.newDoc('Private outside this billing account.'));
  assert.equal(old.readQuotaSourceUsage, undefined);

  const store = f.open(pilot);
  assert.throws(() => store.readQuotaSourceUsage(editor), { code: 'access-denied' });
  assert.throws(() => store.rebuildQuotaSourceUsage({ ...owner, projectId: 'paper' }), { code: 'access-denied' });
  assert.throws(() => store.readQuotaSourceUsage(owner), { code: 'quota-source-unavailable' });
  assert.deepEqual(store.rebuildQuotaSourceUsage(owner), { complete: true, roots: 1, bytes: initial.byteLength });
  assert.deepEqual(store.rebuildQuotaSourceUsage(owner), { complete: true, roots: 0, bytes: 0 });
  const before = store.readQuotaSourceUsage(owner);
  assert.deepEqual(before.projects.map(project => project.projectId), ['paper']);
  assert.equal(before.totalBytes, utf8(firstText) + sharedImage.length);

  replaceMain(doc, secondText);
  const second = f.save(store, editor, 'paper', 1, doc);
  assert.equal(second.snapshotRevision, 2);
  const base = { headRevision: 2, snapshotId: second.snapshotId };
  doc.getMap('files').set('notes.md', notes);
  store.saveWorkingDraft(editor, 'paper', base, undefined, () => Y.encodeStateAsUpdate(doc));
  const measured = store.readQuotaSourceUsage(owner);
  const currentBytes = utf8(secondText) + sharedImage.length;
  assert.deepEqual(counts(measured), { currentBytes, historyBytes: utf8(firstText), workingBytes: utf8(notes),
    totalBytes: currentBytes + utf8(firstText) + utf8(notes) });
  assert.deepEqual(counts(measured.projects[0]), counts(measured));
  assert.notEqual(measured.projects[0].logicalDigest, before.projects[0].logicalDigest);

  const legacyWrite = 'Changed by a listener without the quota measurement pilot.';
  doc.getMap('files').set('notes.md', legacyWrite);
  const previous = store.loadRoomState('paper', { includeHead: true, includeWorkingDraft: true }).workingDigest;
  old.saveWorkingDraft(editor, 'paper', base, previous, () => Y.encodeStateAsUpdate(doc));
  assert.throws(() => store.readQuotaSourceUsage(owner), { code: 'quota-source-unavailable' });
  assert.equal(store.rebuildQuotaSourceUsage(owner).roots, 1);
  assert.equal(store.readQuotaSourceUsage(owner).workingBytes, utf8(legacyWrite));

  f.save(store, editor, 'paper', 2, doc);
  const reopened = f.open(pilot);
  assert.deepEqual(counts(reopened.readQuotaSourceUsage(owner)), { currentBytes: currentBytes + utf8(legacyWrite),
    historyBytes: utf8(firstText), workingBytes: 0, totalBytes: currentBytes + utf8(firstText) + utf8(legacyWrite) });
  reopened.releaseHistoricalSnapshot(owner, { projectId: 'paper', snapshotId: initial.snapshotId });
  assert.equal(reopened.readQuotaSourceUsage(owner).totalBytes, currentBytes + utf8(legacyWrite));
  const db = new DatabaseSync(f.database, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT 1 FROM latex_quota_inline_snapshots WHERE snapshot_id = ?').get(initial.snapshotId), undefined);
  } finally { db.close(); }
});

test('a failed source inventory write rolls back the new save and keeps the original head available', t => {
  const f = fixture(t);
  const owner = f.signIn('owner');
  const selected = f.open({ accountIds: [owner.accountId] });
  const doc = f.newDoc();
  const initial = f.provision(selected, owner, undefined, 'paper', doc);
  const before = selected.readQuotaSourceUsage(owner);
  const db = new DatabaseSync(f.database);
  try {
    db.exec(`CREATE TRIGGER reject_usage_write BEFORE INSERT ON latex_quota_inline_snapshot_items
      BEGIN SELECT RAISE(ABORT, 'simulated quota inventory write failure'); END`);
    replaceMain(doc, secondText);
    assert.throws(() => f.save(selected, owner, 'paper', 1, doc), /simulated quota inventory/);
    assert.deepEqual(selected.readQuotaSourceUsage(owner), before);
    assert.equal(selected.readHead(owner, { projectId: 'paper' }).snapshot.snapshotId, initial.snapshotId);
    db.exec('DROP TRIGGER reject_usage_write');
    assert.equal(f.save(selected, owner, 'paper', 1, doc).snapshotRevision, 2);
  } finally { db.close(); }
});

test('rebuild batches retained roots and measures old non-file payloads conservatively', t => {
  const f = fixture(t);
  const owner = f.signIn('owner');
  const old = f.open();
  const sources = [];
  for (let index = 0; index < 9; index++) {
    const text = 'Project data ' + index;
    sources.push(text);
    f.provision(old, owner, undefined, 'project-' + index, f.newDoc(text));
  }
  const olderPayload = new Uint8Array([1, 5, 9, 3]);
  const legacyDoc = f.newDoc('The replacement drops these original files.');
  f.provision(old, owner, undefined, 'older-paper', legacyDoc);
  old.commitSnapshot(owner, { projectId: 'older-paper', operationId: 'legacy-opaque', expectedRevision: 1, payload: olderPayload });
  const selected = f.open({ accountIds: [owner.accountId] });
  assert.throws(() => selected.readQuotaSourceUsage(owner), { code: 'quota-source-unavailable' });
  const first = selected.rebuildQuotaSourceUsage(owner);
  assert.equal(first.roots, 8);
  assert.equal(first.complete, false);
  const second = selected.rebuildQuotaSourceUsage(owner);
  assert.equal(second.roots, 2);
  assert.equal(second.complete, true);
  const before = selected.readQuotaSourceUsage(owner);
  const oldFiles = utf8('The replacement drops these original files.') + sharedImage.length;
  const visible = sources.reduce((sum, text) => sum + utf8(text) + sharedImage.length, 0);
  assert.deepEqual(counts(before), { currentBytes: visible + olderPayload.length, historyBytes: oldFiles, workingBytes: 0,
    totalBytes: visible + olderPayload.length + oldFiles });

  const raw = new Y.Doc();
  t.after(() => raw.destroy());
  raw.getText('source').insert(0, 'Earlier workbench format uses one root.');
  const legacy = Y.encodeStateAsUpdate(raw);
  selected.commitSnapshot(owner, { projectId: 'older-paper', operationId: 'legacy-single-text', expectedRevision: 2,
    payload: legacy, format: roomSnapshotFormat });
  const oldRoot = selected.readQuotaSourceUsage(owner).projects.find(({ projectId }) => projectId === 'older-paper');
  assert.equal(oldRoot.currentBytes, legacy.byteLength);
  assert.equal(oldRoot.historyBytes, oldFiles + olderPayload.length);
});
