import { EditorState, StateField } from '@codemirror/state';
import { EditorView, showPanel } from '@codemirror/view';
import { webLocale } from '../app/web-locales.js';
import { sourceHeadingPath } from './sourceFoldRanges.js';
import copy from './source-section-copy.json' with { type: 'json' };

export function sourceSectionPanel({ headings, indexReady, reveal, locale, onHeading }) {
  function currentTrail(state, previous) {
    const { doc } = state;
    const path = sourceHeadingPath(headings(doc) ?? [], state.selection.main.head);
    if (previous?.doc === doc && previous.path.length === path.length && path.every((heading, index) => heading === previous.path[index])) {
      return previous;
    }
    return { doc, path };
  }

  const trail = StateField.define({
    create: state => currentTrail(state),
    update(previous, transaction) {
      return transaction.docChanged || transaction.selection || transaction.effects.some(effect => effect.is(indexReady))
        ? currentTrail(transaction.state, previous) : previous;
    },
    provide: field => showPanel.from(field, current => current.path.length ? createPanel : null),
  });

  function createPanel(view) {
    const document = view.dom.ownerDocument;
    const dom = document.createElement('nav');
    const list = document.createElement('ol');
    const crumbs = [];
    let current;
    dom.className = 'latex-source-section-panel';
    dom.append(list);

    function translate() {
      const language = locale();
      dom.dir = language.direction;
      dom.ariaLabel = copy[webLocale(language.locale).id]?.['Current section'] ?? copy.en['Current section'];
    }

    function showCurrentCrumb() {
      const button = crumbs.at(-1)?.button;
      if (!button || dom.scrollWidth <= dom.clientWidth) return;
      const panel = dom.getBoundingClientRect();
      const item = button.getBoundingClientRect();
      if (item.left < panel.left) dom.scrollLeft += item.left - panel.left;
      else if (item.right > panel.right) dom.scrollLeft += item.right - panel.right;
    }

    function returnFocusIfLost() {
      queueMicrotask(() => {
        if (document.activeElement === document.body && view.dom.isConnected && view.dom.getClientRects().length) view.focus();
      });
    }

    function addCrumb(heading, doc, first) {
      const item = document.createElement('li');
      if (!first) {
        const separator = document.createElement('span');
        separator.className = 'latex-source-section-divider';
        separator.ariaHidden = 'true';
        separator.textContent = '›';
        item.append(separator);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'latex-source-section-crumb';
      button.dir = 'auto';
      button.textContent = heading.title;
      button.title = heading.title;
      button.addEventListener('click', () => {
        const before = view.state;
        if (!button.isConnected || before.doc !== doc || !before.field(trail).path.includes(heading) ||
            onHeading?.(view, heading) === false) return;
        const { state } = view;
        if (state.doc !== doc || !view.dom.isConnected) return;
        view.dispatch({ selection: { anchor: heading.from },
          effects: [...reveal(state, heading.from), EditorView.scrollIntoView(heading.from, { y: 'center' })] });
        view.focus();
      });
      item.append(button);
      list.append(item);
      return { heading, item, button };
    }

    function render(state) {
      const next = state.field(trail);
      if (current === next) return;
      let shared = 0;
      if (current?.doc === next.doc) {
        while (shared < next.path.length && crumbs[shared]?.heading === next.path[shared]) shared++;
      }
      const removed = crumbs.splice(shared);
      const lostFocus = removed.some(({ button }) => button === document.activeElement);
      for (const { item } of removed) item.remove();
      for (const heading of next.path.slice(shared)) crumbs.push(addCrumb(heading, next.doc, crumbs.length === 0));
      crumbs.forEach(({ button }, index) => {
        if (index === crumbs.length - 1) button.setAttribute('aria-current', 'location');
        else button.removeAttribute('aria-current');
      });
      current = next;
      showCurrentCrumb();
      if (lostFocus) returnFocusIfLost();
    }

    translate();
    render(view.state);
    return {
      dom,
      top: true,
      mount: showCurrentCrumb,
      update(update) {
        render(update.state);
        if (update.startState.facet(EditorState.phrases) !== update.state.facet(EditorState.phrases)) {
          translate();
          showCurrentCrumb();
        }
      },
      destroy() {
        if (dom.contains(document.activeElement)) returnFocusIfLost();
      },
    };
  }

  return trail;
}
