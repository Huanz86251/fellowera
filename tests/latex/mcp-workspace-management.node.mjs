import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as Y from 'yjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { readAccountMcpFileVisibility } from '../../src/latex/accountMcpFileVisibility.js';
import { isMcpWorkspaceTextVisibilityPath, mcpWorkspaceTextVisibilityAccept } from '../../src/latex/mcpWorkspaceTextVisibility.js';
import { exportReviews, projectMaps, putProject, snapshot } from '../../src/latex/project.js';

const account = { accountId: 'manuscript-editor' };
const root = '\\documentclass{article}\r\n\\begin{document}\r\nField note.\r\n\\end{document}\r\n';
const classes = '\\ProvidesClass{station}\r\n\\LoadClass{article}\r\n';
const notes = 'This protocol has one private note.\n';
const data = 'station,measurement\r\n' + '🧪 estuary,9.2\r\n'.repeat(190);
const image = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/nLkAAAAASUVORK5CYII=', 'base64'));
const sha256 = value => createHash('sha256').update(value).digest('hex');

function fixture(t, { maxAutoSaves = 10, savedFolders = [] } = {}) {
  const store = openLatexCloudStore(':memory:', { mcpPersonalResource: 'https://project-files.fixture.invalid/mcp', maxAutoSaves });
  const room = new Y.Doc();
  t.after(() => {
    room.destroy();
    store.close();
  });
  putProject(room, { title: 'Field notebook', main: 'root.tex', engine: 'pdflatex',
    files: { 'root.tex': root, 'appendix/chapter.tex': 'Appendix.\n', 'classes/station.cls': classes, 'data/measurements.csv': data,
      'image.png': image, 'notes.txt': notes }, folders: ['empty', 'unused'],
    comments: [{ path: 'root.tex', line: 3, author: 'Collaborator', body: 'Check the field note.' }] });
  // Older saved drafts can contain folders that are no longer valid destinations.
  for (const path of savedFolders) room.getMap('folders').set(path, true);
  const { projectId } = store.createProject({ operationId: 'seed', checkpointOwner: 'c'.repeat(43),
    input: { title: 'Field notebook' }, source: Y.encodeStateAsUpdate(room) }, () => account);
  const personal = store.mcpPersonalTokens.create(account, { name: 'Research fixture', projectIds: [projectId],
    permissions: ['source', 'project:write'], days: 7 });
  function authorized(use, write = false) {
    return store.mcpPersonalTokens.authenticate(personal.token, scope => {
      const context = store.mcpProjectContext(scope, projectId, 'project:write');
      return use(context, { kind: 'personal', grantId: scope.grantId, name: scope.name });
    }, write);
  }
  const head = () => store.readHead(account, { projectId });
  const read = options => authorized(context => store.readMcpWorkspaceFile(context, options));
  const list = options => authorized(context => store.listMcpWorkspaceFiles(context, options));
  const capture = () => Y.encodeStateAsUpdate(room);
  const edit = (operationId, expectedRevision, operations, captureRoom = capture) => authorized((context, actor) =>
    store.applyMcpProjectFileEdits(context, { operationId, expectedRevision, operations }, actor, { captureRoom }), 'project:write');
  return { store, room, projectId, authorized, head, read, list, capture, edit };
}

const moveFile = (path, destination, content) => ({ kind: 'moveFile', path, destination, expectedDigest: sha256(content) });
const deleteFile = (path, content) => ({ kind: 'deleteFile', path, expectedDigest: sha256(content) });

test('moves source and assets, preserves local review locations, and saves folder and compiler changes in one revision', t => {
  const f = fixture(t);
  const operations = [moveFile('root.tex', 'chapters/article.tex', root), moveFile('image.png', 'figures/figure.png', image),
    { kind: 'createFolder', path: 'analysis' }, { kind: 'moveFolder', path: 'empty', destination: 'sections/empty' },
    { kind: 'deleteFolder', path: 'unused' }, { kind: 'setSettings', engine: 'xelatex' }];
  const { update, ...committed } = f.edit('organize', 1, operations);
  assert.equal(committed.receipt.headRevision, 2);
  assert.equal(committed.receipt.digest, sha256(f.head().snapshot.payload));
  Y.applyUpdate(f.room, update);
  assert.deepEqual(f.capture(), f.head().snapshot.payload);
  const project = snapshot(f.room);
  assert.equal(project.files['chapters/article.tex'], root);
  assert.equal(Object.hasOwn(project.files, 'root.tex'), false);
  assert.deepEqual(project.files['figures/figure.png'], image);
  assert.deepEqual(project.folders, ['analysis', 'sections/empty']);
  assert.equal(project.main, 'chapters/article.tex');
  assert.equal(project.engine, 'xelatex');
  assert.deepEqual(exportReviews(f.room).map(({ path, line, body }) => ({ path, line, body })), [
    { path: 'chapters/article.tex', line: 3, body: 'Check the field note.' },
  ]);
  assert.deepEqual(committed.changes.find(change => change.kind === 'settings'),
    { kind: 'settings', status: 'updated', main: 'chapters/article.tex', engine: 'xelatex' });
  assert.deepEqual(committed.changes.find(change => change.path === 'figures/figure.png'),
    { path: 'figures/figure.png', status: 'moved', from: 'image.png', kind: 'binary', byteLength: image.length, sha256: sha256(image) });
  assert.deepEqual(f.edit('organize', 1, operations, () => assert.fail('A replay does not inspect a live draft')),
    { ...committed, replayed: true });
  assert.throws(() => f.edit('organize', 1, [{ kind: 'setSettings', engine: 'lualatex' }]), { code: 'operation-conflict' });

  assert.deepEqual(Object.keys(f.list()).sort(), ['files', 'nextAfter', 'projectId', 'revision']);
  const page = f.list({ includeFolders: true, limit: 1 });
  assert.deepEqual(page.folders, ['analysis']);
  assert.equal(page.nextAfter, 'analysis');
  assert.deepEqual(page.settings, { engine: 'xelatex', main: 'chapters/article.tex' });
  assert.equal(f.list({ includeFolders: true, expectedRevision: 2, after: page.nextAfter, limit: 1 }).files[0].path, 'appendix/chapter.tex');
});

test('guards deletion and settings against the exact saved source, live changes and the save limit', t => {
  const f = fixture(t, { maxAutoSaves: 2 });
  assert.throws(() => f.edit('delete-main', 1, [deleteFile('root.tex', root)]), { code: 'project-file-edit-settings' });
  assert.throws(() => f.edit('dirty-digest', 1, [deleteFile('notes.txt', 'Outdated content')]), { code: 'project-file-edit-target' });
  assert.throws(() => f.edit('collision', 1, [moveFile('root.tex', 'appendix/chapter.tex', root)]), { code: 'project-file-edit-target' });
  assert.throws(() => f.edit('bad-main', 1, [{ kind: 'setSettings', main: 'notes.txt' }]), { code: 'project-file-edit-settings' });
  assert.throws(() => f.edit('bad-engine', 1, [{ kind: 'setSettings', engine: 'chapter' }]), { code: 'project-file-edit-input' });
  assert.throws(() => f.edit('not-empty', 1, [{ kind: 'createFolder', path: 'empty/child' }, { kind: 'deleteFolder', path: 'empty' }]),
    { code: 'project-file-edit-folder-not-empty' });
  assert.equal(f.head().revision, 1);
  assert.equal(f.list({ includeFolders: true }).folders.includes('empty/child'), false);
  const operations = [{ kind: 'putFile', path: 'new-main.tex', expectedDigest: null, text: root }, deleteFile('root.tex', root),
    { kind: 'setSettings', main: 'new-main.tex', engine: 'lualatex' }];
  const dirty = new Y.Doc();
  t.after(() => dirty.destroy());
  Y.applyUpdate(dirty, f.capture());
  projectMaps(dirty).files.get('root.tex').delete(0, 1);
  assert.throws(() => f.edit('replace-main', 1, operations, () => Y.encodeStateAsUpdate(dirty)), { code: 'project-file-edit-working-draft' });
  const result = f.edit('replace-main', 1, operations);
  Y.applyUpdate(f.room, result.update);
  assert.equal(result.receipt.headRevision, 2);
  assert.deepEqual(f.list({ includeFolders: true }).settings, { main: 'new-main.tex', engine: 'lualatex' });
  assert.equal(f.list().files.some(file => file.path === 'root.tex'), false);
  assert.throws(() => f.edit('remove-image', 1, [deleteFile('image.png', image)]), { code: 'revision-conflict', currentRevision: 2 });
  assert.throws(() => f.edit('remove-image', 2, [deleteFile('image.png', image)]), { code: 'daily-limit' });
  assert.equal(f.list().files.some(file => file.path === 'image.png'), true);
});

test('reads exact bounded companion text and applies individually revocable workspace visibility', t => {
  const f = fixture(t);
  const csvPath = 'data/measurements.csv';
  const classPath = 'classes/station.cls';
  const selection = { path: csvPath, expectedRevision: 1 };
  const pages = [f.read(selection)];
  while (pages.at(-1).nextOffset !== null) pages.push(f.read({ ...selection, offset: pages.at(-1).nextOffset }));
  assert.ok(pages.length > 1);
  assert.ok(pages.every(page => page.text.length <= 2048 && page.text.isWellFormed() && page.sha256 === sha256(data)));
  assert.equal(pages.map(page => page.text).join(''), data);
  assert.equal(f.read({ path: classPath, expectedRevision: 1, fromLine: 2 }).text, '\\LoadClass{article}\r\n');
  assert.throws(() => f.read({ ...selection, offset: data.indexOf('\n') }), { code: 'manuscript-range-unavailable' });
  assert.throws(() => f.read({ ...selection, expectedRevision: 2 }), { code: 'revision-conflict', currentRevision: 1 });
  assert.throws(() => f.read({ path: 'image.png', expectedRevision: 1 }), { code: 'workspace-file-unavailable' });

  const classVisibility = (visible, epoch) => f.store.writeProjectFileVisibility(account, f.projectId,
    { path: classPath, visible, revision: 1, epoch });
  const hidden = classVisibility(false, 0);
  assert.equal(hidden.files.find(file => file.path === classPath).visible, false);
  assert.throws(() => f.read({ path: classPath, expectedRevision: 1 }), { code: 'workspace-file-unavailable' });
  assert.throws(() => f.edit('hidden-move', 1, [moveFile(classPath, 'station.cls', classes)]), { code: 'project-file-edit-target' });
  assert.deepEqual(f.list({ includeFolders: true }).folders, []);
  assert.equal(f.list().files.every(file => file.path !== classPath), true);
  assert.equal(classVisibility(true, hidden.epoch).files.find(file => file.path === classPath).visible, true);
  assert.equal(f.read({ path: classPath, expectedRevision: 1 }).text, classes);
  assert.throws(() => f.authorized(context => f.store.readMcpManuscriptFile(context, { path: classPath, expectedRevision: 1 })),
    { code: 'manuscript-file-unavailable' });
  assert.throws(() => f.read({ path: 'image.png', expectedRevision: 1 }), { code: 'workspace-file-unavailable' });

  const newPath = 'classes/new.cls';
  const { update } = f.edit('new-support', 1, [{ kind: 'putFile', path: newPath, expectedDigest: null, text: classes }]);
  Y.applyUpdate(f.room, update);
  assert.equal(f.store.readProjectFileVisibility(account, f.projectId).files.find(file => file.path === newPath).visible, false);
  assert.throws(() => f.read({ path: newPath, expectedRevision: 2 }), { code: 'workspace-file-unavailable' });
});

test('negotiates companion file visibility with current browser clients and keeps the earlier path profile exact', async () => {
  for (const path of ['journal.cls', 'sources/header.sty', 'table.csv']) assert.equal(isMcpWorkspaceTextVisibilityPath(path), true);
  for (const path of [undefined, 'paper.tex', 'notes.txt', 'a/../bad.csv', 'chart.png']) {
    assert.equal(isMcpWorkspaceTextVisibilityPath(path), false);
  }
  const files = [{ path: 'journal.cls', visible: false }, { path: 'paper.tex', visible: true }];
  const view = await readAccountMcpFileVisibility({ projectId: 'test-project', checkpointOwner: 'c'.repeat(43) }, {
    request(_url, { headers }) {
      assert.ok(headers.Accept.split(', ').includes(mcpWorkspaceTextVisibilityAccept));
      return Promise.resolve(Response.json({ revision: 2, epoch: 1, restricted: true, files }));
    },
  });
  assert.deepEqual(view.files, files);
});

test('keeps every workspace cursor reusable when an older draft contains non-portable folders', t => {
  const f = fixture(t, { savedFolders: ['Archive?', '.strata-review.json', 'Résumé', 'AUX', 'Conferences'] });
  const expected = [...Object.keys(snapshot(f.room).files), 'empty', 'unused', 'Résumé', 'Conferences'].sort();
  for (const limit of [1, 2, 3, 6, 32]) {
    let after;
    for (let start = 0; start < expected.length; start += limit) {
      const page = f.list({ includeFolders: true, limit, expectedRevision: 1, after });
      const chunk = expected.slice(start, start + limit);
      assert.deepEqual([...page.files.map(file => file.path), ...page.folders].sort(), chunk);
      assert.equal(page.nextAfter, start + limit < expected.length ? chunk.at(-1) : null);
      after = page.nextAfter;
    }
  }
  assert.throws(() => f.list({ includeFolders: true, expectedRevision: 1, after: 'AUX' }), { code: 'project-file-input' });
  assert.throws(() => f.list({ includeFolders: true, expectedRevision: 1, after: 'missing' }), { code: 'workspace-files-cursor' });
});
