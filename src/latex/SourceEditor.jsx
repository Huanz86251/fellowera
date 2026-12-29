import { createContext, forwardRef, useContext, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import * as Y from 'yjs';
import { Compartment, EditorSelection, EditorState, MapMode, Prec, StateEffect, StateField } from '@codemirror/state';
import { Decoration, Direction, EditorView, MatchDecorator, ViewPlugin, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view';
import { bracketMatching, defaultHighlightStyle, HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { acceptCompletion, completionKeymap, autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completionStatus, pickedCompletion, setSelectedCompletion, startCompletion } from '@codemirror/autocomplete';
import { defaultKeymap, indentWithTab, insertBlankLine } from '@codemirror/commands';
import { closeSearchPanel, findNext, gotoLine, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import { lintGutter, lintKeymap } from '@codemirror/lint';
import { ySyncAnnotation, ySyncFacet, yUndoManagerKeymap } from 'y-codemirror.next';
import { useLanguage } from '../shared/locale.jsx';
import { isCompositionKey } from '../shared/keyboard.js';
import { literalSource } from './authoring.js';
import { linkedBibliographies } from './bibtexLink.js';
import { readSourceFolds, saveSourceFolds } from './library.js';
import { citationLookback, citationSlot, hasCitationPrefix } from './citationSyntax.js';
import { missingGraphicRepair, graphicRepairTopic } from './diagnosticRepairs.js';
import { compileDiagnosticTranslator, describeCompileDiagnostic } from './diagnosticPresentation.js';
import { acceptEquationTab, equationCompletion } from './mathCompletion.js';
import { canOpenInlineMath } from './mathEditing.js';
import { engineNames, locateReviewSelection, projectMaps, snapshot, textFile, texFile } from './project.js';
import { citationMatches, compiledExternalOptions, hasLabelReferencePrefix, referenceKeySlot, referenceRows, validReferenceKey } from './referenceTools.js';
import { latexGoToLinePhrases, latexShortcutKeys, latexShortcutPlatform } from './shortcuts.js';
import { basicTexSuggestions, texSourceCompletion } from './sourceCompletion.js';
import { sourceEditorCollaboration } from './sourceEditorCollaboration.js';
import { setSourceCompileDiagnostics, sourceCompileDiagnostics } from './sourceCompileDiagnostics.js';
import { sourceEnvironmentEditing } from './sourceEnvironmentEditing.js';
import { invalidateDefinitionPreview, sourceDefinitionLinks } from './sourceDefinitionLinks.js';
import './source-definition-links.css';
import { closeSourceFind, latexSourceSearchKeymap, moveSourceFind, openSourceFind, sourceFind, sourceFindPhrases } from './sourceFind.js';
import { deferSourceFolds, restoreSourceFolds, revealSourceFoldSelection, sourceFolding, sourceFoldGeometry } from './sourceFolding.js';
import sourceFoldWorkerUrl from './source-fold-ranges.worker.js?worker&url';
import { refreshLiveSourceSyntaxLabels, sourceLiveSyntax } from './sourceLiveSyntax.js';
import liveSourceSyntaxWorkerUrl from './liveSourceSyntax.worker.js?worker&url';
import { directEditDisplayRange } from './directEditAnchor.js';
import { projectSourceReviewMarks, sourceReviewMarks } from './sourceReviewMarks.js';
import { createSourceWheelGesture } from './sourceZoomGestures.js';
import './source-find.css';
import './source-folding.css';
import './source-section-panel.css';

// Candidate keys can arrive before compositionstart or after compositionend.
// Keep them out of every CodeMirror keymap, including history and formatting.
// Leave the browser's default input and composition events untouched.
function preserveInputMethod(event) {
  if ((isCompositionKey(event) || event.getModifierState('AltGraph')) &&
      event.target.closest('.cm-content')) event.stopPropagation();
}

// The workbench owns the Compile chord even when the source editor has focus.
const sourceDefaultKeymap = defaultKeymap.filter((binding) => binding.run !== insertBlankLine);
const sourceBracketClosing = [closeBrackets(), keymap.of(closeBracketsKeymap)];
const addInlineMathPair = StateEffect.define();
const inlineMathPairs = StateField.define({
  create: () => [],
  update(pairs, transaction) {
    if (!transaction.docChanged) return pairs;
    const mapped = [];
    for (const pair of pairs) {
      const from = transaction.changes.mapPos(pair.from, 1, MapMode.TrackAfter);
      const to = transaction.changes.mapPos(pair.to, 1, MapMode.TrackAfter);
      if (from !== null && to !== null) mapped.push({ from, to });
    }
    for (const effect of transaction.effects) {
      if (effect.is(addInlineMathPair)) mapped.push(effect.value);
    }
    return mapped;
  },
});
function emptyInlineMathPair(state, position = state.selection.main.head) {
  const selection = state.selection.main;
  return !state.readOnly && selection.empty && selection.head === position && state.selection.ranges.length === 1 &&
    position > 0 && state.sliceDoc(position - 1, position + 1) === '$$' &&
    state.field(inlineMathPairs, false)?.some(pair => pair.from === position - 1 && pair.to === position);
}

const sourceInlineMath = [inlineMathPairs, EditorState.transactionExtender.of(transaction => {
  // A bare dollar offers examples. Let Enter and Tab keep their editing behavior until an arrow selects one.
  if (transaction.effects.length && emptyInlineMathPair(transaction.startState) &&
      completionStatus(transaction.startState) === 'pending' && completionStatus(transaction.state) === 'active') {
    return { effects: setSelectedCompletion(-1) };
  }
  return null;
}), EditorView.inputHandler.of((view, from, to, insert) => {
  const { state } = view;
  if (insert !== '$' || view.compositionStarted || state.readOnly ||
      state.selection.ranges.length !== 1 || from !== to || from !== state.selection.main.head) return false;
  // Only skip a closing delimiter this editor provided. The author's original source is editable.
  if (state.field(inlineMathPairs).some(pair => pair.to === from)) {
    view.dispatch({ selection: { anchor: from + 1 }, scrollIntoView: true, userEvent: 'input.type' });
    return true;
  }
  if (!canOpenInlineMath(state.sliceDoc(0, from), state.sliceDoc(from, from + 2))) return false;
  view.dispatch({ changes: { from, insert: '$$' }, selection: { anchor: from + 1 },
    effects: addInlineMathPair.of({ from, to: from + 1 }), scrollIntoView: true, userEvent: 'input.type' });
  return true;
}), keymap.of([{ key: 'Backspace', run(view) {
  const { state } = view;
  const selection = state.selection.main;
  if (state.readOnly || view.compositionStarted || state.selection.ranges.length !== 1 || !selection.empty ||
      !state.field(inlineMathPairs).some(pair => pair.from === selection.head - 1 && pair.to === selection.head)) return false;
  view.dispatch({ changes: { from: selection.head - 1, to: selection.head + 1 },
    scrollIntoView: true, userEvent: 'delete.backward' });
  return true;
} }])];

const showSpelling = StateEffect.define();
const spellingMark = Decoration.mark({ class: 'cm-latex-spelling' });
const spellingMarks = StateField.define({
  create: () => null,
  update(current, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(showSpelling)) return effect.value;
    }
    return transaction.docChanged ? null : current;
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value?.marks ?? Decoration.none),
});

function spellingAt(view, from, to, next = false) {
  const result = view.state.field(spellingMarks);
  if (!result || view.composing) return null;
  const hit = result.hits.find((item) => item.from <= from && to <= item.to) ??
    (next && (result.hits.find((item) => item.from >= to) ?? result.hits[0]));
  return hit ? { draft: result.draft, hit } : null;
}

function sourceSelectionRange(view, path, nonempty = false) {
  if (!view || !/\.tex$/i.test(path) || view.composing || view.state.selection.ranges.length !== 1) return null;
  const { from, to } = view.state.selection.main;
  if (nonempty && from === to) return null;
  const { ytext, positions } = view.state.facet(ySyncFacet);
  const source = ytext.toString();
  if (source !== positions.source || !view.state.doc.eq(view.state.toText(source))) return null;
  return { path, from: positions.native(from), to: positions.native(to), source };
}

function sourceImageTarget(view, path, current, coordinates) {
  if (!view || !texFile(path) || view.composing || view.state.selection.ranges.length !== 1) return null;
  const binding = view.state.facet(ySyncFacet);
  const document = view.state.doc;
  const caret = view.state.selection.main.head;
  const offset = coordinates ? view.posAtCoords(coordinates) ?? caret : caret;
  const source = binding.ytext.toString();
  if (!document.eq(view.state.toText(source))) return null;
  const native = binding.positions.native(offset);
  return {
    path, from: native, to: native,
    isCurrent: () => current() === view && view.state.doc === document && !view.composing &&
      view.state.selection.ranges.length === 1 && view.state.selection.main.head === caret &&
      binding.ytext.toString() === source,
  };
}

function reviewedSourceSelection(view, text, path, target) {
  const binding = view.state.facet(ySyncFacet);
  if (view.composing || binding?.ytext !== text || !text.doc || text.doc.isDestroyed) return null;
  const resolved = target.direct ? directEditDisplayRange(text.doc, target.direct) : locateReviewSelection(text.doc, target);
  if (!resolved || resolved.path !== path || projectMaps(text.doc).files.get(path) !== text) return null;
  const { source, from, to } = resolved;
  if ([from, to].some(offset => source[offset - 1] === '\r' && source[offset] === '\n')) return null;
  const normalized = view.state.toText(source);
  const anchor = view.state.toText(source.slice(0, from)).length;
  const head = view.state.toText(source.slice(0, to)).length;
  if (normalized.sliceString(anchor, head) !== view.state.toText(target.direct ? source.slice(from, to) : target.quote).toString()) return null;
  // Raw Yjs offsets can leave the LF-normalized editor view out of sync after a remote CRLF edit.
  // Refresh this projection without sending a second source edit to the shared file.
  return { anchor, head, ...(!view.state.doc.eq(normalized) && {
    changes: { from: 0, to: view.state.doc.length, insert: normalized },
    annotations: ySyncAnnotation.of(binding),
  }) };
}

function format(view, command) {
  const prefix = '\\' + command + '{';
  const transaction = view.state.changeByRange((range) => ({
    changes: { from: range.from, to: range.to, insert: prefix + view.state.sliceDoc(range.from, range.to) + '}' },
    range: EditorSelection.range(range.anchor + prefix.length, range.head + prefix.length),
  }));
  view.dispatch({ ...transaction, userEvent: 'input' });
  return true;
}

const language = StreamLanguage.define(stex);
// Keep TeX syntax in source order. Isolate the individual RTL parts of a
// filename so neutral punctuation, extensions and digits stay where typed.
const pathSegment = Decoration.mark({ class: 'cm-tex-path-segment', bidiIsolate: Direction.RTL });
const pathDecorator = new MatchDecorator({
  regexp: /\\(?:includegraphics\*?|input|include|subfile|bibliography|addbibresource|includepdf|graphicspath)\s*(?:\[[^\]\n]*\]\s*)?\{[^{}\n]*\}/gu,
  decorate(add, from, _to, match) {
    const path = match[0].indexOf('{') + 1;
    for (const run of match[0].slice(path).matchAll(/[\p{Script=Arabic}\p{Script=Hebrew}\p{M}]+/gu)) {
      for (const word of run[0].matchAll(/[\p{L}\p{M}׳״]+/gu)) {
        const start = from + path + run.index + word.index;
        add(start, start + word[0].length, pathSegment);
      }
    }
  },
});
const isolatedPaths = ViewPlugin.fromClass(class {
  constructor(view) { this.marks = pathDecorator.createDeco(view); }
  update(update) { this.marks = pathDecorator.updateDeco(update, this.marks); }
}, {
  decorations: value => value.marks,
  provide: plugin => EditorView.bidiIsolatedRanges.of(view => view.plugin(plugin)?.marks ?? Decoration.none),
});
const texDirection = [EditorView.editorAttributes.of({ dir: 'ltr' }),
  EditorView.baseTheme({ '.cm-tex-path-segment': { direction: 'rtl', unicodeBidi: 'isolate' } }), isolatedPaths];
const darkSourceTheme = EditorView.theme({}, { dark: true });
const darkLatexHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.definitionKeyword, tags.atom, tags.tagName], color: '#9bd9ba' },
  { tag: [tags.string, tags.literal, tags.number], color: '#edc99c' },
  { tag: [tags.variableName, tags.propertyName, tags.special(tags.variableName)], color: '#b8c6ed' },
  { tag: tags.comment, color: '#8b9aaf', fontStyle: 'italic' },
  { tag: [tags.operator, tags.separator, tags.bracket, tags.punctuation], color: '#b9cadd' },
  { tag: tags.invalid, color: '#ffabb5' },
], { themeType: 'dark' });
const lightLatexHighlight = HighlightStyle.define([
  ...defaultHighlightStyle.specs,
  // Use darker stock colors for commands and invalid tokens against light line highlights.
  { tag: tags.tagName, color: '#164' },
  { tag: tags.invalid, color: '#a11' },
], { themeType: 'light' });
const sourceHighlighting = [syntaxHighlighting(darkLatexHighlight), syntaxHighlighting(lightLatexHighlight)];

function useSourceEditorTheme(editor, darkMode) {
  const theme = useRef(new Compartment());
  const applied = useRef(darkMode ? darkSourceTheme : []);
  useLayoutEffect(() => {
    applied.current = darkMode ? darkSourceTheme : [];
    editor.current?.dispatch({ effects: theme.current.reconfigure(applied.current) });
  }, [editor, darkMode]);
  return () => theme.current.of(applied.current);
}

function labelSource(path, doc, refs, build, undo, labelDetail) {
  let documentText, source, code;
  let labeledBuild, titles;
  function slotAt(state, position) {
    if (!state.selection.main.empty || state.selection.ranges.length !== 1) return null;
    const line = state.doc.lineAt(position);
    if (!hasLabelReferencePrefix(state.sliceDoc(line.from, position))) return null;
    if (documentText !== state.doc) {
      documentText = state.doc;
      source = state.doc.toString();
      code = literalSource(source);
    }
    return referenceKeySlot(source, code, position);
  }

  return (context) => {
    const slot = slotAt(context.state, context.pos);
    if (!slot) return null;
    const options = [];
    const project = snapshot(doc);
    const result = build.current;
    const imported = compiledExternalOptions(project, result, path, slot);
    if (imported.length && result !== labeledBuild) {
      labeledBuild = result;
      titles = new Map(referenceRows(result.project, undefined, result).filter(({ external }) => external).map(({ origin, title }) => [origin, title]));
    }
    const keys = new Set(imported.map(({ name }) => name));
    for (const entry of imported) {
      if (entry.duplicate || slot.siblings.includes(entry.name) || !validReferenceKey(entry.name)) continue;
      options.push({ label: entry.name, type: 'variable reference',
        detail: labelDetail.current(entry, titles.get(entry.origin) || entry.title, slot.command), boost: 5,
        apply(view, option, from, to) {
          const current = slotAt(view.state, view.state.selection.main.head);
          const live = current && compiledExternalOptions(snapshot(doc), build.current, path, current);
          if (current?.from !== from || current.to !== to || current.command !== slot.command || current.siblings.includes(entry.name)
              || !live.some((row) => row.origin === entry.origin && !row.duplicate && row.number === entry.number && row.page === entry.page)) {
            closeCompletion(view);
            return;
          }
          undo.stopCapturing();
          view.dispatch({ changes: { from, to, insert: entry.name }, selection: { anchor: from + entry.name.length },
            annotations: pickedCompletion.of(option), userEvent: 'input.complete', scrollIntoView: true });
          undo.stopCapturing();
        },
      });
    }
    for (const entry of refs.current) {
      if (entry.kind === 'ref' && !keys.has(entry.name) && !slot.siblings.includes(entry.name)) options.push({ label: entry.name, detail: entry.path, type: 'variable' });
    }
    return { from: slot.from, to: slot.to, options };
  };
}

function citationSource(doc, bibliography, undo, unlinkedLabel, reviewLink) {
  let documentText, source, code, masks;
  function slotAt(state, position) {
    if (!state.selection.main.empty || state.selection.ranges.length !== 1 ||
        !hasCitationPrefix(state.sliceDoc(Math.max(0, position - citationLookback), position))) return null;
    if (documentText !== state.doc) {
      documentText = state.doc;
      source = state.doc.toString();
      masks = [];
      code = literalSource(source, (from, to) => masks.push([from, to]));
    }
    return citationSlot(source, code, position, masks);
  }

  return (context) => {
    const slot = slotAt(context.state, context.pos);
    if (!slot) return null;
    const model = snapshot(doc);
    const library = bibliography.forFiles(model.files);
    if (!library.keys.length) return null;
    // The worker can finish once for multiple queries as the author types.
    context.addEventListener('abort', () => {}, { onDocChange: true });
    return library.read().then(({ details }) => {
      if (context.aborted || !library.matches(snapshot(doc).files)) return null;
      const linked = linkedBibliographies(model);
      const matches = citationMatches(library.keys, details, linked, slot.query, slot.siblings);
      return { from: slot.from, to: Math.max(slot.to, context.pos), filter: false,
        options: matches.map(({ name, path, data, linked: registered }) => ({
          label: name, type: 'variable citation',
          detail: [data?.title, data?.author, data?.year, path, !registered && unlinkedLabel.current].filter(Boolean).join(' · '),
          apply(view, option, from, to) {
            const position = view.state.selection.main.head;
            const current = slotAt(view.state, position);
            const project = snapshot(doc);
            if (!current || current.from !== from || Math.max(current.to, position) !== to || current.signature !== slot.signature ||
                !library.matches(project.files) || linkedBibliographies(project).has(path) !== registered) {
              closeCompletion(view);
              return;
            }
            if (!registered) {
              closeCompletion(view);
              reviewLink({ slot: current, position, name, library: path, data, project, editorSource: view.state.doc.toString() });
              return;
            }
            if (view.state.sliceDoc(from, current.to) === name && !current.join) {
              closeCompletion(view);
              return;
            }
            undo.stopCapturing();
            view.dispatch({ changes: { from, to: current.to, insert: name + current.join }, selection: { anchor: from + name.length },
              annotations: pickedCompletion.of(option), userEvent: 'input.complete', scrollIntoView: true });
            undo.stopCapturing();
          },
        })),
      };
    });
  };
}

function cursorPoint(view, offset) {
  const line = view.state.doc.lineAt(offset);
  return { from: offset, to: offset, line: line.number, column: offset - line.from + 1 };
}

function visibleSourceCaret(view) {
  if (!view || view.compositionStarted) return null;
  const pos = view.state.selection.main.head;
  const coords = view.coordsAtPos(pos);
  const bounds = view.scrollDOM.getBoundingClientRect();
  if (!coords || !bounds.height || coords.bottom <= bounds.top || coords.top >= bounds.bottom) return null;
  return { view, doc: view.state.doc, pos, offset: Math.max(0, coords.top - bounds.top) };
}

function keepDividerCaretVisible(view, caret) {
  if (!caret || caret.view !== view || caret.doc !== view.state.doc || caret.pos !== view.state.selection.main.head || view.composing) return;
  view.dispatch({ effects: EditorView.scrollIntoView(caret.pos, { y: 'nearest', yMargin: 0 }) });
}

function focusSelection(view) {
  view.focus();
  const { anchor, head, from, to } = view.state.selection.main;
  // Browser focus can leave its caret at the first node even when CodeMirror
  // already holds the requested range. Restore both together.
  if (view.visibleRanges.some((range) => range.from <= from && to <= range.to)) {
    const start = view.domAtPos(anchor), end = view.domAtPos(head);
    const selection = view.contentDOM.ownerDocument.getSelection();
    if (selection && (selection.anchorNode !== start.node || selection.anchorOffset !== start.offset ||
      selection.focusNode !== end.node || selection.focusOffset !== end.offset)) {
      selection.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
    }
  }
}

function rememberSourceSelection(view, text, isCurrent, revealAfterChange = false) {
  if (!view || view.composing) return null;
  const binding = view.state.facet(ySyncFacet);
  const { doc, selection } = view.state;
  const folds = sourceFoldGeometry(view.state);
  const { scrollLeft, scrollTop } = view.scrollDOM;
  const anchors = selection.ranges.map((range) => {
    const first = range.empty ? range.assoc : range.anchor === range.from ? 0 : -1;
    const last = range.empty ? range.assoc : range.head === range.from ? 0 : -1;
    return [
      binding.toYPos(range.anchor, first),
      binding.toYPos(range.head, last),
    ];
  });
  return () => {
    if (!isCurrent()) return;
    const unchanged = view.state.doc === doc;
    let restored = selection;
    if (!unchanged) {
      const ranges = anchors.map(([start, end], index) => {
        const anchor = Y.createAbsolutePositionFromRelativePosition(start, text.doc);
        const head = Y.createAbsolutePositionFromRelativePosition(end, text.doc);
        if (anchor?.type !== text || head?.type !== text) return null;
        const from = binding.positions.editor(anchor.index, anchor.assoc);
        const to = binding.positions.editor(head.index, head.assoc);
        if (Math.max(from, to) > view.state.doc.length) return null;
        const { goalColumn, bidiLevel, assoc } = selection.ranges[index];
        return EditorSelection.range(from, to, goalColumn, bidiLevel, assoc);
      });
      restored = ranges.every(Boolean) ? EditorSelection.create(ranges, selection.mainIndex) : null;
    }
    const restoreViewport = unchanged && sourceFoldGeometry(view.state) === folds;
    const reveal = !restoreViewport && (unchanged || revealAfterChange);
    if (restored && (!view.state.selection.eq(restored, true) || reveal)) {
      const unfold = reveal ? revealSourceFoldSelection(view.state, restored.main.head) : [];
      if (reveal) unfold.push(EditorView.scrollIntoView(restored.main, { y: 'nearest' }));
      view.dispatch({ selection: restored, effects: unfold });
    }
    focusSelection(view);
    if (restoreViewport) view.scrollDOM.scrollTo(scrollLeft, scrollTop);
  };
}

export const TrialSourceFontSize = createContext(15);
export const SourceEditorDarkMode = createContext(true);

export function SourceReviewEditor({ path, value, line }) {
  const container = useRef(null);
  const editor = useRef(null);
  const fontSize = useContext(TrialSourceFontSize);
  const darkMode = useContext(SourceEditorDarkMode);
  const themeExtension = useSourceEditorTheme(editor, darkMode);

  useLayoutEffect(() => {
    const state = EditorState.create({ doc: value, extensions: [
      EditorState.lineSeparator.of('\n'), EditorState.readOnly.of(true), EditorView.editable.of(false),
      EditorView.contentAttributes.of({ 'aria-label': path, 'aria-readonly': 'true', tabindex: '0' }),
      lineNumbers(), drawSelection(), EditorView.lineWrapping,
      // Escape can close search first and then return to the trial with a selection active.
      keymap.of([...latexSourceSearchKeymap, ...defaultKeymap.filter(({ key }) => key !== 'Escape')]),
      themeExtension(), texDirection, language, sourceHighlighting,
    ] });
    const reported = state.doc.line(line);
    const selected = state.update({ selection: EditorSelection.range(reported.from, reported.to) }).state;
    const view = new EditorView({
      state: selected, parent: container.current,
      scrollTo: EditorView.scrollIntoView(reported.from, { y: 'center' }),
    });
    editor.current = view;
    focusSelection(view);
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [path, value, line]);

  return <div className="latex-code latex-trial-source-code" onKeyDownCapture={preserveInputMethod}
    style={{ '--latex-font-size': fontSize + 'px' }} ref={container} />;
}

export const SourceEditor = forwardRef(function SourceEditor({
  path, projectId, text, awareness, undo, diagnostics, diagnosticProject, onDiagnosticAction, references, referenceBuild, bibliography, fontSize, wrap, memory, spelling, onSpelling, onSelection, onPeek, onCitationLink, onDefinition, onDefinitionPreview, definitionLabels, definitionScope, onFormula, onFormattedPaste, onHistory,
  darkMode = true, lineHeight = 1.6, autoCompleteSource = true, autoCloseSourceBrackets = true,
  liveSyntaxEnabled = false, onLiveSyntax, liveSyntaxLabel,
  reviewComments, onOpenReviewComment, wheelZoomEnabled, onZoomStep, onImagePaste, onCompositionState,
}, output) {
  const { t, locale: uiLocale, direction, formatNumber } = useLanguage();
  const movedSelection = useRef(null);
  const findLocale = useRef(null);
  findLocale.current = { locale: uiLocale, direction, formatNumber };
  const translate = useRef(t);
  translate.current = t;
  const diagnosticContext = useRef(null);
  diagnosticContext.current = { diagnostics, diagnosticProject, onDiagnosticAction };
  const unlinkedLabel = useRef('');
  unlinkedLabel.current = t('尚未链接 · 查看登记', 'Unlinked · Review library link');
  const container = useRef(null);
  const editor = useRef(null);
  const themeExtension = useSourceEditorTheme(editor, darkMode);
  const zoomCaret = useRef(null);
  const zoomScroll = useRef(null);
  const dividerCaret = useRef(null);
  const requestWheelZoom = useEffectEvent((event, view, gesture) => {
    const control = event.target?.closest?.('input, select, textarea, button, [contenteditable]:not([contenteditable="false"], .cm-content)');
    const direction = gesture(event, wheelZoomEnabled && !control && !view.compositionStarted);
    if (direction) onZoomStep(direction);
  });
  const returnedCitation = useRef(null);
  const wrapping = useRef(new Compartment());
  const editorPhrases = useRef(new Compartment());
  const completionBehavior = useRef(new Compartment());
  const bracketBehavior = useRef(new Compartment());
  const inputPreferences = useRef(null);
  inputPreferences.current = { autoCompleteSource, autoCloseSourceBrackets };
  const updateInputAssistance = useRef(null);
  const syntaxBehavior = useRef(new Compartment());
  const syntaxScope = useRef(null);
  syntaxScope.current = { path, projectId, text, enabled: liveSyntaxEnabled, onReport: onLiveSyntax, label: liveSyntaxLabel };
  const updateLiveSyntax = useRef(null);
  const phrases = () => EditorState.phrases.of({ ...sourceFindPhrases(findLocale.current.locale), ...latexGoToLinePhrases(translate.current) });
  const wrapOnMount = useRef(wrap);
  wrapOnMount.current = wrap;
  const refs = useRef(references);
  refs.current = references;
  const builtReferences = useRef(referenceBuild);
  builtReferences.current = referenceBuild;
  const labelDetail = useRef(null);
  labelDetail.current = (entry, title, command) => [
    title, command === 'pageref' && entry.page ? t('第 {page} 页', 'page {page}', { page: entry.page }) : entry.number,
    entry.path || entry.document || entry.auxiliary,
  ].filter(Boolean).join(' · ');
  const changed = useRef(onSelection);
  changed.current = onSelection;
  const peek = useRef(onPeek);
  peek.current = onPeek;
  const reviewLink = useRef(onCitationLink);
  reviewLink.current = onCitationLink;
  const definition = useRef(null);
  definition.current = { visit: onDefinition, preview: onDefinitionPreview, labels: definitionLabels };
  const proof = useRef(onSpelling);
  proof.current = onSpelling;
  const formula = useRef(onFormula);
  formula.current = onFormula;
  const formattedPaste = useRef(onFormattedPaste);
  formattedPaste.current = onFormattedPaste;
  const imagePaste = useRef(onImagePaste);
  imagePaste.current = onImagePaste;
  const composition = useRef(onCompositionState);
  composition.current = onCompositionState;
  const history = useRef(onHistory);
  history.current = onHistory;
  const openReviewComment = useRef(onOpenReviewComment);
  openReviewComment.current = onOpenReviewComment;
  const refreshReviewMarks = useRef(null);
  const discussionTitle = t('查看讨论', 'View discussion');
  const reviewMarkTitle = t('打开云端批注（Ctrl/⌘+单击或 Alt+Shift+Enter）', 'Open cloud comment (Ctrl/⌘+click or Alt+Shift+Enter)');

  useImperativeHandle(output, () => ({
    hasFocus() { return editor.current?.hasFocus === true; },
    selectedText() {
      const view = editor.current;
      if (!view) return '';
      const { from, to } = view.state.selection.main;
      return view.state.doc.sliceString(from, to);
    },
    caretAfterSelection() {
      const view = editor.current;
      return view && cursorPoint(view, view.state.selection.main.to);
    },
    cursorPosition() {
      const view = editor.current;
      return view && !view.composing ? cursorPoint(view, view.state.selection.main.head) : null;
    },
    canUseZoomShortcut() {
      return Boolean(editor.current?.hasFocus && !editor.current.compositionStarted);
    },
    rememberZoomCaret() {
      zoomCaret.current = visibleSourceCaret(editor.current);
    },
    setDividerDragging(active) {
      if (active) {
        dividerCaret.current = visibleSourceCaret(editor.current);
      } else {
        const held = dividerCaret.current;
        if (held) requestAnimationFrame(() => {
          if (dividerCaret.current !== held) return;
          dividerCaret.current = null;
          keepDividerCaretVisible(editor.current, held);
        });
      }
    },
    rememberSelection() {
      const view = editor.current;
      return rememberSourceSelection(view, text, () => editor.current === view);
    },
    goto(location) {
      const { line, column = 1, endLine, endColumn = 1, selectionLength = 0, keepPreview, focusEditor = true, completeCitation,
        reviewedAnchor, definitionViewport } = location;
      const view = editor.current;
      if (!view) return false;
      let selection;
      if (reviewedAnchor) {
        selection = reviewedSourceSelection(view, text, path, reviewedAnchor);
        if (!selection) return false;
      } else {
        const target = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, line)));
        const anchor = Math.min(target.to, target.from + Math.max(0, column - 1));
        const last = endLine && view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, endLine)));
        const head = last ? Math.min(last.to, last.from + Math.max(0, endColumn - 1)) : Math.min(target.to, anchor + selectionLength);
        selection = { anchor, head };
      }
      const { anchor, head, changes, annotations } = selection;
      const effects = changes ? [] : revealSourceFoldSelection(view.state, anchor, head);
      const restoreViewport = !effects.length && definitionViewport && definitionViewport.source === text.toString() &&
        definitionViewport.folds === sourceFoldGeometry(view.state);
      if (!restoreViewport) effects.push(EditorView.scrollIntoView(anchor, { y: 'center' }));
      view.dispatch({ changes, annotations, selection: { anchor, head }, effects });
      if (keepPreview || !focusEditor) return true;
      focusSelection(view);
      if (restoreViewport) view.scrollDOM.scrollTo(definitionViewport.left, definitionViewport.top);
      if (completeCitation && returnedCitation.current !== location) {
        returnedCitation.current = location;
        startCompletion(view);
      }
      return true;
    },
    insert(value) {
      const view = editor.current;
      if (!view) return;
      view.dispatch(view.state.replaceSelection(value));
      view.focus();
    },
    format(command) { if (editor.current) { format(editor.current, command); editor.current.focus(); } },
    search() { if (editor.current && !editor.current.compositionStarted) openSourceFind(editor.current); },
    goToLine() {
      const view = editor.current;
      if (view && !view.compositionStarted) return gotoLine(view);
      return false;
    },
    focus() { editor.current?.focus(); },
    selectionRange({ nonempty } = {}) { return sourceSelectionRange(editor.current, path, nonempty); },
    imageTarget(coordinates) {
      return sourceImageTarget(editor.current, path, () => editor.current, coordinates);
    },
    spellingAtCaret() {
      const view = editor.current;
      if (!view) return null;
      const { from, to } = view.state.selection.main;
      return spellingAt(view, from, to, true);
    },
  }), [path, text]);

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: [editorPhrases.current.reconfigure(phrases()), refreshLiveSourceSyntaxLabels.of(null)] });
  }, [t, uiLocale, direction]);

  useLayoutEffect(() => {
    updateInputAssistance.current?.();
  }, [autoCompleteSource, autoCloseSourceBrackets]);

  useLayoutEffect(() => {
    updateLiveSyntax.current?.();
  }, [path, projectId, text, liveSyntaxEnabled]);

  useLayoutEffect(() => {
    const caret = zoomCaret.current;
    zoomCaret.current = null;
    const view = editor.current;
    zoomScroll.current = null;
    if (!caret || !view || view.compositionStarted || caret.view !== view || caret.doc !== view.state.doc) return;
    // An intervening edit can remap this request. Keep the stock visibility scroll as its fallback.
    const scroll = EditorView.scrollIntoView(caret.pos, { y: 'nearest', yMargin: 0 });
    zoomScroll.current = { target: scroll.value, caret };
    view.dispatch({ effects: scroll });
  }, [fontSize, lineHeight]);

  useEffect(() => {
    if (!(text instanceof Y.Text) || !textFile(path) || !container.current) return;
    const tex = /\.(?:tex|sty|cls|bib|dtx|bst|cfg|def|tikz)$/i.test(path);
    const canFold = tex && !/\.(?:bib|bst)$/i.test(path);
    const foldRecords = canFold ? readSourceFolds(projectId, path) : [];
    const completeCitation = tex && !/\.bib$/i.test(path) ? citationSource(text.doc, bibliography, undo, unlinkedLabel,
      (entry) => reviewLink.current({ ...entry, path, text })) : null;
    const completeLabel = tex && !/\.bib$/i.test(path) ? labelSource(path, text.doc, refs, builtReferences, undo, labelDetail) : null;
    const completeEquation = texFile(path) ? equationCompletion(text.doc, undo, translate, emptyInlineMathPair) : null;
    const completeText = tex ? texSourceCompletion(text.doc, path, (...labels) => translate.current(...labels),
      () => findLocale.current.locale) : null;
    const eligibleForLiveSyntax = texFile(path);
    function canCheckLiveSyntax() {
      const scope = syntaxScope.current;
      return scope.enabled === true && scope.path === path && scope.projectId === projectId && scope.text === text &&
        Boolean(text.doc && !text.doc.isDestroyed);
    }
    const syntaxExtension = eligibleForLiveSyntax ? sourceLiveSyntax({ path, text, workerUrl: liveSourceSyntaxWorkerUrl,
      isActive: canCheckLiveSyntax,
      onReport: report => syntaxScope.current.onReport?.(report),
      label: issue => syntaxScope.current.label?.(issue),
    }) : [];
    let checkingLiveSyntax = eligibleForLiveSyntax && canCheckLiveSyntax();
    let typingCompletion = inputPreferences.current.autoCompleteSource;
    let pairBrackets = inputPreferences.current.autoCloseSourceBrackets;
    const bracketExtension = texFile(path) ? [...sourceBracketClosing, ...sourceInlineMath] : sourceBracketClosing;
    function completeSource(context) {
      // CodeMirror can also start an implicit query at the end of an IME composition.
      if (!typingCompletion && !context.explicit) return null;
      return completeCitation?.(context) ?? completeLabel?.(context) ?? completeEquation?.(context, basicTexSuggestions) ?? completeText?.(context) ?? null;
    }
    const completionExtension = () => autocompletion({
      activateOnTyping: typingCompletion,
      override: [completeSource],
      interactionDelay: 0,
      optionClass: (option) => {
        if (option.equationChoice && option.type === 'function') return 'latex-equation-option';
        return ['variable citation', 'variable reference'].includes(option.type) ? 'latex-reference-option' : '';
      },
    });
    const moving = movedSelection.current;
    movedSelection.current = null;
    const resumeTyping = moving?.text === text && moving.path !== path;
    const saved = memory.get(text);
    const relative = saved && text.doc && Y.createAbsolutePositionFromRelativePosition(saved.anchor, text.doc);
    const collaboration = sourceEditorCollaboration(text, awareness, undo);
    const anchor = relative?.type === text ? collaboration.binding.positions.editor(relative.index, relative.assoc) : 0;
    const start = resumeTyping && Y.createAbsolutePositionFromRelativePosition(moving.start, text.doc);
    const from = start?.type === text ? collaboration.binding.positions.editor(start.index, start.assoc) : anchor;
    let nativeCommandBlocked = false;
    const commands = new Map([[gotoLine, gotoLine], [openSearchPanel, openSourceFind], [closeSearchPanel, closeSourceFind]]);
    const sourceSearchKeys = latexSourceSearchKeymap.map((binding) => {
      const command = commands.get(binding.run);
      if (command) return { ...binding, run: view => !nativeCommandBlocked && !view.compositionStarted && command(view) };
      if (binding.run === findNext) return { ...binding, run: view => moveSourceFind(view, 1), shift: view => moveSourceFind(view, -1) };
      return binding;
    });
    function definitionOrigin(view) {
      const { head, assoc } = view.state.selection.main;
      return {
        path, anchor: collaboration.binding.toYPos(head, assoc), source: collaboration.binding.positions.source,
        folds: sourceFoldGeometry(view.state), left: view.scrollDOM.scrollLeft, top: view.scrollDOM.scrollTop,
      };
    }

    function definitionRequest(view, token, origin = definitionOrigin(view)) {
      const { positions } = collaboration.binding;
      return { path, text, source: positions.source, origin, token: { ...token,
        from: positions.native(token.from), to: positions.native(token.to),
        commandFrom: positions.native(token.commandFrom), commandTo: positions.native(token.commandTo),
      } };
    }

    const state = EditorState.create({ doc: text.toString(), selection: { anchor: from, head: anchor }, extensions: [
      editorPhrases.current.of(phrases()),
      sourceFind({ locale: () => findLocale.current, undo,
        rememberSelection: view => rememberSourceSelection(view, text, () => editor.current === view, true) }),
      lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), drawSelection(), dropCursor(),
      highlightActiveLine(), wrapping.current.of(wrapOnMount.current ? EditorView.lineWrapping : []), EditorState.tabSize.of(2), highlightSelectionMatches(),
      lintGutter(), bracketMatching(), collaboration.extensions,
      syntaxBehavior.current.of(checkingLiveSyntax ? syntaxExtension : []),
      sourceCompileDiagnostics({ shortcutAllowed: () => !nativeCommandBlocked }),
      ...(canFold ? sourceEnvironmentEditing({
        shortcutAllowed: () => !nativeCommandBlocked,
        composing: () => editor.current?.compositionStarted === true,
      }) : []),
      ...(canFold ? sourceFolding({
        binding: collaboration.binding,
        saved: foldRecords,
        save: folds => saveSourceFolds(projectId, path, folds),
        workerUrl: sourceFoldWorkerUrl,
        shortcutAllowed: () => !nativeCommandBlocked,
        platform: latexShortcutPlatform(),
        locale: () => findLocale.current,
        sectionPanel: texFile(path),
        onHeading: view => {
          if (editor.current !== view || view.compositionStarted) return false;
          closeSourceFind(view);
          return editor.current === view;
        },
      }) : []),
      spellingMarks,
      ...(tex ? [Prec.highest(sourceDefinitionLinks({
        platform: latexShortcutPlatform,
        origin: definitionOrigin,
        visit: (view, token, origin) => definition.current.visit?.(definitionRequest(view, token, origin)),
        preview: (view, token, signal) => definition.current.preview?.(definitionRequest(view, token), signal),
        labels: () => definition.current.labels,
      }))] : []),
      sourceReviewMarks((...args) => openReviewComment.current?.(...args)),
      Prec.high(keymap.of(yUndoManagerKeymap.map((binding) => ({
        ...binding, run: (view) => history.current?.(binding.key === 'Mod-z' ? 'undo' : 'redo') || binding.run(view),
      })))),
      bracketBehavior.current.of(pairBrackets ? bracketExtension : []),
      ...(completeText ? [Prec.highest(keymap.of([{ key: 'Tab', run: view => !view.composing && acceptCompletion(view) }]))] : []),
      keymap.of([{ key: 'Alt-Enter', run: (view) => {
          if (view.state.selection.ranges.length !== 1) return false;
          const { from, to } = view.state.selection.main;
          const choice = spellingAt(view, from, to);
          return choice ? proof.current?.(choice) === true : false;
        } },
        { key: 'Alt-m', mac: 'Ctrl-m', run: (view) => {
          const target = sourceSelectionRange(view, path);
          return target ? formula.current(target) : false;
        } },
        ...(texFile(path) ? [
          { key: 'Alt-Shift-p', run: () => peek.current() },
          { key: 'Mod-b', run: (view) => format(view, 'textbf') },
          { key: 'Mod-i', run: (view) => format(view, 'emph') },
        ] : []),
        ...sourceDefaultKeymap, ...sourceSearchKeys, ...completionKeymap, ...lintKeymap.filter(({ key }) => key !== 'F8'),
        ...(completeEquation ? [{ key: 'Tab', run: view => acceptEquationTab(view, completeEquation) }] : []), indentWithTab]),
      EditorView.contentAttributes.of({ 'aria-label': path, spellcheck: 'false', autocapitalize: 'off',
        'aria-keyshortcuts': [
          ...['go-to-line', 'next-diagnostic', 'previous-diagnostic', 'source-zoom-in', 'source-zoom-out', 'source-zoom-reset']
            .flatMap((id) => latexShortcutKeys(id)),
          ...(canFold ? ['source-fold', 'source-unfold'].flatMap(id => latexShortcutKeys(id)) : []),
          ...(tex ? [(latexShortcutPlatform() === 'mac' ? 'Meta' : 'Control') + '+Shift+Enter'] : []),
        ].join(' ') }),
      EditorView.scrollHandler.of((view, _range, target) => {
        const pending = zoomScroll.current;
        zoomScroll.current = null;
        if (pending?.target !== target) return false;
        if (view.compositionStarted || view.state.doc !== pending.caret.doc || view.state.selection.main.head !== pending.caret.pos) return true;
        const height = view.scrollDOM.clientHeight;
        if (!height) return true;
        const rowHeight = Number.parseFloat(getComputedStyle(view.contentDOM).lineHeight) || view.defaultLineHeight;
        // Update our request before CodeMirror's native scroll uses the measured viewport.
        target.y = 'start';
        target.yMargin = Math.min(pending.caret.offset, Math.max(0, height - rowHeight));
        return false;
      }),
      // CodeMirror dispatches its existing chord. The observer only guards events the keymap does not filter.
      EditorView.domEventObservers({
        keydown(event) {
          nativeCommandBlocked = event.isComposing || event.keyCode === 229 || event.getModifierState('AltGraph');
        },
        compositionstart() { composition.current?.(true); },
        compositionend(_event, view) {
          composition.current?.(false);
          queueMicrotask(() => { if (editor.current === view) updateInputAssistance.current?.(); });
        },
      }),
      EditorView.domEventHandlers({
        paste(event, view) {
          if (imagePaste.current && texFile(path)) {
            const data = event.clipboardData;
            const image = Array.from(data?.files ?? []).find(file => file.type === 'image/png') ??
              Array.from(data?.items ?? []).find(item => item.kind === 'file' && item.type === 'image/png')?.getAsFile();
            if (image) {
              event.preventDefault();
              const target = sourceImageTarget(view, path, () => editor.current);
              return imagePaste.current(image, target);
            }
          }
          const location = sourceSelectionRange(view, path);
          return Boolean(location && formattedPaste.current?.(event, location));
        },
        contextmenu(event, view) {
          if (!event.target?.closest?.('.cm-latex-spelling')) return false;
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
          const choice = pos === null ? null : spellingAt(view, pos, pos);
          if (!choice || !proof.current?.(choice)) return false;
          event.preventDefault();
          return true;
        },
      }),
      EditorView.updateListener.of((update) => {
        if (!update.selectionSet && !update.docChanged) return;
        const offset = update.state.selection.main.head;
        const line = update.state.doc.lineAt(offset);
        const authorSelected = update.view.hasFocus && update.transactions.some((transaction) => transaction.isUserEvent('select'));
        const authorMoved = authorSelected || update.view.hasFocus && update.transactions.some((transaction) =>
          transaction.isUserEvent('input') || transaction.isUserEvent('delete'));
        changed.current({ path, line: line.number, column: offset - line.from + 1 }, authorMoved, authorSelected);
      }),
      themeExtension(),
      ...(tex ? [texDirection, language, sourceHighlighting, completionBehavior.current.of(completionExtension())] : []),
    ] });
    const view = new EditorView({ state, parent: container.current });
    const wheelGesture = createSourceWheelGesture();
    const wheel = (event) => requestWheelZoom(event, view, wheelGesture);
    view.scrollDOM.addEventListener('wheel', wheel, { passive: false });
    editor.current = view;
    updateLiveSyntax.current = () => {
      const enabled = eligibleForLiveSyntax && canCheckLiveSyntax();
      if (enabled === checkingLiveSyntax) return;
      checkingLiveSyntax = enabled;
      view.dispatch({ effects: syntaxBehavior.current.reconfigure(enabled ? syntaxExtension : []) });
    };
    updateInputAssistance.current = () => {
      if (view.compositionStarted) return;
      const { autoCompleteSource, autoCloseSourceBrackets } = inputPreferences.current;
      const effects = [];
      if (tex && typingCompletion !== autoCompleteSource) {
        typingCompletion = autoCompleteSource;
        if (!typingCompletion) closeCompletion(view);
        effects.push(completionBehavior.current.reconfigure(completionExtension()));
      }
      if (pairBrackets !== autoCloseSourceBrackets) {
        pairBrackets = autoCloseSourceBrackets;
        effects.push(bracketBehavior.current.reconfigure(pairBrackets ? bracketExtension : []));
      }
      if (effects.length) view.dispatch({ effects });
    };
    let lastWidth;
    const observeDividerWidth = new ResizeObserver(([{ contentRect: { width } }]) => {
      if (width === lastWidth) return;
      lastWidth = width;
      // Keep a previously visible caret in view while wrapped lines change height.
      keepDividerCaretVisible(view, dividerCaret.current);
    });
    observeDividerWidth.observe(view.scrollDOM);
    if (foldRecords.length && !deferSourceFolds(state)) {
      const effects = restoreSourceFolds(state, collaboration.binding, foldRecords);
      if (effects.length) view.dispatch({ effects });
      else saveSourceFolds(projectId, path, []);
    }
    refreshReviewMarks.current?.();
    const line = state.doc.lineAt(anchor);
    changed.current({ path, line: line.number, column: anchor - line.from + 1 });
    if (resumeTyping && document.activeElement === document.body) view.focus();
    if (saved) view.requestMeasure({ read: () => saved.top, write: (top) => { view.scrollDOM.scrollTop = top; } });
    return () => {
      composition.current?.(false);
      observeDividerWidth.disconnect();
      dividerCaret.current = null;
      view.scrollDOM.removeEventListener('wheel', wheel);
      if (view.hasFocus && text.doc && !text.doc.isDestroyed) {
        movedSelection.current = { text, path, start: collaboration.binding.toYPos(view.state.selection.main.anchor) };
      }
      if (text.doc && !text.doc.isDestroyed) memory.set(text, {
        anchor: collaboration.binding.toYPos(view.state.selection.main.head),
        top: view.scrollDOM.scrollTop,
      });
      editor.current = null;
      updateLiveSyntax.current = null;
      updateInputAssistance.current = null;
      zoomScroll.current = null;
      view.destroy();
    };
  }, [path, projectId, text, awareness, undo, memory, bibliography]);

  useEffect(() => {
    if (texFile(path)) editor.current?.dispatch({ effects: invalidateDefinitionPreview.of(null) });
  }, [definitionScope, referenceBuild, path]);

  useEffect(() => { editor.current?.dispatch({ effects: wrapping.current.reconfigure(wrap ? EditorView.lineWrapping : []) }); }, [wrap]);

  useLayoutEffect(() => {
    let stopped = false;
    let queued = false;
    function refresh() {
      const view = editor.current;
      if (!view) return;
      const threads = reviewComments?.isCurrent() ? reviewComments.threads.filter(reviewComments.isCurrentMark) : [];
      view.dispatch({ effects: projectSourceReviewMarks(view.state, path, text, threads, reviewMarkTitle, discussionTitle, formatNumber) });
    }
    function afterEdit() {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!stopped) refresh();
      });
    }
    // A file change replaces the view in a passive effect, after this scope has been installed.
    refreshReviewMarks.current = refresh;
    refresh();
    const observing = Boolean(reviewComments?.threads.length);
    if (observing) text.observe(afterEdit);
    return () => {
      stopped = true;
      refreshReviewMarks.current = null;
      if (observing) text.unobserve(afterEdit);
    };
  }, [path, text, awareness, undo, memory, bibliography, reviewComments, reviewMarkTitle, discussionTitle, formatNumber]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    const valid = spelling && spelling.draft.path === path && spelling.draft.source === view.state.doc.toString();
    const current = valid ? { ...spelling, marks: Decoration.set(spelling.hits.map(({ from, to }) => spellingMark.range(from, to))) } : null;
    view.dispatch({ effects: showSpelling.of(current) });
  }, [path, text, awareness, undo, spelling]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    const localized = compileDiagnosticTranslator(uiLocale, t);
    const engine = engineNames[diagnosticProject?.engine];
    return setSourceCompileDiagnostics(view, view.state.facet(ySyncFacet), {
      path, source: diagnosticProject?.files?.[path], issues: diagnostics,
      describe: (issue, command) => describeCompileDiagnostic(issue, command, engine, localized, formatNumber),
      graphic: issue => missingGraphicRepair(issue, diagnosticProject),
      labels: { direction, raw: t('查看原始编译日志', 'View original compile log'), ask: t('向 AI 提问', 'Ask AI'),
        image: t('项目图片', 'Project image'), preview: t('预览修改', 'Preview changes') },
      act: (action, issue, details, plan, path) => {
        const current = diagnosticContext.current;
        if (current.diagnostics === diagnostics && current.diagnosticProject === diagnosticProject) {
          current.onDiagnosticAction?.(action, issue, plan ? graphicRepairTopic(plan, path) : details, diagnosticProject);
        }
      },
    });
  }, [path, text, diagnostics, diagnosticProject, awareness, undo, bibliography, uiLocale, direction, t, formatNumber]);

  return <div className="latex-code" onKeyDownCapture={preserveInputMethod} ref={container} />;
});
