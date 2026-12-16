import { sourceScope, texDeclaration } from './authoring.js';
import { literalSource, sourceCommands, stripComment, texGroup } from './sourceSyntax.js';

const environmentName = /^[\p{L}\p{N}_.:@*-]+$/u;
const openingCommand = '\\begin';
const rawClosing = /\\end\s*\{([\p{L}\p{N}_.:@*-]+)\}/gu;

function lineStart(source, position) {
  return position === 0 ? 0 : 1 + Math.max(source.lastIndexOf('\n', position - 1), source.lastIndexOf('\r', position - 1));
}

function lineBreakAt(source, position) {
  if (source.startsWith('\r\n', position)) return '\r\n';
  if (source[position] === '\r' || source[position] === '\n') return source[position];
  return source.match(/\r\n?|\n/u)?.[0] ?? '\n';
}

function completedHeader(source, caret) {
  if (caret < source.length && !/[\r\n]/u.test(source[caret])) return null;
  const start = lineStart(source, caret);
  const line = stripComment(source.slice(start, caret));
  const prefix = /^([ \t]*)\\begin(?![A-Za-z@])/u.exec(line);
  const group = prefix && texGroup(line, prefix[0].length);
  if (!group || !environmentName.test(group.text)) return null;
  let end = group.to;
  for (;;) {
    const rest = line.slice(end).trimStart();
    if (!rest) break;
    if (rest[0] !== '[' && rest[0] !== '{') return null;
    const option = rest[0] === '[';
    const argument = texGroup(line, end, option ? '[' : '{', option ? ']' : '}');
    if (!argument) return null;
    end = argument.to;
  }
  return { start, from: start + prefix[1].length, name: group.text, indent: prefix[1] };
}

function editedOpening(source, from, to) {
  const start = lineStart(source, from);
  const prefix = source.slice(start, from);
  const brace = prefix.lastIndexOf('{');
  if (brace < 0) return null;
  const braceAt = start + brace;
  let commandEnd = braceAt;
  while (commandEnd > 0 && /[ \t\r\n]/u.test(source[commandEnd - 1])) commandEnd--;
  const commandFrom = commandEnd - openingCommand.length;
  if (commandFrom < 0 || !source.startsWith(openingCommand, commandFrom)) return null;
  const end = source.indexOf('}', to);
  const name = source.slice(braceAt + 1, end);
  if (end < 0 || !environmentName.test(name)) return null;
  return { from: commandFrom, nameFrom: braceAt + 1, nameTo: end, name };
}

function analyzeEnvironments(source) {
  const events = [];
  const declarations = [];
  function fence(kind, name, from, to) {
    events.push({ kind, name, from, nameFrom: to - name.length - 1, nameTo: to - 1 });
  }
  const code = literalSource(source.replace(/\r(?!\n)/gu, '\n'), undefined, {
    keepFencePrefix: true,
    onFenceStart: (...event) => fence('begin', ...event),
    onFenceEnd: (...event) => fence('end', ...event),
  });
  let skipUntil = 0;
  for (const command of sourceCommands(code)) {
    if (command.from < skipUntil) continue;
    const declaration = texDeclaration(code, command);
    if (declaration) {
      declarations.push({ from: command.from, to: declaration.to });
      skipUntil = declaration.to;
      continue;
    }
    if (command.name !== 'begin' && command.name !== 'end') continue;
    const group = texGroup(code, command.to);
    if (!group || !environmentName.test(group.text)) continue;
    skipUntil = group.to;
    events.push({ kind: command.name, name: group.text, from: command.from, nameFrom: group.start, nameTo: group.end });
  }
  events.sort((first, second) => first.from - second.from);

  const openings = new Map();
  const pairs = new Map();
  const conflicts = new Map();
  const unmatchedEnds = [];
  const open = [];
  let declarationIndex = 0;
  for (const event of events) {
    while (declarations[declarationIndex]?.to <= event.from) declarationIndex++;
    if (declarations[declarationIndex]?.from <= event.from) continue;
    if (event.kind === 'begin') {
      openings.set(event.from, event);
      open.push(event);
      continue;
    }
    const top = open.at(-1);
    if (top?.name === event.name) {
      open.pop();
      if (!conflicts.has(top.from)) pairs.set(top.from, event);
      continue;
    }
    for (const pending of open) {
      if (!conflicts.has(pending.from)) conflicts.set(pending.from, event);
    }
    const matching = open.findLastIndex(({ name }) => name === event.name);
    if (matching >= 0) open.length = matching;
    else unmatchedEnds.push(event);
  }
  return { code, declarations, openings, pairs, conflicts, unmatchedEnds };
}

function activeScope({ code, declarations }, position) {
  const parts = [];
  let start = 0;
  for (const declaration of declarations) {
    if (declaration.from > position) break;
    if (declaration.to > position) return null;
    parts.push(code.slice(start, declaration.from), ' '.repeat(declaration.to - declaration.from));
    start = declaration.to;
  }
  parts.push(code.slice(start, position));
  // Mask declarations without shifting the real enclosing environment offsets.
  const prefix = parts.join('');
  const scope = sourceScope(prefix, prefix.length);
  return scope && !scope.braces && !scope.conditional ? scope : null;
}

/** Plans an Enter insertion after a complete literal environment header. */
export function environmentPairInsertion(source, caret) {
  if (typeof source !== 'string' || !Number.isSafeInteger(caret) || caret < 0 || caret > source.length) return null;
  const header = completedHeader(source, caret);
  if (!header) return null;
  const current = analyzeEnvironments(source);
  const opening = current.openings.get(header.from);
  if (opening?.name !== header.name) return null;
  const scope = activeScope(current, opening.from);
  if (!scope || scope.explicitGroups) return null;

  // Omit the tentative header without moving the offsets of existing commands.
  const previous = analyzeEnvironments(source.slice(0, header.start) + ' '.repeat(caret - header.start) + source.slice(caret));
  if (scope.environmentStarts.some(from => !previous.pairs.has(from))) return null;
  const enclosing = [...previous.pairs].filter(([from, to]) => from < opening.from && to.from >= caret);
  const lostOuterPair = enclosing.some(([from]) => !current.pairs.has(from));
  const mate = current.pairs.get(opening.from);
  if (mate && (!lostOuterPair || enclosing.some(([, closing]) => closing.from < mate.from))) return null;
  const conflict = current.conflicts.get(opening.from);
  if (conflict && !enclosing.some(([, closing]) => closing.from === conflict.from)) return null;
  // A same-name orphan beyond a confirmed parent can be an authored crossing
  // closer. Leave the structure visible for the author to fix.
  if (previous.unmatchedEnds.some(end => end.name === opening.name && enclosing.some(([, closing]) => closing.from < end.from))) return null;

  const newline = lineBreakAt(source, caret);
  const inner = newline + header.indent + '  ';
  const closer = inner + newline + header.indent;
  const insert = closer + '\\end{' + header.name + '}';
  const updated = analyzeEnvironments(source.slice(0, caret) + insert + source.slice(caret));
  if (updated.pairs.get(opening.from)?.from !== caret + closer.length) return null;
  const shifted = (at) => at < caret ? at : at + insert.length;
  for (const [from, end] of previous.pairs) {
    if (updated.pairs.get(shifted(from))?.from !== shifted(end.from)) return null;
  }
  return { from: caret, insert, anchor: caret + inner.length };
}

function literalFence(name) {
  let literal = false;
  literalSource(openingCommand + '{' + name + '}', undefined, { onFenceStart() { literal = true; } });
  return literal;
}

function hasEarlierRawCloser(source, opening, mate, fencedNames) {
  // A native literal environment may read its closing delimiter before source
  // comment or inline-verb syntax is interpreted. Check its body before masking.
  const body = source.slice(opening.nameTo + 1, mate.from);
  for (const [, closingName] of body.matchAll(rawClosing)) {
    if (fencedNames.includes(closingName)) return true;
  }
  return false;
}

/** Returns the exact closing-name patch for one authored opening-name edit. */
export function environmentRenamePatch(source, { from, to, insert } = {}) {
  if (typeof source !== 'string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || to < from || to > source.length || typeof insert !== 'string') return null;
  const opener = editedOpening(source, from, to);
  if (!opener) return null;
  const name = source.slice(opener.nameFrom, from) + insert + source.slice(to, opener.nameTo);
  if (name === opener.name || !environmentName.test(name)) return null;
  const current = analyzeEnvironments(source);
  const opening = current.openings.get(opener.from);
  const mate = current.pairs.get(opener.from);
  if (!opening || opening.nameFrom !== opener.nameFrom || opening.nameTo !== opener.nameTo || !mate ||
      !activeScope(current, opening.from) || !activeScope(current, mate.from)) return null;

  // Both endpoints of an ordinary balanced pair change together. Only a
  // literal fence can change which commands are visible to the scanner.
  const fencedNames = [opening.name, name].filter(literalFence);
  if (fencedNames.length) {
    if (hasEarlierRawCloser(source, opening, mate, fencedNames)) return null;
    const updatedSource = source.slice(0, from) + insert + source.slice(to, mate.nameFrom) + name + source.slice(mate.nameTo);
    const updated = analyzeEnvironments(updatedSource);
    const shiftedMateFrom = mate.from + insert.length - (to - from);
    if (updated.pairs.get(opener.from)?.from !== shiftedMateFrom) return null;
  }
  return { from: mate.nameFrom, to: mate.nameTo, insert: name };
}
