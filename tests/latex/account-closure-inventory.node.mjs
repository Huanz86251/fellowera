import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as Y from 'yjs';
import { prepareAccountClosureInventory } from '../../scripts/latex-account-closure-inventory.mjs';
import { latexPrivateAssetSchema } from '../../scripts/latex-account-private-assets.mjs';
import { latexPrivateCreationClosedAttemptSchema, latexPrivateCreationSchema } from '../../scripts/latex-account-private-creation.mjs';
import { latexPrivateWriteAttemptsSchema } from '../../scripts/latex-account-private-write-attempts.mjs';
import { privateAssetDraftRootsSchema } from '../../scripts/latex-account-working-drafts.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const at = Date.UTC(2026, 11, 12);
const account = 'closing-account';
const peer = 'peer-account';
const other = 'other-account';
const sha256 = 'a'.repeat(64);
const etag = 'b'.repeat(32);

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'latex-closure-inventory-'));
  const path = join(directory, 'accounts.sqlite');
  openLatexAccountSessions(path, () => at).close();
  const store = openLatexCloudStore(path, { now: () => at });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => {
    db.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  db.exec(`INSERT INTO latex_account_identities VALUES
    ('fixture','closing','${account}'), ('fixture','peer','${peer}'), ('fixture','other','${other}')`);

  function provision(projectId) {
    const doc = new Y.Doc();
    t.after(() => doc.destroy());
    putProject(doc, { title: projectId, main: 'main.tex', files: { 'main.tex': 'Saved manuscript.\n' } });
    const { receipt } = store.provisionProject({ projectId, ownerId: peer, title: projectId,
      members: [{ accountId: account, role: 'editor' }, { accountId: other, role: 'viewer' }],
      payload: Y.encodeStateAsUpdate(doc) });
    doc.getMap('files').get('main.tex').insert(0, 'Peer working draft.\n');
    store.saveWorkingDraft({ accountId: peer }, projectId, receipt, undefined, () => Y.encodeStateAsUpdate(doc));
  }

  function offer(projectId, owner, recipient, state = 'offered', expiry = at + 60_000) {
    db.prepare(`INSERT INTO latex_project_transfers
      (project_id, id, owner_id, recipient_id, member_nonce, fingerprint, plan_digest, expires_ms, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(projectId, projectId + '-offer', owner, recipient, Buffer.alloc(32), sha256, sha256, expiry, state);
  }

  function inventory({ commit = true, time = at } = {}) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = prepareAccountClosureInventory(db, account, time);
      assert.ok(db.isTransaction);
      db.exec(commit ? 'COMMIT' : 'ROLLBACK');
      return result;
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
    }
  }

  const transferState = projectId => db.prepare('SELECT state FROM latex_project_transfers WHERE project_id = ?').get(projectId).state;
  const rows = table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(row => ({ ...row }));
  return { db, path, provision, offer, inventory, transferState, rows };
}

test('rechecks projects under the write lock, including a newly created project with no visible manuscript', t => {
  const f = fixture(t);
  f.provision('incoming');
  f.offer('incoming', peer, account);
  assert.throws(() => prepareAccountClosureInventory(f.db, account, at), /write transaction/u);
  f.inventory({ commit: false });
  assert.equal(f.transferState('incoming'), 'offered');

  const concurrent = new DatabaseSync(f.path);
  t.after(() => concurrent.close());
  concurrent.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run('incomplete-project', account);
  const projects = f.rows('latex_projects');
  assert.throws(() => f.inventory(), { statusCode: 409, code: 'owned-projects' });
  assert.deepEqual(f.rows('latex_projects'), projects);
  assert.equal(f.transferState('incoming'), 'offered');
});

test('cancels only unfinished offers involving this account and keeps project data across retry and rollback', t => {
  const f = fixture(t);
  const offers = [
    ['incoming', peer, account],
    ['stale-outgoing', account, peer, 'offered', at - 1],
    ['accepted', account, peer, 'accepted'],
    ['declined', peer, account, 'declined'],
    ['cancelled', peer, account, 'cancelled'],
    ['other-project', peer, other],
  ];
  for (const [project, ...offer] of offers) {
    f.provision(project);
    f.offer(project, ...offer);
  }
  const retained = ['latex_projects', 'latex_project_members', 'latex_snapshots', 'latex_working_drafts'];
  const original = retained.map(f.rows);
  const transfers = f.rows('latex_project_transfers');
  f.inventory({ commit: false });
  assert.deepEqual(f.rows('latex_project_transfers'), transfers);
  assert.equal(f.inventory(), undefined);
  assert.equal(f.inventory(), undefined);
  assert.deepEqual(f.rows('latex_project_transfers'), transfers.map(row => ({ ...row,
    state: ['incoming', 'stale-outgoing'].includes(row.project_id) ? 'cancelled' : row.state,
  })));
  assert.deepEqual(retained.map(f.rows), original);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('blocks live attachment reservations until they settle, expire, or lose their upload base', t => {
  const f = fixture(t);
  f.db.exec(latexPrivateAssetSchema + privateAssetDraftRootsSchema + latexPrivateWriteAttemptsSchema);
  f.provision('shared');
  f.offer('shared', peer, account);
  const reserve = f.db.prepare(`INSERT INTO latex_private_assets
    SELECT id, $asset, $asset || '.png', $actor, 'fixture-session', $asset, revision, head_snapshot_id,
      $history, 10, $digest, $expires, $version, $etag FROM latex_projects WHERE id = 'shared'`);
  const history = f.db.prepare("SELECT history_id FROM latex_projects WHERE id = 'shared'").get().history_id;
  function attachment(asset, { actor = account, expires = at + 60_000, base = history, confirmed = false } = {}) {
    reserve.run({ $asset: asset, $actor: actor, $history: base, $digest: sha256, $expires: expires,
      $version: confirmed ? 'fixture-version' : null, $etag: confirmed ? etag : null });
  }
  const blocked = () => {
    assert.throws(() => f.inventory(), { statusCode: 409, code: 'asset-work-in-flight' });
    assert.equal(f.transferState('shared'), 'offered');
  };

  attachment('active');
  blocked();
  f.db.prepare(`INSERT INTO latex_private_asset_write_attempts VALUES (?, 'active', ?)`).run('z'.repeat(43), at - 1);
  f.db.prepare("UPDATE latex_private_assets SET expires_at = ? WHERE id = 'active'").run(at);
  blocked();
  f.db.exec('DELETE FROM latex_private_asset_write_attempts');

  attachment('confirmed', { confirmed: true });
  blocked();
  f.db.exec(`INSERT INTO latex_working_draft_asset_index SELECT project_id, digest FROM latex_working_drafts;
    INSERT INTO latex_working_draft_asset_refs VALUES ('shared', 'confirmed.png', 'confirmed')`);
  attachment('saved', { confirmed: true });
  f.db.exec(`INSERT INTO latex_private_asset_snapshot_refs
    SELECT id, head_snapshot_id, 'saved.png', 'saved' FROM latex_projects WHERE id = 'shared'`);
  attachment('stale', { base: 'superseded-history' });
  attachment('peer-upload', { actor: peer });
  const retained = ['latex_private_assets', 'latex_private_asset_snapshot_refs', 'latex_working_draft_asset_refs'];
  const original = retained.map(f.rows);
  f.inventory();
  assert.equal(f.transferState('shared'), 'cancelled');
  assert.deepEqual(retained.map(f.rows), original);
});

test('blocks browser and OAuth detached stages and outstanding writes, preserving settlement records', t => {
  const f = fixture(t);
  f.db.exec(latexPrivateAssetSchema + latexPrivateWriteAttemptsSchema + latexPrivateCreationSchema + latexPrivateCreationClosedAttemptSchema);
  const stage = f.db.prepare(`INSERT INTO latex_private_creation_stages
    VALUES ($id, $owner, $id, $channel, $digest, '{}', $digest, 10, $expiry, $promoted)`);
  const blocked = () => assert.throws(() => f.inventory(), { statusCode: 409, code: 'asset-work-in-flight' });
  for (const channel of ['browser', 'oauth']) {
    stage.run({ $id: channel, $owner: account, $channel: channel, $digest: sha256, $expiry: at + 60_000, $promoted: null });
    blocked();
    f.db.prepare('UPDATE latex_private_creation_stages SET expires_at = ? WHERE id = ?').run(at, channel);
  }
  f.db.prepare(`INSERT INTO latex_private_creation_parts (id, stage_id, path, bytes, sha256)
    VALUES ('create-detached', 'oauth', 'chart.png', 10, ?)`).run(sha256);
  f.db.prepare(`INSERT INTO latex_private_asset_write_tracking (object_id, bytes, sha256, registered_at)
    VALUES ('create-detached', 10, ?, ?)`).run(sha256, at - 2);
  f.db.prepare(`INSERT INTO latex_private_asset_write_attempts VALUES (?, 'create-detached', ?)`).run('m'.repeat(43), at - 1);
  f.db.prepare(`INSERT INTO latex_private_creation_stage_closures VALUES ('oauth', ?, ?)`).run(sha256, at);
  blocked();
  f.db.exec(`DELETE FROM latex_private_asset_write_attempts;
    UPDATE latex_private_asset_write_tracking SET settled_count = 1, last_settled_at = ${at}`);
  stage.run({ $id: 'other', $owner: other, $channel: 'oauth', $digest: sha256, $expiry: at + 60_000, $promoted: null });
  stage.run({ $id: 'promoted', $owner: account, $channel: 'browser', $digest: sha256, $expiry: at + 60_000, $promoted: 'previous-project' });
  const retained = ['latex_private_creation_stages', 'latex_private_creation_parts', 'latex_private_asset_write_tracking',
    'latex_private_creation_stage_closures'];
  const original = retained.map(f.rows);
  f.inventory();
  assert.deepEqual(retained.map(f.rows), original);
});

test('explicit project deletion preserves its object retirement and still requires active writes to settle', t => {
  const f = fixture(t);
  f.db.exec(latexPrivateAssetSchema + latexPrivateWriteAttemptsSchema);
  f.db.prepare(`INSERT INTO latex_deleted_projects (project_id, owner_id, revision, operation_id)
    VALUES ('deleted', ?, 1, 'delete-project')`).run(account);
  f.db.prepare(`INSERT INTO latex_private_asset_retirement_projects (project_id, owner_id, operation_id, revision, retired_at)
    VALUES ('deleted', ?, 'delete-project', 1, ?)`).run(account, at - 2);
  f.db.prepare(`INSERT INTO latex_private_asset_retirements
    VALUES ('retired-asset', 'deleted', ?, 10, ?, NULL, NULL, ?, 'pending-unobserved')`).run(account, sha256, at - 3);
  f.db.prepare(`INSERT INTO latex_private_asset_write_attempts VALUES (?, 'retired-asset', ?)`).run('r'.repeat(43), at - 4);
  assert.throws(() => f.inventory(), { statusCode: 409, code: 'asset-work-in-flight' });
  f.db.exec('DELETE FROM latex_private_asset_write_attempts');
  const original = f.rows('latex_private_asset_retirements');
  f.inventory();
  assert.deepEqual(f.rows('latex_private_asset_retirements'), original);
});
