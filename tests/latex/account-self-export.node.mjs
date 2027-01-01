import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';
import * as Y from 'yjs';
import { checkStoredHeaders } from '../stored-zip.mjs';
import { prepareAccountBackup, readAccountBackupPlan } from '../../src/latex/accountBackup.js';
import { accountProjectCatalogAccept } from '../../src/latex/accountEndpoint.js';
import { roomSnapshotMediaType } from '../../src/latex/accountSave.js';
import { exportLocalDraft, exportProject, openProjectArchive } from '../../src/latex/archive.js';
import { putProject } from '../../src/latex/project.js';

const owner = 'M'.repeat(43);
const profile = '/api/latex/auth/session?include=account-profile';
const base = '/api/latex/projects';
const committedAt = '2026-11-12T02:00:00.000Z';
const account = { displayName: 'Alex', verifiedEmail: 'alex@example.test' };
const project = (id, role = 'owner') => ({ id, role, title: 'Research notes', format: 'yjs-v1', revision: 4, committedAt });

function saved(text, revision, attachments) {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Research notes', main: 'main.tex', files: {
    'main.tex': text,
    ...attachments,
    'tables/observations.xlsx': Uint8Array.of(80, 75, 3, 4, revision),
    'notes/run.fls': Uint8Array.of(revision, 0, 13, 10),
  } });
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { bytes, version: { revision, sha256, isHead: revision === 2, committedAt, snapshotId: 'physical-' + revision,
    byteLength: bytes.byteLength } };
}

function fixture(attachments) {
  const current = saved('Restored paper', 2, attachments);
  const earlier = saved('Original paper', 1);
  const projects = [project('first-owned'), project('other-team', 'editor'), project('second-owned'),
    { ...project('untitled-id'), format: null, revision: 0, committedAt: null }];
  const manifest = { revision: 4, snapshotId: current.version.snapshotId, headDigest: current.version.sha256,
    draftDigest: null, retainedDownloads: true };
  const calls = [];
  function request(url, init) {
    calls.push(url);
    assert.equal(init.method ?? 'GET', 'GET');
    assert.equal(init.cache, 'no-store');
    if (url === profile) return Response.json({ signedIn: true, checkpointOwner: owner, account: { ...account, emailSignIn: 'private-id' } });
    if (url === base || url.startsWith(base + '?')) {
      assert.equal(init.headers.Accept, accountProjectCatalogAccept);
      assert.equal(init.headers['X-Strata-Checkpoint-Owner'], owner);
      const cursor = new URL(url, 'https://example.test').searchParams.get('after');
      const page = projects.filter(p => !cursor || p.id > cursor);
      return Response.json({ projects: page.slice(0, 100), nextCursor: page.length > 100 ? page[99].id : null, hasMore: page.length > 100 });
    }
    const match = url.match(/\/(first-owned|second-owned)(.*)$/u);
    assert.ok(match, 'no content access for shared or empty projects: ' + url);
    const [, projectId, path] = match;
    if (path === '?exportDraft=manifest') {
      assert.equal(init.headers['X-Strata-Checkpoint-Owner'], owner);
      assert.equal(init.headers['X-Strata-Expected-Revision'], '4');
      return Response.json({ projectId, ...manifest });
    }
    if (path === '/snapshot') return new Response(current.bytes, { headers: { 'Content-Type': roomSnapshotMediaType,
      'X-Strata-Project-Revision': '4' } });
    if (path === '/snapshots' || path === '/snapshots?before=2') return Response.json({ projectId, headRevision: 4,
      versions: path === '/snapshots' ? [current.version, earlier.version] : [earlier.version], nextBefore: null });
    if (path === '/snapshots/physical-1') return new Response(earlier.bytes, { headers: {
      'Content-Type': roomSnapshotMediaType, 'Content-Length': String(earlier.bytes.byteLength),
      'X-Strata-Snapshot-Id': earlier.version.snapshotId, 'X-Strata-Project-Revision': '1',
      'X-Strata-Snapshot-Sha256': earlier.version.sha256,
    } });
    assert.fail(url);
  }
  return { request: (url, init) => url.startsWith('/api/latex/auth/session?include=checkpoint-owner&project=')
    ? Response.json({ signedIn: true, checkpointOwner: owner }) : request(url, init), calls, projects, manifest };
}

async function extract(blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const files = new Map();
    for (const entry of await reader.getEntries()) files.set(entry.filename, await entry.getData(new BlobWriter(), { checkSignature: true }));
    return files;
  } finally {
    await reader.close();
  }
}

test('project ZIP supplies local headers for empty folders alongside compressed files', async () => {
  const project = { title: 'Notes', main: 'main.tex', files: { 'main.tex': 'Study', 'empty.tex': '' },
    folders: ['notes', 'notes/empty'] };
  const archive = await exportProject(project);
  assert.deepEqual(await checkStoredHeaders(archive), ['notes/', 'notes/empty/']);
  const reopened = await openProjectArchive(new File([archive], 'project.zip'));
  assert.deepEqual(reopened.folders, project.folders);
  assert.equal(reopened.files['empty.tex'], '');
});

test('account ZIP keeps two same-title papers separate, indexes shared and empty projects, and follows restored physical heads', async () => {
  const api = fixture();
  const progress = [];
  const plan = await readAccountBackupPlan(owner, api);
  const { archive, incompleteHistory } = await prepareAccountBackup(owner, plan, {
    ...api, history: true, onProgress: item => progress.push(item),
  });
  assert.equal(incompleteHistory, false);
  assert.deepEqual(progress, [{ current: 1, total: 3 }, { current: 2, total: 3 }, { current: 3, total: 3 }, { checking: true }]);
  const files = await extract(archive);
  assert.equal(files.size, 5);
  assert.deepEqual(await checkStoredHeaders(archive), [...files.keys()].sort());
  const index = await files.get('index.json').text();
  for (const value of [owner, 'private-id', 'physical-', 'first-owned', 'other-team', 'second-owned', 'untitled-id', api.manifest.headDigest]) {
    assert.ok(!index.includes(value));
  }
  const backup = JSON.parse(index);
  assert.deepEqual(backup.account, account);
  assert.deepEqual(backup.sharedWithYou, [{ title: 'Research notes', role: 'editor' }]);
  assert.equal(backup.projects[2].source, 'unavailable');
  assert.notEqual(backup.projects[0].saved, backup.projects[1].saved);
  for (const record of backup.projects.slice(0, 2)) {
    assert.equal(record.revision, 4);
    assert.equal(record.history[0].revision, 2);
    assert.equal(record.history[0].path, record.saved);
    for (const [path, revision, text] of [[record.saved, 2, 'Restored paper'], [record.history[1].path, 1, 'Original paper']]) {
      const nested = files.get(path);
      assert.equal(await (await extract(nested)).get('main.tex').text(), text);
      const reopened = await openProjectArchive(new File([nested], 'project.zip'));
      assert.deepEqual(reopened.files['tables/observations.xlsx'], Uint8Array.of(80, 75, 3, 4, revision));
      assert.deepEqual(reopened.files['notes/run.fls'], Uint8Array.of(revision, 0, 13, 10));
    }
  }
});

test('backup paginates a signed catalogue and rejects an unconfirmed final page', async () => {
  const api = fixture();
  api.projects.splice(0, api.projects.length, ...Array.from({ length: 103 }, (_, i) => project('viewer-' + (100 + i), 'viewer')));
  const plan = await readAccountBackupPlan(owner, api);
  assert.equal(plan.shared.length, 103);
  assert.equal(api.calls.at(-1), base + '?after=viewer-199');
  const { archive } = await prepareAccountBackup(owner, plan, api);
  assert.equal((await extract(archive)).size, 1);
  await assert.rejects(readAccountBackupPlan(owner, { request: (url, init) => url.startsWith(base + '?')
    ? Response.json({ projects: [], hasMore: false }) : api.request(url, init) }));
});

test('unavailable history is explicit while an unavailable working copy check prevents download', async () => {
  const api = fixture();
  api.manifest.retainedDownloads = false;
  const plan = await readAccountBackupPlan(owner, api);
  const { archive, incompleteHistory } = await prepareAccountBackup(owner, plan, { ...api, history: true });
  assert.ok(incompleteHistory);
  const index = JSON.parse(await (await extract(archive)).get('index.json').text());
  assert.equal(index.projects[0].history, 'unavailable');
  assert.ok(!api.calls.some(url => /reviews|snapshots|exportDraft=1/u.test(url)));
  await assert.rejects(prepareAccountBackup(owner, plan, { request: (url, init) => url.includes('exportDraft')
    ? Response.json({ error: 'snapshot-unavailable' }, { status: 503 }) : api.request(url, init) }));
});

test('backup declines an altered draft, same-revision replacement, stale catalogue or a different account', async () => {
  for (const change of ['draft', 'head', 'membership', 'profile']) {
    const api = fixture();
    const plan = await readAccountBackupPlan(owner, api);
    let finalize = false;
    await assert.rejects(prepareAccountBackup(owner, plan, {
      onProgress({ checking }) {
        if (!checking) return;
        finalize = true;
        if (change === 'draft') api.manifest.draftDigest = 'a'.repeat(64);
        if (change === 'head') api.manifest.snapshotId = 'other-head';
        if (change === 'membership') api.projects[0].role = 'editor';
      },
      request: (url, init) => finalize && change === 'profile' && url === profile
        ? Response.json({ signedIn: true, checkpointOwner: 'X'.repeat(43), account }) : api.request(url, init),
    }), { code: 'backup-changed' });
    assert.ok(finalize);
  }
});

test('cancel stops the next project and a lost owner role blocks reading even the first snapshot', async () => {
  const api = fixture();
  const plan = await readAccountBackupPlan(owner, api);
  const controller = new AbortController();
  await assert.rejects(prepareAccountBackup(owner, plan, { ...api, signal: controller.signal, onProgress: () => controller.abort() }),
    { name: 'AbortError' });
  api.projects[0].role = 'editor';
  await assert.rejects(prepareAccountBackup(owner, plan, api), { code: 'backup-changed' });
  assert.ok(!api.calls.some(url => url.includes('/snapshot') || url.includes('exportDraft')));
});

test('an interrupted download distinguishes a concurrent edit from a temporary network failure', async () => {
  const api = fixture();
  const plan = await readAccountBackupPlan(owner, api);
  await assert.rejects(prepareAccountBackup(owner, plan, { request: (url, init) => {
    if (!url.endsWith('/snapshot')) return api.request(url, init);
    api.manifest.draftDigest = 'a'.repeat(64);
    return new Response(null, { status: 503 });
  } }), { code: 'backup-changed' });
});

test('restoring the same physical head cannot hide a logical revision change during history export', async () => {
  for (const phase of ['initial', 'nested', 'final']) {
    const api = fixture();
    const plan = await readAccountBackupPlan(owner, api);
    let checking = false;
    let observed = false;
    await assert.rejects(prepareAccountBackup(owner, plan, {
      history: true, onProgress: progress => { checking ||= Boolean(progress.checking); },
      async request(url, init) {
        const response = api.request(url, init);
        if (!url.includes('/first-owned/snapshots')) return response;
        const current = url.endsWith('/snapshots?before=2') ? 'nested' : url.endsWith('/snapshots') && (checking ? 'final' : 'initial');
        if (phase !== current) return response;
        observed = true;
        return Response.json({ ...await response.json(), headRevision: 5 });
      },
    }), { code: 'saved-version-unavailable' });
    assert.ok(observed);
    if (phase === 'initial') assert.ok(!api.calls.some(url => url.endsWith('/snapshot')));
  }
});

test('a retained snapshot cannot be reused for another revision on a later page', async () => {
  const api = fixture();
  api.projects[0].revision = api.manifest.revision = 27;
  const plan = await readAccountBackupPlan(owner, api);
  const projectId = api.projects[0].id;
  const root = base + '/' + projectId;
  const row = { committedAt, sha256: api.manifest.headDigest, byteLength: 80 };
  const versions = Array.from({ length: 25 }, (_, i) => ({ ...row, revision: 27 - i, isHead: i === 0,
    snapshotId: i === 0 ? api.manifest.snapshotId : 'saved-' + i }));
  let continuation = false;
  await assert.rejects(prepareAccountBackup(owner, plan, { history: true, request(url, init) {
    if (url === root + '?exportDraft=manifest') return Response.json({ projectId, ...api.manifest });
    if (url === root + '/snapshots') return Response.json({ projectId, headRevision: 27, versions, nextBefore: 3 });
    if (url === root + '/snapshots?before=3') {
      continuation = true;
      return Response.json({ projectId, headRevision: 27, versions: [{ ...versions[1], revision: 1 }], nextBefore: null });
    }
    return api.request(url, init);
  } }), { code: 'backup-changed' });
  assert.ok(continuation);
  assert.ok(!api.calls.some(url => url.endsWith('/snapshot')));
});

test('discussion export checks for a newer project revision or an intervening reply', async () => {
  for (const change of ['none', 'reply', 'future']) {
    const api = fixture();
    const plan = await readAccountBackupPlan(owner, api);
    const actor = { id: 'A'.repeat(43), displayName: 'Alex', role: 'owner' };
    const entry = { threadId: 1, committedAt, actor, revision: change === 'future' ? 5 : 4 };
    const events = [{ ...entry, id: 1, type: 'thread', aiAccess: false, body: 'Check this passage.',
      anchor: { path: 'main.tex', from: 0, to: 8, quote: 'Restored', sourceId: '42:1', start: { item: { client: 42, clock: 1 } }, end: {} } }];
    const result = prepareAccountBackup(owner, plan, {
      reviews: true, onProgress({ checking }) {
        if (checking && change === 'reply') events.push({ ...entry, id: 2, type: 'reply', body: 'Confirmed.' });
      },
      request: (url, init) => url.endsWith('/review?after=0')
        ? Response.json({ events, hasMore: false, aiAccessSupported: true, viewerMemberId: actor.id }) : api.request(url, init),
    });
    if (change === 'none') {
      const files = await extract((await result).archive);
      const index = JSON.parse(await files.get('index.json').text());
      const { threads } = JSON.parse(await files.get(index.projects[0].reviews).text());
      assert.equal(threads[0].body, events[0].body);
      assert.deepEqual(threads[0].replies, []);
    } else await assert.rejects(result, { code: 'backup-changed' });
    if (change === 'future') assert.ok(!api.calls.some(url => url.endsWith('/snapshot')));
  }
});

test('private backups keep project inputs with system-like names and the rebuild preference without a current BBL', async () => {
  const main = '__MACOSX/research.tex';
  const project = { title: 'Collected data', main, engine: 'pdflatex', regenerateBibliography: true,
    folders: ['__MACOSX/empty'], files: { [main]: 'Manuscript', 'references.bib': '% Bibliography',
      'tables/.DS_Store': Uint8Array.of(9, 4), 'notes/run.fls': Uint8Array.of(1, 2), 'notes/run.log': Uint8Array.of(3, 4) } };
  for (const archive of [await exportProject(project, null, null, { backup: true }), await exportLocalDraft(project, [])]) {
    const reopened = await openProjectArchive(new File([archive], 'saved.zip'));
    assert.equal(reopened.main, main);
    assert.equal(reopened.regenerateBibliography, true);
    assert.deepEqual(reopened.folders, project.folders);
    assert.deepEqual({ ...reopened.files }, project.files);
  }
  const ordinary = await exportProject({ ...project, main: 'main.tex', files: { ...project.files, 'main.tex': 'Normal input' } });
  const imported = await openProjectArchive(new File([ordinary], 'source.zip'));
  assert.equal(imported.main, 'main.tex');
  assert.ok(!Object.hasOwn(imported.files, main));
  assert.ok(!Object.hasOwn(imported.files, 'tables/.DS_Store'));
});

test('private source ZIP preserves the saved bibliography choice across engines even without generated files', async () => {
  for (const engine of ['pdflatex', 'xelatex', 'lualatex']) {
    const project = { main: 'paper.tex', engine, regenerateBibliography: true, files: { 'paper.tex': 'Study' } };
    const archive = await exportProject(project, null, null, { backup: true });
    const reopened = await openProjectArchive(new File([archive], 'paper.zip'));
    assert.equal(reopened.engine, engine);
    assert.equal(reopened.regenerateBibliography, true);
  }
});

test('backup accepts nullable fields and rejects invalid profiles before listing projects', async () => {
  const api = fixture();
  const load = data => readAccountBackupPlan(owner, { request: (url, init) => url === profile
    ? Response.json({ signedIn: true, checkpointOwner: owner, account, ...data }) : api.request(url, init) });
  for (const invalid of [{ signedIn: 'false' }, { account: {} }, { account: { ...account, displayName: { note: 'private' } } },
    { account: { ...account, verifiedEmail: ['other'] } }, { account: { ...account, displayName: 'x'.repeat(121) } }]) {
    await assert.rejects(load(invalid), { code: 'backup-changed' });
  }
  assert.deepEqual(api.calls, []);
  const blank = { displayName: null, verifiedEmail: null };
  assert.deepEqual((await load({ account: blank })).account, blank);
});

test('the ZIP index includes only validated timeline labels', async () => {
  const api = fixture();
  const plan = await readAccountBackupPlan(owner, api);
  for (const labelsAvailable of [undefined, false, true]) {
    const { archive } = await prepareAccountBackup(owner, plan, { history: true, async request(url, init) {
      const response = api.request(url, init);
      if (!url.endsWith('/snapshots')) return response;
      const page = await response.json();
      if (labelsAvailable !== undefined) Object.assign(page, { timelineVersion: 1, labelsAvailable });
      for (const version of page.versions) Object.assign(version, {
        savedBy: { id: 'guest', kind: 'guest' }, labelVersion: 1, label: labelsAvailable ? 'First draft' : { extra: 'private' },
      });
      return Response.json(page);
    } });
    const index = JSON.parse(await (await extract(archive)).get('index.json').text());
    for (const version of index.projects[0].history) assert.equal(version.label, labelsAvailable ? 'First draft' : undefined);
  }
});

test('an account ZIP reads private files only from the same owned snapshot and cancels an interrupted stream', async () => {
  const path = 'images/plot.png';
  const bytes = Uint8Array.of(1, 2, 3, 4);
  const ref = { kind: 'private-asset-v1', assetId: 'plot', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  for (const mode of ['complete', 'cancel', 'other-head', 'editor']) {
    const api = fixture({ [path]: ref });
    api.projects.splice(1);
    const plan = await readAccountBackupPlan(owner, api);
    const controller = new AbortController();
    let fetched = false;
    let cancelled = false;
    const result = prepareAccountBackup(owner, plan, {
      signal: controller.signal, onProgress({ attachment }) {
        if (mode === 'cancel' && attachment?.value === 2) controller.abort();
      },
      request(url, init) {
        if (url === base + '/first-owned') return Response.json({
          id: 'first-owned', privateAssets: true, role: mode === 'editor' ? 'editor' : 'owner',
          revision: 4, snapshotId: mode === 'other-head' ? 'other' : api.manifest.snapshotId,
        });
        if (!url.includes('/assets/plot/versions/')) return api.request(url, init);
        fetched = true;
        const body = new ReadableStream({
          start(stream) {
            stream.enqueue(bytes.slice(0, 2));
            stream.enqueue(bytes.slice(2));
            stream.close();
          },
          cancel() { cancelled = true; },
        });
        return new Response(body, { headers: { 'Content-Length': String(bytes.length) } });
      },
    });
    if (mode === 'complete') {
      const files = await extract((await result).archive);
      const index = JSON.parse(await files.get('index.json').text());
      const savedFiles = await extract(files.get(index.projects[0].saved));
      assert.deepEqual(new Uint8Array(await savedFiles.get(path).arrayBuffer()), bytes);
    } else if (mode === 'cancel') {
      await assert.rejects(result, { name: 'AbortError' });
      assert.ok(cancelled);
    } else {
      await assert.rejects(result, { code: 'backup-changed' });
      assert.equal(fetched, false);
    }
  }
});
