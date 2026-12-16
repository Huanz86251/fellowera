import { selectedCompletion } from '@codemirror/autocomplete';
import { EditorState, Prec, Transaction } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { ySyncAnnotation } from 'y-codemirror.next';
import { isolateSourceUndo } from './sourceEditorCollaboration.js';
import { environmentPairInsertion, environmentRenamePatch } from './sourceEnvironmentEdits.js';

const directNameEdits = new Set(['input.type', 'delete.backward', 'delete.forward', 'delete.selection']);

export function sourceEnvironmentEditing({ shortcutAllowed, composing }) {
  const completeOnEnter = view => {
    const { state } = view;
    const { head, empty } = state.selection.main;
    if (!empty || state.selection.ranges.length !== 1 || state.readOnly || !view.hasFocus ||
        view.compositionStarted || !shortcutAllowed() || selectedCompletion(state)) return false;
    const line = state.doc.lineAt(head);
    if (head !== line.to || !/^[ \t]*\\begin[ \t]*\{/u.test(line.text)) return false;
    const pair = environmentPairInsertion(state.doc.toString(), head);
    if (!pair) return false;
    view.dispatch({
      changes: { from: pair.from, insert: pair.insert },
      selection: { anchor: pair.anchor },
      annotations: isolateSourceUndo.of(true),
      userEvent: 'input',
      scrollIntoView: true,
    });
    return true;
  };

  const mirrorName = EditorState.transactionFilter.of(transaction => {
    const { startState } = transaction;
    if (!transaction.docChanged || startState.readOnly || transaction.annotation(ySyncAnnotation) ||
        !directNameEdits.has(transaction.annotation(Transaction.userEvent)) || composing()) return transaction;
    const edits = [];
    transaction.changes.iterChanges((from, to, _newFrom, _newTo, text) => edits.push({ from, to, text }));
    if (edits.length !== 1) return transaction;
    const [{ from, to, text }] = edits;
    const line = startState.doc.lineAt(from);
    if (text.lines !== 1 || to > line.to || !/\\begin[ \t]*\{[^{}]*$/u.test(startState.sliceDoc(line.from, from))) return transaction;
    const insert = text.toString();
    if (startState.sliceDoc(from, to) === insert) return transaction;
    const patch = environmentRenamePatch(startState.doc.toString(), { from, to, insert });
    if (!patch) return transaction;
    return [transaction, { changes: patch, annotations: isolateSourceUndo.of(true) }];
  });

  return [Prec.high(keymap.of([{ key: 'Enter', run: completeOnEnter }])), mirrorName];
}
