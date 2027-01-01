import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as encoding from 'lib0/encoding';
import { WebSocket } from 'ws';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions, sessionLifetimeSeconds } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';

const siteOrigin = 'https://tools.example.test';
const projectId = 'account-archive';
const ordinary = 'ordinary-project';
const opaque = 'opaque-project';
const empty = 'empty-project';
const projectPath = id => '/api/latex/projects/' + id;
const checkpoint = 'X-Strata-Checkpoint-Owner';
const revisionHeader = 'X-Strata-Expected-Revision';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'account-manifest-'));
  const databasePath = join(directory, 'account.sqlite');
  let time = 1_800_000_000_000;
  const now = () => time;
  let server;
  const stop = async () => {
    server?.closeRooms();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  };
  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true });
  });

  function signIn(subject) {
    const sessions = openLatexAccountSessions(databasePath, now);
    try {
      const { token, state } = sessions.createLogin('en');
      assert.ok(sessions.claimLogin(token, state));
      const signed = sessions.completeLogin(token, { issuer: 'https://identity.example.test', subject }, { state });
      return { principal: sessions.principal(signed), Cookie: '__Host-strata-latex-session=' + signed };
    } finally { sessions.close(); }
  }
  const ownerAccount = signIn('owner');
  const editorAccount = signIn('editor');
  const viewerAccount = signIn('viewer');
  const unrelated = signIn('unrelated');
  const ownerId = ownerAccount.principal.accountId;
  const seed = blankLatexAccountStarter('Account archive fixture');
  const store = openLatexCloudStore(databasePath, { now });
  let saved;
  let standard;
  try {
    saved = store.provisionProject({ projectId, ownerId, title: 'Account archive fixture', payload: seed, members: [
      { accountId: editorAccount.principal.accountId, role: 'editor' },
      { accountId: viewerAccount.principal.accountId, role: 'viewer' },
    ] }).receipt;
    standard = store.provisionProject({ projectId: ordinary, ownerId, title: 'Ordinary project',
      payload: blankLatexAccountStarter('Ordinary project'), members: [] }).receipt;
    using writer = new DatabaseSync(databasePath);
    for (const id of [opaque, empty]) writer.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run(id, ownerId);
    store.commitSnapshot(ownerAccount.principal, { projectId: opaque, operationId: 'opaque-head', expectedRevision: 0,
      payload: Buffer.from('legacy opaque source') });
  } finally { store.close(); }

  let origin;
  async function start() {
    server = createLatexAccountServer({ databasePath, now, siteOrigin, apiOrigin: 'https://account.example.test', workingDraftMs: 60_000,
      identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail },
      privateAssets: { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] } });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: t.signal });
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  await start();

  const request = (path, init = {}) => fetch(origin + path, { ...init,
    headers: { Origin: siteOrigin, ...init.headers }, signal: t.signal });
  async function authenticate({ Cookie }) {
    const response = await request('/api/latex/auth/session?include=checkpoint-owner', { headers: { Cookie } });
    const { checkpointOwner } = await response.json();
    assert.ok(checkpointOwner);
    return { Cookie, [checkpoint]: checkpointOwner };
  }
  const [owner, editor, viewer, outsider] = await Promise.all([ownerAccount, editorAccount, viewerAccount, unrelated].map(authenticate));

  function read({ headers = owner, id = projectId, revision = '1', query = 'manifest' } = {}) {
    return request(projectPath(id) + '?exportDraft=' + query, { headers: { [revisionHeader]: revision, ...headers } });
  }

  async function editRoom() {
    const doc = new Y.Doc({ gc: false });
    Y.applyUpdate(doc, seed);
    const socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/latex/rooms/' + projectId,
      { headers: { Origin: siteOrigin, Cookie: editor.Cookie } });
    t.after(() => { socket.terminate(); doc.destroy(); });
    const control = new EventEmitter();
    socket.on('message', (bytes, binary) => {
      if (!binary) {
        const data = JSON.parse(bytes);
        control.emit(data.type, data);
      }
    });
    await once(socket, 'open', { signal: t.signal });
    const receive = async type => (await once(control, type, { signal: t.signal }))[0];
    let response = receive('checkpoint-ready');
    socket.send(Buffer.from('Strata/checkpoint-v1'));
    assert.equal((await response).revision, 1);
    response = receive('working-draft');
    socket.send(Buffer.from('Strata/working-draft-v1'));
    assert.equal((await response).status, 'idle');
    return { doc, async append(text) {
      const pending = receive('working-draft');
      const vector = Y.encodeStateVector(doc);
      doc.getMap('files').get('main.tex').insert(0, text);
      const message = encoding.createEncoder();
      encoding.writeVarUint(message, 0);
      sync.writeUpdate(message, Y.encodeStateAsUpdate(doc, vector));
      socket.send(encoding.toUint8Array(message));
      assert.equal((await pending).status, 'pending');
    } };
  }

  return { databasePath, owner, editor, viewer, outsider, seed, saved, standard, request, read, editRoom,
    async restart() { await stop(); await start(); },
    expire() { time += sessionLifetimeSeconds * 1000 + 1; },
    signInOwner: () => authenticate(signIn('owner')) };
}

async function expectJson(pending, status, body) {
  const response = await pending;
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), body);
  return response;
}

test('the manifest is a signed owner read, with exact head identity and existing retained-download authority', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const expected = { projectId, revision: 1, snapshotId: f.saved.snapshotId, headDigest: digest(f.seed),
    draftDigest: null, retainedDownloads: true };
  const initial = await expectJson(f.read(), 200, expected);
  assert.equal(initial.headers.get('cache-control'), 'private, no-store');
  const snapshot = await f.request(projectPath(projectId) + '/snapshot', { headers: { ...f.owner, [revisionHeader]: '1' } });
  assert.equal(snapshot.status, 200);
  assert.equal(digest(Buffer.from(await snapshot.arrayBuffer())), expected.headDigest);
  await expectJson(f.read({ id: ordinary }), 200, { projectId: ordinary, revision: 1, snapshotId: f.standard.snapshotId,
    headDigest: f.standard.digest, draftDigest: null, retainedDownloads: false });
  await expectJson(f.request(projectPath(ordinary) + '/snapshots', { headers: f.owner }), 404, { error: 'not-found' });
  await expectJson(f.read({ id: opaque }), 422, { error: 'draft-export-format' });
  await expectJson(f.read({ id: empty, revision: '0' }), 400, { error: 'draft-export-input' });
  await expectJson(f.read({ query: 'manifest&exportDraft=1' }), 400, { error: 'draft-export-input' });
  for (const query of ['1', 'check']) {
    const noDraft = await f.read({ query });
    assert.equal(noDraft.status, 204);
    assert.equal(noDraft.headers.get('x-strata-project-revision'), '1');
    assert.equal((await noDraft.arrayBuffer()).byteLength, 0);
  }

  for (const headers of [f.editor, f.viewer, f.outsider]) await expectJson(f.read({ headers }), 404, { error: 'not-found' });
  await expectJson(f.read({ headers: {} }), 401, { error: 'sign-in-required' });
  await expectJson(f.read({ headers: { Cookie: f.owner.Cookie } }), 409, { error: 'review-session-changed' });
  await expectJson(f.read({ headers: { ...f.owner, [checkpoint]: f.editor[checkpoint] } }), 409, { error: 'review-session-changed' });
  await expectJson(f.read({ headers: { ...f.owner, Origin: 'https://other.example.test' } }), 403, { error: 'request-origin' });
  const sharing = await f.request(projectPath(projectId) + '/sharing', { method: 'POST',
    headers: { ...f.owner, 'Content-Type': 'application/json', 'Idempotency-Key': 'manifest-test-link' },
    body: JSON.stringify({ role: 'viewer', duration: '1h', password: '' }) });
  assert.equal(sharing.status, 201);
  const { link } = await sharing.json();
  const admitted = await f.request('/api/latex/project-access/redeem', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: link.token, password: '' }) });
  assert.equal(admitted.status, 200);
  const guestCookie = admitted.headers.get('set-cookie').split(';', 1)[0];
  assert.equal((await f.request(projectPath(projectId), { headers: { Cookie: guestCookie } })).status, 200);
  await expectJson(f.read({ headers: { Cookie: guestCookie } }), 401, { error: 'sign-in-required' });
  await expectJson(f.read({ headers: { ...f.owner, Authorization: 'Bearer ' + link.token } }), 404, { error: 'not-found' });

  f.expire();
  await expectJson(f.read(), 401, { error: 'sign-in-required' });
  const renewed = await f.signInOwner();
  await expectJson(f.read({ headers: { ...renewed, [checkpoint]: f.owner[checkpoint] } }), 409, { error: 'review-session-changed' });
  await expectJson(f.read({ headers: renewed }), 200, expected);
});

test('a busy editing room can retry safely and an edit or save changes the manifest', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const initial = await (await f.read()).json();
  const room = await f.editRoom();
  await room.append('% First collaborator edit\n');
  {
    using lock = new DatabaseSync(f.databasePath);
    lock.exec('BEGIN IMMEDIATE');
    const countDrafts = () => lock.prepare('SELECT count(*) AS count FROM latex_working_drafts').get().count;
    assert.equal(countDrafts(), 0);
    await expectJson(f.read({ headers: f.editor }), 404, { error: 'not-found' });
    const blocked = await expectJson(f.read(), 503, { error: 'working-draft-busy' });
    assert.equal(blocked.headers.get('retry-after'), '1');
    assert.equal(countDrafts(), 0);
  }

  async function currentDraft(expectedPrefix) {
    const manifestResponse = await f.read();
    assert.equal(manifestResponse.status, 200);
    const manifest = await manifestResponse.json();
    const exported = await f.read({ query: '1' });
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get('x-strata-snapshot-id'), initial.snapshotId);
    const bytes = Buffer.from(await exported.arrayBuffer());
    const draftDigest = digest(bytes);
    assert.equal(exported.headers.get('x-strata-snapshot-sha256'), draftDigest);
    assert.deepEqual(manifest, { ...initial, draftDigest });
    await expectJson(f.read({ query: 'check' }), 200, { projectId, revision: 1, snapshotId: initial.snapshotId, draftDigest });
    const decoded = new Y.Doc();
    try {
      Y.applyUpdate(decoded, bytes);
      assert.ok(decoded.getMap('files').get('main.tex').toString().startsWith(expectedPrefix));
    } finally { decoded.destroy(); }
    return manifest;
  }

  const first = await currentDraft('% First collaborator edit\n');
  await expectJson(f.read(), 200, first);
  await room.append('% New unsaved text\n');
  const second = await currentDraft('% New unsaved text\n% First collaborator edit\n');
  assert.notEqual(second.draftDigest, first.draftDigest);
  await f.restart();
  await expectJson(f.read(), 200, second);
  {
    using writer = new DatabaseSync(f.databasePath);
    const setDigest = writer.prepare('UPDATE latex_working_drafts SET digest = ? WHERE project_id = ?');
    setDigest.run('0'.repeat(64), projectId);
    try { await expectJson(f.read(), 503, { error: 'snapshot-unavailable' }); }
    finally { setDigest.run(second.draftDigest, projectId); }
  }

  const saved = await f.request(projectPath(projectId) + '/snapshot', { method: 'PUT', body: Y.encodeStateAsUpdate(room.doc),
    headers: { ...f.editor, 'Content-Type': 'application/vnd.strata.yjs-covered-update',
      'Idempotency-Key': 'manifest-new-snapshot', [revisionHeader]: '1' } });
  assert.equal(saved.status, 200);
  const receipt = await saved.json();
  assert.equal(receipt.headRevision, 2);
  const stale = await expectJson(f.read(), 409, { error: 'revision-conflict' });
  assert.equal(stale.headers.get('x-strata-project-revision'), '2');
  await expectJson(f.read({ revision: '2' }), 200, { ...initial, revision: 2,
    snapshotId: receipt.snapshotId, headDigest: receipt.digest });
  assert.equal((await f.read({ revision: '2', query: 'check' })).status, 204);
});

test('a stale storage panel cannot release history after a fresh login or ownership transfer', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const project = projectPath(projectId);
  const room = await f.editRoom();
  for (let revision = 1; revision < 5; revision++) {
    await room.append('% Saved edit ' + revision + '\n');
    const saved = await f.request(project + '/snapshot', { method: 'PUT', body: Y.encodeStateAsUpdate(room.doc),
      headers: { ...f.editor, 'Content-Type': 'application/vnd.strata.yjs-covered-update',
        'Idempotency-Key': 'collaborator-save-' + revision, [revisionHeader]: String(revision) } });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).headRevision, revision + 1);
  }
  await room.append('% Still in the working draft\n');
  const draft = await (await f.read({ query: 'check', revision: '5' })).json();
  assert.ok(draft.draftDigest);
  const storage = headers => f.request(project + '/storage', { headers });
  const before = await (await storage(f.owner)).json();
  assert.equal(before.retention.preview.count, 2);
  const configure = headers => f.request(project + '/storage', { method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, previewToken: before.retention.preview.token }) });
  const release = (headers, version) => f.request(project + '/snapshots/' + version.snapshotId, { method: 'DELETE', headers });
  async function rejectStale(current) {
    const stale = { ...current, [checkpoint]: f.owner[checkpoint] };
    const error = { error: 'review-session-changed' };
    await expectJson(f.read({ headers: stale, query: 'check', revision: '5' }), 409, error);
    await expectJson(storage(stale), 409, error);
    await expectJson(configure(stale), 409, error);
    await expectJson(release(stale, before.olderVersion), 409, error);
    const after = await (await storage(current)).json();
    assert.deepEqual(after.retention, before.retention);
    assert.deepEqual(after.projectUsage, before.projectUsage);
    assert.deepEqual(after.olderVersion, before.olderVersion);
  }
  await rejectStale(await f.signInOwner());

  const { members } = await (await f.request(project + '/sharing', { headers: f.owner })).json();
  const memberId = members.find(member => member.role === 'editor').removalId;
  async function transfer(headers, input) {
    const response = await f.request(project + '/transfer', { method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    assert.equal(response.status, 200);
    return response.json();
  }
  const { fingerprint } = await transfer(f.owner, { action: 'preview', memberId });
  const { id } = await transfer(f.owner, { action: 'offer', memberId, fingerprint });
  assert.equal((await transfer(f.editor, { action: 'accept', id, fingerprint })).state, 'accepted');
  await rejectStale(f.editor);
  await expectJson(f.read({ query: 'check', revision: '5' }), 404, { error: 'not-found' });
  await expectJson(f.read({ headers: f.editor, query: 'check', revision: '5' }), 200, draft);
  const reduced = await (await configure(f.editor)).json();
  assert.equal(reduced.projectUsage.retainedVersions, 3);
  assert.equal((await (await release(f.editor, reduced.olderVersion)).json()).projectUsage.retainedVersions, 2);
  await expectJson(f.read({ headers: f.editor, query: 'check', revision: '5' }), 200, draft);
});

test('the manifest tracks the physical head when a legacy rollback preserves the logical revision', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const doc = new Y.Doc();
  let changed;
  try {
    Y.applyUpdate(doc, f.seed);
    doc.getMap('files').get('main.tex').insert(0, '% Saved then rolled back\n');
    changed = Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
  const saved = await f.request(projectPath(projectId) + '/snapshot', { method: 'PUT', body: changed,
    headers: { ...f.owner, 'Content-Type': 'application/vnd.strata.yjs-covered-update',
      'Idempotency-Key': 'legacy-rollback-source', [revisionHeader]: '1' } });
  assert.equal(saved.status, 200);
  const receipt = await saved.json();
  const expected = { projectId, revision: 2, snapshotId: receipt.snapshotId, headDigest: digest(changed),
    draftDigest: null, retainedDownloads: true };
  await expectJson(f.read({ revision: '2' }), 200, expected);

  using writer = new DatabaseSync(f.databasePath);
  writer.prepare('UPDATE latex_projects SET head_snapshot_id = ? WHERE id = ?').run(f.saved.snapshotId, projectId);
  await expectJson(f.read({ revision: '2' }), 200, { ...expected, snapshotId: f.saved.snapshotId, headDigest: digest(f.seed) });
  const snapshot = await f.request(projectPath(projectId) + '/snapshot', { headers: { ...f.owner, [revisionHeader]: '2' } });
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.headers.get('x-strata-project-revision'), '2');
  assert.deepEqual(Buffer.from(await snapshot.arrayBuffer()), Buffer.from(f.seed));
  const retained = await f.request(projectPath(projectId) + '/snapshots', { headers: f.owner });
  assert.equal(retained.status, 200);
  const versions = await retained.json();
  assert.equal(versions.headRevision, 2);
  assert.equal(versions.versions.find(version => version.isHead).revision, 1);
});
