import { alignmentRowStart, assetInsertion, findReferences, literalReplacement, literalSource, plainText, sourceCommands, sourcePoint, sourceScope, texDeclaration, texGroup, textEnvironments, textWrappers, withPreamblePackages } from './authoring.js';
import { mathBlocks } from './mathEditing.js';
import { documentFiles, texInputPath } from './structure.js';

const simpleMath = new Set([undefined, 'math', 'displaymath', 'equation*']);
const unwrappedMath = new Set([...simpleMath, 'equation']);
const cellEnvironments = new Set(['tabular', 'tabular*', 'tabularx', 'longtable']);
const inlinePlacementOnly = 'Use inline math at this location. Keep the formula inside \\(...\\) or $...$.';
const equationMetadata = '\\\\(?:label|tag\\*?)\\s*\\{[^{}\\\\%$\\r\\n]+\\}';
const leadingEquationMetadata = new RegExp('^(?:\\s|' + equationMetadata + ')*');
const trailingEquationMetadata = new RegExp('(?:\\s|' + equationMetadata + ')*$');
const sourceOnlyMathCommands = /\\(?:label|tag|notag|nonumber|ref|eqref|pageref|cite|input|include|endinput|def|newcommand|renewcommand|let|href|url|htmlData|htmlClass|htmlStyle|htmlId)\b/;
// MathLive uses an empty argument for its editable atoms. The source draft marks
// those atoms with a template argument so native commands stay independent.
const mathDraftArgument = '#?';
export const formulaDraftMarker = '\\placeholder{' + mathDraftArgument + '}';

export function paragraphSource(value, { preserveSpaces = false } = {}) {
  const text = value.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
  if (!text.trim()) throw new Error('Enter some text first.');
  return text.split(/\n(?:[ \t]*\n)+/).map((paragraph) => literalReplacement({ kind: 'paragraph', preserveSpaces }, paragraph)).join('\n\n');
}

export function formulaBody(value) {
  const source = value.trim();
  const range = wrappedFormula(source);
  return range && unwrappedMath.has(range.environment) ? source.slice(range.bodyFrom, range.bodyTo).trim() : source;
}

function wrappedFormula(source) {
  if (!/^(?:\$|\\\[|\\\(|\\begin\b)/.test(source)) return null;
  return mathBlocks(source).find(({ from, to }) => from === 0 && to === source.length) ?? null;
}

function* mathPlaceholders(value) {
  const code = literalSource(value);
  for (const { name, from, to } of sourceCommands(code)) {
    if (name !== 'placeholder') continue;
    const group = texGroup(code, to);
    yield { from, to: group?.to ?? to, argument: group?.text.trim() };
  }
}

function rewriteMathSlots(value, slots, argument) {
  let result = '', copiedTo = 0;
  for (const { from, to } of slots) {
    result += value.slice(copiedTo, from) + '\\placeholder{' + argument + '}';
    copiedTo = to;
  }
  return result + value.slice(copiedTo);
}

export function formulaDraftSlots(value) {
  return [...mathPlaceholders(value)].filter(({ argument }) => argument === mathDraftArgument);
}

export function visualMathSlotCount(value) {
  return [...mathPlaceholders(value)].filter(({ argument }) => argument === '').length;
}

export function visualFormulaSource(body) {
  const slots = [...mathPlaceholders(body)].filter(({ argument }) => argument === '');
  return rewriteMathSlots(body, slots, mathDraftArgument);
}

export function visualFormulaDraft(value, { requireWrapper = false } = {}) {
  const source = value.trim();
  if (source.length > 7000) return null;
  const pack = wrappedFormula(source);
  if (pack ? !unwrappedMath.has(pack.environment) : requireWrapper || mathBlocks(source, { includeUnclosed: true }).length) return null;
  const offset = value.indexOf(source);
  const start = offset + (pack?.bodyFrom ?? 0);
  const end = offset + (pack?.bodyTo ?? source.length);
  const inner = value.slice(start, end);
  const from = start + leadingEquationMetadata.exec(inner)[0].length;
  const to = end - trailingEquationMetadata.exec(value.slice(from, end))[0].length;
  const body = value.slice(from, to);
  if (literalSource(body) !== body || sourceOnlyMathCommands.test(body) || /\n[ \t\r]*\n/.test(body)) return null;
  const slots = [...mathPlaceholders(body)];
  if (slots.some(({ argument }) => argument !== mathDraftArgument)) return null;
  const expression = rewriteMathSlots(body, slots, '');
  return expression.length <= 6000 ? { body: expression, before: value.slice(0, from), after: value.slice(to) } : null;
}

function matrixSourceBounds(value, requireWrapper) {
  const source = value.trim();
  const wrapper = wrappedFormula(source);
  if (!wrapper) return requireWrapper || mathBlocks(source, { includeUnclosed: true }).length
    ? null : { from: 0, to: value.length };
  const offset = value.indexOf(source);
  return { from: offset + wrapper.bodyFrom, to: offset + wrapper.bodyTo };
}

function matrixSourceSyntax(value) {
  const masks = [], commands = [], pairs = [], open = [];
  const code = literalSource(value, (from, to) => masks.push({ from, to }));
  for (const { name, from, to } of sourceCommands(code)) {
    let end = to + Number(code[to] === '*');
    let delimiter = '';
    if (name === '\\' || /^(?:sqrt|cite)$/.test(name)) end = texGroup(code, end, '[', ']')?.to ?? end;
    if (/^(?:begin|end|label|tag|ref|eqref|cite|text[a-z]*|operatorname|placeholder|sqrt|mathrm|mathit|mathbb|mathbf|mathcal|mbox)$/.test(name)) {
      end = texGroup(code, end)?.to ?? end;
    } else if (/^(?:frac|dfrac|tfrac|binom|dbinom|tbinom|overset|underset)$/.test(name)) {
      const first = texGroup(code, end);
      if (first) end = texGroup(code, first.to)?.to ?? first.to;
    } else if (/^(?:left|right|middle|big[lrm]?|Big[lrm]?|bigg[lrm]?|Bigg[lrm]?)$/.test(name)) {
      delimiter = /^\s*(?:\\[A-Za-z@]+|\\[^\n]|\S)/u.exec(code.slice(end))?.[0] ?? '';
      end += delimiter.length;
    }

    const token = { name, from, to: end, delimiter };
    commands.push(token);
    if (name === 'left') {
      const pair = { left: token, right: null };
      pairs.push(pair);
      open.push(pair);
      token.pair = pair;
    } else if (name === 'right' || name === 'middle') {
      const pair = name === 'right' ? open.pop() : open.at(-1);
      token.pair = pair;
      if (pair && name === 'right') pair.right = token;
    }
  }
  return { value, code, masks, commands, pairs };
}

function matrixSelectionIssue(syntax, bounds, { from, to }) {
  if (!bounds || from < bounds.from || to > bounds.to) return { kind: 'body' };
  const cuts = (span) => span.from < from && from < span.to || span.from < to && to < span.to;
  const touches = (span) => cuts(span) || from < span.to && span.from < to;
  const { code, masks, commands, pairs } = syntax;
  if (masks.some(touches)) return { kind: 'literal' };
  const metadata = commands.find((token) => ['label', 'tag', 'notag', 'nonumber'].includes(token.name) && touches(token));
  if (metadata) return { kind: 'metadata', command: '\\' + metadata.name };

  const cut = commands.find(cuts);
  const orphan = commands.find(({ name, from: start, pair }) => name === 'right' && start < to && !pair);
  if (orphan || cut?.name === 'middle' && !cut.pair) return { kind: 'unmatched', command: '\\' + (orphan ?? cut).name };
  if (cut && !cut.pair) return { kind: 'command', command: '\\' + cut.name };
  const crossed = pairs.filter((pair) => {
    if (cut?.pair === pair) return true;
    const inside = (offset) => pair.left.from < offset && offset <= (pair.right?.from ?? Infinity);
    return inside(from) !== inside(to);
  });
  if (crossed.length) {
    const incomplete = crossed.find(({ left, right }) => !left.delimiter || !right?.delimiter);
    if (incomplete) return { kind: 'unmatched', command: '\\' + incomplete.left.name };
    return { kind: 'fence', crossed };
  }

  const start = sourceScope(code, from), end = sourceScope(code, to);
  if (!start || !end || start.conditional || end.conditional || start.braces || end.braces ||
      start.environmentStarts.join(',') !== end.environmentStarts.join(',')) return { kind: 'group' };
  if (start.alignmentCell !== end.alignmentCell) return { kind: 'alignment' };
  if (/(?:^|[^\\])(?:\\\\)*[_^]\s*$/.test(code.slice(0, from))) return { kind: 'script' };
  return null;
}

function matrixSelectionTarget(value, { from, to }) {
  return { from, to, text: value.slice(from, to) };
}

function fenceSelectionOptions(syntax, bounds, selection, crossed) {
  const { value } = syntax;
  const options = [];
  function suggest(kind, from, to) {
    const range = { from, to };
    const issue = matrixSelectionIssue(syntax, bounds, range);
    if (!issue) options.push({ kind, target: matrixSelectionTarget(value, range) });
    return issue;
  }

  const [{ left, right }] = crossed;
  const withinPair = crossed.length === 1 && left.from <= selection.from && selection.to <= right.to;
  if (withinPair) suggest('inside', left.to, right.from);
  const from = Math.min(selection.from, ...crossed.map(({ left }) => left.from));
  const to = Math.max(selection.to, ...crossed.map(({ right }) => right.to));
  const issue = suggest(withinPair ? 'whole' : 'expand', from, to);
  const fences = crossed.slice(0, 2).map(({ left, right }) =>
    value.slice(left.from, left.to).trim().replace(/\s+/g, ' ') + ' … ' + value.slice(right.from, right.to).trim().replace(/\s+/g, ' '));
  const blocked = !options.length && issue?.kind !== 'fence' ? issue : null;
  return { kind: 'fence', fences, moreFences: crossed.length - fences.length, options, blocked };
}

export function matrixInsertionPlan(value, selection, requireWrapper = false) {
  const { from, to } = selection ?? {};
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > value.length) {
    return { issue: { kind: 'selection' } };
  }
  const bounds = matrixSourceBounds(value, requireWrapper);
  const syntax = matrixSourceSyntax(value);
  const issue = matrixSelectionIssue(syntax, bounds, selection);
  if (!issue) return { target: matrixSelectionTarget(value, selection) };
  return { issue: issue.kind === 'fence' ? fenceSelectionOptions(syntax, bounds, selection, issue.crossed) : issue };
}

const unaryMathCommands = new Set(['sqrt', 'vec', 'hat', 'widehat', 'bar', 'dot', 'ddot', 'tilde', 'widetilde',
  'overline', 'underline', 'overbrace', 'underbrace', 'mathrm', 'mathbf', 'mathit', 'mathcal', 'mathbb', 'mathsf',
  'mathtt', 'text', 'textnormal', 'textrm', 'textbf', 'textit', 'boxed', 'operatorname']);
const binaryMathCommands = new Set(['frac', 'dfrac', 'tfrac', 'binom', 'dbinom', 'tbinom', 'overset', 'underset', 'stackrel']);
const mathArgumentToken = /^(?:\\(?:[A-Za-z@]+|[^\n])|[^\s\\}^_&])/u;
const mathArgumentBoundary = /^(?:\\\\|\\(?:cr|crcr|tabularnewline|end))$/;

function mathArgumentRange(source, at, limit) {
  const next = source.slice(at, limit).trimStart();
  const from = limit - next.length;
  if (next.startsWith('{')) {
    const group = texGroup(source, from);
    if (group && group.to <= limit) return { from, to: group.to };
    return null;
  }
  const token = mathArgumentToken.exec(next)?.[0];
  return token && !mathArgumentBoundary.test(token) ? { from, to: from + token.length } : null;
}

export function formulaArgumentIssue(source) {
  // Skip TeX control words and symbols before looking for a script without an atom.
  const scriptTokens = /\\(?:[A-Za-z@]+|[^\n])|([_^])(?=\s*(?:[}^_&]|\\(?:\\|(?:crcr|cr|tabularnewline|end)(?![A-Za-z@]))|$))/g;
  for (const match of source.matchAll(scriptTokens)) {
    if (match[1]) return { kind: match[1] === '^' ? 'superscript' : 'subscript', at: match.index + 1 };
  }
  // Project commands can accept their own arguments. Check the standard template commands here.
  const argumentLimits = new Map();
  for (const { name, from, to } of sourceCommands(source)) {
    const count = binaryMathCommands.has(name) ? 2 : unaryMathCommands.has(name) ? 1 : 0;
    if (!count) continue;
    const limit = argumentLimits.get(from) ?? source.length;
    const tail = source.slice(to, limit).trimStart();
    let at = to;
    if (name === 'sqrt' && tail.startsWith('[')) {
      const rootIndex = texGroup(source, to, '[', ']');
      if (!rootIndex || rootIndex.to > limit) return { kind: 'argument', at, command: name };
      at = rootIndex.to;
    }
    if (name === 'operatorname' && tail.startsWith('*')) at = limit - tail.length + 1;
    for (let argument = 0; argument < count; argument++) {
      const range = mathArgumentRange(source, at, limit);
      if (!range) return { kind: 'argument', at, command: name };
      // An unbraced control-sequence argument is one token in TeX.
      if (source[range.from] === '\\') argumentLimits.set(range.from, range.to);
      at = range.to;
    }
  }
  return null;
}

export function fillMathParameters(choice, values) {
  let source = '', copied = 0;
  const ranges = [];
  for (const [index, { from, to }] of choice.slots.entries()) {
    const value = values[index]?.trim();
    if (!value) return { index, issue: 'empty' };
    const code = literalSource(value);
    const scope = sourceScope(code, code.length);
    if (code !== value || !scope || scope.braces || scope.conditional || scope.explicitGroups ||
        scope.environments.length || scope.alignmentCell !== -1 ||
        texGroup('{' + value + '}', 0)?.to !== value.length + 2 ||
        mathBlocks(code, { includeUnclosed: true }).length) return { index, issue: 'expression' };
    const problem = formulaArgumentIssue(values[index]);
    if (problem) {
      const { kind, ...location } = problem;
      return { index, issue: kind, ...location };
    }
    const fixed = choice.source.slice(copied, from);
    const inserted = fixed.trimEnd().endsWith('\\\\') ? alignmentRowStart(value) : value;
    source += fixed + inserted;
    ranges.push({ from: source.length - value.length, to: source.length,
      inputFrom: values[index].length - values[index].trimStart().length });
    copied = to;
  }
  return { source: source + choice.source.slice(copied), ranges };
}

function macroTokens(value) {
  return [...value.matchAll(/\\(?:[A-Za-z@]+|[^\r\n])|[^\s]/gu)];
}

function expansionToken(excerpt) {
  const rows = typeof excerpt === 'string' ? excerpt.split('\n') : [];
  const frame = /^(\\[A-Za-z@]+)\s*(.*?)\s*->(.*)$/.exec(rows[1] ?? '');
  if (!frame) return null;
  const [, name, parameters, start] = frame;
  const first = macroTokens(start);
  if (!/^\\[A-Za-z@]+$/.test(first.at(-1)?.[0] ?? '')) return null;
  const continuation = [];
  for (const row of rows.slice(2)) {
    if (!/^[ \t]+\S/.test(row)) break;
    continuation.push(row);
  }
  if ([start, ...continuation].some((row) => /^(?:\s*\.\.\.)|\.\.\.\s*$/.test(row))) return null;
  return { name, parameters, tokenIndex: first.length - 1, body: macroTokens([start, ...continuation].join(' ')) };
}

const classicMacroBinding = /^(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|def|gdef|edef|xdef)$/;
const otherMacroBinding = /^(?:let|futurelet|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand|(?:New|Renew|Declare)CommandCopy|DeclareMathOperator|DeclareTextCommand(?:Default)?|LetLtxMacro|(?:new|renew|provide)robustcmd)$/;
const namedMacroBinding = /^(?:@namedef|cs(?:def|edef|gdef|xdef|let|letcs|undef))$/;
const localMacroSource = /\.(?:sty|cls|ltx|cfg|def)$/i;
const opaqueMacroInput = /^(?:import|subimport|subfile(?:include)?|InputIfFileExists|scantokens|directlua|latelua)$/;

function expl3Binding(code, command) {
  if (command.name !== 'cs') return null;
  // Source commands stop at an underscore even inside ExplSyntaxOn.
  const operation = /_(?:(?:new|set|gset)(?:_[a-z]+)*|g?undefine):([Nc])[A-Za-z]*/y;
  operation.lastIndex = command.to;
  const match = operation.exec(code);
  return match && { end: operation.lastIndex, named: match[1] === 'c' };
}

function bindingTarget(code, end, named) {
  const at = end + Number(code[end] === '*');
  const group = texGroup(code, at);
  const name = group?.text.trim();
  if (named) return /^[A-Za-z0-9@:_]+$/.test(name ?? '') ? '\\' + name : null;
  if (group) return /^\\(?:[A-Za-z@:_]+|[^\r\n])$/.test(name) ? name : null;
  const operand = /\s*(\\(?:[A-Za-z@:_]+|[^\r\n]))/y;
  operand.lastIndex = at;
  return operand.exec(code)?.[1];
}

function unknownMacroInput(project, code, command) {
  if (opaqueMacroInput.test(command.name)) return true;
  if (command.name !== 'input' && command.name !== 'include') return false;
  const group = texGroup(code, command.to);
  return !group || !texInputPath(project.main, group.text);
}

export function matchingMacroSource(project, issue) {
  const expansion = expansionToken(issue?.compileExcerpt);
  if (!issue?.path || !expansion) return null;
  const sources = new Map();
  const codeFor = (path) => {
    if (!sources.has(path)) sources.set(path, literalSource(project.files[path]));
    return sources.get(path);
  };
  const documents = new Set(documentFiles(project, codeFor));
  const possibleBindings = new Set([
    ...documents, ...Object.keys(project.files).filter((path) => localMacroSource.test(path) && typeof project.files[path] === 'string'),
  ]);
  let found = null;
  for (const path of possibleBindings) {
    const documentInput = documents.has(path);
    const code = codeFor(path);
    let skip = 0;
    for (const command of sourceCommands(code)) {
      if (unknownMacroInput(project, code, command)) return null;
      const classic = classicMacroBinding.test(command.name);
      const expl3 = expl3Binding(code, command);
      const named = expl3?.named || namedMacroBinding.test(command.name);
      const other = expl3 || named || otherMacroBinding.test(command.name);
      const isBinding = classic || other;
      const target = isBinding && bindingTarget(code, expl3?.end ?? command.to, named);
      // A binding can keep the same printed name and replacement. Computed
      // names, nested declarations and local style rebindings prevent attribution.
      if (isBinding && (!target || target === '\\csname' || target === '\\expandafter' ||
          (target === expansion.name && (other || !documentInput || command.from < skip)))) return null;
      if (!documentInput || command.from < skip) continue;
      const declaration = texDeclaration(code, command);
      if (!declaration) {
        if (target === expansion.name) return null;
        continue;
      }
      skip = declaration.to;
      if (declaration.environment || declaration.name !== expansion.name) continue;
      if (found) return null;
      const scope = sourceScope(code, command.from);
      if (!scope || scope.braces || scope.conditional || scope.explicitGroups ||
          scope.environments.some((environment) => environment !== 'document') ||
          declaration.parameters === undefined ||
          declaration.parameters.replace(/\s+/g, '') !== expansion.parameters.replace(/\s+/g, '')) return null;
      const body = macroTokens(declaration.body.text);
      if (body.length !== expansion.body.length || body.some((token, index) => token[0] !== expansion.body[index][0])) return null;
      const token = body[expansion.tokenIndex];
      const value = project.files[path];
      const from = declaration.body.start + token.index;
      const { line } = sourcePoint(value, from);
      found = { name: expansion.name, command: token[0], path, line, value, range: { from, to: from + token[0].length } };
    }
  }
  return found;
}

export function formulaParameterCorrection(change, candidate, prepared, issue) {
  const location = issue?.commandLocation;
  if (!location || !prepared || issue.path !== change.path) return null;
  const { command, offset } = location;
  const source = candidate.files[issue.path];
  const edits = change.changes[issue.path];
  if (typeof source !== 'string' || !edits?.length || source.slice(offset, offset + command.length) !== command) return null;
  // ApplySourcePatches applies equal offsets in their original order, so the
  // final inserted pieces at the same offset appear in reverse order.
  const patches = [...edits].sort((left, right) => right.from - left.from).reverse();
  let shift = 0;
  for (const patch of patches) {
    const start = patch.from + shift;
    shift += patch.insert.length - (patch.to - patch.from);
    const relative = offset - start;
    if (relative < 0 || relative + command.length > patch.insert.length ||
        source.slice(start, start + patch.insert.length) !== patch.insert) continue;
    const occurrence = patch.insert.lastIndexOf(prepared.source, relative);
    if (occurrence < 0 || relative + command.length > occurrence + prepared.source.length) continue;
    const earlier = occurrence > 0 ? patch.insert.lastIndexOf(prepared.source, occurrence - 1) : -1;
    if (earlier !== -1 && relative + command.length <= earlier + prepared.source.length) return null;
    const at = relative - occurrence;
    const index = prepared.ranges.findIndex(({ from, to }) => from <= at && at + command.length <= to);
    if (index < 0) return null;
    const range = prepared.ranges[index];
    const from = range.inputFrom + at - range.from;
    const to = from + command.length;
    if (prepared.values[index].slice(from, to) === command) return { index, from, to };
  }
  return null;
}

export function formulaSource(value, numbered, key, files = {}) {
  const body = formulaBody(value);
  if (!body || /^(?:\$|\\\[|\\\(|\\begin\s*\{(?:align\*?|alignat\*?|gather\*?|equation\*?|flalign\*?|multline\*?)\})/.test(body)) {
    throw new Error('Enter the math that belongs inside one displayed formula.');
  }
  const label = numbered ? key.trim() : '';
  if (label && !/^[\w:.-]{1,80}$/.test(label)) throw new Error('Use letters, digits, colon, dots or hyphens in the reference key.');
  if (label && findReferences(files).some(({ kind, name }) => kind === 'ref' && name === label)) {
    throw new Error('This reference key is already in the project.');
  }

  const lines = numbered
    ? ['\\begin{equation}', label && '\\label{' + label + '}', body, '\\end{equation}']
    : ['\\[', body, '\\]'];
  return { snippet: lines.filter(Boolean).join('\n'), neededPackage: mathPackages(body) };
}

export function inlineFormulaSource(value) {
  const body = formulaBody(value);
  if (!body || /\n[ \t\r]*\n/.test(body) || /\\(?:label|tag|notag|nonumber)\b/.test(literalSource(body)) ||
      mathBlocks(body, { includeUnclosed: true }).length) {
    throw new Error('Enter one inline math expression without numbering or paragraph breaks.');
  }
  const snippet = '\\(' + body + '\\)';
  if (!wrappedFormula(snippet)) throw new Error('Keep the inline closing delimiter out of comments.');
  return { snippet, neededPackage: mathPackages(body) };
}

export function simpleFormulaMode(value) {
  const source = value.trim();
  const range = wrappedFormula(source);
  if (!range || !simpleMath.has(range.environment) || /\\(?:label|tag|notag|nonumber|refstepcounter)\b/.test(literalSource(source))) return null;
  return range.display ? 'display' : 'inline';
}

export function convertFormulaMode(value, mode) {
  if (!simpleFormulaMode(value)) throw new Error('Choose a single unnumbered formula to change its placement.');
  return (mode === 'inline' ? inlineFormulaSource(value) : formulaSource(value, false, '')).snippet;
}

function mathTextPosition(project, path, code, from, to) {
  const before = sourceScope(code, from);
  const after = sourceScope(code, to);
  if (!before || !after || before.conditional || after.conditional || before.braces !== after.braces ||
      before.environments.join('\n') !== after.environments.join('\n') ||
      before.environments.some((name) => !textEnvironments.has(name)) ||
      path === project.main && before.environments[0] !== 'document') return null;
  let textGroups = 0;
  for (const command of sourceCommands(code)) {
    if (command.from > to) break;
    if ([from, to].some((at) => command.from < at && at < command.to)) return null;
    if (!/^[A-Za-z@]+$/.test(command.name)) continue;
    if ([from, to].includes(command.to)) return null;
    const next = command.to + Number(code[command.to] === '*');
    let offset = next;
    let option;
    while ((option = texGroup(code, offset, '[', ']'))) {
      if ([from, to].some((at) => offset <= at && at < option.to)) return null;
      offset = option.to;
    }
    if (!textWrappers.has(command.name)) continue;
    const group = texGroup(code, offset);
    if (group && group.start <= from && to <= group.end) textGroups++;
  }
  if (textGroups !== before.braces || from === to && /^[ \t]*[\[{]/.test(code.slice(from))) return null;
  const cell = before.environments.some((name) => cellEnvironments.has(name));
  if (cell && (/(?:^|[^\\])(?:\\\\)*&/.test(code.slice(from, to)) ||
      [...sourceCommands(code.slice(from, to))].some(({ name }) => name === '\\'))) return null;
  return { display: !textGroups && !cell, block: !textGroups && before.environments.every((name) => name === 'document') };
}

function sourceTextRange(project, location) {
  const { path } = location ?? {};
  if (!/\.tex$/i.test(path ?? '')) return null;
  const source = project.files[path];
  const { from, to } = location ?? {};
  if (typeof source !== 'string' || !Number.isInteger(from) || !Number.isInteger(to) ||
      from < 0 || to < from || to > source.length) return null;
  const masks = [];
  const code = literalSource(source, (start, end) => masks.push({ from: start, to: end }));
  const overlaps = (range) => from === to ? range.from < from && from < range.to : range.from < to && from < range.to;
  if (masks.some(overlaps)) return null;
  const ranges = mathBlocks(source, { includeUnclosed: true });
  const formula = ranges.find(overlaps);
  return { path, from, to, source, code, formula };
}

export function sourceProseTarget(project, location) {
  const range = sourceTextRange(project, location);
  if (!range || range.formula) return null;
  const { path, from, to, source, code } = range;
  if (from !== to && plainText(source.slice(from, to)) === null) return null;
  const position = mathTextPosition(project, path, code, from, to);
  return position && { path, from, to, source, block: position.block };
}

export function sourceFormulaTarget(project, location) {
  const range = sourceTextRange(project, location);
  if (!range) return null;
  const { path, source, code, formula } = range;
  let { from, to } = range;
  if (formula) {
    if (formula.kind !== 'formula' || formula.from > from || formula.to < to) return null;
    const position = mathTextPosition(project, path, code, formula.from, formula.to);
    return { existing: { ...formula, path }, display: Boolean(position?.display),
      selection: { start: from - formula.from, end: to - formula.from } };
  }

  const selection = source.slice(from, to);
  if (/[\n\r%$]|\\(?:begin|end|input|include|endinput|label|caption|section|chapter|usepackage|newcommand)\b/.test(selection)) return null;
  from += /^[ \t]*/.exec(selection)[0].length;
  to = Math.max(from, to - /[ \t]*$/.exec(selection)[0].length);
  const position = mathTextPosition(project, path, code, from, to);
  if (!position) return null;
  return { anchor: { path, from, to, source }, initial: source.slice(from, to), display: position.display };
}

function focusAfterFormula(project, plan) {
  const { path } = plan;
  const [patch, ...preamble] = plan.changes[path];
  let prefix = project.files[path].slice(0, patch.from) + patch.insert;
  for (const addition of preamble) {
    if (addition.from <= patch.from) prefix = prefix.slice(0, addition.from) + addition.insert + prefix.slice(addition.to);
  }
  return { ...plan, focus: { path, ...sourcePoint(prefix, prefix.length) } };
}

export function assetFormulaInsertion(project, location, { snippet, neededPackage }) {
  return focusAfterFormula(project, assetInsertion(project, location, snippet, neededPackage));
}

export function sourceFormulaInsertion(project, anchor, { snippet, neededPackage }, mode) {
  const { path, from, to, source } = anchor;
  const target = sourceFormulaTarget(project, anchor);
  if (project.files[path] !== source || !target?.anchor || mode !== 'inline' && !target.display) {
    throw new Error('Place the source cursor in a current TeX text location for this formula.');
  }
  const inline = mode === 'inline';
  const insert = inline ? snippet : '\n\n' + snippet + '\n\n';
  const start = sourcePoint(source, from);
  const patch = { from, to, insert };
  const plan = withPreamblePackages(project, { path, line: start.line,
    changes: { [path]: [patch] } }, neededPackage);
  return focusAfterFormula(project, plan);
}

const amsMathEnvironments = new Set(['aligned', 'alignedat', 'gathered', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix']);
const amsMathCommands = new Set(['dfrac', 'tfrac', 'binom', 'text', 'boxed', 'substack', 'operatorname',
  'underset', 'overset', 'lVert', 'rVert', 'iint', 'iiint']);

export function mathPackages(value) {
  const code = literalSource(value);
  let math = false;
  let symbols = false;
  for (const { name, to } of sourceCommands(code)) {
    math ||= amsMathCommands.has(name) || (name === 'begin' && amsMathEnvironments.has(texGroup(code, to)?.text));
    symbols ||= name === 'mathbb' || name === 'mathfrak';
    if (math && symbols) break;
  }
  return [math && 'amsmath', symbols && 'amssymb'].filter(Boolean).join(',');
}

export function formulaPreviewBody(value) {
  let body = formulaBody(value).replace(/\\label\s*\{[^{}]*\}/g, '').trim();
  const block = /^\\begin\s*\{(align|alignat|gather|multline|flalign)(\*?)\}([\s\S]+)\\end\s*\{\1\2\}$/.exec(body);
  if (block) {
    const environment = ['gather', 'multline'].includes(block[1]) ? 'gathered' : block[1] === 'alignat' ? 'alignedat' : 'aligned';
    body = '\\begin{' + environment + '}' + block[3] + '\\end{' + environment + '}';
  }
  return body;
}

export function formulaEditPlan(project, target, value) {
  const snippet = value.trim();
  const next = wrappedFormula(snippet);
  if (!next) {
    throw new Error('Keep the formula inside its math delimiters or equation environment.');
  }
  const source = project.files[target.path];
  if (source.slice(target.from, target.to) !== target.text) throw new Error('The original formula has changed.');
  if (next.display && wrappedFormula(target.text)?.display === false &&
      !mathTextPosition(project, target.path, literalSource(source), target.from, target.to)?.display) {
    throw new Error(inlinePlacementOnly);
  }
  return withPreamblePackages(project, {
    path: target.path, line: target.line,
    changes: { [target.path]: [{ from: target.from, to: target.to, insert: snippet }] },
  }, mathPackages(snippet));
}

export function formulaEditIssue(failure, t, draft) {
  if (failure.message !== inlinePlacementOnly) return { message: failure.message };
  const issue = { message: t('请在此处使用行内公式。用 \\(...\\) 或 $...$ 包住公式。', inlinePlacementOnly) };
  if (simpleFormulaMode(draft) === 'display') {
    try { issue.inline = convertFormulaMode(draft, 'inline'); }
    catch { /* The editable source is available for expressions that require manual conversion. */ }
  }
  return issue;
}
