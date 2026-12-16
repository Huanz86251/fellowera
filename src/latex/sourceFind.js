import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { ySyncAnnotation } from 'y-codemirror.next';
import { graphemeBoundaryTest } from '../shared/text-segments.js';
import { webLocale } from '../app/web-locales.js';
import {
  SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, gotoLine, openSearchPanel,
  replaceAll, replaceNext, search, searchKeymap, selectMatches, selectSelectionMatches, setSearchQuery,
} from '@codemirror/search';
import copy from './source-find-copy.json' with { type: 'json' };
import { undoSourceBatch } from './project.js';
import { latexShortcutKeys } from './shortcuts.js';

const panels = new WeakMap();
const countLimit = 3000;

function goToLineKey(platform) {
  return latexShortcutKeys('go-to-line', platform)[0].replaceAll('+', '-').replace(/-[A-Z]$/u, key => key.toLowerCase());
}

// Use one Go to line chord in the source and review editors. The stock selection shortcut also uses Shift+L.
export const latexSourceSearchKeymap = searchKeymap
  .filter(({ run }) => run !== selectSelectionMatches)
  .map(binding => binding.run === gotoLine ? { ...binding, key: goToLineKey('windows'), mac: goToLineKey('mac') } : binding);

export function sourceFindPhrases(locale) {
  return { ...copy.en, ...copy[webLocale(locale).id] };
}

// CodeMirror's NFKD search also finds full-width letters and parts of
// decomposed characters. Filter the cursor itself so count, highlights,
// navigation and both replacement commands see the same original ranges.
function sourceQuery(previous, changes) {
  const options = { ...previous, ...changes };
  if (options.regexp) return new SearchQuery({ ...options, test: undefined });
  if (previous.test && previous.search === options.search && previous.caseSensitive === options.caseSensitive) {
    return new SearchQuery(options);
  }
  const { search, caseSensitive } = options;
  const canonical = value => (caseSensitive ? value : value.toLowerCase()).normalize('NFC');
  const expected = canonical(search);
  const boundary = graphemeBoundaryTest();
  function atBoundary(doc, offset) {
    const line = doc.lineAt(offset);
    return boundary(line.text, offset - line.from);
  }
  return new SearchQuery({ ...options, test: (match, state, from, to) =>
    (match === search || canonical(match) === expected) && atBoundary(state.doc, from) && atBoundary(state.doc, to) });
}

export function openSourceFind(view) {
  const panel = panels.get(view);
  if (panel) { panel.focus(); return true; }
  const previous = getSearchQuery(view.state);
  const { from, to } = view.state.selection.main;
  openSearchPanel(view);
  if (from !== to) {
    const selected = view.state.sliceDoc(from, to);
    view.dispatch({ effects: setSearchQuery.of(sourceQuery(previous, { search: selected, regexp: false, literal: true })) });
    panels.get(view)?.focus();
  }
  return true;
}

export function closeSourceFind(view) {
  return panels.get(view)?.close() ?? false;
}

export function moveSourceFind(view, direction) {
  const panel = panels.get(view);
  if (panel) return panel.move(direction);
  if (!getSearchQuery(view.state).valid) return openSourceFind(view);
  return (direction > 0 ? findNext : findPrevious)(view);
}

export function sourceFind(options) {
  return search({ top: true, literal: true, createPanel: view => createFindPanel(view, options),
    scrollToMatch: range => EditorView.scrollIntoView(range, { y: 'center' }) });
}

function sameMatcher(a, b) {
  return a.search === b.search && a.caseSensitive === b.caseSensitive && a.wholeWord === b.wholeWord &&
    a.regexp === b.regexp && a.literal === b.literal && a.test === b.test;
}

function createFindPanel(view, { locale, undo, rememberSelection }) {
  const document = view.dom.ownerDocument;
  const restoreSelection = rememberSelection(view);
  let query = getSearchQuery(view.state);
  let countTimer, result, replacement, announcement;
  let expanded = false;
  const labels = [];
  const dom = element('div', 'cm-search latex-source-find');
  dom.setAttribute('role', 'search');
  const main = element('div', 'latex-find-row');
  const inputGroup = element('div', 'latex-find-input');
  const find = field('Find', query.search);
  find.setAttribute('main-field', 'true');
  const count = element('output', 'latex-find-count');
  count.setAttribute('aria-live', 'polite');
  inputGroup.append(find, count);
  const options = [option('match case', 'Aa', 'caseSensitive'), option('by word', 'ab', 'wholeWord'), option('regexp', '.*', 'regexp')];
  const replaceRow = element('div', 'latex-find-replace');
  const replace = field('Replace', query.replace);
  const replaceOne = button('replace', () => edit(false));
  const replaceEvery = button('replace all', () => edit(true));
  replaceRow.append(replace, replaceOne, replaceEvery);
  const disclosure = button('Toggle replacement', toggleReplace, '⌄');
  disclosure.setAttribute('aria-expanded', 'false');
  if (!view.state.readOnly) main.append(disclosure);
  main.append(inputGroup, ...options.map(({ control }) => control));

  const actions = element('div', 'latex-find-actions');
  const previous = button('previous', () => move(-1), '↑');
  const next = button('next', () => move(1), '↓');
  const all = button('all', () => selectMatches(view));
  actions.append(previous, next, all, button('close', close, '×'));
  const status = element('div', 'latex-find-status');
  const message = element('span');
  message.setAttribute('role', 'status');
  const undoButton = button('Undo replacement', undoReplacement);
  status.append(message, undoButton);
  dom.append(main, replaceRow, actions, status);

  for (const input of [find, replace]) {
    input.addEventListener('input', event => { if (!event.isComposing) commit(); });
    input.addEventListener('compositionend', commit);
  }
  dom.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Enter' && event.target === find) {
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Enter' && event.target === replace) {
      event.preventDefault();
      edit(false);
    } else if (runScopeHandlers(view, event, 'search-panel')) event.preventDefault();
  });

  function element(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function field(key, value) {
    const input = element('textarea', 'cm-textfield');
    input.rows = 1;
    input.value = value;
    input.spellcheck = false;
    input.dir = 'auto';
    labels.push([key, label => { input.placeholder = label; input.setAttribute('aria-label', label); }]);
    return input;
  }

  function button(key, action, icon) {
    const control = element('button', icon ? 'latex-find-icon' : 'cm-button');
    control.type = 'button';
    if (icon) control.textContent = icon;
    labels.push([key, label => {
      control.title = label;
      control.setAttribute('aria-label', label);
      if (!icon) control.textContent = label;
    }]);
    control.addEventListener('click', action);
    return control;
  }

  function option(key, icon, property) {
    const control = button(key, () => {
      control.setAttribute('aria-pressed', String(control.getAttribute('aria-pressed') !== 'true'));
      commit();
    }, icon);
    return { property, control };
  }

  function toggleReplace() {
    expanded = !expanded;
    disclosure.setAttribute('aria-expanded', String(expanded));
    replaceRow.hidden = !expanded || view.state.readOnly;
  }

  function commit() {
    const toggles = Object.fromEntries(options.map(({ property, control }) => [property, control.getAttribute('aria-pressed') === 'true']));
    const next = sourceQuery(query, { ...toggles, search: find.value, replace: replace.value, literal: !toggles.regexp });
    if (!next.eq(query)) view.dispatch({ effects: setSearchQuery.of(next) });
  }

  function focus() {
    find.focus({ preventScroll: true });
    find.select();
  }

  function close() {
    if (!closeSearchPanel(view)) return false;
    restoreSelection?.();
    return true;
  }

  function setLabels() {
    dom.dir = locale().direction;
    dom.setAttribute('aria-label', view.state.phrase('Find'));
    for (const [key, set] of labels) set(view.state.phrase(key));
  }

  function setQuery(next) {
    query = next;
    if (find.value !== query.search) find.value = query.search;
    if (replace.value !== query.replace) replace.value = query.replace;
    for (const { property, control } of options) control.setAttribute('aria-pressed', String(query[property]));
    const invalid = Boolean(query.search && !query.valid);
    find.setAttribute('aria-invalid', String(invalid));
    for (const button of [previous, next, all]) button.disabled = !query.valid;
    replaceOne.disabled = replaceEvery.disabled = !query.valid || view.state.readOnly;
  }

  function drawCount() {
    const { from, to } = view.state.selection.main;
    let text = '';
    if (query.search && !query.valid) text = view.state.phrase('Invalid regular expression');
    else if (result) {
      const { matches, capped } = result;
      const { formatNumber } = locale();
      const index = matches.findIndex(match => match.from === from && match.to === to);
      const total = formatNumber(matches.length) + (capped ? '+' : '');
      text = !matches.length ? view.state.phrase('No matches') : index === -1
        ? view.state.phrase('$ matches', total) : view.state.phrase('Match $ of $', formatNumber(index + 1), total);
    }
    if (text !== count.textContent) count.textContent = text;
  }

  function scheduleCount() {
    clearTimeout(countTimer);
    result = null;
    drawCount();
    if (!query.valid) return;
    countTimer = setTimeout(() => {
      const cursor = query.getCursor(view.state);
      const matches = [];
      function scan() {
        const stop = performance.now() + 6;
        do {
          if (cursor.next().done || matches.length >= countLimit) {
            result = { matches, capped: !cursor.done };
            drawCount();
            return;
          }
          const { from, to } = cursor.value;
          matches.push({ from, to });
        } while (performance.now() < stop);
        countTimer = setTimeout(scan, 0);
      }
      scan();
    }, 60);
  }

  function move(direction) {
    if (!query.valid) return false;
    if (!result || result.capped) return (direction > 0 ? findNext : findPrevious)(view);
    const { matches } = result;
    if (!matches.length) return false;
    const { from, to } = view.state.selection.main;
    const current = matches.findIndex(match => match.from === from && match.to === to);
    const nearby = direction > 0 ? matches.find(match => match.from >= to) : matches.findLast(match => match.to <= from);
    const match = current >= 0 ? matches[(current + direction + matches.length) % matches.length]
      : nearby ?? (direction > 0 ? matches[0] : matches.at(-1));
    const selection = EditorSelection.single(match.from, match.to);
    view.dispatch({ selection, effects: EditorView.scrollIntoView(selection.main, { y: 'center' }), userEvent: 'select.search' });
    if (document.activeElement === find) find.select();
    return true;
  }

  function drawStatus() {
    status.hidden = !replacement;
    message.textContent = replacement?.message ?? '';
    undoButton.hidden = !replacement?.item || undo?.undoStack.at(-1) !== replacement.item;
  }

  function edit(bulk) {
    commit();
    const before = view.state.doc;
    const prior = undo?.undoStack.at(-1);
    announcement = null;
    undo?.stopCapturing();
    try { (bulk ? replaceAll : replaceNext)(view); }
    finally { undo?.stopCapturing(); }
    const item = undo?.undoStack.at(-1);
    if (bulk && announcement && !view.state.doc.eq(before)) {
      replacement = { message: announcement, item: item !== prior ? item : null };
      drawStatus();
    }
  }

  function undoReplacement() {
    if (!replacement?.item || undo?.undoStack.at(-1) !== replacement.item) {
      replacement = null;
      drawStatus();
      return;
    }
    undoSourceBatch(undo, replacement.item);
    replacement = null;
    drawStatus();
    focus();
  }

  panels.set(view, { focus, close, move });
  setLabels();
  setQuery(query);
  replaceRow.hidden = true;
  drawStatus();
  scheduleCount();
  return {
    dom, top: true, pos: 80,
    mount: focus,
    update(update) {
      if (update.startState.facet(EditorState.phrases) !== update.state.facet(EditorState.phrases)) setLabels();
      const next = getSearchQuery(update.state);
      const recount = update.docChanged || !sameMatcher(query, next);
      if (query !== next) setQuery(next);
      if (replacement && update.transactions.some(tr => tr.docChanged && !tr.annotation(ySyncAnnotation))) {
        replacement = null;
        drawStatus();
      }
      for (const transaction of update.transactions) {
        if (!transaction.isUserEvent('input.replace.all')) continue;
        announcement = transaction.effects.find(effect => effect.is(EditorView.announce))?.value;
      }
      if (recount) scheduleCount();
      else drawCount();
    },
    destroy() {
      clearTimeout(countTimer);
      panels.delete(view);
    },
  };
}
