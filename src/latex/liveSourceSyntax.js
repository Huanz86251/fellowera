import { texGroup } from './sourceSyntax.js';

export const maxLiveSourceSyntaxUnits = 128 * 1024;
export const maxLiveSourceSyntaxIssues = 20;

const maxDepth = 256;
const maxNameUnits = 128;
const environmentName = /^[\p{L}\p{N}_.:@*-]+$/u;
const literalEnvironments = new Set(['verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment']);
const primitiveDefinitions = new Set(['def', 'gdef', 'edef', 'xdef']);
const latexDefinitions = new Set(['newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newenvironment', 'renewenvironment']);
const documentDefinition = /^(?:New|Renew|Provide|Declare)Document(Command|Environment)$/u;
const externalInputs = new Set(['input', 'include', 'subfile', 'import', 'subimport']);
const tokenReaders = new Set(['string', 'meaning', 'noexpand']);
const alteredSyntax = new Set(['catcode', 'scantokens', 'endlinechar', 'ExplSyntaxOn']);
const twoTokenCondition = new Set(['if', 'ifcat', 'ifx']);
const conditional = /^if[A-Za-z@]*$/u;
const controlToken = /\\([A-Za-z@]+|[^\r\n])/uy;
const space = /^[ \t\r\n]$/u;

function controlAt(source, from) {
  controlToken.lastIndex = from;
  const match = controlToken.exec(source);
  return match ? { name: match[1], to: controlToken.lastIndex } : { name: '', to: from + 1 };
}

function lineEnd(source, from) {
  while (from < source.length && source[from] !== '\r' && source[from] !== '\n') from++;
  return from;
}

function skipTrivia(source, from) {
  while (from < source.length) {
    if (space.test(source[from])) from++;
    else if (source[from] === '%') from = lineEnd(source, from);
    else break;
  }
  return from;
}

function skipToken(source, from) {
  const at = skipTrivia(source, from);
  if (at === source.length) return at;
  if (source[at] === '\\') return controlAt(source, at).to;
  return at + (source.codePointAt(at) > 0xffff ? 2 : 1);
}

function inlineVerb(source, from) {
  const at = from + Number(source[from] === '*');
  if (at >= source.length || space.test(source[at])) return { to: lineEnd(source, at), closed: false };
  const delimiter = String.fromCodePoint(source.codePointAt(at));
  let end = at + delimiter.length;
  while (end < source.length && source[end] !== '\r' && source[end] !== '\n') {
    if (source.startsWith(delimiter, end)) return { to: end + delimiter.length, closed: true };
    end++;
  }
  return { to: end, closed: false };
}

function environmentAt(source, from) {
  const start = skipTrivia(source, from);
  const group = source[start] === '{' && texGroup(source.slice(start, start + maxNameUnits + 2), 0);
  if (group && environmentName.test(group.text)) {
    return { name: group.text, from: start + group.start, to: start + group.end, next: start + group.to };
  }
  return { next: start };
}

function literalEnd(source, from, name) {
  const closes = /\\end([ \t\r\n]*)\{(verbatim\*?|lstlisting|minted|comment)\}/gu;
  closes.lastIndex = from;
  for (let match; (match = closes.exec(source));) {
    if (match[2] !== name) continue;
    // Literal environments disagree on in-line delimiters. A leading closer has a known boundary.
    if (match[1]) return null;
    let start = match.index;
    while (source[start - 1] === ' ' || source[start - 1] === '\t') start--;
    return start === 0 || source[start - 1] === '\r' || source[start - 1] === '\n' ? closes.lastIndex : null;
  }
  return undefined;
}

function argumentEnd(source, from, opening) {
  if (source[from] !== opening) return -1;
  const closing = opening === '{' ? '}' : ']';
  let depth = 1;
  let braces = 0;
  for (let at = from + 1; at < source.length;) {
    const character = source[at++];
    if (character === '\\') at = controlAt(source, at - 1).to;
    else if (character === '%') at = lineEnd(source, at);
    else if (opening === '[' && character === '{') braces++;
    else if (opening === '[' && character === '}') {
      if (--braces < 0) return -1;
    } else if (!braces && character === opening) depth++;
    else if (!braces && character === closing && --depth === 0) return at;
    if (depth + braces > maxDepth) return -1;
  }
  return -1;
}

function declarationEnd(source, from, name) {
  let start = skipTrivia(source, from);
  if (primitiveDefinitions.has(name)) {
    if (source[start] !== '\\') return -1;
    start = controlAt(source, start).to;
    // TeX delimited parameter lists may contain control symbols before the replacement group.
    while (start < source.length && source[start] !== '{' && source[start] !== '}') {
      if (source[start] === '\\') start = controlAt(source, start).to;
      else if (source[start] === '%') start = lineEnd(source, start);
      else start++;
    }
    return argumentEnd(source, start, '{');
  }

  const document = documentDefinition.exec(name);
  const environment = document?.[1] === 'Environment' || name.endsWith('environment');
  if (source[start] === '*') start = skipTrivia(source, start + 1);
  const nameEnd = !environment && source[start] === '\\' ? controlAt(source, start).to : argumentEnd(source, start, '{');
  if (nameEnd < 0) return -1;
  start = skipTrivia(source, nameEnd);
  if (document) {
    const signature = argumentEnd(source, start, '{');
    if (signature < 0) return -1;
    start = skipTrivia(source, signature);
  } else {
    for (let count = 0; count < 2 && source[start] === '['; count++) {
      const option = argumentEnd(source, start, '[');
      if (option < 0) return -1;
      start = skipTrivia(source, option);
    }
  }
  const body = argumentEnd(source, start, '{');
  return environment && body >= 0 ? argumentEnd(source, skipTrivia(source, body), '{') : body;
}

function skipConditional(source, from, name) {
  let depth = 1;
  let at = twoTokenCondition.has(name) ? skipToken(source, skipToken(source, from)) : from;
  while (at < source.length) {
    if (source[at] === '%') { at = lineEnd(source, at); continue; }
    if (source[at] !== '\\') { at++; continue; }
    const command = controlAt(source, at);
    at = command.to;
    const word = command.name;
    if (word === 'fi' && --depth === 0) return at;
    if (word === 'newif' || tokenReaders.has(word)) at = skipToken(source, at);
    else if (word === 'verb') at = inlineVerb(source, at).to;
    else if (primitiveDefinitions.has(word) || latexDefinitions.has(word) || documentDefinition.test(word)) {
      at = declarationEnd(source, at, word);
      if (at < 0) return -1;
    } else if (conditional.test(word)) {
      if (++depth > maxDepth) return -1;
      if (twoTokenCondition.has(word)) at = skipToken(source, skipToken(source, at));
    } else if (alteredSyntax.has(word) || externalInputs.has(word)) return -1;
    else if (word === 'begin') {
      const opening = environmentAt(source, at);
      if (literalEnvironments.has(opening.name)) {
        const end = literalEnd(source, opening.next, opening.name);
        if (end == null) return -1;
        at = end;
      }
    }
  }
  return -1;
}

/** Checks file-local LaTeX structure and returns half-open source UTF-16 ranges. */
export function scanLiveSourceSyntax(source, { onCommand, onOpen, localArguments = false } = {}) {
  if (typeof source !== 'string') return { status: 'limited', issues: [] };
  if (source.length > maxLiveSourceSyntaxUnits) return { status: 'too-large', issues: [] };
  const issues = [];
  const braces = [];
  const environments = [];
  const crossed = new Map();
  let limited = false;
  let unknownBraces = false;
  let unknownEnvironment = false;
  let opaqueGroup = 0;
  let argument = false;
  let endInput = false;

  function finish() {
    issues.sort((left, right) => left.from - right.from);
    return { status: limited ? 'limited' : 'complete', issues };
  }

  function report(kind, from, to, names) {
    if (issues.length === maxLiveSourceSyntaxIssues) { limited = true; return false; }
    issues.push({ kind, from, to, ...names });
    return true;
  }

  function boundary({ groups = true } = {}) {
    limited = true;
    if (groups) {
      unknownBraces = true;
      braces.length = 0;
      opaqueGroup = 0;
    }
    unknownEnvironment = true;
    environments.length = 0;
    crossed.clear();
  }

  for (let at = 0; at < source.length;) {
    const from = at;
    const character = source[at++];
    if (character === '%') { at = lineEnd(source, at); continue; }
    if (space.test(character)) continue;
    if (character === '{') {
      if (braces.length === maxDepth) { limited = true; return finish(); }
      braces.push(from);
      if (argument && !opaqueGroup) opaqueGroup = braces.length;
      argument = false;
      continue;
    }
    if (character === '}') {
      argument = braces.length !== 0 && braces.length === opaqueGroup;
      if (argument) opaqueGroup = 0;
      if (braces.length) braces.pop();
      else if (!unknownBraces && !report('unexpected-close-brace', from, at)) return finish();
      continue;
    }
    argument = false;
    if (character !== '\\') continue;
    const command = controlAt(source, from);
    const name = command.name;
    at = command.to;
    argument = /^[A-Za-z@]/u.test(name);
    if (!opaqueGroup) onCommand?.(name);

    if (name === 'verb') {
      const verb = inlineVerb(source, at);
      at = verb.to;
      limited ||= !verb.closed;
      argument = false;
    } else if (name === 'newif' || tokenReaders.has(name)) {
      at = skipToken(source, at);
      argument = false;
    } else if (primitiveDefinitions.has(name) || latexDefinitions.has(name) || documentDefinition.test(name)) {
      at = declarationEnd(source, at, name);
      if (at < 0) { limited = true; return finish(); }
      argument = false;
    } else if (alteredSyntax.has(name)) {
      limited = true;
      return finish();
    } else if (conditional.test(name)) {
      boundary();
      at = skipConditional(source, at, name);
      if (at < 0) return finish();
      argument = false;
    } else if (externalInputs.has(name) || name === 'bgroup' || name === 'egroup') {
      // TeX reads a heading's complete argument before expanding a literal
      // input inside it. Ordinary live checks still stop at file boundaries.
      if (localArguments && (name === 'input' || name === 'include')) {
        const group = texGroup(source.slice(at, at + 256), 0);
        if (group?.text.trim() && !/[\\{}%#$\r\n]/u.test(group.text)) {
          at += group.to;
          argument = false;
          continue;
        }
      }
      boundary();
    } else if (name === 'endinput' && !opaqueGroup && !endInput) {
      // TeX still reads the rest of the physical line containing the command.
      source = source.slice(0, lineEnd(source, at));
      endInput = true;
    } else if (name === 'begin' || name === 'end') {
      const token = environmentAt(source, at);
      if (opaqueGroup) {
        limited = true;
        if (name === 'begin' && literalEnvironments.has(token.name)) return finish();
        continue;
      }
      at = token.next;
      const actual = token.name;
      if (!actual) { boundary({ groups: false }); continue; }
      argument = false;
      if (name === 'begin') {
        if (literalEnvironments.has(actual)) {
          const end = literalEnd(source, at, actual);
          if (end === null) limited = true;
          if (end === undefined) report('unclosed-environment', token.from, token.to, { expected: actual });
          if (end == null) return finish();
          at = end;
        } else {
          if (environments.length === maxDepth) { limited = true; return finish(); }
          onOpen?.(token);
          environments.push(token);
        }
      } else {
        const opening = environments.at(-1);
        if (opening?.name === actual) environments.pop();
        else if (crossed.has(actual)) {
          const remaining = crossed.get(actual) - 1;
          if (remaining) crossed.set(actual, remaining);
          else crossed.delete(actual);
        } else if (opening) {
          if (!opening.reported && !report('mismatched-environment', token.from, token.to, { expected: opening.name, actual })) return finish();
          opening.reported = true;
          const previous = environments.findLastIndex((entry) => entry.name === actual);
          if (previous >= 0) {
            for (const entry of environments.slice(previous + 1)) crossed.set(entry.name, (crossed.get(entry.name) ?? 0) + 1);
            environments.length = previous;
          }
        } else if (!unknownEnvironment && !report('unexpected-end-environment', token.from, token.to, { actual })) return finish();
        if (actual === 'document') break;
      }
    }
  }

  for (const from of braces) if (!report('unclosed-brace', from, from + 1)) return finish();
  for (const { name, from, to, reported } of environments) {
    if (!reported && !report('unclosed-environment', from, to, { expected: name })) break;
  }
  return finish();
}
