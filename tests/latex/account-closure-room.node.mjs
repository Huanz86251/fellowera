import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once, on } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket } from 'ws';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const siteOrigin = 'https://paper.example.test';
const apiOrigin = 'https://account.example.test';
const auth = '/api/latex/auth';
const projectId = 'shared-draft';
const project = '/api/latex/projects/' + projectId;
const sessionName = '__Host-strata-latex-session';
const original = 'Results.\n';
const day = 86_400_000;
const limits = { timeout: 15_000 };

function cookie(response, name) {
  const entry = response.headers.getSetCookie().find(value => value.startsWith(name + '='));
  assert.ok(entry && !entry.startsWith(name + '=;'), 'Expected ' + name);
  return entry.split(';')[0];
}

async function json(pending, status = 200) {
  const response = await pending;
  const body = await response.json();
  assert.equal(response.status, status, body.error);
  return body;
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'latex-closure-room-'));
  const databasePath = join(directory, 'account.sqlite');
  let clock = Date.UTC(2026, 11, 12);
  const now = () => clock;
  const store = openLatexCloudStore(databasePath, { now });
  const db = new DatabaseSync(databasePath);
  const peers = [];
  const server = createLatexAccountServer({
    databasePath, now, siteOrigin, apiOrigin, workingDraftMs: 60_000, enableAccountClosure: true,
    identity: {
      authorizationUrl({ state }) { return 'https://id.example.test/login?' + new URLSearchParams({ state }); },
      async exchangeCode({ code }) { return { issuer: 'https://id.example.test', subject: code, displayName: code }; },
    },
  });
  t.after(async () => {
    for (const { ws, doc } of peers) { ws.terminate(); doc.destroy(); }
    server.closeRooms();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    db.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: t.signal });
  const base = 'http://127.0.0.1:' + server.address().port;

  function request(path, actor, input, method = input ? 'POST' : 'GET') {
    return fetch(base + path, { method, redirect: 'manual', signal: t.signal,
      headers: { Origin: siteOrigin, ...actor, ...(input && { 'Content-Type': 'application/json' }) },
      ...(input && { body: JSON.stringify(input) }) });
  }

  async function login(subject) {
    const start = await request(auth + '/login');
    assert.equal(start.status, 303);
    const state = new URL(start.headers.get('Location')).searchParams.get('state');
    const finish = await request(auth + '/callback?' + new URLSearchParams({ code: subject, state }),
      { Cookie: cookie(start, '__Host-strata-latex-login') });
    assert.equal(finish.status, 303);
    return finish;
  }

  async function signIn(subject) {
    const actor = { Cookie: cookie(await login(subject), sessionName) };
    const { checkpointOwner } = await json(request(auth + '/session?include=checkpoint-owner', actor));
    assert.ok(checkpointOwner);
    return { ...actor, 'X-Strata-Checkpoint-Owner': checkpointOwner };
  }

  async function room(actor) {
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/api/latex/rooms/' + projectId,
      { origin: siteOrigin, headers: { Cookie: actor.Cookie } });
    const doc = new Y.Doc();
    peers.push({ ws, doc });
    const synced = Promise.withResolvers();
    ws.on('message', (data, binary) => {
      if (!binary) return;
      const frame = decoding.createDecoder(data);
      if (decoding.readVarUint(frame) !== 0) return;
      const type = decoding.readVarUint(frame);
      if (type === sync.messageYjsSyncStep2 || type === sync.messageYjsUpdate) {
        Y.applyUpdate(doc, decoding.readVarUint8Array(frame));
        if (type === sync.messageYjsSyncStep2) synced.resolve();
      }
    });
    async function control(type, status) {
      for await (const [data, binary] of on(ws, 'message', { signal: t.signal })) {
        if (binary) continue;
        const message = JSON.parse(data.toString());
        if (message.type === type && (!status || status === message.status)) return message;
      }
    }
    await once(ws, 'open', { signal: t.signal });
    const hello = control('checkpoint-ready');
    ws.send(Buffer.from('Strata/checkpoint-v1'));
    assert.equal((await hello).checkpointOwner, actor['X-Strata-Checkpoint-Owner']);
    const tracking = control('working-draft');
    ws.send(Buffer.from('Strata/working-draft-v1'));
    const query = encoding.createEncoder();
    encoding.writeVarUint(query, 0);
    sync.writeSyncStep1(query, doc);
    ws.send(encoding.toUint8Array(query));
    await Promise.all([tracking, synced.promise]);
    const source = doc.getMap('files').get('main.tex');
    return { ws, source, async append(text, ...recipients) {
      // A room already marked pending does not send another pending notice.
      const accepted = recipients.length ? Promise.all(recipients.map(recipient => new Promise(resolve => {
        const changed = () => { recipient.source.unobserve(changed); resolve(); };
        recipient.source.observe(changed);
      }))) : control('working-draft', 'pending');
      const prior = Y.encodeStateVector(doc);
      source.insert(source.length, text);
      const frame = encoding.createEncoder();
      encoding.writeVarUint(frame, 0);
      sync.writeUpdate(frame, Y.encodeStateAsUpdate(doc, prior));
      ws.send(encoding.toUint8Array(frame));
      await accepted;
      for (const recipient of recipients) assert.equal(recipient.source.toString(), source.toString());
    } };
  }

  function storedText() {
    const state = store.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true, verifySavedHead: true });
    assert.equal(state.headRevision, 1);
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state.update);
      return doc.getMap('files').get('main.tex').toString();
    } finally { doc.destroy(); }
  }

  const owner = await signIn('Author');
  const first = await signIn('Editor');
  const second = await signIn('Editor');
  assert.notEqual(first.Cookie, second.Cookie);
  const id = subject => db.prepare('SELECT account_id FROM latex_account_identities WHERE subject = ?').get(subject).account_id;
  const seed = new Y.Doc();
  try {
    const title = 'Shared manuscript';
    putProject(seed, { title, main: 'main.tex', files: { 'main.tex': original } });
    store.provisionProject({ projectId, title, ownerId: id('Author'), members: [{ accountId: id('Editor'), role: 'editor' }],
      payload: Y.encodeStateAsUpdate(seed) });
  } finally { seed.destroy(); }
  const author = await room(owner);
  const laptop = await room(first);
  const tablet = await room(second);
  const input = { operationId: randomUUID(), confirm: true };
  const close = () => request(auth + '/closure', first, input);
  const session = actor => json(request(auth + '/session', actor));
  async function closeAndCheck(expected) {
    const disconnected = [laptop, tablet].filter(({ ws }) => ws.readyState !== WebSocket.CLOSED)
      .map(({ ws }) => once(ws, 'close', { signal: t.signal }));
    const receipt = await json(close());
    assert.equal(storedText(), expected);
    await Promise.all(disconnected);
    for (const actor of [first, second]) assert.equal((await session(actor)).signedIn, false);
    assert.equal(author.ws.readyState, WebSocket.OPEN);
    assert.equal(author.source.toString(), expected);
    assert.equal((await json(request(project, owner))).role, 'owner');
    return receipt;
  }
  return { db, request, session, login, room, author, laptop, tablet, first, second, close, closeAndCheck, storedText,
    advance(ms) { clock += ms; } };
}

test('closure stores the other device’s live edit, preserves the owner’s room and permits withdrawal on day seven', limits, async t => {
  const f = await fixture(t);
  const extra = 'Accepted from the tablet.\n';
  await f.tablet.append(extra);
  assert.equal(f.storedText(), original);
  const receipt = await f.closeAndCheck(original + extra);
  assert.equal(Date.parse(receipt.withdrawUntil) - Date.parse(receipt.requestedAt), 7 * day);

  const continuation = 'Author continued editing.\n';
  await f.author.append(continuation);
  f.advance(7 * day - 1);
  const proof = { Cookie: cookie(await f.login('Editor'), '__Host-fellowera-closure') };
  assert.equal((await f.session(proof)).signedIn, false);
  const decision = await f.request(auth + '/closure/decision', proof, { requestId: receipt.requestId, withdraw: true });
  assert.deepEqual(await json(decision), { signedIn: true });
  const restored = { Cookie: cookie(decision, sessionName) };
  for (const actor of [f.first, f.second]) assert.equal((await f.session(actor)).signedIn, false);
  assert.equal((await json(f.request(project, restored))).role, 'editor');
  const { checkpointOwner } = await json(f.request(auth + '/session?include=checkpoint-owner', restored));
  const rejoined = await f.room({ ...restored, 'X-Strata-Checkpoint-Owner': checkpointOwner });
  assert.equal(rejoined.source.toString(), original + extra + continuation);
});

test('a refused draft write keeps both devices active and the same closure can be retried', limits, async t => {
  const f = await fixture(t);
  const extra = 'Retain this edit through a storage failure.\n';
  await f.tablet.append(extra);
  f.db.exec(`CREATE TRIGGER refuse_draft BEFORE INSERT ON latex_working_drafts
    BEGIN SELECT RAISE(ABORT, 'synthetic draft storage refusal'); END`);
  try {
    assert.deepEqual(await json(f.close(), 503), { error: 'working-draft-busy' });
    assert.equal(f.db.prepare('SELECT 1 FROM latex_account_closure_requests').get(), undefined);
    assert.equal(f.storedText(), original);
    for (const actor of [f.first, f.second]) assert.equal((await f.session(actor)).signedIn, true);
    for (const peer of [f.laptop, f.tablet, f.author]) {
      assert.equal(peer.ws.readyState, WebSocket.OPEN);
      assert.equal(peer.source.toString(), original + extra);
    }
  } finally { f.db.exec('DROP TRIGGER refuse_draft'); }
  await f.closeAndCheck(original + extra);
});

for (const leave of [false, true]) {
  const presence = leave ? 'after both devices leave' : 'with both devices connected';
  test('closure stores interleaved edits ending with the owner’s change ' + presence, limits, async t => {
    const f = await fixture(t);
    const addition = 'Tablet contribution.\n';
    const continuation = 'Owner continuation.\n';
    await f.tablet.append(addition, f.author);
    await f.author.append(continuation, f.tablet);
    if (leave) {
      await Promise.all([f.laptop, f.tablet].map(async ({ ws }) => {
        const closed = once(ws, 'close', { signal: t.signal });
        ws.close();
        await closed;
      }));
    }
    assert.equal(f.storedText(), original);
    await f.closeAndCheck(original + addition + continuation);
  });
}

test('revoking one device stores its merged edits and keeps the next owner-only edit independent of closure', limits, async t => {
  const f = await fixture(t);
  await f.tablet.append('Tablet.\n', f.laptop, f.author);
  await f.laptop.append('Laptop.\n', f.author);
  await f.author.append('Author.\n', f.laptop);
  const shared = original + 'Tablet.\nLaptop.\nAuthor.\n';
  const { devices } = await json(f.request(auth + '/devices', f.first));
  assert.equal(devices.length, 2);
  const target = devices.find(device => !device.current);
  const disconnected = once(f.tablet.ws, 'close', { signal: t.signal });
  assert.equal((await f.request(auth + '/devices/' + target.id, f.first, undefined, 'DELETE')).status, 204);
  await disconnected;
  assert.equal(f.storedText(), shared);
  assert.equal((await f.session(f.second)).signedIn, false);
  assert.equal((await f.session(f.first)).signedIn, true);
  assert.equal(f.laptop.ws.readyState, WebSocket.OPEN);

  const next = 'Only the author contributed to this edit.\n';
  await f.author.append(next, f.laptop);
  const retired = once(f.laptop.ws, 'close', { signal: t.signal });
  await json(f.close());
  await retired;
  assert.equal(f.storedText(), shared);
  assert.equal(f.author.ws.readyState, WebSocket.OPEN);
  assert.equal(f.author.source.toString(), shared + next);
});
