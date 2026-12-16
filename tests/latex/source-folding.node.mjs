import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState } from '@codemirror/state';
import { foldEffect, foldedRanges } from '@codemirror/language';
import * as Y from 'yjs';
import { webLocales } from '../../src/app/web-locales.js';
import { paletteSourceIdentity } from '../../src/latex/paletteSymbols.js';
import { remoteSourceChanges, sourceEditorCollaboration } from '../../src/latex/sourceEditorCollaboration.js';
import { restoreSourceFolds, revealSourceFoldSelection, sourceFolding, sourceFoldGeometry } from '../../src/latex/sourceFolding.js';
import { sourceFoldRanges } from '../../src/latex/sourceFoldRanges.js';
import copy from '../../src/latex/source-folding-copy.json' with { type: 'json' };
import sectionCopy from '../../src/latex/source-section-copy.json' with { type: 'json' };

const source = [
  '\\section{Results}',
  'Unchanged paragraph',
  '\\begin{table}',
  'Original cell',
  '\\end{table}',
  '\\section{Conclusion}',
  'Other text',
].join('\n');

test('translates the current section navigation label across the workbench locales', () => {
  assert.deepEqual(Object.keys(sectionCopy).sort(), webLocales.map(({ id }) => id).sort());
  for (const { id } of webLocales) {
    assert.deepEqual(Object.keys(sectionCopy[id]), ['Current section']);
    assert.ok(sectionCopy[id]['Current section'].trim().isWellFormed(), id);
    if (id !== 'en') assert.notEqual(sectionCopy[id]['Current section'], sectionCopy.en['Current section'], id);
  }
});

function project(text = source) {
  const doc = new Y.Doc();
  const file = new Y.Text(text);
  doc.getMap('files').set('main.tex', file);
  return { doc, file };
}

function editor(file) {
  const { binding } = sourceEditorCollaboration(file, null, new Y.UndoManager(file));
  const state = EditorState.create({
    doc: file.toString(),
    extensions: sourceFolding({ binding, save() {}, shortcutAllowed: () => true, platform: 'windows' }),
  });
  return { state, binding };
}

function record(state, range, binding) {
  const { from, to } = range;
  return [
    Y.relativePositionToJSON(binding.toYPos(from, 1)),
    Y.relativePositionToJSON(binding.toYPos(to, -1)),
    (to - from) + ':' + paletteSourceIdentity(state.sliceDoc(from, to)),
  ];
}

test('removes affected nested folds on a peer edit and maps unrelated folds', () => {
  const { doc, file } = project();
  try {
    const { state } = editor(file);
    const [section, table, conclusion] = sourceFoldRanges(source);
    const folded = state.update({ effects: [section, table, conclusion].map(range => foldEffect.of(range)) }).state;
    const prefix = '% peer note\n';
    const before = folded.update({ changes: { from: 0, insert: prefix },
      annotations: remoteSourceChanges.of([{ from: 0, to: 0 }]) });
    assert.equal(foldedRanges(before.state).size, 3);
    const offset = before.state.doc.toString().indexOf('Original cell');
    const inside = before.state.update({
      changes: { from: offset, insert: 'New ' },
      annotations: remoteSourceChanges.of([{ from: offset, to: offset }]),
    });
    assert.equal(sourceFoldGeometry(inside.state), (conclusion.from + prefix.length + 4) + ':' + (conclusion.to + prefix.length + 4));
    assert.equal(inside.selection, undefined);
  } finally { doc.destroy(); }
});

test('explicit navigation reveals a hidden selection whose head lands on the boundary', () => {
  const { doc, file } = project();
  try {
    const { state } = editor(file);
    const [, range] = sourceFoldRanges(source);
    const folded = state.update({ effects: foldEffect.of(range) }).state;
    const anchor = range.from + 2;
    const head = range.to;
    const moved = folded.update({
      selection: { anchor, head },
      effects: revealSourceFoldSelection(folded, anchor, head),
    }).state;
    assert.equal(foldedRanges(moved).size, 0);
    assert.equal(moved.selection.main.anchor, anchor);
    assert.equal(moved.selection.main.head, head);
    assert.equal(moved.doc, state.doc);
  } finally { doc.destroy(); }
});

test('reopens saved CRLF folds after rehydration and rejects stale bytes and replaced files', () => {
  const { doc, file } = project(source.replaceAll('\n', '\r\n'));
  const saved = new Y.Doc();
  try {
    const { state, binding } = editor(file);
    const [, range] = sourceFoldRanges(state.doc.toString());
    const stored = JSON.parse(JSON.stringify([record(state, range, binding)]));
    Y.applyUpdate(saved, Y.encodeStateAsUpdate(doc));
    const files = saved.getMap('files');
    const restored = files.get('main.tex');
    restored.insert(0, '% preceding source\r\n');
    const initial = editor(restored);
    const effects = restoreSourceFolds(initial.state, initial.binding, stored);
    assert.equal(effects.length, 1);
    assert.equal(initial.state.sliceDoc(effects[0].value.from, effects[0].value.to), '\nOriginal cell\n');
    const offset = restored.toString().indexOf('Original cell');
    restored.insert(offset, 'Edited ');
    const changed = editor(restored);
    assert.deepEqual(restoreSourceFolds(changed.state, changed.binding, stored), []);
    const replacement = new Y.Text(file.toString());
    files.set('main.tex', replacement);
    const replaced = editor(replacement);
    assert.deepEqual(restoreSourceFolds(replaced.state, replaced.binding, stored), []);
    assert.deepEqual(restoreSourceFolds(replaced.state, replaced.binding, ['corrupted', [{}, {}, '0:0']]), []);
  } finally {
    saved.destroy();
    doc.destroy();
  }
});

test('each workbench locale includes the fold controls and both count labels', () => {
  assert.deepEqual(Object.keys(copy).sort(), webLocales.map(({ id }) => id).sort());
  for (const labels of Object.values(copy)) {
    assert.deepEqual(Object.keys(labels).sort(), Object.keys(copy.en).sort());
    assert.ok(labels['… {count} line …'].includes('{count}'));
    assert.ok(labels['… {count} lines …'].includes('{count}'));
    assert.ok(Object.values(labels).every(label => label.trim()));
  }
});
