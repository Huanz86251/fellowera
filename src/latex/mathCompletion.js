import { acceptCompletion, closeCompletion, CompletionContext, pickedCompletion, selectedCompletion, snippet } from '@codemirror/autocomplete';
import { literalSource, preamblePackagePatch, sourceCommands, texGroup } from './authoring.js';
import { mathPackages } from './compose.js';
import { mathCommandChoices, searchMathChoices } from './mathPalette.js';
import { mathBlocks } from './mathEditing.js';
import { snapshot } from './project.js';

const textCommands = new Set(['text', 'textrm', 'textsf', 'texttt', 'textnormal', 'textbf', 'textit', 'mbox', 'hbox']);
const argumentBoundaries = new Set(['begin', 'end', 'endinput', 'left', 'right', 'middle', 'limits',
  'nolimits', 'displaylimits', 'par', 'cr', 'relax']);
const choices = mathCommandChoices.map((choice) => {
  const command = sourceCommands(choice.source).next().value;
  const native = command?.from === 0 && '\\' + command.name === choice.command;
  return { choice, packages: mathPackages(choice.source), insert: snippet(choice.template), native,
    positional: native && /^[{\[]/.test(choice.source.slice(command.to).trimStart()) };
});

const starterIds = new Set(['fraction', 'root', 'sum', 'integral']);
const starters = choices.filter(({ choice }) => starterIds.has(choice.id));

function equationOption(choice, translate) {
  return {
    label: choice.command,
    detail: translate.current(choice.zh, choice.en) + (choice.slots.length ? ' · ' + choice.sample : ''),
    type: choice.slots.length ? 'function' : 'keyword',
    equationChoice: true,
  };
}

function insertSnippet(view, option, from, to, insert, undo) {
  undo.stopCapturing();
  insert(view, option, from, to);
  undo.stopCapturing();
}

function commandEnd(state, position) {
  const lineEnd = state.doc.lineAt(position).to;
  return position + (/^[\p{L}@]+/u.exec(state.sliceDoc(position, lineEnd))?.[0].length ?? 0);
}

function hasArguments(code, position) {
  return /^\s*(?:[{\[_^]|\\(?:limits|nolimits|displaylimits)(?![A-Za-z@]))/.test(code.slice(position));
}

function argumentAtom(code, position) {
  const match = /^\s*(\\([A-Za-z@]+)|[\p{L}\p{N}])/u.exec(code.slice(position));
  if (!match || argumentBoundaries.has(match[2])) return null;
  const end = position + match[0].length;
  return { start: end - match[1].length, end };
}

function keepArguments(view, option, undo, code, from, end) {
  const { state } = view;
  const command = option.label;
  const current = state.sliceDoc(from, end);
  const optional = texGroup(code, end, '[', ']');
  const afterOptional = optional?.to ?? end;
  const script = /^\s*(?:\\(?:limits|nolimits|displaylimits)(?![A-Za-z@])\s*)?[_^]/.exec(code.slice(afterOptional));
  const argument = afterOptional + (script?.[0].length ?? 0);
  const body = texGroup(code, argument) ?? argumentAtom(code, argument);
  const difference = command.length - current.length;
  const selection = body ? { anchor: body.start + difference, head: body.end + difference }
    : { anchor: from + command.length };
  undo.stopCapturing();
  view.dispatch(state.update({
    changes: current === command ? undefined : { from, to: end, insert: command },
    selection, annotations: pickedCompletion.of(option), userEvent: 'input.complete', scrollIntoView: true,
  }));
  undo.stopCapturing();
}

function textArgumentAt(body, offset) {
  for (const command of sourceCommands(body)) {
    if (command.from >= offset) break;
    if (!textCommands.has(command.name)) continue;
    const group = texGroup(body, command.to);
    if (group ? group.start <= offset && offset <= group.end : /^\s*\{/.test(body.slice(command.to, offset))) {
      return true;
    }
  }
  return false;
}

export function equationCompletion(doc, undo, translate, emptyInlineMathPair) {
  let editorDocument, code, formulas;

  function readSource(state) {
    if (editorDocument === state.doc) return;
    editorDocument = state.doc;
    const source = state.doc.toString();
    code = literalSource(source);
    formulas = mathBlocks(source, { includeUnclosed: true });
  }

  return (context, generic) => {
    const { state } = context;
    if (!state.selection.main.empty || state.selection.ranges.length !== 1) return null;
    const word = context.matchBefore(/\\[\p{L}]*/u);
    if (!word) {
      if (!emptyInlineMathPair?.(state, context.pos)) return null;
      const options = starters.map(({ choice, insert }) => ({
        ...equationOption(choice, translate),
        apply(view, option, from, to) {
          if (!emptyInlineMathPair(view.state, to) || view.state.readOnly || view.compositionStarted) {
            closeCompletion(view);
            return;
          }
          insertSnippet(view, option, from, to, insert, undo);
        },
      }));
      return { from: context.pos, options, filter: false };
    }
    const line = state.doc.lineAt(word.from);
    const priorSlashes = /\\+$/.exec(state.sliceDoc(line.from, word.from))?.[0].length ?? 0;
    if (priorSlashes % 2) return null;

    readSource(state);
    const formula = formulas.find(({ bodyFrom, bodyTo }) => word.from >= bodyFrom && word.to <= bodyTo);
    if (!formula || code.slice(word.from, word.to) !== word.text ||
        textArgumentAt(code.slice(formula.bodyFrom, formula.bodyTo), word.from - formula.bodyFrom)) return null;

    const query = word.text.slice(1);
    const named = /[^\x00-\x7f]/u.test(query);
    const matches = named && new Set(searchMathChoices(query).map(({ id }) => id));
    const attached = hasArguments(code, commandEnd(state, word.to));
    let project;
    const availability = new Map();
    const options = [];
    for (const { choice, packages, insert, native, positional } of choices) {
      if (named && !matches.has(choice.id)) continue;
      if (attached && choice.slots.length && !native) continue;
      if (packages && !availability.has(packages)) {
        project ??= snapshot(doc);
        let present = false;
        if (typeof project.files[project.main] === 'string') {
          try { present = !preamblePackagePatch(project, packages); }
          catch { /* The project preamble cannot establish these dependencies yet. */ }
        }
        availability.set(packages, present);
      }
      if (packages && !availability.get(packages)) continue;
      options.push({
        ...equationOption(choice, translate),
        boost: attached && choice.slots.length && native ? 20 : 10,
        apply(view, option, from, to) {
          readSource(view.state);
          const end = commandEnd(view.state, to);
          if (choice.slots.length && (hasArguments(code, end) || positional && argumentAtom(code, end))) {
            if (native) keepArguments(view, option, undo, code, from, end);
            else closeCompletion(view);
            return;
          }
          insertSnippet(view, option, from, end, insert, undo);
        },
      });
    }
    if (!options.length) return null;
    if (named) return { from: word.from, options, filter: false };
    return { from: word.from, options: [...options, ...generic], validFor: /^\\[A-Za-z]*$/ };
  };
}

export function acceptEquationTab(view, complete) {
  if (view.composing) return false;
  const selected = selectedCompletion(view.state);
  if (selected) {
    if (!selected.equationChoice) return false;
    if (acceptCompletion(view)) return true;
  }

  const { state } = view;
  const position = state.selection.main.head;
  const context = new CompletionContext(state, position, false);
  const word = context.matchBefore(/\\[A-Za-z]{3,}/);
  if (!word) return false;
  const tail = state.sliceDoc(position, state.doc.lineAt(position).to);
  if (/^(?:[\p{L}@]|[ \t]*[{\[_^])/u.test(tail)) return false;
  const result = complete(context, []);
  if (!result || result.from !== word.from) return false;
  const matches = result.options.filter(({ label }) => label.startsWith(word.text));
  const exact = matches.find(({ label }) => label === word.text);
  const choice = exact ?? (matches.length === 1 ? matches[0] : null);
  if (choice?.type !== 'function') return false;
  choice.apply(view, choice, word.from, position);
  return true;
}
