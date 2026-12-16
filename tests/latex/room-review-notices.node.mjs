import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createRoomCheckpointTransport } from '../../src/latex/accountCheckpoint.js';
import { watchRoomReviewNotices } from '../../src/latex/roomReviewNotices.js';

const owner = 'o'.repeat(43);
const viewer = 'v'.repeat(43);
const peer = { id: 'p'.repeat(43), role: 'editor', displayName: 'River' };
const self = { ...peer, id: viewer };
const assistant = { ...self, kind: 'ai', mcpClient: { kind: 'oauth', name: 'Test client' }, hostConnectionNumber: 3 };
const anchor = { path: 'main.tex', from: 3, to: 7, quote: 'wave', start: {}, end: {} };
const thread = (id, actor = peer) => ({ id, type: 'thread', threadId: id, anchor, body: 'Check the units.',
  committedAt: '2026-11-07T15:23:00Z', revision: 3, actor });
const reply = (id, fields) => ({ id, type: 'reply', threadId: 1, body: 'Checked.',
  committedAt: '2026-11-07T15:24:00Z', revision: 3, actor: peer, ...fields });
const feed = (events, fields) => Response.json({ events, hasMore: false, viewerMemberId: viewer, aiAccessSupported: true, ...fields });

function fixture(t, respond) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    requests.push({ path, ...options });
    return respond(requests.length);
  });
  const listeners = new Set();
  const reviews = new Set();
  const session = { status: 'synced', verified: owner, changed: false,
    proof: { roomEpoch: 'first-room', checkpointOwner: owner, historyId: '3fce3b44-b643-451c-8027-979ca795d73d' } };
  const subscribe = set => listener => {
    set.add(listener);
    return () => set.delete(listener);
  };
  const connection = {
    getStatus: () => session.status, getIssue: () => session.issue,
    subscribe: subscribe(listeners), subscribeReviewChange: subscribe(reviews),
    checkpoint: {
      getCapability: () => session.proof, getVerifiedCheckpointOwner: () => session.verified,
      getHistoryIssue: () => session.historyIssue, hasSessionChanged: () => session.changed, subscribe: subscribe(listeners),
    },
  };
  const notices = [];
  const stop = watchRoomReviewNotices(connection, 'study', events => notices.push(events));
  t.after(stop);
  return {
    requests, notices, session, stop,
    emit(...ids) { for (const id of ids) for (const listener of reviews) listener(id); },
    update(patch) { Object.assign(session, patch); for (const listener of listeners) listener(); },
    async flush() { t.mock.timers.tick(200); await nextTurn(); },
  };
}

test('reads only the announced tail, combines a burst and omits own edits, permissions and decisions', async t => {
  const events = [
    { ...thread(1400), aiAccess: true }, thread(1401, self), reply(1402, { actor: self }),
    reply(1403, { aiAccess: false }), reply(1404, { aiAccess: true }),
    reply(1405, { reviewDecision: { taskId: 7, topic: 'discussion', throughEventId: 1402,
      previousDecisionId: 0, outcome: 'custom', reason: 'Checked.' } }),
    reply(1406, { type: 'resolve' }), reply(1407, { type: 'reopen' }),
    reply(1408), thread(1409, assistant), reply(1410, { actor: assistant }), thread(1411),
  ];
  const room = fixture(t, () => feed(events));
  room.emit(undefined, 0, 1501, '1400', 1.2);
  await room.flush();
  assert.equal(room.requests.length, 0);
  room.emit(...events.map(event => event.id), 1408, 1411);
  await room.flush();
  assert.deepEqual(room.notices, [[events[0], ...events.slice(8)]]);
  room.emit(1400, 1411, 1399);
  await room.flush();
  assert.equal(room.requests.length, 1);
  assert.equal(room.requests[0].path, '/api/latex/projects/study/review?after=1399');
  assert.equal(room.requests[0].method, 'GET');
  assert.equal(room.requests[0].headers['X-Strata-Checkpoint-Owner'], owner);
});

test('preserves a direct suggestion at its announced maximum ID without replaying older or unannounced entries', async t => {
  const suggestion = { ...thread(12, assistant), assistantSuggestion: { taskId: 5, actor: assistant } };
  const room = fixture(t, () => feed([suggestion, thread(13)]));
  room.emit(12, 12);
  await room.flush();
  assert.equal(room.requests[0].path, '/api/latex/projects/study/review?after=11');
  assert.deepEqual(room.notices, [[suggestion]]);
});

test('an active read covers later frames and queues a single follow-up for the uncovered tail', async t => {
  const first = Promise.withResolvers();
  const room = fixture(t, count => count === 1 ? first.promise : feed([thread(9)]));
  room.emit(6);
  await room.flush();
  room.emit(6, 7, 9, 9);
  await room.flush();
  assert.equal(room.requests.length, 1);
  first.resolve(feed([thread(6), thread(7), thread(8)]));
  await nextTurn();
  await room.flush();
  assert.deepEqual(room.notices, [[thread(6), thread(7)], [thread(9)]]);
  assert.deepEqual(room.requests.map(entry => entry.path), [
    '/api/latex/projects/study/review?after=5', '/api/latex/projects/study/review?after=8',
  ]);
});

test('rejects anonymous, malformed, unauthorized and changed-viewer responses', async t => {
  const responses = [
    Response.json({ events: [thread(1)], hasMore: false }),
    feed([thread(4)]), Response.json({ error: 'access-denied' }, { status: 403 }),
    feed([thread(4)]), feed([thread(5)], { viewerMemberId: 'x'.repeat(43) }),
  ];
  const room = fixture(t, () => responses.shift());
  for (let i = 1; i <= 5; i++) { room.emit(i); await room.flush(); }
  assert.deepEqual(room.notices, [[thread(4)]]);
  assert.equal(room.requests.length, 5);
});

test('discards old reads on disconnect and capability replacement, pinning owner and history across reconnects', async t => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const room = fixture(t, count => [first.promise, second.promise, feed([thread(13)])][count - 1]);
  const original = room.session.proof;
  room.emit(10);
  await room.flush();
  room.update({ status: 'offline' });
  assert.equal(room.requests[0].signal.aborted, true);
  room.emit(11);
  room.update({ status: 'synced', proof: { ...original, roomEpoch: 'second-room' } });
  first.resolve(feed([thread(10)]));
  room.emit(10, 12);
  await room.flush();
  room.update({ proof: { ...original, roomEpoch: 'third-room' } });
  assert.equal(room.requests[1].signal.aborted, true);
  second.resolve(feed([thread(12)]));
  room.emit(13);
  await room.flush();
  assert.deepEqual(room.notices, [[thread(13)]]);
  for (const patch of [
    { verified: undefined }, { changed: true }, { issue: 'access-lost' }, { historyIssue: 'history-changed' },
    { proof: null }, { proof: { ...original, checkpointOwner: undefined } },
    { proof: { ...original, checkpointOwner: viewer }, verified: viewer },
    { proof: { ...original, historyId: 'fe872c0a-409b-40b7-a19a-ad51488205aa' } },
  ]) {
    room.update({ proof: original, verified: owner, issue: null, historyIssue: null, changed: false, ...patch });
    room.emit(14);
    await room.flush();
  }
  assert.equal(room.requests.length, 3);
});

test('cleanup cancels scheduled and in-flight notifications even when the request ignores abort', async t => {
  const pending = Promise.withResolvers();
  const room = fixture(t, () => pending.promise);
  room.emit(2);
  room.update({ status: 'offline' });
  await room.flush();
  assert.equal(room.requests.length, 0);
  room.update({ status: 'synced' });
  room.emit(3);
  await room.flush();
  room.emit(4);
  room.stop();
  room.stop();
  assert.equal(room.requests[0].signal.aborted, true);
  pending.resolve(feed([thread(3), thread(4)]));
  room.emit(5);
  await room.flush();
  assert.equal(room.requests.length, 1);
  assert.deepEqual(room.notices, []);
});

test('uses the active panel feed in either arrival order without announcing its history or fetching again', async t => {
  const room = fixture(t, () => feed([thread(7)]));
  const { proof } = room.session;
  const history = [thread(1), thread(2)];
  room.stop.acceptFeed(proof, viewer, history);
  assert.deepEqual(room.notices, []);
  room.emit(3, 3, 4);
  await room.flush();
  assert.equal(room.requests.length, 0);
  const updated = [...history, thread(3), reply(4, { actor: self }), reply(5)];
  room.stop.acceptFeed(proof, viewer, updated);
  room.stop.acceptFeed(proof, viewer, updated);
  assert.deepEqual(room.notices, [[thread(3)]]);
  room.emit(5, 5, 4);
  room.stop.acceptFeed(proof, viewer, [...updated, thread(6)]);
  room.emit(6);
  await room.flush();
  assert.deepEqual(room.notices, [[thread(3)], [reply(5)], [thread(6)]]);
  assert.equal(room.requests.length, 0);
  room.emit(7);
  room.stop.releaseFeed(proof);
  await room.flush();
  assert.equal(room.requests.length, 1);
  assert.equal(room.requests[0].path, '/api/latex/projects/study/review?after=6');
  assert.deepEqual(room.notices.at(-1), [thread(7)]);
});

test('panel takeover aborts an independent read without losing its notice or publishing its late response', async t => {
  const pending = Promise.withResolvers();
  const room = fixture(t, () => pending.promise);
  const { proof } = room.session;
  room.emit(8);
  await room.flush();
  room.stop.acceptFeed(proof, viewer, []);
  assert.equal(room.requests[0].signal.aborted, true);
  room.emit(9);
  room.stop.acceptFeed(proof, viewer, [thread(8), thread(9)]);
  pending.resolve(feed([thread(8), thread(9)]));
  room.stop.releaseFeed(proof);
  await room.flush();
  assert.equal(room.requests.length, 1);
  assert.deepEqual(room.notices, [[thread(8), thread(9)]]);
});

test('an anonymous panel suppresses reads and stale panel callbacks cannot take over a new epoch', async t => {
  const room = fixture(t, () => feed([thread(3)]));
  const { proof } = room.session;
  room.stop.acceptFeed(proof, undefined, [thread(1)]);
  room.emit(1, 2);
  await room.flush();
  room.stop.acceptFeed(proof, viewer, [thread(1), thread(2)]);
  assert.equal(room.requests.length, 0);
  assert.deepEqual(room.notices, []);
  const next = { ...proof, roomEpoch: 'second-room' };
  room.update({ proof: next });
  room.stop.acceptFeed(proof, viewer, [thread(3, self)]);
  room.emit(3);
  await room.flush();
  assert.deepEqual(room.notices, [[thread(3)]]);
  room.stop.acceptFeed(next, viewer, [thread(4)]);
  room.stop.releaseFeed(proof);
  room.emit(4);
  room.stop.acceptFeed(next, peer.id, [thread(5)]);
  room.emit(5);
  await room.flush();
  assert.equal(room.requests.length, 1);
  assert.deepEqual(room.notices, [[thread(3)], [thread(4)]]);
});

test('only a verified checkpoint socket triggers a read, without treating a permission frame as a review', async t => {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    send() {}
    frame(type, fields) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type, version: 1, ...fields }) }));
    }
  };
  t.after(() => { globalThis.WebSocket = original; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = t.mock.method(globalThis, 'fetch', async () => feed([thread(9)]));
  let receive;
  const checkpoint = createRoomCheckpointTransport({
    initialNamedCheckpointOwner: owner, onReviewChange: id => receive(id),
  });
  t.after(() => checkpoint.close());
  const connection = {
    checkpoint, subscribe: () => () => {}, getStatus: () => 'synced', getIssue: () => null,
    subscribeReviewChange(listener) { receive = listener; return () => { receive = null; }; },
  };
  const notices = [];
  const stop = watchRoomReviewNotices(connection, 'study', events => notices.push(events));
  t.after(stop);
  const socket = new checkpoint.RoomSocket();
  checkpoint.discover();
  socket.frame('review-updated', { eventId: 8 });
  socket.frame('checkpoint-ready', { roomEpoch: 'study-room', checkpointOwner: owner, revision: 3 });
  socket.frame('review-ai-access-updated', { roomEpoch: 'study-room' });
  socket.frame('review-updated', { eventId: 9 });
  t.mock.timers.tick(200);
  await nextTurn();
  assert.equal(request.mock.callCount(), 1);
  assert.equal(request.mock.calls[0].arguments[0], '/api/latex/projects/study/review?after=8');
  assert.deepEqual(notices, [[thread(9)]]);
});
