import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, accountProjectMemberId, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { stageAccountPrivateAssets } from '../../src/latex/accountPrivateAssets.js';
import { createPrivateCloudProject, preparePrivateCloudProject } from '../../src/latex/accountPrivateProjectCreation.js';
import { openPrivateCloudCopyStorage } from '../../src/latex/accountProjectCreation.js';
import { privateAssetUploadPartBytes } from '../../src/latex/privateAssetReference.js';

const runtimeManifest = process.env.FELLOWERA_TEST_WRANGLER_MANIFEST;
const site = 'https://workbench-resume.invalid';
const api = 'https://account-resume.invalid';
const payload = '/api/latex/payload/';

async function workerOptions(directory, loopback, controlKey, { resume = true, beforeControl } = {}) {
  const files = ['tools/latex-private-assets-worker.mjs', 'src/shared/account-api.js', 'src/latex/accountRoomLimits.js',
    'src/latex/privateAssetReference.js', 'src/latex/projectPaths.js'];
  const modules = Object.fromEntries(await Promise.all(files.map(async path =>
    [path, { type: 'esm', contents: await readFile(new URL('../../' + path, import.meta.url), 'utf8') }])));
  const flags = Object.fromEntries(Object.entries({ PRIVATE_ASSETS_ENABLED: '1', PRIVATE_ASSETS_TRACK_WRITES: '1',
    PRIVATE_RESUMABLE_UPLOADS: resume ? '1' : '0', WORKBENCH_ORIGIN: site, ACCOUNT_CONTROL_ORIGIN: api,
    PRIVATE_ASSETS_CONTROL_KEY: controlKey.toString('base64url') }).map(([name, value]) => [name, { type: 'json', value }]));
  return {
    host: '127.0.0.1', port: 0, cf: false, telemetry: { enabled: false }, resourcePersistencePath: join(directory, 'r2'),
    workers: [{ config: { name: 'resume', compatibilityDate: '2026-11-23', manifest: { mainModule: files[0], modules },
      env: {
        ...flags, PRIVATE_PAYLOADS: { type: 'r2', name: 'permanent-payloads' }, PRIVATE_UPLOAD_PARTS: { type: 'r2', name: 'temporary-parts' },
        ACCOUNT: { type: 'fetcher', handler: async request => {
          const body = await request.text();
          const refusal = beforeControl?.(JSON.parse(body));
          if (refusal) return refusal;
          return fetch(loopback + new URL(request.url).pathname, {
            method: request.method, headers: request.headers, body, signal: request.signal, redirect: 'error',
          });
        } },
      } } }],
  };
}

test('a named private copy recovers a stored part after a lost reply and cold Worker restart', {
  skip: !runtimeManifest && 'Supply the pinned local Wrangler manifest for native R2.',
  timeout: 40_000,
}, async t => {
  assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal));
  const runtime = createRequire(runtimeManifest);
  assert.equal(runtime('./package.json').version, '4.168.0');
  const { Miniflare } = runtime('miniflare');
  const directory = await mkdtemp(join(tmpdir(), 'latex-private-resume-'));
  const databasePath = join(directory, 'account.sqlite');
  const sessions = openLatexAccountSessions(databasePath, Date.now);
  const { token, state } = sessions.createLogin('en');
  assert.ok(sessions.claimLogin(token, state));
  const session = sessions.completeLogin(token, { issuer: 'https://identity-resume.invalid', subject: 'Author' }, { state });
  const principal = sessions.principal(session);
  const checkpoint = accountCheckpointOwner(session, principal);
  sessions.close();
  const controlKey = randomBytes(32);
  const identity = { authorizationUrl() { assert.fail('Unexpected authentication flow'); }, exchangeCode() { assert.fail('Unexpected exchange'); } };
  const account = createLatexAccountServer({ databasePath, identity, siteOrigin: site, apiOrigin: api,
    privateAssets: { projectIds: ['enrolled-project'], trackWrites: true, controlKey, intentKey: randomBytes(32) },
    privateCreationPilot: { accountIds: [principal.accountId], maxPendingOwnerBytes: 20_000_000, maxPendingServiceBytes: 25_000_000 } });
  let worker;
  let ledger;
  t.after(async () => {
    await worker?.dispose();
    ledger?.close();
    account.closeRooms();
    await new Promise(done => account.close(done));
    await rm(directory, { recursive: true, force: true });
  });
  account.listen(0, '127.0.0.1');
  await once(account, 'listening');
  const loopback = 'http://127.0.0.1:' + account.address().port;
  let denyPartWrite = false;
  let admissionChecks = 0;
  const options = await workerOptions(directory, loopback, controlKey, { beforeControl({ action }) {
    if (denyPartWrite && action === 'authorize-confirm' && ++admissionChecks === 2) return new Response(null, { status: 404 });
  } });
  worker = new Miniflare(options);
  let workerOrigin = await worker.ready;
  const signed = { Origin: site, Cookie: '__Host-strata-latex-session=' + session };
  const writes = [];
  const receipts = [];
  let partsPath;
  let lostAssembly = false;
  const transport = async (path, init = {}) => {
    const address = new URL(path, path.startsWith(payload) ? workerOrigin : loopback);
    const response = await fetch(address, { ...init, headers: { ...signed, ...init.headers }, redirect: 'error' });
    if (init.method === 'PUT') {
      assert.match(path, /\/parts\/[01]$/u);
      assert.equal(response.status, 204);
      writes.push({ path, bytes: init.body.size });
      if (writes.length === 1) {
        partsPath = path.slice(0, path.lastIndexOf('/'));
        throw new Error('The first part response was lost.');
      }
    }
    if (init.method === 'POST' && path === partsPath && response.status === 204 && !lostAssembly) {
      lostAssembly = true;
      throw new Error('The full attachment assembly response was lost.');
    }
    return response;
  };

  const bytes = new Uint8Array(11_000_000).fill(195);
  const digest = data => createHash('sha256').update(data).digest('hex');
  const operation = { id: '9'.repeat(48), title: 'Resumed source copy' };
  const draftId = '7'.repeat(48);
  const durableRecords = new Map();
  const tab = { getItem: key => durableRecords.get(key), setItem: (key, value) => durableRecords.set(key, value),
    removeItem: key => durableRecords.delete(key) };
  const openTab = (owner = checkpoint) => openPrivateCloudCopyStorage(draftId, owner, { origin: api, storage: tab });
  const project = { main: 'main.tex', files: { 'main.tex': 'Source.', 'table.bin': bytes } };
  let plan = await preparePrivateCloudProject(operation, project);
  let resumed = false;
  const marker = await openTab();
  function remember(resumable) {
    assert.ok(marker.save({ operationId: operation.id, manifestDigest: plan.manifestDigest, resumable }));
  }
  remember(false);
  const copy = () => createPrivateCloudProject(operation, checkpoint, undefined, plan, {
    request: transport, resumed, resumable: marker.read().resumable, onResumable: () => remember(true),
    onProgress: step => receipts.push(step),
  });
  await assert.rejects(copy(), { code: 'private-asset-upload' });
  const recovered = (await openTab()).read();
  assert.deepEqual(recovered, { operationId: operation.id, manifestDigest: plan.manifestDigest, resumable: true });
  assert.equal((await openTab('A'.repeat(43))).read(), null);
  assert.equal((await openPrivateCloudCopyStorage(draftId, checkpoint, { origin: site, storage: tab })).read(), null);
  const changed = await preparePrivateCloudProject(operation, { ...project, files: { ...project.files, 'main.tex': 'Source!' } });
  assert.notEqual(changed.manifestDigest, recovered.manifestDigest);
  plan = await preparePrivateCloudProject({ ...operation, id: recovered.operationId }, project);
  assert.equal(plan.manifestDigest, recovered.manifestDigest);
  resumed = true;
  ledger = new DatabaseSync(databasePath, { readOnly: true });
  const tracked = ledger.prepare('SELECT bytes, settled_count FROM latex_private_asset_write_tracking ORDER BY object_id');
  assert.deepEqual(tracked.all().map(row => ({ ...row })), [{ bytes: bytes.byteLength, settled_count: 0 }]);
  assert.equal(ledger.prepare('SELECT count(*) AS total FROM latex_private_asset_write_attempts').get().total, 0);
  const scratch = await worker.getR2Bucket('PRIVATE_UPLOAD_PARTS');
  const existing = (await scratch.list()).objects;
  assert.equal(existing.length, 1);
  const { version: firstVersion, size } = existing[0];
  assert.equal(size, privateAssetUploadPartBytes);
  const primary = await worker.getR2Bucket('PRIVATE_PAYLOADS');
  assert.equal((await primary.list()).objects.length, 0);

  await worker.dispose();
  worker = new Miniflare(options);
  workerOrigin = await worker.ready;
  const reopened = await worker.getR2Bucket('PRIVATE_UPLOAD_PARTS');
  assert.equal((await reopened.list()).objects[0].version, firstVersion);
  assert.equal((await fetch(new URL(partsPath, workerOrigin), { headers: { Origin: site } })).status, 404);
  const beforeAllParts = await transport(partsPath, { method: 'POST', headers: { 'X-Strata-Checkpoint-Owner': checkpoint } });
  assert.equal(beforeAllParts.status, 409);
  const finalBytes = bytes.subarray(privateAssetUploadPartBytes);
  denyPartWrite = true;
  const denied = await fetch(new URL(partsPath + '/1', workerOrigin), { method: 'PUT', body: finalBytes, headers: { ...signed,
    'X-Strata-Checkpoint-Owner': checkpoint, 'Content-Type': 'application/octet-stream; sha256=' + digest(finalBytes) } });
  denyPartWrite = false;
  assert.equal(denied.status, 404);
  assert.equal(admissionChecks, 2);
  assert.equal((await reopened.list()).objects.length, 1);

  await assert.rejects(copy(), { code: 'private-asset-upload' });
  assert.equal(lostAssembly, true);
  assert.equal((await reopened.list()).objects.length, 2);
  const created = await copy();
  assert.equal(created.revision, 1);
  assert.deepEqual(writes, [{ path: partsPath + '/0', bytes: privateAssetUploadPartBytes },
    { path: partsPath + '/1', bytes: bytes.byteLength - privateAssetUploadPartBytes }]);
  assert.ok(receipts.some(({ phase, value }) => phase === 'upload' && value === privateAssetUploadPartBytes));
  const published = await worker.getR2Bucket('PRIVATE_PAYLOADS');
  const [result] = (await published.list()).objects;
  assert.ok(result.key.startsWith('staged/'));
  const object = await published.get(result.key);
  assert.equal(Buffer.from(object.checksums.sha256).toString('hex'), digest(bytes));
  assert.equal(digest(Buffer.from(await object.arrayBuffer())), digest(bytes));
  assert.match(object.etag, /^[a-f0-9]{32}$/u);
  assert.deepEqual(tracked.all().map(row => ({ ...row })), [{ bytes: bytes.byteLength, settled_count: 1 }]);
  assert.equal(ledger.prepare('SELECT count(*) AS total FROM latex_private_asset_write_attempts').get().total, 0);
  for (let retries = 0; (await reopened.list()).objects.length && retries < 15; retries++) await wait(50);
  assert.equal((await reopened.list()).objects.length, 0);
  assert.deepEqual(await copy(), created);
  assert.equal(writes.length, 2);
});

test('a named editor resumes only missing ordinary attachment parts on the current saved base', {
  skip: !runtimeManifest && 'Supply the pinned local Wrangler manifest for native R2.',
  timeout: 45_000,
}, async t => {
  assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal));
  const runtime = createRequire(runtimeManifest);
  assert.equal(runtime('./package.json').version, '4.168.0');
  const { Miniflare } = runtime('miniflare');
  const projectId = 'existing-project-resume';
  const projectPath = '/api/latex/projects/' + projectId;
  const directory = await mkdtemp(join(tmpdir(), 'latex-project-parts-'));
  const databasePath = join(directory, 'account.sqlite');
  const sessions = openLatexAccountSessions(databasePath, Date.now);
  function actor(subject, verifiedEmail) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const session = sessions.completeLogin(token, { issuer: 'https://identity-resume.invalid', subject, displayName: subject,
      ...(verifiedEmail && { verifiedEmail, authoritativeEmail: true }) }, { state });
    const principal = sessions.principal(session);
    const { accountId } = principal;
    const checkpointOwner = accountCheckpointOwner(session, principal);
    return { accountId, checkpointOwner, headers: { Origin: site, Cookie: '__Host-strata-latex-session=' + session,
      'X-Strata-Checkpoint-Owner': checkpointOwner } };
  }
  const owner = actor('Writer');
  const editor = actor('Attachment editor');
  const otherLogin = actor('Attachment editor');
  const invitedEmail = 'removed-editor@resume.invalid';
  const revoked = actor('Removed editor', invitedEmail);
  sessions.close();
  assert.equal(otherLogin.accountId, editor.accountId);
  assert.notEqual(otherLogin.checkpointOwner, editor.checkpointOwner);
  const seed = blankLatexAccountStarter('Existing paper');
  const store = openLatexCloudStore(databasePath);
  const { receipt: initial } = store.provisionProject({ projectId, ownerId: owner.accountId, title: 'Existing paper', payload: seed,
    members: [{ accountId: editor.accountId, role: 'editor' }] });
  store.close();
  const controlKey = randomBytes(32);
  const identity = { authorizationUrl() { assert.fail('Unexpected authentication flow'); }, exchangeCode() { assert.fail('Unexpected exchange'); } };
  const account = createLatexAccountServer({ databasePath, identity, siteOrigin: site, apiOrigin: api,
    privateAssets: { projectIds: [projectId], trackWrites: true, controlKey, intentKey: randomBytes(32) } });
  let worker;
  let peer;
  let ledger;
  const doc = new Y.Doc();
  t.after(async () => {
    peer?.terminate();
    await worker?.dispose();
    ledger?.close();
    doc.destroy();
    account.closeRooms();
    await new Promise(done => account.close(done));
    await rm(directory, { recursive: true, force: true });
  });
  account.listen(0, '127.0.0.1');
  await once(account, 'listening');
  const loopback = 'http://127.0.0.1:' + account.address().port;
  peer = new WebSocket(loopback.replace('http:', 'ws:') + '/api/latex/rooms/' + projectId, { headers: editor.headers });
  const ready = Promise.withResolvers();
  peer.on('message', (data, binary) => {
    if (binary) return;
    const event = JSON.parse(data);
    if (event.type === 'checkpoint-ready') ready.resolve(event);
  });
  await once(peer, 'open', { signal: t.signal });
  peer.send(Buffer.from('Strata/checkpoint-v1'));
  const proof = await ready.promise;
  assert.equal(proof.checkpointOwner, editor.checkpointOwner);
  assert.equal(proof.privateAssets, true);
  assert.equal(proof.revision, 1);
  const room = { project: { id: projectId, role: 'editor' }, connection: {
    getStatus: () => peer.readyState === WebSocket.OPEN ? 'synced' : 'closed', checkpoint: { getCapability: () => proof },
  } };

  let workerOrigin;
  async function startWorker(resume) {
    await worker?.dispose();
    worker = new Miniflare(await workerOptions(directory, loopback, controlKey, { resume }));
    workerOrigin = await worker.ready;
  }
  const call = (path, init = {}, who = editor) => fetch(new URL(path, path.startsWith(payload) ? workerOrigin : loopback),
    { ...init, headers: { ...who.headers, ...init.headers }, redirect: 'error' });
  const bytes = new Uint8Array(11_000_000).fill(215);
  const digest = data => createHash('sha256').update(data).digest('hex');
  const fullDigest = digest(bytes);
  const writes = [];
  const reservations = [];
  const progress = [];
  const lookups = [];
  let losePartReply = false;
  let loseLookup = false;
  const request = async (path, init) => {
    if (path.endsWith('/parts') && !init.method && loseLookup) {
      loseLookup = false;
      return new Response(null, { status: 404 });
    }
    const response = await call(path, init);
    if (path.endsWith('/private-assets/uploads')) {
      assert.ok(response.ok);
      const { uploadId } = await response.clone().json();
      reservations.push({ operation: init.headers['Idempotency-Key'], uploadId, manifest: JSON.parse(init.body) });
    }
    if (path.endsWith('/parts') && !init.method) lookups.push(response.status);
    if (path.startsWith(payload) && init.method === 'PUT') {
      assert.equal(response.status, 204);
      writes.push({ path, bytes: init.body.size });
      if (losePartReply && path.endsWith('/parts/0')) {
        losePartReply = false;
        throw new Error('The stored part reply was lost.');
      }
    }
    return response;
  };
  function upload(path, restartScope) {
    const operations = new Map();
    const additions = { [path]: bytes };
    return () => stageAccountPrivateAssets(room, additions, { operations, signal: t.signal, request, restartScope,
      onProgress: value => progress.push({ path, bytes: value.read }) });
  }
  const partPath = uploadId => payload + 'uploads/' + uploadId + '/parts';
  const permanentKey = uploadId => 'staged/' + uploadId;
  const scratchObjects = async () => (await (await worker.getR2Bucket('PRIVATE_UPLOAD_PARTS')).list()).objects;
  const putPart = (location, index, who) => {
    const data = bytes.subarray(index * privateAssetUploadPartBytes, (index + 1) * privateAssetUploadPartBytes);
    return call(location + '/' + index, { method: 'PUT', body: data,
      headers: { 'Content-Type': 'application/octet-stream; sha256=' + digest(data) } }, who);
  };

  await startWorker(false);
  const [legacy] = Object.values(await upload('whole-body.bin')());
  assert.deepEqual(lookups, [404]);
  assert.deepEqual(writes, [{ path: payload + 'uploads/' + legacy.assetId, bytes: bytes.byteLength }]);
  assert.equal((await scratchObjects()).length, 0);

  await startWorker(true);
  const name = 'table.bin';
  const retry = upload(name);
  losePartReply = true;
  await assert.rejects(retry(), { code: 'private-asset-upload', path: name });
  const reservation = reservations.at(-1);
  const parts = partPath(reservation.uploadId);
  const [{ size: initialPartBytes, version: firstVersion }] = await scratchObjects();
  assert.equal(initialPartBytes, privateAssetUploadPartBytes);
  assert.equal((await (await worker.getR2Bucket('PRIVATE_PAYLOADS')).head(permanentKey(reservation.uploadId))), null);
  assert.equal(digest(bytes), fullDigest);

  await startWorker(true);
  assert.equal((await scratchObjects())[0].version, firstVersion);
  const preflight = await fetch(new URL(parts + '/1', workerOrigin), { method: 'OPTIONS', headers: { Origin: site,
    'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type, x-strata-checkpoint-owner' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), site);
  for (const other of [owner, otherLogin]) {
    assert.equal((await call(parts, {}, other)).status, 404);
    assert.equal((await putPart(parts, 1, other)).status, 404);
  }
  loseLookup = true;
  await assert.rejects(retry(), { code: 'private-asset-upload', path: name });
  assert.equal(writes.length, 2, 'the ambiguous part lookup must not send more bytes');
  assert.equal((await scratchObjects()).length, 1);
  const { [name]: reference } = await retry();
  assert.equal(reference.sha256, fullDigest);
  assert.equal(reference.assetId, reservation.uploadId);
  assert.deepEqual(reservations.slice(1), [reservation, reservation, reservation]);
  assert.deepEqual(writes.slice(1), [{ path: parts + '/0', bytes: privateAssetUploadPartBytes },
    { path: parts + '/1', bytes: bytes.byteLength - privateAssetUploadPartBytes }]);
  assert.ok(progress.some(step => step.path === name && step.bytes === privateAssetUploadPartBytes));
  for (let attempt = 0; (await scratchObjects()).length && attempt < 15; attempt++) await wait(50);
  assert.equal((await scratchObjects()).length, 0);
  const permanent = await worker.getR2Bucket('PRIVATE_PAYLOADS');
  const original = await permanent.get(permanentKey(reference.assetId));
  assert.equal(digest(Buffer.from(await original.arrayBuffer())), fullDigest);
  assert.match(original.etag, /^[a-f0-9]{32}$/u);

  const invite = await call(projectPath + '/invitations', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'invite-attachment-editor' },
    body: JSON.stringify({ email: invitedEmail, role: 'editor' }),
  }, owner);
  assert.equal(invite.status, 201);
  const { invitation: { token } } = await invite.json();
  assert.equal((await call('/api/latex/invitations/accept', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }) }, revoked)).status, 200);
  const sharing = await call(projectPath + '/sharing', {}, owner);
  assert.equal(sharing.status, 200);
  const revokedMember = (await sharing.json()).members.find(member => member.id === accountProjectMemberId(projectId, revoked.accountId));
  assert.equal(revokedMember.role, 'editor');
  const uploadRevoked = await call(projectPath + '/private-assets/uploads', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'revoked-editor-parts', 'X-Strata-Expected-Revision': '1' },
    body: JSON.stringify({ ...reservation.manifest, path: 'revoked.bin' }),
  }, revoked);
  assert.equal(uploadRevoked.status, 201);
  const revokedParts = partPath((await uploadRevoked.json()).uploadId);
  assert.equal((await putPart(revokedParts, 0, revoked)).status, 204);
  const membership = projectPath + '/sharing/members/' + revokedMember.removalId;
  assert.equal((await call(membership, { method: 'DELETE' }, owner)).status, 204);
  assert.equal((await call(projectPath, {}, revoked)).status, 404);
  assert.equal((await call(revokedParts, {}, revoked)).status, 404);
  assert.equal((await putPart(revokedParts, 1, revoked)).status, 404);
  assert.equal((await call(revokedParts, { method: 'POST' }, revoked)).status, 404);
  assert.equal((await scratchObjects()).length, 1);

  losePartReply = true;
  const stale = upload('stale.bin');
  await assert.rejects(stale(), { code: 'private-asset-upload', path: 'stale.bin' });
  const staleParts = partPath(reservations.at(-1).uploadId);
  const attemptCount = reservations.length;
  const writeCount = writes.length;
  const current = await call(projectPath + '/snapshot');
  assert.equal(current.status, 200);
  assert.deepEqual(new Uint8Array(await current.arrayBuffer()), seed);
  Y.applyUpdate(doc, seed);
  const projectFiles = doc.getMap('files');
  const main = projectFiles.get('main.tex').toString();
  projectFiles.set(name, reference);
  projectFiles.set('whole-body.bin', legacy);
  const saved = await call(projectPath + '/snapshot', { method: 'PUT', body: Y.encodeStateAsUpdate(doc), headers: {
    'Content-Type': 'application/vnd.strata.yjs-covered-update', 'Idempotency-Key': 'save-resumed-ordinary-asset', 'X-Strata-Expected-Revision': '1',
  } });
  assert.equal(saved.status, 200);
  const head = await call(projectPath);
  assert.equal(head.status, 200);
  const { snapshotId, revision } = await head.json();
  assert.equal(revision, initial.snapshotRevision + 1);
  assert.notEqual(snapshotId, initial.snapshotId);
  const latest = await call(projectPath + '/snapshot');
  const reopened = new Y.Doc();
  try {
    Y.applyUpdate(reopened, new Uint8Array(await latest.arrayBuffer()));
    assert.equal(reopened.getMap('files').get('main.tex').toString(), main);
    assert.deepEqual(reopened.getMap('files').get(name), reference);
    assert.equal(reopened.getMap('files').has('stale.bin'), false);
    assert.equal(reopened.getMap('files').has('revoked.bin'), false);
  } finally { reopened.destroy(); }
  const failure = await stale().then(() => assert.fail('An old reservation cannot start against the new base.'), error => error);
  assert.equal(failure.code, 'private-asset-upload-base-changed');
  assert.equal(failure.path, 'stale.bin');
  assert.deepEqual(failure.restartScope, { projectId, checkpointOwner: editor.checkpointOwner });
  assert.equal((await call(staleParts)).status, 404);
  assert.equal((await putPart(staleParts, 1)).status, 404);
  assert.equal((await call(staleParts, { method: 'POST' })).status, 404);
  assert.equal(reservations.length, attemptCount);
  assert.equal(writes.length, writeCount);
  assert.equal((await scratchObjects()).length, 2);

  const { 'stale.bin': restarted } = await upload('stale.bin', failure.restartScope)();
  assert.equal(reservations.length, attemptCount + 1);
  assert.notEqual(reservations.at(-1).uploadId, reservations.at(-2).uploadId);
  assert.equal(reservations.at(-1).manifest.snapshotId, snapshotId);
  assert.equal(restarted.sha256, fullDigest);
  projectFiles.set('stale.bin', restarted);
  const restartedSave = await call(projectPath + '/snapshot', { method: 'PUT', body: Y.encodeStateAsUpdate(doc), headers: {
    'Content-Type': 'application/vnd.strata.yjs-covered-update', 'Idempotency-Key': 'save-restarted-ordinary-asset',
    'X-Strata-Expected-Revision': String(revision),
  } });
  assert.equal(restartedSave.status, 200);
  const finalHead = await call(projectPath).then(response => response.json());
  assert.equal(finalHead.revision, revision + 1);
  const last = await call(projectPath + '/snapshot');
  const lastDoc = new Y.Doc();
  try {
    Y.applyUpdate(lastDoc, new Uint8Array(await last.arrayBuffer()));
    const finalFiles = lastDoc.getMap('files');
    assert.deepEqual([...finalFiles.keys()].sort(), ['main.tex', 'stale.bin', name, 'whole-body.bin'].sort());
    assert.equal(finalFiles.get('main.tex').toString(), main);
    assert.deepEqual(finalFiles.get(name), reference);
    assert.deepEqual(finalFiles.get('whole-body.bin'), legacy);
    assert.deepEqual(finalFiles.get('stale.bin'), restarted);
  } finally { lastDoc.destroy(); }

  const readPath = payload + 'projects/' + projectId + '/assets/' + reference.assetId + '/versions/' + finalHead.snapshotId + '?' +
    new URLSearchParams({ path: name, revision: String(finalHead.revision), scope: 'current' });
  const readback = await call(readPath);
  assert.equal(readback.status, 200);
  assert.equal(readback.headers.get('etag'), '"' + original.etag + '"');
  assert.equal(digest(Buffer.from(await readback.arrayBuffer())), fullDigest);
  ledger = new DatabaseSync(databasePath, { readOnly: true });
  const settled = ledger.prepare('SELECT settled_count FROM latex_private_asset_write_tracking WHERE object_id = ?');
  assert.equal(settled.get(reference.assetId).settled_count, 1);
  assert.equal(settled.get(restarted.assetId).settled_count, 1);
  assert.equal(ledger.prepare('SELECT count(*) AS n FROM latex_private_asset_write_attempts').get().n, 0);
});
