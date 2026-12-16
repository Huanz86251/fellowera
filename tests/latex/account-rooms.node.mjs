import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import * as encoding from 'lib0/encoding';
import { WebSocket } from 'ws';
import * as sync from 'y-protocols/sync';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { attachLatexAccountRooms, roomUnavailableReporter, roomUpdateByteLength } from '../../scripts/latex-account-rooms.mjs';
import { captureRoomComparison, copyRoomForValidation, encodeRoomUpdate, roomUpdateEquals } from '../../scripts/latex-account-room-update-size.mjs';

const siteOrigin = 'https://latex.example.test';
const options = { timeout: 10_000 };

function whenSynced(provider) {
  if (provider.synced) return Promise.resolve();
  return new Promise((resolve) => {
    const listener = (synced) => {
      if (!synced) return;
      provider.off('sync', listener);
      resolve();
    };
    provider.on('sync', listener);
  });
}

function whenText(text, expected) {
  if (text.toString() === expected) return Promise.resolve();
  return new Promise((resolve) => {
    const listener = () => {
      if (text.toString() !== expected) return;
      text.unobserve(listener);
      resolve();
    };
    text.observe(listener);
  });
}

function savedRoomState(text, review) {
  const doc = new Y.Doc();
  try {
    doc.getText('main.tex').insert(0, text);
    doc.getMap('comments').set('review', review);
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

test('draft coverage measures a long string only once and rejects different text at the same offset', t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const text = 'A field report from London. '.repeat(1024);
  doc.getText('main.tex').insert(0, text);
  const original = Buffer.byteLength;
  let measured = 0;
  const spy = t.mock.method(Buffer, 'byteLength', function (value, ...args) {
    if (value === text) measured++;
    return original.call(this, value, ...args);
  });
  const snapshot = captureRoomComparison(doc);
  assert.ok(snapshot.matches(doc));
  assert.equal(measured, 1);
  spy.mock.restore();

  for (const letter of ['B', 'é']) {
    const other = new Y.Doc();
    t.after(() => other.destroy());
    other.clientID = doc.clientID;
    other.getText('main.tex').insert(0, letter.repeat(text.length));
    assert.equal(snapshot.matches(other), false);
    assert.ok(snapshot.matches(doc));
  }
});

test('draft coverage compares long text in place without dropping binary or deletion changes', t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const files = doc.getMap('files');
  const a = new Y.Text('δ中文🌱'.repeat(9000));
  const b = new Y.Text('é章节🌊'.repeat(9000));
  files.set('a.tex', a);
  const image = new Uint8Array(32_768).fill(11);
  files.set('image', image);
  files.set('b.tex', b);
  const reference = Y.encodeStateAsUpdate(doc);
  const from = Buffer.from;
  let encoded = 0;
  const spy = t.mock.method(Buffer, 'from', function (value, ...rest) {
    if (typeof value === 'string' && value.length >= 16_384) encoded++;
    return from.call(this, value, ...rest);
  });
  const captured = captureRoomComparison(doc);
  assert.equal(captured.byteLength, reference.byteLength);
  assert.ok(captured.matches(doc));
  spy.mock.restore();
  assert.equal(encoded, 0);
  const copy = new Y.Doc();
  t.after(() => copy.destroy());
  const swapped = Buffer.from(reference);
  const left = swapped.indexOf(a.toString());
  const right = swapped.indexOf(b.toString());
  assert.ok(left >= 0 && right > left);
  swapped.write(b.toString(), left);
  swapped.write(a.toString(), right);
  Y.applyUpdate(copy, swapped);
  assert.equal(captured.matches(copy), false);
  image[17]++;
  assert.equal(captured.matches(doc), false);
  image[17]--;
  assert.ok(captured.matches(doc));
  const vector = Y.encodeStateVector(doc);
  a.delete(2, 1);
  assert.deepEqual(Y.encodeStateVector(doc), vector);
  assert.equal(captured.matches(doc), false);
});

test('room captures and comparisons preserve every V1 byte across large binary boundaries', (t) => {
  for (const gc of [false, true]) {
    const doc = new Y.Doc({ gc });
    t.after(() => doc.destroy());
    const files = doc.getMap('files');
    const text = new Y.Text('Chapter \u{1f4d6} 章节 الفقرة');
    files.set('main.tex', text);
    const inputs = [];
    for (const size of [0, 127, 16_383, 16_384, 16_385, 262_144]) {
      const data = new Uint8Array(size + 7).subarray(3, size + 3);
      data.fill(size % 251);
      inputs.push(data);
      files.set('figure-' + size, data);
      doc.getMap('notes').set(String(size), new Y.Text('Page ' + size));
    }
    const reference = Y.encodeStateAsUpdate(doc);
    const actual = encodeRoomUpdate(doc);
    assert.deepEqual(actual, reference);
    const padded = Buffer.concat([Buffer.from([1]), reference, Buffer.from([2])]);
    assert.equal(roomUpdateEquals(doc, padded.subarray(1, -1)), true);
    assert.equal(roomUpdateEquals(doc, reference.subarray(0, -1)), false);
    assert.equal(roomUpdateEquals(doc, padded.subarray(1)), false);
    const changed = reference.slice();
    for (const index of [0, 512, 18_012, 40_000, 120_000, reference.length - 1]) {
      changed[index] ^= 1;
      assert.equal(roomUpdateEquals(doc, changed), false);
      changed[index] ^= 1;
    }
    inputs.at(-1)[100] ^= 1;
    assert.deepEqual(actual, reference, 'A capture never borrows the live file');
    assert.equal(roomUpdateEquals(doc, reference), false);
    inputs.at(-1)[100] ^= 1;
    const vector = Y.encodeStateVector(doc);
    text.delete(0, 3);
    files.delete('figure-16384');
    assert.deepEqual(Y.encodeStateVector(doc), vector);
    assert.equal(roomUpdateEquals(doc, reference), false);
    const after = Y.encodeStateAsUpdate(doc);
    assert.deepEqual(encodeRoomUpdate(doc), after);
    assert.equal(roomUpdateEquals(doc, after), true);
  }
});

function assertSyncReply(doc, stateVector) {
  const native = encoding.createEncoder();
  encoding.writeVarUint(native, 0);
  sync.writeSyncStep2(native, doc, stateVector);
  const framed = encodeRoomUpdate(doc, {
    stateVector,
    prefix(length) {
      const prefix = encoding.createEncoder();
      encoding.writeVarUint(prefix, 0);
      encoding.writeVarUint(prefix, sync.messageYjsSyncStep2);
      encoding.writeVarUint(prefix, length);
      return encoding.toUint8Array(prefix);
    },
  });
  assert.equal(Buffer.compare(framed, encoding.toUint8Array(native)), 0);
  return framed;
}

test('long manuscripts go straight into the capture and sync frame without a second UTF-8 buffer', t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const body = doc.getText('body');
  body.insert(0, 'Field observations in the Thames estuary. '.repeat(5000));
  const partial = Y.encodeStateVector(doc);
  doc.getMap('files').set('survey.png', new Uint8Array(32_000).fill(17));
  doc.getText('notes').insert(0, 'Water colour, marée, e\u0301, قمر, 潮位 🌊'.repeat(3000));
  const expected = Y.encodeStateAsUpdate(doc);
  const from = Buffer.from;
  let copies = 0;
  const spy = t.mock.method(Buffer, 'from', (value, ...args) => {
    if (typeof value === 'string' && value.length >= 16_384) copies++;
    return from(value, ...args);
  });
  const captured = encodeRoomUpdate(doc);
  assertSyncReply(doc, Uint8Array.of(0));
  assertSyncReply(doc, partial);
  spy.mock.restore();
  assert.equal(copies, 0);
  body.delete(0, 24);
  assert.deepEqual(captured, expected);
  assert.equal(roomUpdateEquals(doc, captured), false);
});

test('large V1 text preserves UTF-8 bytes, sync offsets and deletions beside figures', t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const body = doc.getText('body');
  body.insert(0, 'prefix');
  const partial = Y.encodeStateVector(doc);
  body.insert(body.length, '章节 한국어 引用 e\u0301 📖\n'.repeat(12_000));
  doc.getMap('files').set('fig.png', new Uint8Array(32_000).fill(41));
  for (const n of [16_383, 16_384, 16_385]) {
    doc.getText(String(n)).insert(0, 'x'.repeat(n - 1) + '\ud800');
  }
  for (const vector of [Uint8Array.of(0), partial, Y.encodeStateVector(doc)]) {
    assert.deepEqual(encodeRoomUpdate(doc, { stateVector: vector }), Y.encodeStateAsUpdate(doc, vector));
    assertSyncReply(doc, vector);
  }
  const original = Y.encodeStateAsUpdate(doc);
  assert.equal(roomUpdateEquals(doc, original), true);
  assert.equal(roomUpdateByteLength(doc), original.byteLength);
  body.delete(6, 1);
  assert.equal(roomUpdateEquals(doc, original), false);
  assert.deepEqual(encodeRoomUpdate(doc), Y.encodeStateAsUpdate(doc));
  assertSyncReply(doc, partial);
});

test('first sync and incremental replies only carry the missing figures and deletions', (t) => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const files = doc.getMap('files');
  const text = doc.getText('intro');
  text.insert(0, 'Keep this. Remove this.');
  files.set('first.png', new Uint8Array(1_572_864).fill(7));
  const partial = Y.encodeStateVector(doc);
  files.set('second.png', new Uint8Array(32_768).fill(8));
  const current = Y.encodeStateVector(doc);
  const empty = Uint8Array.of(0);
  const first = assertSyncReply(doc, empty);
  assert.ok(first.byteLength > 1_572_864);
  const next = assertSyncReply(doc, partial);
  assert.ok(next.byteLength > 32_768 && next.byteLength < 33_000);
  const complete = assertSyncReply(doc, current);
  text.delete('Keep this.'.length, ' Remove this.'.length);
  assert.deepEqual(Y.encodeStateVector(doc), current);
  const deleted = assertSyncReply(doc, current);
  assert.ok(deleted.byteLength > complete.byteLength && deleted.byteLength < 100);
  assertSyncReply(doc, partial);
  assertSyncReply(doc, empty);
});

function assertValidationCopy(source) {
  const copy = new Y.Doc({ gc: source.gc });
  const original = Y.encodeStateAsUpdate(source);
  try {
    const sizes = [];
    copyRoomForValidation(source, copy, bytes => sizes.push(bytes));
    assert.deepEqual(sizes, [original.byteLength]);
    assert.deepEqual(Y.encodeStateAsUpdate(copy), original);
    const files = copy.getMap('files');
    for (const value of files.values()) {
      if (value instanceof Uint8Array) value.fill(0);
      if (value instanceof Y.Text) value.insert(0, 'Only in the candidate');
    }
    assert.deepEqual(Y.encodeStateAsUpdate(source), original);
  } finally { copy.destroy(); }
}

test('validation copies preserve exact V1 lengths, history and isolated buffers across the block boundary', t => {
  for (const gc of [false, true]) {
    const source = new Y.Doc({ gc });
    const target = new Y.Doc({ gc });
    t.after(() => { source.destroy(); target.destroy(); });
    const files = source.getMap('files');
    assertValidationCopy(source);
    for (const length of [16383, 16384, 16385]) {
      const body = new Y.Text(('\ufeffé海😀' + '\ud800' + 'x'.repeat(length)).slice(0, length));
      files.set(length + '.tex', body);
      files.set(length + '.bin', new Uint8Array(length + 5).fill(173).subarray(5));
      assertValidationCopy(source);
      body.delete(7, 4);
      body.insert(7, '四', { bold: true });
    }
    source.getMap('review').set('note', { text: 'keep', lines: [1, 5] });
    assertValidationCopy(source);
    const bytes = Y.encodeStateAsUpdate(source).byteLength;
    assert.throws(() => copyRoomForValidation(source, target, length => {
      assert.equal(length, bytes);
      throw new Error('oversized');
    }), /oversized/u);
    assert.equal(target.store.clients.size, 0);
  }
});

test('room size counts the exact V1 bytes for text, binary and pending changes', (t) => {
  for (const gc of [false, true]) {
    const manuscript = new Y.Doc({ gc });
    t.after(() => manuscript.destroy());
    const files = manuscript.getMap('files');
    const unicode = 'Crème 日本語 العربية 😀 ' + String.fromCharCode(0xD800);
    const text = new Y.Text(unicode.repeat(1_100));
    files.set('main.tex', text);
    files.set('picture.png', new Uint8Array(16_400).subarray(3, 16_387));
    manuscript.getMap('comments').set('comment', { note: unicode, links: [true, 35] });
    text.delete(12, 8);
    assert.equal(roomUpdateByteLength(manuscript), Y.encodeStateAsUpdate(manuscript).byteLength);
  }
  for (const deletion of [false, true]) {
    const source = new Y.Doc();
    const receiver = new Y.Doc();
    t.after(() => { source.destroy(); receiver.destroy(); });
    const text = source.getText('main.tex');
    text.insert(0, 'A');
    Y.applyUpdate(receiver, Y.encodeStateAsUpdate(source));
    const changes = [];
    source.on('update', update => changes.push(update));
    text.insert(1, 'B');
    if (deletion) text.delete(1, 1);
    else text.insert(2, 'C');
    Y.applyUpdate(receiver, changes[1]);
    assert.ok(deletion ? receiver.store.pendingDs : receiver.store.pendingStructs);
    assertValidationCopy(receiver);
    assertSyncReply(receiver, Uint8Array.of(0));
    assertSyncReply(receiver, Y.encodeStateVector(source));
    assert.equal(roomUpdateByteLength(receiver), Y.encodeStateAsUpdate(receiver).byteLength);
    assert.deepEqual(encodeRoomUpdate(receiver), Y.encodeStateAsUpdate(receiver));
    assert.equal(roomUpdateEquals(receiver, Y.encodeStateAsUpdate(receiver)), true);
    Y.applyUpdate(receiver, changes[0]);
    assert.equal(roomUpdateByteLength(receiver), Y.encodeStateAsUpdate(receiver).byteLength);
    assert.deepEqual(encodeRoomUpdate(receiver), Y.encodeStateAsUpdate(receiver));
    assert.equal(roomUpdateEquals(receiver, Y.encodeStateAsUpdate(receiver)), true);
    assert.deepEqual(Y.encodeStateAsUpdate(receiver), Y.encodeStateAsUpdate(source));
  }
});

async function fixture(t, limits = {}, observeAuthorization) {
  const roles = new Map([
    ['owner:shared', 'owner'], ['owner:separate', 'owner'], ['editor:shared', 'editor'], ['viewer:shared', 'viewer'],
  ]);
  const checkpointOwners = new Map();
  const server = createServer((_request, response) => response.end());
  const rooms = attachLatexAccountRooms(server, {
    ...limits,
    siteOrigin,
    authorize(request, projectId) {
      const cookie = request.headers.cookie?.replace(/^session=/u, '');
      observeAuthorization?.(cookie, projectId);
      const role = roles.get(`${cookie}:${projectId}`);
      if (role !== 'owner' && role !== 'editor') return false;
      return limits.workingDraft ? { checkpointOwner: checkpointOwners.get(cookie) ?? cookie.padEnd(43, '_') } : true;
    },
  });
  const clients = [];
  const listening = once(server, 'listening', { signal: t.signal });
  server.listen(0, '127.0.0.1');
  t.after(async () => {
    for (const { doc, provider } of clients) {
      provider.destroy();
      doc.destroy();
    }
    rooms.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  });
  await listening;
  const baseUrl = `ws://127.0.0.1:${server.address().port}`;

  function start(session, projectId) {
    const doc = new Y.Doc();
    const text = doc.getText('main.tex');
    const provider = new WebsocketProvider(`${baseUrl}/api/latex/rooms`, projectId, doc, {
      connect: false,
      disableBc: true,
      WebSocketPolyfill: class extends WebSocket {
        constructor(address) { super(address, { origin: siteOrigin, headers: { Cookie: `session=${session}` } }); }
      },
    });
    clients.push({ doc, provider });
    provider.connect();
    return { doc, provider, text };
  }

  async function connect(session, projectId) {
    const client = start(session, projectId);
    await whenSynced(client.provider);
    return client;
  }

  function refused(projectId, session, origin = siteOrigin) {
    return new Promise((resolve, reject) => {
      const headers = session ? { Cookie: `session=${session}` } : {};
      const socket = new WebSocket(`${baseUrl}/api/latex/rooms/${projectId}`, { origin, headers });
      socket.once('error', reject);
      socket.once('open', () => {
        socket.terminate();
        reject(new Error('Room accepted the connection'));
      });
      socket.once('unexpected-response', (_request, response) => {
        response.resume();
        socket.terminate();
        resolve(response.statusCode);
      });
    });
  }

  return { rooms, server, roles, checkpointOwners, connect, start, refused };
}

test('a room upgrade requires the configured origin and project editing permission', options, async (t) => {
  const service = await fixture(t);
  assert.equal(await service.refused('shared'), 403);
  assert.equal(await service.refused('shared', 'viewer'), 403);
  assert.equal(await service.refused('separate', 'editor'), 403);
  assert.equal(await service.refused('shared', 'owner', 'https://another.example.test'), 403);
  assert.equal((await service.connect('owner', 'shared')).provider.synced, true);
  assert.equal((await service.connect('editor', 'shared')).provider.synced, true);
});

test('a quick reconnect reuses only a verified document and releases the last live slot immediately', options, async t => {
  let reads = 0;
  let checks = 0;
  let current = true;
  const service = await fixture(t, {
    maxRooms: 1,
    historyIsCurrent: (id, history) => id === history,
    loadRoom(id, { verifySavedHead, maxRestoreBytes }) {
      assert.equal(verifySavedHead, true);
      assert.ok(maxRestoreBytes > 0);
      const update = savedRoomState('Read ' + ++reads, 'Notes');
      return { update, headRevision: reads, snapshotId: 'head-' + reads, historyId: id,
        stillStored() {
          checks++;
          if (current === null) throw new Error('Metadata unavailable');
          return current;
        } };
    },
  });
  async function visit(who, expected) {
    const { provider, text, doc } = await service.connect(who, 'shared');
    assert.equal(text.toString(), expected);
    assert.equal(doc.getMap('comments').get('review'), 'Notes');
    const closed = once(provider.ws, 'close');
    provider.destroy();
    await closed;
    while (service.rooms.mcpWorkspaceRoom('shared')) await wait(1);
    assert.equal(service.rooms.roomIsFull('separate', { includeResidentLimit: true }), false);
  }
  await visit('owner', 'Read 1');
  service.roles.delete('owner:shared');
  assert.equal(await service.refused('shared', 'owner'), 403);
  assert.equal(checks, 0);
  await visit('editor', 'Read 1');
  assert.equal(checks, 1);
  current = false;
  await visit('editor', 'Read 2');
  current = null;
  await visit('editor', 'Read 3');
  assert.equal(checks, 3);
  current = true;
  await wait(550);
  await visit('editor', 'Read 4');
  assert.equal(checks, 3);
});

test('an edited document cannot be reused as the last durable snapshot', options, async t => {
  let reads = 0;
  let checks = 0;
  const service = await fixture(t, {
    loadRoom: id => ({ update: savedRoomState('Read ' + ++reads, null),
      headRevision: 1, snapshotId: 's', historyId: id, stillStored() { checks++; return true; } }),
    historyIsCurrent: (id, history) => id === history,
  });
  const a = await service.connect('owner', 'shared');
  const b = await service.connect('editor', 'shared');
  a.text.insert(0, 'Tentative ');
  while (b.text.toString() !== 'Tentative Read 1') await wait(1);
  a.provider.destroy();
  b.provider.destroy();
  while (service.rooms.mcpWorkspaceRoom('shared')) await wait(1);
  const next = await service.connect('owner', 'shared');
  assert.equal(next.text.toString(), 'Read 2');
  assert.equal(checks, 0);
});

test('maintenance still retries a locked draft after an unrelated unproven discard', options, async (t) => {
  let durable, workingDigest, attempts = 0;
  const saved = savedRoomState('Confirmed', 'Synced');
  const loadRoom = projectId => projectId === 'shared'
    ? { update: null, historyId: 'shared' }
    : { update: durable ?? saved, workingDigest, historyId: 'separate', snapshotId: 's1', headRevision: 1 };
  const { rooms, roles, connect } = await fixture(t, {
    maintenanceQuiescence: true, workingDraftMs: 60_000, loadRoom,
    historyIsCurrent: (projectId, history) => history === projectId,
    workingDraft(request, projectId, _base, _observed, capture, _accepted, { deferOnBusy }) {
      assert.equal(projectId, 'separate');
      assert.equal(request.headers.cookie, 'session=editor');
      assert.equal(deferOnBusy, true);
      if (++attempts === 1) throw sqliteFailure(5);
      durable = capture();
      workingDigest = createHash('sha256').update(durable).digest('hex');
      return workingDigest;
    },
  });
  const owner = await connect('owner', 'shared');
  const editor = await connect('editor', 'shared');
  editor.text.insert(0, 'An admitted unsaved first edit.');
  await whenText(owner.text, 'An admitted unsaved first edit.');
  for (const client of [editor, owner]) {
    const closed = once(client.provider.ws, 'close', { signal: t.signal });
    client.provider.disconnect();
    await closed;
  }

  roles.set('editor:separate', 'editor');
  const viewer = await connect('owner', 'separate');
  const writer = await connect('editor', 'separate');
  writer.text.insert(writer.text.length, ' and pending');
  await whenText(viewer.text, 'Confirmed and pending');
  assert.equal(rooms.pauseForMaintenance(), true);
  assert.deepEqual(await rooms.verifyDrainedRooms({ signal: t.signal }),
    { status: 'held', reason: 'room-durability-unverified', checkedRooms: 1, heldRooms: 0, unprovenDiscards: 1 });
  assert.equal(attempts, 2);
  const restored = new Y.Doc();
  try {
    Y.applyUpdate(restored, durable);
    assert.equal(restored.getText('main.tex').toString(), 'Confirmed and pending');
  } finally { restored.destroy(); }
});

test('maintenance compares exact room bytes and checks differently encoded, corrupt and incomplete readbacks', options, async t => {
  const source = 'Measured manuscript text 📖 and results.\n'.repeat(900);
  const retained = new Y.Doc({ gc: false });
  const reopened = new Y.Doc();
  const missing = new Y.Doc();
  t.after(() => { retained.destroy(); reopened.destroy(); missing.destroy(); });
  const text = retained.getText('main.tex');
  text.insert(0, source + 'Removed after the earlier save.');
  const earlier = Y.encodeStateAsUpdate(retained);
  const vector = Y.encodeStateVector(retained);
  text.delete(source.length, text.length - source.length);
  const originalEncoding = Y.encodeStateAsUpdate(retained);
  Y.applyUpdate(reopened, originalEncoding);
  const canonical = Y.encodeStateAsUpdate(reopened);
  const missingDependency = Y.encodeStateAsUpdate(retained, vector);
  Y.applyUpdate(missing, missingDependency);
  assert.ok(missing.store.pendingDs);
  assert.notDeepEqual(originalEncoding, canonical);
  assert.deepEqual(Y.encodeStateVector(reopened), vector);
  const digest = update => createHash('sha256').update(update).digest('hex');

  for (const scenario of [
    { label: 'exact cold bytes', update: canonical, status: 'quiescent', encodes: 1 },
    { label: 'equivalent pre-GC encoding', update: originalEncoding, status: 'quiescent', encodes: 2 },
    { label: 'same vector but absent deletion', update: earlier, status: 'held' },
    { label: 'cold payload missing dependencies', update: missingDependency, status: 'held' },
    { label: 'incorrect persisted digest', update: canonical, invalidDigest: true, status: 'held', encodes: 0 },
  ]) await t.test(scenario.label, async scope => {
    let cold = false;
    const { rooms, connect } = await fixture(scope, {
      maintenanceQuiescence: true, historyIsCurrent: () => true,
      workingDraft() { assert.fail('a clean room must not write a new draft'); },
      loadRoom() {
        const update = cold ? scenario.update : canonical;
        return { update, historyId: 'h1', snapshotId: 's1', headRevision: 1,
          digest: cold && scenario.invalidDigest ? '0'.repeat(64) : digest(update) };
      },
    });
    const reader = await connect('owner', 'shared');
    assert.equal(reader.text.toString(), source);
    assert.equal(rooms.pauseForMaintenance(), true);
    cold = true;
    const from = Buffer.from;
    let encodes = 0;
    const count = scope.mock.method(Buffer, 'from', function (value, ...rest) {
      if (value === source) encodes++;
      return from.call(this, value, ...rest);
    });
    // A cold pre-GC update is normalised straight into a new frame. Count
    // both encoders to catch a second pass over the live manuscript.
    const encodeInto = TextEncoder.prototype.encodeInto;
    let direct = 0;
    const write = scope.mock.method(TextEncoder.prototype, 'encodeInto', function (value, target) {
      if (value === source) direct++;
      return encodeInto.call(this, value, target);
    });
    let result;
    try { result = await rooms.verifyDrainedRooms({ signal: scope.signal }); }
    finally { write.mock.restore(); count.mock.restore(); }
    assert.equal(result.status, scenario.status);
    assert.equal(result.checkedRooms, 1);
    assert.equal(result.heldRooms, Number(scenario.status === 'held'));
    if (scenario.encodes !== undefined) {
      assert.equal(encodes + direct, scenario.encodes);
      assert.equal(direct, scenario.encodes === 2 ? 1 : 0);
    }
  });
});

test('room equality checks the full frame budget before accepting matching bytes', t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  doc.getText('paper').insert(0, 'Large physical manuscript. '.repeat(2100));
  const expected = encodeRoomUpdate(doc);
  let checked = 0;
  assert.equal(roomUpdateEquals(doc, expected, {
    checkByteLength(bytes) { checked = bytes; }, normalizeExpected() { assert.fail('exact input should not be decoded'); },
  }), true);
  assert.equal(checked, expected.byteLength);
  const rejected = new Error('configured frame boundary');
  assert.throws(() => roomUpdateEquals(doc, expected, { checkByteLength() { throw rejected; } }), rejected);
});

test('the standard Yjs provider synchronizes editors in one project and keeps other projects separate', options, async (t) => {
  const service = await fixture(t);
  const owner = await service.connect('owner', 'shared');
  const editor = await service.connect('editor', 'shared');
  const separate = await service.connect('owner', 'separate');
  owner.text.insert(0, 'Draft selected by the owner');
  await whenText(editor.text, 'Draft selected by the owner');
  editor.text.insert(editor.text.length, '\nEditor revision');
  await whenText(owner.text, 'Draft selected by the owner\nEditor revision');
  assert.equal(separate.text.toString(), '');
});

test('a document-only room ignores checkpoint discovery and continues standard synchronization', options, async (t) => {
  const service = await fixture(t);
  const owner = await service.connect('owner', 'shared');
  const editor = await service.connect('editor', 'shared');
  const kinds = [];
  owner.provider.ws.on('message', (_message, isBinary) => kinds.push(isBinary));
  owner.provider.ws.send(Buffer.from('Strata/checkpoint-v1'));
  owner.text.insert(0, 'Saved room draft');
  await whenText(editor.text, 'Saved room draft');
  editor.text.insert(editor.text.length, '\nShared edit');
  await whenText(owner.text, 'Saved room draft\nShared edit');
  assert.deepEqual(kinds, [true]);
});

test('the first sync includes the committed Yjs state and only a cold room reloads it', options, async (t) => {
  const loads = [];
  let stored = Buffer.from(savedRoomState('Committed draft', 'Review before publication'));
  const service = await fixture(t, {
    loadRoom(projectId) {
      loads.push(projectId);
      return stored;
    },
  });
  assert.equal(await service.refused('shared', 'viewer'), 403);
  assert.deepEqual(loads, []);

  const [owner, editor] = await Promise.all([service.connect('owner', 'shared'), service.connect('editor', 'shared')]);
  for (const { doc, text } of [owner, editor]) {
    assert.equal(text.toString(), 'Committed draft');
    assert.equal(doc.getMap('comments').get('review'), 'Review before publication');
  }
  assert.deepEqual(loads, ['shared']);
  owner.text.insert(owner.text.length, '\nLive edit');
  await whenText(editor.text, 'Committed draft\nLive edit');

  stored = savedRoomState('Newer committed draft', 'Review updated');
  const joining = await service.connect('editor', 'shared');
  assert.equal(joining.text.toString(), 'Committed draft\nLive edit');
  assert.deepEqual(loads, ['shared']);

  const clients = [owner, editor, joining];
  const closed = clients.map(({ provider }) => once(provider.ws, 'close', { signal: t.signal }));
  for (const { provider } of clients) provider.disconnect();
  await Promise.all(closed);
  const reopened = await service.connect('owner', 'shared');
  assert.equal(reopened.text.toString(), 'Newer committed draft');
  assert.equal(reopened.doc.getMap('comments').get('review'), 'Review updated');
  assert.deepEqual(loads, ['shared', 'shared']);
});

async function workingRoomFixture(t, failure, workingDraftMs, { initialEdit = true, recheckMs = 60_000, checkpoint } = {}) {
  const events = new EventEmitter();
  const saved = Buffer.from(savedRoomState('Saved at revision 1', 'Synced'));
  const attempts = [];
  const loads = [];
  let head = { snapshotId: 'snapshot-1', headRevision: 1 };
  let durable;
  let workingDigest;
  let mismatchedReadback = false;
  let draftReadbackError;
  let readsBeforeFailure = -1;
  const room = await fixture(t, {
    maxRooms: 1, workingDraftMs, recheckMs, checkpoint,
    loadRoom(projectId) {
      loads.push(projectId);
      if (draftReadbackError) {
        const error = draftReadbackError;
        draftReadbackError = undefined;
        throw error;
      }
      return { update: mismatchedReadback ? saved : durable ?? saved, workingDigest,
        ...head, historyId: 'history-1' };
    },
    historyIsCurrent(_projectId, historyId) {
      if (readsBeforeFailure === 0) {
        readsBeforeFailure = -1;
        throw sqliteFailure(5);
      }
      if (readsBeforeFailure > 0) readsBeforeFailure--;
      return historyId === 'history-1';
    },
    workingDraft(request, _projectId, _base, _digest, capture, _acceptedAt, options) {
      const attempt = { actor: request.headers.cookie, failure: failure(attempts.length), stored: false, options };
      attempts.push(attempt);
      try {
        if (attempt.failure) throw attempt.failure;
        durable = capture();
        attempt.stored = true;
        workingDigest = createHash('sha256').update(durable).digest('hex');
        return workingDigest;
      } finally { events.emit('attempt'); }
    },
  });
  const editor = await room.connect('editor', 'shared');
  const owner = await room.connect('owner', 'shared');
  const nextText = editor.text.toString() + '\nEditor working draft';
  function edit() { editor.text.insert(editor.text.length, '\nEditor working draft'); }
  if (initialEdit) {
    edit();
    await whenText(owner.text, nextText);
  }
  return { ...room, editor, owner, attempts, loads, nextText, edit,
    setHead(value) { head = value; },
    setMismatchedReadback(value) { mismatchedReadback = value; },
    failNextDraftReadback(error) { draftReadbackError = error; },
    failHistoryAfter: (successfulReads) => { readsBeforeFailure = successfulReads; },
    attempt: () => once(events, 'attempt', { signal: t.signal }),
    async close(...clients) {
      const closed = clients.map(({ provider }) => once(provider.ws, 'close', { signal: t.signal }));
      for (const { provider } of clients) provider.disconnect();
      await Promise.all(closed);
    },
  };
}

const sqliteFailure = (errcode) => Object.assign(new Error('Synthetic SQLite storage error'), { code: 'ERR_SQLITE_ERROR', errcode });

test('large drafts keep their own timer without splitting other ready papers or rushing typing', options, async (t) => {
  const sizes = { first: 1280, medium: 1024, appendix: 2304, small: 512, typing: 1 };
  const writes = [];
  function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
  const service = await fixture(t, {
    recheckMs: 60_000,
    loadRoom(projectId) {
      return { update: savedRoomState('x'.repeat(sizes[projectId] * 1024), 'notes'),
        snapshotId: 'head-' + projectId, headRevision: 1, historyId: 'history-' + projectId };
    },
    historyIsCurrent: () => true,
    workingDraft(_request, projectId, _base, _digest, capture) {
      const bytes = capture();
      writes.push([projectId]);
      return digest(bytes);
    },
    workingDraftBatch(entries) {
      const payloads = entries.map(entry => entry.capture());
      writes.push(entries.map(entry => entry.projectId));
      assert.ok(payloads.reduce((sum, bytes) => sum + bytes.byteLength, 0) <= 2 * 1024 * 1024);
      return payloads.map(digest);
    },
  });
  const clients = new Map();
  for (const projectId of Object.keys(sizes)) {
    service.roles.set('owner:' + projectId, 'owner');
    service.roles.set('editor:' + projectId, 'editor');
    clients.set(projectId, [await service.connect('owner', projectId), await service.connect('editor', projectId)]);
  }
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  function advance(ms) {
    elapsed += ms;
    t.mock.timers.tick(ms);
  }
  async function edit([owner, editor]) {
    editor.text.insert(0, 'revision ');
    await whenText(owner.text, editor.text.toString());
  }
  for (const pair of clients.values()) await edit(pair);
  advance(300);
  await edit(clients.get('typing'));
  advance(1200);
  // Medium would overflow the first batch. The appendix cannot share any
  // batch. Neither should prevent the two remaining ready papers sharing one.
  assert.deepEqual(writes, [['first', 'small'], ['medium'], ['appendix']]);
  advance(300);
  assert.deepEqual(writes.slice(3), [['typing']]);
});

test('busy draft queues share a small commit without waiting or rushing larger or still-active drafts', options, async t => {
  const writes = [];
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const { roles, connect } = await fixture(t, {
    recheckMs: 60_000,
    loadRoom: id => ({ update: savedRoomState(id === 'paper-3' ? 'x'.repeat(256 * 1024) : 'Source', 'Notes'), snapshotId: 'head-' + id, headRevision: 1, historyId: id }),
    historyIsCurrent: (id, history) => history === id,
    workingDraft(_request, id, _base, _observed, capture) {
      writes.push([id]);
      return digest(capture());
    },
    workingDraftBatch(entries) {
      writes.push(entries.map(entry => entry.projectId));
      return entries.map(entry => digest(entry.capture()));
    },
  });
  const peers = [];
  for (let i = 0; i < 10; i++) {
    roles.set('editor:paper-' + i, 'editor');
    peers.push(await connect('editor', 'paper-' + i));
  }
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  function advance(ms) {
    elapsed += ms;
    t.mock.timers.tick(ms);
  }
  async function type(index) {
    const { text, provider } = peers[index];
    text.insert(0, 'Update ');
    const received = once(provider.ws, 'pong', { signal: t.signal });
    provider.ws.ping();
    await received;
  }
  await type(0);
  await type(1);
  advance(75);
  await type(2);
  await type(3);
  advance(25);
  for (let i = 4; i < peers.length; i++) await type(i);
  await type(1);
  advance(1400);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [['paper-0', 'paper-2']]);
  advance(100);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes.flat().toSorted(), peers.map((_, i) => 'paper-' + i));

  // A small neighbor can precede a large room within the ordinary
  // window. The large room still gets priority for the next transaction.
  writes.length = 0;
  await type(0);
  await type(1);
  advance(20);
  await type(3);
  advance(55);
  await type(1);
  advance(25);
  for (let i = 2; i < peers.length; i++) if (i !== 3) await type(i);
  advance(1400);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [['paper-0', 'paper-3']]);
  advance(100);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes.flat().toSorted(), peers.map((_, i) => 'paper-' + i));

  // Rearming the first room after continued typing moves it behind
  // eight later timers. It must still get a slot when its timer fires.
  writes.length = 0;
  await type(0);
  advance(200);
  await type(0);
  advance(60);
  for (let i = 1; i < peers.length; i++) if (i !== 3) await type(i);
  advance(1240);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, []);
  advance(200);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [['paper-0', 'paper-1', 'paper-2', 'paper-4', 'paper-5', 'paper-6', 'paper-7', 'paper-8']]);
  advance(60);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes[1], ['paper-9']);
});

test('a refused draft batch retries once per paper at its own deadline and new edits can batch again', options, async (t) => {
  const writes = [];
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  let full = true;
  const { roles, connect } = await fixture(t, {
    recheckMs: 60_000,
    loadRoom: id => ({ update: savedRoomState('Original', 'Notes'), snapshotId: 'head-' + id, headRevision: 1, historyId: id }),
    historyIsCurrent: (id, history) => history === id,
    workingDraft(_request, id, _base, _observed, capture) {
      writes.push([id]);
      if (full && id === 'full') throw Object.assign(new Error('No space'), { code: 'working-draft-limit' });
      return digest(capture());
    },
    workingDraftBatch(entries) {
      const ids = entries.map(entry => entry.projectId);
      writes.push(ids);
      const digests = entries.map(entry => digest(entry.capture()));
      if (full && ids.includes('full')) throw Object.assign(new Error('No space'), { code: 'working-draft-limit' });
      return digests;
    },
  });
  const papers = ['first', 'second', 'third', 'full', 'next', 'last'];
  const editors = new Map();
  for (const id of papers) {
    roles.set('editor:' + id, 'editor');
    editors.set(id, await connect('editor', id));
  }
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  function advance(ms) {
    elapsed += ms;
    t.mock.timers.tick(ms);
  }
  async function type(id) {
    const { text, provider } = editors.get(id);
    text.insert(0, 'Edit ');
    const received = once(provider.ws, 'pong', { signal: t.signal });
    provider.ws.ping();
    await received;
  }

  await type('first');
  advance(20);
  for (const id of ['second', 'third', 'full']) await type(id);
  advance(35);
  await type('next');
  await type('last');
  advance(1445);
  const rolledBack = ['first', 'second', 'third', 'full'];
  assert.deepEqual(writes, [rolledBack, ['first']]);
  advance(20);
  assert.deepEqual(writes, [rolledBack, ['first'], ['second'], ['third'], ['full']]);
  advance(35);
  assert.deepEqual(writes.slice(5), [['next', 'last']]);

  full = false;
  for (const id of rolledBack) await type(id);
  advance(1500);
  assert.deepEqual(writes.slice(6), [rolledBack]);
});

test('a slow paper yields before the next one without losing pending rooms or repeating a manual flush', options, async t => {
  let elapsed = 0;
  const writes = [];
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const { rooms, roles, connect } = await fixture(t, {
    recheckMs: 60_000,
    loadRoom: id => ({ update: savedRoomState(id, 'Notes'), snapshotId: 'head-' + id, headRevision: 1, historyId: id }),
    historyIsCurrent: (id, history) => history === id,
    workingDraft(_request, id, _base, _observed, capture) {
      writes.push([id]);
      return digest(capture());
    },
    workingDraftBatch(entries, until) {
      const attempted = [];
      const proofs = [];
      for (const entry of entries) {
        if (elapsed >= until) break;
        attempted.push(entry.projectId);
        proofs.push(digest(entry.capture()));
        elapsed += 16;
      }
      writes.push(attempted);
      return proofs;
    },
  });
  const ids = Array.from({ length: 10 }, (_, i) => 'section-' + i);
  const peers = [];
  for (const id of ids) {
    roles.set('editor:' + id, 'editor');
    peers.push(await connect('editor', id));
  }
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const { text, provider } of peers) {
    text.insert(0, 'Revised ');
    const received = once(provider.ws, 'pong', { signal: t.signal });
    provider.ws.ping();
    await received;
  }
  // Count passes over the unique short line in each document. A room
  // waiting for the next turn need not be measured again for batch sizing.
  const sizePasses = [];
  const byteLength = Buffer.byteLength;
  const lengths = t.mock.method(Buffer, 'byteLength', function (value, ...args) {
    if (ids.includes(value)) sizePasses.push(value);
    return byteLength.call(this, value, ...args);
  });
  elapsed = 1500;
  t.mock.timers.tick(1500);
  const nextTurn = () => new Promise(resolve => setImmediate(resolve));
  await nextTurn();
  assert.deepEqual(writes, [ids.slice(0, 2)]);
  assert.equal(rooms.flushPendingWorkingDrafts((_request, id) => id === ids[4]), true);
  assert.deepEqual(writes.at(-1), [ids[4]]);
  await nextTurn();
  assert.deepEqual(writes.at(-1), ids.slice(2, 4));
  for (let turn = 0; turn < 4; turn++) await nextTurn();
  lengths.mock.restore();
  assert.deepEqual(sizePasses, ids);
  assert.deepEqual(writes.flat(), [...ids.slice(0, 2), ids[4], ...ids.slice(2, 4), ...ids.slice(5)]);
});

test('a burst of due drafts yields to collaborators and cancels queued writes on save and maintenance', options, async (t) => {
  const writes = [];
  let elapsed = 0;
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const { rooms, roles, connect } = await fixture(t, {
    maintenanceQuiescence: true, recheckMs: 60_000,
    loadRoom: id => ({ update: savedRoomState('Original', 'Notes'), snapshotId: 'head-' + id, headRevision: 1, historyId: id }),
    historyIsCurrent: (id, history) => history === id,
    workingDraft(_request, id, _base, _observed, capture) {
      writes.push(id);
      return digest(capture());
    },
    workingDraftBatch(entries) {
      elapsed += 50; // One slow transaction consumes the current turn.
      writes.push(...entries.map(entry => entry.projectId));
      return entries.map(entry => digest(entry.capture()));
    },
  });
  const ids = Array.from({ length: 10 }, (_, i) => 'burst-' + i);
  const peers = [];
  for (const id of ids) {
    roles.set('editor:' + id, 'editor');
    peers.push(await connect('editor', id));
  }
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const editor of peers) {
    editor.text.insert(0, 'Updated ');
    // The pong follows the edit frame on this socket.
    const received = once(editor.provider.ws, 'pong', { signal: t.signal });
    editor.provider.ws.ping();
    await received;
  }
  elapsed += 1500;
  t.mock.timers.tick(1500);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(writes.length > 0 && writes.length < ids.length - 1);
  const waiting = ids.filter(id => !writes.includes(id));
  assert.equal(rooms.flushPendingWorkingDrafts((_request, id) => id === waiting[0]), true);
  assert.deepEqual(writes.slice(-1), [waiting[0]]);
  const saved = writes.slice();
  assert.equal(rooms.pauseForMaintenance(), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, saved);
  rooms.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes.toSorted(), ids.toSorted());
});

test('default working drafts coalesce a short burst until typing pauses', options, async (t) => {
  const room = await workingRoomFixture(t, () => null, undefined);
  const stored = room.attempt();
  await wait(900, undefined, { signal: t.signal });
  const last = performance.now();
  room.edit();
  await whenText(room.owner.text, room.editor.text.toString());
  await stored;
  assert.ok(performance.now() - last >= 1_400);
  assert.equal(room.attempts.length, 1);
  assert.equal(room.attempts[0].stored, true);
});

test('continuous default typing cannot starve the durable draft', options, async (t) => {
  const room = await workingRoomFixture(t, () => null, undefined);
  const start = performance.now();
  let elapsed;
  const stored = room.attempt().then(() => { elapsed = performance.now() - start; });
  while (elapsed === undefined && performance.now() - start < 6_000) {
    await wait(300, undefined, { signal: t.signal });
    if (elapsed === undefined) room.edit();
  }
  assert.ok(elapsed >= 4_000 && elapsed < 6_000, 'expected a write during sustained typing at the maximum window');
  await stored;
  assert.equal(room.attempts.length, 1);
  assert.equal(room.attempts[0].stored, true);
});

test('the last writer leaving flushes a deletion even while another member stays online', options, async (t) => {
  const room = await workingRoomFixture(t, () => null, undefined, { initialEdit: false });
  const stored = room.attempt();
  room.editor.text.delete(0, 6);
  const latest = room.editor.text.toString();
  await whenText(room.owner.text, latest);
  const start = performance.now();
  await room.close(room.editor);
  await stored;
  assert.ok(performance.now() - start < 1_300);
  assert.equal(room.owner.provider.wsconnected, true);
  await room.close(room.owner);
  const returning = await room.connect('owner', 'shared');
  assert.deepEqual(room.loads, ['shared', 'shared']);
  assert.equal(returning.text.toString(), latest);
  assert.deepEqual(room.attempts.map(({ actor, stored }) => [actor, stored]), [['session=editor', true]]);
});

test('closing a second tab of the same author keeps the typing window', options, async (t) => {
  const room = await workingRoomFixture(t, () => null, undefined, { initialEdit: false });
  const second = await room.connect('editor', 'shared');
  room.edit();
  await whenText(room.owner.text, room.nextText);
  await room.close(second);
  await wait(150, undefined, { signal: t.signal });
  assert.equal(room.attempts.length, 0);
  room.edit();
  await whenText(room.owner.text, room.editor.text.toString());
  const stored = room.attempt();
  await room.close(room.editor);
  await stored;
  assert.equal(room.attempts.length, 1);
});

test('the last departure flushes active typing without waiting for the quiet deadline', options, async (t) => {
  const room = await workingRoomFixture(t, () => null, undefined);
  room.edit();
  const latest = room.editor.text.toString();
  await whenText(room.owner.text, latest);
  const stored = room.attempt();
  const start = performance.now();
  await room.close(room.owner, room.editor);
  await stored;
  assert.ok(performance.now() - start < 1_300);
  const returning = await room.connect('owner', 'shared');
  assert.equal(returning.text.toString(), latest);
  assert.equal(room.attempts.length, 1);
  assert.equal(room.attempts[0].stored, true);
});

test('keeps the accepted working edit if the first outgoing history check fails', options, async (t) => {
  const room = await workingRoomFixture(t, () => null, 250, { initialEdit: false });
  const closed = once(room.owner.provider.ws, 'close', { signal: t.signal });
  const stored = room.attempt();
  room.failHistoryAfter(1); // Permit the incoming edit, then fail the check before forwarding it.
  room.edit();
  assert.equal((await closed)[0], 1006);
  assert.equal(room.editor.provider.wsconnected, true);
  assert.equal(room.owner.text.toString(), 'Saved at revision 1');
  room.owner.provider.destroy();
  await room.close(room.editor);
  await stored;
  assert.deepEqual(room.attempts.map(({ actor, stored }) => [actor, stored]), [['session=editor', true]]);
  const returning = await room.connect('owner', 'shared');
  assert.equal(returning.text.toString(), room.nextText);
  assert.deepEqual(room.loads, ['shared', 'shared']);
});

test('closes the affected peer on an unavailable inbound history check so its next sync recovers the edit', options, async (t) => {
  const room = await workingRoomFixture(t, () => null, 800);
  const original = room.editor.provider.ws;
  const closed = once(original, 'close', { signal: t.signal });
  const stored = room.attempt();
  const pendingText = room.nextText + '\nInput during failed history read';
  room.failHistoryAfter(0);
  room.editor.text.insert(room.editor.text.length, '\nInput during failed history read');
  assert.equal((await closed)[0], 1006);
  assert.equal(room.owner.text.toString(), room.nextText);
  await whenText(room.owner.text, pendingText);
  assert.notEqual(room.editor.provider.ws, original);
  await stored;
  assert.equal(room.attempts.at(-1).stored, true);
});

test('a working draft survives the last close and a temporary SQLite write failure', options, async (t) => {
  const room = await workingRoomFixture(t, (index) => index === 0 && sqliteFailure(517), 200);
  const failed = room.attempt();
  await room.close(room.editor, room.owner);
  assert.equal(room.attempts.length, 0);
  await failed;
  assert.equal(room.attempts[0].stored, false);
  assert.equal(await room.refused('separate', 'owner'), 503, 'The dirty room counts toward the admission limit.');
  const retry = room.attempt();
  const returning = await room.connect('owner', 'shared');
  assert.equal(returning.text.toString(), room.nextText);
  assert.deepEqual(room.loads, ['shared']);
  await room.close(returning);
  await retry;
  const cold = await room.connect('owner', 'shared');
  assert.equal(cold.text.toString(), room.nextText);
  assert.deepEqual(room.loads, ['shared', 'shared']);
  assert.deepEqual(room.attempts.map(({ actor, stored }) => [actor, stored]), [['session=editor', false], ['session=editor', true]]);
  assert.deepEqual(room.attempts.map(({ options }) => options), [{ deferOnBusy: true }, { deferOnBusy: true }]);
});

test('a blocked working write remains recoverable without retrying under another member', options, async (t) => {
  const room = await workingRoomFixture(t, (index) => index === 0 && new Error('Synthetic unknown storage error'), 30);
  await room.attempt();
  await room.close(room.editor, room.owner);
  const owner = await room.connect('owner', 'shared');
  assert.equal(owner.text.toString(), room.nextText);
  await wait(100, undefined, { signal: t.signal });
  assert.equal(room.attempts.length, 1);
  const retry = room.attempt();
  const author = await room.connect('editor', 'shared');
  await retry;
  assert.equal(author.text.toString(), room.nextText);
  assert.deepEqual(room.attempts.map(({ actor, stored }) => [actor, stored]), [['session=editor', false], ['session=editor', true]]);
});

test('a writer revoked during a storage retry cannot persist or hand over the pending draft', options, async (t) => {
  const room = await workingRoomFixture(t, () => sqliteFailure(13), 160);
  const failed = room.attempt();
  await room.close(room.editor, room.owner);
  await failed;
  room.roles.delete('editor:shared');
  assert.equal(await room.refused('shared', 'editor'), 403);
  const owner = await room.connect('owner', 'shared');
  assert.equal(owner.text.toString(), 'Saved at revision 1');
  assert.deepEqual(room.loads, ['shared', 'shared']);
  await wait(350, undefined, { signal: t.signal });
  assert.equal(room.attempts.length, 1);
});

test('a scheduled working write cannot switch its named writer to an editing-link lease', options, async (t) => {
  const workingDraftMs = 120;
  const room = await workingRoomFixture(t, () => null, workingDraftMs);
  await room.close(room.editor, room.owner);
  // A request's cookies still admit a new editing scope after the named session expires.
  room.checkpointOwners.set('editor', 'L'.repeat(43));
  await wait(workingDraftMs + 30, undefined, { signal: t.signal });
  assert.equal(room.attempts.length, 0);
  const lease = await room.connect('editor', 'shared');
  assert.equal(lease.text.toString(), 'Saved at revision 1');
  assert.deepEqual(room.loads, ['shared', 'shared']);
});

test('a persistent disk-full error stops retrying without evicting the working draft', options, async (t) => {
  const room = await workingRoomFixture(t, (index) => index < 3 && sqliteFailure(13), 25);
  for (let count = 0; count < 3; count++) await room.attempt();
  await room.close(room.editor, room.owner);
  await wait(225, undefined, { signal: t.signal });
  assert.equal(room.attempts.length, 3);
  assert.ok(room.attempts.every(({ stored }) => !stored));
  assert.equal(await room.refused('separate', 'owner'), 503);
  const retry = room.attempt();
  const returning = await room.connect('editor', 'shared');
  assert.equal(returning.text.toString(), room.nextText);
  await retry;
  assert.deepEqual(room.attempts.map(({ actor, stored }) => [actor, stored]),
    [['session=editor', false], ['session=editor', false], ['session=editor', false], ['session=editor', true]]);
});

test('vacant rooms check capacity without retrying the write and cancel the probe while a peer is present', options, async (t) => {
  let elapsed = 0;
  let available = false;
  t.mock.method(performance, 'now', () => elapsed);
  const probes = new EventEmitter();
  let checks = 0;
  const shortage = Object.assign(new Error('Working draft quota is full'), {
    code: 'working-draft-limit',
    checkWorkingDraftCapacity() {
      checks++;
      probes.emit('check');
      return available;
    },
  });
  const room = await workingRoomFixture(t, () => available ? null : shortage, 80, { recheckMs: 10 });
  await room.close(room.editor, room.owner);
  while (!room.attempts.length) await room.attempt();
  for (const deadline of [30_000, 60_000]) {
    const checked = once(probes, 'check', { signal: t.signal });
    elapsed = deadline;
    await checked;
    assert.equal(room.attempts.length, 1);
    assert.equal(await room.refused('separate', 'owner'), 503);
  }

  // A different authorized peer reopening this room removes the outstanding vacancy entry.
  const visitingOwner = await room.connect('owner', 'shared');
  elapsed = 90_000;
  await wait(40, undefined, { signal: t.signal });
  assert.equal(checks, 2);
  await room.close(visitingOwner);
  available = true;
  const resumed = room.attempt();
  elapsed = 120_000;
  await resumed;
  assert.equal(checks, 3);
  assert.deepEqual(room.attempts.map(({ actor, stored }) => [actor, stored]), [
    ['session=editor', false], ['session=editor', true],
  ]);
  assert.deepEqual(room.attempts[1].options, { deferOnBusy: true, expectedAdmission: 'editor'.padEnd(43, '_') });
  assert.equal(await room.refused('shared', 'viewer'), 403);
  assert.equal((await room.connect('owner', 'separate')).provider.synced, true);
});

test('vacant room quota probes stop when the original named writer no longer has access', options, async (t) => {
  let elapsed = 0;
  let checks = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const shortage = Object.assign(new Error('Working draft quota is full'), {
    code: 'working-draft-limit',
    checkWorkingDraftCapacity() { checks++; return true; },
  });
  const room = await workingRoomFixture(t, () => shortage, 70, { recheckMs: 10 });
  await room.close(room.editor, room.owner);
  while (!room.attempts.length) await room.attempt();
  room.checkpointOwners.set('editor', 'X'.repeat(43));
  elapsed = 30_000;
  await wait(45, undefined, { signal: t.signal });
  elapsed = 60_000;
  await wait(45, undefined, { signal: t.signal });
  assert.equal(checks, 0);
  assert.equal(room.attempts.length, 1);
  assert.equal(await room.refused('separate', 'owner'), 503);
});

test('a saved rebase invalidates the vacant draft capacity check for the prior generation', options, async (t) => {
  let elapsed = 0;
  let staleChecks = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const shortage = Object.assign(new Error('Working draft quota is full'), {
    code: 'working-draft-limit',
    checkWorkingDraftCapacity() { staleChecks++; return false; },
  });
  const room = await workingRoomFixture(t, index => index === 0 ? shortage : null, 70, { recheckMs: 10 });
  while (!room.attempts.length) await room.attempt();

  const next = new Y.Doc();
  t.after(() => next.destroy());
  Y.applyUpdate(next, Y.encodeStateAsUpdate(room.owner.doc));
  const base = Y.encodeStateVector(next);
  const text = next.getText('main.tex');
  text.insert(0, 'Accepted saved change\n');
  const head = { snapshotId: 'snapshot-2', headRevision: 2 };
  room.setHead(head);
  room.rooms.mcpWorkspaceRoom('shared').publish({
    update: Y.encodeStateAsUpdate(next, base), roomMatchesSaved: false,
  }, head);
  await whenText(room.owner.text, text.toString());
  await room.close(room.editor, room.owner);

  const retried = room.attempt();
  elapsed = 30_000;
  await retried;
  assert.equal(staleChecks, 0);
  assert.deepEqual(room.attempts.map(({ actor, stored }) => [actor, stored]), [
    ['session=editor', false], ['session=editor', true],
  ]);
  const reopened = await room.connect('owner', 'shared');
  assert.equal(reopened.text.toString(), text.toString());
  assert.deepEqual(room.loads, ['shared', 'shared', 'shared']);
});

test('vacant draft retries share a rate limit and retain a draft after a terminal refusal', options, async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const projects = ['shared', 'separate'];
  const saved = savedRoomState('Confirmed', 'Synced');
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const attempts = [];
  const stored = new Map();
  const events = new EventEmitter();
  const service = await fixture(t, {
    maxRooms: 2, workingDraftMs: 30, recheckMs: 10,
    loadRoom(projectId) {
      const draft = stored.get(projectId);
      return { update: draft?.update ?? saved, historyId: projectId, snapshotId: 's1', headRevision: 1,
        digest: digest(saved), workingDigest: draft?.digest };
    },
    workingDraft(request, projectId, _base, _observed, capture, _accepted, retry) {
      const previous = attempts.filter((attempt) => attempt.projectId === projectId).length;
      attempts.push({ projectId, actor: request.headers.cookie, retry });
      events.emit('attempt');
      if (previous < 3) throw sqliteFailure(13);
      const update = capture();
      const workingDigest = digest(update);
      stored.set(projectId, { update, digest: workingDigest });
      return workingDigest;
    },
  }, (session, projectId) => events.emit('auth', session, projectId));
  service.roles.set('editor:separate', 'editor');
  service.roles.set('owner:reserve', 'owner');
  for (const projectId of projects) {
    const editor = await service.connect('editor', projectId);
    const owner = await service.connect('owner', projectId);
    editor.text.insert(editor.text.length, ' and pending');
    await whenText(owner.text, 'Confirmed and pending');
    const peers = [editor, owner];
    const departed = peers.map(({ provider }) => once(provider.ws, 'close', { signal: t.signal }));
    for (const { provider } of peers) provider.disconnect();
    await Promise.all(departed);
  }
  while (attempts.length < 6) await once(events, 'attempt', { signal: t.signal });

  const first = once(events, 'attempt', { signal: t.signal });
  elapsed = 30_000;
  await first;
  const pending = projects.find((projectId) => !stored.has(projectId));
  assert.ok(pending);
  assert.deepEqual(attempts.at(-1).retry, { deferOnBusy: true, expectedAdmission: 'editor'.padEnd(43, '_') });
  service.roles.delete('editor:' + pending);
  elapsed += 999;
  await wait(40, undefined, { signal: t.signal });
  assert.equal(attempts.length, 7);
  const refusedRetry = once(events, 'auth', { signal: t.signal });
  elapsed++;
  assert.deepEqual(await refusedRetry, ['editor', pending]);
  assert.equal(attempts.length, 7);
  const spare = await service.connect('owner', 'reserve');
  assert.equal(spare.provider.synced, true);
  assert.equal(await service.refused(projects.find((projectId) => projectId !== pending), 'owner'), 503);
  assert.equal(stored.has(pending), false);
});

test('a writer rejoin cannot clear a failed vacant readback without verifying the draft', options, async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const room = await workingRoomFixture(t, (index) => index < 3 && sqliteFailure(5), 80, { recheckMs: 10 });
  await room.close(room.editor, room.owner);
  while (room.attempts.length < 3) await room.attempt();

  room.setMismatchedReadback(true);
  const retry = room.attempt();
  elapsed += 30_000;
  await retry;
  assert.equal(room.attempts.at(-1).stored, true);
  assert.equal(await room.refused('separate', 'owner'), 503);
  elapsed += 30_000;
  await wait(45, undefined, { signal: t.signal });
  assert.equal(room.attempts.length, 4, 'A readback mismatch should not start a background write.');
  assert.equal(room.loads.length, 2, 'A readback mismatch should not queue another proof.');

  const reconnectRetry = room.attempt();
  const writer = await room.connect('editor', 'shared');
  assert.equal(writer.text.toString(), room.nextText);
  await room.close(writer);
  await reconnectRetry;
  assert.equal(await room.refused('separate', 'owner'), 503);

  room.setMismatchedReadback(false);
  const verifiedRetry = room.attempt();
  const returning = await room.connect('editor', 'shared');
  await room.close(returning);
  await verifiedRetry;
  const reopened = await room.connect('owner', 'shared');
  assert.equal(reopened.text.toString(), room.nextText);
  assert.equal(room.loads.length, 5, 'Each retry should check durable bytes before the final cold join.');
});

test('recovers a stored draft after a busy readback without reconnecting', options, async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const room = await workingRoomFixture(t, (index) => index < 3 && sqliteFailure(5), 45, {
    initialEdit: false, recheckMs: 10,
    checkpoint: {
      describe: () => ({ revision: 1, historyId: 'history-1', checkpointOwner: 'owner'.padEnd(43, '_') }),
      save() { assert.fail('The working draft should recover without a checkpoint.'); },
    },
  });
  const ownerSocket = room.owner.provider.ws;
  const editorSocket = room.editor.provider.ws;
  const notices = new EventEmitter();
  const workingNotices = [];
  const onYjsMessage = ownerSocket.onmessage;
  ownerSocket.onmessage = (event) => {
    if (typeof event.data !== 'string') { onYjsMessage(event); return; }
    const notice = JSON.parse(event.data);
    if (notice.type === 'working-draft') workingNotices.push(notice);
    notices.emit(notice.type, notice);
  };
  const ready = once(notices, 'checkpoint-ready', { signal: t.signal });
  ownerSocket.send(Buffer.from('Strata/checkpoint-v1'));
  const [{ roomEpoch }] = await ready;
  const subscribed = once(notices, 'working-draft', { signal: t.signal });
  ownerSocket.send(Buffer.from('Strata/working-draft-v1'));
  assert.equal((await subscribed)[0].status, 'idle');

  room.edit();
  await whenText(room.owner.text, room.nextText);
  while (room.attempts.length < 3) await room.attempt();

  room.failNextDraftReadback(sqliteFailure(5));
  const retry = room.attempt();
  elapsed = 30_000;
  await retry;
  assert.equal(room.attempts.at(-1).stored, true);
  assert.deepEqual(room.loads, ['shared', 'shared']);
  await wait(45, undefined, { signal: t.signal });
  assert.equal(workingNotices.at(-1).status, 'unavailable');

  elapsed = 60_000;
  for (let polls = 0; polls < 50 && workingNotices.at(-1).status !== 'stored'; polls++) {
    await wait(10, undefined, { signal: t.signal });
  }
  const digest = createHash('sha256').update(Y.encodeStateAsUpdate(room.owner.doc)).digest('hex');
  assert.deepEqual(workingNotices.at(-1), { type: 'working-draft', version: 1, roomEpoch, baseRevision: 1, status: 'stored', digest });
  assert.equal(room.attempts.length, 4, 'Checking a committed digest should not write the draft again.');
  assert.deepEqual(room.loads, ['shared', 'shared', 'shared']);
  assert.equal(room.owner.provider.ws, ownerSocket);
  assert.equal(room.editor.provider.ws, editorSocket);
  assert.equal(ownerSocket.readyState, WebSocket.OPEN);
  assert.equal(editorSocket.readyState, WebSocket.OPEN);

  await room.close(room.editor, room.owner);
  assert.equal(room.rooms.roomIsFull('separate', { includeResidentLimit: true }), false);
  const reopened = await room.connect('owner', 'shared');
  assert.equal(reopened.text.toString(), room.nextText);
});

test('releases a vacant room after verifying a committed draft whose writer was revoked', options, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'latex-committed-room-'));
  const path = join(directory, 'draft.sqlite');
  const disk = new DatabaseSync(path);
  const blocker = new DatabaseSync(path);
  disk.exec('PRAGMA busy_timeout = 0; CREATE TABLE drafts (id TEXT PRIMARY KEY, payload BLOB NOT NULL, digest TEXT NOT NULL)');
  const read = disk.prepare('SELECT payload, digest FROM drafts WHERE id = ?');
  const write = disk.prepare(`INSERT INTO drafts VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE
    SET payload = excluded.payload, digest = excluded.digest`);
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const saved = savedRoomState('Saved at revision 1', 'Synced');
  const head = { snapshotId: 'snapshot-1', headRevision: 1, digest: sha(saved) };
  const events = new EventEmitter();
  const attempts = [];
  const readbacks = [];
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const service = await fixture(t, {
    maxRooms: 1, workingDraftMs: 25, recheckMs: 10,
    historyIsCurrent: (id, historyId) => id === historyId,
    loadRoom(id) {
      try {
        const row = read.get(id);
        if (id === 'shared') readbacks.push('read');
        return { ...head, historyId: id, update: row?.payload ?? saved, workingDigest: row?.digest };
      } catch (error) {
        readbacks.push(error.errcode);
        events.emit('read-busy', error.errcode);
        throw error;
      } finally {
        if (elapsed === 60_000 && id === 'shared') events.emit('checked');
      }
    },
    workingDraft(request, id, _head, _digest, capture) {
      assert.equal(request.headers.cookie, 'session=editor');
      const payload = capture();
      const digest = sha(payload);
      try { write.run(id, payload, digest); }
      catch (error) {
        attempts.push(error.errcode);
        events.emit('attempt');
        throw error;
      }
      attempts.push('committed');
      events.emit('attempt');
      // The first write succeeded. A separate connection blocks only its initial readback.
      if (attempts.length === 4) blocker.exec('BEGIN EXCLUSIVE');
      return digest;
    },
  }, (session, projectId) => {
    if (elapsed === 60_000 && session === 'editor' && projectId === 'shared') events.emit('checked');
  });
  t.after(async () => {
    blocker.close();
    disk.close();
    await rm(directory, { recursive: true, force: true });
  });

  const owner = await service.connect('owner', 'shared');
  const editor = await service.connect('editor', 'shared');
  const draft = 'Saved at revision 1 and the pending edit';
  blocker.exec('BEGIN EXCLUSIVE');
  editor.text.insert(editor.text.length, ' and the pending edit');
  await whenText(owner.text, draft);
  const closed = [editor, owner].map(({ provider }) => once(provider.ws, 'close', { signal: t.signal }));
  editor.provider.disconnect();
  owner.provider.disconnect();
  await Promise.all(closed);
  while (attempts.length < 3) await once(events, 'attempt', { signal: t.signal });
  assert.deepEqual(attempts, [5, 5, 5]);
  blocker.exec('ROLLBACK');

  const blockedRead = once(events, 'read-busy', { signal: t.signal });
  elapsed = 30_000;
  assert.deepEqual(await blockedRead, [5]);
  blocker.exec('ROLLBACK');
  const observer = new DatabaseSync(path, { readOnly: true });
  let committed;
  try { committed = observer.prepare('SELECT payload, digest FROM drafts WHERE id = ?').get('shared'); }
  finally { observer.close(); }
  assert.equal(sha(committed.payload), committed.digest);
  assert.deepEqual(attempts, [5, 5, 5, 'committed']);
  assert.equal(await service.refused('separate', 'owner'), 503);

  service.roles.delete('editor:shared');
  assert.equal(await service.refused('shared', 'editor'), 403);
  const checked = once(events, 'checked', { signal: t.signal });
  elapsed = 60_000;
  await checked;
  assert.equal(service.rooms.roomIsFull('separate', { includeResidentLimit: true }), false,
    'Read-only verification of the committed draft should release its vacant room slot');
  assert.deepEqual(attempts, [5, 5, 5, 'committed']);
  assert.deepEqual(readbacks, ['read', 5, 'read']);

  const other = await service.connect('owner', 'separate');
  const otherClosed = once(other.provider.ws, 'close', { signal: t.signal });
  other.provider.disconnect();
  await otherClosed;
  const reopened = await service.connect('owner', 'shared');
  assert.equal(reopened.text.toString(), draft);
  assert.equal(sha(Y.encodeStateAsUpdate(reopened.doc)), committed.digest);
});

test('controlled shutdown gives a blocked working draft one final authorized attempt', options, async (t) => {
  const room = await workingRoomFixture(t, (index) => index === 0 && new Error('Temporary storage failure'), 30);
  await room.attempt();
  await room.close(room.editor, room.owner);
  assert.equal(room.attempts.length, 1);
  room.rooms.close();
  assert.deepEqual(room.attempts.map(({ actor, stored }) => [actor, stored]), [['session=editor', false], ['session=editor', true]]);
  assert.deepEqual(room.attempts.map(({ options }) => options), [{ deferOnBusy: true }, { deferOnBusy: false }]);
});

test('stages a compound illustrated edit before peers receive it and keeps the previous working draft after a refusal', options, async (t) => {
  const original = savedRoomState('Confirmed source', null);
  const firstFigure = { kind: 'private-asset-v1', assetId: 'cbd33cab-32d7-42a9-a113-10bb6dd29ece', sha256: 'a'.repeat(64), bytes: 64 };
  const replacement = { kind: 'private-asset-v1', assetId: '595bff83-aef2-4542-9555-baae16a22826', sha256: 'b'.repeat(64), bytes: 128 };
  const proposals = [];
  const storage = new EventEmitter();
  let available = true;
  const service = await fixture(t, {
    workingDraftMs: 150,
    loadRoom: () => ({ update: original, headRevision: 1, snapshotId: 'initial' }),
    validateProjectUpdate(request, projectId, doc) {
      proposals.push({ request: request.headers.cookie, projectId, doc, text: doc.getText('main.tex').toString(),
        figure: doc.getMap('files').get('figures/reference.png'), payload: Y.encodeStateAsUpdate(doc) });
      return available;
    },
    workingDraft(request, projectId, base, _digest, capture) {
      storage.emit('stored', { request: request.headers.cookie, projectId, base, update: capture() });
      return 'a'.repeat(64);
    },
  });
  const editor = await service.connect('editor', 'shared');
  const owner = await service.connect('owner', 'shared');
  assert.deepEqual(proposals, [], 'Sync requests and empty replies do not need prospective validation.');

  const illustrated = whenText(owner.text, 'Confirmed source\nFirst illustration');
  const persisted = once(storage, 'stored', { signal: t.signal });
  editor.doc.transact(() => {
    editor.doc.getMap('files').set('figures/reference.png', firstFigure);
    editor.text.insert(editor.text.length, '\nFirst illustration');
  });
  await illustrated;
  assert.deepEqual(owner.doc.getMap('files').get('figures/reference.png'), firstFigure);

  const refusal = once(editor.provider.ws, 'close', { signal: t.signal });
  available = false;
  editor.doc.transact(() => {
    editor.doc.getMap('files').set('figures/reference.png', replacement);
    editor.text.insert(editor.text.length, '\nReplacement illustration');
  });
  const [code, reason] = await refusal;
  editor.provider.disconnect();
  assert.equal(code, 4409);
  assert.equal(reason.toString(), 'project-update-unavailable');
  assert.equal(editor.text.toString(), 'Confirmed source\nFirst illustration\nReplacement illustration');
  assert.deepEqual(editor.doc.getMap('files').get('figures/reference.png'), replacement);
  assert.deepEqual(proposals.map(({ request, projectId, text, figure }) => ({ request, projectId, text, figure })), [
    { request: 'session=editor', projectId: 'shared', text: 'Confirmed source\nFirst illustration', figure: firstFigure },
    { request: 'session=editor', projectId: 'shared', text: 'Confirmed source\nFirst illustration\nReplacement illustration', figure: replacement },
  ]);
  assert.ok(proposals.every(({ doc }) => doc.isDestroyed));
  assert.equal(owner.provider.wsconnected, true);
  assert.equal(owner.text.toString(), 'Confirmed source\nFirst illustration');
  assert.deepEqual(owner.doc.getMap('files').get('figures/reference.png'), firstFigure);
  const [{ request, projectId, base, update }] = await persisted;
  assert.deepEqual({ request, projectId, base }, { request: 'session=editor', projectId: 'shared', base: { headRevision: 1, snapshotId: 'initial' } });
  assert.deepEqual(update, proposals[0].payload);
  const stored = new Y.Doc();
  t.after(() => stored.destroy());
  Y.applyUpdate(stored, update);
  assert.equal(stored.getText('main.tex').toString(), 'Confirmed source\nFirst illustration');
  assert.deepEqual(stored.getMap('files').get('figures/reference.png'), firstFigure);
});

test('reconnects and admits the original edit after a temporary room validation failure', options, async (t) => {
  let attempts = 0;
  const service = await fixture(t, {
    loadRoom: () => savedRoomState('Confirmed source', null),
    validateProjectUpdate() {
      if (++attempts === 1) throw sqliteFailure(517);
      return true;
    },
  });
  const editor = await service.connect('editor', 'shared');
  const owner = await service.connect('owner', 'shared');
  const socket = editor.provider.ws;
  const interrupted = once(socket, 'close', { signal: t.signal });
  editor.text.insert(editor.text.length, '\nRecoverable edit');
  const [code, reason] = await interrupted;
  assert.equal(code, 1013);
  assert.equal(reason.toString(), 'project-update-retry');
  assert.equal(owner.text.toString(), 'Confirmed source');
  await whenText(owner.text, 'Confirmed source\nRecoverable edit');
  assert.notEqual(editor.provider.ws, socket);
  assert.equal(attempts, 2);
});

test('checks the whole prospective document against the room frame limit before calling the account validator', options, async (t) => {
  const original = 'A'.repeat(170);
  let validations = 0;
  const service = await fixture(t, {
    maxMessageBytes: 256,
    loadRoom: () => savedRoomState(original, null),
    validateProjectUpdate() { validations++; return true; },
  });
  const editor = await service.connect('editor', 'shared');
  const owner = await service.connect('owner', 'shared');
  const refused = once(editor.provider.ws, 'close', { signal: t.signal });
  editor.text.insert(editor.text.length, 'B'.repeat(92));
  const [code] = await refused;
  editor.provider.disconnect();
  assert.equal(code, 4409);
  assert.equal(validations, 0);
  assert.equal(owner.provider.wsconnected, true);
  assert.equal(owner.text.toString(), original);
});

test('advertises private asset support only for eligible verified members with a configured update gate', options, async (t) => {
  const callbacks = {
    workingDraft: () => 'a'.repeat(64),
    presenceMember: (request) => request.headers.cookie === 'session=owner' ? { id: 'named-owner', role: 'owner' } : null,
    checkpoint: {
      describe: (request) => ({ revision: 1, checkpointOwner: request.headers.cookie.slice(8).padEnd(43, '_'), privateAssets: true }),
      save() { assert.fail('Checkpoint discovery should not save a version.'); },
    },
  };
  const stagedProjects = [];
  const enabled = await fixture(t, { ...callbacks, shouldValidateProjectUpdate: projectId => projectId === 'shared',
    validateProjectUpdate(_request, projectId) { stagedProjects.push(projectId); return true; } });
  const disabled = await fixture(t, callbacks);

  async function checkpointFor(service, session, projectId = 'shared') {
    const socket = new WebSocket(`ws://127.0.0.1:${service.server.address().port}/api/latex/rooms/${projectId}`, {
      origin: siteOrigin, headers: { Cookie: `session=${session}` },
    });
    t.after(() => socket.terminate());
    const frames = new EventEmitter();
    socket.on('message', (data, binary) => { if (!binary) frames.emit('control', JSON.parse(data.toString())); });
    await once(socket, 'open', { signal: t.signal });
    const reply = once(frames, 'control', { signal: t.signal });
    socket.send(Buffer.from('Strata/checkpoint-v1'));
    const [check] = await reply;
    assert.equal(check.type, 'checkpoint-ready');
    return check;
  }

  assert.equal((await checkpointFor(enabled, 'owner')).privateAssets, true);
  assert.equal((await checkpointFor(enabled, 'editor')).privateAssets, undefined);
  assert.equal((await checkpointFor(disabled, 'owner')).privateAssets, undefined);
  assert.equal((await checkpointFor(enabled, 'owner', 'separate')).privateAssets, undefined);
  const writer = await enabled.connect('owner', 'separate');
  const observer = await enabled.connect('owner', 'separate');
  writer.text.insert(0, 'An ordinary project edit');
  await whenText(observer.text, 'An ordinary project edit');
  assert.deepEqual(stagedProjects, []);
});

test('writes canonical standard Yjs frames for a large sync reply and live edit', options, async (t) => {
  const committed = savedRoomState('% Shared manuscript data\n'.repeat(10_000), 'Cold room');
  const service = await fixture(t, { loadRoom: () => committed });
  const owner = await service.connect('owner', 'shared');
  const reader = new WebSocket(`ws://127.0.0.1:${service.server.address().port}/api/latex/rooms/shared`, {
    origin: siteOrigin, headers: { Cookie: 'session=editor' },
  });
  t.after(() => reader.terminate());
  const first = once(reader, 'message', { signal: t.signal });
  await once(reader, 'open', { signal: t.signal });
  await first;
  const empty = new Y.Doc();
  t.after(() => empty.destroy());
  function frame(write) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    write(encoder);
    return Buffer.from(encoding.toUint8Array(encoder));
  }
  const reply = once(reader, 'message', { signal: t.signal });
  reader.send(frame((encoder) => sync.writeSyncStep1(encoder, empty)));
  assert.deepEqual(await reply, [frame((encoder) => sync.writeSyncStep2(encoder, owner.doc, Y.encodeStateVector(empty))), true]);

  const live = once(reader, 'message', { signal: t.signal });
  let operation;
  owner.doc.once('update', (update) => { operation = update; });
  owner.text.insert(0, '% Revised appendix — τα δεδομένα\n');
  assert.deepEqual(await live, [frame((encoder) => sync.writeUpdate(encoder, operation)), true]);
});

test('read, decode and size failures refuse the upgrade and leave room capacity available for retry', options, async (t) => {
  const oversized = savedRoomState('a'.repeat(512), 'Large saved draft');
  const committed = savedRoomState('Recovered draft', 'Saved review');
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const source = doc.getText('source');
  source.insert(0, 'Earlier state');
  const vector = Y.encodeStateVector(doc);
  source.insert(source.length, ' Later edit');
  const head = { snapshotId: 'stored-head', headRevision: 1 };
  const incomplete = { ...head, update: Y.encodeStateAsUpdate(doc, vector) };
  const invalid = [new Uint8Array(), oversized, { ...head, update: null }, incomplete];
  let loads = 0;
  const service = await fixture(t, {
    maxRooms: 1,
    maxMessageBytes: 256,
    loadRoom(projectId) {
      if (projectId === 'separate') return null;
      loads += 1;
      if (loads === 1) throw new Error('Fixture storage read interruption');
      return invalid[loads - 2] ?? committed;
    },
  });
  for (let attempt = 0; attempt < invalid.length + 1; attempt += 1) {
    assert.equal(await service.refused('shared', 'owner'), 503);
  }
  const separate = await service.connect('owner', 'separate');
  assert.equal(await service.refused('shared', 'owner'), 503);
  assert.equal(loads, invalid.length + 1);
  const closed = once(separate.provider.ws, 'close', { signal: t.signal });
  separate.provider.disconnect();
  await closed;

  const retried = await service.connect('owner', 'shared');
  assert.equal(retried.text.toString(), 'Recovered draft');
  assert.equal(retried.doc.getMap('comments').get('review'), 'Saved review');
  assert.equal(loads, invalid.length + 2);
});

test('revocation gates both directions before the idle recheck', options, async (t) => {
  const service = await fixture(t, { recheckMs: 60_000 });
  const owner = await service.connect('owner', 'shared');
  const writer = await service.connect('editor', 'shared');
  owner.text.insert(0, 'Initial draft');
  await whenText(writer.text, 'Initial draft');

  const writerClosed = once(writer.provider.ws, 'close', { signal: t.signal });
  service.roles.set('editor:shared', 'viewer');
  writer.text.insert(writer.text.length, '\nLocal edit after permission changed');
  await writerClosed;
  writer.provider.disconnect();

  service.roles.set('editor:shared', 'editor');
  const reader = await service.connect('editor', 'shared');
  assert.equal(reader.text.toString(), 'Initial draft');
  const readerClosed = once(reader.provider.ws, 'close', { signal: t.signal });
  service.roles.delete('editor:shared');
  owner.text.insert(owner.text.length, '\nOwner revision');
  await readerClosed;
  reader.provider.disconnect();
  assert.equal(reader.text.toString(), 'Initial draft');
  assert.equal(owner.text.toString(), 'Initial draft\nOwner revision');
});

test('an idle connection loses access and the empty room is discarded before rejoining', options, async (t) => {
  const service = await fixture(t);
  const owner = await service.connect('owner', 'shared');
  const editor = await service.connect('editor', 'shared');
  owner.text.insert(0, 'Temporary manuscript');
  await whenText(editor.text, 'Temporary manuscript');
  const sockets = [owner, editor].map(({ provider }) => once(provider.ws, 'close', { signal: t.signal }));
  service.roles.delete('owner:shared');
  service.roles.delete('editor:shared');
  await Promise.all(sockets);
  owner.provider.disconnect();
  editor.provider.disconnect();
  service.roles.set('owner:shared', 'owner');
  const next = await service.connect('owner', 'shared');
  assert.equal(next.text.toString(), '');
});

test('keeps a healthy idle room at capacity until its last peer leaves', options, async (t) => {
  const loaded = [];
  const committed = {
    shared: savedRoomState('The first manuscript.', 'First review'),
    separate: savedRoomState('A separate manuscript.', 'Second review'),
  };
  const idleRechecks = Promise.withResolvers();
  let observeIdle = false;
  let checks = 0;
  const service = await fixture(t, {
    maxRooms: 1,
    recheckMs: 25,
    loadRoom(projectId) {
      loaded.push(projectId);
      return committed[projectId];
    },
  }, (session, projectId) => {
    // Startup can leave a sync reply and one presence message in flight.
    if (observeIdle && session === 'owner' && projectId === 'shared' && ++checks === 3) idleRechecks.resolve();
  });
  service.roles.set('editor:separate', 'editor');
  const upgrade = once(service.server, 'upgrade', { signal: t.signal });
  const owner = await service.connect('owner', 'shared');
  const [, socket] = await upgrade;
  assert.equal(owner.text.toString(), 'The first manuscript.');
  observeIdle = true;
  await idleRechecks.promise;
  assert.equal(owner.provider.synced, true);

  assert.equal(await service.refused('separate', 'editor'), 503);
  assert.deepEqual(loaded, ['shared']);
  const released = once(socket, 'close', { signal: t.signal });
  owner.provider.disconnect();
  await released;

  const editor = await service.connect('editor', 'separate');
  assert.equal(editor.text.toString(), 'A separate manuscript.');
  assert.deepEqual(loaded, ['shared', 'separate']);
});

test('room refusal reports count repeated causes without logging individual requests', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  const report = roomUnavailableReporter(record => events.push(record));
  for (let i = 0; i < 100; i++) report('member-limit');
  report('resident-limit');
  t.mock.timers.tick(59_999);
  assert.deepEqual(events, [
    { event: 'latex-room-unavailable', reason: 'member-limit', count: 1 },
    { event: 'latex-room-unavailable', reason: 'resident-limit', count: 1 },
  ]);
  t.mock.timers.tick(1);
  assert.deepEqual(events.slice(2), [{ event: 'latex-room-unavailable', reason: 'member-limit', count: 99 }]);
  report('resident-limit');
  assert.equal(events.length, 4);
});

test('restore failures report only a category and never the error or manuscript', options, async (t) => {
  const service = await fixture(t, { loadRoom() { throw new Error('confidential'); } });
  const causes = [];
  service.server.on('roomUnavailable', (...args) => causes.push(args));
  assert.equal(await service.refused('shared', 'unknown'), 403);
  assert.equal(await service.refused('shared', 'owner'), 503);
  assert.deepEqual(causes, [['restore']]);
});

test('room capacity, peer capacity and the inbound message limit reject excess work', options, async (t) => {
  const service = await fixture(t, { maxRooms: 1, maxClientsPerRoom: 1, maxMessageBytes: 256 });
  const causes = [];
  service.server.on('roomUnavailable', reason => causes.push(reason));
  const owner = await service.connect('owner', 'shared');
  assert.equal(await service.refused('shared', 'editor'), 503);
  assert.equal(await service.refused('separate', 'owner'), 503);
  assert.equal(service.rooms.roomIsFull('shared'), true);
  assert.equal(service.rooms.roomIsFull('separate'), false);
  assert.equal(service.rooms.roomIsFull('separate', { includeResidentLimit: true }), true);
  assert.deepEqual(causes, ['member-limit', 'resident-limit']);
  const closed = once(owner.provider.ws, 'close', { signal: t.signal });
  owner.text.insert(0, 'a'.repeat(512));
  await closed;
  owner.provider.disconnect();
  const next = await service.connect('owner', 'separate');
  assert.equal(next.text.toString(), '');
});

test('the default room pool grows past eight projects without giving one project extra seats', options, async (t) => {
  const service = await fixture(t, { maxClientsPerRoom: 1 });
  const address = 'ws://127.0.0.1:' + service.server.address().port + '/api/latex/rooms/';
  for (let i = 0; i < 25; i++) {
    const name = 'paper-' + i;
    service.roles.set('owner:' + name, 'owner');
    assert.equal(service.rooms.roomIsFull(name, { includeResidentLimit: true }), false, name);
    const socket = new WebSocket(address + name, { origin: siteOrigin, headers: { Cookie: 'session=owner' } });
    await once(socket, 'message', { signal: t.signal });
  }
  assert.equal(await service.refused('paper-0', 'owner'), 503);
});

test('memory pressure waits before reading another manuscript and preserves peers and edits in the active room', options, async (t) => {
  const loaded = [];
  const service = await fixture(t, { loadRoom(id) { loaded.push(id); return null; } });
  const causes = [];
  service.server.on('roomUnavailable', reason => causes.push(reason));
  const source = await service.connect('owner', 'shared');
  source.text.insert(0, 'Keep this sentence.');
  const memory = t.mock.method(process, 'availableMemory', () => 1024);
  assert.equal(service.rooms.roomIsFull('separate', { includeResidentLimit: true }), true);
  assert.equal(await service.refused('separate', 'owner'), 503);
  assert.deepEqual(causes, ['memory-reserve']);
  assert.deepEqual(loaded, ['shared']);
  assert.equal(service.rooms.roomIsFull('shared', { includeResidentLimit: true }), false);
  const editor = await service.connect('editor', 'shared');
  await whenText(editor.text, 'Keep this sentence.');
  editor.text.insert(editor.text.length, ' And this.');
  await whenText(source.text, 'Keep this sentence. And this.');
  memory.mock.restore();
  assert.equal(service.rooms.roomIsFull('separate', { includeResidentLimit: true }), false);
  const next = await service.connect('owner', 'separate');
  assert.deepEqual(loaded, ['shared', 'separate']);
  assert.equal(next.text.toString(), '');
});

test('large room limits spread checks without skipping seats or delaying revocation', options, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const checked = [];
  const service = await fixture(t, { maxRooms: 400, recheckMs: 1000 },
    (session, project) => checked.push(session + ':' + project));
  const address = `ws://127.0.0.1:${service.server.address().port}/api/latex/rooms/`;
  const admitted = [];
  async function join(session, project) {
    const key = session + ':' + project;
    service.roles.set(key, 'editor');
    const socket = new WebSocket(address + project, { origin: siteOrigin, headers: { Cookie: 'session=' + session } });
    await once(socket, 'message', { signal: t.signal });
    admitted.push(key);
    return socket;
  }
  for (let i = 0; i < 51; i++) await join('owner', 'project-' + i);
  const editor = await join('editor', 'project-49');
  const expired = once(editor, 'close', { signal: t.signal });
  service.roles.delete('editor:project-49');
  checked.length = 0;
  t.mock.timers.tick(20);
  assert.deepEqual(checked, ['owner:project-0', 'owner:project-50']);
  t.mock.timers.tick(980);
  assert.deepEqual(checked.slice().sort(), admitted.sort());
  await expired;
  checked.length = 0;
  t.mock.timers.tick(1000);
  assert.deepEqual(checked.sort(), admitted.filter(key => key !== 'editor:project-49'));
});

test('periodic room checks are spread across one configured cycle and explicit revocation stays immediate', options, async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const checked = [];
  const service = await fixture(t, { maxRooms: 32, recheckMs: 400 }, (_session, project) => checked.push(project));
  const address = `ws://127.0.0.1:${service.server.address().port}/api/latex/rooms/`;
  async function connect(project) {
    service.roles.set(`owner:${project}`, 'owner');
    const socket = new WebSocket(address + project, { origin: siteOrigin, headers: { Cookie: 'session=owner' } });
    await once(socket, 'message', { signal: t.signal });
    return socket;
  }

  const first = await connect('first');
  const second = await connect('second');
  await connect('third');
  await connect('fourth');
  await connect('fifth');
  checked.length = 0;
  for (const expected of [['first', 'fifth'], ['second'], ['third'], ['fourth']]) {
    t.mock.timers.tick(100);
    assert.deepEqual(checked.splice(0), expected);
  }

  const kicked = once(first, 'close', { signal: t.signal });
  service.roles.delete('owner:first');
  assert.equal(service.rooms.recheckAccess('first'), true);
  assert.deepEqual(checked.splice(0), ['first']);
  await kicked;

  const secondClosed = once(second, 'close', { signal: t.signal });
  second.close();
  await secondClosed;
  const replacement = await connect('replacement');
  checked.length = 0;
  t.mock.timers.tick(100);
  assert.deepEqual(checked.splice(0), ['fifth']);
  const expired = once(replacement, 'close', { signal: t.signal });
  service.roles.delete('owner:replacement');
  t.mock.timers.tick(100);
  assert.deepEqual(checked.splice(0), ['replacement']);
  await expired;
});

test('room admission status omits a superseded room and does not retire its peers', options, async (t) => {
  let historyCurrent = true;
  const service = await fixture(t, { maxClientsPerRoom: 1, recheckMs: 20_000,
    loadRoom: () => ({ update: null, historyId: 'room-status-history' }),
    historyIsCurrent: (_projectId, historyId) => historyId === 'room-status-history' && historyCurrent,
  });
  const owner = await service.connect('owner', 'shared');
  assert.equal(service.rooms.roomIsFull('shared'), true);
  historyCurrent = false;
  assert.equal(service.rooms.roomIsFull('shared'), false);
  assert.equal(owner.provider.ws.readyState, WebSocket.OPEN);
});

test('refuses cumulative room growth before relaying it and leaves the admitted draft available for new peers', options, async (t) => {
  const service = await fixture(t, { maxMessageBytes: 256 });
  const owner = await service.connect('owner', 'shared');
  const peer = await service.connect('editor', 'shared');
  const opening = 'a'.repeat(160);
  const ending = 'b'.repeat(160);
  owner.text.insert(0, opening);
  await whenText(peer.text, opening);
  const overflow = once(owner.provider.ws, 'close', { signal: t.signal });
  owner.text.insert(owner.text.length, ending);
  const [code, reason] = await overflow;
  owner.provider.disconnect();
  assert.equal(code, 4409);
  assert.equal(reason.toString(), 'frame-too-large');
  assert.equal(owner.text.toString(), opening + ending);
  assert.equal(peer.text.toString(), opening);
  assert.equal(peer.provider.wsconnected, true);

  const join = await service.connect('editor', 'shared');
  assert.equal(join.text.toString(), opening);
  peer.text.insert(peer.text.length, ' Revised');
  await whenText(join.text, opening + ' Revised');

  const closed = [peer, join].map(({ provider }) => once(provider.ws, 'close', { signal: t.signal }));
  service.rooms.close();
  service.rooms.close();
  await Promise.all(closed);
  assert.equal(service.server.listenerCount('upgrade'), 0);
});

test('ordinary rooms preserve bounded changes with an outstanding dependency until an editor supplies it', options, async (t) => {
  const service = await fixture(t, { maxMessageBytes: 256 });
  const owner = await service.connect('owner', 'shared');
  const editor = await service.connect('editor', 'shared');
  owner.text.insert(0, 'A');
  await whenText(editor.text, 'A');
  const replica = new Y.Doc();
  t.after(() => replica.destroy());
  Y.applyUpdate(replica, Y.encodeStateAsUpdate(owner.doc));
  const text = replica.getText('main.tex');
  const starting = Y.encodeStateVector(replica);
  text.insert(1, 'B');
  const needed = Y.encodeStateAsUpdate(replica, starting);
  const next = Y.encodeStateVector(replica);
  text.insert(2, 'C');
  const later = Y.encodeStateAsUpdate(replica, next);
  function send(update) {
    const frame = encoding.createEncoder();
    encoding.writeVarUint(frame, 0);
    sync.writeUpdate(frame, update);
    owner.provider.ws.send(encoding.toUint8Array(frame));
  }

  send(later);
  send(needed);
  await whenText(editor.text, 'ABC');
  const joining = await service.connect('editor', 'shared');
  assert.equal(joining.text.toString(), 'ABC');
});

test('a quota pause closes named room peers and preserves the original accepted write through storage retry', options, async (t) => {
  const cutoff = 200;
  let time = cutoff - 1;
  const saved = savedRoomState('Confirmed source', 'Synced');
  const events = new EventEmitter();
  const attempts = [];
  let stored;
  const service = await fixture(t, {
    recheckMs: 60_000, workingDraftMs: 80,
    quotaRoomAccess(projectId) { return projectId === 'shared' ? (time < cutoff ? time : false) : true; },
    loadRoom(projectId) {
      return projectId === 'shared' ? { update: saved, snapshotId: 'snapshot-1', headRevision: 1, historyId: 'history-1' } : null;
    },
    workingDraft(request, projectId, base, previousDigest, capture, acceptedRoomWriteAt) {
      attempts.push({ actor: request.headers.cookie, projectId, base, previousDigest, acceptedRoomWriteAt });
      if (attempts.length === 1) throw sqliteFailure(5);
      stored = capture();
      events.emit('stored');
      return 'b'.repeat(64);
    },
  });
  const editor = await service.connect('editor', 'shared');
  const owner = await service.connect('owner', 'shared');
  editor.text.insert(editor.text.length, '\nAccepted draft');
  await whenText(owner.text, 'Confirmed source\nAccepted draft');
  const first = owner.provider.ws;
  const second = editor.provider.ws;
  const closed = [once(first, 'close', { signal: t.signal }), once(second, 'close', { signal: t.signal })];
  const durable = once(events, 'stored', { signal: t.signal });
  time = cutoff;
  editor.text.insert(editor.text.length, '\nNew change after expiry');
  await closed[1];
  assert.equal(owner.text.toString(), 'Confirmed source\nAccepted draft');
  assert.equal(service.rooms.recheckAccess('shared'), true);
  await Promise.all(closed);
  owner.provider.disconnect();
  editor.provider.disconnect();
  assert.equal(await service.refused('shared', 'owner'), 403);
  await durable;
  assert.deepEqual(attempts, Array.from({ length: 2 }, () => ({ actor: 'session=editor', projectId: 'shared',
    base: { headRevision: 1, snapshotId: 'snapshot-1' }, previousDigest: undefined, acceptedRoomWriteAt: cutoff - 1 })));
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, stored);
    assert.equal(copy.getText('main.tex').toString(), 'Confirmed source\nAccepted draft');
  } finally { copy.destroy(); }
  const ordinary = await service.connect('owner', 'separate');
  assert.equal(ordinary.provider.synced, true);
});
