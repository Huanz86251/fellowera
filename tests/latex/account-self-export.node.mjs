import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';
import * as Y from 'yjs';
import { checkStoredHeaders } from '../stored-zip.mjs';
import { prepareAccountBackup, readAccountBackupPlan } from '../../src/latex/accountBackup.js';
import { accountProjectCatalogAccept } from '../../src/latex/accountEndpoint.js';
import { roomSnapshotMediaType } from '../../src/latex/accountSave.js';
import { exportProject, openProjectArchive } from '../../src/latex/archive.js';
import { putProject } from '../../src/latex/project.js';

const owner = 'M'.repeat(43);
const profile = '/api/latex/auth/session?include=account-profile';
const base = '/api/latex/projects';
const committedAt = '2026-11-12T02:00:00.000Z';
const account = { displayName: 'Alex', verifiedEmail: 'alex@example.test' };
const project = (id, role = 'owner') => ({ id, role, title: 'Research notes', format: 'yjs-v1', revision: 4, committedAt });

function saved(text, revision) {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Research notes', main: 'main.tex', files: {
    'main.tex': text,
    'tables/observations.xlsx': Uint8Array.of(80, 75, 3, 4, revision),
    'notes/run.fls': Uint8Array.of(revision, 0, 13, 10),
  } });
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { bytes, version: { revision, sha256, isHead: revision === 2, committedAt, snapshotId: 'physical-' + revision,
    byteLength: bytes.byteLength } };
}

function fixture() {
  const current = saved('Restored paper', 2);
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
