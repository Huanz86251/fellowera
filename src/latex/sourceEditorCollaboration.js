import * as Y from 'yjs';
import { Annotation, EditorState } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';
import { YSyncConfig, yCollab, ySync, ySyncAnnotation, ySyncFacet } from 'y-codemirror.next';
import { splitsSurrogatePair } from './sourceSyntax.js';
import { sourceEditorPresence } from './sourceEditorPresence.js';

function countBefore(positions, offset, positionAt) {
  let start = 0;
  let end = positions.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (positionAt(positions[middle], middle) < offset) start = middle + 1;
    else end = middle;
  }
  return start;
}

class SourcePositions {
  constructor(source) {
    this.source = source;
    this.pairs = [];
    for (let at = source.indexOf('\r\n'); at !== -1; at = source.indexOf('\r\n', at + 2)) this.pairs.push(at);
  }

  native(offset) {
    return offset + countBefore(this.pairs, offset, (position, index) => position - index);
  }

  editor(offset, assoc = 0) {
    const half = assoc >= 0 && this.source[offset - 1] === '\r' && this.source[offset] === '\n';
    return offset - countBefore(this.pairs, offset, position => position) + Number(half);
  }
}

class SourceSyncConfig extends YSyncConfig {
  constructor(text, awareness, undoManager) {
    super(text, awareness);
    this.undoManager = undoManager;
    this.refresh();
  }

  refresh() {
    this.positions = new SourcePositions(this.ytext.toString());
  }

  toYPos(position, assoc = 0) {
    return super.toYPos(this.positions.native(position), assoc);
  }

  fromYPos(relative) {
    const { pos, assoc } = super.fromYPos(relative);
    return { pos: this.positions.editor(pos, assoc), assoc };
  }
}

export const remoteSourceChanges = Annotation.define();
export const isolateSourceUndo = Annotation.define();

function remoteRanges(positions, delta) {
  const ranges = [];
  let offset = 0;
  for (const edit of delta) {
    if (edit.insert !== undefined || edit.delete) ranges.push({
      from: positions.editor(offset),
      to: positions.editor(offset + (edit.delete ?? 0)),
    });
    offset += edit.retain ?? edit.delete ?? 0;
  }
  return ranges;
}

function projectedChange(before, after) {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  if (splitsSurrogatePair(before, from) || splitsSurrogatePair(after, from)) from--;
  let to = before.length;
  let end = after.length;
  while (from < to && from < end && before[to - 1] === after[end - 1]) { to--; end--; }
  if (splitsSurrogatePair(before, to) || splitsSurrogatePair(after, end)) { to++; end++; }
  return { from, to, insert: after.slice(from, end) };
}

function incomingChanges(view, previous, current, delta) {
  const changes = [];
  let offset = 0;
  for (const { retain, insert, delete: remove } of delta) {
    const from = previous.editor(offset);
    if (typeof insert === 'string') changes.push({ from, insert });
    if (remove) changes.push({ from, to: previous.editor(offset + remove) });
    offset += retain ?? remove ?? 0;
  }
  if (!previous.pairs.length && !current.pairs.length) return changes;
  const expected = view.state.toText(current.source);
  // A raw remote delta can create or split a CRLF across a change boundary.
  const combined = view.state.changes(changes);
  if (combined.apply(view.state.doc).eq(expected)) return combined;
  if (view.state.doc.eq(expected)) return [];
  return projectedChange(view.state.doc.toString(), expected.toString());
}

function outgoingChanges(positions, changes) {
  const { source } = positions;
  const lineBreak = source.match(/\r\n?|\n/u)?.[0] ?? '\n';
  const result = [];
  let valid = true;
  changes.iterChanges((from, to, _fromNew, _toNew, inserted) => {
    const rawFrom = positions.native(from);
    const rawTo = positions.native(to);
    let insert = inserted.sliceString(0, inserted.length, lineBreak);
    if (splitsSurrogatePair(source, rawFrom) || splitsSurrogatePair(source, rawTo) || !insert.isWellFormed()) valid = false;
    // Joining a lone CR and a lone LF must leave two logical breaks in the editor.
    if (source[rawFrom - 1] === '\r' && (insert[0] ?? source[rawTo]) === '\n') insert = '\n' + insert;
    if (insert.endsWith('\r') && source[rawTo] === '\n') insert += '\n';
    result.push({ from: rawFrom, to: rawTo, insert });
  });
  return valid ? result : null;
}

const beforeWritingSource = EditorState.changeFilter.of(transaction => {
  const binding = transaction.startState.facet(ySyncFacet);
  if (!transaction.docChanged || transaction.annotation(ySyncAnnotation) === binding) return true;
  return binding.ytext.length === binding.positions.source.length && outgoingChanges(binding.positions, transaction.changes) !== null;
});

const sourceTextSync = ViewPlugin.fromClass(class {
  constructor(view) {
    this.binding = view.state.facet(ySyncFacet);
    this.observe = (event, transaction) => {
      if (transaction.origin === this.binding) return;
      const previous = this.binding.positions;
      this.binding.refresh();
      const current = this.binding.positions;
      const changes = this.binding.ytext.length === current.source.length
        ? incomingChanges(view, previous, current, event.delta)
        : projectedChange(view.state.doc.toString(), view.state.toText(current.source).toString());
      const annotations = [ySyncAnnotation.of(this.binding)];
      if (!transaction.local) annotations.push(remoteSourceChanges.of(remoteRanges(previous, event.delta)));
      view.dispatch({ changes, annotations });
    };
    this.binding.ytext.observe(this.observe);
  }

  update(update) {
    const binding = this.binding;
    if (!update.docChanged || update.transactions[0]?.annotation(ySyncAnnotation) === binding) return;
    const edits = outgoingChanges(binding.positions, update.changes);
    if (!edits || binding.ytext.length !== binding.positions.source.length) return;
    const text = binding.ytext;
    const separate = update.transactions.some(transaction => transaction.annotation(isolateSourceUndo));
    if (separate) binding.undoManager?.stopCapturing();
    try {
      text.doc.transact(() => {
        for (const { from, to, insert } of edits.reverse()) {
          if (to > from) text.delete(from, to - from);
          if (insert) text.insert(from, insert);
        }
        binding.refresh();
      }, binding);
    } finally {
      if (separate) binding.undoManager?.stopCapturing();
    }
  }

  destroy() {
    this.binding.ytext.unobserve(this.observe);
  }
});

export function sourceEditorCollaboration(text, awareness, undoManager) {
  const binding = new SourceSyncConfig(text, awareness, undoManager);
  const extensions = yCollab(text, null, { undoManager }).map(extension => extension === ySync ? sourceTextSync : extension);
  return { binding, extensions: [extensions, ySyncFacet.of(binding), beforeWritingSource, ...(awareness ? sourceEditorPresence : [])] };
}
