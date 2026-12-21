import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as Y from 'yjs';
import { openGrantedManuscriptFile, projectManuscriptFileIdentity } from '../../scripts/latex-account-mcp-file-context.mjs';
import { latexQuotaFootprint } from '../../scripts/latex-account-quota-footprint.mjs';
import { openLatexCloudStore, validateRoomSnapshot } from '../../scripts/latex-cloud-store.mjs';
import { validateAccountDocument } from '../../src/latex/accountSave.js';
import { exportProject, openProjectArchive } from '../../src/latex/archive.js';
import { addFiles, applySourceEdit, exportReviews, projectMaps, putProject, resolveCloudReviewAnchor,
  snapshot, sourceUndoManager } from '../../src/latex/project.js';
import { applyProjectTreePlan, planProjectTreeOperation } from '../../src/latex/projectTreeOperations.js';
import { holdSavedReviewSelection } from '../../src/latex/reviewSelection.js';
import { captureRoomDeparture } from '../../src/latex/roomDeparture.js';
import { coldDeletedSources, inspectRoomSources } from '../../src/latex/roomSourceConflict.js';
import { savedContentDigest } from '../../src/latex/savedContentDigest.js';

const title = 'Survey notes';
const main = 'field/report.tex';
const moved = 'archive/field/report.tex';
const quote = 'Three samples.';
const text = '% Wetlands 🌾\r\n' + quote + '\r\n';
const bytes = doc => Y.encodeStateAsUpdate(doc);
const hash = value => createHash('sha256').update(value).digest('hex');

function replica(t, payload) {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  if (payload) Y.applyUpdate(doc, payload);
  return doc;
}

function tree(doc, kind, path, destination, type = 'file') {
  const before = snapshot(doc);
  const plan = planProjectTreeOperation(before, { kind, entry: { kind: type, path }, destination });
  applyProjectTreePlan(doc, before, plan);
}

function lateTyping(t, source, prefix) {
  const writer = replica(t, bytes(source));
  const vector = Y.encodeStateVector(writer);
  projectMaps(writer).files.get(main).insert(0, prefix);
  return Y.encodeStateAsUpdate(writer, vector);
}

test('a moved main keeps late typing, reviews and public paths through a covered save, cold open and review ZIP', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'tree-continuity-'));
  const database = join(directory, 'accounts.sqlite');
  let store = openLatexCloudStore(database);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const owner = { accountId: 'field-author' };
  const checkpointOwner = 'a'.repeat(43);
  const initial = replica(t);
  const image = Uint8Array.of(137, 80, 78, 71);
  putProject(initial, { title, main, engine: 'lualatex', folders: ['archive', 'field/empty'],
    files: { [main]: text, 'field/plot.png': image, 'other.tex': 'Other' },
    comments: [{ path: main, line: 2, author: 'River', body: 'Double-check the count.', replies: [] }] });
  const prior = bytes(initial);
  const { projectId } = store.createProject({ operationId: 'seed', checkpointOwner, input: { title }, source: prior }, () => owner);
  const save = (doc, revision) => store.commitSnapshot(owner, { projectId, operationId: 'save-' + revision,
    expectedRevision: revision, payload: bytes(doc), format: 'yjs-v1', requireHeadCoverage: true });
  const delayed = lateTyping(t, initial, '% peer\r\n');
  tree(initial, 'move', 'field', 'archive', 'folder');
  const validation = validateRoomSnapshot(bytes(initial), () => prior, { measureSource: true });
  assert.equal(validation.replacesHistory, false);
  const movedReceipt = save(initial, 1);
  store.close();
  store = openLatexCloudStore(database);
  const reopened = replica(t, store.readHead(owner, { projectId }).snapshot.payload);
  const expected = { [moved]: text, 'archive/field/plot.png': image, 'other.tex': 'Other' };
  assert.deepEqual(validateAccountDocument(reopened).files, expected);
  assert.equal(snapshot(reopened).main, moved);
  assert.equal(latexQuotaFootprint(reopened).logicalDigest, validation.sourceUsage.logicalDigest);
  const digest = savedContentDigest(reopened, hash);
  assert.match(digest, /^[a-f0-9]{64}$/u);
  assert.equal(savedContentDigest(initial, hash), digest);

  const saved = { doc: reopened, projectId, checkpointOwner, revision: 2 };
  const from = text.indexOf(quote);
  const selection = holdSavedReviewSelection({ path: moved, source: text, from, to: from + quote.length }, saved);
  assert.ok(selection);
  const { event } = store.commitReviewAction(owner, projectId, 'review', {
    type: 'thread', body: 'Confirm this number.', ...selection.confirmed(saved),
  }, 'River');
  selection.close();
  Y.applyUpdate(reopened, delayed);
  assert.equal(snapshot(reopened).files[moved], '% peer\r\n' + text);
  assert.equal(resolveCloudReviewAnchor(reopened, event.anchor).from, from + '% peer\r\n'.length);
  assert.notEqual(savedContentDigest(reopened, hash), digest);
  assert.equal(save(reopened, 2).headRevision, 3);
  assert.deepEqual(snapshot(replica(t, store.readSnapshot(owner, movedReceipt).payload)).files, expected);

  const current = replica(t, store.readHead(owner, { projectId }).snapshot.payload);
  const zip = await exportProject(snapshot(current), exportReviews(current));
  const imported = await openProjectArchive(new File([zip], 'study.zip'));
  assert.equal(imported.main, moved);
  // ZIP import normalizes CRLF, while the saved room and history retain it.
  const normalized = '% peer\n' + text.replaceAll('\r\n', '\n');
  assert.deepEqual({ ...imported.files }, { ...expected, [moved]: normalized });
  assert.ok(imported.folders.includes('archive/field/empty'));
  const copy = replica(t);
  putProject(copy, imported);
  const [comment] = exportReviews(copy);
  assert.deepEqual([comment.path, comment.line, comment.sourceUnavailable], [moved, 3, undefined]);
  projectMaps(copy).files.get(moved).insert(0, '% copy\n');
  assert.equal(snapshot(copy).files[moved], '% copy\n' + normalized);
  assert.equal(snapshot(current).files[moved], '% peer\r\n' + text);
});

test('reusing a former path twice cannot redirect a late edit or a previously granted file selection', t => {
  const doc = replica(t);
  // An older room stores its text directly under the original path.
  doc.getMap('settings').set('title', title);
  doc.getMap('settings').set('main', main);
  doc.getMap('files').set(main, new Y.Text(text));
  const first = { path: main, identity: projectManuscriptFileIdentity(doc, main) };
  const a = lateTyping(t, doc, 'A ');
  tree(doc, 'rename', main, moved);
  addFiles(doc, { [main]: text });
  const second = { path: main, identity: projectManuscriptFileIdentity(doc, main) };
  const b = lateTyping(t, doc, 'B ');
  tree(doc, 'rename', main, 'notes.tex');
  addFiles(doc, { [main]: text });
  const reopened = replica(t, bytes(doc));
  Y.applyUpdate(reopened, b);
  Y.applyUpdate(reopened, a);
  assert.deepEqual(validateAccountDocument(reopened).files, { [moved]: 'A ' + text, 'notes.tex': 'B ' + text, [main]: text });
  assert.equal(projectManuscriptFileIdentity(reopened, moved), first.identity);
  assert.equal(projectManuscriptFileIdentity(reopened, 'notes.tex'), second.identity);
  assert.equal(openGrantedManuscriptFile(reopened, first), null);
  assert.equal(openGrantedManuscriptFile(reopened, second), null);
  tree(reopened, 'delete', 'notes.tex');
  tree(reopened, 'rename', main, 'notes.tex');
  assert.deepEqual(snapshot(replica(t, bytes(reopened))).files, { [moved]: 'A ' + text, 'notes.tex': text });
});

test('source undo after a move applies only to the original text, leaving the new file and main selection intact', t => {
  const doc = replica(t);
  putProject(doc, { title, main, files: { [main]: text } });
  const manager = sourceUndoManager(projectMaps(doc).files.get(main));
  t.after(() => manager.destroy());
  applySourceEdit(doc, main, text, [{ from: 0, to: 0, insert: 'prefix ' }]);
  manager.stopCapturing();
  tree(doc, 'rename', main, moved);
  addFiles(doc, { [main]: 'Replacement' });
  manager.undo();
  const project = validateAccountDocument(doc);
  assert.equal(project.main, moved);
  assert.deepEqual(project.files, { [moved]: text, [main]: 'Replacement' });
  manager.redo();
  assert.deepEqual(snapshot(doc).files, { [moved]: 'prefix ' + text, [main]: 'Replacement' });
});

test('a concurrent move or creation at the main destination cannot change which document compiles', t => {
  for (const incoming of ['move', 'create', 'case variant']) {
    const left = replica(t);
    putProject(left, { title, main: 'z.tex', files: { 'z.tex': 'Main', 'b.tex': 'Body' } });
    const right = replica(t, bytes(left));
    const identity = projectManuscriptFileIdentity(left, 'z.tex');
    tree(left, 'rename', 'z.tex', 'merged.tex');
    if (incoming === 'create') addFiles(right, { 'merged.tex': 'New text' });
    else tree(right, 'rename', 'b.tex', incoming === 'move' ? 'merged.tex' : 'Merged.tex');
    const remote = bytes(right);
    Y.applyUpdate(right, bytes(left));
    Y.applyUpdate(left, remote);
    const expected = incoming === 'create' ? ['Body', 'Main', 'New text'] : ['Body', 'Main'];
    for (const doc of [left, right, replica(t, bytes(left))]) {
      const project = validateAccountDocument(doc);
      assert.deepEqual(Object.values(project.files).sort(), expected);
      assert.equal(project.files[project.main], 'Main', incoming);
      assert.equal(projectManuscriptFileIdentity(doc, project.main), identity);
      assert.deepEqual(project, snapshot(left));
    }
    // Moving the winner again must not rename the displaced document.
    const unaffected = { ...snapshot(left).files };
    delete unaffected['merged.tex'];
    tree(left, 'rename', 'merged.tex', 'final.tex');
    const reopened = validateAccountDocument(replica(t, bytes(left)));
    assert.equal(reopened.main, 'final.tex');
    assert.deepEqual(reopened.files, { ...unaffected, 'final.tex': 'Main' });
  }
});

test('offline deletion conflicts identify the edited file by its visible path after a move and reuse', t => {
  const before = replica(t);
  putProject(before, { title, main, files: { [main]: text, 'notes.tex': 'Old notes' } });
  tree(before, 'rename', 'notes.tex', 'data.tex');
  addFiles(before, { 'notes.tex': 'New notes' });
  for (const path of ['data.tex', 'notes.tex']) {
    const local = replica(t, bytes(before));
    const room = replica(t, bytes(before));
    const baseline = captureRoomDeparture(local);
    projectMaps(local).files.get(path).insert(0, 'Edited ');
    tree(room, 'delete', path);
    const edited = 'Edited ' + snapshot(before).files[path];
    const conflict = { path, local: edited, room: undefined };
    assert.deepEqual(inspectRoomSources(local, room, before, baseline), [conflict]);
    assert.deepEqual(inspectRoomSources(room, local, before, baseline), [{ path, local: undefined, room: edited }]);
    const update = Y.encodeStateAsUpdate(room, Y.encodeStateVector(local));
    assert.deepEqual(coldDeletedSources(local, replica(t), Y.snapshot(room).sv, update, baseline), [conflict]);
  }
});

test('project paths remain portable across editors, saved files and downloads without renaming Unicode', async () => {
  const { projectPath, validateFiles } = await import('../../src/latex/project.js');
  const names = ['main.tex', 'auxiliary/conclusion.tex', '日本語/紹介.tex', 'نتائج/تقرير.tex', 'a+b/part 1.bib', 'résumé/é.tex'];
  for (const path of names) assert.equal(projectPath(path), path);
  for (const path of ['.git/config', '.GIT', 'CON.tex', 'nul/photo.png', 'aux.tex', 'PRN .bib', 'com1.aux',
    'lpt1/b.tex', 'LPT².bib', 'a\u2068b.tex', 'n\u202Egnp.tex', 'a\u0085b.tex', 'a?', 'a*', 'x<y>', '|',
    'folder /inner.tex', 'folder./inner.tex', 'draft.', 'draft.tex ', '"hi".doc', 'hi\ud800.tex']) {
    assert.throws(() => projectPath(path), /relative project path/);
    assert.throws(() => validateFiles({ [path]: '' }), /relative project path/);
    assert.throws(() => validateFiles({}, [path]), /relative project path/);
  }
  assert.throws(() => validateFiles({ 'Main.tex': '', 'main.tex': '' }), /unique name/);
});

test('a legacy draft can rename old device and directional names one at a time without dropping text', async t => {
  const { projectPathLabel } = await import('../../src/latex/projectPaths.js');
  const doc = replica(t);
  putProject(doc, { title, main, files: { [main]: text } });
  const { files, settings } = projectMaps(doc);
  const former = 'CON.tex';
  const second = 'summary\u202Ecod.tex';
  files.moveText(files.get(main), former, true);
  settings.set('main', former);
  files.set(second, new Y.Text('second'));
  assert.equal(projectPathLabel(second), 'summary[U+202E]cod.tex');
  assert.equal(snapshot(doc).files[former], text);
  assert.throws(() => tree(doc, 'rename', former, 'aux.tex'), { code: 'project-path-portable' });
  tree(doc, 'rename', former, 'final.tex');
  tree(doc, 'rename', second, 'summary.tex');
  const current = snapshot(doc);
  assert.equal(current.main, 'final.tex');
  assert.deepEqual(current.files, { 'final.tex': text, 'summary.tex': 'second' });
  assert.deepEqual(snapshot(replica(t, bytes(doc))), current);
});
