import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import * as Y from 'yjs';
import { savedSnapshotBytesHeader } from '../../src/latex/accountEndpoint.js';
import { createCloudProject, openPrivateCloudCopyStorage } from '../../src/latex/accountProjectCreation.js';
import { accountUploadResponseMs } from '../../src/latex/accountRoomLimits.js';
import { createAccountSnapshotSaver, maxAccountSnapshotBytes, readLatestCommenterSavedDocument, readSavedAccountDocument,
  roomSnapshotMediaType, verifySavedAccountSession } from '../../src/latex/accountSave.js';
import { runNextBrowserCompileRequest } from '../../src/latex/browserCompileRequests.js';
import { createRoomCheckpointTransport } from '../../src/latex/accountCheckpoint.js';
import { savedContentDigest } from '../../src/latex/savedContentDigest.js';
import { savedProjectContent } from '../../src/latex/savedProjectContent.js';
import { anchorComment, applySourceEdit, projectMaps, putProject, sourceUndoManager } from '../../src/latex/project.js';
import { compileSharedSavedPreview, currentManualCompilationProof } from '../../src/latex/savedCompilationPreview.js';

const project = { id: 'paper', revision: 7 };
const receipt = (revision) => Response.json({
  status: 'committed', projectId: project.id, headRevision: revision, snapshotRevision: revision,
});

test('ordinary cloud copy markers isolate the draft, origin and account and retain no manuscript fields', async () => {
  const records = new Map();
  const storage = {
    getItem: key => records.get(key), setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key),
  };
  const open = (id = '1', owner = 'A', origin = 'https://api.example.test') =>
    openPrivateCloudCopyStorage(id.repeat(48), owner.repeat(43), { origin, storage });
  const slot = await open();
  const record = { operationId: 'c'.repeat(48), updateDigest: 'a'.repeat(64), clientId: 0xffffffff };
  assert.equal(slot.save(record), true);
  assert.deepEqual((await open()).read(), record);
  assert.equal((await open('2')).read(), null);
  assert.equal((await open('1', 'B')).read(), null);
  assert.equal((await open('1', 'A', 'https://elsewhere.example.test')).read(), null);
  slot.clear('d'.repeat(48));
  assert.deepEqual(slot.read(), record);
  const [key] = records.keys();
  for (const extra of [{ title: 'Private title' }, { clientId: -1 }, { clientId: 2 ** 32 }, { clientId: 1.5 },
    { clientId: '123' }, { updateDigest: '123' }, { manifestDigest: record.updateDigest }, { operationId: 'x' }]) {
    const invalid = { ...record, ...extra };
    assert.equal(slot.save(invalid), false);
    records.set(key, JSON.stringify(invalid));
    assert.equal(slot.read(), null);
  }
  records.set(key, '{');
  assert.equal(slot.read(), null);
  assert.equal(slot.save({ ...record, clientId: 0 }), true);
  slot.clear(record.operationId);
  assert.equal(records.size, 0);
  storage.setItem = () => { throw new Error('Storage unavailable'); };
  assert.equal(slot.save(record), false);
});

test('allows a larger ordinary cloud copy to finish and keeps the caller cancellation', async (t) => {
  const caller = new AbortController();
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(
    { projectId: 'cloud-copy', title: 'Local draft', role: 'owner', revision: 1 }, { status: 201 },
  ));
  const operation = { id: 'a'.repeat(48), title: 'Local draft' };
  const checkpointOwner = 'A'.repeat(43);
  const snapshot = new Uint8Array(6_750_278);

  await createCloudProject(operation, checkpointOwner, caller.signal, snapshot);
  assert.ok(timeout.mock.calls[0].arguments[0] > 30_000);
  const [, copy] = fetch.mock.calls[0].arguments;
  assert.equal(copy.body, snapshot);
  assert.equal(copy.headers['Idempotency-Key'], operation.id);
  assert.equal(copy.signal.aborted, false);
  caller.abort();
  assert.equal(copy.signal.reason, caller.signal.reason);

  await createCloudProject(operation, checkpointOwner, deadline.signal);
  assert.equal(timeout.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[1].arguments[1].signal, deadline.signal);
});

test('opens the exact saved source after confirming the signed review session', async (t) => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const files = { 'paper.tex': 'A saved draft.\r\n', 'sections/excerpt.tex': 'A separate saved section.' };
  putProject(doc, { title: 'Review draft', main: 'paper.tex', files });
  const payload = Y.encodeStateAsUpdate(doc);
  const checkpointOwner = 'A'.repeat(43);
  const controller = new AbortController();
  const calls = [];
  const request = async (path, options) => {
    calls.push(path);
    assert.equal(options.signal.aborted, controller.signal.aborted);
    if (path.includes('/auth/session')) return Response.json({ signedIn: true, checkpointOwner });
    assert.equal(options.headers['X-Strata-Expected-Revision'], '7');
    return new Response(payload, { headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '7' } });
  };
  const read = await readSavedAccountDocument(project, { checkpointOwner, signal: controller.signal, request });
  t.after(() => read.doc.destroy());
  assert.deepEqual(read.draft.files, files);
  assert.deepEqual(calls, ['/api/latex/projects/paper/snapshot', '/api/latex/auth/session?include=checkpoint-owner&project=paper']);

  calls.length = 0;
  const copy = await readSavedAccountDocument(project, { signal: controller.signal, request });
  t.after(() => copy.doc.destroy());
  assert.deepEqual(copy.draft.files, files);
  assert.deepEqual(calls, ['/api/latex/projects/paper/snapshot']);
  await assert.rejects(readSavedAccountDocument(project, {
    checkpointOwner: 'B'.repeat(43), signal: controller.signal, request,
  }), { code: 'review-session-changed' });
});

test('an interrupted saved session check is unavailable and a confirmed change still ends the session', async () => {
  const owner = 'A'.repeat(43);
  const verify = request => verifySavedAccountSession(project.id, owner, { request });
  await assert.rejects(verify(() => new Response(new ReadableStream({
    pull(stream) { stream.error(new TypeError('Session body interrupted')); },
  }))), { code: 'unavailable' });
  await assert.rejects(verify(() => new Response('invalid JSON')), { code: 'unavailable' });
  await assert.rejects(verify(() => Response.json({ signedIn: false })), { code: 'review-session-changed' });
  await verify(() => Response.json({ signedIn: true, checkpointOwner: owner }));
});

test('refuses stale saved source and stops before returning bytes after abort', async () => {
  await assert.rejects(readSavedAccountDocument(project, { request: async () => new Response(null, { status: 409 }) }),
    { code: 'revision-changed' });
  await assert.rejects(readSavedAccountDocument(project, { request: async () => new Response('older draft', {
    headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '6' },
  }) }), { code: 'revision-changed' });
  const controller = new AbortController();
  await assert.rejects(readSavedAccountDocument(project, { signal: controller.signal, checkpointOwner: 'A'.repeat(43), request: async (path) => {
    assert.ok(path.endsWith('/snapshot'));
    controller.abort();
    return new Response(new Uint8Array([0, 0]), { headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '7' } });
  } }), { name: 'AbortError' });
});


test('keeps a receiving snapshot open past the original wall deadline and verifies the account afterward', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const files = { 'main.tex': 'Saved manuscript', 'images/figure.png': Uint8Array.of(1, 2, 3) };
  putProject(doc, { title: 'Saved', main: 'main.tex', files });
  const payload = Y.encodeStateAsUpdate(doc);
  const checkpointOwner = 'A'.repeat(43);
  let stream;
  let sessionChecks = 0;
  const progress = [];
  const operation = readSavedAccountDocument(project, {
    checkpointOwner, onProgress: event => progress.push(event), expectedDigest: createHash('sha256').update(payload).digest('hex'),
    request: async path => {
      if (path.endsWith('/snapshot')) {
        return new Response(new ReadableStream({ start(controller) { stream = controller; } }), {
          headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '7',
            [savedSnapshotBytesHeader]: String(payload.byteLength), 'Content-Length': '12' },
        });
      }
      assert.deepEqual(progress.at(-1), { phase: 'verify' });
      sessionChecks++;
      return Response.json({ signedIn: true, checkpointOwner });
    },
  });
  await nextTurn();
  t.mock.timers.tick(14_000);
  stream.enqueue(payload.subarray(0, 10));
  await nextTurn();
  t.mock.timers.tick(14_000);
  assert.equal(sessionChecks, 0);
  for (const byte of payload.subarray(10)) stream.enqueue(Uint8Array.of(byte));
  stream.close();
  const result = await operation;
  t.after(() => result.doc.destroy());
  assert.deepEqual(result.draft.files, files);
  assert.equal(sessionChecks, 1);
  const expected = { phase: 'download', max: payload.byteLength };
  assert.deepEqual(progress.slice(0, 2), [{ ...expected, value: 0 }, { ...expected, value: 10 }]);
  assert.deepEqual(progress.at(-2), { ...expected, value: payload.byteLength });
});

test('cancels a stalled snapshot read without checking a session or decoding a partial draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let canceled;
  let fetchSignal;
  const progress = [];
  const operation = readSavedAccountDocument(project, {
    checkpointOwner: 'A'.repeat(43), onProgress: event => progress.push(event), request: async (path, { signal }) => {
      assert.ok(path.endsWith('/snapshot'));
      fetchSignal = signal;
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(Uint8Array.of(1)); },
        cancel(reason) { canceled = reason; },
      }), { headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '7' } });
    },
  });
  const refused = assert.rejects(operation, { code: 'snapshot-read-timeout' });
  await nextTurn();
  t.mock.timers.tick(15_000);
  await refused;
  assert.equal(fetchSignal.aborted, true);
  assert.equal(canceled, fetchSignal.reason);
  assert.deepEqual(progress, [
    { phase: 'download', value: 0, max: undefined },
    { phase: 'download', value: 1, max: undefined },
  ]);
});

test('respects caller cancellation and rejects an oversized chunked saved snapshot before identity checks', async () => {
  const headers = { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '7' };
  const checkpointOwner = 'A'.repeat(43);
  const controller = new AbortController();
  let stopped;
  const canceled = readSavedAccountDocument(project, {
    signal: controller.signal, checkpointOwner, request: async path => {
      assert.ok(path.endsWith('/snapshot'));
      return new Response(new ReadableStream({ cancel(reason) { stopped = reason; } }), { headers });
    },
  });
  const refused = assert.rejects(canceled, { name: 'AbortError' });
  await nextTurn();
  controller.abort();
  await refused;
  assert.equal(stopped, controller.signal.reason);

  await assert.rejects(readSavedAccountDocument(project, {
    checkpointOwner, request: async path => {
      assert.ok(path.endsWith('/snapshot'));
      return new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(new Uint8Array(maxAccountSnapshotBytes));
          stream.enqueue(Uint8Array.of(1));
          stream.close();
        },
      }), { headers });
    },
  }), { code: 'snapshot-invalid' });
});

test('keeps a canceled identity read separate from an actual account change', async t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { main: 'main.tex', files: { 'main.tex': 'Saved manuscript' } });
  const controller = new AbortController();
  await assert.rejects(readSavedAccountDocument(project, {
    signal: controller.signal, checkpointOwner: 'A'.repeat(43), request: async path => {
      if (path.endsWith('/snapshot')) {
        return new Response(Y.encodeStateAsUpdate(doc), {
          headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '7' },
        });
      }
      return { ok: true, async json() {
        controller.abort();
        throw controller.signal.reason;
      } };
    },
  }), { name: 'AbortError' });
});

test('reloads one newer saved Commenter version after verifying the exact project, role and signed account', async (t) => {
  const current = { ...project, role: 'commenter', format: 'yjs-v1', committedAt: null, revision: 8 };
  const checkpointOwner = 'A'.repeat(43);
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const files = { 'paper.tex': 'The new saved copy.\r\n' };
  putProject(doc, { title: 'Review draft', main: 'paper.tex', files });
  const payload = Y.encodeStateAsUpdate(doc);
  const requests = [];
  const projectPath = '/api/latex/projects/paper';
  const signal = new AbortController().signal;

  const result = await readLatestCommenterSavedDocument({ ...current, revision: 7 }, { checkpointOwner, signal,
    request: async (path, options) => {
      requests.push(path);
      assert.equal(options.signal.aborted, signal.aborted);
      assert.equal(options.method ?? 'GET', 'GET');
      if (path === projectPath) return Response.json(current);
      if (path.endsWith('/snapshot')) {
        assert.equal(options.headers['X-Strata-Expected-Revision'], '8');
        return new Response(payload, { headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '8' } });
      }
      return Response.json({ signedIn: true, checkpointOwner });
    } });
  t.after(() => result.doc.destroy());
  assert.deepEqual(result.project, current);
  assert.deepEqual(result.draft.files, files);
  assert.deepEqual(requests, [projectPath, projectPath + '/snapshot', projectPath,
    '/api/latex/auth/session?include=checkpoint-owner&project=paper']);
});

test('withholds recovery when the version changes again, the named role changes or another account answers', async (t) => {
  const latest = { ...project, role: 'commenter', format: 'yjs-v1', committedAt: null, revision: 8 };
  const original = { ...latest, revision: 7 };
  const checkpointOwner = 'A'.repeat(43);

  const cases = [
    ['another project', { first: { ...latest, id: 'other' } }, 'not-authorized', 1],
    ['a viewer', { first: { ...latest, role: 'viewer' } }, 'not-authorized', 1],
    ['a link guest', { first: { ...latest, sharedAccess: true } }, 'not-authorized', 1],
    ['an unchanged saved head', { first: original }, 'revision-changed', 1],
    ['a racing snapshot', { snapshotStatus: 409 }, 'revision-changed', 2],
    ['a falsely labelled snapshot', { snapshotRevision: '7' }, 'revision-changed', 2],
    ['a racing saved head', { final: { ...latest, revision: 9 } }, 'revision-changed', 3],
    ['a removed named role', { final: { ...latest, role: 'editor' } }, 'not-authorized', 3],
    ['a different signed account', { signedOwner: 'B'.repeat(43) }, 'review-session-changed', 4],
    ['a lost signed session', { signedIn: false }, 'review-session-changed', 4],
  ];
  for (const [label, plan, code, calls] of cases) await t.test(label, async () => {
    let reads = 0;
    await assert.rejects(readLatestCommenterSavedDocument(original, { checkpointOwner, request: async (path) => {
      reads++;
      if (path.endsWith('/snapshot')) {
        // Malformed Yjs would fail validation if the unverified bytes were decoded.
        return new Response(new Uint8Array([255]), { status: plan.snapshotStatus ?? 200,
          headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': plan.snapshotRevision ?? '8' } });
      }
      if (path.includes('/auth/session')) return Response.json({
        signedIn: plan.signedIn ?? true, checkpointOwner: plan.signedOwner ?? checkpointOwner,
      });
      return Response.json(reads === 1 ? plan.first ?? latest : plan.final ?? latest);
    } }), { code });
    assert.equal(reads, calls);
  });
});

function checkpointFixture(initialCapability, send) {
  let capability = initialCapability;
  let listener;
  let savedHeadListener;
  return {
    send,
    getCapability: () => capability,
    subscribe(next) { listener = next; return () => { listener = null; }; },
    subscribeSavedHead(next) { savedHeadListener = next; return () => { savedHeadListener = null; }; },
    offer(next) { capability = next; listener?.(); },
    announceSavedHead(notice) { savedHeadListener?.(notice, capability); },
  };
}

const roomResult = (operation) => ({
  type: 'checkpoint-result', version: 1, operationId: operation.id, roomEpoch: operation.roomEpoch,
  clientGeneration: operation.generation, generation: 1, status: 200,
  receipt: { status: 'committed', projectId: project.id, headRevision: 8, snapshotRevision: 8 },
});

function fixture(t, request, checkpoint, now) {
  const doc = new Y.Doc();
  const source = doc.getText('source');
  source.insert(0, 'Old sentence.');
  const saver = createAccountSnapshotSaver(doc, project, { request, checkpoint, now });
  t.after(() => { saver.close(); doc.destroy(); });
  return { doc, source, saver };
}

for (const matches of [true, false]) test(`checks a saved proof negotiated before the saver starts (${matches ? 'current' : 'different'} draft)`, async (t) => {
  const doc = new Y.Doc();
  doc.getText('source').insert(0, 'The source in the live room.');
  const encoded = Y.encodeStateAsUpdate(doc);
  const hash = createHash('sha256').update(encoded).digest();
  const digest = matches ? hash.toString('hex') : '1'.repeat(64);
  const checkpoint = checkpointFixture({
    roomEpoch: 'joined-room', checkpointOwner: 'a'.repeat(43), revision: 8,
    confirmedHead: { revision: 8, digest },
  }, () => assert.fail('Readback must not send a save.'));
  const finished = Promise.withResolvers();
  const readDigest = t.mock.method(crypto.subtle, 'digest', () => finished.promise);
  const saver = createAccountSnapshotSaver(doc, project, {
    checkpoint, request: () => assert.fail('Readback must not send an HTTP request.'),
  });
  t.after(() => { saver.close(); doc.destroy(); });
  assert.deepEqual(readDigest.mock.calls.map(({ arguments: args }) => args), [['SHA-256', encoded]]);
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
  finished.resolve(hash);
  await nextTurn();
  assert.deepEqual(saver.getState(), { status: matches ? 'saved' : 'changed', revision: 8 });
  assert.equal(saver.getConfirmedSavedDigest(), matches ? digest : undefined);
});

test('keeps the authenticated checkpoint digest when the browser encodes the saved draft differently', async (t) => {
  const capability = { roomEpoch: 'direct-save', checkpointOwner: 'a'.repeat(43), revision: 7 };
  const canonicalDigest = 'd'.repeat(64);
  const checkpoint = checkpointFixture(capability, async (operation) => {
    const result = roomResult(operation);
    return { ...result, receipt: { ...result.receipt, digest: canonicalDigest } };
  });
  const { doc, source, saver } = fixture(t, undefined, checkpoint);

  await saver.save();
  assert.notEqual(createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest('hex'), canonicalDigest);
  assert.equal(saver.getConfirmedSavedDigest(), canonicalDigest);
  checkpoint.offer({ ...capability });
  assert.equal(saver.getConfirmedSavedDigest(), undefined);

  source.insert(0, 'Revised ');
  assert.equal(saver.getState().status, 'changed');
  assert.equal(saver.getConfirmedSavedDigest(), undefined);
});

test('advances to the peer-saved revision without confirming unrelated live source', async (t) => {
  const capability = { roomEpoch: 'proposal-room', checkpointOwner: 'a'.repeat(43), revision: 7 };
  const checkpoint = checkpointFixture(capability, async (operation) => {
    assert.equal(operation.expectedRevision, 9);
    const outcome = roomResult(operation);
    return { ...outcome, receipt: { ...outcome.receipt, headRevision: 10, snapshotRevision: 10 } };
  });
  const { doc, saver, source } = fixture(t, undefined, checkpoint);
  source.insert(0, 'Approved ');
  const digest = createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest('hex');
  const proof = Promise.withResolvers();
  const unsubscribe = saver.subscribe(() => {
    if (saver.getState().status === 'saved') proof.resolve();
  });
  t.after(unsubscribe);
  checkpoint.announceSavedHead({ revision: 8, digest });
  await proof.promise;
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });

  source.insert(source.length, ' Private draft.');
  checkpoint.announceSavedHead({ revision: 9, digest });
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 9 });
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 10 });
});

test('keeps MCP attribution on an unchanged checkpoint and adopts the writer of a racing peer save', async (t) => {
  const capability = { roomEpoch: 'attributed-room', checkpointOwner: 'a'.repeat(43), revision: 7 };
  const codex = { id: 'b'.repeat(43), role: 'editor', kind: 'ai', displayName: 'Ari', mcpClient: { kind: 'oauth', name: 'Codex' } };
  const claude = { ...codex, id: 'c'.repeat(43), displayName: 'Lin', mcpClient: { kind: 'oauth', name: 'Claude' } };
  let digest;
  let noOp = true;
  const pending = Promise.withResolvers();
  const checkpoint = checkpointFixture(capability, async (operation) => {
    const result = roomResult(operation);
    if (noOp) return { ...result, receipt: { ...result.receipt, status: 'unchanged', headRevision: 7, snapshotRevision: 7, digest } };
    await pending.promise;
    return { ...result, status: 409, receipt: undefined, error: 'revision-conflict', currentRevision: 8 };
  });
  const { doc, saver, source } = fixture(t, undefined, checkpoint);
  digest = createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest('hex');
  checkpoint.offer({ ...capability, confirmedHead: { revision: 7, digest, actor: codex } });
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 7, actor: codex });
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 7, actor: codex });

  noOp = false;
  source.insert(0, 'Local work ');
  const saving = saver.save();
  const peerDigest = '9'.repeat(64);
  checkpoint.announceSavedHead({ revision: 8, digest: peerDigest, actor: claude });
  pending.resolve();
  await saving;
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8, actor: claude });
  assert.equal(saver.getSavedVersionDigest(8), peerDigest);

  checkpoint.announceSavedHead({ revision: 9, digest: 'a'.repeat(64) });
  checkpoint.announceSavedHead({ revision: 8, digest: peerDigest, actor: claude });
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 9 });
});

test('retains the authenticated peer-saved digest while the working draft stays changed', async (t) => {
  const doc = new Y.Doc();
  const peer = new Y.Doc();
  putProject(doc, { title: 'Study', main: 'paper.tex', files: {
    'paper.tex': 'A fixed passage.\r\n', 'methods.tex': 'Original methods.\r\n',
  } });
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const original = Y.encodeStateAsUpdate(doc);
  const capability = { roomEpoch: 'signed-study', checkpointOwner: 'a'.repeat(43), revision: 7,
    confirmedHead: { revision: 7, digest: hash(original) } };
  const checkpoint = checkpointFixture(capability, () => assert.fail('A saved read cannot send a checkpoint.'));
  const saver = createAccountSnapshotSaver(doc, project, { checkpoint });
  t.after(() => { saver.close(); peer.destroy(); doc.destroy(); });
  assert.equal(saver.getSavedVersionDigest(7), capability.confirmedHead.digest);

  Y.applyUpdate(peer, original);
  peer.getMap('files').get('methods.tex').insert(0, 'Peer-saved heading.\r\n');
  const savedBytes = Y.encodeStateAsUpdate(peer);
  Y.applyUpdate(doc, savedBytes);
  doc.getMap('files').get('methods.tex').insert(0, 'Unsaved working text.\r\n');
  const workingBytes = Y.encodeStateAsUpdate(doc);
  const digest = hash(savedBytes);
  checkpoint.announceSavedHead({ revision: 8, digest });
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
  assert.equal(checkpoint.getCapability(), capability);
  assert.equal(saver.getConfirmedSavedDigest(), undefined);
  assert.equal(saver.getSavedVersionDigest(7), undefined);
  assert.equal(saver.getSavedVersionDigest(8), digest);

  const read = (bytes) => readSavedAccountDocument({ ...project, revision: 8 }, {
    expectedDigest: saver.getSavedVersionDigest(8), checkpointOwner: capability.checkpointOwner,
    request: async (path) => path.endsWith('/snapshot') ? new Response(bytes, {
      headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '8' },
    }) : Response.json({ signedIn: true, checkpointOwner: capability.checkpointOwner }),
  });
  await assert.rejects(read(workingBytes), { code: 'snapshot-invalid' });
  const saved = await read(savedBytes);
  t.after(() => saved.doc.destroy());
  assert.equal(saved.draft.files['methods.tex'], 'Peer-saved heading.\r\nOriginal methods.\r\n');

  checkpoint.offer({ roomEpoch: 'new-admission', checkpointOwner: capability.checkpointOwner, revision: 8 });
  assert.equal(saver.getSavedVersionDigest(8), undefined);
  checkpoint.offer({ ...capability, revision: 8, confirmedHead: { revision: 8, digest } });
  assert.equal(saver.getSavedVersionDigest(8), digest);
  checkpoint.getHistoryIssue = () => 'history-changed';
  assert.equal(saver.getSavedVersionDigest(8), undefined);
});

const hashUpdate = (bytes) => createHash('sha256').update(bytes).digest('hex');

function peerSavedWithUndo(t, send = () => assert.fail('Readback must not send a checkpoint.')) {
  const peer = new Y.Doc();
  const doc = new Y.Doc();
  const main = 'paper.tex';
  const manuscript = (text) => `\\documentclass{article}\r\n\\begin{document}\r\n${text}\r\n\\end{document}\r\n`;
  putProject(peer, { title: 'Coastal study', main, files: {
    [main]: manuscript('First saved observation.'), 'methods.tex': 'Working notes.\r\n',
    'figures/survey.png': new Uint8Array([137, 80, 78, 71]),
  } });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer));
  const { files } = projectMaps(doc);
  const source = files.get(main);
  const history = sourceUndoManager(source);
  for (const wording of ['Second observation.', 'Third observation.', 'Confirmed coastal observation.']) {
    const before = source.toString();
    history.stopCapturing();
    applySourceEdit(doc, main, before, [{ from: 0, to: before.length, insert: manuscript(wording) }]);
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(peer)));
  }
  const digest = hashUpdate(Y.encodeStateAsUpdate(peer));
  const liveBytes = Y.encodeStateAsUpdate(doc);
  assert.equal(history.undoStack.length, 3);
  assert.notEqual(hashUpdate(liveBytes), digest);
  assert.deepEqual(Y.encodeStateVector(doc), Y.encodeStateVector(peer));
  const capability = { roomEpoch: 'peer-saved-room', checkpointOwner: 'a'.repeat(43), revision: 7 };
  const checkpoint = checkpointFixture(capability, send);
  const saver = createAccountSnapshotSaver(doc, project, {
    checkpoint, request: () => assert.fail('Readback must not send an HTTP request.'),
  });
  t.after(() => { saver.close(); history.destroy(); doc.destroy(); peer.destroy(); });
  return { doc, peer, files, source, history, liveBytes, digest, capability, checkpoint, saver };
}

test('confirms the exact peer-saved Yjs digest without changing retained local undo history', { timeout: 2000 }, async (t) => {
  const { doc, source, history, liveBytes, digest, checkpoint, saver } = peerSavedWithUndo(t);
  const entries = [...history.undoStack];
  const confirmed = Promise.withResolvers();
  t.after(saver.subscribe(() => { if (saver.getState().status === 'saved') confirmed.resolve(); }));
  checkpoint.announceSavedHead({ revision: 8, digest });
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
  assert.equal(saver.getSavedVersionDigest(8), digest);
  await confirmed.promise;
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
  assert.equal(saver.getConfirmedSavedDigest(), digest);
  assert.deepEqual(Y.encodeStateAsUpdate(doc), liveBytes);
  assert.deepEqual(history.undoStack, entries);
  assert.ok(history.undo());
  assert.match(source.toString(), /Third observation\./);
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
});

for (const dirty of ['secondary source', 'binary deletion']) test(`keeps an unshipped ${dirty} out of peer save confirmation`, { timeout: 2000 }, async (t) => {
  const { doc, peer, files, source, digest, checkpoint, saver } = peerSavedWithUndo(t);
  if (dirty === 'secondary source') files.get('methods.tex').insert(0, 'Private sampling notes.\r\n');
  else {
    files.delete('figures/survey.png');
    // A dropped asset can leave every Yjs state-vector clock unchanged.
    assert.deepEqual(Y.encodeStateVector(doc), Y.encodeStateVector(peer));
  }
  assert.equal(source.toString(), projectMaps(peer).files.get('paper.tex').toString());
  const collected = Promise.withResolvers();
  let checks = 0;
  const nativeDigest = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'digest', (algorithm, bytes) => {
    const result = nativeDigest(algorithm, bytes);
    if (++checks === 2) collected.resolve(result);
    return result;
  });
  checkpoint.announceSavedHead({ revision: 8, digest });
  assert.notEqual(Buffer.from(await collected.promise).toString('hex'), digest);
  await nextTurn();
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
  assert.equal(saver.getSavedVersionDigest(8), digest);
  assert.equal(saver.getConfirmedSavedDigest(), undefined);
});

for (const supersededBy of ['newer saved revision', 'new room', 'closing socket', 'local edit', 'incomplete update', 'explicit save refusal']) {
  test(`discards delayed collected peer proof (${supersededBy})`, { timeout: 2000 }, async (t) => {
    const { doc, peer, files, digest, capability, checkpoint, saver } = peerSavedWithUndo(t, async (operation) => {
      assert.equal(supersededBy, 'explicit save refusal');
      assert.equal(operation.expectedRevision, 8);
      return { ...roomResult(operation), status: 403, receipt: undefined };
    });
    const collected = Promise.withResolvers();
    const complete = Promise.withResolvers();
    t.after(() => complete.resolve());
    let checks = 0;
    t.mock.method(crypto.subtle, 'digest', async (_algorithm, bytes) => {
      const hash = createHash('sha256').update(bytes).digest();
      if (++checks !== 2) return hash;
      collected.resolve(hash);
      await complete.promise;
      return hash;
    });
    checkpoint.announceSavedHead({ revision: 8, digest });
    assert.equal((await collected.promise).toString('hex'), digest);
    let revision = 8;
    let expectedDigest = digest;
    if (supersededBy === 'newer saved revision') {
      projectMaps(peer).files.get('paper.tex').insert(0, '% Already saved on the peer.\r\n');
      expectedDigest = hashUpdate(Y.encodeStateAsUpdate(peer));
      revision = 9;
      checkpoint.announceSavedHead({ revision, digest: expectedDigest });
    } else if (supersededBy === 'new room') {
      checkpoint.offer({ ...capability, roomEpoch: 'next-room', revision });
      expectedDigest = undefined;
    } else if (supersededBy === 'closing socket') {
      checkpoint.canStartSave = () => false;
    } else if (supersededBy === 'local edit') {
      files.get('methods.tex').insert(0, 'An unsaved note.\r\n');
    } else if (supersededBy === 'incomplete update') {
      const remote = new Y.Doc();
      t.after(() => remote.destroy());
      const unreceived = remote.getText('remote-source');
      unreceived.insert(0, 'Unreceived prefix.');
      const gap = Y.encodeStateVector(remote);
      unreceived.insert(unreceived.length, 'Dependent suffix.');
      const changed = t.mock.fn();
      doc.on('update', changed);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, gap));
      doc.off('update', changed);
      assert.ok(doc.store.pendingStructs);
      assert.equal(changed.mock.callCount(), 0);
    } else await saver.save();
    const status = supersededBy === 'explicit save refusal' ? 'access' : 'changed';
    assert.deepEqual(saver.getState(), { status, revision });
    complete.resolve();
    await nextTurn();
    assert.deepEqual(saver.getState(), { status, revision });
    assert.equal(saver.getSavedVersionDigest(revision), expectedDigest);
    assert.equal(saver.getConfirmedSavedDigest(), undefined);
  });
}

for (const reconnect of [false, true]) test(`leaves an in-flight checkpoint intact across ${reconnect ? 'a room change' : 'a peer save'}`, async (t) => {
  const capability = { roomEpoch: 'shared-room', checkpointOwner: 'a'.repeat(43), revision: 7 };
  const originalReply = Promise.withResolvers();
  let originalOperation;
  const checkpoint = checkpointFixture(capability, (operation, _signal, sent) => {
    originalOperation = operation;
    sent();
    return originalReply.promise;
  });
  const { doc, saver, source } = fixture(t, undefined, checkpoint);
  const digest = createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest('hex');
  const pending = saver.save();
  assert.equal(originalOperation.expectedRevision, 7);
  if (reconnect) {
    checkpoint.announceSavedHead({ revision: 10, digest });
    checkpoint.offer({ ...capability, roomEpoch: 'next-room', revision: 9, confirmedHead: { revision: 9, digest } });
  }
  checkpoint.announceSavedHead({ revision: 9, digest });
  assert.deepEqual(saver.getState(), { status: 'saving', revision: null });
  source.insert(source.length, ' A later local edit.');
  originalReply.resolve(roomResult(originalOperation));
  await pending;
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 9 });
});

test('confirms an exact resumed draft and dismisses an earlier proof when the local generation moves', async (t) => {
  const capability = { roomEpoch: 'shared-room', checkpointOwner: 'a'.repeat(43), revision: 7 };
  const checkpoint = checkpointFixture(capability, () => assert.fail('A proof cannot send a checkpoint.'));
  const { doc, saver, source } = fixture(t, () => assert.fail('A proof cannot send an HTTP request.'), checkpoint);
  const hash = createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest();
  const pendingDigest = Promise.withResolvers();
  t.mock.method(crypto.subtle, 'digest', () => pendingDigest.promise);
  checkpoint.offer({ ...capability, confirmedHead: { revision: 7, digest: hash.toString('hex') } });
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 7 });
  source.insert(0, 'Local edit ');
  pendingDigest.resolve(Uint8Array.from(hash).buffer);
  await nextTurn();
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 7 });

  source.delete(0, 'Local edit '.length);
  const nextHash = createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest();
  t.mock.restoreAll();
  const saved = Promise.withResolvers();
  t.after(saver.subscribe(() => { if (saver.getState().status === 'saved') saved.resolve(); }));
  checkpoint.offer({ ...capability, confirmedHead: { revision: 7, digest: nextHash.toString('hex') } });
  await saved.promise;
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 7 });
});

for (const edited of [false, true]) test(`keeps manual confirmation available when rejoining a room behind the saved head (${edited ? 'later local edits' : 'unchanged draft'})`, async (t) => {
  const capability = { roomEpoch: 'shared-room', checkpointOwner: 'a'.repeat(43), revision: 7 };
  const versions = [];
  const checkpoint = checkpointFixture(capability, async (operation) => {
    versions.push(operation.expectedRevision);
    if (versions.length === 1) return roomResult(operation);
    if (versions.length === 2) return { ...roomResult(operation), status: 409, receipt: undefined,
      error: 'revision-conflict', currentRevision: 9 };
    return { ...roomResult(operation), receipt: { status: 'committed', projectId: project.id, headRevision: 10, snapshotRevision: 10 } };
  });
  const { saver, source } = fixture(t, () => assert.fail('The room check must not upload source over HTTP.'), checkpoint);
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
  if (edited) source.insert(source.length, ' Local changes kept for review.');
  checkpoint.offer(null);
  checkpoint.offer({ ...capability, revision: 9 });
  assert.deepEqual(saver.getState(), { status: 'revision-changed', revision: 8 });
  assert.deepEqual(versions, [7]);

  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'revision-changed', revision: 8 });
  assert.deepEqual(versions, [7, 8]);
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 10 });
  assert.deepEqual(versions, [7, 8, 9]);
  assert.equal(source.toString(), edited ? 'Old sentence. Local changes kept for review.' : 'Old sentence.');
});

test('guards duplicates and confirms only the submitted generation even after a pure deletion', async (t) => {
  const response = Promise.withResolvers();
  let requests = 0;
  const { doc, source, saver } = fixture(t, () => { requests++; return response.promise; });
  const saving = saver.save();
  assert.equal(saver.getState().status, 'saving');
  await saver.save();
  assert.equal(requests, 1);
  const before = Y.encodeStateVector(doc);
  source.delete(0, 4);
  assert.deepEqual(Y.encodeStateVector(doc), before);
  response.resolve(receipt(8));
  await saving;
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
});

test('reuses the frozen request after a lost reply and takes a new snapshot after an explicit version conflict', async (t) => {
  const requests = [];
  const { source, saver } = fixture(t, async (url, options) => {
    requests.push({ url, ...options });
    switch (requests.length) {
      case 1: throw new TypeError('Reply lost');
      case 2: return receipt(8);
      case 3: return Response.json({ error: 'revision-conflict' }, {
        status: 409, headers: { 'X-Strata-Project-Revision': '9' },
      });
      default: return receipt(10);
    }
  });
  await saver.save();
  assert.equal(saver.getState().status, 'retry');
  source.insert(source.length, ' A second edit.');
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
  assert.deepEqual(requests[0].headers, requests[1].headers);
  assert.deepEqual(requests[0].body, requests[1].body);
  assert.equal(requests[0].url, '/api/latex/projects/paper/snapshot');
  assert.equal(requests[0].headers['Content-Type'], 'application/vnd.strata.yjs-covered-update');

  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'revision-changed', revision: 8 });
  assert.equal(requests.length, 3);
  assert.notDeepEqual(requests[2].body, requests[1].body);
  source.insert(source.length, ' A third edit.');
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 10 });
  assert.equal(requests[3].headers['X-Strata-Expected-Revision'], '9');
  assert.notEqual(requests[3].headers['Idempotency-Key'], requests[2].headers['Idempotency-Key']);
  await saver.save();
  assert.equal(requests.length, 4);
});

test('a near-limit covered upload can run beyond 33 seconds and keeps the operation through timeouts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attempts = [];
  const { doc, source, saver } = fixture(t, (_url, options) => {
    const response = Promise.withResolvers();
    options.signal.addEventListener('abort', () => response.reject(options.signal.reason), { once: true });
    attempts.push({ ...options, respond: response.resolve });
    return response.promise;
  });
  projectMaps(doc).files.set('fixture.bin', new Uint8Array(maxAccountSnapshotBytes - 256));
  const first = saver.save();
  assert.ok(attempts[0].body.byteLength >= maxAccountSnapshotBytes - 256);
  t.mock.timers.tick(34_000);
  assert.equal(attempts[0].signal.aborted, false);
  assert.equal(saver.getState().status, 'saving');
  attempts[0].respond(new Response(null, { status: 408 }));
  await first;
  assert.equal(saver.getState().status, 'retry');
  source.insert(source.length, ' Preserve this local edit.');

  const retry = saver.save();
  t.mock.timers.tick(accountUploadResponseMs - 1);
  assert.equal(attempts[1].signal.aborted, false);
  t.mock.timers.tick(1);
  await retry;
  assert.equal(attempts[1].signal.aborted, true);
  assert.equal(saver.getState().status, 'retry');
  assert.equal(attempts.length, 2);

  const replay = saver.save();
  attempts[2].respond(receipt(8));
  await replay;
  for (const attempt of attempts) {
    assert.equal(attempt.method, 'PUT');
    assert.equal(attempt.body, attempts[0].body);
    assert.deepEqual(attempt.headers, attempts[0].headers);
  }
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
  assert.equal(source.toString(), 'Old sentence. Preserve this local edit.');
});

test('uses the HTTP upload allowance and preserves the 20-second deadline on a named room save command', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const mode of ['http', 'room']) {
    let signal;
    const wait = (current) => {
      signal = current;
      return new Promise((_resolve, reject) => current.addEventListener('abort', () => reject(current.reason), { once: true }));
    };
    const checkpoint = mode === 'room' ? checkpointFixture({ roomEpoch: 'room-1', checkpointOwner: 'A'.repeat(43) },
      (_operation, current, sent) => { sent(); return wait(current); }) : undefined;
    const { saver } = fixture(t, (_url, options) => {
      assert.equal(mode, 'http');
      return wait(options.signal);
    }, checkpoint);
    const saving = saver.save();
    const deadline = mode === 'http' ? accountUploadResponseMs : 20_000;
    t.mock.timers.tick(deadline - 1);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    await saving;
    assert.equal(signal.aborted, true);
    assert.equal(saver.getState().status, 'retry');
  }
});

test('ignores a late successful response after the draft leaves its room', async (t) => {
  const response = Promise.withResolvers();
  let signal;
  const { saver } = fixture(t, (_url, options) => {
    signal = options.signal;
    return response.promise;
  });
  const saving = saver.save();
  saver.close();
  assert.equal(signal.aborted, true);
  response.resolve(receipt(8));
  await saving;
  assert.deepEqual(saver.getState(), { status: 'closed', revision: null });
});

test('confirms an unchanged draft at the current project revision after saved history rolls back', async (t) => {
  const response = Response.json({ status: 'unchanged', projectId: project.id,
    headRevision: project.revision, snapshotRevision: 4 });
  const { saver } = fixture(t, async () => response);
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'saved', revision: project.revision });
});

test('waits for negotiation and uses a small room command with the generation current at click', async (t) => {
  const response = Promise.withResolvers();
  let operation;
  const transport = checkpointFixture(undefined, (input) => { operation = input; return response.promise; });
  const { source, saver } = fixture(t, () => assert.fail('A supported room must not upload the draft again.'), transport);
  assert.equal(saver.getState().available, false);
  await saver.save();
  assert.equal(operation, undefined);
  transport.offer({ roomEpoch: 'room-1' });
  const saving = saver.save();
  assert.equal(operation.bytes, null);
  assert.equal(operation.generation, 0);
  source.insert(source.length, ' Typed after clicking.');
  response.resolve(roomResult(operation));
  await saving;
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
});

test('a shared room confirmation advances the version while leaving a later edit pending', async (t) => {
  const response = Promise.withResolvers();
  let operation;
  const transport = checkpointFixture({ roomEpoch: 'room-1' }, (input) => { operation = input; return response.promise; });
  const { source, saver } = fixture(t, () => assert.fail('The room confirmation uses the original socket.'), transport);
  const saving = saver.save();
  source.insert(source.length, ' Typed after clicking.');
  const { receipt, ...envelope } = roomResult(operation);
  response.resolve({ ...envelope, status: 409, error: 'revision-conflict', currentRevision: 8,
    confirmedRoomReceipt: { ...receipt, status: 'unchanged' } });
  await saving;
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });
});

test('a conflict receipt for another room keeps the existing manual confirmation path', async (t) => {
  const transport = checkpointFixture({ roomEpoch: 'room-1' }, async (operation) => {
    const { receipt, ...envelope } = roomResult(operation);
    return { ...envelope, roomEpoch: 'room-2', status: 409, error: 'revision-conflict', currentRevision: 8,
      confirmedRoomReceipt: { ...receipt, status: 'unchanged' } };
  });
  const { saver } = fixture(t, () => assert.fail('The room conflict does not upload the draft.'), transport);
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'revision-changed', revision: null });
});

test('queries a lost room receipt exactly once per retry and marks a prior room as historical', async (t) => {
  const requests = [];
  let operation;
  const transport = checkpointFixture({ roomEpoch: 'room-1' }, async (input) => {
    assert.equal(operation, undefined);
    operation = input;
    transport.offer({ roomEpoch: 'room-2' });
    throw new TypeError('Room disconnected before the reply.');
  });
  const { saver } = fixture(t, async (url, options) => {
    requests.push([url, options.method, options.body]);
    return Response.json(roomResult(operation));
  }, transport);
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'retry', revision: null, canRetryOffline: true });
  assert.deepEqual(requests, []);
  await saver.save();
  assert.deepEqual(requests, [['/api/latex/projects/paper/checkpoints/' + operation.id, 'GET', undefined]]);
  assert.deepEqual(saver.getState(), { status: 'historical', revision: 8 });
});

test('applies a marked receipt only for the current saver and session after its final read', async (t) => {
  const checkpointOwner = 'A'.repeat(43);
  const newerOwner = 'B'.repeat(43);
  const sessionPath = '/api/latex/auth/session?include=checkpoint-owner';
  for (const [title, owner, leave, expected] of [
    ['newer local generation', checkpointOwner, false, { status: 'changed', revision: 8 }],
    ['later authenticated session', newerOwner, false, { status: 'session-changed', revision: null }],
    ['project closure', checkpointOwner, true, { status: 'closed', revision: null }],
  ]) await t.test(title, { timeout: 2000 }, async (test) => {
    let operation;
    const calls = [];
    const sessionStarted = Promise.withResolvers();
    const sessionResponse = Promise.withResolvers();
    const transport = checkpointFixture({ roomEpoch: 'room-1', checkpointOwner }, async (input, _signal, sent) => {
      assert.equal(operation, undefined);
      operation = input;
      sent();
      throw new TypeError('Room disconnected before the reply.');
    });
    const { source, saver } = fixture(test, async (path, { method, body, signal }) => {
      calls.push([path, method, body]);
      if (path === sessionPath) {
        sessionStarted.resolve(signal);
        return sessionResponse.promise;
      }
      return Response.json(roomResult(operation), { headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner } });
    }, transport);
    await saver.save();
    const retry = saver.save();
    const signal = await sessionStarted.promise;
    await saver.save();
    source.insert(source.length, ' A newer local edit.');
    if (leave) saver.close();
    sessionResponse.resolve(Response.json({ signedIn: true, checkpointOwner: owner }));
    await retry;
    assert.deepEqual(saver.getState(), expected);
    assert.equal(signal.aborted, leave || owner !== checkpointOwner);
    assert.deepEqual(calls, [['/api/latex/projects/paper/checkpoints/' + operation.id + '?include=checkpoint-owner', 'GET', undefined],
      [sessionPath, 'GET', undefined]]);
    if (owner !== checkpointOwner || leave) {
      await saver.save();
      assert.equal(calls.length, 2);
    }
  });
});

test('keeps a marked absent receipt for recheck until the editor explicitly starts a fresh save', async (t) => {
  const checkpointOwner = 'A'.repeat(43);
  const operations = [];
  const calls = [];
  const transport = checkpointFixture({ roomEpoch: 'room-1', checkpointOwner }, async (operation, _signal, sent) => {
    sent();
    operations.push(operation);
    if (operations.length === 1) throw new TypeError('No reply.');
    return roomResult(operation);
  });
  const { source, saver } = fixture(t, async (url, { method, body }) => {
    calls.push([url, method, body]);
    if (url.startsWith('/api/latex/auth/session?')) return Response.json({ signedIn: true, checkpointOwner });
    return Response.json({ error: 'not-found' }, { status: 404 });
  }, transport);
  await saver.save();
  await saver.saveFresh();
  assert.equal(operations.length, 1);
  await saver.save();
  assert.deepEqual(calls, [['/api/latex/projects/paper/checkpoints/' + operations[0].id + '?include=checkpoint-owner', 'GET', undefined],
    ['/api/latex/auth/session?include=checkpoint-owner', 'GET', undefined]]);
  assert.deepEqual(saver.getState(), { status: 'retry', revision: null, canRetryOffline: true, canSaveFresh: true });
  assert.equal(operations.length, 1);
  source.insert(source.length, ' Kept editing.');
  await saver.saveFresh();
  assert.equal(operations.length, 2);
  assert.notEqual(operations[1].id, operations[0].id);
  assert.equal(operations[1].generation, operations[0].generation + 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
});

test('keeps an absent room receipt unconfirmed with no automatic command or upload', async (t) => {
  const operations = [];
  const calls = [];
  const transport = checkpointFixture({ roomEpoch: 'room-1' }, async (operation) => {
    operations.push(operation);
    if (operations.length === 1) throw new TypeError('No reply.');
    return roomResult(operation);
  });
  const { saver } = fixture(t, async (url, options) => {
    calls.push([url, options.method]);
    return Response.json({ error: 'not-found' }, { status: 404 });
  }, transport);
  await saver.save();
  await saver.save();
  assert.deepEqual(saver.getState(), { status: 'unconfirmed', revision: null });
  assert.equal(operations.length, 1);
  assert.deepEqual(calls, [['/api/latex/projects/paper/checkpoints/' + operations[0].id, 'GET']]);
  await saver.save();
  assert.equal(operations.length, 2);
  assert.notEqual(operations[0].id, operations[1].id);
  assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
});

for (const transport of ['HTTP', 'WebSocket']) {
  test('preserves the ' + transport + ' daily wait hint across UTC midnight and retries the current draft only by request', async (t) => {
    const reset = Date.parse('2026-11-25T00:00:00Z');
    let clock = Date.parse('2026-11-24T23:58:29Z');
    const attempts = [];
    const checkpoint = transport === 'WebSocket' ? checkpointFixture({ roomEpoch: 'room-1' }, async (operation) => {
      attempts.push(operation);
      if (clock >= reset) return roomResult(operation);
      return { ...roomResult(operation), status: 429, receipt: undefined, error: 'daily-limit', retryAfterSeconds: 91 };
    }) : undefined;
    const { source, saver } = fixture(t, async (_url, options) => {
      assert.equal(transport, 'HTTP');
      attempts.push({ id: options.headers['Idempotency-Key'], bytes: options.body });
      return clock >= reset ? receipt(8) : Response.json({ error: 'daily-limit' }, { status: 429, headers: { 'Retry-After': '91' } });
    }, checkpoint, () => clock);

    await saver.save();
    const limited = { status: 'daily-limit', revision: null, retryAt: reset };
    assert.deepEqual(saver.getState(), limited);
    checkpoint?.offer({ roomEpoch: 'room-1' });
    source.insert(source.length, ' The current draft.');
    assert.deepEqual(saver.getState(), limited);
    clock = reset;
    assert.equal(attempts.length, 1);
    await saver.save();
    assert.notEqual(attempts[1].id, attempts[0].id);
    if (transport === 'HTTP') {
      const sent = new Y.Doc();
      try {
        Y.applyUpdate(sent, attempts[1].bytes);
        assert.equal(sent.getText('source').toString(), 'Old sentence. The current draft.');
      } finally { sent.destroy(); }
    } else assert.equal(attempts[1].generation, 1);
    assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
  });

  test('reports shared capacity and keeps explicit saves separate over ' + transport, async (t) => {
    const now = Date.parse('2026-11-24T23:58:29Z');
    const attempts = [];
    const errors = [
      { status: 429, error: 'service-daily-limit', retryAfterSeconds: 91 },
      { status: 507, error: 'service-storage-limit' },
    ];
    const checkpoint = transport === 'WebSocket' ? checkpointFixture({ roomEpoch: 'room-1' }, async (operation) => {
      attempts.push(operation.id);
      return { ...roomResult(operation), ...errors.shift() };
    }) : undefined;
    const { source, saver } = fixture(t, async (_url, options) => {
      assert.equal(transport, 'HTTP');
      attempts.push(options.headers['Idempotency-Key']);
      const refusal = errors.shift();
      if (!refusal) return receipt(8);
      const { status, error, retryAfterSeconds } = refusal;
      return Response.json({ error }, { status, headers: retryAfterSeconds ? { 'Retry-After': String(retryAfterSeconds) } : {} });
    }, checkpoint, () => now);
    await saver.save();
    assert.deepEqual(saver.getState(), { status: 'service-daily-limit', revision: null, retryAt: now + 91_000 });
    source.insert(source.length, ' New local text.');
    await saver.save();
    assert.deepEqual(saver.getState(), { status: 'service-storage-limit', revision: null });
    assert.equal(attempts.length, 2);
    await saver.save();
    assert.equal(new Set(attempts).size, 3);
    assert.equal(source.toString(), 'Old sentence. New local text.');
    assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
  });

  test('retries a definite native storage refusal with the current draft over ' + transport, async (t) => {
    const refusal = { status: 507, error: 'snapshot-storage-unavailable' };
    const operations = [];
    const checkpoint = transport === 'WebSocket' ? checkpointFixture({ roomEpoch: 'room-1', checkpointOwner: 'A'.repeat(43) },
      async (operation, _signal, sent) => {
        sent();
        operations.push(operation);
        if (operations.length === 1) return { ...roomResult(operation), ...refusal, receipt: undefined };
        return roomResult(operation);
      }) : undefined;
    const { source, saver } = fixture(t, async (_url, options) => {
      assert.equal(transport, 'HTTP');
      assert.equal(options.method, 'PUT');
      operations.push({ id: options.headers['Idempotency-Key'], bytes: options.body });
      return operations.length === 1 ? Response.json({ error: refusal.error }, { status: refusal.status }) : receipt(8);
    }, checkpoint);
    source.insert(source.length, ' Keep this draft.');
    await saver.save();
    assert.deepEqual(saver.getState(), { status: refusal.error, revision: null });
    assert.equal(source.toString(), 'Old sentence. Keep this draft.');
    source.insert(source.length, ' Keep this later edit too.');
    await nextTurn();
    assert.equal(operations.length, 1);
    await saver.save();
    assert.equal(operations.length, 2);
    assert.notEqual(operations[1].id, operations[0].id);
    if (checkpoint) assert.equal(operations[1].generation, operations[0].generation + 1);
    else {
      const sent = new Y.Doc();
      try {
        Y.applyUpdate(sent, operations[1].bytes);
        assert.equal(sent.getText('source').toString(), source.toString());
      } finally { sent.destroy(); }
    }
    assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
  });

  test('shows authoritative quota refusals and preserves draft and operation identity over ' + transport, async (t) => {
    const refusals = [
      { status: 507, error: 'account-quota-limit' },
      { status: 409, error: 'quota-source-unavailable' },
      { status: 409, error: 'quota-objects-unavailable' },
      { status: 423, error: 'project-recovery-read-only' },
    ];
    const attempts = [];
    const checkpoint = transport === 'WebSocket' ? checkpointFixture({ roomEpoch: 'room-1' }, async (operation) => {
      attempts.push(operation.id);
      return { ...roomResult(operation), ...refusals[attempts.length - 1] };
    }) : undefined;
    const { source, saver } = fixture(t, async (_url, options) => {
      assert.equal(transport, 'HTTP');
      attempts.push(options.headers['Idempotency-Key']);
      const { status, error } = refusals[attempts.length - 1];
      return Response.json({ error }, { status });
    }, checkpoint);
    source.insert(source.length, ' Keep this draft.');
    for (const { error } of refusals) {
      await saver.save();
      assert.deepEqual(saver.getState(), { status: error, revision: null });
    }
    assert.equal(new Set(attempts).size, refusals.length);
    assert.equal(source.toString(), 'Old sentence. Keep this draft.');
  });
}

test('keeps uncertain signed room replies on the original receipt lookup path', async t => {
  const checkpointOwner = 'A'.repeat(43);
  const nativeError = 'snapshot-storage-unavailable';
  for (const [name, reply] of [
    ['an older 500 response', operation => ({ ...roomResult(operation), status: 500, error: 'snapshot-write-failed', receipt: undefined })],
    ['a 507 from another room', operation => ({ ...roomResult(operation), status: 507, error: nativeError,
      receipt: undefined, roomEpoch: 'other-room' })],
    ['a 507 for an earlier draft', operation => ({ ...roomResult(operation), status: 507, error: nativeError,
      receipt: undefined, clientGeneration: operation.generation - 1 })],
    ['a 507 carrying a receipt', operation => ({ ...roomResult(operation), status: 507, error: nativeError })],
  ]) await t.test(name, async t => {
    const requests = [];
    const operations = [];
    const checkpoint = checkpointFixture({ roomEpoch: 'room-1', checkpointOwner }, async (operation, _signal, sent) => {
      sent();
      operations.push(operation);
      return reply(operation);
    });
    const { source, saver } = fixture(t, async (url, { method }) => {
      assert.equal(method, 'GET');
      requests.push(url);
      return url.startsWith('/api/latex/auth/session?') ? Response.json({ signedIn: true, checkpointOwner }) :
        Response.json(roomResult(operations[0]), { headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner } });
    }, checkpoint);
    source.insert(source.length, ' Before save.');
    await saver.save();
    assert.deepEqual(saver.getState(), { status: 'retry', revision: null, canRetryOffline: true });
    assert.deepEqual(requests, []);
    await saver.save();
    assert.equal(operations.length, 1);
    assert.deepEqual(requests, ['/api/latex/projects/paper/checkpoints/' + operations[0].id + '?include=checkpoint-owner',
      '/api/latex/auth/session?include=checkpoint-owner']);
    assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
  });
});

test('keeps daily-limit feedback when HTTP or room retry hints are missing or invalid', async (t) => {
  let header;
  const http = fixture(t, async () => Response.json({ error: 'daily-limit' }, {
    status: 429, headers: header === undefined ? {} : { 'Retry-After': header },
  })).saver;
  for (const invalid of [undefined, '0', '1e2', '86401', 'Wed, 25 Nov 2026 00:00:00 GMT']) {
    header = invalid;
    await http.save();
    assert.deepEqual(http.getState(), { status: 'daily-limit', revision: null });
  }
  let seconds;
  const checkpoint = checkpointFixture({ roomEpoch: 'room-1' }, async (operation) => ({
    ...roomResult(operation), status: 429, error: 'daily-limit', receipt: undefined, retryAfterSeconds: seconds,
  }));
  const socket = fixture(t, () => assert.fail('A supported room must not send a snapshot upload.'), checkpoint).saver;
  for (const invalid of [undefined, 0, 1.5, 86401, '91']) {
    seconds = invalid;
    await socket.save();
    assert.deepEqual(socket.getState(), { status: 'daily-limit', revision: null });
  }
});

test('reports a missing main on both transports and saves the repaired draft as a new operation', async (t) => {
  for (const mode of ['http', 'room']) {
    let valid = false;
    const operations = [];
    const checkpoint = mode === 'room' ? checkpointFixture({ roomEpoch: 'room-1' }, async (operation) => {
      operations.push(operation.id);
      return valid ? roomResult(operation) : { ...roomResult(operation), status: 422, receipt: undefined, error: 'snapshot-main-missing' };
    }) : undefined;
    const { source, saver } = fixture(t, async (_url, options) => {
      assert.equal(mode, 'http');
      operations.push(options.headers['Idempotency-Key']);
      return valid ? receipt(8) : Response.json({ error: 'snapshot-main-missing' }, { status: 422 });
    }, checkpoint);
    await saver.save();
    assert.deepEqual(saver.getState(), { status: 'snapshot-main-missing', revision: null });
    valid = true;
    source.insert(0, 'Repaired. ');
    assert.equal(operations.length, 1);
    await saver.save();
    assert.equal(operations.length, 2);
    assert.notEqual(operations[0], operations[1]);
    assert.deepEqual(saver.getState(), { status: 'saved', revision: 8 });
  }
});

test('uses the guarded HTTP upload for a legacy room only after negotiation ends', async (t) => {
  const transport = checkpointFixture(undefined, () => assert.fail('The legacy room cannot receive a save command.'));
  const calls = [];
  const { saver } = fixture(t, async (url, options) => {
    calls.push([url, options.method, options.headers['Content-Type']]);
    return receipt(8);
  }, transport);
  await saver.save();
  assert.deepEqual(calls, []);
  transport.offer(null);
  await saver.save();
  assert.deepEqual(calls, [['/api/latex/projects/paper/snapshot', 'PUT', 'application/vnd.strata.yjs-covered-update']]);
});

test('checkpoints the latest room edits after a confirmed SQLite admission refusal', async (t) => {
  const capability = { roomEpoch: 'busy-room', checkpointOwner: 'a'.repeat(43), revision: 7 };
  const operations = [];
  let now = Date.parse('2026-12-10T16:00:00Z');
  const checkpoint = checkpointFixture(capability, async (operation) => {
    operations.push({ id: operation.id, generation: operation.generation });
    const result = roomResult(operation);
    if (operations.length > 1) return result;
    const { receipt, ...command } = result;
    return { ...command, status: 503, error: 'snapshot-writes-busy', retryAfterSeconds: 1 };
  });
  const { source, saver } = fixture(t, () => assert.fail('A confirmed refusal does not need a receipt lookup.'), checkpoint, () => now);
  await saver.save();
  assert.equal(saver.getState().status, 'snapshot-writes-busy');
  assert.equal(saver.getState().retryAt, now + 1000);
  source.insert(source.length, ' Latest edit.');
  now += 1000;
  await saver.save();
  assert.equal(operations.length, 2);
  assert.notEqual(operations[0].id, operations[1].id);
  assert.ok(operations[1].generation > operations[0].generation);
  assert.equal(saver.getState().status, 'saved');
});

test('preserves the same legacy HTTP snapshot and retry time through busy responses', async (t) => {
  for (const previousReplyLost of [false, true]) {
    const checkpoint = checkpointFixture(null, () => assert.fail('The legacy room cannot receive a save command.'));
    const attempts = [];
    const start = Date.parse('2026-11-26T12:00:00Z');
    let clock = start;
    const { source, saver } = fixture(t, async (_url, options) => {
      assert.equal(options.method, 'PUT');
      attempts.push({ id: options.headers['Idempotency-Key'], bytes: options.body });
      if (previousReplyLost && attempts.length === 1) throw new TypeError('Reply lost');
      const delivered = attempts.length - Number(previousReplyLost);
      if (delivered <= 2) {
        return Response.json({ error: 'snapshot-writes-busy' }, { status: 503, headers: { 'Retry-After': '1' } });
      }
      return receipt(delivered === 3 ? 8 : 9);
    }, checkpoint, () => clock);

    const waitingStatus = previousReplyLost ? 'retry' : 'snapshot-writes-busy';
    if (previousReplyLost) await saver.save();
    await saver.save();
    assert.deepEqual(saver.getState(), { status: waitingStatus, revision: null, retryAt: start + 1000 });
    source.insert(source.length, ' The current draft.');
    clock += 1000;
    assert.equal(attempts.length, previousReplyLost ? 2 : 1);
    await saver.save();
    assert.deepEqual(saver.getState(), { status: waitingStatus, revision: null, retryAt: start + 2000 });
    assert.deepEqual(attempts.at(-1), attempts[0]);
    await saver.save();
    assert.deepEqual(attempts.at(-1), attempts[0]);
    assert.equal(source.toString(), 'Old sentence. The current draft.');
    assert.deepEqual(saver.getState(), { status: 'changed', revision: 8 });

    await saver.save();
    const latest = attempts.at(-1);
    assert.notEqual(latest.id, attempts[0].id);
    const sent = new Y.Doc();
    try {
      Y.applyUpdate(sent, latest.bytes);
      assert.equal(sent.getText('source').toString(), source.toString());
    } finally { sent.destroy(); }
    assert.deepEqual(saver.getState(), { status: 'saved', revision: 9 });
  }
});

test('accepts only decimal retry seconds from a recognized JSON capacity refusal', async (t) => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  for (const seconds of [undefined, '0', '-1', '1.0', '1e2', '1, 2', '86401', 'Thu, 26 Nov 2026 12:00:01 GMT']) {
    const { saver } = fixture(t, () => Response.json({ error: 'snapshot-writes-busy' }, {
      status: 503, headers: seconds === undefined ? {} : { 'Retry-After': seconds },
    }), undefined, () => now);
    await saver.save();
    assert.deepEqual(saver.getState(), { status: 'snapshot-writes-busy', revision: null });
  }
  const busy = '{"error":"snapshot-writes-busy"}';
  for (const [status, mediaType, body] of [
    [503, 'application/json', '{"error":"upstream-unavailable"}'],
    [503, 'application/json', 'Incomplete response'],
    [503, 'text/plain', busy],
    [502, 'application/json', busy],
  ]) {
    const attempts = [];
    const { source, saver } = fixture(t, (_url, options) => {
      attempts.push({ id: options.headers['Idempotency-Key'], bytes: options.body });
      return new Response(body, { status, headers: { 'Content-Type': mediaType, 'Retry-After': '1' } });
    }, undefined, () => now);
    await saver.save();
    assert.deepEqual(saver.getState(), { status: 'retry', revision: null });
    source.insert(source.length, ' New local text.');
    await saver.save();
    assert.deepEqual(attempts[1], attempts[0]);
  }
});

function sharedCompilationFixture(t, privateAttachment = false, attachmentResponse) {
  const editor = { ...project, role: 'editor', format: 'yjs-v1', committedAt: null };
  const savedDoc = new Y.Doc();
  const liveDoc = new Y.Doc();
  t.after(() => { savedDoc.destroy(); liveDoc.destroy(); });
  const asset = new Uint8Array([5, 7, 9]);
  const stored = { kind: 'private-asset-v1', assetId: 'figure-1', bytes: asset.length,
    sha256: createHash('sha256').update(asset).digest('hex') };
  const files = { 'paper.tex': 'Confirmed paper.\r\n', 'figures/plot.pdf': privateAttachment ? stored : asset };
  putProject(savedDoc, { title: 'Confirmed paper', main: 'paper.tex', files });
  putProject(liveDoc, { title: 'Active draft', main: 'paper.tex', files: { 'paper.tex': 'My unsaved work.' } });
  const liveUpdate = Y.encodeStateAsUpdate(liveDoc);
  const payload = Y.encodeStateAsUpdate(savedDoc);
  const listeners = new Set();
  const subscribe = handler => { listeners.add(handler); return () => listeners.delete(handler); };
  const capability = { revision: 6, checkpointOwner: 'A'.repeat(43) };
  const view = {
    capability, status: 'synced', saved: { status: 'changed', revision: 7 }, project: editor,
    session: { signedIn: true, checkpointOwner: capability.checkpointOwner },
  };
  const context = {
    project: editor, capability,
    connection: { subscribe, getStatus: () => view.status },
    checkpoint: { subscribe, getCapability: () => view.capability, hasSessionChanged: () => false },
    saver: { subscribe, getState: () => view.saved },
  };
  const calls = [];
  const request = async (path, options) => {
    assert.equal(options.method ?? 'GET', 'GET');
    options.signal.throwIfAborted();
    calls.push(path);
    if (path.includes('/auth/session')) return Response.json(view.session);
    if (path.endsWith('/snapshot')) {
      assert.equal(options.headers['X-Strata-Expected-Revision'], '7');
      return new Response(payload, { headers: { 'Content-Type': roomSnapshotMediaType, 'X-Strata-Project-Revision': '7' } });
    }
    if (privateAttachment && path.startsWith('/api/latex/payload/')) {
      const url = new URL(path, 'https://example.test');
      assert.equal(url.pathname, '/api/latex/payload/projects/paper/assets/figure-1/versions/version-7');
      assert.deepEqual(Object.fromEntries(url.searchParams), { path: 'figures/plot.pdf', revision: '7', scope: 'current' });
      assert.equal(options.headers['X-Strata-Checkpoint-Owner'], capability.checkpointOwner);
      return attachmentResponse?.(asset) ?? new Response(asset, { headers: { 'Content-Length': String(asset.byteLength) } });
    }
    assert.equal(path, '/api/latex/projects/paper');
    if (privateAttachment && options.headers?.['X-Strata-Checkpoint-Owner'] === capability.checkpointOwner) {
      return Response.json({ ...view.project, privateAssets: true, snapshotId: 'version-7' });
    }
    return Response.json(view.project);
  };
  const change = updates => {
    Object.assign(view, updates);
    for (const handler of listeners) handler();
  };
  const unchanged = () => assert.deepEqual(Y.encodeStateAsUpdate(liveDoc), liveUpdate);
  return { view, context, request, calls, change, unchanged, listeners, files, digest: createHash('sha256').update(payload).digest('hex') };
}

test('hydrates a saved attachment from the pinned revision when it is absent from the live draft', async t => {
  const fixture = sharedCompilationFixture(t, true);
  fixture.context.expectedDigest = fixture.digest;
  const compiled = { result: { pdf: new Blob(['PDF']) } };
  fixture.context.compile = async (draft, signal, _background, { materializeProject }) => {
    assert.equal(draft.files['figures/plot.pdf'].assetId, 'figure-1');
    const verified = await materializeProject(draft, { signal });
    assert.deepEqual(verified.files['figures/plot.pdf'], new Uint8Array([5, 7, 9]));
    assert.equal(draft.files['figures/plot.pdf'].kind, 'private-asset-v1');
    return compiled;
  };
  assert.equal(await compileSharedSavedPreview(fixture.context, 7, undefined, fixture.request), compiled);
  fixture.unchanged();
});

test('reports saved preview attachment bytes during the download and resumes compilation after verification', async t => {
  let stream;
  const assetRequested = Promise.withResolvers();
  const fixture = sharedCompilationFixture(t, true, original => {
    const body = new ReadableStream({ start(controller) { stream = controller; } });
    assetRequested.resolve(original);
    return new Response(body, { headers: { 'Content-Length': String(original.byteLength) } });
  });
  const events = [];
  fixture.context.onReadProgress = progress => events.push(progress);
  fixture.context.onCompile = active => events.push(active);
  fixture.context.compile = async (draft, signal, _background, { materializeProject }) => {
    const verified = await materializeProject(draft, { signal });
    assert.deepEqual(verified.files['figures/plot.pdf'], new Uint8Array([5, 7, 9]));
    assert.deepEqual(events.at(-1), true);
    return { result: { pdf: new Blob(['Verified page']) } };
  };
  const pending = compileSharedSavedPreview(fixture.context, 7, t.signal, fixture.request);
  const original = await assetRequested.promise;
  stream.enqueue(original.slice(0, 1));
  await nextTurn();
  const downloading = events.filter(event => event.phase === 'attachments');
  stream.enqueue(original.slice(1));
  stream.close();
  await pending;
  assert.deepEqual(downloading, [{ phase: 'attachments', value: 0, max: 3 }, { phase: 'attachments', value: 1, max: 3 }]);
  assert.deepEqual(events.slice(-3), [{ phase: 'attachments', value: 3, max: 3 }, true, false]);
});

test('passes the saved private attachment reader to an opted-in browser compile', async t => {
  const fixture = sharedCompilationFixture(t, true);
  const { context, view, digest } = fixture;
  const assetPath = 'figures/plot.pdf';
  const compilation = { projectId: project.id, revision: 7, requestId: 'compile-saved-figure' };
  Object.assign(context.capability, { browserCompileRequests: true, roomEpoch: 'named-room' });
  context.connection.checkpoint = context.checkpoint;
  context.saver.getConfirmedSavedDigest = () => digest;
  view.saved.status = 'saved';
  const pdf = new Blob(['Verified page']);
  const result = await runNextBrowserCompileRequest({
    room: context,
    request(path, options) {
      if (path.endsWith('/browser-compilations/claim')) return Response.json({ compilation: { ...compilation, status: 'running' } });
      if (path.endsWith('/browser-compilations/result')) {
        assert.deepEqual(JSON.parse(options.body), {
          roomEpoch: 'named-room', revision: 7, savedDigest: digest, leaseNonce: JSON.parse(options.body).leaseNonce,
          requestId: compilation.requestId, outcome: 'compiled', pageCount: 1,
        });
        return Response.json({ compilation: { ...compilation, status: 'compiled', pageCount: 1 } });
      }
      return fixture.request(path, options);
    },
    async compileLocalTrial(draft, signal, options) {
      assert.equal(draft.files[assetPath].kind, 'private-asset-v1');
      assert.equal(typeof options?.materializeProject, 'function');
      assert.deepEqual(Object.keys(options), ['materializeProject']);
      const verified = await options.materializeProject(draft, { signal });
      assert.deepEqual(verified.files[assetPath], new Uint8Array([5, 7, 9]));
      assert.equal(draft.files[assetPath].assetId, 'figure-1');
      return { project: draft, result: { project: draft, pdf } };
    },
    openPdf: () => ({ info: Promise.resolve({ total: 1 }), close() {} }),
  });
  assert.equal(result.status, 'compiled');
  assert.equal(fixture.calls.filter(path => path.includes('/assets/')).length, 1);
  fixture.unchanged();
});

test('previews the exact saved compilation beside unsaved work and verifies membership at delivery', async t => {
  const fixture = sharedCompilationFixture(t);
  fixture.context.expectedDigest = fixture.digest;
  const build = { result: { pdf: new Blob(['PDF'], { type: 'application/pdf' }) } };
  let compiled = 0;
  const compilerStages = [];
  fixture.context.onCompile = compiling => {
    assert.equal(fixture.calls.length, 2);
    compilerStages.push(compiling);
  };
  fixture.context.compile = async (draft, signal, background, options) => {
    assert.deepEqual(compilerStages, [true]);
    assert.deepEqual(draft.files, fixture.files);
    assert.equal(background, true);
    assert.deepEqual(options, { retryPackages: true });
    assert.equal(signal.aborted, false);
    compiled++;
    return build;
  };
  const response = await compileSharedSavedPreview(fixture.context, 7, undefined, fixture.request);
  assert.equal(response, build);
  assert.equal(compiled, 1);
  assert.deepEqual(compilerStages, [true, false]);
  assert.deepEqual(fixture.calls, ['/api/latex/projects/paper/snapshot', '/api/latex/auth/session?include=checkpoint-owner&project=paper',
    '/api/latex/projects/paper', '/api/latex/auth/session?include=checkpoint-owner&project=paper']);
  assert.equal(fixture.listeners.size, 0);
  fixture.unchanged();
});

test('compares the raw saved digest before compiling a shared project preview', async t => {
  const fixture = sharedCompilationFixture(t);
  fixture.context.expectedDigest = '0'.repeat(64);
  fixture.context.compile = () => assert.fail('A different saved snapshot cannot start the compiler.');
  await assert.rejects(compileSharedSavedPreview(fixture.context, 7, undefined, fixture.request), { code: 'snapshot-invalid' });
  assert.deepEqual(fixture.calls, ['/api/latex/projects/paper/snapshot']);
  assert.equal(fixture.listeners.size, 0);
  fixture.unchanged();
});

test('records a manual compilation proof only for a named editor on the exact confirmed save', async t => {
  const fixture = sharedCompilationFixture(t);
  fixture.context.connection.checkpoint = fixture.context.checkpoint;
  fixture.context.saver.getConfirmedSavedDigest = () => fixture.digest;
  assert.equal(currentManualCompilationProof(fixture.context), null);
  fixture.change({ saved: { status: 'saved', revision: 7 } });
  assert.deepEqual(currentManualCompilationProof(fixture.context), { projectId: project.id, revision: 7,
    savedDigest: fixture.digest, capability: fixture.context.capability });
  fixture.context.project = { ...fixture.context.project, sharedAccess: true };
  assert.equal(currentManualCompilationProof(fixture.context), null);
  fixture.context.project = fixture.view.project;
  fixture.change({ status: 'offline' });
  assert.equal(currentManualCompilationProof(fixture.context), null);
});

test('retires a preview attempt when the saved version or browser session changes during compilation', async t => {
  for (const [label, updates, code] of [
    ['new saved version', { saved: { status: 'changed', revision: 8 } }, 'revision-changed'],
    ['different account session', { capability: { revision: 7, checkpointOwner: 'B'.repeat(43) } }, 'review-session-changed'],
  ]) {
    await t.test(label, async t => {
      const fixture = sharedCompilationFixture(t);
      const underway = Promise.withResolvers();
      const finish = Promise.withResolvers();
      fixture.context.compile = async (draft, signal) => { underway.resolve(signal); return finish.promise; };
      const preview = compileSharedSavedPreview(fixture.context, 7, undefined, fixture.request);
      const compilerSignal = await underway.promise;
      fixture.change(updates);
      assert.equal(compilerSignal.aborted, true);
      finish.resolve({ result: { pdf: new Blob(['old result']) } });
      await assert.rejects(preview, { code });
      assert.equal(fixture.calls.length, 2);
      assert.equal(fixture.listeners.size, 0);
      fixture.unchanged();
    });
  }
});

test('checks the signed account and current named editing access before showing a completed preview', async t => {
  for (const [label, change, code] of [
    ['current role was removed', fixture => { fixture.view.project = { ...fixture.context.project, role: 'viewer' }; }, 'not-authorized'],
    ['current revision advanced', fixture => { fixture.view.project = { ...fixture.context.project, revision: 8 }; }, 'revision-changed'],
    ['browser signed into another account', fixture => { fixture.view.session.checkpointOwner = 'B'.repeat(43); }, 'review-session-changed'],
  ]) {
    await t.test(label, async t => {
      const fixture = sharedCompilationFixture(t);
      fixture.context.compile = async () => { change(fixture); return { result: { pdf: new Blob(['held result']) } }; };
      await assert.rejects(compileSharedSavedPreview(fixture.context, 7, undefined, fixture.request), { code });
      assert.equal(fixture.listeners.size, 0);
      fixture.unchanged();
    });
  }
});

test('stops a closed preview and does not queue a second compile while the worker is occupied', async t => {
  const fixture = sharedCompilationFixture(t);
  fixture.context.compile = async () => undefined;
  assert.equal(await compileSharedSavedPreview(fixture.context, 7, undefined, fixture.request), undefined);
  assert.equal(fixture.calls.length, 2);
  const clicked = new AbortController();
  const underway = Promise.withResolvers();
  const finish = Promise.withResolvers();
  fixture.context.compile = async (draft, signal) => { underway.resolve(signal); return finish.promise; };
  const preview = compileSharedSavedPreview(fixture.context, 7, clicked.signal, fixture.request);
  const compilerSignal = await underway.promise;
  clicked.abort();
  assert.equal(compilerSignal.aborted, true);
  finish.resolve({ result: { pdf: new Blob(['closed result']) } });
  await assert.rejects(preview, { name: 'AbortError' });
  assert.equal(fixture.calls.length, 4);
  assert.equal(fixture.listeners.size, 0);
});

test('matching the saved text after undo only updates presentation and never attests a new snapshot', { timeout: 2500 }, async (t) => {
  const { doc, files, source, history, digest, checkpoint, saver, capability } = peerSavedWithUndo(t);
  const confirmed = Promise.withResolvers();
  t.after(saver.subscribe(() => { if (saver.getState().status === 'saved') confirmed.resolve(); }));
  checkpoint.announceSavedHead({ revision: 8, digest });
  await confirmed.promise;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const compare = () => t.mock.timers.tick(500);
  const text = source.toString();
  history.stopCapturing();
  applySourceEdit(doc, 'paper.tex', text, [{ from: 1, to: 3, insert: '短文' }]);
  assert.ok(history.undo());
  assert.equal(source.toString(), text);
  assert.equal(saver.getState().contentMatches, undefined);
  compare();
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 8, contentMatches: true });
  assert.equal(saver.getConfirmedSavedDigest(), undefined);
  assert.equal(saver.getSavedVersionDigest(8), digest);
  const untouched = t.mock.method(source, 'toDelta');
  const secondary = files.get('methods.tex');
  secondary.insert(0, 'ملاحظة');
  assert.equal(saver.getState().contentMatches, undefined);
  compare();
  assert.equal(saver.getState().contentMatches, undefined);
  secondary.delete(0, 'ملاحظة'.length);
  compare();
  assert.equal(saver.getState().contentMatches, true);
  assert.equal(untouched.mock.callCount(), 0);
  source.insert(0, 'x');
  source.delete(0, 1);
  checkpoint.offer({ ...capability, revision: 8, roomEpoch: 'new-room' });
  compare();
  assert.equal(saver.getState().contentMatches, undefined);
  assert.equal(saver.getSavedVersionDigest(8), undefined);
});

test('the content indicator tracks every project map and keeps a changed anchor or file identity pending', async (t) => {
  const doc = new Y.Doc();
  const { files, settings, comments } = projectMaps(doc);
  const asset = { kind: 'private-asset-v1', assetId: 'photo', sha256: 'b'.repeat(64), bytes: 123 };
  putProject(doc, { title: 'Study', main: 'main.tex', files: { 'main.tex': 'First\nSecond', 'x.png': Uint8Array.of(1, 2) } });
  files.set('photo.png', asset);
  const text = files.get('main.tex');
  comments.set('note', anchorComment(doc, 'main.tex', 2));
  const before = savedProjectContent(doc);
  const changed = (_update, _origin, _doc, transaction) => before.invalidate(transaction);
  doc.on('update', changed);
  t.after(() => { doc.off('update', changed); doc.destroy(); });
  assert.ok(before.matches());
  for (const root of ['folders', 'folderBaselines', 'comments', 'commentReplies', 'worksheetLinks']) {
    doc.getMap(root).set('new', 'updated');
    assert.equal(before.matches(), false, root);
    doc.getMap(root).delete('new');
    assert.ok(before.matches());
  }
  settings.set('title', 'Changed');
  assert.equal(before.matches(), false);
  settings.set('title', 'Study');
  files.set('photo.png', { ...asset, assetId: 'new' });
  assert.equal(before.matches(), false);
  files.set('photo.png', { ...asset });
  files.set('x.png', Uint8Array.of(1, 3));
  assert.equal(before.matches(), false);
  files.set('x.png', Uint8Array.of(1, 2));
  assert.ok(before.matches());
  text.setAttribute('strata-review-source', 'other');
  assert.equal(before.matches(), false);
  text.removeAttribute('strata-review-source');
  assert.ok(before.matches());
  text.format(0, 1, { bold: true });
  assert.equal(before.matches(), false);
  assert.equal(savedProjectContent(doc), null);
  text.format(0, 1, { bold: null });
  text.insertEmbed(0, { image: 'test' });
  assert.equal(savedProjectContent(doc), null);
  text.delete(0, 1);
  assert.ok(before.matches());
  const original = text.toString();
  text.delete(0, text.length);
  text.insert(0, original);
  assert.equal(before.matches(), false, 'retyping the same string moved the comment');
  const rebuilt = savedProjectContent(doc);
  files.set('main.tex', new Y.Text(original));
  assert.equal(rebuilt.matches(), false);
  doc.getText('another-root');
  assert.equal(savedProjectContent(doc), null);
});

const coldCapability = { roomEpoch: 'restored', checkpointOwner: 'o'.repeat(43),
  historyId: '3fce3b44-b643-451c-8027-979ca795d73d', revision: 7 };
const coldHash = bytes => createHash('sha256').update(bytes).digest('hex');

for (const conflict of [false, true]) test(`undo after a peer save restores only the display (conflict ${conflict})`, async t => {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Study', main: 'main.tex', files: { 'main.tex': 'Result' } });
  const digest = coldHash(Y.encodeStateAsUpdate(doc));
  const displayDigest = savedContentDigest(doc, coldHash);
  const checkpoint = checkpointFixture(coldCapability, async operation => ({
    ...roomResult(operation), status: 409, receipt: undefined, error: 'revision-conflict', currentRevision: 8,
  }));
  const saver = createAccountSnapshotSaver(doc, project, { checkpoint, request: assert.fail });
  t.after(() => { saver.close(); doc.destroy(); });
  const source = doc.getMap('files').get('main.tex');
  source.insert(0, 'draft');
  const saving = conflict && saver.save();
  checkpoint.announceSavedHead({ revision: 8, digest, savedContentDigest: displayDigest });
  await saving;
  assert.equal(saver.getState().revision, 8);
  assert.equal(saver.hasMatchingSavedContent(8), false);
  source.delete(0, 5);
  await t.waitFor(() => assert.ok(saver.hasMatchingSavedContent(8)));
  assert.equal(saver.getSavedVersionDigest(8), digest);
  assert.equal(saver.getConfirmedSavedDigest(), undefined);
  source.insert(0, '!');
  assert.equal(saver.hasMatchingSavedContent(8), false);
  checkpoint.offer({ ...coldCapability, revision: 8, roomEpoch: 'next' });
  source.delete(0, 1);
  assert.equal(saver.getSavedVersionDigest(8), undefined);
  assert.equal(saver.hasMatchingSavedContent(8), false);
});

test('the room probe accepts only scoped display digests and keeps exact receipts separate', t => {
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    send() {}
  };
  t.after(() => { globalThis.WebSocket = original; });
  const digest = 'a'.repeat(64);
  function probe(fields) {
    const checkpoint = createRoomCheckpointTransport();
    t.after(() => checkpoint.close());
    const socket = new checkpoint.RoomSocket();
    checkpoint.discover();
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'checkpoint-ready', version: 1,
      ...coldCapability, savedContentDigest: digest, ...fields }) }));
    return checkpoint.getCapability();
  }
  assert.deepEqual(probe({}), { ...coldCapability, savedContentDigest: digest });
  for (const fields of [{ historyId: undefined }, { revision: 0 }, { savedContentDigest: digest.toUpperCase() },
    { savedDigest: 'bad' }, { checkpointOwner: undefined, historyId: undefined }]) {
    assert.equal(probe(fields)?.savedContentDigest, undefined);
  }
  assert.deepEqual(probe({ savedDigest: digest }), { ...coldCapability, confirmedHead: { revision: 7, digest } });
});

test('cold comparison preserves file identity and anchored comments across storage and skips unchanged assets', async t => {
  const doc = new Y.Doc();
  const restored = new Y.Doc();
  t.after(() => { doc.destroy(); restored.destroy(); });
  putProject(doc, { title: 'Study', main: 'main.tex', files: { 'main.tex': 'First\nSecond', 'x.png': Uint8Array.of(1, 2) } });
  doc.getMap('comments').set('note', anchorComment(doc, 'main.tex', 2));
  const original = savedContentDigest(doc, coldHash);
  assert.match(original, /^[a-f0-9]{64}$/u);
  Y.applyUpdate(restored, Y.encodeStateAsUpdate(doc));
  assert.equal(await savedContentDigest(restored, async bytes => coldHash(bytes)), original);
  const { files, settings } = projectMaps(restored);
  const source = files.get('main.tex');
  const cache = new WeakMap();
  const hash = t.mock.fn(coldHash);
  assert.equal(savedContentDigest(restored, hash, cache), original);
  assert.equal(hash.mock.callCount(), 3);
  settings.set('title', 'Other');
  assert.notEqual(savedContentDigest(restored, hash, cache), original);
  assert.equal(hash.mock.callCount(), 4);
  settings.set('title', 'Study');
  assert.equal(savedContentDigest(restored, coldHash), original);
  const text = source.toString();
  source.delete(0, source.length);
  source.insert(0, text);
  assert.notEqual(savedContentDigest(restored, coldHash), original, 'retyped text moved a comment');
  restored.getMap('comments').clear();
  const beforeReplacement = savedContentDigest(restored, coldHash);
  files.set('main.tex', new Y.Text(text));
  assert.notEqual(savedContentDigest(restored, coldHash), beforeReplacement);
  const retries = new WeakMap();
  assert.equal(await savedContentDigest(restored, async bytes => {
    if (bytes === files.get('x.png')) throw Error('hash unavailable');
    return coldHash(bytes);
  }, retries), null);
  assert.equal(await savedContentDigest(restored, async bytes => coldHash(bytes), retries), savedContentDigest(restored, coldHash));
  const delayed = Promise.withResolvers();
  const older = savedContentDigest(restored, () => delayed.promise, cache);
  const latest = Promise.resolve('c'.repeat(64));
  cache.set(files.get('main.tex'), latest);
  delayed.reject(Error('hash unavailable'));
  assert.equal(await older, null);
  assert.equal(cache.get(files.get('main.tex')), latest);
  restored.getText('unsupported');
  assert.equal(savedContentDigest(restored, coldHash), null);
});

test('cold undo updates only presentation and drops late results after edits and socket changes', async t => {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Study', main: 'main.tex', files: { 'main.tex': 'Result' } });
  const capability = { ...coldCapability, savedContentDigest: savedContentDigest(doc, coldHash) };
  const checkpoint = checkpointFixture(capability, assert.fail);
  const source = doc.getMap('files').get('main.tex');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saver = createAccountSnapshotSaver(doc, project, { checkpoint, request: assert.fail });
  t.after(() => { saver.close(); doc.destroy(); });
  const hashing = t.mock.method(crypto.subtle, 'digest', async (_, bytes) => createHash('sha256').update(bytes).digest());
  const settle = async () => { t.mock.timers.tick(500); await nextTurn(); };
  await settle();
  assert.equal(saver.hasMatchingSavedContent(7), true);
  assert.equal(saver.hasMatchingSavedContent(8), false);
  assert.equal(saver.getSavedVersionDigest(7), undefined);
  assert.equal(saver.getConfirmedSavedDigest(), undefined);
  source.insert(0, 'pending');
  assert.equal(saver.hasMatchingSavedContent(7), false);
  await settle();
  assert.deepEqual(saver.getState(), { status: 'changed', revision: 7 });
  source.delete(0, 7);
  t.mock.timers.tick(500);
  source.insert(0, 'y');
  await nextTurn();
  assert.equal(saver.hasMatchingSavedContent(7), false);
  await settle();
  assert.equal(saver.hasMatchingSavedContent(7), false);
  source.delete(0, 1);
  await settle();
  assert.ok(hashing.mock.callCount() >= 4);
  assert.equal(saver.hasMatchingSavedContent(7), true);
  source.insert(0, 'a');
  source.delete(0, 1);
  t.mock.timers.tick(500);
  checkpoint.offer(undefined);
  await nextTurn();
  assert.equal(saver.getState().contentMatches, undefined);
  checkpoint.offer({ ...capability, revision: 8 });
  await settle();
  assert.equal(saver.hasMatchingSavedContent(7), false);
  assert.equal(saver.getState().status, 'revision-changed');
});
