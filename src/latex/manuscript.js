import { indexEntryRanges, literalSource, referenceDefinitions, sourceCommands, sourceLines, texGroup } from './authoring.js';
import { citationCommand, literalCitation, validReferenceKey } from './citationSyntax.js';
import { mathBlocks } from './mathEditing.js';
import { standaloneAuxiliarySources } from './project.js';
import { bareInput, documentFiles, externalDocumentDeclarations, texInputPath } from './structure.js';

const crossReferenceNames = ['ref', 'pageref', 'eqref', 'autoref', 'nameref', 'vref', 'vpageref', 'cref', 'cpageref',
  'crefrange', 'cpagerefrange', 'vrefrange', 'vpagerefrange', 'labelcref', 'labelcpageref', 'namecref', 'namecrefs', 'lcnamecref', 'lcnamecrefs'];
const crossReferences = new RegExp('^(?:' + crossReferenceNames.join('|') + ')$', 'i');
const uses = new RegExp(String.raw`\\(${crossReferenceNames.join('|')}|input|include)\*?(?:\s*\[[^[\]\n]*\]){0,2}\s*\{([^{}\n]+)\}`, 'gi');
const useAt = new RegExp(uses.source, 'iy');
const labelSource = /\.(?:tex|sty|cls|cfg|def|clo|ldf|bbx|cbx|lbx|ltx|tikz)$/i;

function body(source, main) {
  const lines = sourceLines(source);
  const code = literalSource(source);
  const start = main ? /\\begin\s*\{document\}/.exec(code) : null;
  const stop = main ? /\\end\s*\{document\}/.exec(code) : null;
  const begin = start ? start.index + start[0].length : 0;
  const end = stop ? stop.index : code.length;
  return lines.map(({ start, raw }) => {
    let row = code.slice(start, start + raw.length);
    if (start < begin) {
      const skip = Math.min(raw.length, begin - start);
      row = ' '.repeat(skip) + row.slice(skip);
    }
    if (start + row.length > end) {
      const keep = Math.max(0, end - start);
      row = row.slice(0, keep).padEnd(raw.length);
    }
    return row;
  }).join('\n');
}

function withoutRanges(source, ranges) {
  const pieces = [];
  let end = 0;
  for (const { from, to } of ranges) {
    if (from < end) { end = Math.max(end, to); continue; }
    pieces.push(source.slice(end, from));
    end = to;
  }
  pieces.push(source.slice(end));
  return pieces.join(' ');
}

const nonBodyArguments = new Set(['caption', 'captionof', 'subcaption', 'includegraphics', 'href']);

function skipSpace(source, offset) {
  while (offset < source.length && /\s/.test(source[offset])) offset++;
  return offset;
}

// Captions remain visible to spelling and reference checks. Exclude only their
// prose from the estimate, after counting any math inside them.
function* proseExclusions(source) {
  const placement = /\s*\{(?:figure|table)\*?\}\s*\[[!htbpH\s]*\]/y;
  let end = 0;
  for (const command of sourceCommands(source)) {
    const { name, from, to } = command;
    if (citationCommand(name)) {
      const citation = literalCitation(source, command);
      if (citation) yield citation;
      continue;
    }
    if (from < end) continue;
    if (name === 'begin') {
      placement.lastIndex = to;
      if (placement.test(source)) yield { from, to: placement.lastIndex };
      continue;
    }
    if (!nonBodyArguments.has(name)) continue;
    let cursor = skipSpace(source, source[to] === '*' ? to + 1 : to);
    // Leave an unfinished argument visible. Do not scan its entire tail
    // again for each nested command while the user is typing.
    if (name === 'captionof') {
      if (source[cursor] !== '{') continue;
      const type = texGroup(source, cursor);
      if (!type) { end = source.length; continue; }
      cursor = skipSpace(source, type.to);
    }
    if (source[cursor] === '[') {
      const option = texGroup(source, cursor, '[', ']');
      if (!option) { end = source.length; continue; }
      cursor = skipSpace(source, option.to);
    }
    // For href only the target is metadata. The link text is ordinary prose.
    if (source[cursor] !== '{') continue;
    const group = texGroup(source, cursor);
    end = group?.to ?? source.length;
    if (group) yield { from, to: end };
  }
}

function approximateCount(source, original) {
  // Index sort keys and display entries can contain their own math and formatting.
  const hidden = source.includes('\\index') ? [...indexEntryRanges(source)] : [];
  if (source.includes('\\input')) {
    for (const command of sourceCommands(source)) {
      const input = bareInput(source, command, original);
      if (input) hidden.push({ from: command.from, to: input.to });
    }
  }
  if (hidden.length) source = withoutRanges(source, hidden.sort((a, b) => a.from - b.from));
  const span = mathBlocks(source);
  const formulas = span.length;
  for (const range of proseExclusions(source)) span.push(range);
  span.sort((a, b) => a.from - b.from);
  const prose = withoutRanges(source, span)
    .replace(uses, ' ')
    .replace(/\\(?:begin|end|label|url|bibliography|bibliographystyle|addbibresource)\*?(?:\s*\[[^\]\n]*\])?\s*\{[^{}\n]*}/g, ' ')
    .replace(/\\(?:newline|textbackslash|textasciicircum|textasciitilde)\{\}|\\[a-zA-Z@]+\*?|[{}&#_$%^~\\]/g, ' ')
    .normalize('NFC')
    // Formatting controls do not divide a word. U+200B is a word separator.
    .replace(/(?!\u200b)\p{Cf}/gu, '');
  // Count shared kana letters (including the prolonged sound mark) with the
  // surrounding CJK text. Shared punctuation and combining marks do not count.
  const cjk = /(?=[\p{L}\p{N}])[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/gu;
  const characters = prose.match(cjk)?.length || 0;
  const word = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[’'‐‑-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu;
  const words = prose.replace(cjk, ' ').match(word)?.length || 0;
  return { words, characters, formulas };
}

function oneChange(left, right) {
  if (left === right || Math.abs(left.length - right.length) > 1) return false;
  if (left.length > right.length) [left, right] = [right, left];
  let index = 0;
  while (index < left.length && left[index] === right[index]) index++;
  if (left.length !== right.length) return left.slice(index) === right.slice(index + 1);
  return left.slice(index + 1) === right.slice(index + 1) ||
    left[index] === right[index + 1] && left[index + 1] === right[index] && left.slice(index + 2) === right.slice(index + 2);
}

export function closestReferenceKey(key, choices) {
  if (key.length > 150 || choices.length > 3000) return null;
  const exactCase = choices.filter((name) => name.toLowerCase() === key.toLowerCase());
  if (exactCase.length === 1) return exactCase[0];
  const similar = choices.filter((name) => name.length <= 150 && oneChange(key, name));
  return similar.length === 1 ? similar[0] : null;
}

function manuscriptSources(project, measure = (path, source) => [path, source]) {
  const values = new Map();
  const paths = documentFiles(project, (path) => {
    const source = body(project.files[path], path === project.main);
    values.set(path, measure(path, source, project.files[path]));
    return source;
  });
  return paths.map((path) => values.get(path));
}

function fileCount(path, source, original) {
  return { path, ...approximateCount(source, original) };
}

export function countManuscript(project) {
  const files = manuscriptSources(project, fileCount);
  const count = { words: 0, characters: 0, formulas: 0 };
  for (const file of files) {
    count.words += file.words;
    count.characters += file.characters;
    count.formulas += file.formulas;
  }
  return { count, paths: files.map(({ path }) => path) };
}

export function manuscriptCountInput(project) {
  return { main: project.main, files: Object.fromEntries(Object.entries(project.files)
    .filter(([, source]) => typeof source === 'string')) };
}

export function sameManuscriptCountInput(previous, next, paths) {
  if (previous === next) return true;
  if (previous.main !== next.main) return false;
  const names = Object.keys(next.files);
  // A new text path can fill an existing missing input even if the known sources did not change.
  if (names.length !== Object.keys(previous.files).length || names.some(path => !Object.hasOwn(previous.files, path))) return false;
  return (paths ?? names).every(path => previous.files[path] === next.files[path]);
}

export function* manuscriptCountBatches(files, limit) {
  let batch = [];
  let units = 0;
  for (const entry of Object.entries(files)) {
    const size = entry[1].length;
    if (batch.length && units + size > limit) {
      yield batch;
      batch = [];
      units = 0;
    }
    batch.push(entry);
    units += size;
  }
  if (batch.length) yield batch;
}

function* sourceUses(path, source, lines = sourceLines(source), original = source) {
  let index = 0;
  for (const command of sourceCommands(source)) {
    if (citationCommand(command.name)) {
      const citation = literalCitation(source, command);
      if (citation) for (const { key, from, to } of citation.keys) {
        let row = index;
        while (lines[row + 1]?.start <= from) row++;
        yield { kind: 'cite', key, path, line: row + 1, from, to, commandFrom: command.from, inclusion: citation.inclusion };
      }
      continue;
    }
    const isReference = crossReferences.test(command.name);
    if (!isReference && !/^(?:input|include)$/i.test(command.name)) continue;
    const input = bareInput(source, command, original);
    if (input) {
      while (lines[index + 1]?.start <= command.from) index++;
      yield { kind: 'include', path, key: input.text, line: index + 1 };
      continue;
    }
    useAt.lastIndex = command.from;
    const match = useAt.exec(source);
    if (!match) continue;
    const argument = match[2];
    while (lines[index + 1]?.start <= command.from) index++;
    const line = index + 1;
    if (!isReference) {
      yield { kind: 'include', path, key: argument.trim(), line };
      continue;
    }

    const args = [{ value: argument, offset: match.index + match[0].lastIndexOf('{') + 1 }];
    if (/range$/i.test(command.name)) {
      const after = match.index + match[0].length;
      const second = /^\s*\{([^{}\n]+)\}/.exec(source.slice(after));
      if (second) args.push({ value: second[1], offset: after + second[0].indexOf('{') + 1 });
    }
    for (const { value, offset } of args) for (const token of value.matchAll(/[^,]+/g)) {
      const key = token[0].trim();
      if (!validReferenceKey(key)) continue;
      const from = offset + token.index + token[0].indexOf(key);
      let row = index;
      while (lines[row + 1]?.start <= from) row++;
      yield { kind: 'ref', key, path, line: row + 1, from, to: from + key.length, commandFrom: match.index, inclusion: false };
    }
  }
}

export function manuscriptReferences(project) {
  const sources = manuscriptSources(project);
  const references = sources.flatMap(([path, source]) => [...sourceUses(path, source)].filter(({ kind }) => kind !== 'include'));
  const labels = referenceDefinitions(Object.fromEntries(sources));
  return { references, labels };
}

// Label renaming also covers literal uses in preamble macros and local styles.
// Unlike manuscript statistics, it must retain those source positions.
export function literalCrossReferences(files) {
  const references = [];
  for (const [path, source] of Object.entries(files)) {
    if (typeof source !== 'string' || !labelSource.test(path)) continue;
    const code = body(source, false);
    const lines = sourceLines(code);
    for (const reference of sourceUses(path, code, lines)) {
      if (reference.kind === 'ref') references.push(reference);
    }
    let row = 0;
    for (const match of code.matchAll(/(?<!\\)\\hyperref\s*\[\s*([^\]\s{}]+)\s*\]/g)) {
      const key = match[1];
      const from = match.index + match[0].indexOf(key, match[0].indexOf('[') + 1);
      while (lines[row + 1]?.start <= from) row++;
      references.push({ kind: 'ref', key, path, line: row + 1, from, to: from + key.length, commandFrom: match.index });
    }
  }
  return references;
}

export function unsupportedLabelUses(files, key) {
  const output = [];
  const ordinary = /^(?:label|caption|includegraphics|input|include|url|href|path|texttt)$/i;
  for (const [path, source] of Object.entries(files)) {
    if (typeof source !== 'string' || !labelSource.test(path)) continue;
    const code = body(source, false);
    for (const match of code.matchAll(/(?<!\\)\\([a-zA-Z@]+)\*?(?:\s*\[[^[\]\n]*\]){0,2}\s*\{([^{}\n]+)\}/g)) {
      const [, command, argument] = match;
    if (crossReferences.test(command) || citationCommand(command) || ordinary.test(command) || !argument.split(',').some((value) => value.trim() === key)) continue;
      output.push({ path, line: code.slice(0, match.index).split('\n').length, command, from: match.index, to: match.index + match[0].length });
    }
  }
  return output;
}

function externalLabelCandidates(project) {
  const declarations = externalDocumentDeclarations(project);
  const names = new Set(), definitions = new Map();
  if (!declarations.length) return names;
  const sources = standaloneAuxiliarySources(project.files);
  for (const { direct, auxiliary, prefix } of declarations) {
    const main = sources.get(auxiliary);
    if (!direct || !main || main === project.main || prefix && !validReferenceKey(prefix)) continue;
    if (!definitions.has(main)) {
      const companion = Object.fromEntries(manuscriptSources({ ...project, main }));
      definitions.set(main, referenceDefinitions(companion).filter(({ kind }) => kind === 'ref'));
    }
    // These are literal candidates for a source check. The engine verifies
    // the effective prefix and actual definitions in the compiled document.
    for (const { name } of definitions.get(main)) names.add(prefix + name);
  }
  return names;
}

export function checkManuscript(project) {
  const sources = manuscriptSources(project);
  const bibliographies = Object.entries(project.files).filter(([path, value]) => /\.bib$/i.test(path) && typeof value === 'string');
  const definitions = referenceDefinitions(Object.fromEntries([...sources, ...bibliographies]));
  const used = { ref: new Set(), cite: new Set() };
  const duplicate = { ref: new Set(), cite: new Set() };
  const external = externalLabelCandidates(project);
  const issues = [];
  for (const { kind, name, path, line } of definitions) {
    if (used[kind].has(name)) {
      issues.push({ type: 'duplicate', kind, key: name, path, line });
      duplicate[kind].add(name);
    }
    used[kind].add(name);
  }
  const choices = Object.fromEntries(Object.entries(used).map(([kind, keys]) => [kind,
    [...keys].filter((key) => !duplicate[kind].has(key))]));
  const files = [];
  for (const [path, source] of sources) {
    files.push(fileCount(path, source, project.files[path]));
    const checkedKeys = new Map();
    for (const { kind, key, line, from, to } of sourceUses(path, source, undefined, project.files[path])) {
      if (kind === 'include') {
        const filename = texInputPath(project.main, key);
        if (filename && !Object.hasOwn(project.files, filename)) issues.push({ type: 'include', key, path, line });
        continue;
      }
      if (key === '*' || used[kind].has(key) || kind === 'ref' && external.has(key)) continue;
      const id = kind + ':' + key;
      if (!checkedKeys.has(id)) checkedKeys.set(id, closestReferenceKey(key, choices[kind]));
      issues.push({ type: 'missing', kind, key, path, line, from, to, replace: checkedKeys.get(id) });
    }
  }
  return { files, issues };
}
