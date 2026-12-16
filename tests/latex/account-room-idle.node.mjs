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
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket } from 'ws';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { attachLatexAccountRooms } from '../../scripts/latex-account-rooms.mjs';
import { createAccountRoomIdleDelay, createAccountRoomMemoryPressure, hasRoomFileReserve, readAccountRoomCgroupMemory } from '../../scripts/latex-account-room-pressure.mjs';

const options = { timeout: 8_000 };
const hour = 60 * 60 * 1000;
const siteOrigin = 'https://idle-rooms.example.test';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function state(text) {
  const doc = new Y.Doc();
  try { doc.getText('main.tex').insert(0, text); return Y.encodeStateAsUpdate(doc); }
  finally { doc.destroy(); }
}

test('uses the service cgroup v2 current bytes and finite local budget', () => {
  const directory = '/sys/fs/cgroup/system.slice/fellowera.service';
  const files = new Map([
    ['/proc/self/cgroup', '0::/system.slice/fellowera.service\n'],
    [directory + '/memory.max', '1073741824\n'],
    [directory + '/memory.current', '940000000\n'],
    [directory + '/cgroup.procs', '0\n' + process.pid + '\n'],
  ]);
  const read = (path, encoding) => {
    assert.equal(encoding, 'utf8');
    assert.ok(files.has(path), path);
    return files.get(path);
  };
  const fs = path => {
    assert.equal(path, directory);
    return { type: 0x63677270 };
  };
  assert.deepEqual(readAccountRoomCgroupMemory(read, fs),
    { used: 940_000_000, limit: 1_073_741_824, group: '/system.slice/fellowera.service' });
  files.set(directory + '/cgroup.procs', String(process.pid + 1) + '\n');
  assert.equal(readAccountRoomCgroupMemory(read, fs), null);
  assert.equal(readAccountRoomCgroupMemory(read, () => ({ type: 0xef53 })), null);
  for (const limit of ['max\n', '0', '9007199254740992', '-100', 'abc']) {
    files.set(directory + '/memory.max', limit);
    assert.equal(readAccountRoomCgroupMemory(read, fs), null);
  }
  for (const membership of ['4:memory:/legacy\n', '0::/system.slice/../another.service\n', '0::/system.slice//missing\n']) {
    files.set('/proc/self/cgroup', membership);
    assert.equal(readAccountRoomCgroupMemory(read, () => assert.fail('Do not resolve an invalid or legacy cgroup')), null);
  }
});

test('a cold restore can use clean inactive disk cache only when the host and matching cgroup have room', () => {
  const MiB = 2 ** 20;
  const limit = 2048 * MiB;
  const reserve = 256 * MiB;
  const base = '/sys/fs/cgroup/';
  const files = new Map([
    ['/proc/self/cgroup', '0::/\n'],
    [base + 'memory.max', String(limit)],
    [base + 'memory.current', String(limit)],
    [base + 'cgroup.procs', process.pid + '\n'],
    ['/proc/meminfo', 'MemAvailable:   524288 kB\n'],
  ]);
  const fs = () => ({ type: 0x63677270 });
  const read = path => files.get(path);
  const check = (patch = {}) => {
    const stats = { file: 850, shmem: 128, active_file: 128, inactive_file: 594,
      file_mapped: 32, file_dirty: 48, file_writeback: 2, ...patch };
    files.set(base + 'memory.stat', Object.entries(stats)
      .filter(([, n]) => n !== null).map(([name, n]) => name + ' ' + n * MiB).join('\n'));
    return hasRoomFileReserve(limit, reserve, read, fs);
  };
  assert.equal(check(), true);
  for (const patch of [{ shmem: 129 }, { active_file: 129 }, { inactive_file: 593 }, { file_mapped: 33 },
    { file_dirty: 49 }, { file_writeback: 3 }, { file: null }, { file_dirty: null }, { file_mapped: -1 }]) {
    assert.equal(check(patch), false, JSON.stringify(patch));
  }
  files.set(base + 'memory.current', String(limit + 1));
  assert.equal(check(), false);
  files.set(base + 'memory.current', String(limit));
  files.set('/proc/meminfo', 'MemAvailable: 524287 kB\n');
  assert.equal(check(), false);
  files.set('/proc/meminfo', 'MemAvailable: 800000 kB\n');
  assert.equal(check(), true);
  assert.equal(hasRoomFileReserve(limit / 2, reserve, read, fs), false);
  files.set('/proc/self/cgroup', '0::/pool/editor\n');
  const nested = path => path.startsWith(base + 'pool/editor/') ? read(path.replace('pool/editor/', ''))
    : path === base + 'pool/memory.max' ? 'max' : read(path);
  assert.equal(hasRoomFileReserve(limit, reserve, nested, fs), true);
  files.set(base + 'memory.current', String(limit + 1));
  const sibling = path => path === base + 'pool/editor/memory.current' ? String(limit) : nested(path);
  assert.equal(hasRoomFileReserve(limit, reserve, sibling, fs), false);
  files.set('/proc/self/cgroup', '0::/\n');
  files.set(base + 'memory.current', String(limit / 2));
  assert.equal(check(), false);
  assert.equal(hasRoomFileReserve(limit, reserve, () => { throw new Error('unavailable'); }, fs), false);
});

test('confirms sustained cgroup pressure and clears it slowly or on unavailable samples', () => {
  let time = 0;
  let reads = 0;
  let sample = { used: 850, limit: 1_000 };
  const states = [];
  const pressure = createAccountRoomMemoryPressure({ now: () => time, readMemory() {
    reads++;
    if (sample instanceof Error) throw sample;
    return sample;
  }, onState: state => states.push(state) });
  function measure(at, expected) {
    time = at;
    assert.equal(pressure(), expected, 'at ' + at);
  }
  assert.equal(pressure(), false);
  measure(9_999, false);
  assert.equal(reads, 1);
  for (let second = 10; second <= 50; second += 10) measure(second * 1_000, false);
  measure(60_000, true);
  sample = { used: 700, limit: 1_000 };
  for (let second = 70; second <= 360; second += 10) measure(second * 1_000, true);
  measure(370_000, false);
  sample = { used: 950, limit: 1_000 };
  measure(380_000, false);
  measure(440_000, false);
  for (let second = 450; second < 500; second += 10) measure(second * 1_000, false);
  measure(500_000, true);
  sample = { used: 1_000, limit: 1_100 };
  measure(510_000, false);
  for (let second = 520; second < 570; second += 10) measure(second * 1_000, false);
  measure(570_000, true);
  sample = { used: 1_000, limit: 1_100, group: '/moved' };
  measure(580_000, false);
  sample = new Error('Counter unavailable');
  measure(590_000, false);
  measure(591_000, false);
  sample = { used: 850, limit: 1_000 };
  measure(600_000, false);
  measure(590_000, false);
  assert.deepEqual(states,
    ['normal', 'pressured', 'normal', 'pressured', 'normal', 'pressured', 'normal', 'unavailable', 'normal', 'unavailable']);
});

async function fixture(t, { enabled = true, editorNamed = true, twoRooms = false, idleAfterMs } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'fellow-idle-room-'));
  const disk = new DatabaseSync(join(directory, 'state.sqlite'));
  disk.exec(`CREATE TABLE docs (id TEXT PRIMARY KEY, state BLOB NOT NULL, digest TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1, working_state BLOB, working TEXT)`);
  const seed = disk.prepare('INSERT INTO docs (id, state, digest) VALUES (?, ?, ?)');
  for (const id of ['shared', 'separate', 'third']) {
    const initial = state(`Saved ${id} manuscript`);
    seed.run(id, initial, sha(initial));
  }
  const records = disk.prepare('SELECT * FROM docs WHERE id = ?');
  const write = disk.prepare('UPDATE docs SET working_state = ?, working = ? WHERE id = ?');
  const writeRebasedProposal = disk.prepare(`UPDATE docs SET state = ?, digest = ?, revision = revision + 1,
    working_state = ?, working = ? WHERE id = ? RETURNING revision AS headRevision, digest, working AS workingDigest`);
  const replaceReadback = disk.prepare(`UPDATE docs SET state = CASE WHEN working IS NULL THEN ? ELSE state END,
    working_state = CASE WHEN working IS NULL THEN NULL ELSE ? END WHERE id = ?`);
  const snapshotId = (id, revision) => `snapshot-${id}-${revision}`;
  let now = 1;
  let pressure = false;
  let writeFailure;
  const writes = [];
  const sockets = new Set();
  const events = new EventEmitter();
  const server = createServer();
  const account = request => request.headers.cookie?.slice(8);
  const ownerMarker = request => account(request).padEnd(43, '_');
  const relay = attachLatexAccountRooms(server, {
    siteOrigin, maxRooms: twoRooms ? 2 : 1, workingDraftMs: 25, recheckMs: 10,
    ...(enabled && { idlePause: { now: () => now, idleAfterMs, projectEnabled: id => id === 'shared' || (twoRooms && id === 'separate'), underPressure() {
      if (pressure instanceof Error) throw pressure;
      return pressure;
    } } }),
    authorize(request, id) {
      if (id === 'shared' && ['owner', 'editor'].includes(account(request)) || ['separate', 'third'].includes(id) && account(request) === 'owner') {
        return { checkpointOwner: ownerMarker(request) };
      }
      return false;
    },
    loadRoom(id) {
      const row = records.get(id);
      return { update: row.working_state ?? row.state, digest: row.digest, workingDigest: row.working,
        snapshotId: snapshotId(id, row.revision), historyId: `history-${id}`, headRevision: row.revision };
    },
    historyIsCurrent: (id, history) => history === `history-${id}`,
    presenceMember: request => account(request) === 'owner' || editorNamed ? { id: account(request), role: 'editor' } : null,
    checkpoint: {
      describe(request, id, confirmed) {
        return { revision: records.get(id).revision, historyId: `history-${id}`,
          checkpointOwner: ownerMarker(request), savedDigest: confirmed?.digest };
      },
      save() { assert.fail('Idle handling must not create a saved version.'); },
    },
    workingDraft(request, id, base, _observed, capture) {
      const who = account(request);
      if (writeFailure) {
        writes.push({ who, stored: false });
        events.emit('write');
        throw writeFailure;
      }
      const { revision } = records.get(id);
      assert.equal(base.headRevision, revision);
      assert.equal(base.snapshotId, snapshotId(id, revision));
      const bytes = capture();
      const workingDigest = sha(bytes);
      write.run(bytes, workingDigest, id);
      writes.push({ who, stored: true, workingDigest });
      events.emit('write');
      return workingDigest;
    },
  });
  t.after(async () => {
    for (const { socket, doc } of sockets) { socket.terminate(); doc.destroy(); }
    relay.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    disk.close();
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: t.signal });
  const url = id => `ws://127.0.0.1:${server.address().port}/api/latex/rooms/${id}`;
  const headers = session => ({ origin: siteOrigin, headers: { Cookie: `session=${session}` } });

  function refused(id) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url(id), headers('owner'));
      socket.on('error', reject);
      socket.once('open', () => { socket.terminate(); reject(new Error('Expected a full room service')); });
      socket.once('unexpected-response', (_request, response) => { response.resume(); socket.terminate(); resolve(response.statusCode); });
    });
  }

  async function connect(session, { support = true, projectId = 'shared' } = {}) {
    const doc = new Y.Doc();
    const socket = new WebSocket(url(projectId), headers(session));
    sockets.add({ socket, doc });
    const traffic = new EventEmitter();
    const controls = [];
    const origin = Symbol('remote');
    function sendFrame(writer) {
      const frame = encoding.createEncoder();
      encoding.writeVarUint(frame, 0);
      writer(frame);
      socket.send(encoding.toUint8Array(frame));
    }
    function next(type) { return once(traffic, type, { signal: t.signal }).then(([data]) => data); }
    socket.on('message', (data, binary) => {
      if (binary) {
        const read = decoding.createDecoder(new Uint8Array(data));
        const reply = encoding.createEncoder();
        const channel = decoding.readVarUint(read);
        if (channel === 1) {
          assert.deepEqual(decoding.readVarUint8Array(read), Uint8Array.of(0));
          return;
        }
        assert.equal(channel, 0);
        encoding.writeVarUint(reply, 0);
        const type = sync.readSyncMessage(read, reply, doc, origin);
        if (encoding.length(reply) > 1) socket.send(encoding.toUint8Array(reply));
        if (type === sync.messageYjsSyncStep2) traffic.emit('synced');
      } else {
        const notice = JSON.parse(data.toString());
        controls.push(notice);
        traffic.emit(notice.type, notice);
      }
    });
    doc.on('update', (update, from) => { if (from !== origin) sendFrame(frame => sync.writeUpdate(frame, update)); });
    const synchronized = next('synced');
    await once(socket, 'open', { signal: t.signal });
    sendFrame(frame => sync.writeSyncStep1(frame, doc));
    await synchronized;
    const discovery = next('checkpoint-ready');
    socket.send(Buffer.from('Strata/checkpoint-v1'));
    const ready = await discovery;
    function command(type, offer) {
      socket.send(JSON.stringify({ type, version: 1, roomEpoch: ready.roomEpoch,
        ...(offer && { offerId: offer.offerId, generation: offer.generation }) }));
    }
    if (support && ready.idlePauseVersion === 1) command('room-idle-support');
    const working = next('working-draft');
    socket.send(Buffer.from('Strata/working-draft-v1'));
    const initialWorking = await working;
    return { socket, controls, ready, initialWorking, next, command, text: doc.getText('main.tex'),
      closeEvent: () => once(socket, 'close', { signal: t.signal }) };
  }
  return { relay, refused, connect, advance: delta => { now += delta; }, setPressure: value => { pressure = value; },
    setWriteFailure: value => { writeFailure = value; }, nextWrite: () => once(events, 'write', { signal: t.signal }),
    read: id => records.get(id), writes,
    persistRebasedProposal(id, saved, working) {
      const head = writeRebasedProposal.get(saved, sha(saved), working, sha(working), id);
      return { ...head, snapshotId: snapshotId(id, head.headRevision), workingCaughtUp: true };
    },
    replaceReadback: (id, bytes) => replaceReadback.run(bytes, bytes, id),
  };
}

async function acknowledgeBoth(owner, editor, offer) {
  const notices = Promise.all([owner.next('room-idle-paused'), editor.next('room-idle-paused')]);
  const closed = Promise.all([owner.closeEvent(), editor.closeEvent()]);
  owner.command('room-idle-ready', offer);
  editor.command('room-idle-ready', offer);
  for (const notice of await notices) assert.equal(notice.offerId, offer.offerId);
  for (const [code, reason] of await closed) {
    assert.equal(code, 4410);
    assert.equal(reason.toString(), 'room-idle-paused');
  }
}

test('four-hour idle requires all acknowledgments of the exact durable generation and releases the room slot', options, async (t) => {
  const service = await fixture(t);
  const owner = await service.connect('owner');
  const editor = await service.connect('editor');
  assert.equal(owner.ready.idlePauseVersion, 1);
  assert.equal(editor.ready.idlePauseVersion, 1);
  service.advance(4 * hour - 1);
  await wait(30, undefined, { signal: t.signal });
  assert.equal(owner.controls.some(({ type }) => type === 'room-idle-offer'), false);
  const offers = Promise.all([owner.next('room-idle-offer'), editor.next('room-idle-offer')]);
  service.advance(1);
  const [offer, peerOffer] = await offers;
  assert.deepEqual(offer, peerOffer);
  assert.equal(offer.generation, 0);
  assert.equal(offer.reason, 'idle');
  owner.command('room-idle-ready', offer);
  editor.command('room-idle-ready', { ...offer, generation: offer.generation + 1 });
  assert.equal(await service.refused('separate'), 503);
  await acknowledgeBoth(owner, editor, offer);
  const other = await service.connect('owner', { projectId: 'separate' });
  assert.equal(other.ready.idlePauseVersion, undefined);
  const otherClosed = other.closeEvent();
  other.socket.close(1000);
  await otherClosed;
  const fresh = await service.connect('owner');
  assert.notEqual(fresh.ready.roomEpoch, owner.ready.roomEpoch);
  assert.equal(fresh.ready.revision, 1);
  assert.equal(fresh.ready.savedDigest, owner.ready.savedDigest);
  assert.equal(fresh.text.toString(), owner.text.toString());
  assert.deepEqual(service.writes, []);
});

test('unmet demand offers just one idle slot and a vacancy cancels it before the final acknowledgment', options, async t => {
  const service = await fixture(t, { twoRooms: true });
  const owner = await service.connect('owner');
  const editor = await service.connect('editor');
  service.advance(100);
  const second = await service.connect('owner', { projectId: 'separate' });
  service.advance(hour);
  await wait(40, undefined, { signal: t.signal });
  assert.equal(owner.controls.some(item => item.type === 'room-idle-offer'), false);
  const offered = owner.next('room-idle-offer');
  assert.equal(service.relay.roomIsFull('third', { includeResidentLimit: true }), true);
  const offer = await offered;
  assert.equal(offer.reason, 'pressure');
  owner.command('room-idle-ready', offer);
  assert.equal(await service.refused('third'), 503);
  await wait(40, undefined, { signal: t.signal });
  assert.equal(second.controls.some(item => item.type === 'room-idle-offer'), false);
  const canceled = owner.next('room-idle-cancel');
  const closed = second.closeEvent();
  second.socket.close(1000);
  await closed;
  assert.equal((await canceled).offerId, offer.offerId);
  editor.command('room-idle-ready', offer);
  await service.connect('owner', { projectId: 'third' });
  assert.equal(owner.socket.readyState, WebSocket.OPEN);
  assert.equal(editor.socket.readyState, WebSocket.OPEN);
});

test('a blocked join never parks a recently edited room and can reuse an acknowledged idle slot', options, async t => {
  const service = await fixture(t);
  const owner = await service.connect('owner');
  const editor = await service.connect('editor');
  service.advance(hour - 1);
  assert.equal(await service.refused('separate'), 503);
  await wait(45, undefined, { signal: t.signal });
  assert.equal(owner.controls.some(item => item.type === 'room-idle-offer'), false);
  service.advance(1);
  const offered = owner.next('room-idle-offer');
  assert.equal(await service.refused('separate'), 503);
  const offer = await offered;
  assert.equal(offer.reason, 'pressure');
  await acknowledgeBoth(owner, editor, offer);
  await service.connect('owner', { projectId: 'separate' });
  assert.deepEqual(service.writes, []);
});

test('ordinary lifecycles remain for a disabled flag, a nonparticipating editor or a guest', options, async (t) => {
  for (const { enabled, guest } of [{ enabled: false, guest: false }, { enabled: true, guest: false }, { enabled: true, guest: true }]) {
    const service = await fixture(t, { enabled, editorNamed: !guest });
    const owner = await service.connect('owner');
    const editor = await service.connect('editor', { support: false });
    assert.equal(owner.ready.idlePauseVersion, enabled ? 1 : undefined);
    assert.equal(editor.ready.idlePauseVersion, enabled && !guest ? 1 : undefined);
    service.advance(5 * hour);
    await wait(30, undefined, { signal: t.signal });
    assert.equal(owner.controls.some(({ type }) => type === 'room-idle-offer'), false);
    assert.equal(await service.refused('separate'), 503);
  }
});

test('one-hour pressure offer cancels on an edit and a dirty draft parks only after an authorized durable write', options, async (t) => {
  const service = await fixture(t);
  const owner = await service.connect('owner');
  const editor = await service.connect('editor');
  service.setPressure(new Error('Pressure source unavailable'));
  service.advance(hour);
  await wait(30, undefined, { signal: t.signal });
  assert.equal(owner.controls.some(({ type }) => type === 'room-idle-offer'), false);
  const offered = owner.next('room-idle-offer');
  service.setPressure(true);
  const offer = await offered;
  assert.equal(offer.reason, 'pressure');
  owner.command('room-idle-ready', offer);
  const canceled = editor.next('room-idle-cancel');
  const failed = service.nextWrite();
  service.setWriteFailure(new Error('Temporary working draft storage failure'));
  editor.text.insert(editor.text.length, '\nLate collaborator edit');
  assert.equal((await canceled).offerId, offer.offerId);
  editor.command('room-idle-ready', offer);
  await failed;
  service.advance(5 * hour);
  await wait(30, undefined, { signal: t.signal });
  assert.equal(owner.controls.filter(({ type }) => type === 'room-idle-offer').length, 1);
  assert.equal(await service.refused('separate'), 503);

  const offeredAgain = owner.next('room-idle-offer');
  service.setWriteFailure(undefined);
  service.relay.flushPendingWorkingDrafts(request => request.headers.cookie === 'session=editor');
  const eligible = await offeredAgain;
  assert.notEqual(eligible.offerId, offer.offerId);
  assert.equal(eligible.generation, offer.generation + 1);
  assert.equal(eligible.reason, 'idle');
  await acknowledgeBoth(owner, editor, eligible);
  const fresh = await service.connect('owner');
  assert.equal(fresh.ready.revision, 1);
  assert.equal(fresh.text.toString(), 'Saved shared manuscript\nLate collaborator edit');
  assert.deepEqual(service.writes.map(({ who, stored }) => [who, stored]), [['editor', false], ['editor', true]]);
  assert.equal(fresh.initialWorking.digest, service.writes[1].workingDigest);
});

test('an opted-in room retries working capacity with peers present and pauses only after durable readback', options, async (t) => {
  let elapsed = 0;
  let hasCapacity = false;
  let probes = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const service = await fixture(t);
  service.setWriteFailure(Object.assign(new Error('The working draft storage allowance is exhausted.'), {
    code: 'working-draft-limit',
    checkWorkingDraftCapacity() { probes++; return hasCapacity; },
  }));
  const editor = await service.connect('editor');
  const failed = service.nextWrite();
  editor.text.insert(editor.text.length, '\nDraft awaiting working storage');
  await failed;

  // A peer other than the blocked writer can join without canceling the probe.
  const owner = await service.connect('owner');
  assert.equal(owner.initialWorking.status, 'unavailable');
  assert.equal(owner.text.toString(), editor.text.toString());
  service.setPressure(true);
  service.advance(hour);
  async function sweep(at) {
    elapsed = at;
    await wait(35, undefined, { signal: t.signal });
  }
  await sweep(29_999);
  assert.equal(probes, 0);
  await sweep(30_000);
  assert.equal(probes, 1);
  assert.equal(service.read('shared').working, null);
  assert.equal(service.writes.length, 1);
  assert.equal(await service.refused('separate'), 503);
  assert.ok([owner, editor].every(peer => !peer.controls.some(({ type }) => type === 'room-idle-offer')));

  hasCapacity = true;
  service.setWriteFailure(undefined);
  await sweep(59_999);
  assert.equal(service.read('shared').working, null);
  const offers = Promise.all([owner.next('room-idle-offer'), editor.next('room-idle-offer')]);
  await sweep(60_000);
  const [offer, otherOffer] = await offers;
  assert.equal(probes, 2);
  assert.equal(offer.reason, 'pressure');
  assert.equal(otherOffer.offerId, offer.offerId);
  const stored = service.read('shared');
  assert.equal(stored.revision, 1);
  assert.equal(stored.working, sha(stored.working_state));
  assert.deepEqual(service.writes, [{ who: 'editor', stored: false }, { who: 'editor', stored: true, workingDigest: stored.working }]);
  await acknowledgeBoth(owner, editor, offer);
  assert.equal((await service.connect('owner', { projectId: 'separate' })).ready.revision, 1);
});

test('pauses after a proposal saves a distinct head and durably rebases the live draft', options, async (t) => {
  const service = await fixture(t);
  const owner = await service.connect('owner');
  const editor = await service.connect('editor');
  const written = service.nextWrite();
  editor.text.insert(editor.text.length, '\nCollaborator draft');
  await written;

  const room = service.relay.proposalRoom('shared', owner.ready.roomEpoch, owner.ready.checkpointOwner);
  assert.equal(room.doc.getText('main.tex').toString(), 'Saved shared manuscript\nCollaborator draft');
  const before = service.read('shared');
  const savedDoc = new Y.Doc();
  const workingDoc = new Y.Doc();
  t.after(() => { savedDoc.destroy(); workingDoc.destroy(); });
  Y.applyUpdate(savedDoc, before.state);
  savedDoc.getText('main.tex').insert(0, 'Accepted title\n');
  const saved = Y.encodeStateAsUpdate(savedDoc);
  Y.applyUpdate(workingDoc, before.working_state);
  Y.applyUpdate(workingDoc, saved);
  const working = Y.encodeStateAsUpdate(workingDoc);
  assert.notEqual(sha(saved), sha(working));

  // Use the same publication sequence as proposal acceptance. Both versions are durable before the relay sends notices.
  const announced = Promise.all([owner.next('proposal-saved'), editor.next('proposal-saved')]);
  const result = service.persistRebasedProposal('shared', saved, working);
  const update = Y.encodeStateAsUpdate(savedDoc, Y.encodeStateVector(room.doc));
  room.publish({ update, roomMatchesSaved: false }, result);
  for (const notice of await announced) {
    assert.equal(notice.revision, 2);
    assert.equal(notice.digest, sha(saved));
  }
  const mergedText = 'Accepted title\nSaved shared manuscript\nCollaborator draft';
  assert.equal(owner.text.toString(), mergedText);
  assert.equal(editor.text.toString(), mergedText);
  service.advance(4 * hour - 1);
  await wait(30, undefined, { signal: t.signal });
  assert.equal(owner.controls.some(({ type }) => type === 'room-idle-offer'), false);

  const offered = Promise.all([owner.next('room-idle-offer'), editor.next('room-idle-offer')]);
  service.advance(1);
  const [offer, peerOffer] = await offered;
  assert.deepEqual(offer, peerOffer);
  assert.equal(offer.generation, 2);
  assert.equal(offer.reason, 'idle');

  service.replaceReadback('shared', saved);
  const canceled = owner.next('room-idle-cancel');
  owner.command('room-idle-ready', offer);
  editor.command('room-idle-ready', offer);
  assert.equal((await canceled).offerId, offer.offerId);
  assert.equal(await service.refused('separate'), 503);

  service.replaceReadback('shared', working);
  const reoffered = owner.next('room-idle-offer');
  service.advance(60_000);
  const eligible = await reoffered;
  assert.equal(eligible.generation, offer.generation);
  await acknowledgeBoth(owner, editor, eligible);
  const fresh = await service.connect('owner');
  assert.notEqual(fresh.ready.roomEpoch, owner.ready.roomEpoch);
  assert.equal(fresh.ready.revision, 2);
  assert.equal(fresh.initialWorking.baseRevision, 2);
  assert.equal(fresh.initialWorking.digest, sha(working));
  assert.equal(fresh.text.toString(), mergedText);
  assert.deepEqual(service.read('shared').state, saved);
  assert.deepEqual(service.read('shared').working_state, working);
  assert.equal(service.writes.length, 1);
});

test('expires stale offers and re-verifies persisted bytes just before sealing a new pause', options, async (t) => {
  const service = await fixture(t);
  const owner = await service.connect('owner');
  const editor = await service.connect('editor');
  const firstOffered = owner.next('room-idle-offer');
  service.advance(4 * hour);
  const first = await firstOffered;
  owner.command('room-idle-ready', first);
  const expired = editor.next('room-idle-cancel');
  service.advance(8_000);
  assert.equal((await expired).offerId, first.offerId);
  editor.command('room-idle-ready', first);
  const secondOffered = owner.next('room-idle-offer');
  service.advance(60_000);
  const second = await secondOffered;
  assert.notEqual(second.offerId, first.offerId);

  service.replaceReadback('shared', state('Different bytes than the stored digest'));
  const canceled = editor.next('room-idle-cancel');
  owner.command('room-idle-ready', second);
  editor.command('room-idle-ready', second);
  assert.equal((await canceled).offerId, second.offerId);
  assert.equal(await service.refused('separate'), 503);
  assert.equal(owner.text.toString(), 'Saved shared manuscript');
});

test('the idle pilot follows sustained spare memory and resets on recovery or a sampling gap', () => {
  let clock = 0;
  let ratio = 3;
  const delay = createAccountRoomIdleDelay({ now: () => clock, readRatio: () => ratio });
  function samples(count, value) {
    ratio = value;
    let last;
    for (let i = 0; i < count; i++) { clock += 10_000; last = delay(); }
    return last;
  }
  assert.equal(samples(10, 3), Infinity);
  assert.equal(samples(6, 1.5), Infinity);
  assert.equal(samples(1, 1.5), 2.5 * hour);
  assert.equal(samples(7, 1), hour);
  assert.equal(samples(7, 0), 5 * 60_000);
  assert.equal(samples(1, 2), Infinity);
  assert.equal(samples(6, 0.3), Infinity);
  clock += 25_000;
  assert.equal(samples(2, 0.3), Infinity);
  assert.equal(samples(8, NaN), Infinity);
});

test('ample memory leaves an idle pilot open and recovery cancels a shorter offer before release', options, async t => {
  let delay = Infinity;
  const service = await fixture(t, { idleAfterMs: () => delay });
  const owner = await service.connect('owner');
  const editor = await service.connect('editor');
  service.advance(12 * hour);
  await wait(40, undefined, { signal: t.signal });
  assert.equal(owner.controls.some(item => item.type === 'room-idle-offer'), false);
  const offered = owner.next('room-idle-offer');
  delay = hour / 2;
  const offer = await offered;
  assert.equal(offer.reason, 'pressure');
  const canceled = owner.next('room-idle-cancel');
  owner.command('room-idle-ready', offer);
  delay = Infinity;
  editor.command('room-idle-ready', offer);
  assert.equal((await canceled).offerId, offer.offerId);
  assert.equal(owner.socket.readyState, WebSocket.OPEN);
  assert.equal(editor.socket.readyState, WebSocket.OPEN);
  assert.deepEqual(service.writes, []);
});

test('idle scans cache healthy readings but confirm current headroom before parking', () => {
  let time = 0;
  let ratio = 3;
  let reads = 0;
  const sample = createAccountRoomIdleDelay({ now: () => time, readRatio: () => { reads++; return ratio; } });
  for (let i = 0; i < 10; i++) assert.equal(sample(), Infinity);
  assert.equal(reads, 1);
  ratio = 1;
  for (let i = 0; i < 7; i++) { time += 10_000; sample(); }
  assert.equal(sample(), hour);
  ratio = 3;
  time += 100;
  assert.equal(sample({ confirm: true }), Infinity);
  assert.equal(sample(), Infinity);
  assert.equal(reads, 9);
});
