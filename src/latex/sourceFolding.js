import { EditorSelection, EditorState, Prec, RangeSet, StateEffect } from '@codemirror/state';
import { EditorView, ViewPlugin, keymap } from '@codemirror/view';
import { codeFolding, foldCode, foldedRanges, foldEffect, foldGutter, foldService, unfoldCode, unfoldEffect } from '@codemirror/language';
import * as Y from 'yjs';
import { webLocale } from '../app/web-locales.js';
import { createWorkerClient } from '../data/client.js';
import { paletteSourceIdentity } from './paletteSymbols.js';
import { remoteSourceChanges } from './sourceEditorCollaboration.js';
import copy from './source-folding-copy.json' with { type: 'json' };
import { sourceFoldRanges, sourceStructure } from './sourceFoldRanges.js';
import { sourceSectionPanel } from './sourceSectionPanel.js';

const foldedDocuments = new WeakMap();
const foldIndexReady = StateEffect.define();
const synchronousSourceLimit = 128 * 1024;

function sourceIndex({ ranges, headings }) {
  return { ranges: new Map(ranges.map(range => [range.line, range])), headings };
}

function foldIndex(doc, withHeadings = false) {
  let index = foldedDocuments.get(doc);
  if ((!index || withHeadings && !index.headings) && doc.length <= synchronousSourceLimit) {
    const source = doc.toString();
    index = sourceIndex(withHeadings ? sourceStructure(source) : { ranges: sourceFoldRanges(source) });
    foldedDocuments.set(doc, index);
  }
  return index;
}

export function deferSourceFolds(state, withHeadings = false) {
  if (state.doc.length <= synchronousSourceLimit) return false;
  const index = foldedDocuments.get(state.doc);
  return !index || withHeadings && !index.headings;
}

export function sourceFoldText(locale, key) {
  return copy[webLocale(locale).id]?.[key] ?? copy.en[key];
}

function foldedIntervals(state) {
  const intervals = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => intervals.push({ from, to }));
  return intervals;
}

export function sourceFoldGeometry(state) {
  return foldedIntervals(state).map(({ from, to }) => from + ':' + to).join(',');
}

function touchedFolds(state, edits, changes) {
  const effects = new Map();
  for (const { from: start, to: end } of edits) {
    foldedRanges(state).between(start, end, (from, to) => {
      if (start >= to || end <= from) return;
      const mappedFrom = changes ? changes.mapPos(from, 1) : from;
      const mappedTo = changes ? changes.mapPos(to, -1) : to;
      if (mappedFrom < mappedTo) effects.set(from + ':' + to, unfoldEffect.of({ from: mappedFrom, to: mappedTo }));
    });
  }
  return [...effects.values()];
}

export function revealSourceFoldSelection(state, anchor, head = anchor) {
  return touchedFolds(state, [{ from: Math.min(anchor, head), to: Math.max(anchor, head) }]);
}

const keepCaretVisible = EditorState.transactionFilter.of(transaction => {
  if (transaction.docChanged) return transaction;
  const folds = transaction.effects.filter(effect => effect.is(foldEffect)).map(effect => effect.value);
  if (!folds.length) return transaction;
  const selection = transaction.newSelection;
  const visiblePosition = position => folds.reduce((current, { from, to }) =>
    from <= position && position < to ? Math.min(current, transaction.startState.doc.lineAt(from).from) : current, position);
  const ranges = selection.ranges.map(range => {
    const anchor = visiblePosition(range.anchor);
    const head = visiblePosition(range.head);
    return anchor === range.anchor && head === range.head ? range : EditorSelection.range(anchor, head);
  });
  if (ranges.every((range, index) => range === selection.ranges[index])) return transaction;
  return [transaction, { selection: EditorSelection.create(ranges, selection.mainIndex) }];
});

const unfoldEditedSource = EditorState.transactionExtender.of(transaction => {
  const edits = transaction.annotation(remoteSourceChanges);
  if (transaction.docChanged && edits?.length) {
    return { effects: touchedFolds(transaction.startState, edits, transaction.changes) };
  }
  if (!transaction.docChanged && transaction.selection && transaction.isUserEvent('select.search')) {
    const { anchor, head } = transaction.selection.main;
    return { effects: revealSourceFoldSelection(transaction.startState, anchor, head) };
  }
  return null;
});

function foldFingerprint(state, from, to) {
  return (to - from) + ':' + paletteSourceIdentity(state.sliceDoc(from, to));
}

export function restoreSourceFolds(state, binding, records) {
  if (!records.length) return [];
  const index = foldIndex(state.doc);
  if (!index) return [];
  const effects = [];
  for (const record of records) {
    try {
      if (!Array.isArray(record) || record.length !== 3) continue;
      const [start, end, span] = record;
      const from = binding.fromYPos(Y.createRelativePositionFromJSON(start)).pos;
      const to = binding.fromYPos(Y.createRelativePositionFromJSON(end)).pos;
      if (from < 0 || to <= from || to > state.doc.length) continue;
      const range = index.ranges.get(state.doc.lineAt(from).number);
      if (range?.from === from && range.to === to && foldFingerprint(state, from, to) === span) {
        effects.push(foldEffect.of(range));
      }
    } catch { /* A lost Yjs anchor or invalid preference cannot hide current source. */ }
  }
  return effects;
}

const persistFolds = (binding, save) => EditorView.updateListener.of(update => {
  const previous = foldedRanges(update.startState);
  const current = foldedRanges(update.state);
  if (RangeSet.eq([previous], [current]) || update.docChanged && previous.size === current.size &&
      RangeSet.eq([previous.map(update.changes)], [current])) return;
  save(foldedIntervals(update.state).map(({ from, to }) => [
    Y.relativePositionToJSON(binding.toYPos(from, 1)),
    Y.relativePositionToJSON(binding.toYPos(to, -1)),
    foldFingerprint(update.state, from, to),
  ]));
});

function indexLargeSources(binding, saved, save, workerUrl, withHeadings) {
  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.saved = deferSourceFolds(view.state, withHeadings) ? saved : [];
      this.schedule();
    }

    update(update) {
      if (update.docChanged) this.schedule();
    }

    schedule() {
      this.destroy();
      if (deferSourceFolds(this.view.state, withHeadings) || this.saved.length) {
        this.timer = setTimeout(() => this.index(), 160);
      }
    }

    async index() {
      const { view } = this;
      const { doc } = view.state;
      let client;
      if (deferSourceFolds(view.state, withHeadings)) {
        try {
          client = createWorkerClient(new Worker(workerUrl, { type: 'module' }));
          this.client = client;
          const result = await client.call(withHeadings ? 'structure' : 'index', doc.toString());
          if (this.client !== client || view.state.doc !== doc) return;
          foldedDocuments.set(doc, sourceIndex(withHeadings ? result : { ranges: result }));
        } catch {
          // Keep typing available if the background worker is unavailable. The next edit can retry.
          return;
        } finally {
          if (this.client === client) {
            this.client = null;
            client?.close();
          }
        }
      }
      const caret = view.hasFocus ? view.state.selection.main : null;
      const restored = restoreSourceFolds(view.state, binding, this.saved).filter(({ value }) =>
        !caret || caret.from >= value.to || caret.to <= value.from);
      if (this.saved.length && !restored.length) save([]);
      this.saved = [];
      view.dispatch({ effects: [foldIndexReady.of(null), ...restored] });
    }

    destroy() {
      clearTimeout(this.timer);
      const client = this.client;
      this.client = null;
      client?.close();
    }
  });
}

export function sourceFolding({ binding, saved = [], save, workerUrl, shortcutAllowed, platform, locale, sectionPanel = false, onHeading }) {
  const text = key => sourceFoldText(locale().locale, key);
  const nativeShortcut = run => view => shortcutAllowed() && !view.compositionStarted && run(view);
  const prefix = platform === 'mac' ? 'Cmd' : 'Ctrl';

  function translateButton(button) {
    button.ariaLabel = text(button.dataset.foldAction);
    button.title = button.ariaLabel;
    if (button.dataset.hiddenLines) {
      const count = Number(button.dataset.hiddenLines);
      const caption = count === 1 ? '… {count} line …' : '… {count} lines …';
      button.dir = locale().direction;
      button.textContent = text(caption).replace('{count}', locale().formatNumber(count));
    }
  }

  return [
    foldService.of((state, from) => foldIndex(state.doc, sectionPanel)?.ranges.get(state.doc.lineAt(from).number) ?? null),
    foldGutter({
      domEventHandlers: {
        mousedown(view, _line, event) {
          if (!view.hasFocus || event.button !== 0 || !event.target?.closest?.('.latex-source-fold-marker')) return false;
          event.preventDefault();
          return true;
        },
      },
      markerDOM(open) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'latex-source-fold-marker';
        button.dataset.foldAction = open ? 'Collapse source block' : 'Expand folded source';
        button.textContent = open ? '⌄' : '›';
        translateButton(button);
        return button;
      },
      foldingChanged: update => update.transactions.some(transaction => transaction.effects.some(effect => effect.is(foldIndexReady))),
    }),
    codeFolding({
      preparePlaceholder(state, { from, to }) {
        const range = foldIndex(state.doc, sectionPanel)?.ranges.get(state.doc.lineAt(from).number);
        return range?.hiddenLines ?? (state.doc.lineAt(to).number - state.doc.lineAt(from).number);
      },
      placeholderDOM(view, open, count) {
        const button = view.dom.ownerDocument.createElement('button');
        button.type = 'button';
        button.className = 'cm-foldPlaceholder latex-source-fold-placeholder';
        button.dataset.foldAction = 'Expand folded source';
        button.dataset.hiddenLines = count;
        translateButton(button);
        button.addEventListener('click', event => {
          const focused = button.ownerDocument.activeElement === button;
          open(event);
          if (focused) view.focus();
        });
        return button;
      },
    }),
    Prec.high(keymap.of([
      { key: prefix + '-Shift-[', run: nativeShortcut(foldCode) },
      { key: prefix + '-Shift-]', run: nativeShortcut(unfoldCode) },
    ])),
    EditorView.updateListener.of(update => {
      if (update.startState.facet(EditorState.phrases) !== update.state.facet(EditorState.phrases)) {
        update.view.dom.querySelectorAll('[data-fold-action]').forEach(translateButton);
      }
    }),
    keepCaretVisible,
    unfoldEditedSource,
    indexLargeSources(binding, saved, save, workerUrl, sectionPanel),
    persistFolds(binding, save),
    ...(sectionPanel ? [sourceSectionPanel({ headings: doc => foldIndex(doc, true)?.headings, indexReady: foldIndexReady,
      reveal: revealSourceFoldSelection, locale, onHeading })] : []),
  ];
}
