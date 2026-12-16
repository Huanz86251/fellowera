import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { attachLatexAccountRooms } from '../../scripts/latex-account-rooms.mjs';
import { connectAccountRoom } from '../../src/latex/accountRoom.js';
import { accountRoomBinding, accountRoomReloadDraft, clearAccountRoomReloadFor, createAccountRoomIdleDraft, rememberAccountRoomReload } from '../../src/latex/accountRoomDraft.js';
import { projectMaps, putProject, snapshot } from '../../src/latex/project.js';

const options = { timeout: 8_000 };
const owner = 'A'.repeat(43);
const historyId = '3fce3b44-b643-451c-8027-979ca795d73d';
const projectId = 'idle-paper';
const site = 'https://idle-client.example.test';
const fourHours = 4 * 60 * 60 * 1000;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function waitFor(t, read) {
  return (async () => {
    while (!read()) await wait(5, undefined, { signal: t.signal });
    return read();
  })();
}

function override(t, key, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else delete globalThis[key];
  });
}

async function fixture(t, { holdPrepare, dropFinal = false, wrongOfferFirst = false } = {}) {
  const initial = new Y.Doc();
  putProject(initial, { title: 'Idle project', main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': 'Saved source\n' } });
  let update = Y.encodeStateAsUpdate(initial);
  let digest = sha(update);
  let workingDigest;
  initial.destroy();
  let revision = 1;
  let httpRevision;
  let restOwner = owner;
  let now = 1;
  let pressured = false;
  const attempts = [];
  const requests = [];
  const received = [];
  const written = [];
  const preparations = [];
  let localSaved = true;
  let markers = 0;
  const server = createServer((request, response) => {
    requests.push(request.url);
    const scope = request.url === '/api/latex/auth/session?include=checkpoint-owner'
      ? { signedIn: true, checkpointOwner: restOwner }
      : request.url === `/api/latex/projects/${projectId}`
        ? { id: projectId, role: 'owner', format: 'yjs-v1', committedAt: null, revision: httpRevision ?? revision }
        : null;
    response.writeHead(scope ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(scope));
  });
  const serverRooms = attachLatexAccountRooms(server, {
    siteOrigin: site, recheckMs: 10, workingDraftMs: 20,
    authorize: (request, id) => request.headers.cookie === 'session=owner' && id === projectId && { checkpointOwner: owner },
    presenceMember: () => ({ id: 'I'.repeat(43), role: 'owner', displayName: null }),
    loadRoom: () => ({ update, digest, workingDigest, headRevision: revision, snapshotId: `head-${revision}`, historyId }),
    historyIsCurrent: (id, history) => id === projectId && history === historyId,
    workingDraft(_request, _projectId, _base, _previous, capture) {
      update = capture();
      workingDigest = sha(update);
      written.push(update);
      return workingDigest;
    },
    checkpoint: { describe: (_request, _id, confirmed) => ({ revision, historyId, checkpointOwner: owner, savedDigest: confirmed?.digest }),
      save() { assert.fail('Parking and waking should not create a saved revision.'); } },
    idlePause: { now: () => now, projectEnabled: id => id === projectId, underPressure: () => pressured },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: t.signal });
  const events = new EventTarget();
  const visible = new EventTarget();
  visible.visibilityState = 'visible';
  override(t, 'window', events);
  override(t, 'document', visible);
  override(t, 'location', { origin: `http://127.0.0.1:${server.address().port}` });
  override(t, 'WebSocket', class extends WebSocket {
    constructor(url, protocols) {
      super(url, protocols, { headers: { Origin: site, Cookie: 'session=owner' } });
      this.sent = [];
      attempts.push(this);
    }
    send(data, ...rest) {
      this.sent.push(typeof data === 'string' ? JSON.parse(data).type
        : Buffer.from(data).equals(Buffer.from('Strata/checkpoint-v1')) ? 'discovery' : 'binary');
      return super.send(data, ...rest);
    }
    addEventListener(type, callback, options) {
      return super.addEventListener(type, type !== 'message' ? callback : event => {
        if (typeof event.data === 'string') {
          const frame = JSON.parse(event.data);
          received.push(frame);
          if (dropFinal && frame.type === 'room-idle-paused') return;
          if (wrongOfferFirst && frame.type === 'room-idle-offer') {
            callback({ data: JSON.stringify({ ...frame, roomEpoch: 'different-epoch' }) });
          }
        }
        callback(event);
      }, options);
    }
  });
  const doc = new Y.Doc();
  const statuses = [];
  const connection = connectAccountRoom(doc, projectId, status => statuses.push(status), {
    expectedCheckpointOwner: owner, expectedHistoryId: historyId, idlePause: {
      async prepare(context) {
        preparations.push(context);
        if (holdPrepare) await holdPrepare;
        markers++;
        return () => { markers--; };
      },
      canResume: () => localSaved,
    },
  });
  t.after(async () => {
    connection.close();
    doc.destroy();
    serverRooms.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  await connection.ready;
  await waitFor(t, () => attempts[0].sent.includes('room-idle-support'));
  return { doc, connection, statuses, attempts, requests, received, preparations, written,
    markers: () => markers, text: () => projectMaps(doc).files.get('main.tex'),
    advance: (ms = fourHours) => { now += ms; }, shortenAtPressure: () => { pressured = true; },
    visible: () => visible.dispatchEvent(new Event('visibilitychange')), online: () => events.dispatchEvent(new Event('online')),
    setRestOwner: value => { restOwner = value; }, setHttpRevision: value => { httpRevision = value; },
    setLocalSaved: value => { localSaved = value; },
    addRemoteSavedText() {
      const fresh = new Y.Doc();
      try {
        Y.applyUpdate(fresh, update);
        projectMaps(fresh).files.get('main.tex').insert(0, 'Saved by a collaborator\n');
        update = Y.encodeStateAsUpdate(fresh);
        digest = sha(update);
        workingDigest = undefined;
        revision++;
      } finally { fresh.destroy(); }
    },
  };
}

async function waitForPark(t, service) {
  const closed = once(service.attempts[0], 'close', { signal: t.signal });
  service.advance();
  const [code, reason] = await closed;
  assert.equal(code, 4410);
  assert.equal(reason.toString(), 'room-idle-paused');
  await waitFor(t, () => service.connection.getStatus() === 'paused');
}

test('wrong epoch is ignored and an edit while preparing declines the exact offer without an ACK', options, async t => {
  const preparation = Promise.withResolvers();
  t.after(() => preparation.resolve());
  const service = await fixture(t, { holdPrepare: preparation.promise, wrongOfferFirst: true });
  service.advance();
  await waitFor(t, () => service.preparations.length > 0);
  assert.equal(service.preparations.length, 1);
  assert.equal(service.preparations[0].offer.roomEpoch, service.connection.checkpoint.getCapability().roomEpoch);
  service.text().insert(service.text().length, 'Typing while the room is considering a pause');
  await waitFor(t, () => service.received.some(({ type }) => type === 'room-idle-cancel'));
  preparation.resolve();
  await waitFor(t, () => service.written.length > 0);
  assert.equal(service.connection.getStatus(), 'synced');
  assert.equal(service.attempts.length, 1);
  assert.equal(service.attempts[0].sent.includes('room-idle-ready'), false);
  assert.ok(service.attempts[0].sent.includes('room-idle-decline'));
  assert.equal(service.markers(), 0);
});

test('lost final frame still parks an armed offer; local text survives intentional proof-gated wake', options, async t => {
  const service = await fixture(t, { dropFinal: true });
  await waitForPark(t, service);
  assert.equal(service.markers(), 1);
  assert.ok(service.received.some(({ type }) => type === 'room-idle-paused'));
  assert.equal(service.connection.checkpoint.canStartSave(), false);
  service.text().insert(service.text().length, 'Edit made while parked');
  service.setLocalSaved(false);
  service.online();
  service.visible();
  service.connection.retry();
  assert.equal(await service.connection.resumeIdle(), false);
  await wait(250, undefined, { signal: t.signal });
  assert.equal(service.attempts.length, 1);
  assert.deepEqual(service.requests, []);
  service.addRemoteSavedText();
  service.setLocalSaved(true);
  const resumed = service.connection.resumeIdle();
  assert.equal(service.connection.resumeIdle(), resumed);
  assert.equal(await resumed, true);
  assert.equal(service.connection.getStatus(), 'synced');
  assert.equal(service.connection.checkpoint.getCapability().revision, 2);
  assert.equal(service.markers(), 0);
  assert.equal(service.attempts.length, 2);
  assert.equal(service.attempts[1].sent[0], 'discovery');
  assert.deepEqual(service.requests, ['/api/latex/auth/session?include=checkpoint-owner', `/api/latex/projects/${projectId}`]);
  assert.equal(snapshot(service.doc).files['main.tex'], 'Saved by a collaborator\nSaved source\nEdit made while parked');
  await waitFor(t, () => service.written.length > 0);
});

test('wake never sends local changes for a changed account or a stale room revision', options, async t => {
  const service = await fixture(t);
  await waitForPark(t, service);
  service.text().insert(service.text().length, 'Draft to retain');
  service.setRestOwner('B'.repeat(43));
  assert.equal(await service.connection.resumeIdle(), false);
  assert.equal(service.connection.getIssue(), 'session-changed');
  assert.equal(service.attempts.length, 1);
  service.setRestOwner(owner);
  service.setHttpRevision(2);
  assert.equal(await service.connection.resumeIdle(), false);
  assert.equal(service.connection.getStatus(), 'paused');
  assert.equal(service.attempts.length, 2);
  assert.deepEqual(service.attempts[1].sent, ['discovery']);
  assert.equal(service.markers(), 1);
  assert.equal(service.written.length, 0);
  assert.equal(snapshot(service.doc).files['main.tex'], 'Saved source\nDraft to retain');
});

test('persistent-draft adapter marks a single saved bound tab and clears only the same offer', options, async t => {
  const current = { state: { otherRouteData: 1 }, replaceState(value) { this.state = structuredClone(value); } };
  override(t, 'history', current);
  override(t, 'location', { origin: 'http://127.0.0.1:4281' });
  const id = 'a'.repeat(48);
  const proof = { checkpointOwner: owner, historyId, revision: 2 };
  const offer = { roomEpoch: historyId, offerId: 'a3dd9d9e-5e4c-41de-90cc-8244e53fb512', generation: 4 };
  const context = { projectId, proof, offer, revision: 3, signal: t.signal };
  const binding = await accountRoomBinding(projectId, proof);
  let status = 'saved';
  const adapter = createAccountRoomIdleDraft({ id, persistent: true, doc: { isDestroyed: false },
    readAccountRoom: async () => binding, draft: { snapshot: () => status } }, () => true);
  rememberAccountRoomReload(id);
  clearAccountRoomReloadFor('b'.repeat(48));
  assert.equal(current.state.strataLatexLiveDraft, id);
  clearAccountRoomReloadFor(id);
  assert.deepEqual(current.state, { otherRouteData: 1 });
  rememberAccountRoomReload(id);
  status = 'saving';
  assert.equal(await adapter.prepare(context), null);
  status = 'saved';
  const clear = await adapter.prepare(context);
  assert.equal(typeof clear, 'function');
  clearAccountRoomReloadFor(id);
  assert.equal(current.state.strataLatexLiveDraft.mode, 'idle-pause');
  assert.equal(current.state.strataLatexLiveDraft.revision, 3);
  assert.equal(accountRoomReloadDraft(), null);
  assert.equal(await adapter.canResume(context), true);
  assert.equal(await adapter.canResume({ ...context, proof: { ...proof, historyId: offer.offerId } }), false);
  current.state.strataLatexLiveDraft = { ...current.state.strataLatexLiveDraft, generation: 5 };
  clear();
  assert.equal(current.state.strataLatexLiveDraft.generation, 5);
  assert.equal(await adapter.canResume(context), false);
});
