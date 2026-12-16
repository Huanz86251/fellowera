import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket } from 'ws';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountBrowserTokenDigest, sessionRotationMs } from '../../scripts/latex-account-session-credentials.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const site = 'https://workbench.devices.test';
const api = 'https://account.devices.test';
const auth = '/api/latex/auth';
const devicesPath = auth + '/devices';
const projectsPath = '/api/latex/projects';
const profilePath = auth + '/session?include=account-profile';
const checkpoint = 'X-Strata-Checkpoint-Owner';
const ownerSubject = 'synthetic-owner';
const chromeAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36 SYNTHETIC-PRIVATE-MARKER';
const safariAgent = 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) Version/18.1 Mobile/15E148 Safari/604.1';
const firefoxAgent = 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0';
const options = { timeout: 12_000 };
const browserCookie = '__Host-strata-latex-session';
const firstTime = Date.parse('2026-12-12T01:00:00.000Z');
const rawSource = 'The original saved manuscript.\n';

function cookie(response, name) {
  return response.headers.getSetCookie().find(header => header.startsWith(name + '='))?.split(';')[0];
}

async function fixture(t, config = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'latex-device-management-'));
  const databasePath = join(directory, 'account.sqlite');
  let clock = firstTime;
  const now = () => clock;
  const recorder = openLatexCloudStore(databasePath, { now });
  const db = new DatabaseSync(databasePath);
  const peers = [];
  const upgrades = new Map();
  let server;
  let address;

  async function stop() {
    server?.closeRooms();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    for (const { ws, doc } of peers) { ws.terminate(); doc.destroy(); }
    await stop();
    db.close();
    recorder.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function restart() {
    await stop();
    server = createLatexAccountServer({
      databasePath, now, siteOrigin: site, apiOrigin: api, workingDraftMs: 60_000, ...config,
      identity: {
        authorizationUrl({ state }) { return 'https://id.devices.test/login?' + new URLSearchParams({ state }); },
        async exchangeCode({ code }) {
          return { issuer: 'https://id.devices.test', subject: code, displayName: 'Synthetic author' };
        },
      },
    });
    server.prependListener('upgrade', (request, socket) => upgrades.set(request.headers.cookie, socket));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: t.signal });
    address = 'http://127.0.0.1:' + server.address().port;
  }
  await restart();

  function request(path, actor, input = {}) {
    return fetch(address + path, { redirect: 'manual', ...input, headers: {
      Origin: site, ...(actor && { Cookie: actor.cookie, ...(actor.marker && { [checkpoint]: actor.marker }) }), ...input.headers,
    } });
  }

  async function signIn(subject = ownerSubject, userAgent = chromeAgent) {
    const start = await request(auth + '/login');
    assert.equal(start.status, 303);
    const state = new URL(start.headers.get('Location')).searchParams.get('state');
    const finish = await request(auth + '/callback?' + new URLSearchParams({ code: subject, state }),
      { cookie: cookie(start, '__Host-strata-latex-login') }, { headers: { 'User-Agent': userAgent } });
    assert.equal(finish.status, 303);
    const actor = { cookie: cookie(finish, browserCookie) };
    assert.ok(actor.cookie);
    const profile = await (await request(profilePath, actor)).json();
    assert.equal(profile.signedIn, true);
    assert.match(profile.checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
    actor.marker = profile.checkpointOwner;
    const identity = db.prepare('SELECT account_id AS id FROM latex_account_identities WHERE subject = ?').get(subject);
    actor.accountId = identity.id;
    return actor;
  }

  async function list(actor) {
    const response = await request(devicesPath, actor);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return (await response.json()).devices;
  }

  function prepare(projectId, author) {
    const doc = new Y.Doc();
    try {
      const title = 'Device draft fixture';
      putProject(doc, { title, main: 'main.tex', files: { 'main.tex': rawSource } });
      return recorder.provisionProject({ projectId, ownerId: author.accountId, title,
        payload: Y.encodeStateAsUpdate(doc), members: [] }).receipt;
    } finally { doc.destroy(); }
  }

  function control(socket, type, filter = () => true) {
    return new Promise((resolve, reject) => {
      function remove() {
        socket.off('message', message);
        t.signal.removeEventListener('abort', blocked);
      }
      function blocked() { remove(); reject(t.signal.reason); }
      function message(data, binary) {
        if (binary) return;
        const parsed = JSON.parse(data.toString());
        if (parsed.type === type && filter(parsed)) { remove(); resolve(parsed); }
      }
      socket.on('message', message);
      t.signal.addEventListener('abort', blocked, { once: true });
    });
  }

  async function room(actor, projectId) {
    const ws = new WebSocket(address.replace('http:', 'ws:') + '/api/latex/rooms/' + projectId,
      { headers: { Cookie: actor.cookie, Origin: site } });
    const doc = new Y.Doc();
    peers.push({ ws, doc });
    const synced = Promise.withResolvers();
    ws.on('message', (data, binary) => {
      if (!binary) return;
      const decoder = decoding.createDecoder(data);
      if (decoding.readVarUint(decoder) !== 0) return;
      const type = decoding.readVarUint(decoder);
      if (type === sync.messageYjsSyncStep2 || type === sync.messageYjsUpdate) {
        Y.applyUpdate(doc, decoding.readVarUint8Array(decoder));
        if (type === sync.messageYjsSyncStep2) synced.resolve();
      }
    });
    await once(ws, 'open', { signal: t.signal });
    const hello = control(ws, 'checkpoint-ready');
    ws.send(Buffer.from('Strata/checkpoint-v1'));
    assert.equal((await hello).checkpointOwner, actor.marker);
    const working = control(ws, 'working-draft');
    ws.send(Buffer.from('Strata/working-draft-v1'));
    const query = encoding.createEncoder();
    encoding.writeVarUint(query, 0);
    sync.writeSyncStep1(query, doc);
    ws.send(encoding.toUint8Array(query));
    await Promise.all([working, synced.promise]);
    const source = doc.getMap('files').get('main.tex');
    return { ws, source, async append(text) {
      const pending = control(ws, 'working-draft', frame => frame.status === 'pending');
      const from = Y.encodeStateVector(doc);
      source.insert(source.length, text);
      const edit = encoding.createEncoder();
      encoding.writeVarUint(edit, 0);
      sync.writeUpdate(edit, Y.encodeStateAsUpdate(doc, from));
      ws.send(encoding.toUint8Array(edit));
      await pending;
    } };
  }

  function cold(projectId) {
    const state = recorder.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true, verifySavedHead: true });
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state.update);
      return { ...state, text: doc.getMap('files').get('main.tex').toString() };
    } finally { doc.destroy(); }
  }

  function holdWorking(projectId, author, text) {
    const initial = prepare(projectId, author);
    const doc = new Y.Doc();
    let working;
    try {
      Y.applyUpdate(doc, cold(projectId).update);
      doc.getMap('files').get('main.tex').insert(rawSource.length, text);
      working = Y.encodeStateAsUpdate(doc);
    } finally { doc.destroy(); }
    const principal = { accountId: author.accountId };
    recorder.saveWorkingDraft(principal, projectId, initial, undefined, () => working);
    return () => recorder.commitSnapshot(principal, { projectId, operationId: 'publish-unrelated-working',
      expectedRevision: initial.headRevision, format: 'yjs-v1', payload: working, requireHeadCoverage: true });
  }

  return { db, request, signIn, list, prepare, room, cold, holdWorking, restart, upgrades, advance: ms => { clock += ms; }, now };
}

test('lists only coarse account-scoped devices with stable IDs and first/last times through credential rotation', options, async t => {
  const f = await fixture(t);
  const current = await f.signIn();
  f.advance(10_000);
  const other = await f.signIn(ownerSubject, safariAgent);
  const stranger = await f.signIn('stranger', 'Synthetic sensitive unknown device');
  const initial = await f.list(current);
  assert.deepEqual(initial.map(({ label, current }) => ({ label, current })), [
    { label: 'Chrome · Windows', current: true }, { label: 'Safari · iOS', current: false },
  ]);
  assert.equal(initial[0].firstSignedInAt, new Date(firstTime).toISOString());
  assert.equal(initial[0].lastActiveAt, initial[0].firstSignedInAt);
  assert.equal(initial[1].firstSignedInAt, new Date(firstTime + 10_000).toISOString());
  assert.equal((await f.list(stranger))[0].label, 'Unknown browser');
  assert.match(initial[0].id, /^[A-Za-z0-9_-]{43}$/u);
  for (const device of initial) assert.deepEqual(Object.keys(device).sort(), ['current', 'firstSignedInAt', 'id', 'label', 'lastActiveAt']);
  const serialized = JSON.stringify(initial);
  for (const actor of [current, other, stranger]) {
    const token = actor.cookie.slice(browserCookie.length + 1);
    for (const sensitive of [actor.cookie, token, actor.marker, actor.accountId, accountBrowserTokenDigest(token)]) {
      assert.equal(serialized.includes(sensitive), false);
    }
  }
  assert.equal(serialized.includes('SYNTHETIC-PRIVATE-MARKER'), false);
  assert.deepEqual(f.db.prepare('SELECT device_label AS label FROM latex_account_session_activity ORDER BY label').all()
    .map(({ label }) => label), [null, 'Chrome · Windows', 'Safari · iOS']);

  f.advance(sessionRotationMs);
  const renewed = await f.request(profilePath, other);
  const successor = cookie(renewed, browserCookie);
  assert.ok(successor && successor !== other.cookie);
  assert.equal((await renewed.json()).checkpointOwner, other.marker);
  await f.restart();
  const again = await f.list(current);
  assert.equal(again[1].id, initial[1].id);
  assert.equal(again[1].firstSignedInAt, initial[1].firstSignedInAt);
  assert.equal(again[1].lastActiveAt, new Date(f.now()).toISOString());
  assert.equal((await f.list({ ...other, cookie: successor }))[0].id, initial[1].id);
  assert.equal(await (await f.request(devicesPath, { ...current, marker: other.marker })).json().then(value => value.error), 'review-session-changed');
  assert.equal((await f.request(devicesPath + '/' + initial[1].id, current, { method: 'DELETE' })).status, 204);
  assert.equal((await f.request(projectsPath, other)).status, 401);
  assert.equal((await f.request(projectsPath, { ...other, cookie: successor })).status, 401);
});

test('explicit split-origin routes revoke only selected or all other sessions', options, async t => {
  const f = await fixture(t);
  const current = await f.signIn();
  const second = await f.signIn(ownerSubject, safariAgent);
  const third = await f.signIn(ownerSubject, firefoxAgent);
  const outsider = await f.signIn('outsider', firefoxAgent);
  const all = await f.list(current);
  const target = all.find(device => device.label === 'Safari · iOS');
  const own = all.find(device => device.current);
  const select = devicesPath + '/' + target.id;
  const bulk = devicesPath + '/sign-out-others';
  for (const [path, method] of [[devicesPath, 'GET'], [select, 'DELETE'], [bulk, 'POST']]) {
    const response = await f.request(path, undefined, { method: 'OPTIONS',
      headers: { 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': checkpoint.toLowerCase() } });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), site);
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.equal(response.headers.get('Access-Control-Allow-Methods').split(', ').includes(method), true);
  }

  assert.equal((await f.request(select, outsider, { method: 'DELETE' })).status, 404);
  assert.equal((await f.request(select, current, { method: 'DELETE', headers: { Origin: 'https://other.devices.test' } })).status, 403);
  assert.equal((await f.request(devicesPath, current, { headers: { Authorization: 'Bearer unrelated' } })).status, 404);
  assert.equal((await f.request(devicesPath + '/' + own.id, current, { method: 'DELETE' })).status, 409);
  assert.equal((await f.request(select, current, { method: 'DELETE' })).status, 204);
  assert.equal((await f.request(projectsPath, second)).status, 401);
  assert.equal((await f.request(devicesPath, second)).status, 401);
  assert.equal((await f.request(projectsPath, third)).status, 200);

  assert.equal((await f.request(bulk, current, { method: 'POST' })).status, 204);
  assert.equal((await f.request(projectsPath, third)).status, 401);
  assert.equal((await f.request(projectsPath, current)).status, 200);
  assert.equal((await f.request(projectsPath, outsider)).status, 200);
  assert.deepEqual((await f.list(current)).map(device => device.id), [own.id]);
  assert.equal((await f.request(bulk, current, { method: 'POST' })).status, 204);
});

test('a busy draft holds the target session active, then verifies the saved working draft before immediate socket retirement', options, async t => {
  const f = await fixture(t);
  const current = await f.signIn();
  const target = await f.signIn(ownerSubject, safariAgent);
  f.prepare('target-draft', current);
  f.prepare('unrelated-draft', current);
  const liveTarget = await f.room(target, 'target-draft');
  const liveCurrent = await f.room(current, 'target-draft');
  const unrelated = await f.room(current, 'unrelated-draft');
  await liveTarget.append('% Received from browser being signed out.\n');
  await unrelated.append('% Pending on the browser kept signed in.\n');
  const project = (await f.list(current)).find(device => !device.current);
  const endpoint = devicesPath + '/' + project.id;
  f.db.exec('BEGIN IMMEDIATE');
  try {
    const refused = await f.request(endpoint, current, { method: 'DELETE' });
    assert.equal(refused.status, 503);
    assert.equal(refused.headers.get('Retry-After'), '1');
    assert.deepEqual(await refused.json(), { error: 'working-draft-busy' });
    assert.equal((await f.request(projectsPath, target)).status, 200);
    assert.equal(liveTarget.ws.readyState, WebSocket.OPEN);
    assert.equal(f.cold('target-draft').text, rawSource);
  } finally { f.db.exec('ROLLBACK'); }

  const retired = once(liveTarget.ws, 'close', { signal: t.signal });
  assert.equal((await f.request(endpoint, current, { method: 'DELETE' })).status, 204);
  assert.equal(f.upgrades.get(target.cookie).destroyed, true);
  await retired;
  assert.equal(liveCurrent.ws.readyState, WebSocket.OPEN);
  assert.equal(unrelated.ws.readyState, WebSocket.OPEN);
  assert.equal((await f.request(projectsPath, target)).status, 401);
  assert.equal((await f.request(projectsPath, current)).status, 200);
  const coldTarget = f.cold('target-draft');
  assert.equal(coldTarget.headRevision, 1);
  assert.match(coldTarget.workingDigest, /^[a-f0-9]{64}$/);
  assert.equal(coldTarget.text, liveTarget.source.toString());
  assert.equal(f.cold('unrelated-draft').text, rawSource);
});

test('an unindexed legacy device remains visible and can be revoked without affecting the current browser', options, async t => {
  const f = await fixture(t);
  const current = await f.signIn();
  const legacy = await f.signIn(ownerSubject, safariAgent);
  const hash = accountBrowserTokenDigest(legacy.cookie.slice(browserCookie.length + 1));
  f.db.prepare('DELETE FROM latex_account_session_activity WHERE session_hash=?').run(hash);
  f.db.prepare("DELETE FROM latex_account_revocation_tokens WHERE kind='session' AND token_hash=?").run(hash);
  const accountDevices = await f.list(current);
  const old = accountDevices.find(device => !device.current);
  assert.equal(old.label, 'Unknown browser');
  assert.equal((await f.request(devicesPath + '/' + old.id, current, { method: 'DELETE' })).status, 204);
  assert.equal((await f.request(projectsPath, legacy)).status, 401);
  assert.equal((await f.request(projectsPath, current)).status, 200);
});

test('an existing credential database adds optional device labels without replacing its sessions', options, async t => {
  const f = await fixture(t);
  const retained = await f.signIn();
  const existing = (await f.list(retained))[0];
  f.db.exec('ALTER TABLE latex_account_session_activity DROP COLUMN device_label');
  await f.restart();
  const migrated = (await f.list(retained))[0];
  assert.deepEqual(migrated, { ...existing, label: 'Unknown browser' });
  const additional = await f.signIn(ownerSubject, safariAgent);
  assert.equal((await f.list(additional))[0].label, 'Safari · iOS');
  assert.equal((await f.list(retained))[0].id, existing.id);
});

test('a non-busy draft capacity refusal leaves the selected browser authorized and its room open', options, async t => {
  const f = await fixture(t, { maxWorkingDraftBytes: 650 });
  const current = await f.signIn();
  const target = await f.signIn(ownerSubject, safariAgent);
  const publishUnrelatedDraft = f.holdWorking('quota-hold', current, 'A'.repeat(400));
  f.prepare('draft-capacity', current);
  const room = await f.room(target, 'draft-capacity');
  await room.append('% This accepted edit needs available working storage. ' + 'B'.repeat(100) + '\n');
  const selected = (await f.list(current)).find(device => !device.current);
  const endpoint = devicesPath + '/' + selected.id;
  const refused = await f.request(endpoint, current, { method: 'DELETE' });
  assert.equal(refused.status, 503);
  assert.deepEqual(await refused.json(), { error: 'working-draft-busy' });
  assert.equal((await f.request(projectsPath, target)).status, 200);
  assert.equal(room.ws.readyState, WebSocket.OPEN);
  const reader = await f.room(current, 'draft-capacity');
  assert.equal(reader.source.toString(), room.source.toString());
  assert.equal(f.cold('draft-capacity').text, rawSource);
  assert.equal(publishUnrelatedDraft().headRevision, 2);
  assert.equal((await f.request(endpoint, current, { method: 'DELETE' })).status, 204);
  assert.equal(f.cold('draft-capacity').text, room.source.toString());
});
