import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { addFiles, commentLocation, fileByteLimit, projectFileLimit, projectFilePath, projectMaps, putProject, snapshot } from '../src/latex/project.js';
import { applyProjectTreePlan, planProjectTreeOperation } from '../src/latex/projectTreeOperations.js';

const file = (path) => ({ kind: 'file', path });
const folder = (path) => ({ kind: 'folder', path });

test('moves a nested folder with its main document and explicit empty descendants', () => {
  const image = new Uint8Array([1, 2, 3]);
  const files = Object.freeze({ 'paper/main.tex': 'Main', 'paper/figures/plot.png': image, 'paper-notes/review.tex': 'Keep' });
  const folders = Object.freeze(['paper', 'paper/drafts/empty', 'archive']);
  const project = Object.freeze({ files, folders, main: 'paper/main.tex' });

  const result = planProjectTreeOperation(project, { kind: 'move', entry: folder('paper'), destination: 'archive' });
  assert.deepEqual(result, {
    files: { 'archive/paper/main.tex': 'Main', 'archive/paper/figures/plot.png': image, 'paper-notes/review.tex': 'Keep' },
    folders: ['archive', 'archive/paper', 'archive/paper/drafts/empty'], main: 'archive/paper/main.tex',
    moved: [
      { from: 'paper/main.tex', to: 'archive/paper/main.tex' },
      { from: 'paper/figures/plot.png', to: 'archive/paper/figures/plot.png' },
    ],
    removed: [], target: 'archive/paper',
  });
  assert.equal(result.files['archive/paper/figures/plot.png'], image);
  assert.equal(project.main, 'paper/main.tex');
  assert.equal(project.files['paper/main.tex'], 'Main');
  assert.deepEqual(project.folders, ['paper', 'paper/drafts/empty', 'archive']);
});

test('moves one file to the root and treats a drop in its current folder as a no-op', () => {
  const project = { files: { 'parts/chapter.tex': 'Chapter', 'paper.tex': 'Main' }, main: 'paper.tex' };
  const unchanged = planProjectTreeOperation(project, { kind: 'move', entry: file('parts/chapter.tex'), destination: 'parts' });
  assert.deepEqual(unchanged, { files: project.files, folders: [], main: 'paper.tex', moved: [], removed: [], target: 'parts/chapter.tex' });
  assert.notEqual(unchanged.files, project.files);

  const result = planProjectTreeOperation(project, { kind: 'move', entry: file('parts/chapter.tex'), destination: '' });
  assert.deepEqual(result.files, { 'chapter.tex': 'Chapter', 'paper.tex': 'Main' });
  assert.deepEqual(result.folders, ['parts']);
  assert.deepEqual(result.moved, [{ from: 'parts/chapter.tex', to: 'chapter.tex' }]);
  assert.equal(result.main, 'paper.tex');
});

test('renames folders by case and changes a file path using new implicit parents', () => {
  const project = { files: { 'sections/paper.tex': 'Main', 'sections/baseline.tex': 'Other' }, main: 'sections/paper.tex' };
  const renamed = planProjectTreeOperation(project, { kind: 'rename', entry: folder('sections'), destination: 'Sections' });
  assert.deepEqual(renamed.files, { 'Sections/paper.tex': 'Main', 'Sections/baseline.tex': 'Other' });
  assert.equal(renamed.main, 'Sections/paper.tex');
  assert.deepEqual(renamed.folders, []);

  const result = planProjectTreeOperation(renamed, { kind: 'rename', entry: file('Sections/paper.tex'), destination: 'draft/revision/main.TeX' });
  assert.deepEqual(result.files, { 'draft/revision/main.TeX': 'Main', 'Sections/baseline.tex': 'Other' });
  assert.deepEqual(result.moved, [{ from: 'Sections/paper.tex', to: 'draft/revision/main.TeX' }]);
  assert.equal(result.main, 'draft/revision/main.TeX');
});

test('copies a file with a case-insensitively unique name and keeps its extension', () => {
  const project = { files: { 'parts/Notes.TEX': 'Main', 'parts/notes COPY.tex': 'Existing' }, main: 'parts/Notes.TEX' };
  const result = planProjectTreeOperation(project, { kind: 'copy', entry: file('parts/Notes.TEX'), destination: 'parts' });
  assert.deepEqual(result, {
    files: { ...project.files, 'parts/Notes copy 2.TEX': 'Main' },
    folders: [], main: 'parts/Notes.TEX', moved: [], removed: [], target: 'parts/Notes copy 2.TEX',
  });
});

test('copies a folder subtree and gives binary copies independent bytes', () => {
  const bytes = new Uint8Array([24, 77]);
  const project = {
    files: { 'paper.tex': 'Main', 'figures/nested/specimen.jpg': bytes },
    folders: ['figures/empty/more', 'backup'], main: 'paper.tex',
  };
  const result = planProjectTreeOperation(project, { kind: 'copy', entry: folder('figures'), destination: 'backup' });
  const copied = result.files['backup/figures/nested/specimen.jpg'];
  assert.equal(result.target, 'backup/figures');
  assert.deepEqual(result.moved, []);
  assert.deepEqual(result.folders, ['figures/empty/more', 'backup', 'backup/figures/empty/more']);
  assert.deepEqual(copied, bytes);
  copied[0] = 12;
  assert.equal(project.files['figures/nested/specimen.jpg'][0], 24);

  const duplicate = planProjectTreeOperation(project, { kind: 'copy', entry: folder('figures'), destination: '' });
  assert.equal(duplicate.target, 'figures copy');
  assert.deepEqual(duplicate.folders, ['figures/empty/more', 'backup', 'figures copy/empty/more']);
});

test('deletes exact file and directory subtrees and keeps same-prefix siblings', () => {
  const project = {
    files: { 'paper.tex': 'Main', 'notes/chapter.tex': 'One', 'notes/more/chapter.tex': 'Two', 'notes-other/chapter.tex': 'Keep' },
    folders: ['notes/empty', 'notes-other/empty', 'empty'], main: 'paper.tex',
  };
  const one = planProjectTreeOperation(project, { kind: 'delete', entry: file('notes/chapter.tex') });
  assert.deepEqual(one.removed, ['notes/chapter.tex']);
  assert.equal(one.files['notes/more/chapter.tex'], 'Two');
  assert.deepEqual(one.folders, project.folders);

  const result = planProjectTreeOperation(project, { kind: 'delete', entry: folder('notes') });
  assert.deepEqual(result, {
    files: { 'paper.tex': 'Main', 'notes-other/chapter.tex': 'Keep' }, folders: ['notes-other/empty', 'empty'],
    main: 'paper.tex', moved: [], removed: ['notes/chapter.tex', 'notes/more/chapter.tex'], target: null,
  });
  const empty = planProjectTreeOperation(result, { kind: 'delete', entry: folder('empty') });
  assert.deepEqual(empty.folders, ['notes-other/empty']);
  assert.deepEqual(empty.removed, []);
});

test('preserves the deepest old parent when removing or moving its last file or folder', () => {
  const project = { files: { 'paper.tex': 'Main', 'old/material/excerpt.tex': 'Excerpt' }, main: 'paper.tex' };
  const move = planProjectTreeOperation(project, { kind: 'move', entry: folder('old/material'), destination: '' });
  assert.deepEqual(move.files, { 'paper.tex': 'Main', 'material/excerpt.tex': 'Excerpt' });
  assert.deepEqual(move.folders, ['old']);

  const deletedFile = planProjectTreeOperation(project, { kind: 'delete', entry: file('old/material/excerpt.tex') });
  assert.deepEqual(deletedFile.folders, ['old/material']);
  const deletedFolder = planProjectTreeOperation(deletedFile, { kind: 'delete', entry: folder('old/material') });
  assert.deepEqual(deletedFolder.folders, ['old']);
  const deletedParent = planProjectTreeOperation(deletedFolder, { kind: 'delete', entry: folder('old') });
  assert.deepEqual(deletedParent.folders, []);
  assert.deepEqual(deletedParent.files, { 'paper.tex': 'Main' });

  const renamedFile = planProjectTreeOperation(project, { kind: 'rename', entry: file('old/material/excerpt.tex'), destination: 'old/excerpt.tex' });
  assert.deepEqual(renamedFile.folders, ['old/material']);
});

test('protects the main document and rejects missing, self and descendant destinations', () => {
  const project = { files: { 'parts/manuscript.tex': 'Main' }, folders: ['parts/empty'], main: 'parts/manuscript.tex' };
  for (const entry of [file('parts/manuscript.tex'), folder('parts')]) {
    assert.throws(() => planProjectTreeOperation(project, { kind: 'delete', entry }), { code: 'project-tree-main-delete' });
  }
  for (const kind of ['move', 'copy']) {
    for (const destination of ['parts', 'parts/empty']) {
      assert.throws(() => planProjectTreeOperation(project, { kind, entry: folder('parts'), destination }), { code: 'project-tree-descendant' });
    }
    for (const destination of ['missed', 'parts/manuscript.tex']) {
      assert.throws(() => planProjectTreeOperation(project, { kind, entry: folder('parts'), destination }), { code: 'project-tree-missing-destination' });
    }
  }
  assert.throws(() => planProjectTreeOperation(project, { kind: 'rename', entry: folder('parts'), destination: 'Parts/empty/name' }), { code: 'project-tree-descendant' });
  assert.throws(() => planProjectTreeOperation(project, { kind: 'delete', entry: file('parts') }), { code: 'project-tree-missing-entry' });
  assert.throws(() => planProjectTreeOperation(project, { kind: 'move', entry: file('parts/manuscript.tex'), destination: '..' }), /relative project path/);
});

test('rejects name, folder and file-kind collisions without overwrites', () => {
  const project = {
    files: { 'main.tex': 'Main', 'paper/readings.tex': 'Readings', 'archive/READINGS.TEX': 'Backup', 'blocked': new Uint8Array() },
    folders: ['archive/paper', 'READINGS.tex', 'empty'], main: 'main.tex',
  };
  for (const operation of [
    { kind: 'move', entry: file('paper/readings.tex'), destination: 'archive' },
    { kind: 'move', entry: file('paper/readings.tex'), destination: '' },
    { kind: 'move', entry: folder('paper'), destination: 'archive' },
    { kind: 'rename', entry: folder('empty'), destination: 'BLOCKED' },
    { kind: 'rename', entry: file('paper/readings.tex'), destination: 'ARCHIVE/new.tex' },
    { kind: 'rename', entry: file('paper/readings.tex'), destination: 'blocked/new.tex' },
  ]) {
    assert.throws(() => planProjectTreeOperation(project, operation), { code: 'project-tree-collision' });
  }
  assert.throws(() => planProjectTreeOperation(project, { kind: 'rename', entry: file('main.tex'), destination: 'main.txt' }), { code: 'project-tree-file-type' });
  assert.throws(() => planProjectTreeOperation(project, { kind: 'rename', entry: folder('empty'), destination: '.strata-review.json' }), { code: 'project-tree-reserved' });
  assert.equal(project.files['archive/READINGS.TEX'], 'Backup');
});

test('checks portable limits on every resulting file and empty folder path before applying a plan', () => {
  const full = Object.fromEntries(Array.from({ length: projectFileLimit }, (_, index) => [`f${index}.tex`, '']));
  const maximumFiles = { files: full, main: 'f0.tex' };
  assert.throws(() => planProjectTreeOperation(maximumFiles, { kind: 'copy', entry: file('f0.tex'), destination: '' }), /too many files/);

  const image = new Uint8Array(fileByteLimit);
  const maximumSize = { files: { 'main.tex': '', 'a.png': image, 'b.png': image, 'c.png': image }, main: 'main.tex' };
  assert.throws(() => planProjectTreeOperation(maximumSize, { kind: 'copy', entry: file('a.png'), destination: '' }), /exceeds 96 MiB/);

  const long = 'd'.repeat(235);
  const paths = { files: { 'main.tex': 'Main', 'src/input.tex': '' }, folders: [long, 'near/empty'], main: 'main.tex' };
  assert.throws(() => planProjectTreeOperation(paths, { kind: 'copy', entry: folder('src'), destination: long }), /relative project path/);
  assert.throws(() => planProjectTreeOperation(paths, { kind: 'copy', entry: folder('near'), destination: long }), /relative project path/);
  assert.deepEqual(Object.keys(paths.files), ['main.tex', 'src/input.tex']);
});

function applyTree(doc, operation) {
  const before = snapshot(doc);
  applyProjectTreePlan(doc, before, planProjectTreeOperation(before, operation));
}

test('tree and source observers see public paths for moves and edits after reusing the old name', t => {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  const { files, comments } = projectMaps(doc);
  const keys = [];
  const deep = [];
  function onTree(event) { keys.push([...event.keysChanged].sort()); }
  function onEdits(events) {
    for (const event of events) {
      deep.push(event.target === files ? [...event.keysChanged].sort() : event.path[0]);
    }
  }
  files.observe(onTree);
  files.observeDeep(onEdits);
  putProject(doc, {
    files: { 'a.tex': 'Main', 'old.tex': 'Body' }, main: 'a.tex',
    comments: [{ path: 'old.tex', line: 1, body: 'First line' }],
  });
  assert.deepEqual(commentLocation(doc, comments.values().next().value), { path: 'old.tex', line: 1 });
  const original = files.get('old.tex');
  applyTree(doc, { kind: 'rename', entry: file('old.tex'), destination: 'new.tex' });
  assert.equal(projectFilePath(doc, original), 'new.tex');
  addFiles(doc, { 'old.tex': 'Replacement' });
  original.insert(0, 'Edited ');
  files.get('old.tex').insert(0, 'New ');
  files.unobserve(onTree);
  files.unobserveDeep(onEdits);
  applyTree(doc, { kind: 'delete', entry: file('new.tex') });
  assert.equal(projectFilePath(doc, original), null);
  assert.deepEqual(keys, [['a.tex', 'old.tex'], ['new.tex', 'old.tex'], ['old.tex']]);
  assert.deepEqual(deep.filter(Array.isArray), keys);
  assert.deepEqual(deep.slice(-2), ['new.tex', 'old.tex']);
  assert.deepEqual(snapshot(doc).files, { 'a.tex': 'Main', 'old.tex': 'New Replacement' });
});

test('a folder move and another rename transfer only metadata and delayed edits stay off the copy', t => {
  function replica(other) {
    const doc = new Y.Doc();
    t.after(() => doc.destroy());
    if (other) Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    return doc;
  }
  const doc = replica();
  const source = 'a'.repeat(128 * 1024);
  putProject(doc, { main: 'main.tex', files: { 'main.tex': 'M', 'src/body.tex': source }, folders: ['dest'] });
  const writer = replica(doc);
  const before = Y.encodeStateVector(doc);
  const text = projectMaps(writer).files.get('src/body.tex');
  text.delete(5, 2);
  text.insert(5, 'bc');
  const update = Y.encodeStateAsUpdate(writer, before);
  applyTree(doc, { kind: 'move', entry: folder('src'), destination: 'dest' });
  applyTree(doc, { kind: 'rename', entry: file('dest/src/body.tex'), destination: 'part.tex' });
  const moves = Y.encodeStateAsUpdate(doc, before);
  assert.ok(moves.byteLength < 1024);
  Y.applyUpdate(writer, moves);
  assert.equal(projectFilePath(writer, text), 'part.tex');
  applyTree(doc, { kind: 'copy', entry: file('part.tex'), destination: 'dest' });
  const reopened = replica(doc);
  Y.applyUpdate(reopened, update);
  assert.equal(snapshot(reopened).files['part.tex'], text.toString());
  assert.equal(snapshot(reopened).files['dest/part.tex'], source);
  applyTree(doc, { kind: 'delete', entry: file('part.tex') });
  addFiles(doc, { 'part.tex': 'Different file' });
  Y.applyUpdate(doc, update);
  assert.equal(snapshot(doc).files['part.tex'], 'Different file');
  assert.equal(snapshot(doc).files['dest/part.tex'], source);
});
