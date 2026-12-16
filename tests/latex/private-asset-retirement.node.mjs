import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as Y from 'yjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { latexPrivateRetirementSchema, prepareLatexPrivateRetirement } from '../../scripts/latex-account-private-retirement.mjs';
import { accountCheckpointOwner, accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { addFiles } from '../../src/latex/project.js';

const projectId = 'ordinary-project';
const startTime = 1_800_000_000_000;
const sha = value => createHash('sha256').update(value).digest('hex');
const zero = { objects: 0, bytes: 0, unobservedObjects: 0, unobservedBytes: 0 };

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function fixture(t, { privateAssets = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'latex-private-retirement-'));
  const databasePath = join(dir, 'account.sqlite');
  let time = startTime;
  const now = () => time;
  const sessions = openLatexAccountSessions(databasePath, now);
  function login(subject) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const sessionToken = sessions.completeLogin(token, {
      issuer: 'https://identity.retirement.invalid', subject, displayName: subject,
    }, { state });
    const principal = sessions.principal(sessionToken);
    assert.ok(principal);
    return {
      principal, sessionDigest: accountSessionDigest(sessionToken),
      credential: { kind: 'browser', sessionToken, checkpointOwner: accountCheckpointOwner(sessionToken, principal) },
    };
  }
  const owner = login('Synthetic owner');
  const editor = login('Synthetic editor');
  const ownerId = owner.principal.accountId;
  const editorId = editor.principal.accountId;
  const privateAssetAuthority = privateAssets && createPrivateAssetAuthority({
    controlKey: Buffer.alloc(32, 1), intentKey: Buffer.alloc(32, 2), projectIds: [projectId],
  }, { now, audience: 'https://account.retirement.invalid' });
  const store = openLatexCloudStore(databasePath, {
    now, ...(privateAssets && { privateAssetAuthority, privateCreationPilot: {
      accountIds: [ownerId], maxPendingOwnerBytes: 100_000_000, maxPendingServiceBytes: 100_000_000,
    } }),
  });
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  t.after(() => { db.close(); store.close(); sessions.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec(latexPrivateRetirementSchema);
  const retirement = prepareLatexPrivateRetirement(db, { now });

  function provision(id) {
    const title = 'Synthetic project';
    const { receipt } = store.provisionProject({
      projectId: id, ownerId, title, payload: blankLatexAccountStarter(title),
      members: [{ accountId: editorId, role: 'editor' }],
    });
    return { projectId: id, snapshotId: receipt.snapshotId, revision: receipt.headRevision };
  }

  const pendingTombstone = db.prepare(`
    INSERT INTO latex_deleted_projects (project_id, owner_id, revision, operation_id, creator_id, creation_operation_id)
    SELECT project.id, project.owner_id, project.revision, ?, creation.owner_id, creation.operation_id
    FROM latex_projects AS project LEFT JOIN latex_project_creations AS creation ON creation.project_id = project.id
    WHERE project.id = ?
  `);
  const deletes = ['latex_project_members', 'latex_working_drafts', 'latex_snapshots']
    .map(table => db.prepare('DELETE FROM ' + table + ' WHERE project_id = ?'));
  const remove = db.prepare('DELETE FROM latex_projects WHERE id = ?');

  function retire(request, { journal = true } = {}) {
    return transaction(db, () => {
      const marker = journal && retirement.recordProjectDeletion(request);
      pendingTombstone.run(request.operationId, request.projectId);
      for (const statement of deletes) statement.run(request.projectId);
      assert.equal(remove.run(request.projectId).changes, 1);
      return marker;
    });
  }

  return { db, databasePath, store, owner, ownerId, editor, editorId, retirement, provision, retire, now,
    advance(ms) { time += ms; } };
}

function asset(path, bytes) {
  return { path, bytes, sha256: sha('synthetic metadata ' + path) };
}

function provider(uploadId, { bytes, sha256 }) {
  return { key: 'staged/' + uploadId, bytes, sha256, r2Version: 'native:fixture-' + uploadId, etag: sha256.slice(0, 32) };
}

function confirm(send, uploadId, spec) {
  const observed = provider(uploadId, spec);
  const { intent } = send({ action: 'authorize-confirm', uploadId });
  assert.deepEqual(send({ action: 'commit-upload', uploadId, intent, observed }), { ...observed, assetId: uploadId });
  return observed;
}

function reserve(f, actor, head, operationId, spec, confirmed) {
  const api = f.store.privateAssets;
  const send = input => api.uploadDecision(actor.principal, actor.sessionDigest, input);
  const { uploadId, expiresAt } = api.reserveUpload(actor.principal, actor.sessionDigest, head.projectId, head.revision,
    operationId, { path: spec.path, byteLength: spec.bytes, sha256: spec.sha256, snapshotId: head.snapshotId });
  assert.deepEqual(send({ action: 'authorize-upload', uploadId }), {
    key: 'staged/' + uploadId, bytes: spec.bytes, sha256: spec.sha256,
  });
  return { id: uploadId, expiresAt: Date.parse(expiresAt), spec, observed: confirmed ? confirm(send, uploadId, spec) : null };
}

function headWithHistoricalAndWorkingRoots(f, initial, attachment) {
  const doc = new Y.Doc();
  try {
    const bytes = f.store.readSnapshot(f.owner.principal, initial).payload;
    Y.applyUpdate(doc, bytes);
    const { id: assetId, spec: { path, bytes: fileBytes, sha256 } } = attachment;
    addFiles(doc, { [path]: { kind: 'private-asset-v1', assetId, bytes: fileBytes, sha256 } });
    function commit(expectedRevision) {
      return f.store.commitSnapshot(f.editor.principal, {
        projectId: initial.projectId, operationId: 'edit-' + expectedRevision, expectedRevision,
        payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true,
      });
    }
    const earlier = commit(initial.revision);
    doc.getMap('files').get('main.tex').insert(0, '% Next save\n');
    const current = commit(earlier.headRevision);
    doc.getMap('files').get('main.tex').insert(0, '% Working copy\n');
    f.store.saveWorkingDraft(f.editor.principal, initial.projectId, current, undefined, () => Y.encodeStateAsUpdate(doc));
    return current;
  } finally { doc.destroy(); }
}

function detached(f, operationId, specs, { commit = false } = {}) {
  const title = 'Synthetic imported paper';
  const text = '\\documentclass{article}\n\\begin{document}\nSample.\n\\end{document}\n';
  const api = f.store.privateProjectCreation;
  const { credential } = f.owner;
  const stage = api.reserve(credential, { operationId, manifest: {
    title, main: 'main.tex', engine: 'pdflatex',
    files: [{ path: 'main.tex', kind: 'text', bytes: Buffer.byteLength(text), sha256: sha(text) },
      ...specs.map(spec => ({ kind: 'asset', ...spec }))],
  } });
  const attachments = stage.uploads.map(({ uploadId, path }) => {
    const spec = specs.find(record => record.path === path);
    const observed = confirm(input => api.uploadDecision(credential, input), uploadId, spec);
    return { id: uploadId, expiresAt: 0, spec, observed };
  });
  const project = commit ? api.commit(credential, {
    stageId: stage.stageId, operationId, texts: [{ path: 'main.tex', text }],
  }) : null;
  return { stageId: stage.stageId, attachments, project };
}

function expected(request, attachment, retiredAt = startTime) {
  const { projectId, operationId, revision } = request;
  const { id: objectId, expiresAt: uploadExpiresAt, spec: { bytes, sha256 }, observed } = attachment;
  return {
    objectId, key: 'staged/' + objectId, projectId, bytes, sha256, r2Version: observed?.r2Version ?? null,
    etag: observed?.etag ?? null, uploadExpiresAt, state: observed ? 'pending-observed' : 'pending-unobserved',
    operationId, revision, retiredAt,
  };
}

function count(db, table, id) {
  return db.prepare('SELECT count(*) AS total FROM ' + table + ' WHERE project_id = ?').get(id).total;
}

test('retains a project owner’s observed and unconfirmed uploads once across saved and working references', t => {
  const f = fixture(t);
  const initial = f.provision(projectId);
  const ready = reserve(f, f.editor, initial, 'editor-confirmed', asset('figures/complete.png', 29_000_000), true);
  const head = headWithHistoricalAndWorkingRoots(f, initial, ready);
  const unconfirmed = reserve(f, f.editor, { ...initial, revision: head.headRevision, snapshotId: head.snapshotId },
    'editor-unconfirmed', asset('figures/interrupted.png', 12_054_608), false);
  assert.equal(count(f.db, 'latex_private_assets', projectId), 2);
  assert.equal(count(f.db, 'latex_private_asset_snapshot_refs', projectId), 2);
  assert.equal(count(f.db, 'latex_working_draft_asset_refs', projectId), 1);
  const request = { projectId, ownerId: f.ownerId, operationId: 'delete-ordinary', revision: head.headRevision };
  assert.throws(() => f.retirement.recordProjectDeletion(request), /requires the project deletion transaction/u);
  assert.throws(() => transaction(f.db, () => f.retirement.recordProjectDeletion({ ...request, ownerId: f.editorId })), /does not match/u);
  assert.throws(() => transaction(f.db, () => f.retirement.recordProjectDeletion({ ...request, revision: head.headRevision - 1 })), /does not match/u);
  assert.deepEqual(f.retirement.pendingOwnerUsage(f.ownerId), zero);
  const marker = f.retire(request);
  assert.deepEqual(marker, { ...request, retiredAt: startTime });
  assert.equal(count(f.db, 'latex_private_assets', projectId), 0);
  assert.equal(count(f.db, 'latex_private_asset_snapshot_refs', projectId), 0);
  assert.equal(count(f.db, 'latex_working_draft_asset_refs', projectId), 0);
  assert.deepEqual(f.retirement.pendingOwnerUsage(f.ownerId), {
    objects: 2, bytes: 41_054_608, unobservedObjects: 1, unobservedBytes: 12_054_608,
  });
  assert.deepEqual(f.retirement.pendingOwnerUsage(f.editorId), zero);
  assert.deepEqual(f.retirement.pendingObjects(f.editorId), []);
  const rows = [ready, unconfirmed].map(item => expected(request, item)).sort((a, b) => a.objectId.localeCompare(b.objectId));
  const first = f.retirement.pendingObjects(f.ownerId, { limit: 1 });
  assert.deepEqual(first, rows.slice(0, 1));
  assert.deepEqual(f.retirement.pendingObjects(f.ownerId, { after: first[0].objectId, limit: 1 }), rows.slice(1));
  f.advance(24 * 60 * 60_000);
  assert.ok(f.now() > unconfirmed.expiresAt);
  assert.deepEqual(transaction(f.db, () => f.retirement.recordProjectDeletion(request)), marker);
  assert.throws(() => transaction(f.db, () => f.retirement.recordProjectDeletion({ ...request, operationId: 'other-delete' })), /does not match/u);
  const reopened = new DatabaseSync(f.databasePath, { readOnly: true });
  try {
    const readOnly = prepareLatexPrivateRetirement(reopened, { now: f.now });
    assert.deepEqual(readOnly.pendingObjects(f.ownerId), rows);
    assert.deepEqual(readOnly.pendingOwnerUsage(f.ownerId), f.retirement.pendingOwnerUsage(f.ownerId));
  } finally { reopened.close(); }
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('captures a promoted detached object and later upload while keeping a separate staged part out of the journal', t => {
  const f = fixture(t);
  const original = asset('figures/import.png', 20_527_304);
  const adopted = detached(f, 'creation-with-binary', [original], { commit: true });
  const independent = detached(f, 'separate-staging', [original]);
  assert.notEqual(adopted.attachments[0].id, independent.attachments[0].id);
  const id = adopted.project.projectId;
  const snapshotId = f.db.prepare('SELECT head_snapshot_id AS id FROM latex_projects WHERE id = ?').get(id).id;
  const later = reserve(f, f.owner, { projectId: id, revision: 1, snapshotId }, 'later-upload',
    asset('figures/later.png', 20_527_304), true);
  const request = { projectId: id, ownerId: f.ownerId, operationId: 'delete-import', revision: 1 };
  f.retire(request);

  assert.deepEqual(f.retirement.pendingOwnerUsage(f.ownerId), {
    objects: 2, bytes: 41_054_608, unobservedObjects: 0, unobservedBytes: 0,
  });
  const stored = f.retirement.pendingObjects(f.ownerId);
  for (const attachment of [...adopted.attachments, later]) {
    assert.deepEqual(stored.find(row => row.objectId === attachment.id), expected(request, attachment));
  }
  assert.equal(count(f.db, 'latex_private_assets', id), 0);
  assert.equal(count(f.db, 'latex_private_creation_projects', id), 0);
  const detachedRows = f.db.prepare(`
    SELECT part.id, part.bytes, stage.promoted_project_id AS promoted
    FROM latex_private_creation_parts AS part JOIN latex_private_creation_stages AS stage ON stage.id = part.stage_id
    WHERE stage.owner_id = ?
  `).all(f.ownerId).map(row => ({ ...row }));
  assert.ok(detachedRows.some(row => row.id === adopted.attachments[0].id && row.promoted === id));
  assert.deepEqual(detachedRows.filter(row => row.promoted === null), [
    { id: independent.attachments[0].id, bytes: original.bytes, promoted: null },
  ]);
  assert.ok(!stored.some(row => row.objectId === independent.attachments[0].id));
});

test('rolls back asset retirement, the deletion tombstone and the old project after a late SQLite failure', t => {
  const f = fixture(t);
  const initial = f.provision(projectId);
  const ready = reserve(f, f.owner, initial, 'known-upload', asset('figures/known.png', 1_024), true);
  const request = { projectId, ownerId: f.ownerId, operationId: 'retry-delete', revision: initial.revision };
  f.db.exec(`
    CREATE TRIGGER fixture_fail_after_cascade AFTER DELETE ON latex_projects
    WHEN EXISTS (SELECT 1 FROM latex_private_asset_retirements WHERE project_id = OLD.id)
      AND NOT EXISTS (SELECT 1 FROM latex_private_assets WHERE project_id = OLD.id)
    BEGIN SELECT RAISE(ABORT, 'fixture failure after cascade'); END;
  `);
  assert.throws(() => f.retire(request), /fixture failure after cascade/u);
  for (const table of ['latex_private_asset_retirements', 'latex_private_asset_retirement_projects', 'latex_deleted_projects']) {
    assert.equal(count(f.db, table, projectId), 0);
  }
  assert.equal(count(f.db, 'latex_private_assets', projectId), 1);
  assert.equal(count(f.db, 'latex_snapshots', projectId), 1);
  assert.deepEqual(f.retirement.pendingOwnerUsage(f.ownerId), zero);
  assert.deepEqual(f.store.privateAssets.uploadDecision(f.owner.principal, f.owner.sessionDigest,
    { action: 'authorize-upload', uploadId: ready.id }), ready.observed);

  f.db.exec('DROP TRIGGER fixture_fail_after_cascade');
  f.advance(1);
  f.retire(request);
  assert.deepEqual(f.retirement.pendingObjects(f.ownerId), [expected(request, ready, startTime + 1)]);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('covers a zero-attachment deletion in an older schema without asserting coverage for prior tombstones', t => {
  const f = fixture(t, { privateAssets: false });
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'latex_private_assets'").get(), undefined);
  const head = f.provision(projectId);
  const request = { projectId, ownerId: f.ownerId, operationId: 'empty-delete', revision: head.revision };
  assert.throws(() => transaction(f.db, () => f.retirement.recordProjectDeletion(request)), /FOREIGN KEY constraint failed/u);
  assert.equal(count(f.db, 'latex_private_asset_retirement_projects', projectId), 0);
  const marker = f.retire(request);
  assert.deepEqual(marker, { ...request, retiredAt: startTime });
  assert.deepEqual(f.retirement.pendingOwnerUsage(f.ownerId), zero);
  const legacyHead = f.provision('historical-project');
  const legacy = { ...request, projectId: legacyHead.projectId, operationId: 'historical-delete' };
  f.retire(legacy, { journal: false });
  assert.equal(count(f.db, 'latex_deleted_projects', legacy.projectId), 1);
  assert.throws(() => transaction(f.db, () => f.retirement.recordProjectDeletion(legacy)), /does not match/u);
  assert.equal(count(f.db, 'latex_private_asset_retirement_projects', legacy.projectId), 0);
});
