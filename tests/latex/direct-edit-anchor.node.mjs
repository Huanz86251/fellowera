import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import * as Y from 'yjs';
import { parseMcpProjectFileEdit, stageMcpProjectFileEdits } from '../../scripts/latex-account-mcp-project-file-edits.mjs';
import { directEditDisplayRange, resolveDirectEditAnchor } from '../../src/latex/directEditAnchor.js';
import { addFiles, projectMaps, putProject, snapshot } from '../../src/latex/project.js';
import { applyProjectTreePlan, planProjectTreeOperation } from '../../src/latex/projectTreeOperations.js';
import { sourceEditorCollaboration } from '../../src/latex/sourceEditorCollaboration.js';
import { sourceReviewRanges } from '../../src/latex/sourceReviewMarks.js';

const path = 'main.tex';

function stage(t, text, pairs, legacy = false) {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { title: 'Bilingual study', files: { [path]: text }, main: path });
  const files = projectMaps(doc).files;
  if (legacy) files.set(path, text);
  const { edits } = parseMcpProjectFileEdit({ expectedRevision: 1, operationId: 'changes',
    operations: pairs.map(([oldText, newText]) => ({ kind: 'replaceText', path, oldText, newText })) });
  const { directEdits } = stageMcpProjectFileEdits(doc, edits);
  return { file: files.get(path), changes: directEdits, locate: change => resolveDirectEditAnchor(doc, change) };
}

test('adjacent quotes preserve insertion order and the next substitution at a shared boundary', t => {
  for (const legacy of [false, true]) {
    for (const [replacement, expected] of [['yB', 'AxyB'], ['z', 'Axz']]) {
      const { file, changes, locate } = stage(t, 'AB', [['A', 'Ax'], ['B', replacement]], legacy);
      assert.equal(file.toString(), expected);
      assert.equal(changes.length, 2);
      assert.deepEqual(changes.map(change => locate(change).from), [1, 2]);
    }
  }
});

test('a deletion requires the same two neighbors, including an empty file and both edge gaps', t => {
  for (const text of ['删', '删🧪', '🧪删', 'L删R']) {
    const { file, changes: [change], locate } = stage(t, text, [['删', '']]);
    const at = text.indexOf('删');
    assert.equal(locate(change).from, at);
    file.insert(at, 'peer');
    assert.equal(locate(change), null);
  }
  const { file, changes: [change], locate } = stage(t, 'left删right', [['删', '']]);
  file.delete(3, 1);
  assert.equal(locate(change), null);
});

test('review strips common paragraph context, retaining whole words and surrogate pairs', t => {
  const context = '測定 🧪 a short observation. '.repeat(24);
  const before = context + 'alpha' + ' ' + context;
  const after = context + 'omega' + ' ' + context;
  const { file, changes: [change], locate } = stage(t, before, [[before, after]]);
  assert.deepEqual([change.before, change.after], ['alpha', 'omega']);
  file.insert(0, 'peer ');
  assert.equal(locate(change).from, context.length + 5);
  const emoji = stage(t, '🧪', [['🧪', '🧫']]);
  assert.deepEqual([emoji.changes[0].before, emoji.changes[0].after], ['🧪', '🧫']);
});

test('review keeps supplementary letters and digits with a changed word within the 64-unit context limit', t => {
  const longPrefix = '𝒜' + 'a'.repeat(63);
  const longSuffix = 'b'.repeat(63) + '𝟙';
  for (const [prefix, suffix, left, right] of [
    ['𝒜', '𝟙', '𝒜', '𝟙'],
    ['🧪', '🧫', '', ''],
    [longPrefix, longSuffix, longPrefix.slice(2), longSuffix.slice(0, -2)],
  ]) {
    const before = prefix + 'x' + suffix;
    const after = prefix + 'y' + suffix;
    const { file, changes: [change], locate } = stage(t, before, [[before, after]]);
    assert.equal(change.before, left + 'x' + right);
    assert.equal(change.after, left + 'y' + right);
    const { from, to } = locate(change);
    assert.equal(file.toString().slice(from, to), change.after);
  }
});

test('one decision restores a contiguous gap even when the client sent multiple operations', t => {
  for (const [first, second] of [['', ''], ['x', ''], ['', 'z']]) {
    const { file, changes, locate } = stage(t, 'LABR', [['B', second], ['A', first]]);
    assert.equal(changes.length, 1);
    const [change] = changes;
    assert.equal(change.before, 'AB');
    assert.equal(change.after, first + second);
    const { from, to } = locate(change);
    if (to > from) file.delete(from, to - from);
    file.insert(from, change.before);
    assert.equal(file.toString(), 'LABR');
  }
});

test('direct ranges follow the same Y.Text through a folder move and path reuse, including empty gaps', t => {
  for (const [text, replacement] of [['L删R', ''], ['删', ''], ['L删R', '新']]) {
    const { file, changes: [change], locate } = stage(t, text, [['删', replacement]]);
    const doc = file.doc;
    function rename(kind, path, destination) {
      const before = snapshot(doc);
      applyProjectTreePlan(doc, before, planProjectTreeOperation(before,
        { kind: 'rename', entry: { kind, path }, destination }));
    }
    rename('file', path, 'first/paper.tex');
    addFiles(doc, { [path]: file.toString() });
    rename('folder', 'first', 'final');
    const resolved = locate(change);
    assert.equal(resolved.file, file);
    assert.equal(resolved.path, 'final/paper.tex');
    assert.equal(directEditDisplayRange(doc, change).path, resolved.path);
    assert.equal(change.path, path);
    function marks(name) {
      const text = projectMaps(doc).files.get(name);
      const { extensions } = sourceEditorCollaboration(text, null, false);
      const state = EditorState.create({ doc: text.toString(), extensions });
      return sourceReviewRanges(state, name, text, [{ id: 1, direct: change,
        anchor: { ...change.anchor, path: change.path, quote: change.after } }]);
    }
    assert.deepEqual(marks(path), []);
    assert.deepEqual(marks(resolved.path).map(({ from, to }) => [from, to]), [[resolved.from, resolved.to]]);
    if (text !== '删') {
      const at = replacement ? 1 : 0;
      const neighbor = file.toString()[at];
      file.delete(at, 1);
      file.insert(at, neighbor);
      assert.equal(locate(change), null, 'retyping the same character cannot recreate an endpoint');
    }
    projectMaps(doc).files.delete('final/paper.tex');
    addFiles(doc, { 'final/paper.tex': text.replace('删', replacement) });
    assert.equal(directEditDisplayRange(doc, change), null);
  }
});
