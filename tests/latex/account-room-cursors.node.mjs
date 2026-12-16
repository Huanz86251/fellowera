import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { accountRoomPresenceProbe } from '../../src/latex/accountRoomLimits.js';
import { putProject } from '../../src/latex/project.js';

const siteOrigin = 'https://workbench.cursor.test';
const apiOrigin = 'https://accounts.cursor.test';
const projectId = 'cursor-paper';
const otherId = 'different-paper';
const prefix = 'FellowEra/room-cursor-v1 ';
const manuscript = 'One line. Another line.\n';

function frame(cursor) {
  return Buffer.from(prefix + JSON.stringify(cursor));
}

async function fixture(t) {
  const directory = await mkdtemp(joinPath(tmpdir(), 'latex-room-cursors-'));
  const databasePath = joinPath(directory, 'account.sqlite');
  const sessions = openLatexAccountSessions(databasePath, Date.now);
  const store = openLatexCloudStore(databasePath);
  const doc = new Y.Doc();
  const sockets = [];
  let listener;
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    listener?.closeRooms();
    listener?.closeAllConnections();
    if (listener?.listening) await new Promise(resolve => listener.close(resolve));
    doc.destroy();
    store.close();
    sessions.close();
    await rm(directory, { recursive: true, force: true });
  });

  function signIn(subject) {
    const login = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(login.token, login.state));
    const token = sessions.completeLogin(login.token, { issuer: 'https://identity.cursor.test', subject, displayName: subject }, { state: login.state });
    return { id: sessions.principal(token).accountId, cookie: '__Host-strata-latex-session=' + token };
  }

  const owner = signIn('Owner with a verified name');
  const editor = signIn('Editor with a verified name');
  const observer = signIn('Second editor');
  const title = 'Cursor fixture';
  putProject(doc, { title, main: 'main.tex', files: { 'main.tex': manuscript } });
  const payload = Y.encodeStateAsUpdate(doc);
  const first = store.provisionProject({ projectId, ownerId: owner.id, title, payload,
    members: [editor, observer].map(account => ({ accountId: account.id, role: 'editor' })) }).receipt;
  store.provisionProject({ projectId: otherId, ownerId: owner.id, title, payload, members: [] });

  listener = createLatexAccountServer({ databasePath, siteOrigin, apiOrigin,
    identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail } });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening', { signal: t.signal });
  const local = 'http://127.0.0.1:' + listener.address().port;

  function position(offset, association = 0) {
    const text = doc.getMap('files').get('main.tex');
    return JSON.parse(JSON.stringify(Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, offset, association))));
  }

  const described = (offset = 0) => ({
    anchor: position(offset), head: position(manuscript.length, -1),
  });

  function nextMessage(socket, type) {
    return new Promise((resolve, reject) => {
      const failed = () => { cleanup(); reject(new Error('Room closed before ' + type)); };
      const message = (data, binary) => {
        if (binary) return;
        const parsed = JSON.parse(data.toString());
        if (parsed.type !== type) return;
        cleanup();
        resolve(parsed);
      };
      function cleanup() {
        socket.off('message', message);
        socket.off('close', failed);
        t.signal.removeEventListener('abort', failed);
      }
      socket.on('message', message);
      socket.on('close', failed);
      t.signal.addEventListener('abort', failed, { once: true });
    });
  }

  async function join(actor, { room = projectId, subscribe = true } = {}) {
    const socket = new WebSocket(local.replace('http:', 'ws:') + '/api/latex/rooms/' + room,
      { headers: { Origin: siteOrigin, Cookie: actor.cookie } });
    sockets.push(socket);
    const cursors = [];
    const rosters = [];
    socket.on('message', (data, binary) => {
      if (binary) return;
      const parsed = JSON.parse(data.toString());
      if (parsed.type === 'room-cursor') cursors.push(parsed);
      if (parsed.type === 'room-presence') rosters.push(parsed);
    });
    await once(socket, 'open', { signal: t.signal });
    const handshake = nextMessage(socket, 'checkpoint-ready');
    socket.send(Buffer.from('Strata/checkpoint-v1'));
    const hello = await handshake;
    let roster;
    if (subscribe) {
      const initialRoster = nextMessage(socket, 'room-presence');
      socket.send(Buffer.from(accountRoomPresenceProbe));
      roster = await initialRoster;
    }
    return { socket, cursors, rosters, hello, roster };
  }

  async function barrier(...peers) {
    await Promise.all(peers.filter(peer => peer.socket.readyState === WebSocket.OPEN).map(async peer => {
      const pong = once(peer.socket, 'pong', { signal: t.signal });
      peer.socket.ping();
      await pong;
    }));
  }

  async function guest(checkpointOwner) {
    const initial = await fetch(local + '/api/latex/projects/' + projectId + '/sharing', {
      method: 'POST', headers: { Origin: siteOrigin, Cookie: owner.cookie, 'Idempotency-Key': 'cursor-guest',
        'X-Strata-Checkpoint-Owner': checkpointOwner,
        'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'editor', duration: '1h', password: '' }),
    });
    const { link } = await initial.json();
    assert.equal(initial.status, 201);
    const response = await fetch(local + '/api/latex/project-access/redeem', {
      method: 'POST', headers: { Origin: siteOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: link.token, password: '' }),
    });
    assert.ok(response.ok);
    await response.arrayBuffer();
    return { cookie: response.headers.get('Set-Cookie').split(';')[0] };
  }

  function verifyDurableState() {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT count(*) AS count FROM latex_working_drafts').get().count, 0);
      const snapshot = db.prepare('SELECT id, revision, payload FROM latex_snapshots WHERE project_id = ?').get(projectId);
      assert.deepEqual({ id: snapshot.id, revision: snapshot.revision }, { id: first.snapshotId, revision: 1 });
      assert.equal(createHash('sha256').update(snapshot.payload).digest('hex'), createHash('sha256').update(payload).digest('hex'));
    } finally { db.close(); }
  }

  function demote(account) {
    const db = new DatabaseSync(databasePath);
    try {
      assert.equal(db.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE project_id = ? AND account_id = ?")
        .run(projectId, account.id).changes, 1);
    } finally { db.close(); }
  }

  return { owner, editor, observer, signIn, join, barrier, guest, described, position, verifyDurableState, demote, listener };
}

const options = { timeout: 10_000 };

test('relays only the signed account ID and safe positions to subscribed peers in the same room', options, async t => {
  const f = await fixture(t);
  const owner = await f.join(f.owner);
  const editor = await f.join(f.editor);
  const legacy = await f.join(f.observer, { subscribe: false });
  const other = await f.join(f.owner, { room: otherId });
  const anonymous = await f.join(await f.guest(owner.hello.checkpointOwner), { subscribe: false });
  anonymous.socket.send(Buffer.from(accountRoomPresenceProbe));
  anonymous.socket.send(frame(f.described()));
  legacy.socket.send(frame(f.described()));
  await f.barrier(anonymous, legacy);
  await f.barrier(owner, editor);
  assert.equal(owner.cursors.length, 0);
  assert.equal(editor.cursors.length, 0);

  const requested = { anchor: { ...f.position(manuscript.length), tname: null }, head: f.position(0, -1) };
  assert.equal(Object.hasOwn(requested.anchor, 'item'), false);
  assert.equal(Object.hasOwn(requested.head, 'item'), false);
  editor.socket.send(frame(requested));
  await f.barrier(editor);
  await f.barrier(owner, legacy, other, anonymous);
  const received = owner.cursors[0];
  assert.deepEqual(received, { type: 'room-cursor', version: 1, roomEpoch: owner.hello.roomEpoch, memberId: editor.roster.selfId,
    cursor: { anchor: { type: requested.anchor.type, item: null, assoc: 0 }, head: { type: requested.head.type, item: null, assoc: -1 } } });
  assert.equal(owner.cursors.length, 1);
  assert.equal(editor.cursors.length, 0);
  assert.equal(legacy.cursors.length, 0);
  assert.equal(other.cursors.length, 0);
  assert.equal(anonymous.cursors.length, 0);
  assert.equal(anonymous.rosters.length, 0);
  assert.deepEqual(Object.keys(editor.roster).sort(), ['count', 'members', 'roomEpoch', 'selfId', 'type', 'version']);
  f.verifyDurableState();
});

test('drops invalid UTF-8, forged fields and oversized frames and enforces a rolling ten-frame rate', options, async t => {
  const f = await fixture(t);
  const owner = await f.join(f.owner);
  const editor = await f.join(f.editor);
  let time = Math.ceil(performance.now());
  t.mock.method(performance, 'now', () => time);
  const cursor = f.described();
  const exact = Buffer.concat([frame(cursor), Buffer.alloc(1024 - frame(cursor).length, 32)]);
  const invalid = [
    Buffer.concat([Buffer.from(prefix + '"'), Buffer.from([0xc0, 0xaf]), Buffer.from('"')]),
    frame({ ...cursor, displayName: 'Forged name' }),
    frame({ ...cursor, memberId: owner.roster.selfId }),
    frame({ ...cursor, head: { ...cursor.head, tname: 'main.tex' } }),
    frame({ ...cursor, head: { ...cursor.head, assoc: 1 } }),
    frame({ ...cursor, head: { ...cursor.head, type: { ...cursor.head.type, clock: Number.MAX_SAFE_INTEGER + 1 } } }),
    frame({ ...cursor, head: { ...cursor.head, item: { client: 1, clock: 0, note: 'Hidden text' } } }),
    Buffer.concat([exact, Buffer.from(' ')]),
  ];
  for (const bytes of invalid) editor.socket.send(bytes);
  editor.socket.send(exact);
  editor.socket.send(frame(cursor));
  editor.socket.send(frame(cursor));
  await f.barrier(editor);
  await f.barrier(owner);
  assert.equal(owner.cursors.length, 2);
  time += 999;
  editor.socket.send(frame(cursor));
  await f.barrier(editor);
  await f.barrier(owner);
  assert.equal(owner.cursors.length, 2);

  time++;
  for (let i = 0; i < 11; i++) editor.socket.send(frame(cursor));
  await f.barrier(editor);
  await f.barrier(owner);
  assert.equal(owner.cursors.length, 12);
  assert.equal(owner.cursors.every(entry => entry.memberId === editor.roster.selfId), true);
  f.verifyDurableState();
});

test('an old tab cannot clear a newer cursor for the same signed account', options, async t => {
  const f = await fixture(t);
  const owner = await f.join(f.owner);
  const earlier = await f.join(f.editor);
  const later = await f.join(f.signIn('Editor with a verified name'));
  assert.equal(later.roster.selfId, earlier.roster.selfId);
  earlier.socket.send(frame(f.described(1)));
  await f.barrier(earlier);
  later.socket.send(frame(f.described(2)));
  await f.barrier(later);
  earlier.socket.send(frame(null));
  await f.barrier(earlier);
  await f.barrier(owner);
  assert.equal(owner.cursors.length, 2);
  assert.deepEqual(owner.cursors.map(entry => entry.cursor.anchor.item), [f.position(1).item, f.position(2).item]);
  assert.equal(earlier.cursors.length, 0);
  assert.equal(later.cursors.length, 0);

  later.socket.send(frame(null));
  await f.barrier(later);
  await f.barrier(owner);
  assert.deepEqual(owner.cursors[2], { ...owner.cursors[1], cursor: null });
  assert.equal(owner.cursors.length, 3);
});

test('skips a backlogged connection and drops cursor access immediately when its named role changes', options, async t => {
  const f = await fixture(t);
  const slow = new WeakSet();
  f.listener.prependListener('upgrade', (request, socket) => {
    if (request.headers.cookie === f.observer.cookie) slow.add(socket);
  });
  const original = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'bufferedAmount');
  let blocked = true;
  Object.defineProperty(WebSocket.prototype, 'bufferedAmount', { ...original, get() {
    return blocked && slow.has(this._socket) ? 4096 : original.get.call(this);
  } });
  t.after(() => Object.defineProperty(WebSocket.prototype, 'bufferedAmount', original));
  const owner = await f.join(f.owner);
  const editor = await f.join(f.editor);
  const observer = await f.join(f.observer);
  owner.socket.send(frame(f.described()));
  await f.barrier(owner);
  await f.barrier(editor, observer);
  assert.equal(editor.cursors.length, 1);
  assert.equal(observer.cursors.length, 0);
  assert.equal(observer.socket.readyState, WebSocket.OPEN);

  blocked = false;
  // The access sweep can close the former editor before a ping is answered.
  // Observe that close and drain both surviving peers before checking delivery.
  const editorClosed = once(editor.socket, 'close', { signal: t.signal });
  f.demote(f.editor);
  editor.socket.send(frame(f.described()));
  owner.socket.send(frame(f.described()));
  await editorClosed;
  assert.equal(editor.socket.readyState, WebSocket.CLOSED);
  assert.equal(owner.socket.readyState, WebSocket.OPEN);
  assert.equal(observer.socket.readyState, WebSocket.OPEN);
  await f.barrier(owner);
  await f.barrier(observer);
  assert.equal(owner.cursors.length, 0);
  assert.equal(editor.cursors.length, 1);
  assert.equal(observer.cursors.length, 1);
  assert.equal(observer.cursors[0].memberId, owner.roster.selfId);
  f.verifyDurableState();
});
