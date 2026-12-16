import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

const site = 'https://x5-workbench.example.test';
const api = 'https://x5-account.example.test';
const projectId = 'x5-export-source-fixture';
const path = '/api/latex/projects/' + projectId;
const initial = '\\documentclass{article}\n\\begin{document}\nOriginal saved manuscript.\n\\end{document}\n';
const coldMarker = '% Cold durable unsaved source 8ac1\n';
const liveMarker = '% Active durable unsaved source 31e7\n';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fixture(t) {
  const scratch = fileURLToPath(new URL('../../.local/x5-independent/', import.meta.url));
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, 'source-'));
  const dbPath = join(dir, 'account.sqlite');
  const sessions = openLatexAccountSessions(dbPath, Date.now);
  const doc = new Y.Doc();
  const rooms = [];
  let server;
  let origin;

  function actor(subject) {
    const login = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(login.token, login.state));
    const token = sessions.completeLogin(login.token, {
      issuer: 'https://accounts.google.com', subject, displayName: subject,
      verifiedEmail: subject + '@x5.example.test',
    });
    return { token, principal: sessions.principal(token) };
  }
  const owner = actor('source-owner');
  const otherOwner = actor('source-owner');
  const editor = actor('source-editor');
  const outsider = actor('source-outsider');
  const store = openLatexCloudStore(dbPath);
  putProject(doc, { title: 'Synthetic X5 source', main: 'main.tex', files: { 'main.tex': initial } });
  const { receipt } = store.provisionProject({
    projectId, ownerId: owner.principal.accountId, title: 'Synthetic X5 source',
    members: [{ accountId: editor.principal.accountId, role: 'editor' }], payload: Y.encodeStateAsUpdate(doc),
  });
  store.close();

  async function start() {
    server = createLatexAccountServer({
      siteOrigin: site, apiOrigin: api, databasePath: dbPath, workingDraftMs: 30,
      identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail },
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: t.signal });
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    for (const { provider, doc: roomDoc } of rooms.splice(0)) {
      provider.destroy();
      roomDoc.destroy();
    }
    server?.closeRooms();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => {
    await stop();
    doc.destroy();
    sessions.close();
    await rm(dir, { recursive: true, force: true });
  });
  await start();

  const auth = actor => ({ Origin: site, Cookie: '__Host-strata-latex-session=' + actor.token });
  async function headers(actor) {
    const response = await fetch(origin + '/api/latex/auth/session?include=checkpoint-owner', { headers: auth(actor) });
    assert.equal(response.status, 200);
    const { checkpointOwner } = await response.json();
    assert.ok(checkpointOwner);
    return { ...auth(actor), 'X-Strata-Checkpoint-Owner': checkpointOwner };
  }
  const ownerHeaders = await headers(owner);
  const otherOwnerHeaders = await headers(otherOwner);
  const editorHeaders = await headers(editor);
  const outsiderHeaders = await headers(outsider);

  function request(query = '1', options = {}) {
    return fetch(origin + path + '?exportDraft=' + query, {
      ...options,
      headers: { ...ownerHeaders, 'X-Strata-Expected-Revision': '1', ...options.headers },
    });
  }
  async function storage(headers = ownerHeaders) {
    const response = await fetch(origin + path + '/storage', { headers });
    return { status: response.status, body: await response.json() };
  }
  function stored() {
    const db = new DatabaseSync(dbPath);
    try { return db.prepare('SELECT digest, payload FROM latex_working_drafts WHERE project_id = ?').get(projectId); }
    finally { db.close(); }
  }
  function revisions() {
    const db = new DatabaseSync(dbPath);
    try {
      return {
        project: db.prepare('SELECT revision FROM latex_projects WHERE id = ?').get(projectId).revision,
        count: db.prepare('SELECT count(*) AS count FROM latex_snapshots WHERE project_id = ?').get(projectId).count,
      };
    } finally { db.close(); }
  }
  function persistCold() {
    projectMaps(doc).files.get('main.tex').insert(0, coldMarker);
    const bytes = Y.encodeStateAsUpdate(doc);
    const db = openLatexCloudStore(dbPath);
    try {
      const digest = db.saveWorkingDraft(owner.principal, projectId,
        { headRevision: 1, snapshotId: receipt.snapshotId }, undefined, () => bytes);
      assert.equal(digest, sha256(bytes));
      return digest;
    } finally { db.close(); }
  }
  async function restart() {
    await stop();
    await start();
  }
  async function connectEditor() {
    const live = new Y.Doc();
    const provider = new WebsocketProvider(origin.replace('http:', 'ws:') + '/api/latex/rooms', projectId, live, {
      connect: false, disableBc: true,
      WebSocketPolyfill: class extends WebSocket {
        constructor(url) { super(url, { headers: auth(editor) }); }
      },
    });
    rooms.push({ provider, doc: live });
    let timer;
    const synced = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('room sync timed out')), 10_000);
      provider.on('sync', value => { if (value) resolve(); });
    });
    provider.connect();
    try { await synced; }
    finally { clearTimeout(timer); }
    return live;
  }
  async function waitForStored(marker) {
    const end = Date.now() + 12_000;
    while (Date.now() < end) {
      const row = stored();
      if (row) {
        const read = new Y.Doc();
        try {
          Y.applyUpdate(read, row.payload);
          if (projectMaps(read).files.get('main.tex').toString().includes(marker)) return row;
        } finally { read.destroy(); }
      }
      await wait(50);
    }
    throw Error('working draft did not persist');
  }
  async function guestCookie() {
    const response = await fetch(origin + path + '/sharing', {
      method: 'POST', headers: { ...ownerHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': 'x5-share-fixture' },
      body: JSON.stringify({ role: 'viewer', duration: '1h', password: '' }),
    });
    assert.equal(response.status, 201);
    const { link } = await response.json();
    const redeem = await fetch(origin + '/api/latex/project-access/redeem', {
      method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: link.token, password: '' }),
    });
    assert.equal(redeem.status, 200);
    return redeem.headers.getSetCookie().find(value => value.startsWith('__Host-fellowera-project=')).split(';')[0];
  }
  return { ownerHeaders, otherOwnerHeaders, editorHeaders, outsiderHeaders, receipt, request, storage,
    persistCold, restart, connectEditor, waitForStored, revisions, guestCookie };
}

function verifyExpose(response) {
  const exposed = (response.headers.get('access-control-expose-headers') || '').toLowerCase().split(',').map(value => value.trim());
  for (const name of ['x-strata-project-revision', 'x-strata-snapshot-id', 'x-strata-snapshot-sha256']) {
    assert.ok(exposed.includes(name), 'missing CORS exposure ' + name);
  }
}
function source(bytes) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(bytes));
    return projectMaps(doc).files.get('main.tex').toString();
  } finally { doc.destroy(); }
}
async function verifyExport(f, marker, expectedDigest) {
  const check = await f.request('check');
  assert.equal(check.status, 200);
  assert.deepEqual(await check.json(), { projectId, snapshotId: f.receipt.snapshotId, revision: 1, draftDigest: expectedDigest });
  const response = await f.request();
  assert.equal(response.status, 200);
  verifyExpose(response);
  assert.equal(response.headers.get('content-type'), 'application/vnd.strata.yjs-update');
  assert.equal(response.headers.get('x-strata-project-revision'), '1');
  assert.equal(response.headers.get('x-strata-snapshot-id'), f.receipt.snapshotId);
  assert.equal(response.headers.get('x-strata-snapshot-sha256'), expectedDigest);
  const length = Number(response.headers.get('content-length'));
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(length, bytes.length);
  assert.equal(sha256(bytes), expectedDigest);
  assert.equal(source(bytes), marker + initial);

  for (const headers of [f.editorHeaders, f.outsiderHeaders]) {
    for (const query of ['1', 'check']) {
      const denied = await f.request(query, { headers });
      assert.ok([403, 404].includes(denied.status), 'non-owner cannot export existing draft');
    }
  }
  const share = await f.guestCookie();
  for (const query of ['1', 'check']) {
    const denied = await f.request(query, { headers: { Cookie: share, 'X-Strata-Checkpoint-Owner': '' } });
    assert.equal(denied.status, 401);
  }
  const storage = await f.storage();
  assert.equal(storage.status, 200);
  assert.equal(storage.body.draftExportRevision, 1);
  assert.ok(storage.body.projectUsage.workingDraftBytes > 0);
  const unchecked = await f.storage({ Origin: site, Cookie: f.ownerHeaders.Cookie });
  assert.equal(unchecked.status, 200);
  assert.equal(unchecked.body.draftExportRevision, undefined);
  assert.deepEqual(f.revisions(), { project: 1, count: 1 });
}

test('owner draft source has a no-draft result and enforces session, role and revision', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  for (const query of ['1', 'check']) {
    const response = await f.request(query);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('x-strata-project-revision'), '1');
  }
  const emptyStorage = await f.storage();
  assert.equal(emptyStorage.status, 200);
  assert.equal(emptyStorage.body.draftExportRevision, undefined);
  const missing = await f.request('1', { headers: { 'X-Strata-Checkpoint-Owner': '' } });
  assert.equal(missing.status, 409);
  const otherSession = await f.request('1', {
    headers: { 'X-Strata-Checkpoint-Owner': f.otherOwnerHeaders['X-Strata-Checkpoint-Owner'] },
  });
  assert.equal(otherSession.status, 409);
  for (const revision of ['', 'one', '-1', '9007199254740992']) {
    const response = await f.request('1', { headers: { 'X-Strata-Expected-Revision': revision } });
    assert.equal(response.status, 400, revision);
  }
  for (const query of ['invalid', '1&extra=1', 'check&extra=1']) {
    const response = await f.request(query);
    assert.equal(response.status, 400, query);
  }
  const stale = await f.request('1', { headers: { 'X-Strata-Expected-Revision': '2' } });
  assert.equal(stale.status, 409);
  for (const headers of [f.editorHeaders, f.outsiderHeaders]) {
    const response = await f.request('1', { headers });
    assert.ok([403, 404].includes(response.status), 'non-owner ' + response.status);
  }
  const share = await f.guestCookie();
  const guest = await f.request('1', { headers: { Cookie: share, 'X-Strata-Checkpoint-Owner': '' } });
  assert.equal(guest.status, 401);
  assert.deepEqual(f.revisions(), { project: 1, count: 1 });
});

test('owner exports exact cold durable working source without joining a room', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const digest = f.persistCold();
  await f.restart();
  await verifyExport(f, coldMarker, digest);
});

test('owner exports active editor working source without joining and without a new version', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const editor = await f.connectEditor();
  projectMaps(editor).files.get('main.tex').insert(0, liveMarker);
  const stored = await f.waitForStored(liveMarker);
  await verifyExport(f, liveMarker, stored.digest);
});
