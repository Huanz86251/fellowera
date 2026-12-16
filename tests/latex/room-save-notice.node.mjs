import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { createRoomCheckpointTransport } from '../../src/latex/accountCheckpoint.js';
import { savedContentDigest } from '../../src/latex/savedContentDigest.js';
import { putProject } from '../../src/latex/project.js';

const siteOrigin = 'https://workbench.save-notice.test';
const apiOrigin = 'https://accounts.save-notice.test';
const projectId = 'save-notice';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'latex-room-save-notice-'));
  const databasePath = join(directory, 'account.sqlite');
  const doc = new Y.Doc();
  const sessions = openLatexAccountSessions(databasePath, Date.now);
  const store = openLatexCloudStore(databasePath);
  const sockets = [];
  let server;
  const originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = WebSocket;
  t.after(async () => {
    globalThis.WebSocket = originalSocket;
    for (const socket of sockets) socket.terminate();
    server?.closeRooms();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    doc.destroy();
    store.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });

  function signIn(subject, displayName) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const session = sessions.completeLogin(token, { issuer: apiOrigin, subject, displayName }, { state });
    return { id: sessions.principal(session).accountId, cookie: '__Host-strata-latex-session=' + session };
  }

  const owner = signIn('author', 'Jules Example');
  const ownerSecond = signIn('author', 'Jules Example');
  assert.equal(ownerSecond.id, owner.id);
  assert.notEqual(ownerSecond.cookie, owner.cookie);
  const editor = signIn('editor', 'Morgan Example');
  putProject(doc, { title: 'Save notice fixture', main: 'main.tex', files: { 'main.tex': 'Original text.\n' } });
  store.provisionProject({ projectId, ownerId: owner.id, title: 'Save notice fixture', payload: Y.encodeStateAsUpdate(doc),
    members: [{ accountId: editor.id, role: 'editor' }] });

  server = createLatexAccountServer({ databasePath, siteOrigin, apiOrigin,
    identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: t.signal });
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function connect({ cookie }) {
    const checkpoint = createRoomCheckpointTransport();
    const socket = new checkpoint.RoomSocket(origin.replace('http:', 'ws:') + '/api/latex/rooms/' + projectId,
      { headers: { Origin: siteOrigin, Cookie: cookie } });
    sockets.push(socket);
    const heads = [];
    const frames = [];
    const ready = new EventEmitter();
    checkpoint.subscribe(() => {
      if (checkpoint.getCapability()) ready.emit('ready', checkpoint.getCapability());
    });
    checkpoint.subscribeSavedHead((head, capability) => {
      assert.equal(capability, checkpoint.getCapability());
      heads.push(head);
    });
    socket.on('message', (message, binary) => {
      if (binary) return;
      const frame = JSON.parse(message.toString());
      if (frame.type === 'checkpoint-saved') frames.push(frame);
    });
    await once(socket, 'open', { signal: t.signal });
    const waiting = once(ready, 'ready', { signal: t.signal });
    checkpoint.discover();
    const [capability] = await waiting;
    assert.ok(capability.checkpointOwner);
    return { checkpoint, capability, socket, heads, frames };
  }

  async function guest(ownerRoom) {
    const created = await fetch(origin + '/api/latex/projects/' + projectId + '/sharing', {
      method: 'POST', headers: { Origin: siteOrigin, Cookie: owner.cookie, 'Idempotency-Key': 'save-notice-guest',
        'X-Strata-Checkpoint-Owner': ownerRoom.capability.checkpointOwner, 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'editor', duration: '1h', password: '' }),
    });
    assert.equal(created.status, 201);
    const { link } = await created.json();
    const redeemed = await fetch(origin + '/api/latex/project-access/redeem', {
      method: 'POST', headers: { Origin: siteOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: link.token, password: '' }),
    });
    assert.ok(redeemed.ok);
    await redeemed.arrayBuffer();
    const outsider = signIn('outside-member-list', 'Outside Example');
    return { cookie: outsider.cookie + '; ' + redeemed.headers.get('Set-Cookie').split(';')[0] };
  }

  function edit({ socket }, addition) {
    const before = Y.encodeStateVector(doc);
    const text = doc.getMap('files').get('main.tex');
    text.insert(text.length, addition);
    const frame = encoding.createEncoder();
    encoding.writeVarUint(frame, 0);
    sync.writeUpdate(frame, Y.encodeStateAsUpdate(doc, before));
    socket.send(encoding.toUint8Array(frame));
  }

  function contentHash() {
    return savedContentDigest(doc, bytes => createHash('sha256').update(bytes).digest('hex'));
  }

  async function save({ checkpoint, capability }, id, expectedRevision) {
    const { roomEpoch, checkpointOwner } = capability;
    const response = await checkpoint.send({ id, expectedRevision, generation: 1, roomEpoch, checkpointOwner, capability }, t.signal);
    assert.equal(response.status, 200);
    return response.receipt;
  }

  async function barrier(...peers) {
    await Promise.all(peers.map(async ({ socket }) => {
      const pong = once(socket, 'pong', { signal: t.signal });
      socket.ping();
      await pong;
    }));
  }

  async function upload({ cookie }, type, operationId, revision, payload) {
    const response = await fetch(origin + '/api/latex/projects/' + projectId + '/snapshot', {
      method: 'PUT', headers: { Origin: siteOrigin, Cookie: cookie, 'Idempotency-Key': operationId,
        'Content-Type': type, 'X-Strata-Expected-Revision': String(revision) }, body: payload,
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  return { owner, ownerSecond, editor, connect, guest, edit, save, barrier, contentHash, upload, doc };
}

for (const type of ['application/vnd.strata.yjs-covered-update', 'application/vnd.strata.yjs-update']) {
  test('HTTP saves name the collaborator and suppress self notices across tabs for ' + type, { timeout: 10_000 }, async t => {
    const room = await fixture(t);
    const owner = await room.connect(room.owner);
    const second = await room.connect(room.ownerSecond);
    const editor = await room.connect(room.editor);
    const link = await room.guest(owner);
    const guest = await room.connect(link);
    const peers = [owner, second, editor, guest];
    const text = room.doc.getMap('files').get('main.tex');
    text.insert(0, 'First save. ');
    const payload = Y.encodeStateAsUpdate(room.doc);
    const upload = () => room.upload(room.owner, type, 'http-save', 1, payload);
    const result = await upload();
    assert.equal(result.headRevision, 2);
    await room.barrier(...peers);
    const head = { revision: 2, digest: result.digest };
    const hint = { ...head, savedContentDigest: room.contentHash() };
    for (const tab of [owner, second]) assert.deepEqual(tab.heads, [{ ...hint, ownSave: true }]);
    assert.deepEqual(editor.heads, [{ ...hint, savedBy: { displayName: 'Jules Example' } }]);
    assert.deepEqual(guest.heads, [head]);
    assert.deepEqual(await upload(), result);
    await room.barrier(...peers);
    assert.deepEqual(peers.map(peer => peer.frames.length), [1, 1, 1, 1]);

    if (type === 'application/vnd.strata.yjs-covered-update') {
      text.insert(0, 'From the link. ');
      const next = await room.upload(link, type, 'guest-http-save', 2, Y.encodeStateAsUpdate(room.doc));
      assert.equal(next.headRevision, 3);
      await room.barrier(...peers);
      for (const member of [owner, second, editor]) assert.deepEqual(member.heads.at(-1), {
        revision: 3, digest: next.digest, savedContentDigest: room.contentHash(),
      });
    }
  });
}

test('real account and direct-link connections get the same saved head with scoped human attribution', { timeout: 10_000 }, async t => {
  const room = await fixture(t);
  const owner = await room.connect(room.owner);
  const second = await room.connect(room.ownerSecond);
  const editor = await room.connect(room.editor);
  const guest = await room.connect(await room.guest(owner));
  assert.notEqual(owner.capability.checkpointOwner, second.capability.checkpointOwner);

  room.edit(owner, 'A new signed line.\n');
  const first = await room.save(owner, 'owner-update', 1);
  assert.equal(first.status, 'committed');
  assert.equal(first.headRevision, 2);
  const head = { revision: 2, digest: first.digest };
  const wire = { type: 'checkpoint-saved', version: 1, roomEpoch: owner.capability.roomEpoch, ...head };
  await room.barrier(owner, second, editor, guest);
  const hint = { savedContentDigest: room.contentHash() };
  assert.match(hint.savedContentDigest, /^[a-f0-9]{64}$/u);
  assert.notEqual(hint.savedContentDigest, first.digest);
  assert.deepEqual(owner.heads, []);
  assert.deepEqual(second.heads, [{ ...head, ...hint, ownSave: true }]);
  assert.deepEqual(editor.heads, [{ ...head, ...hint, savedBy: { displayName: 'Jules Example' } }]);
  assert.deepEqual(guest.heads, [head]);
  assert.deepEqual(guest.frames, [wire]);
  assert.deepEqual(second.frames, [{ ...wire, ...hint, ownSave: true }]);
  assert.deepEqual(editor.frames, [{ ...wire, ...hint, savedBy: { displayName: 'Jules Example' } }]);

  assert.deepEqual(await room.save(owner, 'owner-update', 1), first);
  assert.deepEqual(await room.save(second, 'owner-update', 1), first);
  assert.equal((await room.save(editor, 'unchanged', 2)).status, 'unchanged');
  await room.barrier(owner, second, editor, guest);
  assert.deepEqual([owner, second, editor, guest].map(peer => peer.heads.length), [0, 1, 1, 1]);

  room.edit(guest, 'A line from the link.\n');
  const guestSaved = await room.save(guest, 'guest-update', 2);
  assert.equal(guestSaved.status, 'committed');
  assert.equal(guestSaved.headRevision, 3);
  await room.barrier(owner, second, editor, guest);
  for (const peer of [owner, second, editor]) assert.deepEqual(peer.heads.at(-1), {
    revision: 3, digest: guestSaved.digest, savedContentDigest: room.contentHash(),
  });
  assert.equal(guest.heads.length, 1);

  const reopened = await room.connect(room.editor);
  assert.deepEqual(reopened.capability.confirmedHead, { revision: 3, digest: guestSaved.digest });
  await room.barrier(reopened);
  assert.deepEqual(reopened.heads, []);
});

test('malformed human metadata leaves the proof valid and does not affect MCP attribution', { timeout: 10_000 }, async t => {
  const room = await fixture(t);
  const { socket, capability, heads } = await room.connect(room.owner);
  const digest = '7'.repeat(64);
  const base = { type: 'checkpoint-saved', version: 1, roomEpoch: capability.roomEpoch, digest };
  function inject(revision, fields) {
    socket.emit('message', Buffer.from(JSON.stringify({ ...base, revision, ...fields })), false);
  }
  inject(2, { savedBy: { displayName: 'Forged', id: 'internal' } });
  inject(3, { savedContentDigest: 'malformed', savedBy: { displayName: 'a'.repeat(121) }, ownSave: 'yes' });
  inject(4, { savedBy: { displayName: 'Forged\u202e' } });
  inject(5, { roomEpoch: 'other-epoch', savedBy: { displayName: 'Out of scope' } });
  const actor = { kind: 'ai', role: 'editor', id: 'm'.repeat(43), displayName: 'Morgan Example',
    mcpClient: { kind: 'oauth', name: 'Codex' } };
  inject(6, { type: 'proposal-saved', savedContentDigest: '4'.repeat(64), actor, ownSave: true, savedBy: { displayName: 'Unexpected human' } });
  assert.deepEqual(heads, [2, 3, 4].map(revision => ({ revision, digest })).concat({ revision: 6, digest, actor }));
});
