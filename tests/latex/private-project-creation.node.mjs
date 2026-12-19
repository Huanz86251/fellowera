import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import { latexMcpProjectCreateScope } from '../../scripts/latex-account-mcp-authorization.mjs';
import { createPrivateAssetAuthority } from '../../scripts/latex-account-private-assets.mjs';
import { latexPrivateCreationClosedAttemptSchema } from '../../scripts/latex-account-private-creation.mjs';
import { inspectClosedPrivateStagePart, latexAccountPrivateReclamationReport } from '../../scripts/latex-account-private-reclamation-report.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, accountSessionDigest, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { preparePrivateStageClosure } from '../../scripts/latex-account-private-stage-closure.mjs';
import { blankLatexAccountStarter } from '../../scripts/latex-account-starter.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { privateAssetMaxBytes, privateAssetUploadProgressPath, privateAssetWriteReceiptHeader } from '../../src/latex/privateAssetReference.js';
import { snapshot } from '../../src/latex/project.js';
import { chineseAcademicFontReference, publicFontReference } from '../../src/latex/publicFont.js';
import assetWorker from '../../tools/latex-private-assets-worker.mjs';

const resource = 'https://account.private-create.invalid/mcp';
const siteOrigin = 'https://workbench.private-create.invalid';
const apiOrigin = new URL(resource).origin;
const projectCreationPath = '/api/latex/projects/private-creation/';
const clientId = 'private-creation-sdk';
const otherClientId = 'existing-creation-client';
const redirectUri = 'https://client.private-create.invalid/return';
const title = 'Private attachments at first save';
const text = '\\documentclass{article}\r\n\\begin{document}\r\nCalibration results 🧪\r\n\\end{document}\r\n';
const texts = [{ path: 'main.tex', text }, { path: 'chapter/空.txt', text: '' }];
const bytesOfFirstAsset = 20_527_304;
const totalAssetBytes = 41_054_608;
const sha = (value, encoding = 'hex') => createHash('sha256').update(value).digest(encoding);
const manifest = {
  title, main: 'main.tex', engine: 'xelatex', folders: ['figures', 'chapter'], regenerateBibliography: true,
  files: [
    ...texts.map(({ path, text }) => ({ path, kind: 'text', bytes: Buffer.byteLength(text), sha256: sha(text) })),
    { path: 'figures/variance-a.png', kind: 'asset', bytes: bytesOfFirstAsset,
      sha256: '270c8fed9aca9fbceb1adea271a10b1b86068972260a14d65e12d1d445906649' },
    { path: 'figures/variance-b.png', kind: 'asset', bytes: bytesOfFirstAsset,
      sha256: '2bb2f1b8121536c4d61a1d7401407e95bc972b760b2b139ee8ac63201532f13d' },
  ],
};

function harness(t, { enabled = true, quota = false, trackWrites = false, cimd = false, initialTime = 1_800_000_000_000 } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-private-creation-'));
  const databasePath = join(directory, 'account.sqlite');
  let time = initialTime;
  const now = () => time;
  const sessions = openLatexAccountSessions(databasePath, now);
  function browser(subject) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const sessionToken = sessions.completeLogin(token, { issuer: 'https://identity.private-create.invalid', subject, displayName: subject }, { state });
    const principal = sessions.principal(sessionToken);
    assert.ok(principal);
    const checkpointOwner = accountCheckpointOwner(sessionToken, principal);
    return { credential: { kind: 'browser', sessionToken, checkpointOwner }, principal };
  }
  const owner = browser('Fixture author');
  const other = browser('Unselected account');
  const privateAssets = { controlKey: randomBytes(32), intentKey: randomBytes(32), projectIds: ['known-project'], trackWrites };
  const authority = createPrivateAssetAuthority(privateAssets, { now, audience: apiOrigin });
  const clients = [clientId, otherClientId].map(clientId => ({ clientId, name: clientId, redirectUris: [redirectUri] }));
  const options = { now, privateAssetAuthority: authority, mcpOAuthGrants: { resource, clientIds: [clientId, otherClientId],
    clientRedirects: clients, cimd } };
  const policy = { accountIds: [owner.principal.accountId], nativeClientIds: [clientId],
    maxPendingOwnerBytes: quota ? 100_000_000 : 55_000_000, maxPendingServiceBytes: 100_000_000 };
  const quotaUsagePilot = quota ? { accountIds: policy.accountIds, enforce: true } : undefined;
  const store = openLatexCloudStore(databasePath, { ...options, ...(enabled && { privateCreationPilot: policy }), quotaUsagePilot });
  const db = new DatabaseSync(databasePath);
  t.after(() => { db.close(); store.close(); sessions.close(); rmSync(directory, { recursive: true, force: true }); });
  const authorization = store.mcpOAuthGrants.authorization;
  function oauth(account, { canCreate = true, projectId, client = clientId, metadata } = {}) {
    const codeVerifier = randomBytes(32).toString('base64url');
    const { requestId } = authorization.start({ clientId: client, redirectUri, resource, scope: 'review:read offline_access',
      responseType: 'code', codeChallenge: sha(codeVerifier, 'base64url'), codeChallengeMethod: 'S256' }, metadata);
    const projects = projectId ? [projectId] : [];
    const { confirmation } = authorization.open(requestId, account.credential.sessionToken,
      { projectIds: projects, allowAllProjects: !projectId, allowProjectCreate: canCreate });
    const { code } = authorization.decide(requestId, account.credential.sessionToken, { confirmation, decision: 'approve',
      projectIds: projects, allProjects: !projectId, allowProjectCreate: canCreate && !projectId });
    return authorization.exchange({ clientId: client, redirectUri, resource, code, codeVerifier }, metadata);
  }
  function managed(token, use, target = store) {
    return target.mcpOAuthGrants.authorization.authenticate(token, resource, (scope) => use({ kind: 'oauth', scope }), latexMcpProjectCreateScope);
  }
  function projectCounts() {
    const counts = db.prepare(`SELECT (SELECT count(*) FROM latex_projects) AS projects,
      (SELECT count(*) FROM latex_snapshots) AS snapshots,
      (SELECT count(*) FROM latex_project_creations) AS receipts,
      (SELECT count(*) FROM latex_private_assets) AS assets,
      (SELECT count(*) FROM latex_private_asset_snapshot_refs) AS refs,
      (SELECT count(*) FROM latex_private_creation_projects) AS enabled`).get();
    return { ...counts };
  }
  return { owner, other, browser, now, advance(ms) { time += ms; }, sessions, store, db, projectCounts, oauth, authorization, managed,
    privateAssets, policy, databasePath, clients, quotaUsagePilot,
    reopenWithoutTracking() {
      const compatible = createPrivateAssetAuthority({ ...privateAssets, trackWrites: false }, { now, audience: apiOrigin });
      return openLatexCloudStore(databasePath, { ...options, privateAssetAuthority: compatible, privateCreationPilot: policy, quotaUsagePilot });
    },
    reopen() { return openLatexCloudStore(databasePath, options); } };
}

function provider(projection) {
  return { key: 'staged/' + projection.uploadId, bytes: projection.bytes, sha256: projection.sha256,
    r2Version: 'test-provider-' + projection.uploadId, etag: projection.sha256.slice(0, 32) };
}

function finishPart(send, projected, metadata = provider(projected)) {
  const authorized = send({ action: 'authorize-confirm', uploadId: projected.uploadId });
  assert.ok(authorized?.intent);
  return send({ action: 'commit-upload', uploadId: projected.uploadId, intent: authorized.intent, observed: metadata });
}

function finalizeInput(stage, operationId) {
  return { stageId: stage.stageId, operationId, texts };
}

function createSizedProject(store, credential, operationId, targetBytes) {
  const creation = store.privateProjectCreation;
  const attachmentBytes = targetBytes - manifest.files[0].bytes;
  const piece = Math.floor(attachmentBytes / 3);
  const stage = creation.reserve(credential, { operationId, manifest: { ...manifest, title: operationId, files: [
    ...manifest.files.slice(0, 2), { ...manifest.files[2], bytes: piece }, { ...manifest.files[3], bytes: piece },
    { path: 'figures/variance-c.png', kind: 'asset', bytes: attachmentBytes - 2 * piece, sha256: sha('third synthetic fixture') },
  ] } });
  for (const part of stage.uploads) assert.ok(finishPart(action => creation.uploadDecision(credential, action), part));
  return creation.commit(credential, finalizeInput(stage, operationId));
}

test('keeps admitted upload progress across routine browser credential rotation', async t => {
  const f = harness(t, { trackWrites: true });
  const { principal, credential } = f.owner;
  const dayMs = 24 * 60 * 60_000;
  f.advance(dayMs - 10_000);
  const known = 'known-project';
  const { receipt } = f.store.provisionProject({ projectId: known, ownerId: principal.accountId, title: 'Existing source', members: [],
    payload: blankLatexAccountStarter('Existing source') });
  const bytes = 'Existing attachment tracked across the session rollover';
  const ordinary = f.store.privateAssets.reserveUpload(principal, accountSessionDigest(credential.sessionToken), known, 1,
    'existing-attachment', { path: 'figure.bin', byteLength: bytes.length, sha256: sha(bytes), snapshotId: receipt.snapshotId });
  const staged = f.store.privateProjectCreation.reserve(credential, { operationId: 'first-save-attachment',
    manifest: { ...manifest, folders: ['figures'], files: [manifest.files[0],
      { path: 'figures/figure.bin', kind: 'asset', bytes: bytes.length, sha256: sha(bytes) }] } });
  const listener = createLatexAccountServer({
    databasePath: f.databasePath, now: f.now, siteOrigin, apiOrigin, privateAssets: f.privateAssets, privateCreationPilot: f.policy,
    identity: { authorizationUrl() { assert.fail('Unexpected sign-in.'); }, exchangeCode() { assert.fail('Unexpected sign-in.'); } },
  });
  listener.listen(0, '127.0.0.1');
  t.after(() => { listener.closeRooms(); listener.closeAllConnections(); return new Promise(done => listener.close(done)); });
  await once(listener, 'listening');
  const endpoint = 'http://127.0.0.1:' + listener.address().port;
  const signed = { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + credential.sessionToken,
    'X-Strata-Checkpoint-Owner': credential.checkpointOwner };
  const transferId = 'b'.repeat(48);
  const targets = [ordinary.uploadId, staged.uploads[0].uploadId];
  const read = (id, Cookie) => fetch(endpoint + privateAssetUploadProgressPath(id, transferId), { headers: { ...signed, Cookie } });
  for (const uploadId of targets) {
    const update = await fetch(endpoint + '/_internal/latex/private-assets', { method: 'POST',
      headers: { ...signed, 'Content-Type': 'application/json', Authorization: 'Bearer ' + f.privateAssets.controlKey.toString('base64url') },
      body: JSON.stringify({ action: 'report-upload-progress', uploadId, transferId, bytes: 9 }),
    });
    assert.equal(update.status, 204);
    assert.deepEqual(await (await read(uploadId, signed.Cookie)).json(), { value: 9 });
  }
  f.advance(20_000);
  const session = await fetch(endpoint + '/api/latex/auth/session?include=account-profile', { headers: signed });
  assert.equal(session.status, 200);
  assert.equal((await session.json()).checkpointOwner, credential.checkpointOwner);
  const rotated = session.headers.getSetCookie().find(value => value.startsWith('__Host-strata-latex-session=')).split(';')[0];
  assert.notEqual(signed.Cookie, rotated);
  f.advance(5 * 60_000 + 1);
  for (const uploadId of targets) {
    assert.equal((await read(uploadId, signed.Cookie)).status, 404);
    const progress = await read(uploadId, rotated);
    assert.equal(progress.status, 200);
    assert.deepEqual(await progress.json(), { value: 9 });
  }
});

test('opt-in Worker tracks named and OAuth writes until the provider settles', { timeout: 15_000 }, async t => {
  const f = harness(t, { trackWrites: true });
  const identity = { authorizationUrl() { assert.fail('Unexpected sign-in transport.'); },
    exchangeCode() { assert.fail('Unexpected sign-in transport.'); } };
  let backend;
  let endpoint;
  async function stop() {
    if (!backend?.listening) return;
    backend.closeRooms();
    await new Promise(resolve => { backend.close(resolve); backend.closeAllConnections(); });
  }
  async function start() {
    backend = createLatexAccountServer({ databasePath: f.databasePath, now: f.now, identity, siteOrigin, apiOrigin,
      enableMcp: true, mcpOAuthClients: f.clients, privateAssets: f.privateAssets, privateCreationPilot: f.policy });
    backend.listen(0, '127.0.0.1');
    await once(backend, 'listening');
    endpoint = 'http://127.0.0.1:' + backend.address().port;
  }
  t.after(stop);
  await start();
  const { credential, principal } = f.owner;
  const known = 'known-project';
  const { receipt } = f.store.provisionProject({ projectId: known, ownerId: principal.accountId, title: 'Known source', members: [],
    payload: blankLatexAccountStarter('Known source') });
  const fixture = Buffer.from('Deterministic provider content');
  const hash = sha(fixture);
  const reservation = f.store.privateAssets.reserveUpload(principal, accountSessionDigest(credential.sessionToken), known, 1,
    'tracked-source-attachment', { path: 'figure.bin', byteLength: fixture.length, sha256: hash, snapshotId: receipt.snapshotId });
  const token = f.oauth(f.owner).access_token;
  const part = { path: 'figures/figure.bin', kind: 'asset', bytes: fixture.length, sha256: hash };
  const stage = f.managed(token, current => f.store.privateProjectCreation.reserve(current,
    { operationId: 'tracked-private-source', manifest: { ...manifest, folders: ['figures'], files: [manifest.files[0], part] } }));
  const uploadId = reservation.uploadId;
  const detached = stage.uploads[0].uploadId;
  const attempts = f.db.prepare('SELECT receipt FROM latex_private_asset_write_attempts WHERE object_id = ? ORDER BY receipt');
  const tracked = f.db.prepare(`SELECT settled_count AS count, last_settled_at AS at
    FROM latex_private_asset_write_tracking WHERE object_id = ?`);
  const receipts = id => attempts.all(id).map(({ receipt }) => receipt);
  const open = id => receipts(id).length;
  const ledger = id => ({ ...tracked.get(id) });
  assert.deepEqual(ledger(uploadId), { count: 0, at: null });
  assert.deepEqual(ledger(detached), { count: 0, at: null });

  const proof = 'Bearer ' + f.privateAssets.controlKey.toString('base64url');
  const signed = { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + credential.sessionToken,
    'X-Strata-Checkpoint-Owner': credential.checkpointOwner };
  const native = { Authorization: 'Bearer ' + token };
  const browserUpload = '/api/latex/payload/uploads/' + uploadId;
  const nativeUpload = '/api/latex/payload/mcp/uploads/' + detached;
  const bucket = new Map();
  const writeReceiptMetadata = 'fellowera-write-receipt';
  let physicalWrites = 0;
  let providerUnavailable = false;
  let unobservedObject;
  let settlementUnavailable = false;
  const settlements = [];
  const env = { PRIVATE_ASSETS_ENABLED: '1', PRIVATE_ASSETS_NATIVE_MCP_ENABLED: '1', PRIVATE_ASSETS_TRACK_WRITES: '1',
    WORKBENCH_ORIGIN: siteOrigin, ACCOUNT_CONTROL_ORIGIN: apiOrigin, PRIVATE_ASSETS_CONTROL_KEY: proof.slice(7),
    ACCOUNT: { async fetch(request) {
      const body = await request.text();
      assert.ok(body.length < 500);
      const action = JSON.parse(body);
      if (action.action === 'finish-upload') {
        settlements.push(action);
        if (settlementUnavailable) return new Response(null, { status: 503 });
      }
      return fetch(endpoint + new URL(request.url).pathname, {
        method: request.method, headers: request.headers, body, signal: request.signal,
      });
    } },
    PRIVATE_PAYLOADS: {
      async head(key) { return bucket.get(key); },
      async put(key, body, options) {
        assert.equal(options.onlyIf.get('If-None-Match'), '*');
        assert.equal(options.sha256, hash);
        assert.ok(open(key.slice('staged/'.length)) > 0, 'SQLite records the attempt before provider I/O');
        assert.deepEqual(Buffer.from(await new Response(body).arrayBuffer()), fixture);
        physicalWrites++;
        if (bucket.has(key)) return null;
        const version = { key, version: 'isolated-' + physicalWrites, etag: 'a'.repeat(32), size: fixture.length,
          checksums: { sha256: Uint8Array.from(Buffer.from(hash, 'hex')) }, customMetadata: options.customMetadata };
        if (providerUnavailable) {
          unobservedObject = version;
          throw new Error('Provider transport closed without an outcome');
        }
        bucket.set(key, version);
        return version;
      },
    },
  };
  function put(path, headers) {
    return assetWorker.fetch(new Request(apiOrigin + path, { method: 'PUT', body: fixture,
      headers: { ...headers, 'Content-Length': String(fixture.length) } }), env);
  }
  function confirm(path, headers) {
    return assetWorker.fetch(new Request(apiOrigin + path + '/confirm', { method: 'POST', headers }), env);
  }
  assert.equal((await put(browserUpload, signed)).status, 204);
  assert.equal(open(uploadId), 0);
  assert.deepEqual(ledger(uploadId), { count: 1, at: f.now() });
  assert.equal((await confirm(browserUpload, signed)).status, 200);
  assert.equal((await put(browserUpload, signed)).status, 204);
  assert.equal(physicalWrites, 1, 'a confirmed retry only checks the exact existing object');

  providerUnavailable = true;
  assert.equal((await put(nativeUpload, native)).status, 503);
  assert.equal(open(detached), 1);
  const [unobservedNativeReceipt] = receipts(detached);
  assert.deepEqual(ledger(detached), { count: 0, at: null });
  await stop();
  await start();
  assert.equal(open(detached), 1, 'an unknown result survives service restart');
  providerUnavailable = false;
  settlementUnavailable = true;
  assert.equal((await put(nativeUpload, native)).status, 503, 'the provider stored the upload before its settlement callbacks failed');
  settlementUnavailable = false;
  const readOnlyToken = f.oauth(f.owner, { canCreate: false }).access_token;
  assert.equal((await confirm(nativeUpload, { Authorization: 'Bearer ' + readOnlyToken })).status, 404);
  assert.equal(open(detached), 2);
  assert.deepEqual(ledger(detached), { count: 0, at: null });
  assert.equal((await confirm(nativeUpload, native)).status, 200);
  assert.deepEqual(receipts(detached), [unobservedNativeReceipt], 'confirmation settles only the write stored by the provider');
  assert.deepEqual(ledger(detached), { count: 1, at: f.now() });
  assert.equal(physicalWrites, 3);
  assert.ok(settlements.every(({ outcome }) => outcome === 'settled'));

  const callback = (body, headers = {}) => fetch(endpoint + '/_internal/latex/private-assets', {
    method: 'POST', headers: { Origin: siteOrigin, 'Content-Type': 'application/json', Authorization: proof, ...headers },
    body: JSON.stringify(body),
  });
  const last = settlements.at(-1);
  assert.equal((await callback(last, { Authorization: '' })).status, 404);
  assert.equal((await callback(last)).status, 204, 'the trusted Worker can repeat its completion without a live user session');
  assert.equal(ledger(detached).count, 1);
  assert.equal(open(detached), 1);

  const uncertain = f.store.privateAssets.reserveUpload(principal, accountSessionDigest(credential.sessionToken), known, 1,
    'uncertain-source-attachment', { path: 'later.bin', byteLength: fixture.length, sha256: hash, snapshotId: receipt.snapshotId }).uploadId;
  const transferId = 'a'.repeat(48);
  const progressPath = privateAssetUploadProgressPath(uncertain, transferId);
  const progressReport = { action: 'report-upload-progress', uploadId: uncertain, transferId, bytes: 9 };
  const progressRequest = (headers = signed) => fetch(endpoint + progressPath, { headers });
  const otherBrowser = f.other.credential;
  assert.equal((await progressRequest()).status, 204);
  assert.equal((await callback(progressReport, { ...signed, Authorization: '' })).status, 404);
  assert.equal((await callback({ ...progressReport, bytes: fixture.length + 1 }, signed)).status, 404);
  assert.equal((await callback(progressReport, signed)).status, 204);
  assert.equal((await callback({ ...progressReport, bytes: 3 }, signed)).status, 204);
  assert.deepEqual(await (await progressRequest()).json(), { value: 9 });
  assert.equal((await progressRequest({ ...signed, Cookie: '__Host-strata-latex-session=' + otherBrowser.sessionToken })).status, 404);
  assert.equal((await progressRequest({ ...signed, Cookie: '__Host-strata-latex-session=' + otherBrowser.sessionToken,
    'X-Strata-Checkpoint-Owner': otherBrowser.checkpointOwner })).status, 204);
  assert.equal(open(uncertain), 0, 'progress alone does not journal a provider write');
  const uncertainPath = '/api/latex/payload/uploads/' + uncertain;
  providerUnavailable = true;
  for (let attempt = 0; attempt < 4; attempt++) assert.equal((await put(uncertainPath, signed)).status, 503);
  const outstanding = receipts(uncertain);
  assert.equal(outstanding.length, 4);
  const writeReceipt = unobservedObject.customMetadata?.[writeReceiptMetadata];
  assert.ok(outstanding.includes(writeReceipt));
  assert.equal((await callback({ action: 'finish-upload', uploadId: uncertain, writeReceipt,
    outcome: 'input-incomplete', inputBytes: fixture.length })).status, 404, 'all offered bytes cannot establish an incomplete attempt');
  assert.equal(open(uncertain), 4);
  assert.equal((await put(uncertainPath, signed)).status, 503);
  assert.equal(physicalWrites, 7, 'the bound prevents another provider PUT');
  // Model exact bytes later becoming visible after a provider response was lost.
  bucket.set(unobservedObject.key, unobservedObject);
  assert.equal((await put(uncertainPath, signed)).status, 204);
  assert.equal(physicalWrites, 7, 'a read-only retry can recover access without adding a fifth write');

  const receiptHeaders = { ...signed, [privateAssetWriteReceiptHeader]: writeReceipt };
  const authorized = await callback({ action: 'authorize-confirm', uploadId: uncertain }, receiptHeaders);
  assert.equal(authorized.status, 200);
  assert.deepEqual(receipts(uncertain), outstanding, 'authorization ignores the receipt header');
  const { intent } = await authorized.json();
  const observed = { key: unobservedObject.key, bytes: fixture.length, sha256: hash,
    r2Version: unobservedObject.version, etag: unobservedObject.etag };
  const commit = { action: 'commit-upload', uploadId: uncertain, intent, observed };
  const other = f.other.credential;
  assert.equal((await callback(commit, { ...receiptHeaders, Authorization: '' })).status, 404);
  assert.equal((await callback(commit, { ...receiptHeaders, Cookie: '__Host-strata-latex-session=' + other.sessionToken,
    'X-Strata-Checkpoint-Owner': other.checkpointOwner })).status, 404);
  assert.equal((await callback({ ...commit, observed: { ...observed, key: 'staged/' + detached } }, receiptHeaders)).status, 404);

  assert.equal((await callback(commit, signed)).status, 200, 'a legacy commit confirms without a receipt');
  assert.equal((await callback(commit, { ...signed, [privateAssetWriteReceiptHeader]: 'malformed' })).status, 200);
  assert.equal((await callback(commit, { ...signed, [privateAssetWriteReceiptHeader]: unobservedNativeReceipt })).status, 200);
  assert.deepEqual(receipts(detached), [unobservedNativeReceipt]);
  assert.deepEqual(receipts(uncertain), outstanding);
  assert.deepEqual(ledger(uncertain), { count: 0, at: null });

  const confirmedAt = f.now();
  assert.equal((await confirm(uncertainPath, signed)).status, 200);
  f.advance(1);
  assert.equal((await callback(commit, receiptHeaders)).status, 200);
  const remaining = outstanding.filter(receipt => receipt !== writeReceipt);
  assert.deepEqual(receipts(uncertain), remaining);
  assert.deepEqual(ledger(uncertain), { count: 1, at: confirmedAt });
  f.store.deleteProject(principal, { projectId: known, expectedRevision: 1, operationId: 'retire-tracked-project' });
  assert.deepEqual(receipts(uncertain), remaining, 'project deletion leaves unresolved provider work intact');
  assert.equal(f.db.prepare('SELECT state FROM latex_private_asset_retirements WHERE object_id = ?').get(uncertain).state, 'pending-observed');
});

test('detached reservations and initial snapshot promotion share the exact 100 MB quota transaction', (t) => {
  const f = harness(t, { quota: true });
  const store = f.store;
  const creation = store.privateProjectCreation;
  const { credential, principal } = f.owner;
  const read = () => store.readProjectQuota(principal);
  const textBytes = texts.reduce((bytes, entry) => bytes + Buffer.byteLength(entry.text), 0);
  assert.throws(() => store.readProjectQuota(f.other.principal), { code: 'access-denied' });
  function reserve(operationId, input) {
    return creation.reserve(credential, { operationId, manifest: input });
  }
  function confirm(stage) {
    for (const part of stage.uploads) assert.ok(finishPart(action => creation.uploadDecision(credential, action), part));
  }
  const firstStage = reserve('quota-first', manifest);
  assert.equal(read().detachedPendingBytes, totalAssetBytes);
  confirm(firstStage);
  const first = creation.commit(credential, finalizeInput(firstStage, 'quota-first'));
  assert.equal(read().totalBytes, totalAssetBytes + textBytes);
  assert.equal(read().detachedPendingBytes, 0);

  const assetsToFill = 100_000_000 - read().totalBytes - textBytes;
  const secondManifest = { ...manifest, title: 'Remaining project capacity', files: [
    ...manifest.files.slice(0, 2),
    { ...manifest.files[2], bytes: Math.floor(assetsToFill / 2) },
    { ...manifest.files[3], bytes: Math.ceil(assetsToFill / 2) },
  ] };
  const secondStage = reserve('quota-to-exactly-100', secondManifest);
  assert.equal(read().totalBytes, 100_000_000 - textBytes);
  assert.deepEqual(reserve('quota-to-exactly-100', secondManifest), secondStage);
  confirm(secondStage);
  const second = creation.commit(credential, finalizeInput(secondStage, 'quota-to-exactly-100'));
  const full = read();
  assert.equal(full.totalBytes, 100_000_000);
  assert.equal(full.detachedPendingBytes, 0);
  assert.equal(full.projects.find(project => project.id === first.projectId).state, 'kept');
  assert.equal(full.projects.find(project => project.id === second.projectId).state, 'temporary');

  const oneExtraByte = { ...manifest, title: 'Over allowance', files: [manifest.files[0], { ...manifest.files[2], bytes: 1 }] };
  assert.throws(() => reserve('one-extra-byte', oneExtraByte), { code: 'account-quota-limit' });
  assert.deepEqual(read(), full);
  assert.equal(f.projectCounts().projects, 2);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM latex_private_creation_stages').get().n, 2);

  const deleteRequest = { projectId: first.projectId, operationId: 'delete-one-and-hold-its-assets', expectedRevision: 1 };
  store.deleteProject(principal, deleteRequest);
  store.deleteProject(principal, deleteRequest);
  const retired = read();
  assert.equal(retired.projects.length, 1);
  assert.equal(retired.pendingReleaseBytes, totalAssetBytes);
  assert.equal(retired.totalBytes, full.totalBytes - textBytes);
  assert.equal(retired.releaseCoverage, 'complete');
});

function byteBoundaryProject(text) {
  const texts = ['main.tex', 'copy.txt'].map(path => ({ path, text }));
  const manifest = { title: 'Account quota boundary', main: 'main.tex', engine: 'pdflatex', files: [
    ...texts.map(({ path, text }) => ({ path, kind: 'text', bytes: Buffer.byteLength(text), sha256: sha(text) })),
    ...[33_554_432, 33_554_432, 32_891_133].map((bytes, i) =>
      ({ path: 'asset-' + i + '.bin', kind: 'asset', bytes, sha256: sha('Synthetic asset ' + i) })),
  ] };
  return { manifest, texts };
}

test('checks unique source bytes before reserving a detached copy that would exceed quota', t => {
  const { store, owner: { credential, principal }, db, projectCounts } = harness(t, { quota: true });
  const creation = store.privateProjectCreation;
  const operationId = 'byte-boundary';
  const snapshot = () => store.readProjectQuota(principal);
  const before = snapshot();
  assert.throws(() => creation.reserve(credential, { operationId, manifest: byteBoundaryProject('界\n').manifest }),
    { code: 'account-quota-limit' });
  assert.deepEqual(snapshot(), before);
  assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_creation_stages').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM latex_private_creation_parts').get().n, 0);
  assert.equal(projectCounts().projects, 0);

  const { manifest, texts } = byteBoundaryProject('界');
  const stage = creation.reserve(credential, { operationId, manifest });
  assert.equal(snapshot().detachedPendingBytes, 99_999_997);
  for (const part of stage.uploads) finishPart(action => creation.uploadDecision(credential, action), part);
  const input = { stageId: stage.stageId, operationId, texts };
  const project = creation.commit(credential, input);
  assert.equal(snapshot().totalBytes, 100_000_000);
  assert.equal(snapshot().detachedPendingBytes, 0);
  assert.deepEqual(creation.commit(credential, input), project);
});

test('rechecks quota during detached promotion when another reservation uses the remaining space', t => {
  const { store, owner: { credential, principal }, db, projectCounts } = harness(t, { quota: true });
  const creation = store.privateProjectCreation;
  const operationId = 'byte-boundary-race';
  const { manifest, texts } = byteBoundaryProject('界');
  const stage = creation.reserve(credential, { operationId, manifest });
  for (const part of stage.uploads) finishPart(action => creation.uploadDecision(credential, action), part);
  creation.reserve(credential, { operationId: 'concurrent-byte', manifest: {
    title: 'Concurrent detached reservation', main: 'main.tex', engine: 'pdflatex', files: [
      { path: 'main.tex', kind: 'text', bytes: 1, sha256: sha('x') },
      { path: 'one.bin', kind: 'asset', bytes: 1, sha256: sha(Uint8Array.of(0)) },
    ],
  } });
  const before = store.readProjectQuota(principal);
  assert.equal(before.totalBytes, 99_999_998);
  assert.equal(before.detachedPendingBytes, before.totalBytes);
  const pending = creation.reserve(credential, { operationId, manifest });
  assert.ok(pending.uploads.every(part => part.ready));
  const counts = projectCounts();
  assert.equal(counts.projects, 0);
  const committed = db.prepare('SELECT promoted_project_id FROM latex_private_creation_stages WHERE id=?');
  const input = { stageId: stage.stageId, operationId, texts };
  for (const attempt of [1, 2]) {
    assert.throws(() => creation.commit(credential, input), { code: 'account-quota-limit' });
    assert.equal(committed.get(stage.stageId).promoted_project_id, null, 'attempt ' + attempt);
    assert.deepEqual(projectCounts(), counts);
    assert.deepEqual(store.readProjectQuota(principal), before);
    assert.deepEqual(creation.reserve(credential, { operationId, manifest }), pending);
  }
});

test('the browser HTTP boundary creates one enrolled project after both signed confirmations', { timeout: 15_000 }, async (t) => {
  const f = harness(t);
  const identity = { authorizationUrl() { assert.fail('Unexpected sign-in transport.'); },
    exchangeCode() { assert.fail('Unexpected sign-in transport.'); } };
  async function listen(privateCreationPilot) {
    const server = createLatexAccountServer({ databasePath: f.databasePath, now: f.now, identity, siteOrigin, apiOrigin,
      privateAssets: f.privateAssets, privateCreationPilot });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(done => { server.closeRooms(); server.close(done); server.closeAllConnections(); }));
    return (path, options) => fetch('http://127.0.0.1:' + server.address().port + path, options);
  }
  function headers(actor) {
    return { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + actor.credential.sessionToken,
      'X-Strata-Checkpoint-Owner': actor.credential.checkpointOwner };
  }
  const owner = headers(f.owner);
  const outsider = headers(f.other);
  const request = await listen(f.policy);
  const control = await listen(undefined);
  const operationId = 'browser-private-zip';
  function post(path, body, account = owner, send = request) {
    return send(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operationId, ...account },
      body: JSON.stringify(body) });
  }
  const reservePath = projectCreationPath + 'reserve';
  const commitPath = projectCreationPath + 'commit';
  const accountPath = '/api/latex/auth/session?include=checkpoint-owner';
  const session = (who, send = request) => send(accountPath, { headers: who }).then(response => response.json());
  assert.equal((await session(owner)).privateProjectCreation, true);
  assert.equal((await session(outsider)).privateProjectCreation, undefined);
  assert.equal((await session(owner, control)).privateProjectCreation, undefined);
  assert.equal((await post(reservePath, { manifest }, owner, control)).status, 404);
  assert.equal((await post(reservePath, { manifest }, { Origin: siteOrigin })).status, 401);
  assert.equal((await post(reservePath, { manifest }, outsider)).status, 404);
  assert.equal((await post(reservePath, { manifest }, { ...owner, Origin: 'https://another.invalid' })).status, 403);
  assert.equal((await post(reservePath, { manifest }, { ...owner, Authorization: 'Bearer separate-transport' })).status, 404);
  assert.equal((await post(reservePath, { manifest }, { ...owner, 'X-Strata-Checkpoint-Owner': outsider['X-Strata-Checkpoint-Owner'] })).status, 409);
  assert.equal((await post(reservePath + '?unrelated=1', { manifest })).status, 404);
  assert.equal((await post(reservePath, { manifest, operationId: 'ambiguous-operation' })).status, 400);
  assert.equal((await post(reservePath, { manifest: 'x'.repeat(768 * 1024) })).status, 413);
  const preflight = await request(reservePath, { method: 'OPTIONS', headers: { Origin: siteOrigin,
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type, idempotency-key, x-strata-checkpoint-owner' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), siteOrigin);

  const reserved = await post(reservePath, { manifest });
  assert.equal(reserved.status, 200);
  const stage = await reserved.json();
  assert.equal(stage.status, 'reserved');
  assert.equal(stage.uploads.length, 2);
  assert.deepEqual(await (await post(reservePath, { manifest })).json(), stage);
  const finish = { stageId: stage.stageId, texts };
  assert.equal((await post(commitPath, finish, outsider)).status, 404);
  assert.equal((await post(commitPath, finish)).status, 409);
  assert.equal(f.projectCounts().projects, 0);

  const controlPath = '/_internal/latex/private-assets';
  const proof = { Authorization: 'Bearer ' + f.privateAssets.controlKey.toString('base64url') };
  for (const upload of stage.uploads) {
    const body = { action: 'authorize-confirm', uploadId: upload.uploadId };
    assert.equal((await post(controlPath, body)).status, 404);
    assert.equal((await post(controlPath, body, { ...outsider, ...proof })).status, 404);
    const approved = await post(controlPath, body, { ...owner, ...proof });
    assert.equal(approved.status, 200);
    const { intent } = await approved.json();
    const finalized = await post(controlPath, { ...body, action: 'commit-upload', intent, observed: provider(upload) }, { ...owner, ...proof });
    assert.equal(finalized.status, 200);
    assert.equal((await finalized.json()).assetId, upload.uploadId);
    assert.equal(f.projectCounts().projects, 0);
  }
  const [first, duplicate] = await Promise.all([post(commitPath, finish), post(commitPath, finish)]);
  assert.equal(first.status, 201);
  assert.equal(duplicate.status, 201);
  const created = await first.json();
  assert.deepEqual(await duplicate.json(), created);
  assert.equal(f.projectCounts().projects, 1);
  assert.equal(f.projectCounts().refs, 2);
  const projectPath = '/api/latex/projects/' + created.projectId;
  const current = await request(projectPath, { headers: owner }).then(response => response.json());
  assert.equal(current.privateAssets, true);
  assert.equal(current.revision, 1);
  const storage = await request(projectPath + '/storage', { headers: owner }).then(response => response.json());
  assert.equal(storage.retainedDownloads, true);
  const list = await request(projectPath + '/snapshots', { headers: owner }).then(response => response.json());
  assert.equal(list.versions[0].snapshotId, current.snapshotId);
  const retiredStage = await post(controlPath, { action: 'authorize-upload', uploadId: stage.uploads[0].uploadId }, { ...owner, ...proof });
  assert.equal(retiredStage.status, 404);
  const reservedAgain = await post(reservePath, { manifest });
  assert.deepEqual(await reservedAgain.json(), { stageId: stage.stageId, expiresAt: stage.expiresAt, status: 'committed', uploads: [] });

  const expiringManifest = { ...manifest, files: [manifest.files[0], manifest.files[2]] };
  const expiringRequest = { manifest: expiringManifest };
  const expiryKey = 'browser-expiring-stage';
  const expiryOwner = { ...owner, 'Idempotency-Key': expiryKey };
  const expiring = await post(reservePath, expiringRequest, expiryOwner);
  assert.equal(expiring.status, 200);
  const expiringStage = await expiring.json();
  f.advance(Date.parse(expiringStage.expiresAt) - f.now());
  const otherSession = headers(f.browser('Fixture author'));
  for (const [actor, status, error] of [[outsider, 404, 'not-found'], [otherSession, 409, 'operation-conflict']]) {
    const hidden = await post(reservePath, expiringRequest, { ...actor, 'Idempotency-Key': expiryKey });
    assert.equal(hidden.status, status);
    assert.deepEqual(await hidden.json(), { error });
  }
  const changed = { ...expiringManifest, files: [{ ...expiringManifest.files[0], sha256: sha('Changed source') }, expiringManifest.files[1]] };
  const mismatch = await post(reservePath, { manifest: changed }, expiryOwner);
  assert.equal(mismatch.status, 409);
  assert.deepEqual(await mismatch.json(), { error: 'operation-conflict' });
  for (const exact of [expiringManifest, { ...expiringManifest, files: [...expiringManifest.files].reverse() }]) {
    const expired = await post(reservePath, { manifest: exact }, expiryOwner);
    assert.equal(expired.status, 410);
    assert.deepEqual(await expired.json(), { error: 'private-creation-stage-expired' });
  }
  const expiredCommit = await post(commitPath, { stageId: expiringStage.stageId, texts: texts.slice(0, 1) }, expiryOwner);
  assert.equal(expiredCommit.status, 404);
  assert.deepEqual(await expiredCommit.json(), { error: 'not-found' });
  const newCopy = await post(reservePath, expiringRequest, { ...owner, 'Idempotency-Key': 'browser-explicit-fresh-copy' });
  assert.equal(newCopy.status, 200);
  assert.notEqual((await newCopy.json()).stageId, expiringStage.stageId);
  assert.equal(f.projectCounts().projects, 1);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM latex_private_creation_stages').get().n, 3);
  const replayAfterExpiry = await post(commitPath, finish);
  assert.equal(replayAfterExpiry.status, 201);
  assert.deepEqual(await replayAfterExpiry.json(), created);
});

test('signed quota decisions require preview and confirmation and protect the recovery window', async (t) => {
  const f = harness(t, { quota: true });
  const quotaPath = '/api/latex/project-quota';
  const identity = { authorizationUrl() { assert.fail('Unexpected sign-in transport.'); },
    exchangeCode() { assert.fail('Unexpected sign-in transport.'); } };
  const service = createLatexAccountServer({ databasePath: f.databasePath, now: f.now, identity, siteOrigin, apiOrigin,
    privateAssets: f.privateAssets, privateCreationPilot: f.policy, quotaUsagePilot: f.quotaUsagePilot });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => new Promise(done => { service.closeRooms(); service.close(done); service.closeAllConnections(); }));
  let browser = f.owner;
  function call(input, { actor = browser, path = quotaPath, includeOrigin = true, checkpoint = actor?.credential.checkpointOwner } = {}) {
    const headers = { ...(includeOrigin && { Origin: siteOrigin }), ...(actor && {
      Cookie: '__Host-strata-latex-session=' + actor.credential.sessionToken, 'X-Strata-Checkpoint-Owner': checkpoint,
    }) };
    const request = input === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    };
    return fetch('http://127.0.0.1:' + service.address().port + path, request);
  }
  async function json(response, status) {
    const result = await response;
    assert.equal(result.status, status);
    return result.json();
  }
  const create = (operationId, targetBytes) => createSizedProject(f.store, browser.credential, operationId, targetBytes);
  const older = create('existing-manuscript', 20_000_000);
  const thesis = create('large-thesis', 70_000_000);
  const byId = (quota, id) => quota.projects.find(project => project.id === id);
  const read = () => json(call(), 200);
  const start = await read();
  assert.equal(start.policyEnabled, true);
  assert.equal(start.totalBytes, 90_000_000);
  const sessionPath = '/api/latex/auth/session?include=checkpoint-owner';
  assert.equal((await json(call(undefined, { path: sessionPath }), 200)).projectQuotaAvailable, true);
  assert.equal((await json(call(undefined, { path: sessionPath, actor: f.other }), 200)).projectQuotaAvailable, undefined);
  assert.equal(byId(start, older.projectId).state, 'kept');
  assert.equal(byId(start, thesis.projectId).state, 'temporary');
  assert.equal(byId(start, thesis.projectId).title, 'large-thesis');
  assert.equal(byId(start, thesis.projectId).ownerPriority, null);
  assert.equal(byId(start, thesis.projectId).retainedDownloads, true);
  const nominate = { type: 'nominate', projectId: thesis.projectId };
  const preview = { intent: 'preview', action: nominate };
  await json(call(preview, { actor: null }), 401);
  await json(call(preview, { actor: f.other }), 404);
  await json(call(preview, { includeOrigin: false }), 403);
  await json(call(preview, { checkpoint: f.other.credential.checkpointOwner }), 409);
  await json(call(undefined, { checkpoint: f.other.credential.checkpointOwner }), 409);
  await json(call({ ...preview, action: { ...nominate, unknown: 'extra' } }), 400);
  const proposed = await json(call(preview), 200);
  assert.equal(proposed.kind, 'preview');
  assert.equal(proposed.keptBytes, 70_000_000);
  assert.equal(byId(await read(), thesis.projectId).state, 'temporary');
  const confirm = { intent: 'confirm', action: nominate, operationId: 'confirm-thesis-quota',
    expectedGeneration: proposed.generation, previewToken: proposed.token };
  assert.equal((await json(call(confirm), 200)).replayed, false);
  assert.equal((await json(call(confirm), 200)).replayed, true);
  assert.equal((await json(call({ ...confirm, previewToken: '1'.repeat(64) }), 409)).kind, 'operation-conflict');
  const short = create('short-manuscript-after-nomination', 1_000_000);
  const selected = await read();
  const deadline = byId(selected, older.projectId).expiresAt;
  assert.equal(deadline - f.now(), 30 * 86_400_000);
  assert.equal(selected.nominatedProjectId, thesis.projectId);
  assert.equal(byId(selected, short.projectId).state, 'temporary');
  const unpin = { type: 'nominate', projectId: null };
  const beforeExpiry = await json(call({ intent: 'preview', action: unpin }), 200);
  f.advance(30 * 86_400_000);
  browser = f.browser('Fixture author');
  const atExpiry = await read();
  assert.equal(byId(atExpiry, older.projectId).state, 'recovery');
  assert.equal(byId(atExpiry, older.projectId).recoveryUntil - deadline, 7 * 86_400_000);
  assert.ok((await json(call(undefined, { path: '/api/latex/projects/' + older.projectId + '/snapshots' }), 200))
    .versions.some(version => version.isHead));
  assert.equal((await json(call({ intent: 'confirm', action: unpin, operationId: 'unpin-thesis-quota',
    expectedGeneration: beforeExpiry.generation, previewToken: beforeExpiry.token }), 409)).kind, 'preview-stale');
  const restore = { type: 'restore', projectId: older.projectId, priority: 0 };
  assert.equal((await json(call({ intent: 'preview', action: restore }), 200)).reason, 'restore-needs-kept-space');
  const actualUnpin = await json(call({ intent: 'preview', action: unpin }), 200);
  assert.equal((await json(call({ intent: 'confirm', action: unpin, operationId: 'unpin-thesis-quota',
    expectedGeneration: actualUnpin.generation, previewToken: actualUnpin.token }), 200)).kind, 'applied');
  const canRestore = await json(call({ intent: 'preview', action: restore }), 200);
  assert.equal(canRestore.kind, 'preview');
  assert.equal((await json(call({ intent: 'confirm', action: restore, operationId: 'restore-older-manuscript',
    expectedGeneration: canRestore.generation, previewToken: canRestore.token }), 200)).kind, 'applied');
  const restored = byId(await read(), older.projectId);
  assert.equal(restored.state, 'kept');
  assert.equal(restored.expiresAt, undefined);
  f.advance(7 * 86_400_000);
  browser = f.browser('Fixture author');
  const later = await read();
  assert.equal(byId(later, older.projectId).state, 'kept');
  assert.equal(byId(later, short.projectId).state, 'purge-due');
  assert.equal(later.totalBytes, 91_000_000);
});

test('owner deletion reallocates verified kept space before the remaining project expires', t => {
  const f = harness(t, { quota: true });
  const { store, db, owner: { principal, credential } } = f;
  const waiting = createSizedProject(store, credential, 'waiting-manuscript', 20_000_000);
  const kept = createSizedProject(store, credential, 'nominated-manuscript', 70_000_000);
  const action = { type: 'nominate', projectId: kept.projectId };
  const preview = store.previewProjectQuotaChange(principal, action);
  assert.equal(store.applyProjectQuotaChange(principal, { action, expectedGeneration: preview.generation,
    previewToken: preview.token, operationId: 'nominate-before-deletion' }).kind, 'applied');
  const waitingPhase = db.prepare(`SELECT state, temporary_since AS temporarySince, recovery_days AS recoveryDays, generation
    FROM latex_project_lifecycle_projects WHERE project_id=?`);
  const tombstone = db.prepare('SELECT revision, operation_id AS operationId FROM latex_deleted_projects WHERE project_id=?');
  const retired = db.prepare('SELECT project_id FROM latex_private_asset_retirement_projects WHERE project_id=?');
  const previous = waitingPhase.get(waiting.projectId);
  assert.equal(previous.state, 'temporary');
  f.advance(30 * 86_400_000 - 1);
  const deletion = { projectId: kept.projectId, expectedRevision: 1, operationId: 'delete-nominated-manuscript' };

  db.exec(`CREATE TRIGGER refuse_quota_sync BEFORE UPDATE ON latex_project_lifecycle_projects
    WHEN NEW.state = 'kept' AND OLD.state = 'temporary'
    BEGIN SELECT RAISE(ABORT, 'fixture refused quota synchronization'); END`);
  assert.throws(() => store.deleteProject(principal, deletion), /fixture refused quota synchronization/u);
  assert.equal(tombstone.get(kept.projectId), undefined);
  assert.equal(retired.get(kept.projectId), undefined);
  assert.equal(store.readHead(principal, { projectId: kept.projectId }, { expectedRevision: 1 }).revision, 1);
  assert.deepEqual(waitingPhase.get(waiting.projectId), previous);
  db.exec('DROP TRIGGER refuse_quota_sync');

  store.deleteProject(principal, deletion);
  const promoted = waitingPhase.get(waiting.projectId);
  assert.deepEqual({ ...promoted }, { state: 'kept', temporarySince: null, recoveryDays: null, generation: previous.generation + 1 });
  assert.deepEqual({ ...tombstone.get(kept.projectId) }, { revision: 1, operationId: deletion.operationId });
  assert.ok(retired.get(kept.projectId));
  store.deleteProject(principal, deletion);
  assert.deepEqual(waitingPhase.get(waiting.projectId), promoted);
  assert.throws(() => store.deleteProject(principal, { ...deletion, expectedRevision: 2 }), { code: 'operation-conflict' });

  f.advance(1);
  const after = store.readProjectQuota(principal);
  assert.equal(after.nominatedProjectId, null);
  assert.equal(after.keptBytes, 20_000_000);
  assert.equal(after.pendingReleaseBytes, 70_000_000 - manifest.files[0].bytes);
  assert.equal(after.projects[0].state, 'kept');
  assert.equal(after.projects[0].expiresAt, undefined);
});

test('explicit owner deletion stays available while another quota index is unavailable', t => {
  const f = harness(t, { quota: true });
  const { store, db, owner: { principal, credential } } = f;
  const remaining = createSizedProject(store, credential, 'remaining-manuscript', 11_000_000);
  const deleting = createSizedProject(store, credential, 'deleting-manuscript', 40_000_000);
  const { snapshotId } = store.readHead(principal, { projectId: remaining.projectId }, { expectedRevision: 1 }).snapshot;
  db.prepare('DELETE FROM latex_quota_inline_snapshots WHERE snapshot_id=?').run(snapshotId);
  const deletion = { projectId: deleting.projectId, expectedRevision: 1, operationId: 'delete-with-incomplete-index' };
  store.deleteProject(principal, deletion);
  store.deleteProject(principal, deletion);
  assert.equal(db.prepare('SELECT operation_id FROM latex_deleted_projects WHERE project_id=?').get(deleting.projectId).operation_id,
    deletion.operationId);
  assert.equal(db.prepare('SELECT state FROM latex_project_lifecycle_projects WHERE project_id=?').get(remaining.projectId).state,
    'temporary');
  assert.throws(() => store.readProjectQuota(principal), { code: 'quota-source-unavailable' });
});

test('deleting kept space leaves a project already in recovery read-only', t => {
  const f = harness(t, { quota: true });
  const { store, owner: { principal, credential } } = f;
  const recovering = createSizedProject(store, credential, 'recovering-manuscript', 11_000_000);
  const kept = createSizedProject(store, credential, 'kept-manuscript', 40_000_000);
  f.advance(30 * 86_400_000);
  const phaseBeforeDeletion = store.readProjectQuota(principal).projects.find(project => project.id === recovering.projectId);
  assert.equal(phaseBeforeDeletion.state, 'recovery');
  store.deleteProject(principal, { projectId: kept.projectId, expectedRevision: 1, operationId: 'delete-after-cutoff' });
  const quota = store.readProjectQuota(principal);
  assert.deepEqual(quota.projects, [phaseBeforeDeletion]);
  assert.equal(quota.keptBytes, 0);
  assert.equal(store.quotaRoomAccess(recovering.projectId), false);
});

test('standard managed import keeps old tool schemas and confirms each detached upload under current OAuth', { timeout: 15_000 }, async (t) => {
  const f = harness(t);
  const identity = { authorizationUrl() { assert.fail('Unexpected login redirect.'); },
    exchangeCode() { assert.fail('Unexpected login callback.'); } };
  const backend = createLatexAccountServer({ databasePath: f.databasePath, now: f.now, identity, siteOrigin, apiOrigin,
    enableMcp: true, mcpOAuthClients: f.clients, privateAssets: f.privateAssets, privateCreationPilot: f.policy });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  const endpoint = 'http://127.0.0.1:' + backend.address().port;
  const sdk = [];
  t.after(async () => {
    await Promise.all(sdk.map(client => client.close()));
    backend.closeRooms();
    await new Promise(done => { backend.close(done); backend.closeAllConnections(); });
  });
  async function connect(token) {
    const client = new Client({ name: 'Isolated private-project creation check', version: '1.0.0' });
    sdk.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }));
    return client;
  }
  const token = f.oauth(f.owner).access_token;
  const existingToken = f.oauth(f.owner, { client: otherClientId }).access_token;
  const current = await connect(token);
  const existing = await connect(existingToken);
  const allowedTools = (await current.listTools()).tools;
  const legacyTools = (await existing.listTools()).tools;
  const prepare = allowedTools.find(({ name }) => name === 'prepare_project_import');
  const create = allowedTools.find(({ name }) => name === 'create_project');
  assert.equal(prepare.inputSchema.type, 'object');
  assert.equal(create.inputSchema.type, 'object');
  assert.match(JSON.stringify(create.inputSchema), /staged-files/u);
  assert.ok(legacyTools.some(({ name, inputSchema }) => name === 'create_project' && !JSON.stringify(inputSchema).includes('staged-files')));
  assert.equal(legacyTools.some(({ name }) => name === 'prepare_project_import'), false);

  const extraTexts = Array.from({ length: 115 }, (_, index) => ({ path: `chapter/additional-notes-about-this-staged-manuscript-${index}.txt`, text: '' }));
  const manifestWithNotes = { ...manifest, publicFont: chineseAcademicFontReference, files: [...manifest.files,
    ...extraTexts.map(({ path }) => ({ path, kind: 'text', bytes: 0, sha256: sha('') }))] };
  const operationId = 'native-mcp-private-import';
  const input = { operationId, manifest: manifestWithNotes };
  assert.ok(Buffer.byteLength(JSON.stringify(input)) > 16_384, 'the larger named import tool admission is exercised');
  const reservation = await current.callTool({ name: 'prepare_project_import', arguments: input });
  assert.ok(!reservation.isError, JSON.stringify(reservation.content));
  const stage = reservation.structuredContent;
  assert.equal(stage.uploads.length, 2);
  assert.equal(f.projectCounts().projects, 0);
  const finish = { operationId, template: { kind: 'staged-files', stageId: stage.stageId, texts: [...texts, ...extraTexts] } };
  const early = await current.callTool({ name: 'create_project', arguments: finish });
  assert.equal(early.isError, true);

  const proof = 'Bearer ' + f.privateAssets.controlKey.toString('base64url');
  function control(body, bearer = token, extra = {}) {
    return fetch(endpoint + '/_internal/latex/private-assets', { method: 'POST', headers: {
      Authorization: proof, 'Content-Type': 'application/json', 'X-FellowEra-Mcp-Access-Token': bearer, ...extra,
    }, body: JSON.stringify(body) });
  }
  for (const upload of stage.uploads) {
    assert.equal(upload.uploadUrl, apiOrigin + '/api/latex/payload/mcp/uploads/' + upload.uploadId);
    assert.equal(upload.confirmUrl, upload.uploadUrl + '/confirm');
    const ask = { action: 'authorize-confirm', uploadId: upload.uploadId };
    assert.equal((await control(ask, existingToken)).status, 404);
    assert.equal((await control(ask, token, { Origin: siteOrigin })).status, 404);
    assert.equal((await control(ask, token, { Authorization: 'Bearer unrelated-proof' })).status, 404);
    const authorization = await control(ask);
    assert.equal(authorization.status, 200);
    const { intent } = await authorization.json();
    assert.equal((await control({ ...ask, action: 'commit-upload', intent, observed: provider(upload) })).status, 200);
  }
  assert.equal(f.projectCounts().projects, 0);
  const complete = await current.callTool({ name: 'create_project', arguments: finish });
  assert.ok(!complete.isError, JSON.stringify(complete.content));
  assert.equal(complete.structuredContent.actor.mcpClient.name, clientId);
  assert.equal(new URL(complete.structuredContent.url).origin, siteOrigin);
  assert.equal(complete.structuredContent.revision, 1);
  const doc = new Y.Doc();
  try {
    const { payload } = f.db.prepare('SELECT payload FROM latex_snapshots WHERE project_id=? AND revision=1').get(complete.structuredContent.projectId);
    Y.applyUpdate(doc, payload);
    assert.equal(snapshot(doc).publicFont, chineseAcademicFontReference);
  } finally { doc.destroy(); }
  const repeat = await current.callTool({ name: 'create_project', arguments: finish });
  assert.equal(complete.structuredContent.replayed, false);
  assert.deepEqual(repeat.structuredContent, { ...complete.structuredContent, replayed: true });
  assert.equal(f.projectCounts().projects, 1);
  assert.equal(f.projectCounts().refs, 2);
  assert.equal((await control({ action: 'authorize-upload', uploadId: stage.uploads[0].uploadId })).status, 404);
});

const nativeClientSetting = 'FELLOWERA_LATEX_PRIVATE_CREATION_MCP_CLIENT_IDS';

function privateCreationLauncher(f) {
  const directory = dirname(f.databasePath);
  const controlFile = join(directory, 'control.key');
  const intentFile = join(directory, 'intent.key');
  writeFileSync(controlFile, f.privateAssets.controlKey, { mode: 0o600 });
  writeFileSync(intentFile, f.privateAssets.intentKey, { mode: 0o600 });
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(`
    import dns from 'node:dns/promises';
    import https from 'node:https';
    import { syncBuiltinESMExports } from 'node:module';
    dns.Resolver = class { constructor() { throw new Error('Unexpected outbound DNS from launcher.'); } };
    https.request = () => { throw new Error('Unexpected outbound HTTPS from launcher.'); };
    syncBuiltinESMExports();
  `);
  const cli = fileURLToPath(new URL('../../scripts/latex-account-server.mjs', import.meta.url));
  return {
    args: ['--import', networkGuard, cli],
    env: {
      NODE_NO_WARNINGS: '1', GOOGLE_CLIENT_ID: 'synthetic-client', GOOGLE_CLIENT_SECRET: 'synthetic-secret',
      STRATA_LATEX_ACCOUNT_DB: f.databasePath,
      STRATA_LATEX_ACCOUNT_ORIGIN: siteOrigin, STRATA_LATEX_ACCOUNT_API_ORIGIN: apiOrigin, STRATA_LATEX_MCP_PREVIEW: '1',
      FELLOWERA_LATEX_MCP_OAUTH_CLIENTS: JSON.stringify(f.clients), FELLOWERA_LATEX_MCP_OAUTH_CIMD: '1',
      FELLOWERA_LATEX_PRIVATE_ASSETS_PROJECTS: JSON.stringify(f.privateAssets.projectIds),
      FELLOWERA_LATEX_PRIVATE_ASSETS_CONTROL_KEY_FILE: controlFile, FELLOWERA_LATEX_PRIVATE_ASSETS_INTENT_KEY_FILE: intentFile,
      FELLOWERA_LATEX_PRIVATE_CREATION_ACCOUNTS: JSON.stringify(f.policy.accountIds),
      FELLOWERA_LATEX_PRIVATE_CREATION_MAX_PENDING_OWNER_BYTES: '1048576',
      FELLOWERA_LATEX_PRIVATE_CREATION_MAX_PENDING_SERVICE_BYTES: '2097152',
    },
  };
}

test('normal account CLI rejects invalid staged client profiles before SQLite creation', t => {
  const f = harness(t, { enabled: false });
  const launcher = privateCreationLauncher(f);
  const databasePath = join(dirname(f.databasePath), 'unopened.sqlite');
  const configured = { STRATA_LATEX_ACCOUNT_DB: databasePath, FELLOWERA_LATEX_MCP_OAUTH_CIMD: '0',
    [nativeClientSetting]: JSON.stringify([clientId]) };
  const cimd = { ...configured, FELLOWERA_LATEX_MCP_OAUTH_CIMD: '1' };
  const nativeError = new RegExp(nativeClientSetting, 'u');
  const cases = [
    [{ ...configured, FELLOWERA_LATEX_PRIVATE_ASSETS_PROJECTS: undefined,
      FELLOWERA_LATEX_PRIVATE_ASSETS_CONTROL_KEY_FILE: undefined, FELLOWERA_LATEX_PRIVATE_ASSETS_INTENT_KEY_FILE: undefined },
    /requires the private attachment project selection/u],
    [{ ...configured, FELLOWERA_LATEX_PRIVATE_CREATION_ACCOUNTS: undefined }, /FELLOWERA_LATEX_PRIVATE_CREATION_ACCOUNTS/u],
    [{ ...configured, STRATA_LATEX_MCP_PREVIEW: '0' }, /requires standard MCP OAuth/u],
    [{ ...configured, FELLOWERA_LATEX_MCP_OAUTH_CLIENTS: undefined }, /requires standard MCP OAuth/u],
    [{ ...configured, [nativeClientSetting]: '["https://cimd.private-create.invalid/client.json"]' }, nativeError],
    ...['[', '[]', '[null]', '["*"]', JSON.stringify([clientId, clientId]), JSON.stringify([clientId.toUpperCase()])].map(
      value => [{ ...configured, [nativeClientSetting]: value }, nativeError]),
    ...['http://cimd.private-create.invalid/client.json', 'https://cimd.private-create.invalid/',
      'https://cimd.private-create.invalid/client.json#x', 'https://cimd.private-create.invalid/a/%2e%2e/client.json',
      'https://127.0.0.1/client.json'].map(value => [{ ...cimd, [nativeClientSetting]: JSON.stringify([value]) }, nativeError]),
    [{ ...cimd, [nativeClientSetting]: JSON.stringify(Array.from({ length: 129 }, (_, n) =>
      'https://cimd.private-create.invalid/client-' + n + '.json')) }, nativeError],
  ];
  for (const [settings, error] of cases) {
    const result = spawnSync(process.execPath, launcher.args, {
      env: { ...launcher.env, ...settings },
      encoding: 'utf8', timeout: 4000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, error);
    assert.equal(existsSync(databasePath), false);
  }
});

test('normal account CLI enables staged discovery only for exact approved registered and CIMD OAuth clients', { timeout: 15_000 }, async t => {
  const f = harness(t, { enabled: false, cimd: true, initialTime: Date.now() });
  const launcher = privateCreationLauncher(f);
  // Fixture grants represent two already verified metadata documents. The launcher never fetches them.
  function metadataGrant(id) {
    return f.oauth(f.owner, { client: id, metadata: { clientId: id, name: 'Fixture CIMD client',
      redirectUris: new Set([redirectUri]), authMethod: 'none', canRefresh: true } }).access_token;
  }
  const metadataId = 'https://Client.private-create.invalid/client.json';
  const approvedStatic = f.oauth(f.owner).access_token;
  const approvedMetadata = metadataGrant(metadataId);
  const unlistedMetadata = metadataGrant(metadataId.toLowerCase());
  const unlistedStatic = f.oauth(f.owner, { client: otherClientId }).access_token;
  const unselectedAccount = f.oauth(f.other).access_token;
  const withoutCreate = f.oauth(f.owner, { canCreate: false }).access_token;
  const loopbackHost = '127.0.0.1';

  async function checkProfile(clientIds, cases) {
    const portProbe = createServer();
    portProbe.listen(0, loopbackHost);
    await once(portProbe, 'listening');
    const port = portProbe.address().port;
    await new Promise((resolve, reject) => portProbe.close(error => error ? reject(error) : resolve()));
    const service = spawn(process.execPath, launcher.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...launcher.env, STRATA_LATEX_ACCOUNT_PORT: String(port),
        ...(clientIds && { [nativeClientSetting]: JSON.stringify(clientIds) }),
      },
    });
    const output = createInterface({ input: service.stdout });
    const closed = once(service, 'close');
    service.stderr.setEncoding('utf8');
    let diagnostics = '';
    service.stderr.on('data', value => { diagnostics += value; });
    try {
      const [startup] = await Promise.race([
        once(output, 'line', { signal: AbortSignal.timeout(5000) }),
        closed.then(() => assert.fail(diagnostics)),
      ]);
      assert.equal(startup, 'FellowEra LaTeX accounts on ' + loopbackHost + ':' + port);
      const endpoint = new URL('http://' + loopbackHost + ':' + port + '/mcp');
      const browserSession = await fetch(new URL('/api/latex/auth/session?include=checkpoint-owner', endpoint), {
        headers: { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + f.owner.credential.sessionToken },
      });
      assert.equal(browserSession.status, 200);
      assert.equal((await browserSession.json()).privateProjectCreation, true);
      for (const [label, token, staged, create] of cases) {
        const client = new Client({ name: 'CLI staged import discovery check', version: '1.0.0' });
        try {
          await client.connect(new StreamableHTTPClientTransport(endpoint, {
            requestInit: { headers: { Authorization: 'Bearer ' + token } },
          }));
          const { tools } = await client.listTools();
          const schema = tools.find(tool => tool.name === 'create_project')?.inputSchema;
          assert.equal(Boolean(schema), create, label);
          assert.equal(tools.some(tool => tool.name === 'prepare_project_import'), staged, label);
          assert.equal(Boolean(schema && JSON.stringify(schema).includes('staged-files')), staged, label);
        } finally { await client.close(); }
      }
    } finally {
      output.close();
      service.kill('SIGTERM');
      const [code, signal] = await closed;
      assert.deepEqual([code, signal], [0, null], diagnostics);
    }
  }

  await checkProfile(undefined, [
    ['registered OAuth with launcher default', approvedStatic, false, true],
    ['CIMD OAuth with launcher default', approvedMetadata, false, true],
  ]);
  await checkProfile([clientId, metadataId], [
    ['exact registered client', approvedStatic, true, true],
    ['exact CIMD URL', approvedMetadata, true, true],
    ['CIMD URL with different case', unlistedMetadata, false, true],
    ['other registered client', unlistedStatic, false, true],
    ['account outside the pilot', unselectedAccount, false, true],
    ['no project creation approval', withoutCreate, false, false],
  ]);
  assert.equal(f.projectCounts().projects, 0);
});

test('detached creation is disabled by default while existing signed browser and OAuth creations remain available', (t) => {
  const f = harness(t, { enabled: false });
  assert.equal(f.store.privateProjectCreation, undefined);
  assert.equal(f.db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name LIKE 'latex_private_creation_%'").get().count, 0);
  const ownerVerify = () => f.sessions.principal(f.owner.credential.sessionToken);
  const created = f.store.createProject({ operationId: 'normal-blank', checkpointOwner: f.owner.credential.checkpointOwner,
    input: { title: 'Old browser path' } }, ownerVerify);
  assert.equal(created.revision, 1);
  assert.equal(f.store.privateAssetProjectEnabled(created.projectId), false);
  const tokens = f.oauth(f.owner);
  const managed = f.managed(tokens.access_token, ({ scope }) => f.store.createProject({ operationId: 'normal-oauth',
    checkpointOwner: sha('old MCP creation approval', 'base64url'), input: { title: 'Old MCP path' } }, () => scope,
  { withinTransaction: true, actor: { kind: 'oauth', grantId: scope.grantId, name: 'Legacy create client' } }));
  assert.equal(managed.receipt.snapshotRevision, 1);
  assert.equal(managed.actor.mcpClient.name, 'Legacy create client');
});

test('signed browser stages 41 MB with immutable provider receipts and atomically adopts exact source and refs', (t) => {
  const f = harness(t);
  const stageApi = f.store.privateProjectCreation;
  const operationId = 'new-private-zip';
  const input = { ...manifest, publicFont: publicFontReference };
  const request = { operationId, manifest: input };
  const sameAccountNewSession = f.browser('Fixture author');
  assert.equal(stageApi.allowsBrowser(f.owner.principal.accountId), true);
  assert.equal(stageApi.allowsBrowser(f.other.principal.accountId), false);
  assert.equal(stageApi.allowsBrowser(undefined), false);
  assert.equal(stageApi.allowsManaged({ accountId: f.owner.principal.accountId, clientId }), true);
  assert.equal(stageApi.allowsManaged({ accountId: f.owner.principal.accountId, clientId: 'another-sdk' }), false);
  assert.equal(stageApi.allowsManaged({ accountId: f.other.principal.accountId, clientId }), false);
  const countsBefore = { projects: 0, snapshots: 0, receipts: 0, assets: 0, refs: 0, enabled: 0 };
  assert.throws(() => stageApi.reserve(undefined, request), { code: 'access-denied' });
  assert.throws(() => stageApi.reserve(f.other.credential, request), { code: 'access-denied' });
  assert.throws(() => stageApi.reserve({ ...f.owner.credential, checkpointOwner: f.other.credential.checkpointOwner }, request), { code: 'access-denied' });
  const original = manifest.files[2];
  for (const invalid of [{ ...original, path: '../outside.png' }, { ...original, bytes: privateAssetMaxBytes + 1 },
    { ...original, path: 'figures/VARIANCE-B.PNG' }, { ...original, sha256: 'invalid' }, { ...original, bytes: 0 }]) {
    assert.throws(() => stageApi.reserve(f.owner.credential, { operationId, manifest: { ...manifest,
      files: [...manifest.files.slice(0, 2), invalid, manifest.files[3]] } }), { code: 'private-creation-input' });
  }
  const stage = stageApi.reserve(f.owner.credential, request);
  const earlierListener = f.reopen();
  try {
    for (const store of [f.store, earlierListener]) {
      assert.throws(() => store.createProject({ operationId, checkpointOwner: f.owner.credential.checkpointOwner,
        input: { title } }, () => f.sessions.principal(f.owner.credential.sessionToken)), { code: 'operation-conflict' });
    }
  } finally { earlierListener.close(); }
  assert.equal(stage.status, 'reserved');
  assert.equal(stage.uploads.reduce((sum, file) => sum + file.bytes, 0), totalAssetBytes);
  assert.deepEqual(stageApi.reserve(f.owner.credential, { operationId, manifest: { ...input, folders: [...manifest.folders].reverse(),
    files: [...manifest.files].reverse() } }), stage);
  assert.throws(() => stageApi.reserve(f.owner.credential, { ...request, manifest: { ...input, title: 'Changed title' } }), { code: 'operation-conflict' });
  assert.throws(() => stageApi.reserve(f.owner.credential, { ...request,
    manifest: { ...input, publicFont: chineseAcademicFontReference } }), { code: 'operation-conflict' });
  assert.throws(() => stageApi.reserve(sameAccountNewSession.credential, request), { code: 'operation-conflict' });
  assert.deepEqual(f.projectCounts(), countsBefore);
  assert.deepEqual(f.store.listProjects(f.owner.principal).projects, []);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_creation_parts').get().count, 2);
  const send = (input) => stageApi.uploadDecision(f.owner.credential, input);
  const [first, second] = stage.uploads;
  const authorized = send({ action: 'authorize-upload', uploadId: first.uploadId });
  assert.deepEqual(authorized, { key: 'staged/' + first.uploadId, bytes: first.bytes, sha256: first.sha256 });
  assert.equal(stageApi.uploadDecision(sameAccountNewSession.credential, { action: 'authorize-upload', uploadId: first.uploadId }), null);
  assert.equal(finishPart(send, first, { ...provider(first), bytes: first.bytes - 1 }), null);
  const stale = send({ action: 'authorize-confirm', uploadId: first.uploadId });
  f.advance(5_001);
  assert.equal(send({ action: 'commit-upload', uploadId: first.uploadId, intent: stale.intent, observed: provider(first) }), null);
  assert.deepEqual(finishPart(send, first), { ...provider(first), assetId: first.uploadId });
  assert.equal(finishPart(send, first, { ...provider(first), r2Version: 'changed-provider-version' }), null);
  assert.throws(() => stageApi.commit(f.owner.credential, finalizeInput(stage, operationId)), { code: 'private-asset-unavailable' });
  assert.deepEqual(finishPart(send, second), { ...provider(second), assetId: second.uploadId });
  assert.throws(() => stageApi.commit(f.owner.credential, { ...finalizeInput(stage, operationId), texts: [{ ...texts[0], text: text + 'changed' }, texts[1]] }),
    { code: 'operation-conflict' });
  assert.deepEqual(f.projectCounts(), countsBefore);
  f.db.exec(`CREATE TRIGGER block_initial_receipt BEFORE INSERT ON latex_project_creations
    WHEN NEW.operation_id='new-private-zip' AND
      (SELECT count(*) FROM latex_private_asset_snapshot_refs WHERE project_id=NEW.project_id)=2
    BEGIN SELECT RAISE(ABORT, 'fault after real attachment binding'); END;`);
  assert.throws(() => stageApi.commit(f.owner.credential, finalizeInput(stage, operationId)), /fault after real attachment binding/u);
  assert.deepEqual(f.projectCounts(), countsBefore);
  assert.ok(stageApi.reserve(f.owner.credential, request).uploads.every(({ ready }) => ready));
  f.db.exec('DROP TRIGGER block_initial_receipt');
  const result = stageApi.commit(f.owner.credential, finalizeInput(stage, operationId));
  assert.deepEqual(result, { projectId: result.projectId, title, role: 'owner', revision: 1 });
  assert.deepEqual(f.projectCounts(), { projects: 1, snapshots: 1, receipts: 1, assets: 2, refs: 2, enabled: 1 });
  const saved = f.db.prepare('SELECT id,payload,byte_length,digest FROM latex_snapshots WHERE project_id=?').get(result.projectId);
  assert.ok(saved.byte_length < 1_000);
  assert.equal(sha(saved.payload), saved.digest);
  const document = new Y.Doc();
  try {
    Y.applyUpdate(document, saved.payload);
    assert.deepEqual(snapshot(document), { title, main: 'main.tex', engine: 'xelatex', regenerateBibliography: true, publicFont: publicFontReference,
      folders: ['chapter', 'figures'], files: { ...Object.fromEntries(texts.map(({ path, text }) => [path, text])),
        ...Object.fromEntries(stage.uploads.map(({ path, uploadId, bytes, sha256 }) => [path, { kind: 'private-asset-v1', assetId: uploadId, bytes, sha256 }])) } });
  } finally { document.destroy(); }
  assert.equal(send({ action: 'authorize-upload', uploadId: first.uploadId }), null);
  assert.equal(f.store.privateAssets.uploadDecision(f.owner.principal, accountSessionDigest(f.owner.credential.sessionToken),
    { action: 'authorize-upload', uploadId: first.uploadId }), null);
  const read = { projectId: result.projectId, snapshotId: saved.id, assetId: first.uploadId, revision: 1,
    path: first.path, method: 'GET', scope: 'retained', action: 'authorize-read' };
  const restored = f.reopen();
  try {
    assert.equal(restored.privateProjectCreation, undefined);
    assert.equal(restored.privateAssetProjectEnabled(result.projectId), true);
    const session = accountSessionDigest(f.owner.credential.sessionToken);
    const { intent, ...permit } = restored.privateAssets.readDecision(f.owner.principal, session, read);
    assert.deepEqual(permit, provider(first));
    assert.deepEqual(restored.privateAssets.readDecision(f.owner.principal, session,
      { ...read, action: 'confirm-read', intent, observed: permit }), permit);
    const draft = new Y.Doc();
    try {
      Y.applyUpdate(draft, saved.payload);
      draft.getMap('files').get('main.tex').insert(0, '% Working draft change\r\n');
      const bytes = Y.encodeStateAsUpdate(draft);
      const digest = restored.saveWorkingDraft(f.owner.principal, result.projectId,
        { headRevision: 1, snapshotId: saved.id }, undefined, () => bytes);
      assert.equal(digest, sha(bytes));
      assert.equal(f.db.prepare('SELECT digest FROM latex_working_draft_asset_index WHERE project_id=?').get(result.projectId).digest, digest);
      assert.deepEqual(f.db.prepare('SELECT path,asset_id AS assetId FROM latex_working_draft_asset_refs WHERE project_id=? ORDER BY path')
        .all(result.projectId).map((row) => ({ ...row })), stage.uploads.map(({ path, uploadId }) => ({ path, assetId: uploadId })));
    } finally { draft.destroy(); }
  } finally { restored.close(); }
  f.advance(15 * 60_000 + 1);
  assert.deepEqual(stageApi.commit(f.owner.credential, { ...finalizeInput(stage, operationId), texts: [...texts].reverse() }), result);
  assert.deepEqual(stageApi.reserve(f.owner.credential, request), { stageId: stage.stageId, expiresAt: stage.expiresAt, status: 'committed', uploads: [] });
  assert.throws(() => stageApi.commit(sameAccountNewSession.credential, finalizeInput(stage, operationId)), { code: 'access-denied' });
  assert.throws(() => stageApi.commit(f.owner.credential, { ...finalizeInput(stage, operationId), texts: [{ ...texts[0], text: 'Changed' }, texts[1]] }),
    { code: 'operation-conflict' });
  const { deletionToken } = f.store.previewProjectDeletion(f.owner.principal, result.projectId);
  f.store.deleteProject(f.owner.principal, { projectId: result.projectId, expectedRevision: 1,
    operationId: 'delete-private-project', deletionToken });
  assert.throws(() => stageApi.commit(f.owner.credential, finalizeInput(stage, operationId)), { code: 'project-deleted' });
  assert.throws(() => stageApi.reserve(f.owner.credential, request), { code: 'project-deleted' });
});

test('native standard OAuth creation checks the current grant, callback lifetime and scoped refresh', (t) => {
  const f = harness(t);
  const stageApi = f.store.privateProjectCreation;
  const operationId = 'mcp-private-zip';
  const request = { operationId, manifest };
  const noCreate = f.oauth(f.owner, { canCreate: false });
  assert.equal(f.managed(noCreate.access_token, (credential) => stageApi.reserve(credential, request)), null);
  const unselected = f.oauth(f.other);
  assert.throws(() => f.managed(unselected.access_token, (credential) => stageApi.reserve(credential, request)), { code: 'access-denied' });
  const tokens = f.oauth(f.owner);
  const captured = f.managed(tokens.access_token, (credential) => credential);
  assert.throws(() => stageApi.reserve(captured, request), { code: 'access-denied' });
  assert.throws(() => f.authorization.authenticate(tokens.access_token, resource,
    (scope) => stageApi.reserve({ kind: 'oauth', scope }, request)), { code: 'access-denied' });
  const stage = f.managed(tokens.access_token, (credential) => stageApi.reserve(credential, request));
  const another = f.oauth(f.owner);
  assert.throws(() => f.managed(another.access_token, (credential) => stageApi.commit(credential, finalizeInput(stage, operationId))),
    { code: 'access-denied' });
  const send = (body) => f.managed(tokens.access_token, (credential) => stageApi.uploadDecision(credential, body));
  for (const file of stage.uploads) assert.deepEqual(finishPart(send, file), { ...provider(file), assetId: file.uploadId });
  const renewed = f.authorization.refresh({ clientId, resource, refreshToken: tokens.refresh_token });
  const labels = { name: 'Managed SDK fixture', displayName: 'Author' };
  const result = f.managed(renewed.access_token, (credential) => stageApi.commit(credential, finalizeInput(stage, operationId), labels));
  assert.equal(result.replayed, false);
  assert.equal(result.actor.mcpClient.name, labels.name);
  assert.equal(result.receipt.snapshotRevision, 1);
  const replayed = f.managed(renewed.access_token, (credential) => stageApi.commit(credential, finalizeInput(stage, operationId), labels));
  assert.equal(replayed.replayed, true);
  assert.deepEqual(replayed.receipt, result.receipt);
  const selectedOnly = f.oauth(f.owner, { projectId: result.projectId });
  assert.equal(f.managed(selectedOnly.access_token, (credential) => stageApi.reserve(credential, request)), null);
  const pending = f.managed(renewed.access_token, (credential) => stageApi.reserve(credential, { ...request, operationId: 'withdraw-before-create' }));
  const grantId = f.authorization.authenticate(renewed.access_token, resource).grantId;
  const checkpointOwner = sha(JSON.stringify(['mcp-create-project', f.owner.principal.accountId, 'oauth', grantId]), 'base64url');
  const effectiveOperation = sha(JSON.stringify([checkpointOwner, 'withdraw-before-create']), 'base64url');
  assert.throws(() => f.managed(renewed.access_token, ({ scope }) => f.store.createProject({ operationId: effectiveOperation,
    checkpointOwner, input: { title } }, () => scope,
  { withinTransaction: true, actor: { kind: 'oauth', grantId, name: labels.name } })), { code: 'operation-conflict' });
  const beforeConfirmation = f.managed(renewed.access_token, (credential) => stageApi.uploadDecision(credential,
    { action: 'authorize-confirm', uploadId: pending.uploads[0].uploadId }));
  assert.ok(beforeConfirmation.intent);
  const verifySession = () => ({ ...f.sessions.principal(f.owner.credential.sessionToken), checkpointOwner: f.owner.credential.checkpointOwner });
  assert.ok(f.store.mcpOAuthGrants.updateProjects(grantId, [], f.owner.credential.checkpointOwner, verifySession,
    { allProjects: true, allowProjectCreate: false }));
  assert.equal(f.managed(renewed.access_token, (credential) => stageApi.uploadDecision(credential,
    { action: 'commit-upload', uploadId: pending.uploads[0].uploadId, intent: beforeConfirmation.intent, observed: provider(pending.uploads[0]) })), null);
  assert.equal(f.managed(renewed.access_token, (credential) => stageApi.commit(credential, finalizeInput(pending, 'withdraw-before-create'), labels)), null);
  assert.throws(() => f.managed(another.access_token, (credential) => stageApi.commit(credential, finalizeInput(pending, 'withdraw-before-create'), labels)),
    { code: 'access-denied' });
  assert.equal(f.projectCounts().projects, 1);
});

test('expiry retires both signed upload and finalization while preserving the orphan allocation', (t) => {
  const f = harness(t);
  const stageApi = f.store.privateProjectCreation;
  const stage = stageApi.reserve(f.owner.credential, { operationId: 'abandoned', manifest });
  const uploadId = stage.uploads[0].uploadId;
  f.advance(15 * 60_000 + 1);
  assert.equal(stageApi.uploadDecision(f.owner.credential, { action: 'authorize-upload', uploadId }), null);
  assert.throws(() => stageApi.commit(f.owner.credential, finalizeInput(stage, 'abandoned')), { code: 'access-denied' });
  assert.throws(() => stageApi.reserve(f.owner.credential, { operationId: 'new-operation', manifest }), { code: 'private-asset-limit' });
  assert.equal(f.db.prepare('SELECT bytes FROM latex_private_creation_stages WHERE id=?').get(stage.stageId).bytes, totalAssetBytes);
  assert.equal(f.projectCounts().projects, 0);
});

for (const channel of ['browser', 'oauth']) {
  test(`closes one expired ${channel} stage durably without settling provider work or changing creation receipts`, t => {
    const f = harness(t, { trackWrites: true, quota: true });
    f.db.exec(readFileSync(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8'));
    let tokens = channel === 'oauth' ? f.oauth(f.owner) : null;
    function use(run, target = f.store) {
      return tokens ? f.managed(tokens.access_token, credential => run(target.privateProjectCreation, credential), target)
        : run(target.privateProjectCreation, f.owner.credential);
    }
    const reserve = input => use((api, credential) => api.reserve(credential, input));
    const upload = input => use((api, credential) => api.uploadDecision(credential, input));
    const labels = { name: 'Stage closure fixture' };
    const commit = (stage, operationId) => use((api, credential) => api.commit(credential, finalizeInput(stage, operationId), labels));
    const prior = reserve({ operationId: 'already-promoted-receipt', manifest });
    for (const part of prior.uploads) assert.ok(finishPart(upload, part));
    const created = commit(prior, 'already-promoted-receipt');
    const input = { operationId: 'expired-stage-closure', manifest };
    const stage = reserve(input);
    assert.deepEqual(reserve(input), stage);
    const [complete, pending] = stage.uploads;
    assert.ok(finishPart(upload, complete));
    const begun = upload({ action: 'begin-upload', uploadId: pending.uploadId, bytes: pending.bytes });
    assert.match(begun.writeReceipt, /^[A-Za-z0-9_-]{43}$/u);
    const parts = f.db.prepare(`SELECT id, path, bytes, sha256, r2_version AS version, etag
      FROM latex_private_creation_parts WHERE stage_id = ? ORDER BY path`);
    const metadata = parts.all(stage.stageId);
    assert.equal(metadata[0].version, provider(complete).r2Version);
    assert.equal(metadata[1].version, null);
    const counts = f.projectCounts();
    const close = preparePrivateStageClosure(f.db, { now: f.now });
    f.advance(15 * 60_000 - 1);
    if (tokens) tokens = f.authorization.refresh({ clientId, resource, refreshToken: tokens.refresh_token });
    const earlier = upload({ action: 'authorize-confirm', uploadId: pending.uploadId });
    assert.ok(earlier.intent);
    const proof = () => latexAccountPrivateReclamationReport(f.databasePath, {
      now: f.now, includeExpiredReservations: true, includeMetadata: true,
    }).expiredReservations.detachedStages.items;
    assert.deepEqual(proof(), []);
    assert.deepEqual(close({ stageId: stage.stageId, identitySha256: sha('unavailable') }), { status: 'held', reason: 'expired-stage-unproven' });
    f.advance(1);
    const [candidate] = proof();
    assert.equal(candidate.source.stageId, stage.stageId);
    assert.equal(candidate.source.channel, channel);
    const quota = f.store.readProjectQuota(f.owner.principal).totalBytes;
    const confirmation = { stageId: stage.stageId, identitySha256: candidate.identitySha256 };
    const request = { ...confirmation, objectId: pending.uploadId };
    function inspect(override, db = f.db) {
      db.exec('BEGIN');
      try { return inspectClosedPrivateStagePart(db, { ...request, ...override }); }
      finally { db.exec('ROLLBACK'); }
    }
    assert.throws(() => inspectClosedPrivateStagePart(f.db, request), TypeError);
    assert.equal(inspect(), null);
    assert.deepEqual(close({ ...confirmation, stageId: prior.stageId }), { status: 'held', reason: 'expired-stage-unproven' });
    if (channel === 'browser') {
      f.db.exec('DROP TRIGGER latex_private_creation_closed_write');
      assert.deepEqual(close(confirmation), { status: 'held', reason: 'closure-guards-unproven' });
      f.db.exec(latexPrivateCreationClosedAttemptSchema.replace('private creation stage closed', 'trial guard message'));
      const legacy = f.reopenWithoutTracking();
      legacy.close();
      assert.deepEqual(close(confirmation), { status: 'held', reason: 'closure-guards-unproven' });
      assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_creation_stage_closures').get().count, 0);
      f.db.exec('DROP TRIGGER latex_private_creation_closed_write');
      f.db.exec(latexPrivateCreationClosedAttemptSchema);
      const concurrent = new DatabaseSync(f.databasePath);
      concurrent.exec('BEGIN IMMEDIATE');
      try {
        assert.throws(() => close(confirmation), { code: 'ERR_SQLITE_ERROR', errcode: 5 });
      } finally { concurrent.close(); }
    }
    const closure = close(confirmation);
    assert.deepEqual(closure, { ...confirmation, status: 'closed', closedAt: Date.parse(stage.expiresAt), replayed: false });
    const { writer, ...object } = candidate.objects.find(part => part.objectId === request.objectId);
    assert.deepEqual(writer, { registration: 'matching', unresolvedAttemptsAtLeast: 1 });
    const eligibility = { object, source: candidate.source, identitySha256: request.identitySha256, closedAt: closure.closedAt };
    assert.deepEqual(inspect(), eligibility);
    assert.equal(inspect({ objectId: complete.uploadId }), null);
    assert.equal(inspect({ objectId: prior.uploads[0].uploadId }), null);
    assert.equal(inspect({ stageId: prior.stageId }), null);
    assert.equal(inspect({ identitySha256: sha('another fingerprint') }), null);
    if (channel === 'browser') {
      f.db.exec('DROP TRIGGER latex_private_creation_closed_write');
      assert.deepEqual(close(confirmation), { status: 'held', reason: 'closure-guards-unproven' });
      assert.equal(inspect(), null);
      f.db.exec(latexPrivateCreationClosedAttemptSchema.replace('private creation stage closed', 'trial guard message'));
      assert.equal(inspect(), null);
      f.db.exec('DROP TRIGGER latex_private_creation_closed_write');
      f.db.exec(latexPrivateCreationClosedAttemptSchema);
      assert.deepEqual(close(confirmation), { ...closure, replayed: true });

      f.db.exec('BEGIN');
      try {
        const row = f.db.prepare('SELECT manifest FROM latex_private_creation_stages WHERE id = ?').get(stage.stageId);
        const revised = JSON.stringify({ ...JSON.parse(row.manifest), title: 'Different manifest in a trial copy' });
        f.db.prepare('UPDATE latex_private_creation_stages SET manifest = ?, manifest_digest = ? WHERE id = ?')
          .run(revised, sha(revised), stage.stageId);
        assert.equal(inspectClosedPrivateStagePart(f.db, request), null);
      } finally { f.db.exec('ROLLBACK'); }

      f.db.exec('BEGIN');
      try {
        f.db.exec('DROP INDEX latex_snapshot_refs_by_asset');
        assert.equal(inspectClosedPrivateStagePart(f.db, request), null);
      } finally { f.db.exec('ROLLBACK'); }
    }
    assert.equal(f.store.readProjectQuota(f.owner.principal).totalBytes, quota);
    assert.deepEqual(parts.all(stage.stageId), metadata);
    assert.deepEqual(f.projectCounts(), counts);

    f.advance(-1);
    assert.equal(close(confirmation).replayed, true);
    const readOnly = new DatabaseSync(f.databasePath, { readOnly: true });
    try { assert.deepEqual(inspect({}, readOnly), eligibility); }
    finally { readOnly.close(); }
    assert.deepEqual(close({ ...confirmation, identitySha256: sha('another') }), { status: 'held', reason: 'different-closure-identity' });
    assert.throws(() => reserve(input), { code: 'access-denied' });
    assert.throws(() => reserve({ ...input, manifest: { ...manifest, title: 'Changed title' } }), { code: 'operation-conflict' });
    for (const part of stage.uploads) {
      assert.equal(upload({ action: 'authorize-upload', uploadId: part.uploadId }), null);
      assert.equal(upload({ action: 'begin-upload', uploadId: part.uploadId, bytes: part.bytes }), null);
      assert.equal(upload({ action: 'authorize-confirm', uploadId: part.uploadId }), null);
    }
    assert.equal(upload({ action: 'commit-upload', uploadId: pending.uploadId, intent: earlier.intent, observed: provider(pending) }), null);
    assert.throws(() => commit(stage, input.operationId), { code: 'access-denied' });
    const previous = commit(prior, 'already-promoted-receipt');
    assert.deepEqual(previous, channel === 'oauth' ? { ...created, replayed: true } : created);
    assert.deepEqual(parts.all(stage.stageId), metadata);
    assert.deepEqual(f.projectCounts(), counts);

    // The database also rejects an ordinary metadata write made with already prepared statements.
    assert.throws(() => f.db.prepare('UPDATE latex_private_creation_parts SET r2_version = ?, etag = ? WHERE id = ?')
      .run(provider(pending).r2Version, provider(pending).etag, pending.uploadId), /private creation stage closed/u);
    assert.throws(() => f.db.prepare('UPDATE latex_private_creation_stages SET promoted_project_id = ? WHERE id = ?')
      .run(created.projectId, stage.stageId), /private creation stage closed/u);
    assert.throws(() => f.db.prepare('INSERT INTO latex_private_asset_write_attempts VALUES (?, ?, ?)')
      .run('a'.repeat(43), pending.uploadId, f.now()), /private creation stage closed/u);
    f.store.finishPrivateAssetWrite({ uploadId: pending.uploadId, writeReceipt: begun.writeReceipt, outcome: 'settled' });
    f.store.finishPrivateAssetWrite({ uploadId: pending.uploadId, writeReceipt: begun.writeReceipt, outcome: 'settled' });
    assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_asset_write_attempts WHERE object_id = ?').get(pending.uploadId).count, 0);
    assert.equal(f.db.prepare('SELECT settled_count AS count FROM latex_private_asset_write_tracking WHERE object_id = ?').get(pending.uploadId).count, 1);
    assert.deepEqual(parts.all(stage.stageId), metadata);
    assert.equal(f.store.readProjectQuota(f.owner.principal).totalBytes, quota);

    const reopened = f.reopenWithoutTracking();
    try {
      assert.throws(() => use((api, credential) => api.reserve(credential, input), reopened), { code: 'access-denied' });
      assert.equal(use((api, credential) => api.uploadDecision(credential, { action: 'authorize-upload', uploadId: pending.uploadId }), reopened), null);
      assert.throws(() => use((api, credential) => api.commit(credential, finalizeInput(stage, input.operationId), labels), reopened), { code: 'access-denied' });
      assert.deepEqual(use((api, credential) => api.commit(credential, finalizeInput(prior, 'already-promoted-receipt'), labels), reopened), previous);
      assert.deepEqual(close(confirmation), { ...closure, replayed: true });
    } finally { reopened.close(); }
  });
}

test('an expired detached reservation without write registration stays held', t => {
  const f = harness(t);
  f.db.exec(readFileSync(new URL('../../scripts/latex-account-private-reclamation-indexes.sql', import.meta.url), 'utf8'));
  const stage = f.store.privateProjectCreation.reserve(f.owner.credential, { operationId: 'legacy-untracked', manifest });
  f.advance(15 * 60_000);
  const { items } = latexAccountPrivateReclamationReport(f.databasePath, {
    now: f.now, includeExpiredReservations: true, includeMetadata: true,
  }).expiredReservations.detachedStages;
  assert.equal(items[0].source.stageId, stage.stageId);
  const close = preparePrivateStageClosure(f.db, { now: f.now });
  assert.deepEqual(close({ stageId: stage.stageId, identitySha256: items[0].identitySha256 }), { status: 'held', reason: 'write-registration-unproven' });
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM latex_private_creation_stage_closures').get().count, 0);
});
