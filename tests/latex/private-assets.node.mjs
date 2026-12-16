import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { setTimeout as wait } from 'node:timers/promises';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket } from 'ws';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { createPrivateAssetAuthority, latexPrivateAssetSchema, prepareLatexPrivateAssets } from '../../scripts/latex-account-private-assets.mjs';
import { latexPrivateWriteAttemptsSchema, preparePrivateWriteAttempts } from '../../scripts/latex-account-private-write-attempts.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { privateProjectAssets } from '../../src/latex/privateAssetReference.js';

const siteOrigin = 'https://tools.example.test';
const apiOrigin = 'https://account.example.test';
const issuer = 'https://identity.example.test';
const checkpoint = 'X-Strata-Checkpoint-Owner';
const expectedRevision = 'X-Strata-Expected-Revision';
const snapshotMedia = 'application/vnd.strata.yjs-covered-update';
const controlPath = '/_internal/latex/private-assets';
const exactFileBytes = 20_527_304;
const projectId = 'private-figures-41';
const otherProjectId = 'private-other-project';
const projectPath = '/api/latex/projects/' + projectId;
const controlKey = randomBytes(32);
const intentKey = randomBytes(32);
const privateAssets = { controlKey, intentKey, projectIds: [projectId, otherProjectId] };
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const read = (body, fields) => Object.fromEntries(fields.map((field) => [field, body[field]]));

function cookie(response, name) {
  const line = response.headers.getSetCookie().find((entry) => entry.startsWith(name + '='));
  assert.ok(line);
  return line.split(';', 1)[0];
}

test('room edits and saved versions verify each attachment in a large reference list', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE latex_projects (id TEXT PRIMARY KEY);
    CREATE TABLE latex_snapshots (id TEXT PRIMARY KEY);
    CREATE TABLE latex_account_sessions (token_hash TEXT, account_id TEXT, expires_at INTEGER);
    INSERT INTO latex_projects VALUES ('paper'), ('other');
    INSERT INTO latex_snapshots VALUES ('old-head'), ('current-head');
    INSERT INTO latex_account_sessions VALUES ('active-session', 'editor', 500);
    ${latexPrivateAssetSchema}
  `);
  const head = { id: 'paper', revision: 2, head_snapshot_id: 'current-head', history_id: 'current-history', role: 'editor' };
  const actor = { accountId: 'editor' };
  let role = 'editor';
  const service = prepareLatexPrivateAssets(db, {
    authority: { projectEnabled: id => id === 'paper' },
    transaction(mode, work) {
      db.exec(mode);
      try { return work(); }
      finally { db.exec('ROLLBACK'); }
    },
    memberProjectFor: (account, id) => account === actor.accountId && id === head.id ? { ...head, role } : null,
    now: () => 100,
  });
  const put = db.prepare(`INSERT INTO latex_private_assets
    (project_id, id, path, actor_id, session_digest, operation_id, base_revision, base_snapshot_id, base_history_id,
      bytes, sha256, expires_at, r2_version, etag)
    VALUES (?, ?, ?, 'editor', 'active-session', ?, ?, ?, ?, 45, ?, 300, ?, ?)`);
  const bind = db.prepare('INSERT INTO latex_private_asset_snapshot_refs VALUES (?, ?, ?, ?)');
  const files = { 'main.tex': 'Manuscript' };
  function attachment(n, { project = head.id, active = false, ready = true } = {}) {
    const assetId = 'asset-' + n;
    const path = 'figures/' + n + '.png';
    const sha = sha256(path);
    put.run(project, assetId, path, assetId, active ? head.revision : 1, active ? head.head_snapshot_id : 'old-head',
      active ? head.history_id : 'old-history', sha, ready ? 'r2-version-1' : null, ready ? 'f'.repeat(32) : null);
    return { path, entry: { kind: 'private-asset-v1', assetId, bytes: 45, sha256: sha } };
  }
  for (let n = 0; n < 18; n++) {
    const { path, entry } = attachment(n, { active: n >= 15 });
    files[path] = entry;
    if (n < 15) bind.run(head.id, head.head_snapshot_id, path, entry.assetId);
  }
  const pending = attachment(18, { active: true, ready: false });
  const other = attachment(19, { project: 'other', active: true });
  const first = files['figures/0.png'];
  const accepted = (entries, session = 'active-session') => service.validateUpdate(actor, session, head.id, { files: entries });
  const save = entries => service.validateSave(actor, head.id, head, privateProjectAssets({ files: entries }));

  assert.equal(accepted(files), true);
  assert.doesNotThrow(() => save(files));
  assert.equal(accepted(files, 'different-session'), false);
  role = 'viewer';
  assert.equal(accepted(files), false);
  assert.throws(() => save(files), { code: 'private-asset-unavailable' });
  role = 'editor';
  for (const wrong of [
    { ...files, 'figures/alias.png': first },
    { ...files, 'figures/0.png': { ...first, bytes: first.bytes + 1 } },
    { ...files, 'figures/0.png': { ...first, sha256: 'b'.repeat(64) } },
    { ...files, [pending.path]: pending.entry },
    { ...files, [other.path]: other.entry },
  ]) {
    assert.equal(accepted(wrong), false);
    assert.throws(() => save(wrong), { code: 'private-asset-unavailable' });
  }
  db.prepare('DELETE FROM latex_private_asset_snapshot_refs WHERE asset_id = ?').run(first.assetId);
  bind.run(head.id, 'old-head', 'figures/0.png', first.assetId);
  assert.equal(accepted(files), false);
  assert.throws(() => save(files), { code: 'private-asset-unavailable' });
});

test('ordinary scratch parts require a current writer and its exact tracked reservation', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE latex_projects (id TEXT PRIMARY KEY);
    CREATE TABLE latex_snapshots (id TEXT PRIMARY KEY);
    CREATE TABLE latex_account_sessions (token_hash TEXT, account_id TEXT, expires_at INTEGER);
    INSERT INTO latex_projects VALUES ('paper');
    INSERT INTO latex_snapshots VALUES ('head');
    INSERT INTO latex_account_sessions VALUES ('signed-editor', 'editor', 1200000), ('other-login', 'editor', 1200000);
    ${latexPrivateAssetSchema}
    ${latexPrivateWriteAttemptsSchema}
  `);
  function transaction(mode, action) {
    db.exec(mode);
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const actor = { accountId: 'editor' };
  const project = { id: 'paper', revision: 1, head_snapshot_id: 'head', history_id: 'history', role: 'editor' };
  let now = 1;
  let writable = true;
  const writeAttempts = preparePrivateWriteAttempts(db, { now: () => now, transaction });
  const assets = prepareLatexPrivateAssets(db, { authority: { projectEnabled: id => id === project.id }, transaction,
    memberProjectFor: (account, id) => account === actor.accountId && id === project.id ? project : null,
    snapshotMeta: { get: () => ({ format: 'yjs-fixture' }) }, now: () => now, roomSnapshotFormat: 'yjs-fixture', writeAttempts,
    canStartUpload: () => writable });
  const input = { path: 'figure.bin', byteLength: exactFileBytes, sha256: sha256('Reserved content'), snapshotId: 'head' };
  const { uploadId } = assets.reserveUpload(actor, 'signed-editor', project.id, 1, 'parts-operation', input);
  const scope = { uploadId, action: 'authorize-upload-parts' };
  const decision = () => assets.uploadDecision(actor, 'signed-editor', scope);
  const expected = { key: 'staged/' + uploadId, bytes: input.byteLength, sha256: input.sha256 };
  assert.deepEqual(decision(), expected);
  assert.equal(assets.uploadDecision(actor, 'other-login', scope), null);
  writable = false;
  assert.equal(decision(), null);
  writable = true;
  project.history_id = 'different-history';
  assert.equal(decision(), null);
  project.history_id = 'history';
  db.prepare('UPDATE latex_private_asset_write_tracking SET sha256 = ? WHERE object_id = ?').run(sha256('wrong attachment'), uploadId);
  assert.equal(decision(), null);
  db.prepare('DELETE FROM latex_private_asset_write_tracking WHERE object_id = ?').run(uploadId);
  assert.equal(decision(), null);
  transaction('BEGIN IMMEDIATE', () => writeAttempts.register(uploadId, input.byteLength, input.sha256));
  assert.deepEqual(decision(), expected);
  assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_asset_write_attempts').get().n, 0);
  now = 15 * 60_000 + 1;
  assert.equal(decision(), null);
});

async function privateAssetFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'strata-private-assets-'));
  const databasePath = join(directory, 'accounts.db');
  let time = 1_800_000_000_000;
  const now = () => time;
  const identity = {
    authorizationUrl: ({ state }) => issuer + '/auth?' + new URLSearchParams({ state }),
    async exchangeCode({ code }) { return { issuer, subject: code, displayName: code }; },
  };
  let server;
  let origin;
  const sockets = [];
  async function stop() {
    for (const socket of sockets.splice(0)) socket.terminate();
    server?.closeRooms();
    if (server?.listening) await new Promise((done) => server.close(done));
  }
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });
  async function start(config) {
    server = createLatexAccountServer({ databasePath, now, identity, siteOrigin, apiOrigin, privateAssets: config, maxAutoSaves: 40 });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  const request = (path, options = {}) => fetch(origin + path, { redirect: 'manual', ...options });
  const post = (path, body, headers) => request(path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...headers } });
  const control = (actor, body, service = true) => post(controlPath, body, { ...actor.headers,
    ...(service && { Authorization: 'Bearer ' + controlKey.toString('base64url') }) });
  async function signIn(subject) {
    const start = await request('/api/latex/auth/login');
    assert.equal(start.status, 303);
    const state = new URL(start.headers.get('Location')).searchParams.get('state');
    const finish = await request('/api/latex/auth/callback?' + new URLSearchParams({ code: subject, state }),
      { headers: { Cookie: cookie(start, '__Host-strata-latex-login') } });
    assert.equal(finish.status, 303);
    const Cookie = cookie(finish, '__Host-strata-latex-session');
    const data = await (await request('/api/latex/auth/session?include=checkpoint-owner', { headers: { Cookie, Origin: siteOrigin } })).json();
    assert.ok(data.signedIn && data.checkpointOwner);
    const db = new DatabaseSync(databasePath, { readOnly: true });
    const accountId = db.prepare('SELECT account_id FROM latex_account_identities WHERE issuer = ? AND subject = ?').get(issuer, subject).account_id;
    db.close();
    return { accountId, headers: { Cookie, Origin: siteOrigin, [checkpoint]: data.checkpointOwner } };
  }

  async function connectReplacementPeer(actor) {
    const peer = new WebSocket(origin.replace('http:', 'ws:') + '/api/latex/rooms/' + projectId, {
      headers: { Cookie: actor.headers.Cookie, Origin: siteOrigin },
    });
    sockets.push(peer);
    const replica = new Y.Doc();
    t.after(() => replica.destroy());
    const capability = Promise.withResolvers();
    const synced = Promise.withResolvers();
    const updated = Promise.withResolvers();
    const updates = [];
    peer.on('message', (payload, binary) => {
      if (!binary) {
        const message = JSON.parse(payload);
        if (message.type === 'checkpoint-ready') capability.resolve(message);
        return;
      }
      const decoder = decoding.createDecoder(new Uint8Array(payload));
      if (decoding.readVarUint(decoder) !== 0) return;
      const type = decoding.readVarUint(decoder);
      if (type !== sync.messageYjsSyncStep2 && type !== sync.messageYjsUpdate) return;
      const update = decoding.readVarUint8Array(decoder);
      Y.applyUpdate(replica, update);
      if (type === sync.messageYjsSyncStep2) synced.resolve();
      else {
        updates.push(update);
        updated.resolve();
      }
    });
    await once(peer, 'open', { signal: t.signal });
    peer.send(Buffer.from('Strata/checkpoint-v1'));
    const query = encoding.createEncoder();
    encoding.writeVarUint(query, 0);
    sync.writeSyncStep1(query, replica);
    peer.send(encoding.toUint8Array(query));
    const [proof] = await Promise.all([capability.promise, synced.promise]);
    return { actor, peer, replica, proof, updates, updated: updated.promise };
  }
  await start(privateAssets);
  return { databasePath, now, origin: () => origin, sockets, start, stop, request, post, control, signIn, connectReplacementPeer,
    advanceClock: (elapsed) => { time += elapsed; } };
}

test('admit and finalize two large private assets and authorize only their real live or retained associations', { timeout: 15_000 }, async (t) => {
  const { databasePath, now, origin, sockets, start, stop, request, post, control, signIn, connectReplacementPeer,
    advanceClock } = await privateAssetFixture(t);
  const owner = await signIn('owner');
  const editor = await signIn('editor');
  const viewer = await signIn('viewer');
  const outsider = await signIn('outsider');
  const seed = blankLatexAccountStarter('Research manuscript');
  const store = openLatexCloudStore(databasePath, { now });
  const provision = (id) => store.provisionProject({ projectId: id, ownerId: owner.accountId, title: 'Research manuscript', payload: seed,
    members: [{ accountId: editor.accountId, role: 'editor' }, { accountId: viewer.accountId, role: 'viewer' }] });
  const { receipt: first } = provision(projectId);
  const { receipt: other } = provision(otherProjectId);
  provision('legacy-project');
  store.close();
  const projectInfo = async (actor, path = projectPath, signed = true) => (await request(path, {
    headers: signed ? actor.headers : { Cookie: actor.headers.Cookie, Origin: siteOrigin },
  })).json();
  assert.deepEqual(read(await projectInfo(owner), ['privateAssets', 'snapshotId', 'revision']),
    { privateAssets: true, snapshotId: first.snapshotId, revision: 1 });
  assert.equal((await projectInfo(viewer)).privateAssets, undefined);
  assert.equal((await projectInfo(owner, projectPath, false)).privateAssets, undefined);
  assert.equal((await projectInfo(owner, '/api/latex/projects/legacy-project')).privateAssets, undefined);
  assert.equal((await request('/api/latex/projects/legacy-project/private-assets/uploads', {
    method: 'OPTIONS', headers: { Origin: siteOrigin, 'Access-Control-Request-Method': 'POST' },
  })).status, 404);

  const reserve = (actor, operation, input, revision = 1) => post(projectPath + '/private-assets/uploads', input, {
    ...actor.headers, 'Idempotency-Key': operation, [expectedRevision]: String(revision),
  });
  const initialize = (path) => ({ path, byteLength: exactFileBytes, sha256: sha256(path), snapshotId: first.snapshotId });
  const a = initialize('figures/first.png');
  const b = initialize('figures/second.png');
  assert.equal((await reserve(viewer, 'viewer-operation', a)).status, 404);
  assert.equal((await reserve(owner, 'stale-head', a, 2)).status, 409);
  assert.equal((await reserve(owner, 'not-private-path', { ...a, path: '../first.png' })).status, 400);
  const firstUpload = await reserve(owner, 'upload-a', a);
  assert.equal(firstUpload.status, 201);
  const savedReservation = await firstUpload.json();
  assert.deepEqual(Object.keys(savedReservation).sort(), ['expiresAt', 'uploadId']);
  assert.equal((await reserve(owner, 'upload-a', b)).status, 409);
  const retry = await reserve(owner, 'upload-a', a);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), savedReservation);
  const secondUpload = await reserve(owner, 'upload-b', b);
  assert.equal(secondUpload.status, 201);

  async function finalize(input, { uploadId }, actor = owner) {
    const otherActor = actor === owner ? editor : owner;
    const lookup = { action: 'authorize-upload', uploadId };
    assert.equal((await control(actor, lookup, false)).status, 404);
    assert.equal((await control(otherActor, lookup)).status, 404);
    const expected = await (await control(actor, lookup)).json();
    assert.deepEqual(expected, { key: 'staged/' + uploadId, bytes: input.byteLength, sha256: input.sha256 });
    const authorize = async () => (await (await control(actor, { action: 'authorize-confirm', uploadId })).json()).intent;
    const intent = await authorize();
    const observed = { ...expected, r2Version: 'version-' + uploadId, etag: 'a'.repeat(32) };
    const commit = { action: 'commit-upload', uploadId, intent, observed };
    assert.equal((await control(actor, { ...commit, observed: { ...observed, bytes: observed.bytes - 1 } })).status, 404);
    assert.equal((await control(otherActor, commit)).status, 404);
    advanceClock(5_000);
    assert.equal((await control(actor, commit)).status, 404);
    commit.intent = await authorize();
    const response = await control(actor, commit);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ...observed, assetId: uploadId });
    assert.deepEqual(await (await control(actor, commit)).json(), { ...observed, assetId: uploadId });
    assert.equal((await control(actor, { ...commit, observed: { ...observed, r2Version: 'replacement' } })).status, 404);
    return { kind: 'private-asset-v1', assetId: uploadId, bytes: input.byteLength, sha256: input.sha256 };
  }
  const firstReference = await finalize(a, savedReservation);
  const secondReference = await finalize(b, await secondUpload.json());
  const scope = { action: 'authorize-read', method: 'GET', scope: 'current', projectId, revision: 1, snapshotId: first.snapshotId,
    path: a.path, assetId: firstReference.assetId };
  assert.equal((await control(owner, scope)).status, 404);

  const socket = new WebSocket(origin().replace('http:', 'ws:') + '/api/latex/rooms/' + projectId, {
    headers: { Cookie: owner.headers.Cookie, Origin: siteOrigin },
  });
  sockets.push(socket);
  await once(socket, 'open');
  const ready = new Promise((resolve) => socket.on('message', (payload, binary) => {
    if (!binary && JSON.parse(payload).type === 'checkpoint-ready') resolve(JSON.parse(payload));
  }));
  socket.send(Buffer.from('Strata/checkpoint-v1'));
  const { roomEpoch, privateAssets: liveCapability } = await ready;
  assert.equal(liveCapability, true);
  const working = { ...scope, scope: 'working', roomEpoch };
  assert.equal((await control(owner, working)).status, 404, 'a ready staged object has no visible working reference');

  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  Y.applyUpdate(doc, seed);
  const stateVector = Y.encodeStateVector(doc);
  const files = doc.getMap('files');
  files.set(a.path, firstReference);
  files.set(b.path, secondReference);
  const frame = encoding.createEncoder();
  encoding.writeVarUint(frame, 0);
  sync.writeUpdate(frame, Y.encodeStateAsUpdate(doc, stateVector));
  const update = encoding.toUint8Array(frame);
  assert.ok(update.byteLength < 1024, 'the room frame carries references without attachment data');
  socket.send(update);
  let decision;
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await control(owner, working);
    if (response.status === 200) { decision = await response.json(); break; }
    await wait(10);
  }
  assert.ok(decision, 'the exact admitted live reference can be previewed');
  assert.equal(decision.bytes, exactFileBytes);
  assert.equal((await control(owner, { ...working, roomEpoch: 'other-room' })).status, 404);
  assert.equal((await control(editor, working)).status, 404, 'working scope requires this account in the live room');

  const base = { headRevision: 1, snapshotId: first.snapshotId };
  const workingDraft = (store, actor, head = base) =>
    store.saveWorkingDraft(actor, projectId, head, undefined, () => Y.encodeStateAsUpdate(doc));
  const withoutPrivateControl = openLatexCloudStore(databasePath, { now });
  try { assert.throws(() => workingDraft(withoutPrivateControl, owner), { code: 'private-asset-unavailable' }); }
  finally { withoutPrivateControl.close(); }
  const inventory = new DatabaseSync(databasePath);
  t.after(() => inventory.close());
  function draftAssets() {
    const digest = inventory.prepare(`SELECT draft.digest, idx.digest AS manifest
      FROM latex_working_drafts AS draft LEFT JOIN latex_working_draft_asset_index AS idx
      ON draft.project_id = idx.project_id WHERE draft.project_id = ?`).get(projectId);
    const refs = inventory.prepare(`SELECT path, asset_id FROM latex_working_draft_asset_refs
      WHERE project_id = ? ORDER BY path`).all(projectId).map(({ path, asset_id }) => [path, asset_id]);
    return digest && { ...digest, refs };
  }
  const workingStore = openLatexCloudStore(databasePath, { now,
    privateAssetAuthority: createPrivateAssetAuthority(privateAssets, { now, audience: apiOrigin }) });
  try {
    assert.throws(() => workingDraft(workingStore, viewer), { code: 'access-denied' });
    assert.throws(() => workingDraft(workingStore, editor, { ...base, headRevision: 2 }), { code: 'working-draft-base-changed' });
    files.set(b.path, { ...secondReference, sha256: '0'.repeat(64) });
    assert.throws(() => workingDraft(workingStore, editor), { code: 'private-asset-unavailable' });
    files.set(b.path, secondReference);
    const digest = sha256(Y.encodeStateAsUpdate(doc));
    assert.equal(workingDraft(workingStore, editor), digest);
    const draft = { digest, manifest: digest, refs: [a.path, b.path].sort().map(path => [path, files.get(path).assetId]) };
    assert.deepEqual(draftAssets(), draft);

    const trial = new Y.Doc();
    try {
      Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
      trial.getMap('files').delete(b.path);
      const payload = Y.encodeStateAsUpdate(trial);
      inventory.exec(`CREATE TRIGGER reject_draft_manifest BEFORE INSERT ON latex_working_draft_asset_index
        WHEN NEW.digest = '${sha256(payload)}' BEGIN SELECT RAISE(ABORT, 'draft index storage failed'); END`);
      assert.throws(() => workingStore.saveWorkingDraft(editor, projectId, base, digest, () => payload), /draft index storage failed/);
      assert.deepEqual(draftAssets(), draft);
    } finally {
      inventory.exec('DROP TRIGGER IF EXISTS reject_draft_manifest');
      trial.destroy();
    }
  } finally { workingStore.close(); }

  const save = (id, revision) => request(projectPath + '/snapshot', { method: 'PUT', body: Y.encodeStateAsUpdate(doc),
    headers: { ...owner.headers, 'Content-Type': snapshotMedia, 'Idempotency-Key': id, [expectedRevision]: String(revision) } });
  files.set(a.path, { ...firstReference, sha256: '0'.repeat(64) });
  assert.equal((await save('incorrect-reference', 1)).status, 409);
  files.set(a.path, firstReference);
  const saved = await save('both-private-figures', 1);
  assert.equal(saved.status, 200);
  assert.equal(draftAssets(), undefined, 'the named snapshot replaces the working draft and its asset inventory');
  assert.equal(inventory.prepare('SELECT count(*) AS count FROM latex_working_draft_asset_refs WHERE project_id = ?')
    .get(projectId).count, 0, 'no stale working roots remain after closing the draft');
  const second = await projectInfo(owner);
  assert.equal(second.revision, 2);
  assert.notEqual(second.snapshotId, first.snapshotId);
  const nativeSaved = await request(projectPath + '/snapshot', { headers: owner.headers });
  assert.equal(nativeSaved.status, 200);
  const savedBytes = new Uint8Array(await nativeSaved.arrayBuffer());
  assert.ok(savedBytes.byteLength < 4096, 'the confirmed payload includes two references');
  const opened = new Y.Doc();
  try {
    Y.applyUpdate(opened, savedBytes);
    assert.deepEqual(opened.getMap('files').get(a.path), firstReference);
    assert.deepEqual(opened.getMap('files').get(b.path), secondReference);
  } finally { opened.destroy(); }
  const current = { ...scope, revision: second.revision, snapshotId: second.snapshotId };
  const authorized = await control(editor, current);
  assert.equal(authorized.status, 200);
  const { intent, ...observed } = await authorized.json();
  const confirm = { ...current, action: 'confirm-read', intent, observed };
  assert.equal((await control(owner, confirm)).status, 404);
  assert.equal((await control(editor, confirm)).status, 200);
  assert.equal((await control(editor, { ...current, projectId: otherProjectId, revision: 1, snapshotId: other.snapshotId })).status, 404);
  assert.equal((await control(editor, scope)).status, 404);

  const quote = '\\begin{document}';
  const from = files.get('main.tex').toString().indexOf(quote);
  assert.ok(from >= 0);
  const review = await post(projectPath + '/review', { type: 'thread', revision: 2, aiAccess: true, body: 'Review the saved figure.',
    anchor: { path: 'main.tex', quote, from, to: from + quote.length } }, { ...owner.headers, 'Idempotency-Key': 'pin-old-figure' });
  assert.equal(review.status, 201);
  const { threadId } = await review.json();
  const queued = await post(projectPath + '/ai-tasks', { type: 'create', revision: 2, threadIds: [threadId], instructions: 'Review the figure.' },
    { ...owner.headers, 'Idempotency-Key': 'pin-old-figure-task' });
  assert.equal(queued.status, 201);
  const { task } = await queued.json();
  const retained = { ...current, scope: 'retained' };
  await stop();
  await start(privateAssets);
  async function replacementPeer(actor) {
    const connected = await connectReplacementPeer(actor);
    const { proof, replica } = connected;
    assert.equal(proof.privateAssetReplacement, true);
    assert.equal(proof.revision, second.revision);
    assert.deepEqual(replica.getMap('files').get(a.path), firstReference);
    return connected;
  }
  const racers = await Promise.all([replacementPeer(owner), replacementPeer(editor)]);
  assert.equal(racers[0].proof.roomEpoch, racers[1].proof.roomEpoch);
  for (const [index, racer] of racers.entries()) {
    const upload = { ...a, byteLength: 1024 + index, sha256: sha256('updated figure bytes ' + index),
      snapshotId: second.snapshotId };
    const pending = await reserve(racer.actor, 'replace-private-figure-' + index, upload, second.revision);
    assert.equal(pending.status, 201);
    const replacement = await finalize(upload, await pending.json(), racer.actor);
    assert.notEqual(replacement.assetId, firstReference.assetId);
    racer.command = { path: a.path, roomEpoch: racer.proof.roomEpoch, snapshotId: second.snapshotId,
      previous: firstReference, replacement };
  }
  const replace = (actor, command, revision = second.revision) => post(projectPath + '/private-assets/replacements', command,
    { ...actor.headers, [expectedRevision]: String(revision) });
  const firstCommand = racers[0].command;
  assert.equal((await replace(viewer, firstCommand)).status, 404);
  assert.equal((await replace(owner, { ...firstCommand, roomEpoch: 'wrong-room' })).status, 409);
  assert.equal((await replace(owner, firstCommand, second.revision + 1)).status, 409);
  assert.equal((await replace(owner, { ...firstCommand, extra: true })).status, 400);
  const borrowed = await replace(editor, firstCommand);
  assert.equal(borrowed.status, 409);
  assert.deepEqual(await borrowed.json(), { error: 'private-asset-unavailable' });
  for (const { peer } of racers) peer.pause();
  const responses = await Promise.all(racers.map(({ actor, command }) => replace(actor, command)));
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const winnerIndex = responses.findIndex(({ status }) => status === 200);
  const winner = racers[winnerIndex];
  const loser = racers[1 - winnerIndex];
  const replacementReference = winner.command.replacement;
  assert.deepEqual(await responses[winnerIndex].json(), { reference: replacementReference });
  assert.deepEqual(await responses[1 - winnerIndex].json(), { error: 'private-asset-replacement-changed' });
  for (const { replica, updates } of racers) {
    assert.deepEqual(replica.getMap('files').get(a.path), firstReference);
    assert.equal(updates.length, 0);
  }
  const replay = await replace(winner.actor, winner.command);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { reference: replacementReference });
  for (const { peer } of racers) peer.resume();
  await Promise.all(racers.map(({ updated }) => updated));
  for (const { replica, updates } of racers) {
    assert.deepEqual(replica.getMap('files').get(a.path), replacementReference);
    assert.deepEqual(replica.getMap('files').get(b.path), secondReference);
    assert.equal(updates.length, 1);
  }
  const stillSaved = await request(projectPath + '/snapshot', { headers: owner.headers });
  assert.equal(stillSaved.headers.get('X-Strata-Project-Revision'), String(second.revision));
  assert.deepEqual(new Uint8Array(await stillSaved.arrayBuffer()), savedBytes);
  const winnerScope = { ...current, scope: 'working', roomEpoch: winner.proof.roomEpoch, assetId: replacementReference.assetId };
  assert.equal((await control(winner.actor, winnerScope)).status, 200);
  assert.equal((await control(loser.actor, { ...winnerScope, assetId: loser.command.replacement.assetId })).status, 404);

  const loserState = Y.encodeStateVector(loser.replica);
  loser.replica.getMap('files').set(a.path, loser.command.replacement);
  const staleUpdate = encoding.createEncoder();
  encoding.writeVarUint(staleUpdate, 0);
  sync.writeUpdate(staleUpdate, Y.encodeStateAsUpdate(loser.replica, loserState));
  const closed = once(loser.peer, 'close', { signal: t.signal });
  loser.peer.send(encoding.toUint8Array(staleUpdate));
  assert.equal((await closed)[0], 4409);
  assert.deepEqual(winner.replica.getMap('files').get(a.path), replacementReference);
  assert.equal(winner.updates.length, 1);
  Y.applyUpdate(doc, winner.updates[0]);
  assert.deepEqual(files.get(a.path), replacementReference);
  assert.equal((await save('save-replaced-private-figure', 2)).status, 200);
  const replaced = await projectInfo(owner);
  const newCurrent = { ...current, revision: replaced.revision, snapshotId: replaced.snapshotId };
  assert.equal((await control(editor, newCurrent)).status, 404);
  assert.equal((await control(editor, { ...retained, assetId: replacementReference.assetId })).status, 404);
  const newAsset = await (await control(editor, { ...newCurrent, assetId: replacementReference.assetId })).json();
  assert.equal(newAsset.key, 'staged/' + replacementReference.assetId);
  assert.equal(newAsset.sha256, replacementReference.sha256);
  const oldAsset = await (await control(editor, retained)).json();
  assert.equal(oldAsset.key, 'staged/' + firstReference.assetId);
  assert.equal(oldAsset.sha256, a.sha256);

  const listPath = projectPath + '/snapshots';
  const storagePath = projectPath + '/storage';
  const ownerWithoutCheckpoint = { Cookie: owner.headers.Cookie, Origin: siteOrigin };
  const list = (query = '', headers = owner.headers) => request(listPath + query, { headers });
  const download = (snapshot, headers = owner.headers, project = listPath) => request(project + '/' + snapshot.snapshotId, {
    headers: { ...headers, ...(snapshot.revision !== undefined && { [expectedRevision]: String(snapshot.revision) }) },
  });
  assert.equal((await (await request(storagePath, { headers: owner.headers })).json()).retainedDownloads, true);
  assert.equal((await (await request(storagePath, { headers: ownerWithoutCheckpoint })).json()).retainedDownloads, undefined);
  assert.equal((await (await request('/api/latex/projects/legacy-project/storage', { headers: owner.headers })).json()).retainedDownloads, undefined);
  assert.equal((await request('/api/latex/projects/legacy-project/snapshots', { headers: owner.headers })).status, 404);
  const listResponse = await list();
  assert.equal(listResponse.status, 200);
  assert.equal(listResponse.headers.get('cache-control'), 'private, no-store');
  const listing = await listResponse.json();
  assert.deepEqual(read(listing, ['projectId', 'headRevision', 'nextBefore']), { projectId, headRevision: 3, nextBefore: null });
  assert.deepEqual(listing.versions.map((row) => read(row, ['snapshotId', 'revision', 'isHead'])), [
    { snapshotId: replaced.snapshotId, revision: 3, isHead: true },
    { snapshotId: second.snapshotId, revision: 2, isHead: false },
    { snapshotId: first.snapshotId, revision: 1, isHead: false },
  ]);
  const [currentRow, olderRow] = listing.versions;
  assert.equal(olderRow.byteLength, savedBytes.byteLength);
  assert.equal(olderRow.sha256, sha256(savedBytes));
  assert.match(olderRow.committedAt, /^\d{4}-\d\d-\d\dT/u);

  const preflight = await request(listPath + '/' + olderRow.snapshotId, { method: 'OPTIONS', headers: {
    Origin: siteOrigin, 'Access-Control-Request-Method': 'GET',
    'Access-Control-Request-Headers': checkpoint.toLowerCase() + ', ' + expectedRevision.toLowerCase(),
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), siteOrigin);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  for (const [row, reference] of [[currentRow, replacementReference], [olderRow, firstReference]]) {
    const response = await download(row);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/vnd.strata.yjs-update');
    assert.equal(response.headers.get('content-length'), String(row.byteLength));
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('x-strata-project-revision'), String(row.revision));
    assert.equal(response.headers.get('x-strata-snapshot-id'), row.snapshotId);
    assert.equal(response.headers.get('x-strata-snapshot-sha256'), row.sha256);
    const exposed = response.headers.get('access-control-expose-headers').toLowerCase().split(', ');
    for (const header of ['x-strata-project-revision', 'x-strata-snapshot-id', 'x-strata-snapshot-sha256']) assert.ok(exposed.includes(header));
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.equal(sha256(bytes), row.sha256);
    if (!row.isHead) assert.deepEqual(bytes, savedBytes);
    const version = new Y.Doc();
    try {
      Y.applyUpdate(version, bytes);
      assert.deepEqual(version.getMap('files').get(a.path), reference);
      assert.deepEqual(version.getMap('files').get(b.path), secondReference);
    } finally { version.destroy(); }
  }
  for (const actor of [editor, viewer, outsider]) {
    assert.equal((await list('', actor.headers)).status, 404);
    assert.equal((await download(olderRow, actor.headers)).status, 404);
  }
  assert.equal((await request(projectPath + '/snapshot', { headers: editor.headers })).status, 200);
  const share = await post(projectPath + '/sharing', { role: 'editor', duration: '1h', password: '' },
    { ...owner.headers, 'Idempotency-Key': 'private-version-guest-link' });
  assert.equal(share.status, 201);
  const { link } = await share.json();
  const redeemed = await post('/api/latex/project-access/redeem', { token: link.token, password: '' }, { Origin: siteOrigin });
  const guestHeaders = { Cookie: cookie(redeemed, '__Host-fellowera-project'), Origin: siteOrigin };
  assert.equal((await request(projectPath + '/snapshot', { headers: guestHeaders })).status, 200);
  assert.equal((await list('', guestHeaders)).status, 401);
  assert.equal((await download(olderRow, guestHeaders)).status, 401);
  assert.equal((await list('', ownerWithoutCheckpoint)).status, 409);
  assert.equal((await download(olderRow, { ...owner.headers, [checkpoint]: editor.headers[checkpoint] })).status, 409);
  assert.equal((await download(olderRow, { ...owner.headers, Origin: 'https://wrong.example.test' })).status, 403);
  assert.equal((await list('?before=2&before=3')).status, 400);
  assert.equal((await list('?before=0')).status, 400);
  assert.deepEqual((await (await list('?before=2')).json()).versions, [listing.versions[2]]);
  assert.equal((await download({ snapshotId: olderRow.snapshotId })).status, 400);
  assert.equal((await download({ ...olderRow, revision: '02' })).status, 400);
  const stale = await download({ ...olderRow, revision: currentRow.revision });
  assert.equal(stale.status, 409);
  assert.equal(stale.headers.get('x-strata-snapshot-id'), null);
  assert.deepEqual(await stale.json(), { error: 'revision-conflict' });
  const otherPath = '/api/latex/projects/' + otherProjectId;
  assert.equal((await download(olderRow, owner.headers, otherPath + '/snapshots')).status, 404);
  assert.equal((await download({ snapshotId: other.snapshotId, revision: 1 })).status, 404);

  const opaque = await request(otherPath + '/snapshot', { method: 'PUT', body: Uint8Array.of(42),
    headers: { ...owner.headers, 'Content-Type': 'application/octet-stream', 'Idempotency-Key': 'save-opaque-control', [expectedRevision]: '1' } });
  assert.equal(opaque.status, 200);
  const { snapshotId: opaqueId } = await opaque.json();
  const mixed = await (await request(otherPath + '/snapshots', { headers: owner.headers })).json();
  assert.deepEqual(mixed.versions.map(({ snapshotId, isHead }) => ({ snapshotId, isHead })), [{ snapshotId: other.snapshotId, isHead: false }]);
  assert.equal((await download({ snapshotId: opaqueId, revision: 2 }, owner.headers, otherPath + '/snapshots')).status, 404);

  files.delete(a.path);
  assert.equal((await save('delete-private-figure', 3)).status, 200);
  const latest = await projectInfo(owner);
  assert.equal((await control(editor, current)).status, 404);
  assert.equal((await control(editor, { ...current, revision: latest.revision, snapshotId: latest.snapshotId })).status, 404);
  assert.equal((await control(editor, retained)).status, 200);
  assert.equal((await control(editor, { ...retained, revision: latest.revision })).status, 404);
  for (let revision = 4; revision < 27; revision++) {
    files.get('main.tex').insert(0, '% volume ' + revision + '\n');
    assert.equal((await save('history-pagination-' + revision, revision)).status, 200);
  }
  const full = await (await list()).json();
  assert.deepEqual(full.versions.map(({ revision }) => revision), Array.from({ length: 25 }, (_, offset) => 27 - offset));
  assert.equal(full.nextBefore, 3);
  const continuation = await (await list('?before=' + full.nextBefore)).json();
  assert.deepEqual(continuation.versions, listing.versions.slice(1));
  assert.equal(continuation.nextBefore, null);

  await stop();
  await start(undefined);
  assert.equal((await projectInfo(owner)).privateAssets, undefined);
  assert.equal((await control(editor, retained)).status, 404);
  assert.equal((await (await request(storagePath, { headers: owner.headers })).json()).retainedDownloads, undefined);
  assert.equal((await list()).status, 404);
  assert.equal((await download(olderRow)).status, 405);
  await stop();
  await start(privateAssets);
  const historicalPermit = await control(editor, retained);
  assert.equal(historicalPermit.status, 200);
  const { intent: historicalIntent, ...historicalObject } = await historicalPermit.json();
  const sharing = projectPath + '/sharing';
  const members = await (await request(sharing, { headers: owner.headers })).json();
  const removalId = members.members.find(({ role }) => role === 'editor').removalId;
  assert.equal((await request(sharing + '/members/' + removalId, { method: 'DELETE', headers: owner.headers })).status, 204);
  assert.equal((await control(editor, { ...retained, action: 'confirm-read', intent: historicalIntent, observed: historicalObject })).status, 404);
  assert.equal((await control(owner, retained)).status, 200);
  const releaseVersion = snapshotId => request(listPath + '/' + snapshotId, { method: 'DELETE', headers: owner.headers });
  const releasedFirst = await releaseVersion(first.snapshotId);
  assert.equal(releasedFirst.status, 200);
  const storageBefore = await releasedFirst.json();
  assert.equal(storageBefore.olderVersion.snapshotId, replaced.snapshotId,
    'the storage hint skips the reviewed version before retention is enabled');
  assert.ok(storageBefore.retention.preview.count > 0);
  const optedIn = await request(storagePath, { method: 'PATCH', headers: { ...owner.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, previewToken: storageBefore.retention.preview.token }) });
  assert.equal(optedIn.status, 200);
  const protectedStorage = await optedIn.json();
  assert.equal(protectedStorage.retention.enabled, true);
  const oldFigureRelease = await releaseVersion(second.snapshotId);
  assert.equal(oldFigureRelease.status, 409, 'an active task pins its exact saved source and figure');
  assert.deepEqual(await oldFigureRelease.json(), { error: 'snapshot-protected' });
  assert.equal(protectedStorage.olderVersion.revision, 25);
  assert.equal((await releaseVersion(protectedStorage.olderVersion.snapshotId)).status, 200);
  const protectedDownload = await download(olderRow);
  assert.equal(protectedDownload.status, 200);
  assert.deepEqual(new Uint8Array(await protectedDownload.arrayBuffer()), savedBytes);
  const privateRead = await control(owner, retained);
  assert.equal(privateRead.status, 200);
  const { intent: privateIntent, ...privateObject } = await privateRead.json();
  assert.deepEqual(privateObject, historicalObject);
  assert.equal((await control(owner, { ...retained, action: 'confirm-read', intent: privateIntent, observed: privateObject })).status, 200);

  const canceled = await post(projectPath + '/ai-tasks', { type: 'cancel', taskId: task.id },
    { ...owner.headers, 'Idempotency-Key': 'cancel-old-figure-task' });
  assert.equal(canceled.status, 200);
  assert.equal((await canceled.json()).task.status, 'canceled');
  const openReviewRelease = await releaseVersion(second.snapshotId);
  assert.equal(openReviewRelease.status, 409, 'the open review still pins the version after task cancellation');
  assert.deepEqual(await openReviewRelease.json(), { error: 'snapshot-protected' });
  assert.equal((await control(owner, retained)).status, 200);

  const resolved = await post(projectPath + '/review', { type: 'resolve', threadId },
    { ...owner.headers, 'Idempotency-Key': 'resolve-old-figure-review' });
  assert.equal(resolved.status, 201);
  assert.deepEqual(read(await resolved.json(), ['type', 'threadId']), { type: 'resolve', threadId });
  const release = await releaseVersion(second.snapshotId);
  assert.equal(release.status, 200);
  assert.equal((await release.json()).retainedDownloads, true);
  assert.equal((await control(owner, retained)).status, 404);
  assert.equal((await download(olderRow)).status, 404);
  assert.deepEqual((await (await list('?before=3')).json()).versions, []);
  assert.equal((await post('/api/latex/auth/logout', {}, owner.headers)).status, 204);
  assert.equal((await list()).status, 401);
  assert.equal((await download(currentRow)).status, 401);
});

test('replaces a saved inline figure once through the signed room and preserves its older bytes', { timeout: 15_000 }, async (t) => {
  const { databasePath, now, request, post, control, signIn, connectReplacementPeer } = await privateAssetFixture(t);
  const [owner, editor, viewer, outsider] = await Promise.all(['inline-owner', 'inline-editor', 'inline-viewer', 'inline-outsider'].map(signIn));

  const path = 'figures/inline.png';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNYq+sOAAKsASIyN1rmAAAAAElFTkSuQmCC', 'base64');
  const comment = Buffer.from('tEXtComment\0' + 'Original figure caption. '.repeat(1800));
  const chunk = Buffer.alloc(comment.length + 8);
  chunk.writeUInt32BE(comment.length - 4);
  comment.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(comment), chunk.length - 4);
  const original = new Uint8Array(Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]));
  const originalDoc = new Y.Doc();
  Y.applyUpdate(originalDoc, blankLatexAccountStarter('Inline figure manuscript'));
  originalDoc.getMap('files').set(path, original);
  const originalUpdate = Y.encodeStateAsUpdate(originalDoc);
  originalDoc.destroy();

  const store = openLatexCloudStore(databasePath, { now });
  const { receipt: base } = store.provisionProject({ projectId, ownerId: owner.accountId, title: 'Inline figure manuscript',
    payload: originalUpdate, members: [{ accountId: editor.accountId, role: 'editor' }, { accountId: viewer.accountId, role: 'viewer' }] });
  store.close();
  assert.equal(base.headRevision, 1);
  const peers = await Promise.all([owner, editor].map(connectReplacementPeer));
  for (const { proof, replica } of peers) {
    assert.equal(proof.privateAssetReplacement, true);
    assert.equal(proof.privateInlineReplacement, true, 'the signed room advertises inline attachment replacement');
    assert.equal(proof.revision, base.headRevision);
    assert.deepEqual(replica.getMap('files').get(path), original);
  }
  assert.equal(peers[0].proof.roomEpoch, peers[1].proof.roomEpoch);

  const previous = { kind: 'inline-binary-v1', bytes: original.byteLength, sha256: sha256(original) };
  for (const [i, member] of peers.entries()) {
    const { actor, proof } = member;
    const next = Buffer.from('Durable replacement figure fixture ' + i);
    const input = { path, byteLength: next.byteLength, sha256: sha256(next), snapshotId: base.snapshotId };
    const pending = await post(projectPath + '/private-assets/uploads', input, { ...actor.headers,
      'Idempotency-Key': 'inline-figure-replacement-' + i, [expectedRevision]: String(base.headRevision) });
    assert.equal(pending.status, 201);
    const { uploadId } = await pending.json();
    const permit = await control(actor, { action: 'authorize-confirm', uploadId });
    assert.equal(permit.status, 200);
    const { intent } = await permit.json();
    const observed = { key: 'staged/' + uploadId, bytes: input.byteLength, sha256: input.sha256,
      r2Version: 'version-' + uploadId, etag: 'a'.repeat(32) };
    const confirmed = await control(actor, { action: 'commit-upload', uploadId, intent, observed });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(await confirmed.json(), { ...observed, assetId: uploadId });
    const replacement = { kind: 'private-asset-v1', assetId: uploadId, bytes: input.byteLength, sha256: input.sha256 };
    member.command = { path, snapshotId: base.snapshotId, roomEpoch: proof.roomEpoch, previous, replacement };
    assert.ok(Buffer.byteLength(JSON.stringify(member.command)) < 512 && original.byteLength > 40_000,
      'the replacement request carries the old attachment digest and length only');
  }

  const replace = (actor, command) => post(projectPath + '/private-assets/replacements', command,
    { ...actor.headers, [expectedRevision]: String(base.headRevision) });
  const [first, second] = peers;
  const wrongDigest = { ...previous, sha256: '0'.repeat(64) };
  const wrongSize = { ...previous, bytes: previous.bytes - 1 };
  for (const [actor, command, status, error] of [
    [viewer, first.command, 404, 'not-found'],
    [outsider, first.command, 404, 'not-found'],
    [editor, first.command, 409, 'private-asset-unavailable'],
    [owner, { ...first.command, previous: wrongDigest }, 409, 'private-asset-replacement-changed'],
    [owner, { ...first.command, previous: wrongSize }, 409, 'private-asset-replacement-changed'],
    [owner, { ...first.command, previous: { ...previous, sha256: previous.sha256.toUpperCase() } }, 400, 'private-asset-input'],
    [owner, { ...first.command, previous: { ...previous, raw: 'unneeded' } }, 400, 'private-asset-input'],
    [owner, { ...first.command, replacement: previous }, 400, 'private-asset-input'],
  ]) {
    const response = await replace(actor, command);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
  }

  for (const { peer } of peers) peer.pause();
  const outcomes = await Promise.all(peers.map(({ actor, command }) => replace(actor, command)));
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), [200, 409]);
  const winnerIndex = outcomes.findIndex(({ status }) => status === 200);
  const winner = peers[winnerIndex], loser = peers[1 - winnerIndex];
  const reference = winner.command.replacement;
  assert.deepEqual(await outcomes[winnerIndex].json(), { reference });
  assert.deepEqual(await outcomes[1 - winnerIndex].json(), { error: 'private-asset-replacement-changed' });
  const replay = await replace(winner.actor, winner.command);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { reference });
  const changedReplay = await replace(winner.actor, { ...winner.command, previous: wrongDigest });
  assert.equal(changedReplay.status, 409);
  assert.deepEqual(await changedReplay.json(), { error: 'private-asset-replacement-changed' });
  for (const { peer, replica, updates } of peers) {
    assert.equal(updates.length, 0);
    assert.deepEqual(replica.getMap('files').get(path), original);
    peer.resume();
  }
  await Promise.all(peers.map(({ updated }) => updated));
  for (const { replica, updates } of peers) {
    assert.deepEqual(replica.getMap('files').get(path), reference);
    assert.equal(updates.length, 1, 'exactly the winning change is broadcast');
    assert.ok(updates[0].byteLength < 512);
  }
  const scope = { action: 'authorize-read', method: 'GET', scope: 'working', projectId, path,
    revision: base.headRevision, snapshotId: base.snapshotId, roomEpoch: winner.proof.roomEpoch };
  assert.equal((await control(winner.actor, { ...scope, assetId: reference.assetId })).status, 200);
  assert.equal((await control(loser.actor, { ...scope, assetId: loser.command.replacement.assetId })).status, 404);
  const unsaved = await request(projectPath + '/snapshot', { headers: owner.headers });
  assert.equal(unsaved.status, 200);
  assert.deepEqual(new Uint8Array(await unsaved.arrayBuffer()), originalUpdate);

  const saved = await request(projectPath + '/snapshot', { method: 'PUT', body: Y.encodeStateAsUpdate(winner.replica),
    headers: { ...owner.headers, 'Content-Type': snapshotMedia, 'Idempotency-Key': 'save-inline-figure-replacement',
      [expectedRevision]: String(base.headRevision) } });
  assert.equal(saved.status, 200);
  const head = await saved.json();
  assert.equal(head.headRevision, 2);
  const retained = await request(projectPath + '/snapshots/' + base.snapshotId, { headers: {
    ...owner.headers, [expectedRevision]: String(base.headRevision),
  } });
  assert.equal(retained.status, 200);
  const oldUpdate = new Uint8Array(await retained.arrayBuffer());
  assert.deepEqual(oldUpdate, originalUpdate);
  const current = await request(projectPath + '/snapshot', { headers: owner.headers });
  assert.equal(current.status, 200);
  const currentUpdate = new Uint8Array(await current.arrayBuffer());
  assert.ok(currentUpdate.byteLength < oldUpdate.byteLength);
  for (const [bytes, expected] of [[oldUpdate, original], [currentUpdate, reference]]) {
    const readback = new Y.Doc();
    try {
      Y.applyUpdate(readback, bytes);
      assert.deepEqual(readback.getMap('files').get(path), expected);
    } finally { readback.destroy(); }
  }
});
