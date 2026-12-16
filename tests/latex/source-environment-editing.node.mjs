import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState, Transaction } from '@codemirror/state';
import { ySyncAnnotation } from 'y-codemirror.next';
import { isolateSourceUndo } from '../../src/latex/sourceEditorCollaboration.js';
import { sourceEnvironmentEditing } from '../../src/latex/sourceEnvironmentEditing.js';

const nested = [
  '\\begin{quote}',
  '  \\begin{quote}',
  '  Original.',
  '  \\end{quote}',
  '\\end{quote}',
].join('\n');

const nameFrom = nested.indexOf('quote', nested.indexOf('\n'));
const nameTo = nameFrom + 'quote'.length;

function createEditor({ composing = false, readOnly = false } = {}) {
  return EditorState.create({
    doc: nested,
    extensions: [EditorState.readOnly.of(readOnly), sourceEnvironmentEditing({
      shortcutAllowed: () => true, composing: () => composing,
    })],
  });
}

test('native name replacement mirrors precisely and queues one isolated shared undo item', () => {
  const state = createEditor();
  const insert = 'quotation';
  const transaction = state.update({
    changes: { from: nameFrom, to: nameTo, insert },
    userEvent: 'input.type',
    selection: { anchor: nameFrom + insert.length },
    scrollIntoView: true,
  });
  assert.equal(transaction.newDoc.toString(), nested.replace('  \\begin{quote}', '  \\begin{quotation}')
    .replace('  \\end{quote}', '  \\end{quotation}'));
  assert.equal(transaction.newSelection.main.head, nameFrom + insert.length);
  assert.equal(transaction.annotation(Transaction.userEvent), 'input.type');
  assert.equal(transaction.annotation(isolateSourceUndo), true);
  assert.equal(transaction.scrollIntoView, true);
});

test('paste, composition, history projections and read-only editing leave the mate unchanged', () => {
  const cases = [
    [createEditor(), 'input.paste'],
    [createEditor(), 'input.type.compose'],
    [createEditor({ composing: true }), 'input.type'],
    [createEditor({ readOnly: true }), 'input.type'],
    [createEditor(), 'input.type', ySyncAnnotation.of({})],
  ];
  for (const [state, userEvent, annotations] of cases) {
    const transaction = state.update({ changes: { from: nameFrom, to: nameTo, insert: 'quotation' }, userEvent, annotations });
    assert.equal(transaction.newDoc.toString(), nested.replace('  \\begin{quote}', '  \\begin{quotation}'));
    assert.equal(transaction.annotation(isolateSourceUndo), undefined);
  }
});

test('only individual literal name updates can mirror', () => {
  const state = createEditor();
  const extra = nested.indexOf('Original.');
  const transaction = state.update({
    changes: [{ from: nameFrom, to: nameTo, insert: 'quotation' }, { from: extra, insert: 'Additional ' }],
    userEvent: 'input.type',
  });
  assert.match(transaction.newDoc.toString(), /  \\end\{quote\}/u);
  assert.equal(transaction.annotation(isolateSourceUndo), undefined);

  const unchanged = state.update({ changes: { from: nameTo, to: nameTo + 1, insert: '}' }, userEvent: 'input.type' });
  assert.equal(unchanged.newDoc.toString(), nested);
  assert.equal(unchanged.annotation(isolateSourceUndo), undefined);
});
