import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import * as Y from 'yjs';
import { materializeAccountPrivateAssets, materializeSavedPrivateAssets, replaceAccountPrivateAsset, stageAccountPrivateAssets,
  uploadReservedPrivateAsset } from '../../src/latex/accountPrivateAssets.js';
import { exportProject } from '../../src/latex/archive.js';
import { isPrivateAssetReference, privateAssetUploadPartBytes, privateProjectAssets } from '../../src/latex/privateAssetReference.js';
import { addFiles, fileSize, projectMaps, putProject, sameTypesetting, snapshot, validateFiles } from '../../src/latex/project.js';
import { reviewFingerprint, sha256 } from '../../src/latex/reviewExchange.js';

const projectId = 'project-1';
const path = 'fonts/experiment.ttf';
const owner = 'A'.repeat(43);
const data = Uint8Array.of(253, 18, 178, 195);
const source = { title: 'Example', main: 'main.tex', engine: 'pdflatex', files: { 'main.tex': 'Figure' } };
const reference = { kind: 'private-asset-v1', assetId: 'asset-1', bytes: data.length, sha256: await sha256(data) };
const draft = { ...source, files: { ...source.files, [path]: reference } };
const head = { id: projectId, role: 'owner', privateAssets: true, revision: 2, snapshotId: 'version-2' };
const headPath = '/api/latex/projects/' + projectId;
const uploadPath = '/api/latex/payload/uploads/' + reference.assetId;

function connection(role = 'owner') {
  const state = { status: 'synced', proof: { roomEpoch: 'epoch-1', checkpointOwner: owner, privateAssets: true, privateAssetReplacement: true } };
  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const saved = new Set();
  return {
    state,
    notify: () => listeners.forEach((listener) => listener()),
    notifySaved: (revision) => saved.forEach((listener) => listener({ revision }, state.proof)),
    room: { project: { id: projectId, role }, connection: { getStatus: () => state.status, subscribe, checkpoint: {
      getCapability: () => state.proof,
      subscribe,
      subscribeSavedHead(listener) {
        saved.add(listener);
        return () => saved.delete(listener);
      },
    } } },
  };
}

function bytesResponse(body, length = data.length) {
  return new Response(body, { headers: { 'Content-Length': String(length) } });
}

test('keeps a verified private attachment as a short Yjs reference with the same review fingerprint as the bytes', async () => {
  const doc = new Y.Doc();
  const copy = new Y.Doc();
  try {
    putProject(doc, source);
    addFiles(doc, { [path]: reference });
    const update = Y.encodeStateAsUpdate(doc);
    assert.ok(update.byteLength < 1000);
    Y.applyUpdate(copy, update);
    const restored = snapshot(copy);
    assert.deepEqual(privateProjectAssets(restored), [{ path, ...{ assetId: reference.assetId, bytes: reference.bytes, sha256: reference.sha256 } }]);
    assert.equal(fileSize(restored.files[path]), data.length);
    assert.ok(sameTypesetting(restored, snapshot(doc)));
    assert.ok(!sameTypesetting(restored, { ...restored, files: { ...restored.files, [path]: { ...reference, sha256: '0'.repeat(64) } } }));
    assert.equal(await reviewFingerprint(restored), await reviewFingerprint({ ...restored, files: { ...restored.files, [path]: data } }));
    await assert.rejects(exportProject(restored), /private attachments/u);
    assert.ok((await exportProject({ ...restored, files: { ...restored.files, [path]: data } })).size > 100);
  } finally {
    copy.destroy();
    doc.destroy();
  }
});

test('rejects oversized and malformed references and keeps manuscript sources inline', () => {
  for (const invalid of [{ ...reference, path }, { ...reference, bytes: 0 }, { ...reference, bytes: 33 * 1024 * 1024 },
    { ...reference, assetId: '../asset' }, { ...reference, sha256: 'F'.repeat(64) }]) {
    assert.equal(isPrivateAssetReference(invalid), false);
    assert.throws(() => validateFiles({ [path]: invalid }), /Unsupported project file/u);
  }
  assert.throws(() => validateFiles({ 'main.tex': reference }), /Unsupported project file/u);
});

test('classifies ordinary binary files without enumerating their indexed bytes', () => {
  const oversizedEnumeration = new Proxy(new Uint8Array(16), {
    ownKeys() { assert.fail('A binary file was enumerated as a private attachment record'); },
  });
  assert.equal(isPrivateAssetReference(oversizedEnumeration), false);
  assert.deepEqual(privateProjectAssets({ files: { 'figures/plot.pdf': oversizedEnumeration } }), []);
  assert.equal(isPrivateAssetReference(Object.assign(new Uint8Array(), reference)), false);
});

test('a transport outage leaves the document unchanged and an explicit retry reuses the same upload intent', async () => {
  const { room } = connection();
  const operations = new Map();
  const progress = [];
  const reservations = [];
  const confirmations = [];
  let uploads = 0;
  const request = async (url, options) => {
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], owner);
    if (url === headPath) return Response.json(head);
    if (url === headPath + '/private-assets/uploads') {
      assert.deepEqual(JSON.parse(options.body), { path, byteLength: data.length, sha256: reference.sha256, snapshotId: head.snapshotId });
      assert.equal(options.headers['X-Strata-Expected-Revision'], '2');
      reservations.push(options.headers['Idempotency-Key']);
      return Response.json({ uploadId: reference.assetId, expiresAt: new Date(Date.now() + 60_000).toISOString() }, { status: 201 });
    }
    if (url === uploadPath) {
      assert.equal(options.method, 'PUT');
      assert.deepEqual(new Uint8Array(await options.body.arrayBuffer()), data);
      return new Response(null, { status: ++uploads === 1 ? 503 : 204 });
    }
    assert.equal(url, uploadPath + '/confirm');
    assert.equal(options.method, 'POST');
    confirmations.push(uploads === 1 ? 409 : 200);
    if (uploads === 1) return new Response(new ReadableStream({ start(controller) { controller.close(); } }), { status: 409 });
    return Response.json(reference);
  };
  const additions = { [path]: data, 'notes.txt': 'Supplement' };
  const opts = { signal: new AbortController().signal, request, operations, onProgress: (value) => progress.push(value) };
  await assert.rejects(stageAccountPrivateAssets(room, additions, opts), { code: 'private-asset-upload', path });
  assert.deepEqual(additions[path], data);
  assert.deepEqual(await stageAccountPrivateAssets(room, additions, opts), { [path]: reference, 'notes.txt': 'Supplement' });
  assert.equal(uploads, 2);
  assert.equal(reservations.length, 2);
  assert.equal(reservations[0], reservations[1]);
  assert.deepEqual(confirmations, [409, 200]);
  assert.ok(progress.every((step) => step.total === data.length && step.phase === 'upload'));
});

for (const lost of ['upload', 'confirmation']) test(`checks the same staged attachment before resending after losing the ${lost} reply`, async () => {
  const { room } = connection();
  const operations = new Map();
  const reserves = [];
  let writes = 0;
  let confirmations = 0;
  let reply = () => Response.json(reference);
  const request = async (url, options) => {
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], owner);
    if (url === headPath) return Response.json(head);
    if (url === headPath + '/private-assets/uploads') {
      reserves.push(options.headers['Idempotency-Key']);
      return Response.json({ uploadId: reference.assetId, expiresAt: new Date(Date.now() + 60_000).toISOString() },
        { status: reserves.length === 1 ? 201 : 200 });
    }
    if (url === uploadPath) {
      assert.equal(++writes, 1, 'Already staged bytes must not be sent again');
      assert.deepEqual(new Uint8Array(await options.body.arrayBuffer()), data);
      if (lost === 'upload') throw new TypeError('The upload response was lost after staging the bytes.');
      return new Response(null, { status: 204 });
    }
    assert.equal(url, uploadPath + '/confirm');
    assert.equal(options.method, 'POST');
    assert.equal(options.body, undefined);
    confirmations++;
    if (lost === 'confirmation' && confirmations === 1) throw new TypeError('The confirmation response was lost.');
    return reply();
  };
  const additions = { [path]: data };
  const retry = () => stageAccountPrivateAssets(room, additions, { signal: new AbortController().signal, request, operations });
  await assert.rejects(retry(), { code: 'private-asset-upload', path });
  for (const refusal of [404, 503, 409]) {
    reply = () => Response.json({ error: 'unavailable' }, { status: refusal });
    await assert.rejects(retry(), { code: 'private-asset-upload', path });
    assert.equal(writes, 1, 'A confirmation refusal must not send more bytes');
  }
  reply = () => new Response(Uint8Array.of(1), { status: 409 });
  await assert.rejects(retry(), { code: 'private-asset-upload', path });
  assert.equal(writes, 1, 'A malformed missing reply must not send more bytes');
  reply = () => Response.json(reference);
  assert.deepEqual(await retry(), { [path]: reference });
  assert.equal(writes, 1);
  assert.equal(confirmations, lost === 'upload' ? 5 : 6);
  assert.equal(reserves.length, 6);
  assert.equal(new Set(reserves).size, 1);
});

test('does not resend an absent attachment after the signed checkpoint changes during its confirmation', async () => {
  const { room, state } = connection();
  const operations = new Map();
  const calls = [];
  const request = async (url, options) => {
    calls.push([url, options.method]);
    if (url === headPath) return Response.json(head);
    if (url === headPath + '/private-assets/uploads') {
      return Response.json({ uploadId: reference.assetId, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    }
    if (url === uploadPath) throw new TypeError('The write result was lost.');
    assert.equal(url, uploadPath + '/confirm');
    state.proof = { ...state.proof, checkpointOwner: 'B'.repeat(43) };
    return new Response(null, { status: 409 });
  };
  const retry = () => stageAccountPrivateAssets(room, { [path]: data }, { signal: new AbortController().signal, request, operations });
  await assert.rejects(retry(), { code: 'private-asset-upload', path });
  await assert.rejects(retry(), { code: 'private-asset-upload', path });
  assert.deepEqual(calls.filter(([url]) => url.startsWith(uploadPath)), [[uploadPath, 'PUT'], [uploadPath + '/confirm', 'POST']]);
});

test('a delayed parts check can fall back to a full upload only in the original room', async t => {
  const bytes = new Uint8Array(privateAssetUploadPartBytes + 1);
  const receipt = { ...reference, bytes: bytes.length, sha256: await sha256(bytes) };
  for (const status of [404, 405, 'offline', 'unchanged']) await t.test(String(status), async () => {
    const { room, state } = connection();
    const calls = [];
    const request = async (url, options) => {
      if (url === headPath) return Response.json(head);
      if (url === headPath + '/private-assets/uploads') {
        return Response.json({ uploadId: receipt.assetId, expiresAt: new Date(Date.now() + 60_000).toISOString() });
      }
      calls.push(options.method ?? 'GET');
      if (url === uploadPath + '/parts') {
        await nextTurn();
        if (status === 'unchanged') return new Response(null, { status: 404 });
        state.proof = { ...state.proof, roomEpoch: 'epoch-2' };
        if (status === 'offline') throw new TypeError('Parts route is unavailable.');
        return new Response(null, { status });
      }
      if (url === uploadPath) return new Response(null, { status: 204 });
      assert.equal(url, uploadPath + '/confirm');
      return Response.json(receipt);
    };
    const result = stageAccountPrivateAssets(room, { [path]: bytes }, { request, operations: new Map(), signal: new AbortController().signal });
    if (status === 'unchanged') assert.deepEqual(await result, { [path]: receipt });
    else await assert.rejects(result, { code: 'private-asset-upload', path });
    assert.deepEqual(calls, status === 'unchanged' ? ['GET', 'PUT', 'POST'] : ['GET']);
  });
});

test('cancelled multipart uploads ignore late receipts and stop before assembly', async t => {
  const bytes = new Uint8Array(privateAssetUploadPartBytes + 1);
  const upload = { uploadId: reference.assetId, data: bytes, digest: await sha256(bytes) };
  for (const stage of ['discovery', 'write', 'final progress']) await t.test(stage, async () => {
    const controller = new AbortController();
    const calls = [];
    const progress = [];
    const partTransport = {};
    const request = async (url, { method = 'GET' }) => {
      calls.push(method);
      if (method === 'GET') {
        if (stage === 'discovery') controller.abort();
        return Response.json({ parts: [], complete: false });
      }
      if (stage === 'write') controller.abort();
      return new Response(null, { status: 204 });
    };
    const onProgress = value => {
      progress.push(value);
      if (value === bytes.length) controller.abort();
    };
    await assert.rejects(uploadReservedPrivateAsset({ headers: {}, verify() {} }, upload,
      { signal: controller.signal, partTransport, request, onProgress }), { name: 'AbortError' });
    assert.equal(Boolean(partTransport.resumable), stage !== 'discovery');
    assert.deepEqual(progress, stage === 'final progress' ? [privateAssetUploadPartBytes, bytes.length] : []);
    assert.deepEqual(calls, stage === 'discovery' ? ['GET'] : stage === 'write' ? ['GET', 'PUT'] : ['GET', 'PUT', 'PUT']);
  });
});

test('attachment polling stops on a scope change but retries a transient failure', async t => {
  const bytes = new Uint8Array(1024 * 1024 + 1);
  const upload = { uploadId: reference.assetId, data: bytes, digest: await sha256(bytes) };
  for (const mode of ['before poll', 'during poll', 'retry']) await t.test(mode, async child => {
    child.mock.timers.enable({ apis: ['setTimeout'] });
    const pending = Promise.withResolvers();
    const progress = [];
    let stale = false;
    let polls = 0;
    let confirmations = 0;
    const scope = { headers: {}, verify() { if (stale) throw new Error('Room changed'); } };
    const request = async (url, { method }) => {
      if (method === 'PUT') return pending.promise;
      if (url === uploadPath + '/confirm') {
        confirmations++;
        return Response.json({ ...reference, bytes: bytes.length, sha256: upload.digest });
      }
      polls++;
      if (mode === 'retry' && polls === 1) throw new TypeError('Connection interrupted');
      if (mode === 'during poll') stale = true;
      return Response.json({ value: polls * 100 });
    };
    const result = uploadReservedPrivateAsset(scope, upload, { request, onProgress: value => progress.push(value) });
    stale = mode === 'before poll';
    for (let i = 0; i < 3; i++) {
      child.mock.timers.tick(1500);
      await nextTurn();
    }
    pending.resolve(new Response(null, { status: 204 }));
    if (mode === 'retry') await result;
    else await assert.rejects(result, /Room changed/u);
    child.mock.timers.tick(1500);
    await nextTurn();
    assert.equal(polls, { 'before poll': 0, 'during poll': 1, retry: 3 }[mode]);
    assert.equal(confirmations, mode === 'retry' ? 1 : 0);
    assert.deepEqual(progress, mode === 'retry' ? [200, 300] : []);
  });
});

test('retains an uncertain operation until the server explicitly reports its expiration or conflict', async () => {
  const { room } = connection();
  const operations = new Map();
  const attempts = [];
  const request = async (url, options) => {
    if (url === headPath) return Response.json(head);
    if (url === headPath + '/private-assets/uploads') {
      attempts.push(options.headers['Idempotency-Key']);
      if (attempts.length === 1) throw new TypeError('The response was lost.');
      if (attempts.length === 2) return Response.json({ error: 'private-asset-conflict' }, { status: 409 });
      return Response.json({ uploadId: reference.assetId, expiresAt: new Date(Date.now() + 60_000).toISOString() }, { status: 201 });
    }
    if (url === uploadPath) return new Response(null, { status: 204 });
    assert.equal(url, uploadPath + '/confirm');
    return Response.json(reference);
  };
  const opts = { signal: new AbortController().signal, request, operations };
  const additions = { [path]: data };
  await assert.rejects(stageAccountPrivateAssets(room, additions, opts), { code: 'private-asset-upload' });
  await assert.rejects(stageAccountPrivateAssets(room, additions, opts), { code: 'private-asset-upload' });
  assert.deepEqual(await stageAccountPrivateAssets(room, additions, opts), { [path]: reference });
  assert.equal(attempts[0], attempts[1]);
  assert.notEqual(attempts[1], attempts[2]);
});

const replacementPath = 'plots/experiment.png';
const replacementBytes = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0XcAAAAASUVORK5CYII=', 'base64'));
const newAttachment = { kind: reference.kind, assetId: 'asset-replacement', bytes: replacementBytes.byteLength,
  sha256: await sha256(replacementBytes) };

function replaceFixture(doc, role, { inline, beforeReply = () => {}, deferEcho = false, loseResponse = false, conflict = false } = {}) {
  const { room, state, notify } = connection(role);
  const selection = { path: replacementPath, reference: inline ?? reference, proof: state.proof };
  if (inline) state.proof.privateInlineReplacement = true;
  const file = new File([replacementBytes], 'picture-from-disk.png');
  const calls = [];
  const publicationBodies = [];
  const options = { signal: new AbortController().signal, operations: new Map(), request: async (url, opts) => {
    assert.equal(opts.credentials, 'same-origin');
    assert.equal(opts.cache, 'no-store');
    assert.equal(opts.headers['X-Strata-Checkpoint-Owner'], owner);
    const method = opts.method ?? 'GET';
    if (url === headPath) {
      assert.equal(method, 'GET');
      calls.push('head');
      return Response.json({ ...head, role });
    }
    if (url === headPath + '/private-assets/uploads') {
      assert.equal(method, 'POST');
      calls.push('reserve');
      assert.equal(opts.headers['X-Strata-Expected-Revision'], String(head.revision));
      assert.ok(opts.headers['Idempotency-Key']);
      assert.deepEqual(JSON.parse(opts.body), { path: replacementPath, byteLength: newAttachment.bytes,
        sha256: newAttachment.sha256, snapshotId: head.snapshotId });
      return Response.json({ uploadId: newAttachment.assetId, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    }
    const target = '/api/latex/payload/uploads/' + newAttachment.assetId;
    if (url === target) {
      assert.equal(method, 'PUT');
      calls.push('upload');
      assert.deepEqual(new Uint8Array(await opts.body.arrayBuffer()), replacementBytes);
      await beforeReply('upload');
      return new Response(null, { status: 204 });
    }
    if (url === target + '/confirm') {
      assert.equal(method, 'POST');
      calls.push('confirm');
      await beforeReply('confirm');
      return Response.json(newAttachment);
    }
    assert.equal(url, headPath + '/private-assets/replacements');
    assert.equal(method, 'POST');
    calls.push('publish');
    assert.equal(opts.headers['X-Strata-Expected-Revision'], String(head.revision));
    const body = JSON.parse(opts.body);
    assert.deepEqual(body, { path: replacementPath, roomEpoch: 'epoch-1', snapshotId: head.snapshotId,
      previous: inline ? { kind: 'inline-binary-v1', bytes: inline.byteLength, sha256: await sha256(inline) } : reference,
      replacement: newAttachment });
    publicationBodies.push(body);
    await beforeReply('publish');
    const current = snapshot(doc).files[replacementPath];
    const matches = inline ? current === inline : current?.assetId === reference.assetId;
    if (conflict || (!matches && current?.assetId !== newAttachment.assetId)) {
      return Response.json({ error: 'private-asset-replacement-changed' }, { status: 409 });
    }
    if (matches) {
      const authoritative = new Y.Doc();
      Y.applyUpdate(authoritative, Y.encodeStateAsUpdate(doc));
      projectMaps(authoritative).files.set(replacementPath, newAttachment);
      const update = Y.encodeStateAsUpdate(authoritative, Y.encodeStateVector(doc));
      authoritative.destroy();
      const echo = () => Y.applyUpdate(doc, update, 'room-echo');
      if (typeof deferEcho === 'function') deferEcho(echo);
      else if (deferEcho) setTimeout(echo, 10);
      else echo();
    }
    if (loseResponse && publicationBodies.length === 1) throw new TypeError('The publication response was lost.');
    return Response.json({ reference: newAttachment });
  } };
  return { room, state, notify, selection, file, calls, options, publicationBodies,
    start: () => replaceAccountPrivateAsset(room, doc, selection, file, options) };
}

test('publishes through the signed room, waits for the server echo, and preserves the older snapshot', async () => {
  const doc = new Y.Doc();
  const saved = new Y.Doc();
  try {
    putProject(doc, { ...source, files: { ...source.files, [replacementPath]: reference } });
    const olderSnapshot = Y.encodeStateAsUpdate(doc);
    const updates = [];
    doc.on('update', (_update, origin) => updates.push(origin));
    const { room, selection, calls, options, start } = replaceFixture(doc, 'editor', {
      deferEcho: true,
      beforeReply() { assert.deepEqual(snapshot(doc).files[replacementPath], reference); },
    });
    await assert.rejects(replaceAccountPrivateAsset(room, doc, selection, new File([data], 'different.jpg'), options),
      { code: 'private-asset-replacement-extension', path: replacementPath });
    assert.equal(await replaceAccountPrivateAsset(room, doc, selection, new File([data], 'unchanged.png'), options), false);
    assert.deepEqual(calls, []);
    assert.equal(await start(), true);
    assert.deepEqual(calls, ['head', 'reserve', 'upload', 'confirm', 'publish']);
    assert.deepEqual(snapshot(doc).files, { ...source.files, [replacementPath]: newAttachment });
    assert.deepEqual(updates, ['room-echo']);
    Y.applyUpdate(saved, olderSnapshot);
    assert.deepEqual(snapshot(saved).files, { ...source.files, [replacementPath]: reference });
    const viewer = replaceFixture(doc, 'viewer');
    await assert.rejects(replaceAccountPrivateAsset(viewer.room, doc, { ...viewer.selection, reference: newAttachment },
      viewer.file, viewer.options), /Open the online project/u);
    assert.deepEqual(viewer.calls, []);
    const olderRoom = replaceFixture(doc, 'editor');
    olderRoom.state.proof.privateAssetReplacement = false;
    await assert.rejects(replaceAccountPrivateAsset(olderRoom.room, doc, { ...olderRoom.selection, reference: newAttachment },
      olderRoom.file, olderRoom.options), /unavailable in this room/u);
    assert.deepEqual(olderRoom.calls, []);
  } finally {
    saved.destroy();
    doc.destroy();
  }
});

test('replaces a legacy inline figure using a small precondition, even after a lost publish receipt', async t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const inline = new Uint8Array(3_100_000).fill(42);
  putProject(doc, { ...source, files: { ...source.files, [replacementPath]: inline } });
  const job = replaceFixture(doc, 'editor', { inline, loseResponse: true });
  job.state.proof.privateInlineReplacement = false;
  await assert.rejects(job.start(), { code: 'private-asset-replacement-changed' });
  job.state.proof.privateInlineReplacement = true;
  assert.equal(await replaceAccountPrivateAsset(job.room, doc, job.selection, new File([inline], 'same.png'), job.options), false);
  assert.deepEqual(job.calls, []);
  await assert.rejects(job.start(), { code: 'private-asset-publish' });
  assert.deepEqual(snapshot(doc).files[replacementPath], newAttachment);
  assert.equal(await job.start(), true);
  assert.deepEqual(job.calls, ['head', 'reserve', 'upload', 'confirm', 'publish', 'publish']);
  assert.ok(JSON.stringify(job.publicationBodies[0]).length < 512);
  assert.deepEqual(job.publicationBodies[0], job.publicationBodies[1]);
});

test('does not publish over a new inline figure from a peer or migrate small inline evidence', async t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { ...source, files: { ...source.files, [replacementPath]: data } });
  const small = replaceFixture(doc, 'editor', { inline: data });
  await assert.rejects(small.start(), { code: 'private-asset-replacement-changed' });
  assert.deepEqual(small.calls, []);
  const inline = new Uint8Array(500_000);
  const other = new Uint8Array(inline.length).fill(17);
  const files = projectMaps(doc).files;
  files.set(replacementPath, inline);
  const job = replaceFixture(doc, 'owner', { inline, beforeReply(phase) {
    if (phase === 'upload') files.set(replacementPath, other);
  } });
  await assert.rejects(job.start(), { code: 'private-asset-replacement-changed' });
  assert.equal(files.get(replacementPath), other);
  assert.deepEqual(job.calls, ['head', 'reserve', 'upload']);
});

test('keeps a slow exact room echo pending and finishes the same image replacement after eight seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { ...source, files: { ...source.files, [replacementPath]: reference } });
  const echoReady = Promise.withResolvers();
  const updates = [];
  doc.on('update', (_update, origin) => updates.push(origin));
  const { calls, publicationBodies, start } = replaceFixture(doc, 'owner', { deferEcho: echoReady.resolve });
  let completed = false;
  const outcome = start().then(value => { completed = value; return null; }, error => error);
  const echo = await echoReady.promise;
  await nextTurn();
  t.mock.timers.tick(45_000);
  await nextTurn();
  assert.equal(completed, false);
  assert.deepEqual(snapshot(doc).files[replacementPath], reference);
  echo();
  assert.equal(await outcome, null);
  assert.equal(completed, true);
  assert.deepEqual(calls, ['head', 'reserve', 'upload', 'confirm', 'publish']);
  assert.equal(publicationBodies.length, 1);
  assert.deepEqual(snapshot(doc).files[replacementPath], newAttachment);
  assert.deepEqual(updates, ['room-echo']);
});

for (const interruption of ['cancel', 'room', 'proof']) {
  test(`releases the pending replacement wait when the ${interruption} interrupts it`, { timeout: 1_000 }, async (t) => {
    const doc = new Y.Doc();
    t.after(() => doc.destroy());
    putProject(doc, { ...source, files: { ...source.files, [replacementPath]: reference } });
    const echoReady = Promise.withResolvers();
    const controller = new AbortController();
    const { calls, state, notify, options, start } = replaceFixture(doc, 'editor', { deferEcho: echoReady.resolve });
    options.signal = controller.signal;
    const outcome = assert.rejects(start(), interruption === 'cancel' ? { name: 'AbortError' } : /Open the online project/u);
    await echoReady.promise;
    await nextTurn();
    if (interruption === 'cancel') controller.abort();
    else {
      if (interruption === 'room') state.status = 'offline';
      else state.proof = { ...state.proof, checkpointOwner: 'B'.repeat(43) };
      notify();
    }
    await outcome;
    assert.deepEqual(calls, ['head', 'reserve', 'upload', 'confirm', 'publish']);
    assert.deepEqual(snapshot(doc).files[replacementPath], reference);
  });
}

for (const [stage, expectedCalls] of [
  ['upload', ['head', 'reserve', 'upload']],
  ['publish', ['head', 'reserve', 'upload', 'confirm', 'publish']],
]) {
  test('keeps a peer replacement received during ' + stage, { timeout: 5000 }, async () => {
    const doc = new Y.Doc();
    const peer = new Y.Doc();
    const waiting = Promise.withResolvers();
    const release = Promise.withResolvers();
    try {
      putProject(doc, { ...source, files: { ...source.files, [replacementPath]: reference } });
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      const peerAttachment = { ...newAttachment, assetId: 'asset-from-peer' };
      projectMaps(peer).files.set(replacementPath, peerAttachment);
      const { calls, start } = replaceFixture(doc, 'owner', { async beforeReply(phase) {
        if (stage === phase) {
          waiting.resolve();
          await release.promise;
        }
      } });
      const outcome = assert.rejects(start(), { code: 'private-asset-replacement-changed', path: replacementPath });
      try {
        await Promise.race([waiting.promise, outcome.then(() => assert.fail('The replace request did not reach the pause'))]);
        assert.deepEqual(snapshot(doc).files[replacementPath], reference);
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)));
        assert.deepEqual(snapshot(doc).files[replacementPath], peerAttachment);
      } finally {
        release.resolve();
        await outcome;
      }
      assert.deepEqual(snapshot(doc).files, { ...source.files, [replacementPath]: peerAttachment });
      assert.deepEqual(calls, expectedCalls);
    } finally {
      peer.destroy();
      doc.destroy();
    }
  });
}

test('a lost publication response can safely retry with the same uploaded reference after the server echo', async () => {
  const doc = new Y.Doc();
  try {
    putProject(doc, { ...source, files: { ...source.files, [replacementPath]: reference } });
    const { calls, publicationBodies, start } = replaceFixture(doc, 'owner', { loseResponse: true });
    await assert.rejects(start(), { code: 'private-asset-publish', path: replacementPath });
    assert.deepEqual(snapshot(doc).files[replacementPath], newAttachment);
    assert.equal(await start(), true);
    assert.deepEqual(calls, ['head', 'reserve', 'upload', 'confirm', 'publish', 'publish']);
    assert.equal(publicationBodies.length, 2);
    assert.deepEqual(publicationBodies[0], publicationBodies[1]);
  } finally { doc.destroy(); }
});

test('keeps the local copy unchanged when the server reports a competing publication before its echo arrives', async () => {
  const doc = new Y.Doc();
  try {
    putProject(doc, { ...source, files: { ...source.files, [replacementPath]: reference } });
    const { start } = replaceFixture(doc, 'editor', { conflict: true });
    await assert.rejects(start(), { code: 'private-asset-replacement-changed', path: replacementPath });
    assert.deepEqual(snapshot(doc).files[replacementPath], reference);
  } finally { doc.destroy(); }
});

test('reads only requested attachment bytes with a verified session, exact revision and matching content', async () => {
  const { room, state } = connection();
  const signal = new AbortController().signal;
  const extraPath = 'second.png';
  const both = { ...draft, files: { ...draft.files, [extraPath]: { ...reference, assetId: 'asset-2' } } };
  let reads = 0;
  const options = { signal, paths: new Set([path]), request: async (url, opts) => {
    assert.equal(opts.headers['X-Strata-Checkpoint-Owner'], owner);
    assert.equal(opts.cache, 'no-store');
    if (url === headPath) return Response.json(head);
    const address = new URL(url, 'https://example.test');
    assert.equal(address.pathname, '/api/latex/payload/projects/project-1/assets/asset-1/versions/version-2');
    assert.deepEqual(Object.fromEntries(address.searchParams), { path, revision: '2', scope: 'working', roomEpoch: 'epoch-1' });
    reads++;
    return bytesResponse(data);
  } };
  const hydrated = await materializeAccountPrivateAssets(room, both, options);
  assert.deepEqual(hydrated.files[path], data);
  assert.deepEqual(hydrated.files[extraPath], both.files[extraPath]);
  assert.deepEqual(both.files[path], reference);
  assert.equal(reads, 1);
  for (const [body, message] of [
    [data.subarray(0, 3), /match/u],
    [Uint8Array.of(...data, 0), /length/u],
    [Uint8Array.of(253, 18, 178, 194), /match/u],
  ]) {
    await assert.rejects(materializeAccountPrivateAssets(room, draft, { signal, request: async (url) =>
      url === headPath ? Response.json(head) : bytesResponse(body) }), message);
  }
  const wrongLength = await materializeAccountPrivateAssets(room, draft, { signal, request: async (url) =>
    url === headPath ? Response.json(head) : bytesResponse(data, 3) }).catch((error) => error);
  assert.match(wrongLength.message, /could not be read/u);
  state.status = 'offline';
  await assert.rejects(materializeAccountPrivateAssets(room, draft, options), /Open the online project/u);
  assert.equal(reads, 1);
});

const assetTag = '"' + 'a'.repeat(32) + '"';

function workingBytes(method, { body = data, length = body.length, etag = assetTag, status = 200 } = {}) {
  return new Response(method === 'HEAD' ? null : body, {
    status, headers: { 'Content-Length': String(length), ...(etag && { ETag: etag }) },
  });
}

function multiFigureDraft(count) {
  const files = { ...source.files };
  for (let n = 0; n < count; n++) files['plot-' + n + '.png'] = { ...reference, assetId: 'plot-' + n };
  return { ...source, files };
}

test('prepares working attachments in bounded groups and counts each verified byte once, including warm reads', async () => {
  const { room } = connection();
  const project = multiFigureDraft(10);
  const signal = new AbortController().signal;
  const methods = [];
  for (const method of ['GET', 'HEAD']) {
    let active = 0;
    let peak = 0;
    const progress = [];
    const hydrated = await materializeAccountPrivateAssets(room, project, { signal,
      onProgress: step => progress.push(step),
      request: async (url, options) => {
        if (url === headPath) return Response.json(head);
        methods.push(options.method);
        peak = Math.max(++active, peak);
        await nextTurn();
        active--;
        if (method === 'HEAD') return workingBytes(method);
        return workingBytes(method, { length: data.length, body: new ReadableStream({
          start(controller) {
            controller.enqueue(data.subarray(0, 2));
            controller.enqueue(data.subarray(2));
            controller.close();
          },
        }) });
      },
    });
    assert.equal(peak, 4);
    assert.deepEqual(methods.splice(0), Array(10).fill(method));
    assert.equal(progress[0].value, 0);
    assert.ok(progress.some(({ value }) => value > 0 && value < 40));
    assert.equal(progress.at(-1).value, 40);
    for (const [i, step] of progress.entries()) {
      assert.equal(step.phase, 'attachments');
      assert.equal(step.max, 40);
      if (i) assert.ok(step.value > progress[i - 1].value);
    }
    for (const { path } of privateProjectAssets(project)) {
      assert.deepEqual(hydrated.files[path], data);
      hydrated.files[path].fill(0);
    }
  }
});

test('does not overlap a large working attachment with other bodies or impose a file-size limit on it', async () => {
  const { room } = connection();
  const project = multiFigureDraft(3);
  const large = new Uint8Array(8 * 1024 * 1024 + 1);
  project.files['plot-1.png'] = { ...reference, assetId: 'large', bytes: large.length, sha256: await sha256(large) };
  let active = 0;
  const hydrated = await materializeAccountPrivateAssets(room, project, {
    signal: new AbortController().signal, request: async url => {
      if (url === headPath) return Response.json(head);
      assert.equal(++active, 1);
      await nextTurn();
      active--;
      return workingBytes('GET', { body: url.includes('/assets/large/') ? large : data });
    },
  });
  assert.equal(hydrated.files['plot-1.png'].length, large.length);
});

test('stops sibling streams and leaves no partial draft after access loss, a new save or a failed attachment', async () => {
  for (const cause of ['disconnect', 'save', 'deny', 'cancel']) {
    const { room, state, notify, notifySaved } = connection();
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const denied = Promise.withResolvers();
    const progress = [];
    let canceled = 0;
    let count = 0;
    const project = multiFigureDraft(10);
    const pending = materializeAccountPrivateAssets(room, project, {
      signal: controller.signal,
      onProgress: step => progress.push(step.value),
      request: async url => {
        if (url === headPath) return Response.json(head);
        if (++count === 4) started.resolve();
        if (count === 1 && cause === 'deny') return denied.promise;
        return workingBytes('GET', { length: data.length, body: new ReadableStream({
          start(stream) { stream.enqueue(data.subarray(0, 1)); },
          cancel() { canceled++; },
        }) });
      },
    });
    await started.promise;
    await nextTurn();
    const seen = [...progress];
    const rejected = assert.rejects(pending, cause === 'save' ? /changed while reading/u :
      cause === 'disconnect' ? /Open the online project/u : cause === 'deny' ? /could not be read/u : /cancel/u);
    if (cause === 'save') notifySaved(head.revision + 1);
    if (cause === 'disconnect') { state.status = 'offline'; notify(); }
    if (cause === 'deny') denied.resolve(new Response(null, { status: 403 }));
    if (cause === 'cancel') controller.abort(new Error('cancel'));
    await rejected;
    await nextTurn();
    assert.equal(count, 4);
    assert.equal(canceled, cause === 'deny' ? 3 : 4);
    assert.deepEqual(progress, seen);
    assert.equal(privateProjectAssets(project).length, 10);
  }
});

test('authorizes every warm working attachment read and grants each caller its own verified bytes', async () => {
  const { room, state, notify, notifySaved } = connection();
  const payload = [];
  let savedHead = head;
  let denied = false;
  const signal = new AbortController().signal;
  const read = () => materializeAccountPrivateAssets(room, draft, { signal, request: async (url, options) => {
    if (url === headPath) return Response.json(savedHead);
    const address = new URL(url, 'https://example.test');
    assert.equal(address.pathname, `/api/latex/payload/projects/project-1/assets/asset-1/versions/${savedHead.snapshotId}`);
    assert.equal(address.searchParams.get('revision'), String(savedHead.revision));
    assert.equal(address.searchParams.get('roomEpoch'), state.proof.roomEpoch);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], owner);
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    payload.push(options.method);
    if (denied) return new Response(null, { status: 404 });
    if (options.method === 'HEAD') {
      const emptyStream = new ReadableStream({ start: (controller) => controller.close() });
      return new Response(emptyStream, { headers: workingBytes('HEAD').headers });
    }
    return workingBytes(options.method);
  } });
  const cold = await read();
  cold.files[path][0] = 0;
  const warm = await read();
  assert.deepEqual(warm.files[path], data);
  assert.notEqual(warm.files[path], cold.files[path]);
  savedHead = { ...head, snapshotId: 'version-3', revision: 3 };
  await read();
  notifySaved(4);
  savedHead = { ...head, snapshotId: 'version-4', revision: 4 };
  await read();
  state.status = 'offline';
  notify();
  state.status = 'synced';
  await read();
  state.proof = { ...state.proof, roomEpoch: 'epoch-2' };
  notify();
  await read();
  denied = true;
  await assert.rejects(read(), /could not be read/u);
  denied = false;
  await read();
  assert.deepEqual(payload, ['GET', 'HEAD', 'HEAD', 'HEAD', 'GET', 'GET', 'HEAD', 'GET']);
});

test('keeps verified attachment bytes across temporary server failures and reauthorizes every retry', async () => {
  const { room, state, notify } = connection();
  const signal = new AbortController().signal;
  const other = 'figures/other.png';
  const project = { ...draft, files: { ...draft.files, [other]: { ...reference, assetId: 'asset-2' } } };
  const calls = [];
  let failure;
  const request = async (url, options) => {
    if (url === headPath) return Response.json(head);
    const id = new URL(url, 'https://example.test').pathname.includes('/asset-2/') ? 'B' : 'A';
    const method = options.method ?? 'GET';
    calls.push(id + ':' + method);
    if (id === 'B' && method === 'HEAD' && failure) return new Response(null, { status: failure });
    return workingBytes(method);
  };
  const read = () => materializeAccountPrivateAssets(room, project, { signal, request });
  await read();
  failure = 503;
  await assert.rejects(read(), /could not be read/u);
  failure = undefined;
  assert.deepEqual((await read()).files[other], data);
  assert.deepEqual(calls, ['A:GET', 'B:GET', 'A:HEAD', 'B:HEAD', 'A:HEAD', 'B:HEAD']);

  // A denied read clears the prior bytes rather than retaining them for retry.
  failure = 403;
  await assert.rejects(read(), /could not be read/u);
  failure = undefined;
  await read();
  assert.deepEqual(calls.slice(-4), ['A:HEAD', 'B:HEAD', 'A:GET', 'B:GET']);

  failure = 502;
  await assert.rejects(read(), /could not be read/u);
  state.status = 'offline';
  notify();
  state.status = 'synced';
  failure = undefined;
  await read();
  assert.deepEqual(calls.slice(-4), ['A:HEAD', 'B:HEAD', 'A:GET', 'B:GET']);
});

test('retains other verified attachments when an uncached download is temporarily unavailable', async () => {
  const { room } = connection();
  const signal = new AbortController().signal;
  const other = 'figures/other.png';
  const project = { ...draft, files: { ...draft.files, [other]: { ...reference, assetId: 'asset-2' } } };
  const calls = [];
  let unavailable = true;
  const request = async (url, options) => {
    if (url === headPath) return Response.json(head);
    const id = new URL(url, 'https://example.test').pathname.includes('/asset-2/') ? 'B' : 'A';
    const method = options.method ?? 'GET';
    calls.push(id + ':' + method);
    if (id === 'B' && unavailable) return new Response(null, { status: 504 });
    return workingBytes(method);
  };
  await materializeAccountPrivateAssets(room, project, { signal, request, paths: new Set([path]) });
  await assert.rejects(materializeAccountPrivateAssets(room, project, { signal, request }), /could not be read/u);
  unavailable = false;
  const result = await materializeAccountPrivateAssets(room, project, { signal, request });
  assert.deepEqual(result.files[other], data);
  assert.deepEqual(calls, ['A:GET', 'A:HEAD', 'B:GET', 'A:HEAD', 'B:GET']);
});

test('refetches changed warm metadata only through a fresh digest-checked request', async () => {
  const { room } = connection();
  const signal = new AbortController().signal;
  const payload = [];
  let getOptions;
  const read = () => materializeAccountPrivateAssets(room, draft, { signal, request: async (url, { method }) => {
    if (url === headPath) return Response.json(head);
    payload.push(method);
    return workingBytes(method, method === 'HEAD' ? { etag: '"' + 'b'.repeat(32) + '"' } : getOptions);
  } });
  await read();
  getOptions = { body: Uint8Array.of(253, 18, 178, 194) };
  await assert.rejects(read(), /did not match the saved file/u);
  getOptions = { etag: 'W/' + assetTag };
  await read();
  await read();
  assert.deepEqual(payload, ['GET', 'HEAD', 'GET', 'GET', 'GET']);
});

test('keeps a bounded reusable subset when a working project exceeds the cache byte budget', async () => {
  const { room } = connection();
  const signal = new AbortController().signal;
  const bytes = new Uint8Array(25 * 1024 * 1024);
  const asset = { ...reference, bytes: bytes.length, sha256: await sha256(bytes) };
  const first = 'figures/a-first.png';
  const second = 'figures/b-second.png';
  const project = { ...source, files: { ...source.files, [first]: asset, [second]: { ...asset, assetId: 'asset-2' } } };
  const payload = [];
  const request = async (url, { method }) => {
    if (url === headPath) return Response.json(head);
    const address = new URL(url, 'https://example.test');
    payload.push([method, address.searchParams.get('path')]);
    return workingBytes(method, { body: bytes });
  };
  for (let time = 0; time < 2; time++) {
    const hydrated = await materializeAccountPrivateAssets(room, project, { signal, request });
    assert.equal(hydrated.files[first].length, bytes.length);
    assert.equal(hydrated.files[second].length, bytes.length);
  }
  assert.deepEqual(payload, [['GET', first], ['GET', second], ['HEAD', first], ['GET', second]]);
});

test('validates the exact current copy and makes no network requests for ordinary local files', async () => {
  const signal = new AbortController().signal;
  const unexpected = () => assert.fail('No additional account traffic expected');
  assert.equal(await materializeAccountPrivateAssets(null, source, { signal, request: unexpected }), source);
  const inline = { 'evidence.png': data, 'evidence.pdf': data, 'evidence.xlsx': data };
  assert.equal(await stageAccountPrivateAssets(null, inline, { signal, request: unexpected }), inline);
  assert.equal(await materializeSavedPrivateAssets({ id: projectId }, source, { signal, request: unexpected }), source);
  const request = async (url) => {
    if (url === headPath) return Response.json(head);
    const address = new URL(url, 'https://example.test');
    assert.deepEqual(Object.fromEntries(address.searchParams), { path, revision: '2', scope: 'current' });
    return bytesResponse(data);
  };
  await assert.rejects(materializeSavedPrivateAssets({ id: projectId, revision: 1 }, draft, {
    signal, checkpointOwner: owner, request,
  }), /project changed/u);
  const copy = await materializeSavedPrivateAssets({ id: projectId, revision: 2 }, draft, { signal, checkpointOwner: owner, request });
  assert.deepEqual(copy.files[path], data);
});

function workingAttachmentReads(payload) {
  const { room, state, notify, notifySaved } = connection();
  const signal = new AbortController().signal;
  const calls = [];
  let savedHead = head;

  function attachmentResponse(url, method) {
    const address = new URL(url, 'https://example.test');
    if (payload) return payload({ method, address, calls, savedHead });
    calls.push([method, address.searchParams.get('revision')]);
    return workingBytes(method);
  }

  function read(project = draft, pause) {
    return materializeAccountPrivateAssets(room, project, { signal, request: async (url, { method }) => {
      // Capture the response before a competing read advances the saved version.
      const metadata = url === headPath;
      const response = metadata ? Response.json(savedHead) : attachmentResponse(url, method);
      if (pause?.target === (metadata ? 'metadata' : method)) {
        pause.started.resolve();
        await pause.release.promise;
      }
      return response;
    } });
  }

  async function pauseRead(target) {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const pending = read(draft, { target, started, release });
    await started.promise;
    return { pending, release: release.resolve };
  }

  function advance({ announce = true } = {}) {
    if (announce) notifySaved(3);
    savedHead = { ...head, revision: 3, snapshotId: 'version-3' };
  }

  return { read, calls, pauseRead, advance, state, notify };
}

test('rejects a late attachment HEAD after a save and keeps the newer verified bytes', async () => {
  const { read, calls, pauseRead, advance } = workingAttachmentReads();
  await read();
  const { pending, release } = await pauseRead('HEAD');
  advance();
  assert.deepEqual((await read()).files[path], data);
  release();
  await assert.rejects(pending, /changed while reading/u);
  assert.deepEqual((await read()).files[path], data);
  assert.deepEqual(calls, [['GET', '2'], ['HEAD', '2'], ['HEAD', '3'], ['HEAD', '3']]);
});

test('invalidates a pending read when a replacement supplies a new attachment reference', async () => {
  const replacement = Uint8Array.of(1, 2, 3, 4);
  const asset = { ...reference, assetId: 'asset-2', sha256: await sha256(replacement) };
  const changed = { ...draft, files: { ...draft.files, [path]: asset } };
  const { read, calls, pauseRead } = workingAttachmentReads(({ method, address, calls }) => {
    const replaced = address.pathname.includes('/asset-2/');
    calls.push([method, replaced ? 'new' : 'old']);
    return workingBytes(method, { body: replaced ? replacement : data });
  });
  const { pending, release } = await pauseRead('GET');
  const invalidated = assert.rejects(pending, /changed while reading/u);
  assert.deepEqual((await read(changed)).files[path], replacement);
  release();
  await invalidated;
  assert.deepEqual((await read(changed)).files[path], replacement);
  assert.deepEqual(calls, [['GET', 'old'], ['GET', 'new'], ['HEAD', 'new']]);
});

test('requires a fresh GET after a denied HEAD on the latest save and again after reconnecting', async () => {
  let denied = false;
  const { read, calls, advance, state, notify } = workingAttachmentReads(({ method, calls, savedHead }) => {
    calls.push([method, savedHead.revision]);
    return denied ? new Response(null, { status: 404 }) : workingBytes(method);
  });
  await read();
  advance();
  denied = true;
  await assert.rejects(read(), /could not be read/u);
  denied = false;
  await read();
  state.status = 'offline';
  notify();
  state.status = 'synced';
  await read();
  assert.deepEqual(calls, [['GET', 2], ['HEAD', 3], ['GET', 3], ['GET', 3]]);
});

test('rejects an in-flight cold GET after a save without replacing the latest cached bytes', async () => {
  const { read, calls, pauseRead, advance } = workingAttachmentReads();
  const { pending, release } = await pauseRead('GET');
  const invalidated = assert.rejects(pending, /changed while reading/u);
  advance();
  assert.deepEqual((await read()).files[path], data);
  release();
  await invalidated;
  assert.deepEqual((await read()).files[path], data);
  assert.deepEqual(calls, [['GET', '2'], ['GET', '3'], ['HEAD', '3']]);
});

test('rejects late project metadata after a newer attachment read even without a save notification', async () => {
  const { read, calls, pauseRead, advance } = workingAttachmentReads();
  const { pending, release } = await pauseRead('metadata');
  advance({ announce: false });
  assert.deepEqual((await read()).files[path], data);
  release();
  await assert.rejects(pending, /changed while reading/u);
  assert.deepEqual((await read()).files[path], data);
  assert.deepEqual(calls, [['GET', '3'], ['HEAD', '3']]);
});

function overlappingReads(etag = assetTag) {
  const { room, notifySaved } = connection();
  const body = Promise.withResolvers();
  const requests = [];
  const controllers = [new AbortController(), new AbortController()];
  let cancelled = 0;
  let denyHead = false;
  async function request(url, options) {
    if (url === headPath) return Response.json(head);
    requests.push(options.method);
    if (options.method === 'HEAD') return denyHead ? new Response(null, { status: 403 }) : workingBytes('HEAD');
    if (requests.length > 1) return workingBytes('GET');
    return workingBytes('GET', { etag, length: data.length, body: new ReadableStream({
      start(stream) { stream.enqueue(data.slice(0, 1)); body.resolve(stream); },
      cancel() { cancelled++; },
    }) });
  }
  return {
    requests, controllers, notifySaved, deny() { denyHead = true; }, cancelled: () => cancelled,
    read: index => materializeAccountPrivateAssets(room, draft, { signal: controllers[index].signal, request }),
    started: body.promise,
    async finish() {
      const stream = await body.promise;
      stream.enqueue(data.slice(1));
      stream.close();
    },
  };
}

test('overlapping cold reads share one verified download, check each reader and keep independent arrays', async () => {
  const job = overlappingReads();
  const a = job.read(0);
  await job.started;
  const b = job.read(1);
  await nextTurn();
  await job.finish();
  const [one, two] = await Promise.all([a, b]);
  assert.deepEqual(job.requests, ['GET', 'HEAD']);
  one.files[path].fill(0);
  assert.deepEqual(two.files[path], data);
  two.files[path].fill(0);
  assert.deepEqual((await job.read(0)).files[path], data);
});

for (const index of [0, 1]) test('one reader can leave during the shared download, reader ' + index, async () => {
  const job = overlappingReads();
  const both = [job.read(0)];
  await job.started;
  both.push(job.read(1));
  await nextTurn();
  const cancelled = assert.rejects(both[index], { name: 'AbortError' });
  job.controllers[index].abort();
  await cancelled;
  assert.equal(job.cancelled(), 0);
  await job.finish();
  assert.deepEqual((await both[1 - index]).files[path], data);
  assert.deepEqual(job.requests, index === 0 ? ['GET', 'HEAD'] : ['GET']);
});

test('a denied reader gets no bytes from an overlapping download and evicts its cached entry', async () => {
  const job = overlappingReads();
  const primary = job.read(0);
  await job.started;
  job.deny();
  const denied = assert.rejects(job.read(1), /could not be read/u);
  await nextTurn();
  await job.finish();
  await Promise.all([denied, primary]);
  assert.deepEqual(job.requests, ['GET', 'HEAD']);
  assert.deepEqual((await job.read(0)).files[path], data);
  assert.deepEqual(job.requests, ['GET', 'HEAD', 'GET']);
});

test('a newer save stops all readers of a pending attachment and cancels its only stream', async () => {
  const job = overlappingReads();
  const first = assert.rejects(job.read(0), /changed while reading/u);
  await job.started;
  const second = assert.rejects(job.read(1), /changed while reading/u);
  await nextTurn();
  job.notifySaved(head.revision + 1);
  await Promise.all([first, second]);
  assert.equal(job.cancelled(), 1);
  assert.deepEqual(job.requests, ['GET']);
});

test('a shared response with a weak ETag is never reused for the second reader', async () => {
  const job = overlappingReads('W/' + assetTag);
  const first = job.read(0);
  await job.started;
  const second = job.read(1);
  await nextTurn();
  await job.finish();
  for (const project of await Promise.all([first, second])) assert.deepEqual(project.files[path], data);
  assert.deepEqual(job.requests, ['GET', 'GET']);
});

test('when the final reader leaves, the shared body is cancelled and a later caller can retry', async () => {
  const job = overlappingReads();
  const first = assert.rejects(job.read(0), { name: 'AbortError' });
  await job.started;
  const second = assert.rejects(job.read(1), { name: 'AbortError' });
  await nextTurn();
  for (const controller of job.controllers) controller.abort();
  await Promise.all([first, second]);
  await nextTurn();
  assert.equal(job.cancelled(), 1);
  job.controllers.push(new AbortController());
  assert.deepEqual((await job.read(2)).files[path], data);
  assert.deepEqual(job.requests, ['GET', 'GET']);
});
