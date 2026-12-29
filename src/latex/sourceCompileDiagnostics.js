import { isCompositionKey } from '../shared/keyboard.js';
import { Prec, StateEffect, StateField } from '@codemirror/state';
import { EditorView, ViewPlugin, closeHoverTooltips, keymap, showTooltip, tooltips } from '@codemirror/view';
import { forEachDiagnostic, setDiagnostics, setDiagnosticsEffect } from '@codemirror/lint';
import { compileCommandMatchesSource } from './diagnosticSourceDetails.js';
import { revealSourceFoldSelection } from './sourceFolding.js';
import './source-compile-diagnostics.css';

const selectDiagnostic = StateEffect.define();
const selectedDiagnostic = StateField.define({
  create: () => null,
  update(current, transaction) {
    let result = transaction.docChanged || transaction.selection ? null : current;
    for (const effect of transaction.effects) {
      if (effect.is(setDiagnosticsEffect)) result = null;
      if (effect.is(selectDiagnostic)) result = effect.value;
    }
    return result;
  },
  provide: field => showTooltip.from(field, value => value?.tooltip ?? null),
});

function diagnosticCards(view) {
  return [...view.dom.querySelectorAll('.latex-compile-diagnostic-card')]
    .filter(card => card.closest('.cm-tooltip:not(.latex-compile-tooltip-dismissed)'));
}

function dismissNativeCards(view) {
  for (const card of diagnosticCards(view)) card.closest('.cm-tooltip')?.classList.add('latex-compile-tooltip-dismissed');
}

function dismissCards(view) {
  dismissNativeCards(view);
  view.dispatch({ effects: [closeHoverTooltips, selectDiagnostic.of(null)] });
}

function compileDiagnosticCard(view, details, labels, graphic, action) {
  const document = view.dom.ownerDocument;
  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value) node.textContent = value;
    return node;
  }
  const card = element('section', 'latex-compile-diagnostic-card');
  card.dir = labels.direction;
  card.setAttribute('aria-label', details.title);
  const title = element('strong', 'latex-compile-diagnostic-title', details.title);
  const target = graphic?.fix.expected ?? details.command;
  if (target) title.append(' ', element('bdi', 'latex-compile-diagnostic-command', target));
  const location = element('div', 'latex-compile-diagnostic-location');
  location.append(element('bdi', '', details.path), ' · ', element('span', '', details.line));
  if (details.engine) location.append(' · ', element('bdi', '', details.engine));
  const actions = element('div', 'latex-compile-diagnostic-actions');
  for (const [name, label] of [['raw', labels.raw], ['ask', labels.ask]]) {
    const button = element('button', 'latex-link-button', label);
    button.type = 'button';
    button.dataset.diagnosticAction = name;
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      action(name);
    });
    actions.append(button);
  }
  card.append(title, location, element('p', '', details.guidance));
  if (graphic) {
    const picker = element('div', 'latex-graphic-repair');
    const label = element('label', '', labels.image);
    const select = element('select');
    select.dir = 'ltr';
    select.setAttribute('aria-label', labels.image);
    for (const path of graphic.paths) {
      const option = element('option', '', path);
      option.value = path;
      select.append(option);
    }
    label.append(select);
    const button = element('button', 'latex-link-button', labels.preview);
    button.type = 'button';
    const name = element('code', '', graphic.paths[0]);
    name.dir = 'ltr';
    button.append(' ', name);
    select.addEventListener('change', () => { name.textContent = select.value; });
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      action('repair', select.value);
    });
    picker.append(label, button);
    card.append(picker);
  }
  card.append(actions);
  return card;
}

export function setSourceCompileDiagnostics(view, binding, { path, source, issues, describe, graphic, labels, act }) {
  // A gutter hover can fire after its marker was removed. Invalidate both
  // pending renders and their actions when this compilation is superseded.
  let active = true;
  const diagnostics = [];
  if (typeof source === 'string' && binding?.positions.source === source) {
    const state = view.state;
    for (const issue of issues) {
      if (issue.severity === 'info' || issue.path !== path || !Number.isSafeInteger(issue.line) || issue.line < 1 || issue.line > state.doc.lines) continue;
      const row = state.doc.line(issue.line);
      let { from, to } = row;
      let command;
      if (issue.commandLocation && compileCommandMatchesSource(issue, { [path]: source })) {
        const start = binding.positions.editor(issue.commandLocation.offset);
        const end = binding.positions.editor(issue.commandLocation.offset + issue.commandLocation.command.length);
        if (start >= row.from && end <= row.to && state.sliceDoc(start, end) === issue.commandLocation.command) {
          command = issue.commandLocation.command;
          from = start;
          to = end;
        }
      }
      const details = describe(issue, command);
      diagnostics.push({
        from, to, severity: issue.severity, message: issue.message,
        renderMessage: editor => {
          if (!active || binding.positions.source !== source) {
            const expired = editor.dom.ownerDocument.createElement('span');
            expired.className = 'latex-compile-tooltip-dismissed';
            return expired;
          }
          const plan = graphic?.(issue);
          return compileDiagnosticCard(editor, details, labels, plan, (action, choice) => {
            if (!active || binding.positions.source !== source) return;
            dismissCards(editor);
            act(action, issue, details, choice ? plan : null, choice);
          });
        },
      });
    }
  }
  dismissNativeCards(view);
  view.dispatch(setDiagnostics(view.state, diagnostics));
  return () => { active = false; };
}

function moveDiagnostic(view, direction) {
  const { state } = view;
  const ranges = [];
  forEachDiagnostic(state, (diagnostic, from, to) => ranges.push({ diagnostic, from, to }));
  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  const errors = ranges.filter(({ diagnostic }) => diagnostic.severity === 'error');
  const entries = errors.length ? errors : ranges;
  if (!entries.length) return false;
  const selected = state.field(selectedDiagnostic)?.diagnostic;
  const { head } = state.selection.main;
  const current = entries.findIndex(({ diagnostic }) => diagnostic === selected);
  const next = current >= 0 ? entries[(current + direction + entries.length) % entries.length] : direction > 0
    ? entries.find(({ from }) => from >= head) ?? entries[0]
    : entries.findLast(({ to }) => to < head) ?? entries.at(-1);
  const { from, to, diagnostic } = next;
  const tooltip = { pos: from, end: to, above: true, create: () => ({ dom: diagnostic.renderMessage(view) }) };
  dismissNativeCards(view);
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: [...revealSourceFoldSelection(state, from, to), closeHoverTooltips, selectDiagnostic.of({ diagnostic, tooltip })],
    scrollIntoView: true,
  });
  return true;
}

// The toolbar and diagnostics drawer can cover a tooltip positioned
// against the viewport, especially for errors in the first few lines.
function sourceTooltipSpace(view) {
  const pane = view.scrollDOM.getBoundingClientRect();
  const viewport = view.dom.ownerDocument.documentElement;
  return {
    top: Math.max(0, pane.top), bottom: Math.min(viewport.clientHeight, pane.bottom),
    left: Math.max(0, pane.left), right: Math.min(viewport.clientWidth, pane.right),
  };
}

export function sourceCompileDiagnostics({ shortcutAllowed }) {
  const move = direction => view => shortcutAllowed() && !view.compositionStarted && moveDiagnostic(view, direction);
  const closeOnEscape = ViewPlugin.fromClass(class {
    constructor(view) {
      this.dom = view.dom;
      this.escape = event => {
        if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event)) return;
        const cards = diagnosticCards(view);
        if (!cards.length) return;
        const onAction = cards.some(card => card.contains(this.dom.ownerDocument.activeElement));
        if (!onAction && !view.hasFocus) return;
        event.preventDefault();
        event.stopPropagation();
        dismissCards(view);
        if (onAction) view.focus();
      };
      this.dom.addEventListener('keydown', this.escape, true);
    }
    destroy() { this.dom.removeEventListener('keydown', this.escape, true); }
  });

  return [
    tooltips({ tooltipSpace: sourceTooltipSpace }), selectedDiagnostic, closeOnEscape,
    Prec.high(keymap.of([
      { key: 'F8', run: move(1), shift: move(-1) },
      { key: 'Tab', run: view => {
        if (!view.state.field(selectedDiagnostic) || !shortcutAllowed() || view.compositionStarted) return false;
        const control = diagnosticCards(view).at(-1)?.querySelector('select, button');
        control?.focus();
        return Boolean(control);
      } },
    ])),
  ];
}
