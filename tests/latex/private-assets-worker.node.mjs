import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { privateAssetRecoveryNamespaceHeader } from '../../src/latex/privateAssetReference.js';
import worker from '../../tools/latex-private-assets-worker.mjs';

const site = 'https://workbench.invalid';
const account = 'https://account.invalid';
const prefix = '/api/latex/payload';
const controlPath = '/_internal/latex/private-assets';
const checkpoint = 'X-Strata-Checkpoint-Owner';
const sessionName = '__Host-strata-latex-session';
const cache = 'private, no-store, no-transform';
const writeReceiptMetadata = 'fellowera-write-receipt';
const writeReceiptHeader = 'x-fellowera-private-write-receipt';
const uploadId = 'a091ef3d-0e60-4145-a390-8d51e1c7476f';
const upload = `${prefix}/uploads/${uploadId}`;
const approvedPath = 'figures/variance chart.png';
const approvedDraftDigest = 'a1'.repeat(32);
const random = () => randomBytes(32).toString('base64url');
const siteBindings = { PRIVATE_ASSETS_ENABLED: '1', WORKBENCH_ORIGIN: site };

function assetUrl(scope, revision = 4, roomEpoch, path = approvedPath) {
  const query = new URLSearchParams({ path, revision: String(revision), scope });
  if (roomEpoch) query.set('roomEpoch', roomEpoch);
  return `${prefix}/projects/paper-a/assets/${uploadId}/versions/saved-a?${query}`;
}

function draftExportUrl(draftDigest = approvedDraftDigest) {
  return assetUrl('draft-export') + '&' + new URLSearchParams({ draftDigest });
}

async function status(pending, expected) {
  const response = await pending;
  assert.equal(response.status, expected);
  assert.equal(response.headers.get('Cache-Control'), cache);
  if (expected !== 200) {
    assert.equal(response.headers.get('ETag'), null);
    assert.equal((await response.arrayBuffer()).byteLength, 0);
  }
  return response;
}

test('private attachment routes are disabled by default and scope preflights to the workbench', async () => {
  const request = (path, method, headers = {}, origin = site) => new Request(account + path, {
    method, headers: { Origin: origin, ...headers },
  });
  await status(worker.fetch(request(upload, 'PUT'), {}), 404);
  for (const [path, method] of [[upload, 'PUT'], [upload + '/confirm', 'POST'], [assetUrl('current'), 'GET'],
    [draftExportUrl(), 'GET'], [draftExportUrl(), 'HEAD']]) {
    const preflight = await status(worker.fetch(request(path, 'OPTIONS', {
      'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': 'content-type, x-strata-checkpoint-owner',
    }), siteBindings), 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), site);
    assert.equal(preflight.headers.get('Access-Control-Allow-Credentials'), 'true');
    assert.ok(preflight.headers.get('Access-Control-Allow-Methods').includes(method));
    assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'content-type, x-strata-checkpoint-owner');
  }
  const unrelated = await status(worker.fetch(request(upload, 'OPTIONS', { 'Access-Control-Request-Method': 'PUT' }, 'https://other.invalid'), siteBindings), 404);
  assert.equal(unrelated.headers.get('Access-Control-Allow-Origin'), null);
  await status(worker.fetch(request(upload, 'OPTIONS', { 'Access-Control-Request-Method': 'POST' }), siteBindings), 403);
  await status(worker.fetch(request(upload, 'OPTIONS', {
    'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'authorization',
  }), siteBindings), 403);
  await status(worker.fetch(request(assetUrl('working'), 'OPTIONS', { 'Access-Control-Request-Method': 'GET' }), siteBindings), 404);
  await status(worker.fetch(request(assetUrl('current', 4, 'room-a'), 'OPTIONS', { 'Access-Control-Request-Method': 'GET' }), siteBindings), 404);
  await status(worker.fetch(request(assetUrl('retained') + '&path=figures%2Fother.png', 'GET'), siteBindings), 404);
  await status(worker.fetch(request(controlPath, 'POST'), siteBindings), 404);
  await status(worker.fetch(request(upload, 'GET'), siteBindings), 405);
  await status(worker.fetch(request(assetUrl('current'), 'GET'), siteBindings), 404);
});

test('draft export rejects missing, malformed and unexpected query fields before account authorization', async () => {
  const signed = { Origin: site, Cookie: sessionName + '=' + random(), [checkpoint]: random() };
  const malformedDigests = ['', approvedDraftDigest.toUpperCase(), approvedDraftDigest.slice(1),
    approvedDraftDigest + '0', 'z'.repeat(64), approvedDraftDigest + '\n'];
  const digest = '&draftDigest=' + approvedDraftDigest;
  for (const path of [assetUrl('draft-export'), ...malformedDigests.map(draftExportUrl),
    draftExportUrl() + digest, draftExportUrl() + '&roomEpoch=room-a', draftExportUrl() + '&roomEpoch=',
    assetUrl('current') + digest, assetUrl('retained') + digest, assetUrl('working', 4, 'room-a') + digest]) {
    await status(worker.fetch(new Request(account + path, { headers: signed }), siteBindings), 404);
  }
  const refused = await status(worker.fetch(new Request(account + draftExportUrl(), { method: 'PUT', headers: signed }), siteBindings), 405);
  assert.equal(refused.headers.get('Allow'), 'GET, HEAD');
});

test('signed draft export authorizes and confirms the exact digest before returning attachment bytes', async () => {
  const body = Buffer.from('Exact private draft attachment');
  const checksum = createHash('sha256').update(body).digest();
  const observed = { key: 'staged/' + uploadId, bytes: body.length, sha256: checksum.toString('hex'),
    r2Version: 'draft-object', etag: '1'.repeat(32) };
  const object = { key: observed.key, size: observed.bytes, version: observed.r2Version, etag: observed.etag,
    checksums: { sha256: checksum } };
  const secret = random();
  const intent = '1796601602000.' + random();
  const signed = { Origin: site, Cookie: sessionName + '=' + random(), [checkpoint]: random() };
  const trail = [];
  let confirmAllowed = true;
  const deny = () => new Response(null, { status: 404 });
  const env = { ...siteBindings, ACCOUNT_CONTROL_ORIGIN: account, PRIVATE_ASSETS_CONTROL_KEY: secret,
    ACCOUNT: { async fetch(request) {
      assert.equal(request.url, account + controlPath);
      assert.equal(request.headers.get('Authorization'), 'Bearer ' + secret);
      for (const [header, value] of Object.entries(signed)) assert.equal(request.headers.get(header), value);
      const message = await request.json();
      trail.push(message);
      if (message.draftDigest !== approvedDraftDigest) return deny();
      if (message.action === 'authorize-read') return Response.json({ ...observed, intent });
      assert.equal(message.action, 'confirm-read');
      return confirmAllowed ? Response.json(observed) : deny();
    } },
    PRIVATE_PAYLOADS: {
      async get(key, options) {
        assert.equal(key, observed.key);
        assert.deepEqual(options.onlyIf, { etagMatches: observed.etag });
        trail.push('get');
        return { ...object, body: new Response(body).body };
      },
      async head(key) {
        assert.equal(key, observed.key);
        trail.push('head');
        return object;
      },
    },
  };
  const scope = { projectId: 'paper-a', assetId: uploadId, snapshotId: 'saved-a', path: approvedPath, revision: 4,
    scope: 'draft-export', draftDigest: approvedDraftDigest };
  const expectedTrail = (method) => [{ ...scope, method, action: 'authorize-read' }, method.toLowerCase(),
    { ...scope, method, action: 'confirm-read', intent, observed }];
  const read = (method, path = draftExportUrl()) => worker.fetch(new Request(account + path, { method, headers: signed }), env);
  for (const method of ['GET', 'HEAD']) {
    const response = await status(read(method), 200);
    assert.equal(response.headers.get('Content-Length'), String(body.length));
    assert.equal(response.headers.get('ETag'), '"' + observed.etag + '"');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), method === 'GET' ? body : Buffer.alloc(0));
    assert.deepEqual(trail.splice(0), expectedTrail(method));
  }

  const differentDigest = 'b2'.repeat(32);
  await status(read('GET', draftExportUrl(differentDigest)), 404);
  assert.deepEqual(trail.splice(0), [{ ...scope, draftDigest: differentDigest, method: 'GET', action: 'authorize-read' }]);
  confirmAllowed = false;
  await status(read('GET'), 404);
  assert.deepEqual(trail, expectedTrail('GET'));
});

test('the native staged upload route commits only through the separate server OAuth credential boundary', async () => {
  const oauth = random();
  const service = random();
  const detached = 'create-' + uploadId;
  const nativePaths = [`${prefix}/mcp/uploads/${detached}`, `${prefix}/mcp/uploads/${detached}/confirm`];
  const calls = [];
  const binding = { ...siteBindings, PRIVATE_ASSETS_NATIVE_MCP_ENABLED: '1', ACCOUNT_CONTROL_ORIGIN: account,
    PRIVATE_ASSETS_CONTROL_KEY: service, ACCOUNT: { async fetch(request) {
      assert.equal(request.url, account + controlPath);
      assert.equal(request.headers.has('Origin'), false);
      assert.equal(request.headers.has('Cookie'), false);
      assert.equal(request.headers.has(checkpoint), false);
      assert.equal(request.headers.get('Authorization'), 'Bearer ' + service);
      assert.equal(request.headers.get('X-FellowEra-Mcp-Access-Token'), oauth);
      calls.push(await request.json());
      return new Response(null, { status: 404 });
    } } };
  const put = (path = nativePaths[0], extra = {}) => new Request(account + path, {
    method: 'PUT', body: 'x', headers: { 'Content-Length': '1', ...extra },
  });
  const bearer = { Authorization: 'Bearer ' + oauth };
  await status(worker.fetch(put(undefined, bearer), siteBindings), 404);
  await status(worker.fetch(put(), binding), 404);
  await status(worker.fetch(put(undefined, { ...bearer, Cookie: `${sessionName}=${random()}` }), binding), 404);
  await status(worker.fetch(put(undefined, { ...bearer, Origin: site }), binding), 404);
  await status(worker.fetch(put(undefined, { ...bearer, [checkpoint]: random() }), binding), 404);
  await status(worker.fetch(put(upload, bearer), binding), 404);
  await status(worker.fetch(put(`${prefix}/mcp/uploads/${uploadId}`, bearer), binding), 404);
  await status(worker.fetch(new Request(account + draftExportUrl(), { headers: bearer }), binding), 404);
  await status(worker.fetch(new Request(account + draftExportUrl(), { method: 'HEAD', headers: { Origin: site, ...bearer } }), binding), 404);
  assert.deepEqual(calls, []);
  const refused = await status(worker.fetch(put(undefined, { ...bearer, 'X-FellowEra-Mcp-Access-Token': random() }), binding), 404);
  assert.equal(refused.headers.get('Access-Control-Allow-Origin'), null);
  await status(worker.fetch(new Request(account + nativePaths[1], { method: 'POST', headers: bearer }), binding), 404);
  assert.deepEqual(calls, [{ action: 'authorize-upload', uploadId: detached }, { action: 'authorize-confirm', uploadId: detached }]);
});

test('recovery worker routes only retained reads and supplies its own fixed namespace to the account', async () => {
  const calls = [];
  const namespace = 'a'.repeat(64);
  const checkpointOwner = random();
  const binding = { ...siteBindings, ACCOUNT_CONTROL_ORIGIN: account, PRIVATE_ASSETS_CONTROL_KEY: random(),
    PRIVATE_ASSETS_RECOVERY_NAMESPACE_SHA256: namespace,
    ACCOUNT: { async fetch(request) {
      assert.equal(request.headers.get(privateAssetRecoveryNamespaceHeader), namespace);
      assert.equal(request.headers.get(checkpoint), checkpointOwner);
      calls.push(await request.json());
      return new Response(null, { status: 404 });
    } } };
  const send = (path, method, env = binding, target = account) => worker.fetch(new Request(target + path, { method,
    headers: { Origin: site, Cookie: `${sessionName}=${random()}`, [checkpoint]: checkpointOwner,
      [privateAssetRecoveryNamespaceHeader]: 'b'.repeat(64) },
  }), env);
  await status(send(upload, 'PUT'), 404);
  await status(send(upload + '/confirm', 'POST'), 404);
  await status(send(assetUrl('current'), 'GET'), 404);
  await status(send(assetUrl('working', 4, 'room-a'), 'GET'), 404);
  await status(send(draftExportUrl(), 'GET'), 404);
  await status(send(draftExportUrl(), 'HEAD'), 404);
  await status(send(assetUrl('retained'), 'GET', binding, 'https://other.invalid'), 404);
  await status(send(assetUrl('retained'), 'GET', { ...binding, PRIVATE_ASSETS_TRACK_WRITES: '1' }), 404);
  await status(send(assetUrl('retained'), 'GET', { ...binding, PRIVATE_ASSETS_NATIVE_MCP_ENABLED: '1' }), 404);
  await status(send(assetUrl('retained'), 'GET', { ...binding, PRIVATE_ASSETS_RECOVERY_NAMESPACE_SHA256: '' }), 404);
  assert.deepEqual(calls, []);
  await status(send(assetUrl('retained'), 'HEAD'), 404);
  assert.deepEqual(calls, [{ action: 'authorize-read', method: 'HEAD', projectId: 'paper-a', assetId: uploadId,
    snapshotId: 'saved-a', path: approvedPath, revision: 4, scope: 'retained' }]);
});

test('retries only the original trusted write settlement after an ambiguous Account response', async () => {
  const body = Buffer.from('Exact provider write');
  const sha256 = createHash('sha256').update(body).digest('hex');
  const writeReceipt = random();
  const secret = random();
  const signed = { Origin: site, Cookie: sessionName + '=' + random(), [checkpoint]: random() };
  const key = 'staged/' + uploadId;
  for (const { replies, expected } of [
    { replies: [503, 204], expected: 204 },
    { replies: [new TypeError('Account connection dropped'), 204], expected: 204 },
    { replies: [404], expected: 503 },
    { replies: [403], expected: 503 },
    { replies: [503, 503], expected: 503 },
  ]) {
    const calls = [];
    let settlementCount = 0;
    let providerPuts = 0;
    const env = { ...siteBindings, PRIVATE_ASSETS_TRACK_WRITES: '1', ACCOUNT_CONTROL_ORIGIN: account,
      PRIVATE_ASSETS_CONTROL_KEY: secret,
      ACCOUNT: { async fetch(request) {
        assert.equal(request.url, account + controlPath);
        assert.equal(request.headers.get('Authorization'), 'Bearer ' + secret);
        assert.equal(request.headers.get(writeReceiptHeader), null);
        for (const [header, value] of Object.entries(signed)) assert.equal(request.headers.get(header), value);
        const decision = await request.json();
        calls.push(decision);
        if (decision.action === 'begin-upload') return Response.json({ key, bytes: body.length, sha256, writeReceipt });
        const reply = replies[settlementCount++];
        if (reply instanceof TypeError) throw reply;
        return new Response(null, { status: reply });
      } },
      PRIVATE_PAYLOADS: { async put(objectKey, stream, options) {
        providerPuts++;
        assert.equal(objectKey, key);
        assert.equal(options.onlyIf.get('If-None-Match'), '*');
        assert.equal(options.sha256, sha256);
        assert.deepEqual(options.customMetadata, { [writeReceiptMetadata]: writeReceipt });
        assert.deepEqual(Buffer.from(await new Response(stream).arrayBuffer()), body);
        return { key, size: body.length, version: 'exact-version', etag: '1'.repeat(32),
          checksums: { sha256: Buffer.from(sha256, 'hex') } };
      } },
    };
    await status(worker.fetch(new Request(account + upload, { method: 'PUT', body,
      headers: { ...signed, 'Content-Length': String(body.length) } }), env), expected);
    assert.equal(providerPuts, 1);
    const finish = { uploadId, action: 'finish-upload', writeReceipt, outcome: 'settled' };
    assert.deepEqual(calls, [{ uploadId, action: 'begin-upload', bytes: body.length }, ...replies.map(() => finish)]);
  }
});

test('carries only the stored tracked write receipt on a verified confirmation after a lost provider reply', async () => {
  const body = Buffer.from('Stored before its provider reply was lost');
  const sha256 = createHash('sha256').update(body).digest('hex');
  const pending = { key: 'staged/' + uploadId, bytes: body.length, sha256 };
  const ordinaryUploadId = 'ordinary-' + uploadId;
  const ordinary = { ...pending, key: 'staged/' + ordinaryUploadId };
  const observed = { ...pending, r2Version: 'exact-version', etag: '1'.repeat(32) };
  const writeReceipt = random();
  const otherReceipt = random();
  const intent = '1796601602000.' + random();
  const secret = random();
  const signed = { Origin: site, Cookie: sessionName + '=' + random(), [checkpoint]: random() };
  const reference = { kind: 'private-asset-v1', assetId: uploadId, sha256, bytes: body.length };
  const calls = [];
  let stored;
  let allowConfirmation = true;
  let allowCommit = true;
  let heads = 0;

  const env = { ...siteBindings, ACCOUNT_CONTROL_ORIGIN: account, PRIVATE_ASSETS_CONTROL_KEY: secret,
    ACCOUNT: { async fetch(request) {
      assert.equal(request.url, account + controlPath);
      assert.equal(request.headers.get('Authorization'), 'Bearer ' + secret);
      for (const [header, value] of Object.entries(signed)) assert.equal(request.headers.get(header), value);
      const message = await request.json();
      calls.push([message, request.headers.get(writeReceiptHeader)]);
      switch (message.action) {
        case 'authorize-upload': return Response.json(ordinary);
        case 'begin-upload': return Response.json({ ...pending, writeReceipt });
        case 'authorize-confirm': return allowConfirmation ? Response.json({ ...pending, intent }) : new Response(null, { status: 404 });
        case 'commit-upload': return allowCommit ? Response.json({ ...observed, assetId: uploadId }) : new Response(null, { status: 404 });
        case 'authorize-read': return Response.json({ ...observed, intent });
        case 'confirm-read': return Response.json(observed);
        default: assert.fail('Unexpected control action: ' + message.action);
      }
    } },
    PRIVATE_PAYLOADS: {
      async put(key, stream, options) {
        assert.equal(options.onlyIf.get('If-None-Match'), '*');
        assert.equal(options.sha256, sha256);
        assert.deepEqual(Buffer.from(await new Response(stream).arrayBuffer()), body);
        const object = { key, size: body.length, version: observed.r2Version, etag: observed.etag,
          checksums: { sha256: Buffer.from(sha256, 'hex') } };
        if (key === ordinary.key) {
          assert.equal(options.customMetadata, undefined);
          return object;
        }
        assert.equal(key, pending.key);
        assert.equal(stored, undefined);
        stored = { ...object, customMetadata: options.customMetadata };
        throw new TypeError('The stored write lost its provider reply');
      },
      async head(key) {
        assert.equal(key, pending.key);
        heads++;
        return stored;
      },
      async get(key, options) {
        assert.equal(key, pending.key);
        assert.deepEqual(options.onlyIf, { etagMatches: observed.etag });
        return { ...stored, body: new Response(body).body };
      },
    },
  };
  const tracked = { ...env, PRIVATE_ASSETS_TRACK_WRITES: '1' };
  // A caller's same-named header is unrelated to the receipt stored by the provider.
  const request = (path, method, payload) => new Request(account + path, { method, body: payload,
    headers: { ...signed, [writeReceiptHeader]: otherReceipt, ...(payload && { 'Content-Length': String(payload.length) }) },
  });
  const takeCalls = () => calls.splice(0);

  await status(worker.fetch(request(`${prefix}/uploads/${ordinaryUploadId}`, 'PUT', body), env), 204);
  assert.deepEqual(takeCalls(), [[{ action: 'authorize-upload', uploadId: ordinaryUploadId }, null]]);
  await status(worker.fetch(request(upload, 'PUT', body), tracked), 503);
  assert.deepEqual(stored?.customMetadata, { [writeReceiptMetadata]: writeReceipt });
  assert.deepEqual(takeCalls(), [[{ action: 'begin-upload', uploadId, bytes: body.length }, null]]);

  const { default: fresh } = await import('../../tools/latex-private-assets-worker.mjs?confirm-tracked-write');
  const confirm = (binding = tracked) => fresh.fetch(request(upload + '/confirm', 'POST'), binding);
  const authorization = [{ action: 'authorize-confirm', uploadId }, null];
  const commit = { action: 'commit-upload', uploadId, intent, observed };
  const confirmed = await status(confirm(), 200);
  assert.equal(confirmed.headers.get(writeReceiptHeader), null);
  assert.deepEqual(await confirmed.json(), reference);
  assert.deepEqual(takeCalls(), [authorization, [commit, writeReceipt]]);

  const stamped = stored;
  for (const customMetadata of [undefined, { [writeReceiptMetadata]: 'invalid' }]) {
    stored = { ...stamped, customMetadata };
    assert.deepEqual(await (await status(confirm(), 200)).json(), reference);
    assert.deepEqual(takeCalls(), [authorization, [commit, null]]);
  }
  stored = stamped;
  assert.deepEqual(await (await status(confirm(env), 200)).json(), reference);
  assert.deepEqual(takeCalls(), [authorization, [commit, null]]);

  const read = await status(fresh.fetch(request(assetUrl('current'), 'GET'), tracked), 200);
  assert.deepEqual(Buffer.from(await read.arrayBuffer()), body);
  const scope = { projectId: 'paper-a', assetId: uploadId, snapshotId: 'saved-a', path: approvedPath, revision: 4, scope: 'current', method: 'GET' };
  assert.deepEqual(takeCalls(), [[{ ...scope, action: 'authorize-read' }, null],
    [{ ...scope, action: 'confirm-read', intent, observed }, null]]);

  stored = { ...stamped, checksums: { sha256: Buffer.alloc(32) } };
  await status(confirm(), 503);
  assert.deepEqual(takeCalls(), [authorization]);
  stored = stamped;
  allowConfirmation = false;
  const beforeDenied = heads;
  await status(confirm(), 404);
  assert.equal(heads, beforeDenied);
  assert.deepEqual(takeCalls(), [authorization]);
  allowConfirmation = true;
  allowCommit = false;
  await status(confirm(), 404);
  assert.deepEqual(takeCalls(), [authorization, [commit, writeReceipt]]);
});

const runtimeManifest = process.env.FELLOWERA_TEST_WRANGLER_MANIFEST;

for (const tracked of [false, true]) test(`streams immutable Workerd R2 uploads and exact attachment reads with tracking ${tracked ? 'on' : 'off'}`, {
  skip: !runtimeManifest && 'Supply the local Wrangler package manifest to replay native Workerd.',
  timeout: 25_000,
}, async () => {
  assert.ok(Object.values(networkInterfaces()).flat().every((entry) => entry.internal), 'Expected a loopback-only namespace.');
  const runtime = createRequire(runtimeManifest);
  assert.equal(runtime('./package.json').version, '4.168.0');
  assert.equal(runtime('miniflare/package.json').version, '5.20261123.1-beta');
  assert.equal(runtime('workerd/package.json').version, '1.20261123.1');
  const { Miniflare } = runtime('miniflare');
  const controlKey = random();
  const session = random();
  const owner = { Cookie: `${sessionName}=${session}; unrelated-workbench-setting=1`, [checkpoint]: random() };
  const allowedCookie = `${sessionName}=${session}`;
  const fixture = Buffer.from(Uint8Array.from({ length: tracked ? 2_200_000 : 131_072 },
    (_, index) => (index * 13 + Math.floor(index / 153)) % 256));
  const sha256 = createHash('sha256').update(fixture).digest('hex');
  const pending = { key: 'staged/' + uploadId, bytes: fixture.byteLength, sha256 };
  const intent = '1796601602000.' + random();
  const calls = [];
  const inProgress = new Set();
  let settled = 0;
  let ready;
  let readable = true;
  let retiredCurrent = false;
  let revokeAtConfirmation = false;
  let unavailable = false;
  let stageEntered;
  const rejectedFullBody = new Set();
  let shortInput = Promise.withResolvers();
  const progress = Promise.withResolvers();
  const transferId = '6'.repeat(48);

  async function decision(request) {
    assert.equal(request.url, account + controlPath);
    assert.equal(request.method, 'POST');
    assert.ok(request.headers.get('Authorization') === 'Bearer ' + controlKey);
    assert.ok(request.headers.get('Cookie') === allowedCookie);
    assert.ok(request.headers.get(checkpoint) === owner[checkpoint]);
    assert.equal(request.headers.get('Origin'), site);
    assert.equal(request.headers.get('Content-Type'), 'application/json');
    const body = await request.text();
    assert.ok(Buffer.byteLength(body) < 700, 'the control hop receives short JSON only');
    const { action, observed, intent: presentedIntent, ...scope } = JSON.parse(body);
    calls.push(action);
    const deny = () => new Response(null, { status: 404 });
    if (unavailable) return new Response(null, { status: 503 });
    if (action === 'report-upload-progress') {
      assert.equal(tracked, true);
      assert.equal(scope.uploadId, uploadId);
      assert.equal(scope.transferId, transferId);
      assert.ok(scope.bytes >= 1024 * 1024 && scope.bytes <= fixture.length);
      assert.equal(inProgress.size >= 1, true);
      progress.resolve(scope.bytes);
      return new Response(null, { status: 204 });
    }
    if (action === 'begin-upload') {
      assert.equal(tracked, true);
      if (scope.bytes !== fixture.length) return deny();
      assert.deepEqual(scope, { uploadId, bytes: fixture.length });
      if (ready) return Response.json(ready);
      const writeReceipt = random();
      inProgress.add(writeReceipt);
      stageEntered?.();
      return Response.json({ ...pending, writeReceipt });
    }
    if (action === 'finish-upload') {
      assert.equal(tracked, true);
      assert.equal(scope.uploadId, uploadId);
      assert.ok(inProgress.delete(scope.writeReceipt));
      if (scope.outcome === 'settled') {
        assert.equal((await bucket.head(pending.key)).size, fixture.length);
        settled++;
      } else if (scope.outcome === 'input-incomplete') {
        shortInput.resolve(scope.inputBytes);
      } else assert.equal(scope.outcome, 'not-started');
      return new Response(null, { status: 204 });
    }
    if (action === 'authorize-upload' || action === 'authorize-confirm' || action === 'commit-upload') {
      assert.deepEqual(scope, { uploadId });
      if (action === 'authorize-upload') {
        stageEntered?.();
        return Response.json(ready || pending);
      }
      if (action === 'authorize-confirm') return Response.json({ ...(ready || pending), intent });
      assert.equal(presentedIntent, intent);
      const { key, bytes, sha256: actualHash, r2Version, etag } = observed;
      assert.deepEqual({ key, bytes, sha256: actualHash }, pending);
      assert.ok(r2Version && etag);
      if (ready) assert.deepEqual(ready, observed);
      ready = observed;
      return Response.json({ ...ready, assetId: uploadId });
    }
    const { method, roomEpoch, draftDigest, scope: mode, ...identity } = scope;
    assert.ok(['authorize-read', 'confirm-read'].includes(action));
    assert.ok(['GET', 'HEAD'].includes(method));
    if (!ready || !readable || (retiredCurrent && mode !== 'retained')) return deny();
    const known = { projectId: 'paper-a', assetId: uploadId, snapshotId: 'saved-a', path: approvedPath, revision: 4 };
    if (Object.keys(known).some((name) => known[name] !== identity[name]) || (mode === 'working' && roomEpoch !== 'room-a')) return deny();
    if (mode === 'draft-export' && (draftDigest !== approvedDraftDigest || roomEpoch !== undefined)) return deny();
    if (action === 'authorize-read') return Response.json({ ...ready, intent });
    assert.equal(presentedIntent, intent);
    assert.deepEqual(observed, ready);
    if (revokeAtConfirmation) {
      readable = false;
      return deny();
    }
    return Response.json(ready);
  }

  const sourceFiles = ['tools/latex-private-assets-worker.mjs', 'src/shared/account-api.js',
    'src/latex/accountRoomLimits.js', 'src/latex/privateAssetReference.js', 'src/latex/projectPaths.js'];
  const modules = Object.fromEntries(sourceFiles.map((path) => {
    let contents = readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
    if (tracked && path === 'src/latex/accountRoomLimits.js') {
      contents = contents.replace('accountUploadIdleMs = 30_000', 'accountUploadIdleMs = 2000');
    }
    return [path, { type: 'esm', contents }];
  }));
  const env = Object.fromEntries(Object.entries({ ...siteBindings, ACCOUNT_CONTROL_ORIGIN: account,
    ...(tracked && { PRIVATE_ASSETS_TRACK_WRITES: '1' }),
    PRIVATE_ASSETS_CONTROL_KEY: controlKey }).map(([name, value]) => [name, { type: 'json', value }]));
  const miniflare = new Miniflare({ host: '127.0.0.1', port: 0, cf: false, telemetry: { enabled: false }, workers: [{ config: {
    name: 'private-assets-test', compatibilityDate: '2026-11-23', manifest: { mainModule: sourceFiles[0], modules },
    env: { ...env, PRIVATE_PAYLOADS: { type: 'r2', name: 'private-attachment-fixture' }, ACCOUNT: { type: 'fetcher', handler: decision } },
  } }] });
  let bucket;
  try {
    const base = await miniflare.ready;
    assert.equal(base.hostname, '127.0.0.1');
    bucket = await miniflare.getR2Bucket('PRIVATE_PAYLOADS');
    const target = (path) => new URL(path, base);
    const signed = { Origin: site, ...owner };
    const fetchSigned = (path, options = {}) => fetch(target(path), {
      ...options, headers: { ...signed, ...options.headers }, signal: AbortSignal.timeout(7000),
    });
    const put = (body = fixture) => fetchSigned(upload, { method: 'PUT', body: new Blob([body], { type: 'application/octet-stream' }) });
    const confirm = () => fetchSigned(upload + '/confirm', { method: 'POST' });
    await status(confirm(), 409);
    await status(put(fixture.subarray(0, 100)), tracked ? 404 : 400);
    const incorrect = Buffer.from(fixture);
    incorrect[0] ^= 1;
    await status(put(incorrect), 422);
    assert.equal((await bucket.list()).objects.length, 0);
    for (const receipt of inProgress) rejectedFullBody.add(receipt);

    const authorized = new Promise((resolve) => { stageEntered = resolve; });
    const partial = httpRequest(target(upload), { method: 'PUT', headers: { ...signed, 'Content-Length': String(fixture.length) } });
    const closed = new Promise((resolve) => partial.once('close', resolve));
    partial.on('error', () => {});
    try {
      partial.write(fixture.subarray(0, 1024));
      const timer = AbortSignal.timeout(3000);
      await Promise.race([authorized, once(timer, 'abort').then(() => assert.fail('Partial upload did not reach its authorization step.'))]);
      await delay(100);
    } finally {
      partial.destroy();
      await closed;
      stageEntered = undefined;
    }
    if (tracked) {
      const deadline = AbortSignal.timeout(4000);
      const counted = await Promise.race([shortInput.promise,
        once(deadline, 'abort').then(() => assert.fail('Short input did not settle its original receipt.'))]);
      assert.equal(counted, 1024);
      assert.deepEqual(inProgress, rejectedFullBody, 'the short body cannot settle the prior full-body failure');

      shortInput = Promise.withResolvers();
      const stalled = httpRequest(target(upload), { method: 'PUT', headers: { ...signed, 'Content-Length': String(fixture.length) } });
      const responseReady = once(stalled, 'response');
      try {
        stalled.write(fixture.subarray(0, 2048));
        const [response] = await responseReady;
        response.resume();
        assert.equal(response.statusCode, 408);
        assert.equal(await shortInput.promise, 2048);
        assert.deepEqual(inProgress, rejectedFullBody, 'the stalled input settles only its own attempt');
      } finally { stalled.destroy(); }
    }
    await status(confirm(), 409);
    assert.equal((await bucket.list()).objects.length, 0);

    if (tracked) {
      const firstPart = 1_200_000;
      const transferring = httpRequest(target(upload), { method: 'PUT', headers: { ...signed,
        'Content-Length': String(fixture.length), 'Content-Type': 'application/octet-stream; transfer=' + transferId } });
      const completed = once(transferring, 'response');
      try {
        transferring.write(fixture.subarray(0, firstPart));
        const deadline = AbortSignal.timeout(4000);
        const count = await Promise.race([progress.promise,
          once(deadline, 'abort').then(() => assert.fail('Worker did not report bytes before the upload finished.'))]);
        assert.ok(count <= firstPart);
        assert.equal(await bucket.head(pending.key), null);
        transferring.end(fixture.subarray(firstPart));
        const [response] = await completed;
        response.resume();
        assert.equal(response.statusCode, 204);
      } finally { transferring.destroy(); }
    } else await status(put(), 204);
    const stored = await bucket.head(pending.key);
    assert.equal(Buffer.from(stored.checksums.sha256).toString('hex'), sha256);
    await status(put(), 204);
    assert.equal((await bucket.head(pending.key)).version, stored.version);
    await status(fetchSigned(assetUrl('current')), 404);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await status(confirm(), 200);
      assert.deepEqual(await response.json(), { kind: 'private-asset-v1', assetId: uploadId, sha256, bytes: fixture.length });
    }
    await status(put(), 204);
    assert.equal((await bucket.head(pending.key)).version, stored.version);
    assert.equal((await bucket.list()).objects.length, 1);
    assert.equal(settled, tracked ? 2 : 0, 'only resolved provider PUTs report settlement');
    if (tracked) assert.equal(inProgress.size, 1, 'a provider failure after receiving all bytes remains unresolved');

    function checkBrowserMetadata(response) {
      assert.equal(response.headers.get('Content-Length'), String(fixture.length));
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), site);
      assert.equal(response.headers.get('Access-Control-Allow-Credentials'), 'true');
      assert.match(response.headers.get('Access-Control-Expose-Headers'), /(?:^|,)\s*etag\s*(?:,|$)/iu);
      assert.equal(response.headers.get('ETag'), stored.httpEtag);
    }

    async function load(path) {
      const response = await status(fetchSigned(path), 200);
      checkBrowserMetadata(response);
      let length = 0;
      const hash = createHash('sha256');
      for await (const bytes of response.body) {
        length += bytes.byteLength;
        hash.update(bytes);
      }
      assert.equal(length, fixture.length);
      assert.equal(hash.digest('hex'), sha256);
    }
    await load(assetUrl('working', 4, 'room-a'));
    await status(fetchSigned(assetUrl('working', 4, 'room-b')), 404);
    await load(assetUrl('current'));
    await load(draftExportUrl());
    for (const path of [assetUrl('working', 4, 'room-a'), assetUrl('current'), draftExportUrl()]) {
      const head = await status(fetchSigned(path, { method: 'HEAD' }), 200);
      checkBrowserMetadata(head);
      assert.equal((await head.arrayBuffer()).byteLength, 0);
    }
    await status(fetchSigned(draftExportUrl('b2'.repeat(32))), 404);
    await status(fetchSigned(assetUrl('current'), { headers: { Range: 'bytes=0-15' } }), 400);
    await status(fetchSigned(assetUrl('current', 4, null, 'figures/another.png')), 404);
    retiredCurrent = true;
    await status(fetchSigned(assetUrl('current')), 404);
    await load(assetUrl('retained'));
    unavailable = true;
    await status(fetchSigned(assetUrl('retained')), 503);
    unavailable = false;
    revokeAtConfirmation = true;
    await status(fetchSigned(assetUrl('retained')), 404);
    assert.equal(calls.at(-1), 'confirm-read');
    await status(fetchSigned(assetUrl('retained')), 404);
    assert.equal(calls.at(-1), 'authorize-read');
    await bucket.delete(pending.key);
    await status(put(), 503);
    await status(confirm(), 503);
    assert.equal((await bucket.list()).objects.length, 0, 'a finalized upload retry cannot create a new R2 version');
  } finally {
    await miniflare.dispose();
  }
});
