import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { retainedAuthorHistoryAccept } from '../../src/latex/accountEndpoint.js';
import { putProject } from '../../src/latex/project.js';
import privateAssetsWorker from '../../tools/latex-private-assets-worker.mjs';

const siteOrigin = 'https://transfer.example.test';
const projectId = 'transfer-manuscript';
const ownerProject = 'owner-separate-project';
const editorProject = 'editor-separate-project';
const projectPath = id => `/api/latex/projects/${id}`;
const manuscript = projectPath(projectId);
const transferPath = manuscript + '/transfer';
const marker = 'X-Strata-Checkpoint-Owner';
const expectedRevision = 'X-Strata-Expected-Revision';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const workingNote = 'These words have never been saved as a formal version.\n';

async function json(pending, status = 200) {
  const response = await pending;
  const value = await response.json();
  assert.equal(response.status, status, `${response.url} ${JSON.stringify(value)}`);
  return value;
}

async function bytes(pending) {
  const response = await pending;
  assert.equal(response.status, 200, await response.clone().text());
  return Buffer.from(await response.arrayBuffer());
}

async function fixture(t, { bothInQuota = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'latex-transfer-'));
  const databasePath = join(directory, 'account.sqlite');
  const now = () => Date.UTC(2026, 11, 12);
  let server;
  let http;
  const rooms = new Set();
  async function stop() {
    for (const room of rooms) room.close();
    server?.closeRooms();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });

  function signIn(sessions, subject, displayName) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const signed = sessions.completeLogin(token, { issuer: 'https://identity.example.test', subject, displayName }, { state });
    return { id: sessions.principal(signed).accountId, displayName, cookie: `__Host-strata-latex-session=${signed}` };
  }
  const sessions = openLatexAccountSessions(databasePath, now);
  let owner, editor;
  try {
    owner = signIn(sessions, 'transfer-owner', 'Transfer Author');
    editor = signIn(sessions, 'transfer-editor', 'Transfer Collaborator');
  } finally { sessions.close(); }

  const quotaUsagePilot = { accountIds: bothInQuota ? [owner.id, editor.id] : [owner.id], enforce: true };
  const privateAssets = { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId, editorProject] };
  const authority = createPrivateAssetAuthority(privateAssets, { now, audience: siteOrigin });
  const store = openLatexCloudStore(databasePath, { now, quotaUsagePilot, privateAssetAuthority: authority });
  function provision(id, account, members = []) {
    const doc = new Y.Doc();
    try {
      putProject(doc, { title: id, main: 'main.tex', files: { 'main.tex': `Initial manuscript for ${id}.\n` } });
      return store.provisionProject({ projectId: id, ownerId: account.id, title: id, members,
        payload: Y.encodeStateAsUpdate(doc) }).receipt;
    } finally { doc.destroy(); }
  }
  let initial, editorSeed;
  try {
    initial = provision(projectId, owner, [{ accountId: editor.id, role: 'editor' }]);
    provision(ownerProject, owner);
    editorSeed = provision(editorProject, editor);
  } finally { store.close(); }

  async function start() {
    server = createLatexAccountServer({ siteOrigin, databasePath, now, privateAssets, quotaUsagePilot, workingDraftMs: 20,
      identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail } });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: t.signal });
    http = `http://127.0.0.1:${server.address().port}`;
  }
  function request(peer, path, { headers, ...options } = {}) {
    return fetch(http + path, { ...options, headers: { Origin: siteOrigin, ...peer?.headers, ...headers }, signal: t.signal });
  }
  function post(peer, path, input, headers = {}) {
    return request(peer, path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(input) });
  }
  await start();
  for (const peer of [owner, editor]) {
    peer.headers = { Cookie: peer.cookie };
    const { checkpointOwner } = await json(request(peer, '/api/latex/auth/session?include=checkpoint-owner'));
    assert.ok(checkpointOwner);
    peer.headers[marker] = checkpointOwner;
  }

  function joinRoom(peer) {
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`${http.replace('http:', 'ws:')}/api/latex/rooms`, projectId, doc, {
      connect: false, disableBc: true,
      WebSocketPolyfill: class extends WebSocket {
        constructor(url) { super(url, { origin: siteOrigin, headers: { Cookie: peer.cookie } }); }
      },
    });
    const ready = new Promise(resolve => provider.on('sync', synced => { if (synced) resolve(); }));
    const room = { files: doc.getMap('files'), ready, close() { rooms.delete(room); provider.destroy(); doc.destroy(); } };
    rooms.add(room);
    provider.connect();
    return room;
  }

  const objects = new Map();
  const workerEnv = {
    PRIVATE_ASSETS_ENABLED: '1', WORKBENCH_ORIGIN: siteOrigin, ACCOUNT_CONTROL_ORIGIN: siteOrigin,
    PRIVATE_ASSETS_CONTROL_KEY: privateAssets.controlKey.toString('base64url'),
    PRIVATE_PAYLOADS: {
      async head(key) { return objects.get(key)?.metadata; },
      async get(key, { onlyIf }) {
        const record = objects.get(key);
        if (!record || record.metadata.etag !== onlyIf.etagMatches) return null;
        return { ...record.metadata, body: new Blob([record.body]).stream() };
      },
    },
    ACCOUNT: { async fetch(request) {
      return fetch(http + new URL(request.url).pathname, { method: 'POST', headers: request.headers,
        body: await request.text(), signal: request.signal });
    } },
  };
  function workerRequest(peer, path, method = 'GET') {
    return privateAssetsWorker.fetch(new Request(siteOrigin + '/api/latex/payload' + path, {
      method, headers: { Origin: siteOrigin, ...peer.headers }, signal: t.signal,
    }), workerEnv);
  }
  function reserve(peer, id, version, path, byteLength, digest) {
    return post(peer, projectPath(id) + '/private-assets/uploads', { path, byteLength, sha256: digest, snapshotId: version.snapshotId },
      { [expectedRevision]: String(version.snapshotRevision), 'Idempotency-Key': 'reserve-' + sha256(path).slice(0, 20) });
  }
  async function attachment(peer, version, path, text) {
    const body = Buffer.from(text);
    const digest = sha256(body);
    const { uploadId } = await json(reserve(peer, projectId, version, path, body.length, digest), 201);
    const key = 'staged/' + uploadId;
    const metadata = { key, size: body.length, version: 'version-' + uploadId, etag: digest.slice(0, 32),
      checksums: { sha256: Uint8Array.from(Buffer.from(digest, 'hex')).buffer } };
    objects.set(key, { metadata, body });
    const reference = await json(workerRequest(peer, `/uploads/${uploadId}/confirm`, 'POST'));
    return { path, reference, body, etag: metadata.etag };
  }

  return {
    owner, editor, initial, editorSeed, request, post, joinRoom, attachment, reserve,
    async restart() { await stop(); await start(); },
    async member() {
      const { members } = await json(request(owner, manuscript + '/sharing'));
      const member = members.find(item => item.role === 'editor');
      assert.equal(member?.displayName, editor.displayName);
      assert.ok(member.removalId);
      return member.removalId;
    },
    transfer: peer => request(peer, transferPath),
    act: (peer, input) => post(peer, transferPath, input),
    quota: peer => json(request(peer, '/api/latex/project-quota')),
    storage: (peer, id) => json(request(peer, projectPath(id) + '/storage')),
    history: peer => request(peer, manuscript + '/snapshots', { headers: { Accept: retainedAuthorHistoryAccept } }),
    retained: (peer, version) => request(peer, `${manuscript}/snapshots/${version.snapshotId}`,
      { headers: { [expectedRevision]: String(version.snapshotRevision) } }),
    snapshot: peer => request(peer, manuscript + '/snapshot'),
    save: (peer, doc, revision) => json(request(peer, manuscript + '/snapshot', { method: 'PUT',
      headers: { 'Content-Type': 'application/vnd.strata.yjs-covered-update', [expectedRevision]: String(revision),
        'Idempotency-Key': `transfer-version-after-${revision}` }, body: Y.encodeStateAsUpdate(doc) })),
    draft: (peer, revision, check = false) => request(peer, manuscript + `?exportDraft=${check ? 'check' : 1}`,
      { headers: { [expectedRevision]: String(revision) } }),
    readAsset(peer, scope, version, item, draftDigest) {
      const query = new URLSearchParams({ scope, revision: String(version.snapshotRevision), path: item.path,
        ...(draftDigest && { draftDigest }) });
      return workerRequest(peer, `/projects/${projectId}/assets/${item.reference.assetId}/versions/${version.snapshotId}?${query}`);
    },
  };
}

async function preview(f, memberId) {
  const value = await json(f.act(f.owner, { action: 'preview', memberId }));
  assert.equal(value.state, 'preview');
  assert.ok(value.fingerprint);
  return value;
}

async function offer(f, memberId) {
  const { fingerprint } = await preview(f, memberId);
  const operation = { action: 'offer', memberId, fingerprint };
  const value = await json(f.act(f.owner, operation));
  assert.equal(value.state, 'offered');
  assert.ok(value.id);
  const incoming = await json(f.transfer(f.editor));
  assert.equal(incoming.state, 'incoming');
  assert.equal(incoming.id, value.id);
  assert.equal(incoming.fingerprint, fingerprint);
  return { operation, accept: { action: 'accept', id: value.id, fingerprint: incoming.fingerprint } };
}

async function roles(f, ownerRole = 'owner', editorRole = 'editor') {
  assert.equal((await json(f.request(f.owner, manuscript))).role, ownerRole);
  assert.equal((await json(f.request(f.editor, manuscript))).role, editorRole);
}

async function until(t, check) {
  while (!await check()) await wait(10, undefined, { signal: t.signal });
}

test('transfer requires both signed decisions and withdraws canceled and declined offers', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const memberId = await f.member();
  const { owner, editor } = f;
  const input = { action: 'preview', memberId };
  const available = { projectId, state: 'available' };
  const none = { projectId, state: 'none' };
  assert.deepEqual(await json(f.transfer(owner)), available);
  assert.deepEqual(await json(f.transfer(editor)), none);
  await json(f.request(undefined, transferPath), 401);
  await json(f.post(undefined, transferPath, input), 401);
  await json(f.request({ headers: { Cookie: owner.cookie } }, transferPath), 409);
  await json(f.post(owner, transferPath, input, { [marker]: editor.headers[marker] }), 409);
  await json(f.post(owner, transferPath, input, { Origin: 'https://other.example.test' }), 403);
  await json(f.post(owner, transferPath, input, { 'Content-Type': 'text/plain' }), 415);

  for (const [peer, action] of [[owner, 'cancel'], [editor, 'decline']]) {
    const { accept, operation } = await offer(f, memberId);
    await json(f.act(owner, accept), 409);
    await json(f.act(editor, { ...accept, fingerprint: '0'.repeat(64) }), 409);
    await roles(f);
    const withdraw = { action, id: accept.id };
    const withdrawn = await json(f.act(peer, withdraw));
    assert.equal(withdrawn.id, accept.id);
    assert.deepEqual(await json(f.act(peer, withdraw)), withdrawn);
    await json(f.act(editor, accept), 409);
    await json(f.act(owner, operation), 409);
    assert.deepEqual(await json(f.transfer(owner)), available);
    assert.deepEqual(await json(f.transfer(editor)), none);
    await roles(f);
  }

  const { accept } = await offer(f, memberId);
  const demote = await f.request(owner, manuscript + '/sharing/members/' + memberId, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'viewer' }) });
  assert.equal(demote.status, 204);
  await roles(f, 'owner', 'viewer');
  await json(f.transfer(editor), 404);
  await json(f.act(editor, accept), 404);
  assert.deepEqual(await json(f.transfer(owner)), available);
});

test('an edit to the working draft invalidates consent while the saved head stays fixed', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const { owner, editor } = f;
  const memberId = await f.member();
  const editing = f.joinRoom(editor);
  const observing = f.joinRoom(owner);
  await Promise.all([editing.ready, observing.ready]);
  const saved = await bytes(f.snapshot(owner));
  const { accept } = await offer(f, memberId);
  editing.files.set('work.tex', workingNote);
  await until(t, () => observing.files.get('work.tex')?.toString() === workingNote);
  assert.equal((await json(f.act(editor, accept), 409)).error, 'transfer-changed');
  const stale = await json(f.transfer(editor));
  assert.equal(stale.issue, 'transfer-changed');
  assert.equal(stale.fingerprint, undefined);
  assert.deepEqual(await bytes(f.snapshot(owner)), saved);
  await json(f.draft(owner, 1, true));
  await roles(f);
  await json(f.act(owner, { action: 'cancel', id: accept.id }));
  assert.notEqual((await preview(f, memberId)).fingerprint, accept.fingerprint);
});

test('transfer protects storage policy and rejects recipient quota overflow', { timeout: 10_000 }, async t => {
  const unsupported = await fixture(t, { bothInQuota: false });
  const unsupportedPreview = await json(unsupported.act(unsupported.owner, { action: 'preview', memberId: await unsupported.member() }), 409);
  assert.equal(unsupportedPreview.error, 'transfer-unsupported');
  await roles(unsupported);

  const f = await fixture(t);
  const { owner, editor, editorSeed } = f;
  const memberId = await f.member();
  const incomingBytes = (await f.quota(owner)).projects.find(item => item.id === projectId).totalBytes;
  const recipient = await f.quota(editor);
  const { accept } = await offer(f, memberId);
  let remaining = recipient.totalLimitBytes + 1 - recipient.totalBytes - incomingBytes;
  for (let n = 1; remaining > 0; n++) {
    const amount = Math.min(remaining, 32_000_000);
    const path = `quota-reservation-${n}.bin`;
    await json(f.reserve(editor, editorProject, editorSeed, path, amount, sha256(path)), 201);
    remaining -= amount;
  }
  assert.equal((await f.quota(editor)).totalBytes + incomingBytes, recipient.totalLimitBytes + 1);
  assert.equal((await json(f.act(editor, accept), 507)).error, 'account-quota-limit');
  assert.equal((await json(f.transfer(editor))).issue, 'account-quota-limit');
  await json(f.act(owner, { action: 'cancel', id: accept.id }));
  assert.equal((await json(f.act(owner, { action: 'preview', memberId }), 507)).error, 'account-quota-limit');
  await roles(f);
});

test('accepted transfer replays after restart and preserves history, private attachments and both quota ledgers', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  const { owner, editor } = f;
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  Y.applyUpdate(doc, await bytes(f.snapshot(owner)));
  const files = doc.getMap('files');
  const historical = await f.attachment(owner, f.initial, 'history.png', 'Historical private attachment.');
  files.set(historical.path, historical.reference);
  files.get('main.tex').insert(0, 'Saved by the collaborator.\n');
  const second = await f.save(editor, doc, 1);
  const current = await f.attachment(owner, second, 'current.png', 'Current private attachment.');
  files.delete(historical.path);
  files.set(current.path, current.reference);
  const third = await f.save(owner, doc, 2);
  const working = await f.attachment(editor, third, 'working.png', 'Working draft private attachment.');
  const editing = f.joinRoom(editor);
  await editing.ready;
  editing.files.doc.transact(() => {
    editing.files.set('work.tex', workingNote);
    editing.files.set(working.path, working.reference);
  });
  let beforeDraft;
  await until(t, async () => {
    const response = await f.draft(owner, 3);
    if (response.status === 204) return false;
    beforeDraft = await bytes(response);
    return true;
  });
  const beforeHead = await bytes(f.snapshot(owner));
  const beforeHistory = await json(f.history(owner));
  const beforeRetained = await bytes(f.retained(owner, second));
  assert.equal(beforeHistory.versions.find(item => item.revision === 2).savedBy.displayName, editor.displayName);
  const quotaBefore = await f.quota(owner);
  const recipientBefore = await f.quota(editor);
  const incomingQuota = quotaBefore.projects.find(item => item.id === projectId);
  assert.ok(incomingQuota.workingBytes > 0);
  const storageBefore = await f.storage(owner, projectId);
  const ownerStorageBefore = await f.storage(owner, ownerProject);
  const editorStorageBefore = await f.storage(editor, editorProject);
  const { link } = await json(f.post(owner, manuscript + '/sharing', { role: 'editor', duration: '1h', password: '' },
    { 'Idempotency-Key': 'transfer-old-link' }), 201);
  const redeemed = await f.post(undefined, '/api/latex/project-access/redeem', { token: link.token, password: '' });
  assert.equal(redeemed.status, 200);
  const guest = { headers: { Cookie: redeemed.headers.get('Set-Cookie').split(';')[0] } };
  assert.deepEqual(await bytes(f.snapshot(guest)), beforeHead);
  await json(f.transfer(guest), 401);

  const { operation, accept } = await offer(f, await f.member());
  const sameOffer = await json(f.act(owner, operation));
  assert.equal(sameOffer.id, accept.id);
  assert.equal(sameOffer.state, 'offered');
  const [accepted, retry] = await Promise.all([json(f.act(editor, accept)), json(f.act(editor, accept))]);
  assert.equal(accepted.state, 'accepted');
  assert.equal(accepted.id, accept.id);
  assert.deepEqual(retry, accepted);
  await roles(f, 'editor', 'owner');
  await f.restart();
  assert.deepEqual(await json(f.act(editor, accept)), accepted);
  await roles(f, 'editor', 'owner');

  assert.deepEqual(await bytes(f.snapshot(editor)), beforeHead);
  assert.deepEqual(await json(f.history(editor)), beforeHistory);
  assert.deepEqual(await bytes(f.retained(editor, second)), beforeRetained);
  assert.equal((await f.snapshot(guest)).status, 401);
  assert.equal((await f.history(owner)).status, 404);
  assert.equal((await f.draft(owner, 3)).status, 404);
  assert.deepEqual(await bytes(f.draft(editor, 3)), beforeDraft);
  const { draftDigest } = await json(f.draft(editor, 3, true));
  assert.equal(draftDigest, sha256(beforeDraft));
  const cold = f.joinRoom(editor);
  await cold.ready;
  assert.equal(cold.files.get('work.tex')?.toString(), workingNote);
  assert.deepEqual(cold.files.get(working.path), working.reference);
  for (const [scope, version, item, digest] of [
    ['retained', second, historical], ['current', third, current], ['draft-export', third, working, draftDigest],
  ]) {
    const response = await f.readAsset(editor, scope, version, item, digest);
    assert.deepEqual(await bytes(response), item.body);
    assert.equal(response.headers.get('ETag'), `"${item.etag}"`);
  }
  assert.equal((await f.readAsset(owner, 'draft-export', third, working, draftDigest)).status, 404);

  const ownerAfter = await f.quota(owner);
  const editorAfter = await f.quota(editor);
  assert.equal(ownerAfter.totalBytes, quotaBefore.totalBytes - incomingQuota.totalBytes);
  assert.equal(editorAfter.totalBytes, recipientBefore.totalBytes + incomingQuota.totalBytes);
  const movedQuota = editorAfter.projects.find(item => item.id === projectId);
  for (const key of ['currentBytes', 'historyBytes', 'workingBytes', 'unrootedBytes', 'totalBytes']) {
    assert.equal(movedQuota[key], incomingQuota[key], key);
  }
  const movedStorage = await f.storage(editor, projectId);
  const released = ownerStorageBefore.usedBytes - (await f.storage(owner, ownerProject)).usedBytes;
  assert.ok(released > 0);
  assert.equal(movedStorage.usedBytes - editorStorageBefore.usedBytes, released);
  assert.deepEqual(movedStorage.projectUsage, storageBefore.projectUsage);
});
