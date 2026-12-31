import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ZipReader, BlobReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import * as Y from 'yjs';
import { prepareSavedVersionPdf, prepareSavedVersionZip, readAccountSavedVersions, readSavedVersionSource,
  readSavedVersionActors, readSavedVersionLabel, readSavedVersionLabels, recheckSavedVersion, recheckSavedVersionHead, saveSavedVersionLabel } from '../../src/latex/accountSavedVersions.js';
import { retainedAuthorHistoryAccept, retainedRecoveryHeader } from '../../src/latex/accountEndpoint.js';
import { roomSnapshotMediaType } from '../../src/latex/accountSave.js';
import { privateAssetMaxBytes } from '../../src/latex/privateAssetReference.js';
import { projectByteLimit, projectFileLimit, putProject } from '../../src/latex/project.js';
import { chineseAcademicFontReference, publicFontAssets, publicFontPrivateRecoveryProfile, publicFontRecoveryHeader, publicFontReference,
  publicFontVersion } from '../../src/latex/publicFont.js';
import { sha256 } from '../../src/latex/reviewExchange.js';

const projectId = 'water-level';
const checkpointOwner = 'A'.repeat(43);
const path = '/api/latex/projects/' + projectId + '/snapshots';
const committedAt = '2026-12-07T01:00:00Z';
const signal = new AbortController().signal;

function row(revision, others = {}) {
  return {
    snapshotId: 'saved-' + revision, revision, committedAt, byteLength: 86, sha256: 'a'.repeat(64), isHead: false, ...others,
  };
}

test('negotiates a saved-by filter and keeps the plain list available on an older runtime', async () => {
  const savedBy = { id: 'R'.repeat(43), kind: 'member', displayName: 'River' };
  const version = row(3, { savedBy });
  const common = { projectId, headRevision: 4, nextBefore: null };
  const legacy = { ...common, versions: [row(3)] };
  const timeline = { ...common, versions: [version], timelineVersion: 1 };
  const scope = { signal, timeline: true };
  const assertRequest = (url, options, suffix) => {
    assert.equal(url, path + suffix);
    assert.equal(options.signal, signal);
    assert.deepEqual(options.headers, { 'X-Strata-Checkpoint-Owner': checkpointOwner, Accept: retainedAuthorHistoryAccept });
  };
  assert.deepEqual(await readAccountSavedVersions(projectId, checkpointOwner, { ...scope,
    request(url, options) {
      assertRequest(url, options, '');
      return Response.json(legacy);
    },
  }), { versions: legacy.versions, nextBefore: null });
  assert.deepEqual(await readAccountSavedVersions(projectId, checkpointOwner, {
    ...scope, savedBy: savedBy.id, before: 4, request(url, options) {
      assertRequest(url, options, '?before=4&savedBy=' + savedBy.id);
      return Response.json(timeline);
    },
  }), { versions: [version], nextBefore: null, timelineVersion: 1 });
  await assert.rejects(readAccountSavedVersions(projectId, checkpointOwner, {
    ...scope, savedBy: 'guest', request: () => Response.json(timeline),
  }), { code: 'saved-versions-invalid' });
  await assert.rejects(readAccountSavedVersions(projectId, checkpointOwner, {
    ...scope, savedBy: savedBy.id, request: () => Response.json(legacy),
  }), { code: 'saved-versions-invalid' });
  await assert.rejects(readAccountSavedVersions(projectId, checkpointOwner, {
    signal, savedBy: savedBy.id, request() { assert.fail('Unexpected request'); },
  }), { code: 'saved-versions-invalid' });
});

test('validates the author picker ordering, project scope, pagination, and private labels', async () => {
  const actors = [
    { id: 'M'.repeat(43), kind: 'member', displayName: 'River', lastRevision: 22 },
    { id: 'F'.repeat(43), kind: 'former', lastRevision: 11 },
    { id: 'guest', kind: 'guest', lastRevision: 8 },
  ];
  const page = { projectId, timelineVersion: 1, actors, nextBefore: null };
  const read = (overrides, before = 23) => readSavedVersionActors(projectId, checkpointOwner, { before, signal,
    request(url, options) {
      assert.equal(url, path + '?actors=1&before=' + before);
      assert.deepEqual(options.headers, { 'X-Strata-Checkpoint-Owner': checkpointOwner, Accept: retainedAuthorHistoryAccept });
      return Response.json({ ...page, ...overrides });
    },
  });
  assert.deepEqual(await read({}), { actors, nextBefore: null });
  for (const invalid of [
    { projectId: 'other' }, { timelineVersion: 2 }, { actors: [actors[0], { ...actors[0], lastRevision: 5 }] },
    { actors: [actors[1], actors[0]] }, { actors: [{ ...actors[0], lastRevision: 23 }] },
    { actors: [{ ...actors[0], displayName: 'River\u202E' }] },
    { actors: [{ ...actors[0], displayName: 'river@example.test' }] },
    { actors: [{ ...actors[1], displayName: 'Private old name' }] },
    { actors: [{ ...actors[2], id: actors[0].id }] }, { nextBefore: 8 },
  ]) await assert.rejects(read(invalid), { code: 'saved-versions-invalid' });
  const complete = [...actors, ...Array.from({ length: 22 }, (_, index) => ({
    ...actors[1], id: (index + 1).toString(36).padStart(43, '0'), lastRevision: 79 - index,
  }))].sort((left, right) => right.lastRevision - left.lastRevision);
  assert.deepEqual(await read({ actors: complete, nextBefore: 8 }, 81), { actors: complete, nextBefore: 8 });
});

test('combines the signed label and saver filters and verifies the bounded label directory', async () => {
  const savedBy = { id: 'R'.repeat(43), kind: 'member', displayName: 'River' };
  const label = '投稿版 α·河口 😀';
  const version = row(3, { savedBy, label, labelVersion: 2 });
  const page = { projectId, headRevision: 4, nextBefore: null, versions: [version], timelineVersion: 1, labelsAvailable: true };
  const read = overrides => readAccountSavedVersions(projectId, checkpointOwner, { signal, timeline: true,
    before: 4, savedBy: savedBy.id, label, request(url, options) {
      assert.equal(url, path + '?' + new URLSearchParams({ before: '4', savedBy: savedBy.id, label }));
      assert.deepEqual(options.headers, { 'X-Strata-Checkpoint-Owner': checkpointOwner, Accept: retainedAuthorHistoryAccept });
      return Response.json({ ...page, ...overrides });
    },
  });
  assert.deepEqual(await read({}), { versions: [version], nextBefore: null, timelineVersion: 1, labelsAvailable: true });
  for (const bad of [
    { labelsAvailable: false },
    { versions: [{ ...version, label: null }] }, { versions: [{ ...version, labelVersion: 0 }] },
    { versions: [{ ...version, label: 'other' }] },
  ]) await assert.rejects(read(bad), { code: 'saved-versions-invalid' });

  const entries = [{ label, lastRevision: 12 }, { label: 'Draft', lastRevision: 8 }];
  const directory = overrides => readSavedVersionLabels(projectId, checkpointOwner, { before: 13, signal,
    request(url) {
      assert.equal(url, path + '?labels=1&before=13');
      return Response.json({ projectId, timelineVersion: 1, labels: entries, nextBefore: null, ...overrides });
    },
  });
  assert.deepEqual(await directory({}), { labels: entries, nextBefore: null });
  await assert.rejects(directory({ labels: [entries[0], { ...entries[0], lastRevision: 8 }] }), { code: 'saved-versions-invalid' });
  await assert.rejects(directory({ labels: [{ label: 'Draft\u202E', lastRevision: 8 }] }), { code: 'saved-versions-invalid' });
  await assert.rejects(directory({ nextBefore: 8 }), { code: 'saved-versions-invalid' });
});

test('distinguishes temporary saved history and directory reads from an access or session change', async () => {
  for (const [read, query] of [[readAccountSavedVersions, ''], [readSavedVersionActors, '?actors=1'],
    [readSavedVersionLabels, '?labels=1']]) {
    for (const [status, code] of [[401, 'saved-versions-access'], [403, 'saved-versions-access'],
      [404, 'saved-versions-access'], [409, 'review-session-changed'], [408, 'saved-versions-temporary'],
      [429, 'saved-versions-temporary'], [503, 'saved-versions-temporary']]) {
      await assert.rejects(read(projectId, checkpointOwner, { signal, timeline: true, request(url, options) {
        assert.equal(url, path + query);
        assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
        return new Response(null, { status });
      } }), { code });
    }
    await assert.rejects(read(projectId, checkpointOwner, { signal, timeline: true, request() {
      throw new TypeError('The saved history connection dropped.');
    } }), { code: 'saved-versions-temporary' });
    const lookup = (request, active = signal) => read(projectId, checkpointOwner, { signal: active, request });
    await assert.rejects(lookup(() => new Response(new ReadableStream({
      pull(stream) { stream.error(new TypeError('History interrupted after headers.')); },
    }))), { code: 'saved-versions-temporary' });
    await assert.rejects(lookup(() => new Response('malformed')), { code: 'saved-versions-invalid' });
    const caller = new AbortController();
    const pending = lookup(() => new Response(new ReadableStream({
      pull(stream) { caller.abort(); stream.error(new TypeError('Interrupted')); },
    })), caller.signal);
    await assert.rejects(pending, error => error === caller.signal.reason);
    await assert.rejects(lookup(() => assert.fail('Already cancelled'), caller.signal), error => error === caller.signal.reason);
  }
});

test('distinguishes an interrupted saved snapshot from an invalid completed download', async () => {
  const version = row(2);
  const headers = {
    'Content-Type': roomSnapshotMediaType, 'Content-Length': String(version.byteLength),
    'X-Strata-Project-Revision': String(version.revision), 'X-Strata-Snapshot-Id': version.snapshotId,
    'X-Strata-Snapshot-Sha256': version.sha256,
  };
  const read = body => readSavedVersionSource(projectId, checkpointOwner, version, {
    signal, request: () => new Response(body, { headers }),
  });
  await assert.rejects(read(new ReadableStream({
    pull(stream) { stream.error(new TypeError('Snapshot body interrupted')); },
  })), { code: 'saved-versions-temporary' });
  await assert.rejects(read(new Uint8Array(version.byteLength)), { code: 'saved-versions-invalid' });
  await assert.rejects(read(new Uint8Array(1)), { code: 'saved-versions-invalid' });
});

test('binds a version label mutation and lost-response retry to the exact revision, value, and operation', async () => {
  const version = row(3, { label: null, labelVersion: 0 });
  const operationId = 'saved-version-label-0001';
  const written = { projectId, snapshotId: version.snapshotId, revision: 3, label: 'Café', labelVersion: 1 };
  const attempts = [];
  const intended = { label: ' Cafe\u0301 ', operationId, signal,
    request(url, options) {
      assert.equal(url, path + '/saved-3');
      assert.equal(options.method, 'PATCH');
      assert.equal(options.signal, signal);
      assert.deepEqual(options.headers, { 'X-Strata-Checkpoint-Owner': checkpointOwner, 'Idempotency-Key': operationId,
        Accept: retainedAuthorHistoryAccept, 'Content-Type': 'application/json' });
      attempts.push(JSON.parse(options.body));
      if (attempts.length === 1) throw new TypeError('Simulated lost response');
      return Response.json(written);
    },
  };
  await assert.rejects(saveSavedVersionLabel(projectId, checkpointOwner, version, intended), { code: 'saved-version-label-unconfirmed' });
  assert.deepEqual(await saveSavedVersionLabel(projectId, checkpointOwner, version, intended), written);
  assert.deepEqual(attempts, Array.from({ length: 2 }, () => ({ revision: 3, expectedLabelVersion: 0, label: 'Café' })));

  const cleared = { ...written, label: null, labelVersion: 2 };
  await assert.rejects(saveSavedVersionLabel(projectId, checkpointOwner, version, { ...intended,
    request: () => Response.json({ error: 'saved-version-label-changed', ...cleared }, { status: 409 }),
  }), { code: 'saved-version-label-changed', current: cleared });
  await assert.rejects(saveSavedVersionLabel(projectId, checkpointOwner, version, { ...intended,
    request: () => Response.json({ ...written, snapshotId: 'elsewhere' }),
  }), { code: 'saved-version-label-unconfirmed' });
  await assert.rejects(saveSavedVersionLabel(projectId, checkpointOwner, version, { ...intended, label: 'a'.repeat(81),
    request() { assert.fail('Unexpected request'); },
  }), { code: 'saved-version-label-invalid' });
});

test('checks an authoritative label without opening source and refuses a different physical snapshot', async () => {
  const version = row(3, { label: null, labelVersion: 0 });
  const savedBy = { id: 'guest', kind: 'guest' };
  const current = { ...version, savedBy, label: 'Reviewed', labelVersion: 2 };
  const read = retained => readSavedVersionLabel(projectId, checkpointOwner, version, { signal, request(url, options) {
    assert.equal(url, path + '?before=4');
    assert.equal(options.headers.Accept, retainedAuthorHistoryAccept);
    return Response.json({ projectId, headRevision: 7, nextBefore: null, versions: [retained], labelsAvailable: true,
      timelineVersion: 1 });
  } });
  assert.deepEqual(await read(current), { projectId, snapshotId: version.snapshotId, revision: version.revision,
    label: current.label, labelVersion: current.labelVersion });
  await assert.rejects(read({ ...current, sha256: 'd'.repeat(64) }), { code: 'saved-version-unavailable' });
});

test('checks the saved head and exact restoration source with one signed metadata read', async () => {
  const version = row(2);
  const page = { projectId, headRevision: 9, versions: [version], nextBefore: null };
  const read = (reply, options = {}) => recheckSavedVersionHead(projectId, checkpointOwner, version, {
    signal, request(url, init) {
      assert.equal(url, path + '?before=3');
      assert.deepEqual(init.headers, { 'X-Strata-Checkpoint-Owner': checkpointOwner });
      return reply;
    }, ...options,
  });
  assert.deepEqual(await read(Response.json(page)), { headRevision: 9 });
  assert.deepEqual(await read(Response.json({ ...page, headRevision: 10 })), { headRevision: 10 });
  for (const versions of [[], [row(1)], [{ ...version, byteLength: 87 }], [{ ...version, sha256: 'b'.repeat(64) }]]) {
    await assert.rejects(read(Response.json({ ...page, versions })), { code: 'saved-version-unavailable' });
  }
  await assert.rejects(read(new Response(null, { status: 404 })), { code: 'saved-versions-access' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(read(Response.json(page), { signal: controller.signal }), { name: 'AbortError' });
});

test('keeps the physical revision distinct from the current logical head, with an exact bounded cursor', async () => {
  const versions = Array.from({ length: 25 }, (_, index) => row(51 - index, { isHead: index === 2 }));
  const initial = { projectId, headRevision: 54, versions, nextBefore: 27 };
  const older = { projectId, headRevision: 54, versions: [row(26), row(19)], nextBefore: null };
  const requests = [];
  const request = (url, options) => {
    assert.equal(options.signal, signal);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    requests.push(url);
    return Response.json(url === path ? initial : older);
  };
  assert.deepEqual(await readAccountSavedVersions(projectId, checkpointOwner, { signal, request }),
    { versions, nextBefore: 27 });
  assert.deepEqual(await readAccountSavedVersions(projectId, checkpointOwner, { before: 27, signal, request }),
    { versions: older.versions, nextBefore: null });
  assert.deepEqual(requests, [path, path + '?before=27']);
});

test('refuses foreign pages, duplicate identities, incorrect CORS-signed access and repeating cursors', async () => {
  const valid = { projectId, headRevision: 3, versions: [row(3, { isHead: true }), row(2)], nextBefore: null };
  const invalid = [
    { ...valid, projectId: 'another-project' },
    { ...valid, versions: [row(3), row(2, { snapshotId: 'saved-3' })] },
    { ...valid, versions: [row(2), row(3)] },
    { ...valid, versions: [row(3, { sha256: 'unverified' })] },
    { ...valid, versions: [row(3, { isHead: true }), row(2, { isHead: true })] },
    { ...valid, nextBefore: 3 },
  ];
  for (const page of invalid) {
    await assert.rejects(readAccountSavedVersions(projectId, checkpointOwner, { request: () => Response.json(page) }),
      { code: 'saved-versions-invalid' });
  }
  await assert.rejects(readAccountSavedVersions(projectId, checkpointOwner, {
    before: 3, request: () => Response.json(valid),
  }), { code: 'saved-versions-invalid' });
  await assert.rejects(readAccountSavedVersions(projectId, checkpointOwner, { request: () => new Response(null, { status: 404 }) }),
    { code: 'saved-versions-access' });
});

const original = Uint8Array.of(24, 51, 81, 99);
const main = '\\documentclass{article}\n\\begin{document}Original results.\\end{document}\n';
const attachmentPath = 'figures/gauge.png';
const sessionPath = '/api/latex/auth/session?include=checkpoint-owner&project=' + projectId;

async function savedAttachment() {
  return { kind: 'private-asset-v1', assetId: 'old-gauge', sha256: await sha256(original), bytes: original.byteLength };
}

async function savedFixture() {
  return savedDraft({ main: 'paper.tex', title: 'Field study', files: {
    'paper.tex': main,
    [attachmentPath]: await savedAttachment(),
  } });
}

async function savedDraft(draft, extraSnapshotFiles = {}) {
  const doc = new Y.Doc();
  putProject(doc, draft);
  for (const [path, content] of Object.entries(extraSnapshotFiles)) doc.getMap('files').set(path, content);
  const encoded = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const version = row(2, { byteLength: encoded.byteLength, sha256: await sha256(encoded) });
  return { version, encoded };
}

function retainedAttachment(url, options, { badAsset, assetStatus, assetBody } = {}) {
  const asset = new URL(url, 'https://example.invalid');
  assert.equal(asset.pathname, '/api/latex/payload/projects/water-level/assets/old-gauge/versions/saved-2');
  assert.deepEqual(Object.fromEntries(asset.searchParams), { path: attachmentPath, revision: '2', scope: 'retained' });
  assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
  assert.equal(options.method, 'GET');
  if (assetStatus) return new Response(null, { status: assetStatus });
  return new Response(assetBody ?? (badAsset ? Uint8Array.of(24, 51, 81, 98) : original),
    { headers: { 'Content-Length': String(original.byteLength) } });
}

async function historyRequests(options = {}) {
  const { version, encoded } = await savedFixture();
  const calls = [];
  let sessionReads = 0;
  const request = async (url, requestOptions) => {
    calls.push(url);
    assert.equal(requestOptions.signal, options.signal ?? signal);
    if (url === path + '/saved-2') {
      assert.deepEqual(requestOptions.headers, { 'X-Strata-Checkpoint-Owner': checkpointOwner, 'X-Strata-Expected-Revision': '2' });
      if (options.status) return new Response(null, { status: options.status });
      return new Response(options.payload ?? encoded, { headers: {
        'Content-Type': roomSnapshotMediaType, 'Content-Length': String(encoded.byteLength),
        'X-Strata-Snapshot-Id': options.physicalId ?? 'saved-2',
        ...(options.recoveryMarker !== undefined && { [retainedRecoveryHeader]: options.recoveryMarker }),
        'X-Strata-Project-Revision': '2', 'X-Strata-Snapshot-Sha256': version.sha256,
      } });
    }
    if (url === sessionPath) {
      sessionReads++;
      return Response.json({ signedIn: true,
        checkpointOwner: sessionReads === options.sessionChange ? 'B'.repeat(43) : checkpointOwner });
    }
    if (url === path + '?before=3') {
      assert.deepEqual(requestOptions.headers, { 'X-Strata-Checkpoint-Owner': checkpointOwner });
      if (options.retainedStatus) return new Response(null, { status: options.retainedStatus });
      const versions = options.retainedVersions?.(version) ?? [version];
      return Response.json({ projectId, headRevision: 7, versions, nextBefore: null });
    }
    return retainedAttachment(url, requestOptions, options);
  };
  return { calls, version, request };
}

test('exports portable old source and exact attachment bytes through the retained endpoint only', async () => {
  const { calls, version, request } = await historyRequests();
  const progress = [];
  const result = await prepareSavedVersionZip(projectId, checkpointOwner, version, { signal, request, onProgress: step => progress.push(step) });
  assert.equal(result.name, 'Field study - v2.zip');
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.slice(0, 2), [path + '/saved-2', sessionPath]);
  assert.match(calls[2], /^\/api\/latex\/payload\//u);
  assert.equal(calls[3], path + '?before=3');
  assert.deepEqual(progress.filter(({ phase }) => phase === 'attachments'),
    [{ phase: 'attachments', value: 0, max: 4 }, { phase: 'attachments', value: 4, max: 4 }]);
  const reader = new ZipReader(new BlobReader(result.archive));
  try {
    const entries = Object.fromEntries((await reader.getEntries()).map(entry => [entry.filename, entry]));
    assert.deepEqual(Object.keys(entries).sort(), ['figures/gauge.png', 'paper.tex']);
    assert.deepEqual(await entries['figures/gauge.png'].getData(new Uint8ArrayWriter()), original);
    assert.equal(new TextDecoder().decode(await entries['paper.tex'].getData(new Uint8ArrayWriter())), main);
  } finally { await reader.close(); }
});

test('exports a restricted private recovery ZIP without a version listing and rechecks the account before delivery', async () => {
  const recovery = await historyRequests({ recoveryMarker: '1', retainedStatus: 404 });
  const archive = await prepareSavedVersionZip(projectId, checkpointOwner, recovery.version, { signal, request: recovery.request });
  assert.equal(archive.name, 'Field study - v2.zip');
  assert.deepEqual(recovery.calls.slice(0, 2), [path + '/saved-2', sessionPath]);
  assert.match(recovery.calls[2], /^\/api\/latex\/payload\//u);
  assert.deepEqual(recovery.calls.slice(3), [sessionPath]);

  const changedSession = await historyRequests({ recoveryMarker: '1', sessionChange: 2, retainedStatus: 404 });
  await assert.rejects(prepareSavedVersionZip(projectId, checkpointOwner, changedSession.version,
    { signal, request: changedSession.request }), { code: 'review-session-changed' });
  assert.deepEqual(changedSession.calls.slice(3), [sessionPath]);

  const invalidMarker = await historyRequests({ recoveryMarker: 'preview' });
  await assert.rejects(prepareSavedVersionZip(projectId, checkpointOwner, invalidMarker.version,
    { signal, request: invalidMarker.request }), { code: 'saved-versions-invalid' });
  assert.deepEqual(invalidMarker.calls, [path + '/saved-2']);
});

test('withholds a prepared ZIP when the signed retained version is released during packing', async () => {
  let released = false;
  const { calls, version, request } = await historyRequests({ retainedVersions: retained => released ? [row(1)] : [retained] });
  await assert.rejects(prepareSavedVersionZip(projectId, checkpointOwner, version, { signal, request, onProgress(step) {
    if (step.phase === 'prepare') {
      assert.equal(calls.length, 3);
      released = true;
    }
  } }), { code: 'saved-version-unavailable' });
  assert.equal(released, true);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.slice(0, 2), [path + '/saved-2', sessionPath]);
  assert.match(calls[2], /^\/api\/latex\/payload\//u);
  assert.equal(calls[3], path + '?before=3');
});

test('cancels the retained attachment reader during an incomplete transfer', { timeout: 3000 }, async t => {
  const abort = new AbortController();
  const firstProgress = Promise.withResolvers();
  const canceled = Promise.withResolvers();
  const assetBody = new ReadableStream({
    start(stream) { stream.enqueue(original.slice(0, 2)); },
    cancel: canceled.resolve,
  });
  const steps = [];
  const { calls, version, request } = await historyRequests({ signal: abort.signal, assetBody });
  const preparing = prepareSavedVersionZip(projectId, checkpointOwner, version, {
    signal: abort.signal, request, onProgress(step) {
      steps.push(step);
      if (step.phase === 'attachments' && step.value === 2) firstProgress.resolve();
    },
  });
  const reason = new Error('Cancel the partial attachment');
  try {
    await Promise.race([firstProgress.promise, new Promise((_, reject) => {
      t.signal.addEventListener('abort', () => reject(t.signal.reason), { once: true });
    })]);
  } finally {
    abort.abort(reason);
  }
  await assert.rejects(preparing, error => error === reason);
  assert.equal(await canceled.promise, reason);
  assert.deepEqual(steps.filter(({ phase }) => phase === 'attachments'),
    [{ phase: 'attachments', value: 0, max: 4 }, { phase: 'attachments', value: 2, max: 4 }]);
  assert.ok(!steps.some(({ phase }) => phase === 'prepare'));
  assert.equal(calls.filter(url => url === sessionPath).length, 1);
});

test('keeps a failed retained attachment below its verified total', async () => {
  const corrupted = Uint8Array.of(24, 51, 81, 98);
  const assetBody = new ReadableStream({
    start(stream) {
      stream.enqueue(corrupted.slice(0, 2));
      stream.enqueue(corrupted.slice(2));
      stream.close();
    },
  });
  const { version, request } = await historyRequests({ assetBody });
  const steps = [];
  await assert.rejects(prepareSavedVersionZip(projectId, checkpointOwner, version, {
    signal, request, onProgress: step => steps.push(step),
  }), /did not match the saved file/u);
  assert.deepEqual(steps.filter(({ phase }) => phase === 'attachments'),
    [{ phase: 'attachments', value: 0, max: 4 }, { phase: 'attachments', value: 2, max: 4 }]);
  assert.ok(!steps.some(({ phase }) => phase === 'prepare'));
});

const compiledPdf = new Blob(['isolated compiler stand-in'], { type: 'application/pdf' });

test('reads exact saved source and attachment references without downloading the objects', async () => {
  const { calls, version, request } = await historyRequests();
  const draft = await readSavedVersionSource(projectId, checkpointOwner, version, { signal, request });
  assert.equal(draft.files['paper.tex'], main);
  assert.deepEqual(draft.files[attachmentPath], await savedAttachment());
  assert.deepEqual(calls, [path + '/saved-2', sessionPath]);
  assert.equal(await recheckSavedVersion(projectId, checkpointOwner, version, { signal, request }), undefined);
  assert.equal(calls.at(-1), path + '?before=3');
});

test('does not return historical source after a signed account change', async () => {
  const { calls, version, request } = await historyRequests({ sessionChange: 1 });
  await assert.rejects(readSavedVersionSource(projectId, checkpointOwner, version, { signal, request }),
    { code: 'review-session-changed' });
  assert.deepEqual(calls, [path + '/saved-2', sessionPath]);
});

test('exports a PDF from the exact retained source and attachment, even after the saved head moves', async () => {
  const { calls, version, request } = await historyRequests();
  const progress = [];
  const result = await prepareSavedVersionPdf(projectId, checkpointOwner, { ...version, isHead: true }, {
    signal, request, onProgress: step => progress.push(step),
    async compile(draft, compileSignal, report) {
      assert.equal(compileSignal, signal);
      assert.equal(draft.files['paper.tex'], main);
      assert.deepEqual(draft.files[attachmentPath], original);
      assert.equal(calls.length, 3);
      report('runtime-download', { value: 1, max: 8 });
      return compiledPdf;
    },
  });
  assert.equal(result.pdf, compiledPdf);
  assert.equal(result.name, 'Field study - v2.pdf');
  assert.equal(calls[0], path + '/saved-2');
  assert.equal(calls.at(-1), path + '?before=3');
  assert.equal(calls.length, 4);
  assert.deepEqual(progress.at(-1), { phase: 'compile', stage: 'runtime-download', pass: null, value: 1, max: 8 });
});

test('rechecks the retained identity and current owner after PDF compilation', async () => {
  for (const [options, code] of [
    [{ retainedVersions: () => [row(1)] }, 'saved-version-unavailable'],
    [{ retainedVersions: version => [{ ...version, snapshotId: 'replaced' }] }, 'saved-version-unavailable'],
    [{ retainedVersions: version => [{ ...version, sha256: 'b'.repeat(64) }] }, 'saved-version-unavailable'],
    [{ retainedVersions: version => [{ ...version, byteLength: version.byteLength + 1 }] }, 'saved-version-unavailable'],
    [{ retainedStatus: 404 }, 'saved-versions-access'],
  ]) {
    const { calls, version, request } = await historyRequests(options);
    let compiled = false;
    await assert.rejects(prepareSavedVersionPdf(projectId, checkpointOwner, version, {
      signal, request, compile() { compiled = true; return compiledPdf; },
    }), { code });
    assert.equal(compiled, true);
    assert.equal(calls.at(-1), path + '?before=3');
  }
});

test('a failed or canceled retained build produces no PDF and skips the final history read', async () => {
  const cause = new Error('paper.tex:4: Unclosed document.');
  for (const [compile, expected] of [
    [() => null, { code: 'saved-version-compile-failed' }],
    [() => new Blob(['wrong type']), { code: 'saved-version-compile-failed' }],
    [() => new Blob([], { type: 'application/pdf' }), { code: 'saved-version-compile-failed' }],
    [() => { throw cause; }, { code: 'saved-version-compile-failed', cause }],
  ]) {
    const { calls, version, request } = await historyRequests();
    await assert.rejects(prepareSavedVersionPdf(projectId, checkpointOwner, version, { signal, request, compile }), expected);
    assert.equal(calls.length, 3);
  }
  const controller = new AbortController();
  const { calls, version, request } = await historyRequests({ signal: controller.signal });
  await assert.rejects(prepareSavedVersionPdf(projectId, checkpointOwner, version, {
    signal: controller.signal, request, compile() {
      controller.abort();
      return compiledPdf;
    },
  }), { name: 'AbortError' });
  assert.equal(calls.length, 3);
});

const workbenchOrigin = 'https://font-recovery.example.test';
const recoverySource = main.replace('Original results.', '原始结果。').replaceAll('\n', '\r\n');
const workbook = Uint8Array.of(80, 75, 3, 4, 0, 255);
const workbookPath = 'calculation/saved-workbook.xlsx';
const recoveryFixtureBytes = new TextEncoder().encode(recoverySource).byteLength + workbook.byteLength + original.byteLength;
const fullRecoveryAssetSizes = [privateAssetMaxBytes, privateAssetMaxBytes,
  projectByteLimit - 2 * privateAssetMaxBytes - recoveryFixtureBytes];

async function recoveryHistory({ header, project, withPrivate, sessionChange, extraSnapshotFiles, ...assetOptions } = {}) {
  const privateFiles = withPrivate ? { [attachmentPath]: await savedAttachment() } : {};
  const draft = { main: 'paper.tex', title: 'Pinned font study', engine: 'xelatex', publicFont: publicFontReference,
    ...project, files: { 'paper.tex': recoverySource, [workbookPath]: workbook, ...privateFiles, ...project?.files } };
  const { version, encoded } = await savedDraft(draft, extraSnapshotFiles);
  const calls = [];
  let sessionReads = 0;
  const request = (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === path + '/saved-2') {
      assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
      return new Response(encoded, { headers: {
        'Content-Type': roomSnapshotMediaType, 'Content-Length': String(encoded.byteLength),
        'X-Strata-Snapshot-Id': 'saved-2', 'X-Strata-Project-Revision': '2', 'X-Strata-Snapshot-Sha256': version.sha256,
        ...(header !== undefined && { [publicFontRecoveryHeader]: header }),
      } });
    }
    if (url === sessionPath) {
      sessionReads++;
      return Response.json({ signedIn: true, checkpointOwner: sessionReads === sessionChange ? 'B'.repeat(43) : checkpointOwner });
    }
    assert.ok(withPrivate);
    return retainedAttachment(url, options, assetOptions);
  };
  return { calls, prepare: options => prepareSavedVersionZip(projectId, checkpointOwner, version, { signal, request, ...options }) };
}

async function publicFontFixture() {
  const cached = new Map(await Promise.all(publicFontAssets.map(async asset =>
    [new URL(asset.source, workbenchOrigin).href, new Uint8Array(await readFile(new URL('../../public/' + asset.source, import.meta.url)))])));
  const assetReads = [];
  const publicFontRequest = (url, options) => {
    const staticRequest = new Request(url, options);
    assert.equal(staticRequest.method, 'GET');
    assert.equal(staticRequest.mode, 'same-origin');
    assert.equal(staticRequest.credentials, 'omit');
    assert.equal(staticRequest.redirect, 'error');
    assert.deepEqual([...staticRequest.headers], []);
    assert.equal(options.signal, signal);
    assetReads.push(staticRequest.url);
    const data = cached.get(staticRequest.url);
    assert.ok(data);
    return new Response(data);
  };
  return { cached, assetReads, publicFontRequest };
}

test('the signed font-only recovery uses a credential-free static request and writes every saved and pinned ZIP member', async () => {
  const { prepare, calls } = await recoveryHistory({ header: publicFontReference });
  const { cached, assetReads, publicFontRequest } = await publicFontFixture();
  const download = () => prepare({ recoveryFontOrigin: workbenchOrigin, publicFontRequest });
  const { archive, name } = await download();
  assert.equal(name, 'Pinned font study - v2.zip');
  assert.deepEqual(calls, [path + '/saved-2', sessionPath, sessionPath]);
  assert.deepEqual(assetReads, [...cached.keys()]);
  const reader = new ZipReader(new BlobReader(archive));
  try {
    const entries = Object.fromEntries((await reader.getEntries()).map(entry => [entry.filename, entry]));
    assert.deepEqual(Object.keys(entries).sort(), ['paper.tex', workbookPath, ...publicFontAssets.map(({ path }) => path)].sort());
    assert.deepEqual(await entries['paper.tex'].getData(new Uint8ArrayWriter()), new TextEncoder().encode(recoverySource));
    assert.deepEqual(await entries[workbookPath].getData(new Uint8ArrayWriter()), workbook);
    for (const asset of publicFontAssets) {
      const data = await entries[asset.path].getData(new Uint8ArrayWriter());
      assert.equal(await sha256(data), asset.sha256);
    }
  } finally { await reader.close(); }

  for (const asset of publicFontAssets) {
    const url = new URL(asset.source, workbenchOrigin).href;
    const verified = cached.get(url);
    const sameSize = verified.slice();
    sameSize[0] ^= 1;
    cached.set(url, sameSize);
    await assert.rejects(download(), { code: 'public-font-integrity' });
    cached.set(url, verified);
  }
  assert.equal(assetReads.length, 6);
  assert.equal(calls.length, 7);
});

test('recovery requires the signed matching font profile and a shadow-free public-only draft before asset I/O', async () => {
  const never = () => assert.fail('Rejected recovery settings must not request a font.');
  for (const { recoveryFontOrigin = workbenchOrigin, header, project, expected = { code: 'saved-versions-invalid' } } of [
    { recoveryFontOrigin: null, header: publicFontReference, expected: TypeError },
    { header: 'unknown-font-v2' },
    {},
    { header: publicFontReference, project: { publicFont: undefined } },
    { header: publicFontReference, project: { files: {
      'figure.png': { kind: 'private-asset-v1', assetId: 'private-figure', sha256: '9'.repeat(64), bytes: 10 },
    } } },
    { header: publicFontReference, project: { files: { [publicFontAssets[0].path.toUpperCase()]: Uint8Array.of(1) } },
      expected: { code: 'public-font-conflict' } },
    { header: publicFontReference, project: { folders: ['fonts/ofl.txt/child'] }, expected: { code: 'public-font-conflict' } },
    { header: publicFontReference, project: { files: { [publicFontAssets[1].source]: 'Other license' } },
      expected: { code: 'public-font-conflict' } },
  ]) {
    const { prepare } = await recoveryHistory({ header, project });
    await assert.rejects(prepare({ recoveryFontOrigin, publicFontRequest: never }), expected);
  }
  const { prepare, calls } = await recoveryHistory({ header: publicFontReference });
  await assert.rejects(prepare({ publicFontRequest: never }), { code: 'saved-versions-invalid' });
  assert.deepEqual(calls, [path + '/saved-2']);
});

test('mixed recovery verifies the exact saved attachment and owner before anonymous public fonts and packs all original bytes', async () => {
  assert.equal(publicFontPrivateRecoveryProfile, publicFontReference + '; private');
  const { prepare, calls } = await recoveryHistory({ header: publicFontPrivateRecoveryProfile, withPrivate: true });
  const { cached, assetReads, publicFontRequest } = await publicFontFixture();
  const { archive } = await prepare({ recoveryFontOrigin: workbenchOrigin, publicFontRequest(url, options) {
    assert.equal(calls.length, 4);
    assert.equal(calls[0], path + '/saved-2');
    assert.equal(calls[1], sessionPath);
    assert.match(calls[2], /^\/api\/latex\/payload\//u);
    assert.equal(calls[3], sessionPath);
    return publicFontRequest(url, options);
  } });
  assert.equal(calls.length, 5);
  assert.equal(calls.at(-1), sessionPath);
  assert.deepEqual(assetReads, [...cached.keys()]);
  const reader = new ZipReader(new BlobReader(archive));
  try {
    const entries = Object.fromEntries((await reader.getEntries()).map(entry => [entry.filename, entry]));
    assert.deepEqual(Object.keys(entries).sort(), ['paper.tex', workbookPath, attachmentPath, ...publicFontAssets.map(({ path }) => path)].sort());
    assert.deepEqual(await entries['paper.tex'].getData(new Uint8ArrayWriter()), new TextEncoder().encode(recoverySource));
    assert.deepEqual(await entries[workbookPath].getData(new Uint8ArrayWriter()), workbook);
    assert.deepEqual(await entries[attachmentPath].getData(new Uint8ArrayWriter()), original);
    for (const asset of publicFontAssets) {
      assert.equal(await sha256(await entries[asset.path].getData(new Uint8ArrayWriter())), asset.sha256);
    }
  } finally { await reader.close(); }
});

test('mixed recovery sends each selected V2 font and license request without account credentials', async () => {
  const publicFont = chineseAcademicFontReference;
  const { prepare, calls } = await recoveryHistory({ header: publicFont + '; private', withPrivate: true, project: { publicFont } });
  const assetReads = [];
  await assert.rejects(prepare({ recoveryFontOrigin: workbenchOrigin, publicFontRequest(url, options) {
    assert.equal(calls.length, 4);
    assert.equal(calls.at(-1), sessionPath);
    const request = new Request(url, options);
    assert.equal(request.mode, 'same-origin');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'error');
    assert.deepEqual([...request.headers], []);
    assetReads.push(request.url);
    return new Response(null, { status: 503 });
  } }), { code: 'public-font-unavailable' });
  assert.deepEqual(assetReads, publicFontVersion(publicFont).assets.map(({ source }) => new URL(source, workbenchOrigin).href));
});

function sizedRecoveryReferences(sizes) {
  return Object.fromEntries(sizes.map((bytes, index) => [`figures/large-${index}.png`, {
    kind: 'private-asset-v1', assetId: `large-${index}`, bytes, sha256: String(index).repeat(64),
  }]));
}

test('mixed recovery admits owned files to the attachment read with font assets outside the owned budget', async () => {
  const publicFont = chineseAcademicFontReference;
  const atFileLimit = Object.fromEntries(Array.from({ length: projectFileLimit - 3 }, (_, index) =>
    [`sources/file-${index}.tex`, 'Synthetic source.']));
  for (const [header, project] of [
    [publicFontPrivateRecoveryProfile, { files: atFileLimit }],
    [publicFont + '; private', { publicFont, files: sizedRecoveryReferences(fullRecoveryAssetSizes) }],
  ]) {
    const { prepare, calls } = await recoveryHistory({ header, project, withPrivate: true, assetStatus: 404 });
    await assert.rejects(prepare({ recoveryFontOrigin: workbenchOrigin,
      publicFontRequest: () => assert.fail('A failed attachment should stop before font reads.') }), /could not be read/u);
    assert.equal(calls.length, 3);
    assert.match(calls.at(-1), /^\/api\/latex\/payload\//u);
  }
});

test('mixed recovery refuses invalid profiles and never starts public reads after attachment or owner failure', async () => {
  const invalid = { code: 'saved-versions-invalid' };
  const publicFont = chineseAcademicFontReference;
  const v2Header = publicFont + '; private';
  const { assets } = publicFontVersion(publicFont);
  for (const [fixtureOptions, downloadOptions, expected, accountReads] of [
    [{ withPrivate: true }, {}, invalid, 1],
    [{ withPrivate: true, header: publicFontReference }, {}, invalid, 1],
    [{ withPrivate: true, header: publicFontReference + '; other' }, {}, invalid, 1],
    [{ withPrivate: false, header: publicFontPrivateRecoveryProfile }, {}, invalid, 1],
    [{ withPrivate: true, header: publicFontPrivateRecoveryProfile, project: { publicFont: undefined } }, {}, invalid, 1],
    [{ withPrivate: true, header: publicFontPrivateRecoveryProfile, project: { publicFont } }, {}, invalid, 1],
    [{ withPrivate: true, header: v2Header }, {}, invalid, 1],
    [{ withPrivate: true, header: publicFontPrivateRecoveryProfile }, { recoveryFontOrigin: undefined }, invalid, 1],
    [{ withPrivate: true, header: publicFontPrivateRecoveryProfile }, { recoveryFontOrigin: 'http://font-recovery.example.test' }, TypeError, 1],
    [{ withPrivate: true, header: publicFontPrivateRecoveryProfile, project: { folders: ['fonts/OFL.txt/child'] } }, {},
      { code: 'public-font-conflict' }, 1],
    [{ withPrivate: true, header: v2Header, project: { publicFont, files: { [assets[1].source]: 'Shadow font' } } }, {},
      { code: 'public-font-conflict' }, 1],
    [{ withPrivate: true, header: v2Header, project: { publicFont }, extraSnapshotFiles: sizedRecoveryReferences([...fullRecoveryAssetSizes, 1]) }, {}, invalid, 1],
    [{ withPrivate: true, header: publicFontPrivateRecoveryProfile, badAsset: true }, {}, /did not match the saved file/u, 3],
    [{ withPrivate: true, header: publicFontPrivateRecoveryProfile, assetStatus: 404 }, {}, /could not be read/u, 3],
    [{ withPrivate: true, header: publicFontPrivateRecoveryProfile, sessionChange: 2 }, {}, { code: 'review-session-changed' }, 4],
  ]) {
    const { prepare, calls } = await recoveryHistory(fixtureOptions);
    await assert.rejects(prepare({ recoveryFontOrigin: workbenchOrigin, ...downloadOptions,
      publicFontRequest: () => assert.fail('Would have read a public font after failed recovery checks.') }), expected);
    assert.equal(calls.length, accountReads);
  }
});

test('stops before exporting on a released or changed snapshot, invalid data, or a changed signed account', async () => {
  for (const [options, expected, callCount] of [
    [{ status: 404 }, { code: 'saved-version-unavailable' }, 1],
    [{ status: 409 }, { code: 'review-session-changed' }, 1],
    [{ status: 503 }, { code: 'saved-versions-temporary' }, 1],
    [{ physicalId: 'different' }, { code: 'saved-version-unavailable' }, 1],
    [{ payload: Uint8Array.of(1, 2, 3) }, { code: 'saved-versions-invalid' }, 1],
    [{ sessionChange: 1 }, { code: 'review-session-changed' }, 2],
    [{ retainedStatus: 409 }, { code: 'review-session-changed' }, 4],
    [{ retainedStatus: 503 }, { code: 'saved-versions-temporary' }, 4],
    [{ badAsset: true }, /did not match the saved file/u, 3],
  ]) {
    const { calls, request, version } = await historyRequests(options);
    await assert.rejects(prepareSavedVersionZip(projectId, checkpointOwner, version, { signal, request }), expected);
    assert.equal(calls.length, callCount);
  }
});
