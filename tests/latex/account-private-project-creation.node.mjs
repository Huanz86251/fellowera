import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPrivateCloudProject, preparePrivateCloudProject } from '../../src/latex/accountPrivateProjectCreation.js';
import { exportProject, openProjectArchive } from '../../src/latex/archive.js';
import { chineseAcademicFontReference } from '../../src/latex/publicFont.js';
import { sha256 } from '../../src/latex/reviewExchange.js';

const route = '/api/latex/projects/private-creation/';
const worker = '/api/latex/payload/uploads/';
const operation = { id: '1'.repeat(48), title: 'Synthetic collected article' };
const owner = 'A'.repeat(43);
const differentOwner = 'B'.repeat(43);
const stageId = 'a42f3a3d-1949-40c8-b0f9-4b20c85bc284';
const unrelatedStageId = 'a42f3a3d-1949-40c8-b0f9-4b20c85bc285';
const paper = 'sections/paper.tex';
const figure = 'figures/plot.png';
const image = 'figures/study.jpg';
const expectedText = '\\documentclass{article}\n\\begin{document}\nSynthetic paper 中文.\n\\end{document}\n';
const fixtureProject = () => ({
  main: paper, engine: 'lualatex', folders: ['notes'], regenerateBibliography: true, files: {
    [paper]: expectedText,
    [figure]: Uint8Array.of(137, 80, 78, 71, 1, 2, 3),
    [image]: Uint8Array.of(255, 216, 255, 8, 12),
    'references.bib': '',
  },
});
const committed = { projectId: 'owned-created-project', title: operation.title, role: 'owner', revision: 1 };
const future = () => new Date(Date.now() + 60_000).toISOString();
const expired = () => new Date(Date.now() - 60_000).toISOString();

async function createFixture(project, hooks = {}) {
  const encoder = new TextEncoder();
  const sorted = Object.entries(project.files).sort(([left], [right]) => left < right ? -1 : Number(left > right));
  const entries = await Promise.all(sorted.map(async ([path, data]) => {
    const text = typeof data === 'string';
    const buffer = text ? encoder.encode(data) : data;
    return { path, kind: text ? 'text' : 'asset', bytes: buffer.byteLength, sha256: await sha256(buffer) };
  }));
  const manifest = { title: operation.title, main: project.main, engine: project.engine, folders: [...project.folders].sort(),
    ...(project.publicFont && { publicFont: project.publicFont }), regenerateBibliography: project.regenerateBibliography === true, files: entries };
  const texts = Object.entries(project.files).filter(([, data]) => typeof data === 'string').sort(([left], [right]) => left < right ? -1 : Number(left > right))
    .map(([path, text]) => ({ path, text }));
  const assets = entries.filter((entry) => entry.kind === 'asset');
  const uploads = assets.map(({ path, bytes, sha256: digest }, index) => ({
    uploadId: 'create-a42f3a3d-1949-40c8-b0f9-4b20c85bc29' + index, path, bytes, sha256: digest,
  }));
  const state = { stored: new Set(), ready: new Set(), committed: false, calls: [] };
  let inFlight = false;

  async function request(url, options) {
    assert.equal(inFlight, false, 'Upload calls are sequential.');
    inFlight = true;
    try {
      const headers = options.headers;
      assert.equal(headers['X-Strata-Checkpoint-Owner'], owner);
      assert.equal(options.cache, 'no-store');
      assert.equal(options.redirect, 'error');
      assert.ok(['same-origin', 'include'].includes(options.credentials));
      assert.equal(options.signal.aborted, false);
      if (url === route + 'reserve' || url === route + 'commit') {
        const body = JSON.parse(options.body);
        assert.equal(options.method, 'POST');
        assert.equal(headers['Content-Type'], 'application/json');
        assert.equal(headers['Idempotency-Key'], operation.id);
        if (url.endsWith('reserve')) {
          assert.deepEqual(body, { manifest });
          state.calls.push({ method: 'reserve', body });
          const reservation = {
            stageId, expiresAt: state.committed ? expired() : future(),
            status: state.committed ? 'committed' : 'reserved',
            uploads: state.committed ? [] : uploads.toReversed().map((part) => ({ ...part,
              ...(state.ready.has(part.path) && { ready: true }),
            })),
          };
          return Response.json(hooks.reserve?.(reservation, state) ?? reservation);
        }
        assert.deepEqual(body, { stageId, texts });
        assert.equal(state.ready.size, uploads.length);
        state.calls.push({ method: 'commit', body });
        state.committed = true;
        hooks.commit?.(state);
        return Response.json(committed, { status: 201 });
      }

      const part = uploads.find(({ uploadId }) => url === worker + uploadId || url === worker + uploadId + '/confirm');
      assert.ok(part, 'Only the declared binaries may reach the Worker.');
      assert.deepEqual(headers, { 'X-Strata-Checkpoint-Owner': owner });
      const confirm = url.endsWith('/confirm');
      state.calls.push({ method: confirm ? 'confirm' : 'put', path: part.path });
      assert.equal(options.method, confirm ? 'POST' : 'PUT');
      if (confirm) {
        if (!state.stored.has(part.path)) return new Response(null, { status: 409 });
        state.ready.add(part.path);
        hooks.confirm?.(part, state);
        return Response.json({ kind: 'private-asset-v1', assetId: part.uploadId, bytes: part.bytes, sha256: part.sha256 });
      }
      assert.ok(options.body instanceof Blob);
      assert.deepEqual(new Uint8Array(await options.body.arrayBuffer()), project.files[part.path]);
      const failure = hooks.put?.(part, state);
      if (failure) return failure;
      state.stored.add(part.path);
      return new Response(null, { status: 204 });
    } finally { inFlight = false; }
  }

  return { state, request, uploads, manifest };
}

function submit(plan, fixture, { signal = new AbortController().signal, onProgress } = {}) {
  return createPrivateCloudProject(operation, owner, signal, plan, { request: fixture.request, onProgress });
}

test('plans a normal ZIP, preserves fixed font metadata, and uploads just its two declared binaries', async () => {
  const source = fixtureProject();
  const archive = await exportProject(source);
  const parsed = await openProjectArchive(new File([archive], 'collection.zip', { type: 'application/zip' }));
  const project = { ...parsed, publicFont: chineseAcademicFontReference };
  const before = structuredClone(project);
  const plan = await preparePrivateCloudProject(operation, project);
  const fixture = await createFixture(project);
  const progress = [];
  assert.deepEqual(await submit(plan, fixture, { onProgress: (step) => progress.push(step) }), committed);
  assert.equal(Object.getPrototypeOf(project.files), null);
  assert.deepEqual({ ...project, files: { ...project.files } }, before);
  assert.equal(plan.assetCount, 2);
  assert.equal(plan.assetBytes, project.files[figure].length + project.files[image].length);
  assert.deepEqual(fixture.state.calls.map(({ method }) => method), ['reserve', 'put', 'confirm', 'put', 'confirm', 'commit']);
  assert.equal(fixture.manifest.publicFont, chineseAcademicFontReference);
  assert.equal(fixture.manifest.regenerateBibliography, true);
  assert.deepEqual(fixture.manifest.folders, ['notes']);
  assert.equal(fixture.manifest.files.find((entry) => entry.path === 'references.bib').bytes, 0);
  assert.deepEqual(progress.map((step) => step.phase), ['reserve', 'upload', 'upload', 'upload', 'upload', 'commit']);
  assert.equal(progress.at(-2).value, plan.assetBytes);
});

test('checks the failed transfer and uploads only the part whose object is absent', async () => {
  const project = fixtureProject();
  const plan = await preparePrivateCloudProject(operation, project);
  const fixture = await createFixture(project, { put(part, state) {
    if (part.path === image && state.calls.filter(({ method, path }) => method === 'put' && path === image).length === 1) {
      return new Response(null, { status: 503 });
    }
  } });
  await assert.rejects(submit(plan, fixture), { code: 'private-asset-upload', path: image });
  assert.deepEqual([...fixture.state.ready], [figure]);
  assert.equal(fixture.state.committed, false);
  assert.deepEqual(project.files[image], fixtureProject().files[image]);
  assert.deepEqual(await submit(plan, fixture), committed);
  assert.deepEqual(fixture.state.calls.filter(({ path }) => path).map(({ method, path }) => [method, path]), [
    ['put', figure], ['confirm', figure], ['put', image], ['confirm', image], ['put', image], ['confirm', image],
  ]);
  assert.deepEqual(fixture.state.calls.filter(({ method }) => method === 'reserve').map(({ body }) => body),
    [{ manifest: fixture.manifest }, { manifest: fixture.manifest }]);
});

test('confirms a stored part without resending it after losing the upload response', async () => {
  const project = fixtureProject();
  const plan = await preparePrivateCloudProject(operation, project);
  const lostResponse = new TypeError('Response was lost.');
  const fixture = await createFixture(project, { put(part, state) {
    if (part.path === figure && !state.stored.has(figure)) {
      state.stored.add(figure);
      throw lostResponse;
    }
  } });
  await assert.rejects(submit(plan, fixture), { code: 'private-asset-upload', path: figure, cause: lostResponse });
  assert.deepEqual([...fixture.state.stored], [figure]);
  assert.equal(fixture.state.ready.size, 0);
  assert.equal(fixture.state.committed, false);
  const afterLoss = fixture.state.calls.length;
  assert.deepEqual(await submit(plan, fixture), committed);
  assert.deepEqual(fixture.state.calls.slice(afterLoss).map(({ method, path }) => [method, path]), [
    ['reserve', undefined], ['confirm', figure], ['put', image], ['confirm', image], ['commit', undefined],
  ]);
});

test('reports the confirmed account cap during staged import and retains verified upload progress', async () => {
  const project = fixtureProject();
  const plan = await preparePrivateCloudProject(operation, project);
  let hold = true;
  const fixture = await createFixture(project, { put(part) {
    if (hold && part.path === image) return Response.json({ error: 'account-quota-limit' }, { status: 507 });
  } });
  await assert.rejects(submit(plan, fixture), { code: 'account-quota-limit', status: 507 });
  assert.deepEqual([...fixture.state.ready], [figure]);
  assert.equal(fixture.state.committed, false);
  hold = false;
  assert.deepEqual(await submit(plan, fixture), committed);
  assert.deepEqual(fixture.state.calls.filter(({ method }) => method === 'put').map(({ path }) => path), [figure, image, image]);
});

test('distinguishes quota refusal before reservation from refusal after attachment confirmation', async () => {
  const project = fixtureProject();
  const plan = await preparePrivateCloudProject(operation, project);
  const quota = () => Response.json({ error: 'account-quota-limit' }, { status: 507 });
  const beforeReserve = { request: async url => {
    assert.equal(url, route + 'reserve');
    return quota();
  } };
  await assert.rejects(submit(plan, beforeReserve), { code: 'account-quota-limit', status: 507, reservationRefused: true });

  const fixture = await createFixture(project);
  const afterReserve = { request: (url, options) => url === route + 'commit' ? quota() : fixture.request(url, options) };
  await assert.rejects(submit(plan, afterReserve), (error) => error.code === 'account-quota-limit' &&
    error.status === 507 && error.reservationRefused === undefined);
  assert.equal(fixture.state.ready.size, 2);
  const beforeRetry = fixture.state.calls.length;
  assert.deepEqual(await submit(plan, fixture), committed);
  assert.deepEqual(fixture.state.calls.slice(beforeRetry).map(({ method }) => method), ['reserve', 'commit']);
});

test('replays an expired committed receipt without uploading or confirming any part again', async () => {
  const project = fixtureProject();
  const plan = await preparePrivateCloudProject(operation, project);
  const fixture = await createFixture(project, { commit(state) {
    if (state.calls.filter(({ method }) => method === 'commit').length === 1) throw new TypeError('Response was lost.');
  } });
  await assert.rejects(submit(plan, fixture), /Response was lost/u);
  const afterLoss = fixture.state.calls.length;
  assert.equal(fixture.state.committed, true);
  assert.deepEqual(await submit(plan, fixture), committed);
  assert.deepEqual(fixture.state.calls.slice(afterLoss).map(({ method }) => method), ['reserve', 'commit']);
  const bodies = fixture.state.calls.filter(({ method }) => method === 'commit').map(({ body }) => body);
  assert.deepEqual(bodies[0], bodies[1]);
});

test('rejects foreign, duplicate or mismatched reservation parts before transferring any file', async () => {
  const project = fixtureProject();
  for (const altered of [
    (row) => ({ ...row, uploads: [...row.uploads, row.uploads[0]] }),
    (row) => ({ ...row, uploads: [{ ...row.uploads[0], path: 'other.png' }, row.uploads[1]] }),
    (row) => ({ ...row, uploads: [{ ...row.uploads[0], sha256: '0'.repeat(64), ready: true }, row.uploads[1]] }),
    (row) => ({ ...row, uploads: [{ ...row.uploads[0], uploadId: row.uploads[1].uploadId }, row.uploads[1]] }),
    (row) => ({ ...row, uploads: [{ ...row.uploads[0], uploadId: '../unexpected' }, row.uploads[1]] }),
    (row) => ({ ...row, uploads: [{ ...row.uploads[0], ready: false }, row.uploads[1]] }),
  ]) {
    const plan = await preparePrivateCloudProject(operation, project);
    const fixture = await createFixture(project, { reserve: altered });
    await assert.rejects(submit(plan, fixture), { code: 'project-create-unconfirmed' });
    assert.deepEqual(fixture.state.calls.map(({ method }) => method), ['reserve']);
  }
});

test('rejects a changed stage or checkpoint for an already prepared operation', async () => {
  const project = fixtureProject();
  const plan = await preparePrivateCloudProject(operation, project);
  const fixture = await createFixture(project, {
    reserve(reservation, state) {
      if (state.calls.filter(({ method }) => method === 'reserve').length > 1) {
        return { ...reservation, stageId: unrelatedStageId };
      }
    },
    put() { return new Response(null, { status: 503 }); },
  });
  await assert.rejects(submit(plan, fixture), { code: 'private-asset-upload' });
  await assert.rejects(createPrivateCloudProject(operation, differentOwner, new AbortController().signal, plan, {
    request: fixture.request,
  }), { code: 'review-session-changed' });
  await assert.rejects(submit(plan, fixture), { code: 'project-create-unconfirmed' });
  assert.deepEqual(fixture.state.calls.map(({ method }) => method), ['reserve', 'put', 'reserve']);
});

test('abort prevents confirmation and commit, while the same valid operation can resume', async () => {
  const project = fixtureProject();
  const controller = new AbortController();
  const plan = await preparePrivateCloudProject(operation, project);
  const fixture = await createFixture(project, { put() { controller.abort(); } });
  await assert.rejects(submit(plan, fixture, { signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(fixture.state.calls.map(({ method }) => method), ['reserve', 'put']);
  assert.equal(fixture.state.ready.size, 0);
  assert.deepEqual(await submit(plan, fixture), committed);
  assert.deepEqual(project.files[figure], fixtureProject().files[figure]);

  const retired = new AbortController();
  retired.abort();
  await assert.rejects(preparePrivateCloudProject(operation, project, { signal: retired.signal }), { name: 'AbortError' });
});

test('rejects escaped JSON over the exact commit limit before opening any stage', async () => {
  const project = fixtureProject();
  project.files['escaped.txt'] = '\u0000'.repeat(1_600_000);
  await assert.rejects(preparePrivateCloudProject(operation, project), { code: 'snapshot-too-large' });
});

test('checks referenced input bytes again before a reserved upload', async () => {
  const project = fixtureProject();
  const plan = await preparePrivateCloudProject(operation, project);
  const fixture = await createFixture(project);
  project.files[figure][0] = 0;
  await assert.rejects(submit(plan, fixture), { code: 'operation-conflict' });
  assert.deepEqual(fixture.state.calls.map(({ method }) => method), ['reserve']);
});
