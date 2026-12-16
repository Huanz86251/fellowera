import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { prepareWorkingDraftZip } from '../../src/latex/accountSavedVersions.js';
import worker from '../../tools/latex-private-assets-worker.mjs';

const siteOrigin = 'https://tools.example.test';
const apiOrigin = 'https://account.example.test';
const projectId = 'private-cold-draft';
const project = '/api/latex/projects/' + projectId;
const attachmentPath = 'figures/draft.png';
const body = Buffer.from('synthetic private attachment, exact bytes\n');
const draftNote = 'This note exists only in the working draft.\n';
const checksum = createHash('sha256').update(body).digest();
const digest = checksum.toString('hex');
const now = () => 1_800_000_000_000;

async function fixture(t) {
  const scratch = fileURLToPath(new URL('../../.local/x5-storage/', import.meta.url));
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, 'fixture-'));
  const databasePath = join(directory, 'account.sqlite');
  const privateAssets = { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: [projectId] };
  const doc = new Y.Doc();
  let server;
  let socket;
  let origin;
  t.after(async () => {
    await stop();
    doc.destroy();
    await rm(directory, { recursive: true, force: true });
  });

  const sessions = openLatexAccountSessions(databasePath, now);
  function signIn(subject) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const signed = sessions.completeLogin(token, { issuer: 'https://identity.example.test', subject, displayName: subject }, { state });
    return { principal: sessions.principal(signed), Cookie: '__Host-strata-latex-session=' + signed };
  }
  const owner = signIn('Owner');
  const editor = signIn('Editor');
  sessions.close();
  function store() {
    return openLatexCloudStore(databasePath, {
      now, privateAssetAuthority: createPrivateAssetAuthority(privateAssets, { now, audience: apiOrigin }),
    });
  }
  const title = 'Cold private fixture';
  const seed = blankLatexAccountStarter(title);
  Y.applyUpdate(doc, seed);
  const main = doc.getMap('files').get('main.tex').toString();
  const seeded = store();
  const { receipt: first } = seeded.provisionProject({ projectId, ownerId: owner.principal.accountId, title, payload: seed,
    members: [{ accountId: editor.principal.accountId, role: 'editor' }] });
  seeded.close();
  const base = { headRevision: 1, snapshotId: first.snapshotId };

  async function start() {
    server = createLatexAccountServer({ databasePath, now, siteOrigin, apiOrigin, privateAssets,
      identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail } });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening', { signal: t.signal });
    origin = 'http://127.0.0.1:' + server.address().port;
  }

  async function stop() {
    socket?.terminate();
    socket = undefined;
    server?.closeRooms();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }

  async function restart() {
    await stop();
    await start();
  }

  await start();
  async function authenticate(actor) {
    const headers = { Origin: siteOrigin, Cookie: actor.Cookie };
    const response = await fetch(origin + '/api/latex/auth/session?include=checkpoint-owner', { headers });
    const { checkpointOwner } = await response.json();
    assert.ok(checkpointOwner);
    return { ...headers, 'X-Strata-Checkpoint-Owner': checkpointOwner };
  }
  const ownerHeaders = await authenticate(owner);
  const editorHeaders = await authenticate(editor);
  const reserved = await fetch(origin + project + '/private-assets/uploads', {
    method: 'POST', headers: { ...ownerHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': 'attach-fixture',
      'X-Strata-Expected-Revision': '1' },
    body: JSON.stringify({ path: attachmentPath, byteLength: body.length, sha256: digest, snapshotId: first.snapshotId }),
  });
  assert.equal(reserved.status, 201);
  const { uploadId } = await reserved.json();

  const item = { key: 'staged/' + uploadId, size: body.length, version: 'fixture-version', etag: 'a'.repeat(32),
    checksums: { sha256: Uint8Array.from(checksum).buffer } };
  let onObjectRead;
  const decisions = [];
  const env = { PRIVATE_ASSETS_ENABLED: '1', WORKBENCH_ORIGIN: siteOrigin, ACCOUNT_CONTROL_ORIGIN: apiOrigin,
    PRIVATE_ASSETS_CONTROL_KEY: privateAssets.controlKey.toString('base64url'),
    PRIVATE_PAYLOADS: {
      async head(key) { return key === item.key ? item : null; },
      async get(key, { onlyIf }) {
        if (key !== item.key || onlyIf.etagMatches !== item.etag) return null;
        const duringRead = onObjectRead;
        onObjectRead = undefined;
        duringRead?.();
        return { ...item, body: new Blob([body]).stream() };
      },
    },
    ACCOUNT: { async fetch(request) {
      const payload = await request.text();
      const response = await fetch(origin + new URL(request.url).pathname, {
        method: 'POST', headers: request.headers, body: payload, signal: request.signal,
      });
      const { action, scope } = JSON.parse(payload);
      decisions.push({ action, scope, status: response.status });
      return response;
    } },
  };
  const prefix = '/api/latex/payload';
  const confirmed = await worker.fetch(new Request(apiOrigin + prefix + '/uploads/' + uploadId + '/confirm',
    { method: 'POST', headers: ownerHeaders }), env);
  assert.equal(confirmed.status, 200);
  const reference = await confirmed.json();
  assert.equal(reference.sha256, digest);
  doc.getMap('files').set(attachmentPath, reference);
  doc.getMap('files').set('notes.txt', draftNote);

  function persistDraft(previous) {
    const persisted = store();
    try {
      const draft = Y.encodeStateAsUpdate(doc);
      const workingDigest = persisted.saveWorkingDraft(owner.principal, projectId, base, previous, () => draft);
      assert.equal(workingDigest, createHash('sha256').update(draft).digest('hex'));
      assert.equal(persisted.readHead(owner.principal, { projectId }).revision, 1);
      return workingDigest;
    } finally { persisted.close(); }
  }

  const initialDraftDigest = persistDraft();
  await restart();

  function read(scope, { method = 'GET', headers = ownerHeaders, revision = 1, snapshotId = first.snapshotId, ...overrides } = {}) {
    const query = new URLSearchParams({ scope, path: attachmentPath, revision: String(revision), ...overrides });
    const url = apiOrigin + prefix + '/projects/' + projectId + '/assets/' + uploadId + '/versions/' + snapshotId + '?' + query;
    return worker.fetch(new Request(url, { method, headers }), env);
  }

  function exportDraft(mode, revision = 1) {
    return fetch(origin + project + '?exportDraft=' + mode,
      { headers: { ...ownerHeaders, 'X-Strata-Expected-Revision': String(revision) } });
  }

  function browserFetch(url, options) {
    const target = new URL(url, apiOrigin);
    assert.equal(target.origin, apiOrigin);
    const headers = new Headers(options.headers);
    headers.set('Origin', siteOrigin);
    headers.set('Cookie', owner.Cookie);
    if (target.pathname.startsWith(prefix + '/')) return worker.fetch(new Request(target, { ...options, headers }), env);
    return fetch(origin + target.pathname + target.search, { ...options, headers });
  }

  async function openRoom() {
    socket = new WebSocket(origin.replace('http:', 'ws:') + '/api/latex/rooms/' + projectId,
      { headers: { Origin: siteOrigin, Cookie: owner.Cookie } });
    await once(socket, 'open', { signal: t.signal });
    const ready = new Promise(resolve => socket.on('message', (payload, binary) => {
      if (!binary && JSON.parse(payload).type === 'checkpoint-ready') resolve(JSON.parse(payload));
    }));
    socket.send(Buffer.from('Strata/checkpoint-v1'));
    const { roomEpoch, revision } = await ready;
    assert.equal(revision, 1);
    return roomEpoch;
  }

  async function save() {
    const saved = await fetch(origin + project + '/snapshot', {
      method: 'PUT', body: Y.encodeStateAsUpdate(doc), headers: { ...ownerHeaders,
        'Content-Type': 'application/vnd.strata.yjs-covered-update', 'Idempotency-Key': 'publish-fixture',
        'X-Strata-Expected-Revision': '1' },
    });
    assert.equal(saved.status, 200);
    const { snapshotId, headRevision: revision } = await saved.json();
    assert.equal(revision, 2);
    return { revision, snapshotId };
  }

  return { decisions, editorHeaders, initialDraftDigest, baseSnapshotId: first.snapshotId, main,
    checkpointOwner: ownerHeaders['X-Strata-Checkpoint-Owner'], read, exportDraft, browserFetch, openRoom, save, restart,
    changeDuringObjectRead() {
      const changed = Promise.withResolvers();
      onObjectRead = () => {
        doc.getMap('files').set('extra.txt', 'Change the durable draft during the object read.\n');
        const next = persistDraft(initialDraftDigest);
        assert.notEqual(next, initialDraftDigest);
        changed.resolve(next);
      };
      return changed.promise;
    },
  };
}

async function exactBytes(pending) {
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), body);
}

async function denied(pending) {
  const response = await pending;
  assert.equal(response.status, 404);
  assert.equal((await response.arrayBuffer()).byteLength, 0);
}

test('working reads still require the verified room, while saved reads work after restart', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  await denied(f.read('working', { roomEpoch: 'stale-room' }));
  await denied(f.read('current'));
  await denied(f.read('retained'));

  const roomEpoch = await f.openRoom();
  await denied(f.read('working', { roomEpoch: 'stale-room' }));
  await exactBytes(f.read('working', { roomEpoch }));

  const saved = await f.save();
  await f.restart();
  await exactBytes(f.read('current', saved));
  await exactBytes(f.read('retained', saved));
  await denied(f.read('retained'));
});

test('a signed owner can export exact durable draft bytes before joining and each read revalidates the draft', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const source = await f.exportDraft('1');
  assert.equal(source.status, 200);
  assert.equal(source.headers.get('X-Strata-Project-Revision'), '1');
  const snapshotId = source.headers.get('X-Strata-Snapshot-Id');
  const draftDigest = source.headers.get('X-Strata-Snapshot-Sha256');
  assert.equal(snapshotId, f.baseSnapshotId);
  assert.equal(draftDigest, f.initialDraftDigest);
  assert.equal(createHash('sha256').update(Buffer.from(await source.arrayBuffer())).digest('hex'), draftDigest);

  const check = await f.exportDraft('check');
  assert.equal(check.status, 200);
  assert.deepEqual(await check.json(), { projectId, revision: 1, snapshotId, draftDigest });
  const scope = { snapshotId, draftDigest };
  await exactBytes(f.read('draft-export', scope));

  const head = await f.read('draft-export', { ...scope, method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Length'), String(body.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  for (const fields of [
    { headers: f.editorHeaders },
    { path: 'figures/other.png' },
    { draftDigest: '0'.repeat(64) },
    { draftDigest: 'A' + draftDigest.slice(1) },
    { draftDigest: 'short' },
    { roomEpoch: 'unexpected-room' },
    { revision: 2 },
    { snapshotId: 'not-the-base-snapshot' },
  ]) await denied(f.read('draft-export', { ...scope, ...fields }));
  await denied(f.read('draft-export'));

  const changedDigest = f.changeDuringObjectRead();
  const start = f.decisions.length;
  await denied(f.read('draft-export', scope));
  assert.deepEqual(f.decisions.slice(start), [
    { action: 'authorize-read', scope: 'draft-export', status: 200 },
    { action: 'confirm-read', scope: 'draft-export', status: 404 },
  ]);
  await denied(f.read('draft-export', scope));
  const checkedAfterChange = await f.exportDraft('check');
  assert.equal(checkedAfterChange.status, 200);
  const nextDigest = await changedDigest;
  assert.deepEqual(await checkedAfterChange.json(), { projectId, revision: 1, snapshotId, draftDigest: nextDigest });
  const current = { snapshotId, draftDigest: nextDigest };
  await exactBytes(f.read('draft-export', current));

  const saved = await f.save();
  await f.restart();
  const checkedAfterSave = await f.exportDraft('check', saved.revision);
  assert.equal(checkedAfterSave.status, 204);
  assert.equal((await checkedAfterSave.arrayBuffer()).byteLength, 0);
  await denied(f.read('draft-export', current));
  await denied(f.read('draft-export', { ...current, ...saved }));
  await denied(f.read('retained'));
  await exactBytes(f.read('retained', saved));
});

test('assembles and reopens a cold working draft ZIP with exact source and private attachments', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const staged = await prepareWorkingDraftZip(projectId, f.checkpointOwner, 1, { request: f.browserFetch, signal: t.signal });
  assert.equal(staged.snapshotId, f.baseSnapshotId);
  assert.equal(staged.draftDigest, f.initialDraftDigest);
  assert.match(staged.name, /draft v1\.zip$/u);
  const zip = new ZipReader(new BlobReader(staged.archive));
  try {
    const files = Object.fromEntries((await zip.getEntries()).filter(entry => !entry.directory).map(entry => [entry.filename, entry]));
    assert.deepEqual(Object.keys(files).sort(), [attachmentPath, 'main.tex', 'notes.txt']);
    for (const [name, expected] of [[attachmentPath, body], ['main.tex', Buffer.from(f.main)], ['notes.txt', Buffer.from(draftNote)]]) {
      assert.deepEqual(Buffer.from(await files[name].getData(new Uint8ArrayWriter())), expected);
    }
  } finally { await zip.close(); }
});
