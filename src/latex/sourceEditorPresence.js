import * as Y from 'yjs';
import { Annotation } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { yRemoteSelectionsTheme, ySyncFacet } from 'y-codemirror.next';

const presenceChanged = Annotation.define();
const fallbackColor = '#30bced';
const hexColor = (value, fallback) => typeof value === 'string' && /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/iu.test(value) ? value : fallback;

class RemoteCaret extends WidgetType {
  constructor(color, name, position) {
    super();
    this.color = color;
    this.position = position;
    this.name = name;
  }

  // CodeMirror may reuse a widget when moving the selection. Reset the
  // name's fade timer and measure the new position even if the author is unchanged.
  eq(other) { return other.position === this.position && other.color === this.color && other.name === this.name; }

  toDOM(view) {
    const doc = view.dom.ownerDocument;
    const caret = doc.createElement('span');
    caret.className = 'cm-ySelectionCaret';
    caret.style.backgroundColor = this.color;
    caret.style.borderColor = this.color;
    // Keep the widget empty. Child boxes split innerText mid-sentence,
    // and text nodes can put a collaborator's name into source ranges.
    caret.setAttribute('aria-hidden', 'true');
    caret.title = this.name;
    // Keep the name inside the source pane, even on a wrapped line near the edge.
    view.requestMeasure({
      read() {
        if (!caret.isConnected) return null;
        const bounds = view.scrollDOM.getBoundingClientRect();
        const point = caret.getBoundingClientRect();
        return { right: bounds.left + view.scrollDOM.clientWidth - point.left - 5,
          left: point.left - view.contentDOM.getBoundingClientRect().left, below: point.top - bounds.top < 20 };
      },
      write(space) {
        if (!space || !caret.isConnected) return;
        const alignEnd = space.right < Math.min(190, space.left);
        const width = Math.max(4, Math.floor(alignEnd ? space.left : space.right));
        caret.style.setProperty('--peer-label-width', width + 'px');
        caret.toggleAttribute('data-align-end', alignEnd);
        caret.toggleAttribute('data-below', space.below);
        caret.dataset.author = caret.title;
      },
    });
    return caret;
  }

  ignoreEvent() { return true; }
}

function sameCursor(previous, anchor, head) {
  return previous?.anchor && previous.head && Y.compareRelativePositions(previous.anchor, anchor) &&
    Y.compareRelativePositions(previous.head, head);
}

const presence = ViewPlugin.fromClass(class {
  constructor(view) {
    this.binding = view.state.facet(ySyncFacet);
    this.decorations = Decoration.none;
    this.publishedCursor = null;
    this.onPresence = ({ added, updated, removed }) => {
      const id = this.binding.awareness.doc.clientID;
      if ([...added, ...updated, ...removed].some(client => client !== id)) {
        view.dispatch({ annotations: presenceChanged.of(true) });
      }
    };
    this.binding.awareness.on('change', this.onPresence);
    this.refresh(view);
  }

  update(update) {
    if (update.docChanged || update.selectionSet || update.focusChanged ||
        update.transactions.some(entry => entry.annotation(presenceChanged))) this.refresh(update.view);
  }

  refresh(view) {
    const binding = this.binding;
    const { awareness, ytext } = binding;
    if (ytext.length !== binding.positions.source.length) {
      this.clearCursor();
      this.decorations = Decoration.none;
      return;
    }
    const local = awareness.getLocalState();
    if (local && view.hasFocus && view.dom.ownerDocument.hasFocus()) {
      const selection = view.state.selection.main;
      const anchor = binding.toYPos(selection.anchor);
      const head = binding.toYPos(selection.head);
      this.publishedCursor = { anchor, head };
      if (!sameCursor(local.cursor, anchor, head)) awareness.setLocalStateField('cursor', this.publishedCursor);
    } else this.clearCursor();
    const marks = [];
    for (const [id, { cursor, user }] of awareness.getStates()) {
      if (id === awareness.doc.clientID || !cursor?.anchor || !cursor.head) continue;
      const anchor = Y.createAbsolutePositionFromRelativePosition(cursor.anchor, ytext.doc);
      const head = Y.createAbsolutePositionFromRelativePosition(cursor.head, ytext.doc);
      if (anchor?.type !== ytext || head?.type !== ytext) continue;
      const start = binding.positions.editor(anchor.index, anchor.assoc);
      const end = binding.positions.editor(head.index, head.assoc);
      if (Math.max(start, end) > view.state.doc.length) continue;
      const color = hexColor(user?.color, fallbackColor);
      const colorLight = hexColor(user?.colorLight, color.length === 7 ? color + '33' : fallbackColor + '33');
      const name = typeof user?.name === 'string' ? user.name.slice(0, 120).toWellFormed() : 'Anonymous';
      if (start !== end) marks.push(Decoration.mark({ class: 'cm-ySelection', attributes: { style: 'background-color: ' + colorLight } })
        .range(Math.min(start, end), Math.max(start, end)));
      marks.push(Decoration.widget({ side: end > start ? -1 : 1, widget: new RemoteCaret(color, name, end) }).range(end));
    }
    this.decorations = Decoration.set(marks, true);
  }

  clearCursor() {
    const published = this.publishedCursor;
    this.publishedCursor = null;
    const awareness = this.binding.awareness;
    if (published && sameCursor(awareness.getLocalState()?.cursor, published.anchor, published.head)) {
      awareness.setLocalStateField('cursor', null);
    }
  }

  destroy() {
    this.binding.awareness.off('change', this.onPresence);
    this.clearCursor();
  }
}, { decorations: value => value.decorations });

export const sourceEditorPresence = [yRemoteSelectionsTheme, presence];
