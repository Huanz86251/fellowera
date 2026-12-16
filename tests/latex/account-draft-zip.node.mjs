import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import * as Y from 'yjs';
import { prepareWorkingDraftZip, readSavedVersionSource } from '../../src/latex/accountSavedVersions.js';
import { maxAccountSnapshotBytes, roomSnapshotMediaType } from '../../src/latex/accountSave.js';
import { retainedRecoveryHeader, savedSnapshotBytesHeader } from '../../src/latex/accountEndpoint.js';
import { publicFontAssets, publicFontReference } from '../../src/latex/publicFont.js';
import { putProject } from '../../src/latex/project.js';
import { sha256 } from '../../src/latex/reviewExchange.js';

const projectId = 'tidal-study';
const owner = 'A'.repeat(43);
const snapshotId = 'saved-2';
const revision = 2;
const path = '/api/latex/projects/' + projectId + '?exportDraft=';
const session = '/api/latex/auth/session?include=checkpoint-owner&project=' + projectId;
const attachment = 'figures/温度 & tide.png';
const asset = '/api/latex/payload/projects/' + projectId + '/assets/plot/versions/' + snapshotId;
const source = '% A change that only exists in the working draft. 🌊\r\n';
const binary = Uint8Array.of(137, 80, 78, 71, 0, 255);
const invalid = { code: 'saved-versions-invalid' };
const unavailable = { code: 'saved-version-unavailable' };
const changed = { code: 'review-session-changed' };

async function fixture(options = {}) {
  const figure = options.figure ?? binary;
  const doc = new Y.Doc();
  const files = { 'paper.tex': options.source ?? source, 'notes.bib': '@book{river}\n' };
  if (!options.textOnly) files[attachment] = {
    kind: 'private-asset-v1', assetId: 'plot', bytes: figure.length, sha256: await sha256(figure),
  };
  putProject(doc, { title: 'Estuary: measurements', main: 'paper.tex', files, publicFont: options.publicFont });
  const payload = options.payload ?? Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const draftDigest = await sha256(payload);
  const expected = { projectId, revision, snapshotId, draftDigest };
  const calls = [];
  const steps = [];
  const controller = new AbortController();
  const { signal } = controller;
  const request = async (url, init) => {
    calls.push(url);
    assert.equal(init.signal, signal);
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.method ?? 'GET', 'GET');
    if (url === session) return Response.json({ signedIn: true, checkpointOwner: owner, ...options.session });
    if (url.startsWith(asset + '?')) {
      const query = new URL(url, 'https://local.example.test').searchParams;
      assert.deepEqual(Object.fromEntries(query), { path: attachment, scope: 'draft-export', revision: '2', draftDigest });
      assert.deepEqual(init.headers, { 'X-Strata-Checkpoint-Owner': owner });
      return options.asset?.() ?? new Response(figure, { headers: { 'Content-Length': String(figure.length) } });
    }
    assert.deepEqual(init.headers, { 'X-Strata-Checkpoint-Owner': owner, 'X-Strata-Expected-Revision': '2' });
    if (url === path + 'check') {
      assert.ok(steps.some(step => step.phase === 'finalize'));
      return options.check?.(expected, controller) ?? Response.json(expected);
    }
    assert.equal(url, options.retained ? '/api/latex/projects/' + projectId + '/snapshots/' + snapshotId : path + '1');
    if (options.initial) return options.initial();
    const headers = new Headers({
      'Content-Type': roomSnapshotMediaType, 'Content-Length': String(payload.length), [savedSnapshotBytesHeader]: String(payload.length),
      'X-Strata-Snapshot-Id': snapshotId, 'X-Strata-Project-Revision': '2', 'X-Strata-Snapshot-Sha256': draftDigest,
      ...options.headers,
    });
    if (options.encoding) {
      headers.set('Content-Encoding', options.encoding);
      if (options.encoding === 'br') headers.delete('Content-Length');
      else headers.set('Content-Length', '12');
    }
    return new Response(options.body ?? payload, { status: options.status ?? 200, headers });
  };
  const prepare = () => prepareWorkingDraftZip(projectId, owner, revision, { request, signal, onProgress(step) {
    steps.push(step);
    if (options.abortAt === step.phase) controller.abort();
  } });
  const retained = () => readSavedVersionSource(projectId, owner, {
    snapshotId, revision, sha256: draftDigest, byteLength: payload.length, committedAt: '2026-01-01T00:00:00Z', isHead: true,
  }, { request, signal });
  return { calls, steps, prepare, retained, draftDigest, controller };
}

async function unpack(blob) {
  assert.equal(blob.type, 'application/zip');
  const reader = new ZipReader(new BlobReader(blob));
  try {
    const files = new Map();
    for (const entry of await reader.getEntries()) {
      assert.ok(!files.has(entry.filename));
      files.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
    }
    return files;
  } finally { await reader.close(); }
}

test('exports the independent source and retrieves exact private bytes for each draft on the same saved base', async () => {
  const digests = new Set();
  for (const figure of [binary, Uint8Array.of(0, 2, 4, 6, 8, 10)]) {
    const { prepare, calls, steps, draftDigest } = await fixture({ figure });
    const result = await prepare();
    assert.equal(result.name, 'Estuary- measurements - draft v2.zip');
    assert.equal(result.snapshotId, snapshotId);
    assert.equal(result.draftDigest, draftDigest);
    digests.add(draftDigest);
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.slice(0, 2), [path + '1', session]);
    assert.ok(calls[2].startsWith(asset + '?'));
    assert.equal(calls[3], path + 'check');
    assert.deepEqual(steps.filter(step => step.phase === 'attachments').map(step => step.value), [0, figure.length]);
    const files = await unpack(result.archive);
    assert.deepEqual([...files.keys()].sort(), [attachment, 'notes.bib', 'paper.tex']);
    assert.equal(new TextDecoder().decode(files.get('paper.tex')), source);
    assert.deepEqual(files.get(attachment), figure);
  }
  assert.equal(digests.size, 2);
});

test('keeps bundled public fonts and their license in the exported draft', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { baseURI: 'https://local.example.test/latex/' } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : delete globalThis.document);
  t.mock.method(globalThis, 'fetch', async url => {
    const pin = publicFontAssets.find(item => String(url) === 'https://local.example.test/' + item.source);
    assert.ok(pin);
    return new Response(await readFile(new URL('../../public/' + pin.source, import.meta.url)));
  });
  const { prepare, calls } = await fixture({ textOnly: true, publicFont: publicFontReference });
  const files = await unpack((await prepare()).archive);
  assert.deepEqual(calls, [path + '1', session, path + 'check']);
  for (const pin of publicFontAssets) assert.equal(await sha256(files.get(pin.path)), pin.sha256);
});

test('returns null only for an explicit no-draft reply on the verified revision and account', async () => {
  const none = revision => () => new Response(null, { status: 204, headers: { 'X-Strata-Project-Revision': revision } });
  const { prepare, calls, steps } = await fixture({ initial: none('2') });
  assert.equal(await prepare(), null);
  assert.deepEqual(calls, [path + '1', session]);
  assert.deepEqual(steps, []);
  const contradictory = () => new Response(null, { status: 204, headers: {
    'X-Strata-Project-Revision': '2', [savedSnapshotBytesHeader]: '23',
  } });
  for (const bad of [none('3'), contradictory, () => new Response(null, { status: 204 }), () => Response.json({ projectId, revision })]) {
    await assert.rejects((await fixture({ initial: bad })).prepare(), invalid);
  }
  await assert.rejects((await fixture({ initial: none('2'), session: { signedIn: false } })).prepare(), changed);
});

test('rejects invalid credentials or revisions before requesting content', async () => {
  let reads = 0;
  for (const args of [['../foreign', owner, 2], [projectId, 'wrong', 2], [projectId, owner, 0],
    [projectId, owner, -1], [projectId, owner, '2'], [projectId, owner, 1.1], [projectId, owner, 2 ** 53]]) {
    await assert.rejects(prepareWorkingDraftZip(...args, { request() { reads++; } }));
  }
  assert.equal(reads, 0);
});

test('rejects stale or unverified project snapshots before opening any attachment', async () => {
  for (const [options, failure = invalid] of [
    [{ headers: { 'X-Strata-Project-Revision': '3' } }, unavailable],
    [{ headers: { 'X-Strata-Snapshot-Id': '../saved-2' } }],
    [{ headers: { 'X-Strata-Snapshot-Sha256': 'F'.repeat(64) } }],
    [{ headers: { 'X-Strata-Snapshot-Sha256': '0'.repeat(64) } }],
    [{ headers: { 'Content-Type': 'application/octet-stream' } }],
    [{ headers: { [savedSnapshotBytesHeader]: String(maxAccountSnapshotBytes + 1) } }],
    [{ headers: { [savedSnapshotBytesHeader]: '1' } }],
    [{ headers: { [retainedRecoveryHeader]: '1' } }],
    [{ body: Uint8Array.of(0, 0) }],
    [{ body: new Uint8Array(4096) }],
    [{ payload: Uint8Array.of(255) }],
    [{ payload: Uint8Array.of(0, 0) }],
    [{ status: 206 }, unavailable],
    [{ status: 403 }, { code: 'saved-versions-access' }],
    [{ status: 409 }, changed],
    [{ status: 503 }, { code: 'saved-versions-temporary' }],
  ]) {
    const { prepare, calls } = await fixture(options);
    await assert.rejects(prepare(), failure);
    assert.deepEqual(calls, [path + '1']);
  }
});

test('a different account or an unreadable draft attachment never falls back to a saved version', async () => {
  const account = await fixture({ session: { checkpointOwner: 'B'.repeat(43) } });
  await assert.rejects(account.prepare(), changed);
  assert.deepEqual(account.calls, [path + '1', session]);
  for (const asset of [() => new Response(null, { status: 404 }),
    () => new Response(binary, { status: 206, headers: { 'Content-Length': '6' } }),
    () => new Response(new Uint8Array(6), { headers: { 'Content-Length': '6' } })]) {
    const { prepare, calls, steps } = await fixture({ asset });
    await assert.rejects(prepare(), /could not be read|did not match/u);
    assert.equal(calls.length, 3);
    assert.ok(!steps.some(step => step.phase === 'prepare'));
  }
});

test('withholds the completed ZIP if any draft identity changes or the final check fails', async () => {
  for (const delta of [{ projectId: 'other' }, { revision: 3 }, { snapshotId: 'other' }, { draftDigest: 'a'.repeat(64) }]) {
    const { prepare } = await fixture({ textOnly: true, check: current => Response.json({ ...current, ...delta }) });
    await assert.rejects(prepare(), unavailable);
  }
  const wrongType = await fixture({ textOnly: true, check: current => new Response(JSON.stringify(current)) });
  await assert.rejects(wrongType.prepare(), unavailable);
  for (const [status, failure] of [[204, unavailable], [404, unavailable], [409, changed], [503, { code: 'saved-versions-temporary' }]]) {
    const { prepare } = await fixture({ textOnly: true, check: () => new Response(null, { status }) });
    await assert.rejects(prepare(), failure);
  }
});

test('aborting a partial draft stream cancels the reader without requesting attachments', { timeout: 3000 }, async () => {
  const started = Promise.withResolvers();
  const canceled = Promise.withResolvers();
  const body = new ReadableStream({ pull() { started.resolve(); }, cancel: canceled.resolve }, { highWaterMark: 0 });
  const { prepare, calls, controller } = await fixture({ body });
  const pending = prepare();
  await started.promise;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(await canceled.promise, controller.signal.reason);
  assert.deepEqual(calls, [path + '1']);
});

test('cancellation before a read, while packing or during the final check always withholds the ZIP', async () => {
  const early = await fixture();
  early.controller.abort();
  await assert.rejects(early.prepare(), { name: 'AbortError' });
  assert.deepEqual(early.calls, []);
  for (const abortAt of ['attachments', 'prepare', 'finalize']) {
    const { prepare, calls } = await fixture({ abortAt });
    await assert.rejects(prepare(), { name: 'AbortError' });
    assert.ok(!calls.includes(path + 'check'));
  }
  const last = await fixture({ check(current, controller) { controller.abort(); return Response.json(current); } });
  await assert.rejects(last.prepare(), { name: 'AbortError' });
});

test('distinguishes a changed draft revision from a changed session without changing historical errors', async () => {
  const revisionConflict = () => Response.json({ error: 'revision-conflict' }, { status: 409 });
  const sessionConflict = () => Response.json({ error: 'review-session-changed' }, { status: 409 });
  for (const failure of ['initial', 'check']) {
    await assert.rejects((await fixture({ [failure]: revisionConflict })).prepare(), unavailable);
    await assert.rejects((await fixture({ [failure]: sessionConflict })).prepare(), changed);
  }
  await assert.rejects((await fixture({ retained: true, initial: revisionConflict })).retained(), changed);
});

test('uses the decoded Yjs length for compressed draft and retained responses and checks the actual stream', async () => {
  for (const encoding of ['br', 'gzip']) {
    const draft = await fixture({ textOnly: true, encoding });
    const files = await unpack((await draft.prepare()).archive);
    assert.equal(new TextDecoder().decode(files.get('paper.tex')), source);
    const saved = await fixture({ textOnly: true, retained: true, encoding });
    assert.equal((await saved.retained()).files['paper.tex'], source);
    for (const retained of [true, false]) {
      const broken = await fixture({ retained, encoding, body: new Uint8Array(12) });
      await assert.rejects(retained ? broken.retained() : broken.prepare(), invalid);
    }
  }
});
