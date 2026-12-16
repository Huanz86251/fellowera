import { EditorState, RangeSet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, keymap, lineNumberMarkers } from '@codemirror/view';
import { ySyncFacet } from 'y-codemirror.next';
import { currentReviewPath, resolveCloudReviewAnchorOffsets } from './project.js';
import { directEditDisplayRange } from './directEditAnchor.js';
import { splitsSurrogatePair } from './sourceSyntax.js';

// A class-only marker keeps CodeMirror's number and its separate diagnostic gutter.
const reviewLine = new class extends GutterMarker {
  elementClass = 'cm-latex-review-line';
}();
// These markers live outside the manuscript. The gutter is aria-hidden in
// CodeMirror, so keyboard users keep the editor shortcut and the review list.
class ReviewBubble extends GutterMarker {
  constructor(targets, title, count) {
    super();
    this.targets = targets;
    const people = new Map();
    for (const { attribution, participants } of targets) {
      if (attribution) people.set(attribution.label, attribution.color);
      for (const person of participants ?? []) people.set(person.label, person.color);
    }
    this.title = [title, ...people.keys()].join('\n');
    this.count = count;
    this.direct = targets.some(target => target.direct);
    this.color = targets[0].attribution?.color;
    this.others = [...people.values()].filter(color => color && color !== this.color).slice(0, 2);
  }

  eq(other) {
    return this.title === other.title && this.color === other.color && this.count === other.count &&
      this.direct === other.direct && this.others.join() === other.others.join();
  }

  toDOM(view) {
    const bubble = view.dom.ownerDocument.createElement('span');
    bubble.className = 'cm-latex-review-bubble';
    bubble.title = this.title;
    if (this.direct) bubble.dataset.direct = 'true';
    if (this.others.length) bubble.style.boxShadow = this.others.map((color, i) =>
      '-' + (i + 1) * 3 + 'px 0 0 -1px ' + color).join(', ');
    if (this.color) bubble.style.setProperty('--latex-review-comment-color', this.color);
    bubble.textContent = this.count;
    return bubble;
  }
}

class DeletedPassage extends WidgetType {
  toDOM(view) {
    const node = view.dom.ownerDocument.createElement('span');
    node.className = 'cm-latex-review-deletion';
    return node;
  }
}

const empty = { marks: Decoration.none, ranges: [], lines: RangeSet.empty, bubbles: RangeSet.empty };
const replaceReviewMarks = StateEffect.define();
export const sourceReviewMarkState = StateField.define({
  create: () => empty,
  update(value, transaction) {
    if (transaction.docChanged) return empty;
    for (const effect of transaction.effects) if (effect.is(replaceReviewMarks)) return effect.value;
    return value;
  },
  provide: field => [EditorView.decorations.from(field, value => value.marks),
    lineNumberMarkers.from(field, value => value.lines),
    EditorView.contentAttributes.from(field, value => value.ranges.length ? { 'aria-keyshortcuts': 'Alt+Shift+Enter' } : {})],
});

function splitsLineBreak(source, offset) {
  return source[offset - 1] === '\r' && source[offset] === '\n';
}

export function sourceReviewRanges(state, path, text, threads) {
  const binding = state.facet(ySyncFacet);
  if (!binding || binding.ytext !== text || !threads.length || !text.doc || text.doc.isDestroyed) return [];
  const source = text.toString();
  const positions = binding.positions;
  // Until the collaboration binding catches up, a same-text quote can still be at the wrong offset.
  if (positions ? positions.source !== source : source.includes('\r\n')) return [];
  if (!state.doc.eq(state.toText(source))) return [];
  const ranges = [];
  const sources = new Map([[text, source]]);
  for (const { id, anchor, revision, attribution, participants, direct } of threads) {
    if ((!direct && !anchor.quote) || currentReviewPath(text.doc, direct?.anchor ?? anchor) !== path) continue;
    const target = direct ? directEditDisplayRange(text.doc, direct, sources)
      : resolveCloudReviewAnchorOffsets(text.doc, { ...anchor, path }, anchor.quote.length);
    if (!target || target.file !== text || (direct && target.path !== path) || (!direct && source.slice(target.from, target.to) !== anchor.quote) ||
        splitsLineBreak(source, target.from) || splitsLineBreak(source, target.to) ||
        splitsSurrogatePair(source, target.from) || splitsSurrogatePair(source, target.to)) continue;
    const from = positions ? positions.editor(target.from) : target.from;
    const to = positions ? positions.editor(target.to) : target.to;
    if (from < to || direct) ranges.push({ id, from, to, ...(participants?.length && { participants }), ...(direct && { direct }), ...(revision !== undefined && { replacement: anchor }),
      ...(attribution && { attribution }) });
  }
  return ranges;
}

function compareReviewRanges(left, right) {
  if (Boolean(left.direct) !== Boolean(right.direct)) return left.direct ? -1 : 1;
  if (left.direct) return right.direct.revision - left.direct.revision;
  return (left.to - left.from) - (right.to - right.from) || right.id - left.id;
}

function reviewRangeAt(ranges, position) {
  let target;
  for (const range of ranges) {
    if (position < range.from || (position >= range.to && position !== range.from)) continue;
    if (!target || compareReviewRanges(range, target) < 0) target = range;
  }
  return target;
}

export function sourceReviewThreadAt(ranges, position) {
  return reviewRangeAt(ranges, position)?.id;
}

function reviewMarkSegments(ranges) {
  const edges = [...new Set(ranges.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b);
  const edgeIndex = new Map(edges.map((edge, index) => [edge, index]));
  const next = edges.map((_, index) => index);
  const winners = new Array(edges.length - 1);

  // Paint in the same priority order as activation. Once a segment has a winner, skip it in later ranges.
  function firstUnpainted(index) {
    while (index !== next[index]) {
      next[index] = next[next[index]];
      index = next[index];
    }
    return index;
  }
  for (const range of [...ranges].sort(compareReviewRanges)) {
    const end = edgeIndex.get(range.to);
    for (let index = firstUnpainted(edgeIndex.get(range.from)); index < end; index = next[index]) {
      winners[index] = range;
      next[index] = firstUnpainted(index + 1);
    }
  }

  const segments = [];
  winners.forEach((range, index) => {
    const last = segments.at(-1);
    if (last?.range === range && last.to === edges[index]) last.to = edges[index + 1];
    else segments.push({ range, from: edges[index], to: edges[index + 1] });
  });
  return segments;
}

export function projectSourceReviewMarks(state, path, text, threads, title, viewDiscussion = title, formatNumber = String) {
  const ranges = sourceReviewRanges(state, path, text, threads);
  if (!ranges.length) return replaceReviewMarks.of(empty);
  const marks = reviewMarkSegments(ranges).map(({ range: { attribution, direct }, from, to }) => Decoration.mark({
    class: 'cm-latex-review-comment' + (attribution?.assistant ? ' cm-latex-review-assistant' : '') +
      (direct ? ' cm-latex-review-edit' : ''),
    attributes: {
      title: attribution ? `${attribution.label}\n${title}` : title,
      ...(attribution?.color && { style: `--latex-review-comment-color: ${attribution.color}` }),
    },
  }).range(from, to));
  const byLine = new Map();
  for (const range of ranges) {
    if (range.from === range.to) marks.push(Decoration.widget({ widget: new DeletedPassage(), side: -1 }).range(range.from));
    const offset = range.direct && range.direct.after.startsWith('\n') && range.from + 1 < range.to ? range.from + 1 : range.from;
    const start = state.doc.lineAt(offset).from;
    if (!byLine.has(start)) byLine.set(start, []);
    byLine.get(start).push(range);
  }
  const lines = RangeSet.of([...byLine.keys()].map(start => reviewLine.range(start)), true);
  const bubbles = RangeSet.of([...byLine].map(([start, targets]) => {
    targets.sort((a, b) => a.from - b.from || compareReviewRanges(a, b));
    return new ReviewBubble(targets, viewDiscussion, formatNumber(targets.reduce((total, item) => total + 1 + (item.participants?.length ?? 0), 0))).range(start);
  }), true);
  return replaceReviewMarks.of({ ranges, marks: Decoration.set(marks, true), lines, bubbles });
}

const announceSelectedReviewMark = EditorState.transactionExtender.of((transaction) => {
  if (!transaction.selection || transaction.docChanged || !transaction.isUserEvent('select')) return null;
  const start = transaction.startState;
  const { ranges } = start.field(sourceReviewMarkState);
  const target = reviewRangeAt(ranges, transaction.newSelection.main.head);
  return target?.attribution && target !== reviewRangeAt(ranges, start.selection.main.head)
    ? { effects: EditorView.announce.of(target.attribution.label) } : null;
});

const announceFocusedReviewMark = EditorView.focusChangeEffect.of((state, focused) => {
  if (!focused) return null;
  const target = reviewRangeAt(state.field(sourceReviewMarkState).ranges, state.selection.main.head);
  return target?.attribution ? EditorView.announce.of(target.attribution.label) : null;
});

export function sourceReviewMarks(openThread) {
  function open(view, position) {
    const target = reviewRangeAt(view.state.field(sourceReviewMarkState).ranges, position);
    return Boolean(target && openThread(target.id, target.replacement,
      target.direct ? view.coordsAtPos(position) : undefined) === true);
  }
  let lastOpened;
  return [sourceReviewMarkState, announceSelectedReviewMark, announceFocusedReviewMark, gutter({
    side: 'after',
    class: 'cm-latex-review-margin',
    markers: view => view.state.field(sourceReviewMarkState).bubbles,
    domEventHandlers: {
      mousedown: (_, __, event) => event.button === 0 && event.target.classList.contains('cm-latex-review-bubble'),
      click(view, line, event) {
        if (event.button !== 0 || !event.target.classList.contains('cm-latex-review-bubble')) return false;
        // Look up the live marker rather than using a captured anchor from the DOM.
        // Repeated clicks also reach a shorter or fully overlapping discussion.
        let opened = false;
        view.state.field(sourceReviewMarkState).bubbles.between(line.from, line.from, (from, _, { targets }) => {
          if (from !== line.from) return;
          const previous = targets.findIndex(target => target.id === lastOpened);
          const target = targets[(previous + 1) % targets.length];
          opened = openThread(target.id, target.replacement, event.target.getBoundingClientRect(),
            targets.filter(item => item.direct).map(item => item.id)) === true;
          if (opened) lastOpened = target.id;
        });
        return opened;
      },
    },
  }), keymap.of([{ key: 'Alt-Shift-Enter', run: view => open(view, view.state.selection.main.head) }]),
  EditorView.domEventHandlers({
    click(event, view) {
      if (event.button !== 0 || !(event.metaKey || event.ctrlKey) ||
          !event.target?.closest?.('.cm-latex-review-comment')) return false;
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
      return position !== null && open(view, position);
    },
  })];
}
