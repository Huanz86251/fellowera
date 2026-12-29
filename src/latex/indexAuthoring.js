import { headingSpans, indexEntryRanges, inlineFormat, literalSource, plainText, sourceCommands, sourceIndexName, sourcePoint, sourceScope, texEscape, texGroup,
  textEnvironments, textWrappers, visualStyleTarget, withPreamblePackages } from './authoring.js';
import { indexInputSyntax, indexPrintStyle, makeIndexOptions } from './indexSyntax.js';
import { mathBlocks } from './mathEditing.js';
import { resolveProjectPath } from './projectPaths.js';
import { documentIncludeOnly, inputArgument, texInputPath } from './structure.js';

const inputs = new Set(['input', 'include']);
const packageCommands = new Set(['usepackage', 'RequirePackage']);
const declarations = new Set(['makeindex', 'printindex', 'newindex', 'makeglossaries']);
const indexBackends = new Set(['makeidx', 'imakeidx', 'index', 'splitidx', 'indextools']);
const bodyEnvironments = new Set([...textEnvironments, 'multicols', 'multicols*', 'landscape']);
const printedSymbols = { '|': '\\textbar{}', '<': '\\textless{}', '>': '\\textgreater{}' };
const braces = { '{': '\\textbraceleft{}', '}': '\\textbraceright{}' };
const bytes = new TextEncoder();

function maskIndexEntries(source) {
  const code = literalSource(source);
  const parts = [];
  let last = 0;
  for (const { from, to } of indexEntryRanges(code)) {
    parts.push(source.slice(last, from), source.slice(from, to).replace(/[^\r\n]/g, ' '));
    last = to;
  }
  return last ? parts.join('') + source.slice(last) : source;
}

export function indexPreviewTarget(project, first, last, text) {
  const files = { ...project.files };
  for (const path of new Set(first.map((point) => point.path))) {
    const source = files[path];
    if (typeof source === 'string' && source.includes('\\index')) files[path] = maskIndexEntries(source);
  }
  // Matching uses the visible text. The insertion plan still validates the original source.
  return visualStyleTarget(files, first, last, text, { renderedApostrophe: true });
}

function inScope(scope, root, body, allowLayout = false) {
  if (!scope || scope.braces || scope.conditional || scope.explicitGroups) return false;
  const first = Number(root && body);
  if (first && scope.environments[0] !== 'document') return false;
  const inner = scope.environments.slice(first);
  return allowLayout ? inner.every((name) => bodyEnvironments.has(name)) : !inner.length;
}

function readIndexDocument(project) {
  const ranges = new Map(), active = new Set(), packages = new Map(), commands = [], generated = new Set();
  const includeOnly = documentIncludeOnly(project);
  let mainClass, setup, print, glossary, visits = 0;
  let uncertain = includeOnly === false;

  function visit(path, body = false) {
    const source = project.files[path];
    if (active.has(path) || typeof source !== 'string' || ++visits > 1024) { uncertain = true; return; }
    const root = path === project.main;
    const code = literalSource(source);
    const range = { code, start: body ? 0 : null, end: code.length, count: (ranges.get(path)?.count || 0) + 1 };
    ranges.set(path, range);
    active.add(path);
    for (const { name, from, to } of sourceCommands(code)) {
      if (uncertain) break;
      if (name === 'begin' || name === 'end') {
        const group = texGroup(code, to);
        if (name === 'begin' && /^filecontents\*?$/.test(group?.text)) {
          const option = texGroup(code, group.to, '[', ']');
          const output = texGroup(code, option?.to ?? group.to)?.text.trim();
          const style = output && resolveProjectPath(project.main, output);
          if (style && /\.ist$/i.test(style)) generated.add(style);
        }
        if (group?.text !== 'document' || !root || !inScope(sourceScope(code, from), root, body)) continue;
        if (name === 'begin' && !body) { body = true; setup = from; range.start = group.to; }
        else if (name === 'end' && body) { print = from; range.end = from; break; }
        continue;
      }
      if (!inputs.has(name) && !packageCommands.has(name) && !declarations.has(name) &&
          name !== 'documentclass' && name !== 'endinput') continue;
      const scope = sourceScope(code, from);
      if (name === 'endinput') {
        if (inScope(scope, root, body)) { range.end = from; break; }
        continue;
      }
      if (inputs.has(name)) {
        const group = inputArgument(code, { name, to }, source);
        if (name === 'include' && includeOnly && group && !includeOnly.has(group.text.trim())) continue;
        const child = group && texInputPath(project.main, group.text);
        if (!child || !inScope(scope, root, body, body)) { uncertain = true; break; }
        visit(child, body);
        continue;
      }
      if (name === 'documentclass' || packageCommands.has(name)) {
        const option = texGroup(code, to, '[', ']');
        const group = texGroup(code, option?.to ?? to);
        const names = group?.text.split(',').map((value) => value.trim()) || [];
        if (!inScope(scope, root, body) || body) {
          if (names.some((value) => indexBackends.has(value))) uncertain = true;
        } else if (name === 'documentclass') {
          if (root && mainClass === undefined) mainClass = names[0];
        } else {
          for (const value of names) packages.set(value, option?.text || '');
        }
        continue;
      }
      if (name === 'makeglossaries') { glossary = true; continue; }
      if (!inScope(scope, root, body) || (name === 'printindex') !== body) { uncertain = true; break; }
      commands.push({ name, option: texGroup(code, to, '[', ']')?.text });
    }
    active.delete(path);
  }

  visit(project.main);
  return { ranges, packages, commands, generated, mainClass, setup, print, glossary, uncertain };
}

function declarationOptions(option = '') {
  const values = new Map();
  for (let from = 0; from < option.length;) {
    let to = from;
    while (to < option.length && option[to] !== ',') {
      if (option[to] === '{') {
        const group = texGroup(option, to);
        if (!group) return null;
        to = group.to;
      } else to++;
    }
    const [entry, name, literal] = /^([a-z]+)(?:\s*=\s*(.*))?$/s.exec(option.slice(from, to).trim()) || [];
    if (!entry || values.has(name)) return null;
    const group = literal && texGroup(literal, 0);
    values.set(name, group && group.to === literal.length ? group.text : literal ?? '');
    from = to + 1;
  }
  return values;
}

function indexCatalog(project, document) {
  const { commands, packages, generated, mainClass, setup, print, glossary, uncertain } = document;
  if (!mainClass || setup === undefined || print === undefined || uncertain) return { error: 'document' };
  const backends = [...packages.keys()].filter((name) => indexBackends.has(name));
  const named = backends[0] === 'imakeidx';
  const packageOptions = packages.get('imakeidx') || '';
  if (backends.length > 1 || backends.some((name) => name !== 'makeidx' && name !== 'imakeidx') ||
      /^(?:memoir|tufte-.*)$/.test(mainClass) || /(?:^|,)\s*(?:splitindex|xindy|texindy)\s*(?:,|$)/.test(packageOptions) ||
      commands.some(({ name }) => name === 'newindex')) return { error: 'backend' };
  const mainName = project.main.slice(project.main.lastIndexOf('/') + 1).replace(/\.tex$/i, '');
  const directory = '/' + project.main.slice(0, project.main.lastIndexOf('/') + 1);
  const entries = new Map(), printed = new Set();
  for (const { name, option } of commands) {
    if (!named && option !== undefined) return { error: 'backend' };
    if (name === 'printindex') {
      printed.add(option?.trim() || mainName);
      continue;
    }
    const values = declarationOptions(option);
    const label = values?.get('name') ?? mainName;
    if (!values || values.has('name') && !sourceIndexName.test(label) || entries.has(label)) return { error: 'backend' };
    if (!backends.length) return { error: 'backend' };
    entries.set(label, values);
  }
  if (printed.size && [...printed].some((name) => !entries.has(name))) return { error: 'backend' };
  const create = !entries.size;
  if (create) entries.set(mainName, new Map());
  const indexes = [...entries].map(([name, values]) => {
    const declared = makeIndexOptions(values.get('options') || '', directory, name + '.idx');
    if (declared.unsupported || values.has('program') && values.get('program') !== 'makeindex') return { name, error: 'backend' };
    const explicit = declared.style?.slice(1);
    const defaultStyle = resolveProjectPath(project.main, name + '.ist');
    const style = explicit || defaultStyle;
    const source = project.files[style];
    if (generated.has(style) || (explicit && typeof source !== 'string') || (glossary && !explicit && source !== undefined)) {
      return { name, style, error: 'style' };
    }
    const styleBytes = typeof source === 'string' ? bytes.encode(source) : source;
    const syntax = indexInputSyntax(styleBytes);
    if (!syntax) return { name, style, error: 'style' };
    return { name, syntax, printStyle: indexPrintStyle(styleBytes),
      optionalName: name === mainName ? '' : '[' + name + ']', print: !printed.has(name) };
  });
  indexes.sort((a, b) => Number(b.name === mainName) - Number(a.name === mainName));
  return { indexes, defaultName: mainName, create, loadPackage: create && !backends.length, setup, print };
}

function indexDisplayTerms(value, { actual, level, encap, quote }) {
  const fields = [];
  let field = '', depth = 0, hasDisplay = false;
  for (let at = 0; at < value.length; at++) {
    const character = value[at];
    if (character === '\\') {
      const command = /^\\(?:[A-Za-z@]+|[^\n])/u.exec(value.slice(at))?.[0];
      if (!command) return null;
      field += command;
      at += command.length - 1;
      continue;
    }
    if (character === quote) {
      if (at + 1 === value.length) return null;
      field += value[++at];
      continue;
    }
    if (character === '{') depth++;
    if (character === '}' && --depth < 0) return null;
    if (depth || ![actual, level, encap].includes(character)) {
      field += character;
      continue;
    }
    if (!field.trim() || character === encap || (character === actual ? hasDisplay : fields.length > 0)) return null;
    if (character === level) fields.push(field.trim());
    hasDisplay = character === actual;
    field = '';
  }
  if (depth || !field.trim()) return null;
  const sourceTerm = field.trim();
  const term = plainText(sourceTerm)?.replace(/\s+/gu, ' ');
  const sourceParent = fields[0] ?? '';
  const parent = sourceParent ? plainText(sourceParent)?.replace(/\s+/gu, ' ') : '';
  return term && parent !== undefined ? { term, parent, sourceTerm, sourceParent } : null;
}

export function indexReviewSources(project, paths) {
  const document = readIndexDocument(project);
  const catalog = indexCatalog(project, document);
  if (catalog.error || catalog.create) return [];
  const indexes = catalog.indexes.filter(({ error, print, printStyle }) => !error && !print && printStyle)
    .map((index) => ({ ...index, path: resolveProjectPath(project.main, index.name + '.ind'), entries: new Map() }))
    .filter(({ path }) => paths.has(path));
  const byName = new Map(indexes.map((index) => [index.name, index]));
  if (!byName.size) return [];
  for (const [path, { code, start, end }] of document.ranges) {
    if (start === null) continue;
    const source = project.files[path];
    for (const { from, to, name, value } of indexEntryRanges(code)) {
      const index = byName.get(name ?? catalog.defaultName);
      if (!index || from < start || to > end || to - from > 2048 || code.slice(from, to) !== source.slice(from, to)) continue;
      const display = indexDisplayTerms(value, index.syntax);
      if (!display) continue;
      const id = JSON.stringify([display.sourceTerm, display.sourceParent]);
      if (!index.entries.has(id)) index.entries.set(id, { ...display, markers: [] });
      index.entries.get(id).markers.push({ path, from, to });
    }
  }
  return indexes;
}

function positionAfterTerm(source, code, { from, to }, root) {
  const heading = [...headingSpans(source, code)].find(({ titleFrom, titleTo }) => titleFrom <= from && to <= titleTo);
  const scope = sourceScope(code, heading?.from ?? from);
  const end = sourceScope(code, heading?.to ?? to);
  if (heading) return inScope(scope, root, true, true) && inScope(end, root, true, true) ? heading.to : null;
  if (!scope || !end || scope.braces !== end.braces || scope.environmentStarts.join() !== end.environmentStarts.join()) return null;
  let textGroups = 0;
  for (const command of sourceCommands(code)) {
    if (command.from > to) break;
    if ([from, to].some((at) => command.from < at && at < command.to)) return null;
    if (!/^[A-Za-z@]+$/.test(command.name)) continue;
    if (from === command.to) return null;
    let next = command.to + Number(code[command.to] === '*');
    if (command.name === 'begin') next = texGroup(code, next)?.to ?? next;
    let option;
    while ((option = texGroup(code, next, '[', ']'))) {
      if (option.start < to && from < option.to) return null;
      next = option.to;
    }
    if (!textWrappers.has(command.name)) continue;
    const group = texGroup(code, next);
    if (group && group.start <= from && to <= group.end) textGroups++;
  }
  if (textGroups !== scope.braces) return null;
  // A body text wrapper can continue onto later pages. The mark belongs to the selected term.
  return inScope({ ...scope, braces: 0 }, root, true, true) && inScope({ ...end, braces: 0 }, root, true, true) ? to : null;
}

export function indexEntryRequest(project, target) {
  const { path, from, to } = target ?? {};
  const source = project.files[path];
  if (!/\.tex$/i.test(path || '') || typeof source !== 'string' || target.source !== undefined && target.source !== source ||
      !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > source.length) return { error: 'selection' };
  const raw = source.slice(from, to);
  const term = (plainText(raw) ?? (target.raw && inlineFormat(target.raw, target.style) === raw ? plainText(target.raw) : null))
    ?.replace(/\s+/g, ' ').trim();
  if (!term || /\n\s*\n/.test(raw)) return { error: 'selection' };
  const document = readIndexDocument(project);
  const range = document.ranges.get(path);
  if (!range || range.count !== 1 || range.start === null ||
      from < range.start || to > range.end || raw !== range.code.slice(from, to) ||
      mathBlocks(source, { includeUnclosed: true }).some((block) => block.from < to && from < block.to)) return { error: 'selection' };
  // Keep a trailing index marker out of a Latin word or an encoded character.
  const end = from + raw.trimEnd().length;
  if (/\p{Script=Latin}$/u.test(source.slice(from, end)) && /^[\p{Script=Latin}\p{M}\p{N}]/u.test(source.slice(end))) {
    return { error: 'word' };
  }
  const at = positionAfterTerm(source, range.code, { from: from + raw.length - raw.trimStart().length, to: end }, path === project.main);
  if (at === null || at > range.end) return { error: 'selection' };
  const catalog = indexCatalog(project, document);
  if (catalog.error) return catalog;
  return { ...catalog, project, path, at, term, from: from + raw.length - raw.trimStart().length, to: end };
}

function insertAt(changes, path, from, insert, before = false) {
  const patches = changes[path] ??= [];
  const next = patches.find((patch) => patch.from === from);
  if (next) next.insert = before ? insert + next.insert : next.insert + insert;
  else patches.push({ from, to: from, insert });
}

function beforeCommand(source, at, command) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const startsLine = !source.slice(source.lastIndexOf('\n', at - 1) + 1, at).trim();
  return (startsLine ? '' : eol) + command + eol;
}

export function indexEntryPlan(request, { name, term, sort, parent }) {
  const index = request.indexes.find((item) => item.name === name);
  if (!index || index.error) return { error: index?.error || 'backend', style: index?.style };
  if (!term.trim()) return { error: 'term' };
  const { project, path, at } = request;
  const { syntax } = index;
  const delimiters = new Set(Object.values(syntax));
  // Both TeX and MakeIndex count argument braces. Use commands with balanced arguments.
  const escaped = (text) => texEscape(text).replace(/\\([{}])/g, (_, brace) => braces[brace]);
  const quoted = (text) => [...text].map((char) => delimiters.has(char) ? syntax.quote + char : char).join('');
  const print = (raw) => raw.replace(/[|<>]/g, (char) => printedSymbols[char]);
  const field = (text, sortKey) => {
    const raw = escaped(text);
    const printed = print(raw);
    const prefix = sortKey?.trim() || (printed !== raw ? text : '');
    return (prefix ? quoted(escaped(prefix)) + syntax.actual : '') + quoted(printed);
  };
  const key = (parent.trim() ? field(parent) + syntax.level : '') + field(term, sort);
  if (bytes.encode(key).length > 1000) return { error: 'length' };
  const entry = '\\index' + index.optionalName + '{' + key + '}';
  if (project.files[path].slice(at).startsWith(entry)) return { error: 'duplicate' };
  const changes = { [path]: [{ from: at, to: at, insert: entry }] };
  const line = sourcePoint(project.files[path], at).line;
  if (request.loadPackage) {
    const withPackage = withPreamblePackages(project, { changes, line, path }, 'makeidx');
    const patch = withPackage.changes[project.main].at(-1);
    const insert = project.files[project.main].includes('\r\n') ? patch.insert.replaceAll('\n', '\r\n') : patch.insert;
    insertAt(changes, project.main, patch.from, insert, true);
  }
  const main = project.files[project.main];
  if (request.create) insertAt(changes, project.main, request.setup, beforeCommand(main, request.setup, '\\makeindex'));
  if (index.print) insertAt(changes, project.main, request.print, beforeCommand(main, request.print, '\\printindex' + index.optionalName));
  const added = changes[path].filter(({ from }) => from < at).reduce((lines, { insert }) => lines + insert.split('\n').length - 1, 0);
  const after = (offset) => offset + changes[path].reduce((size, change) => size + (change.from < offset ? change.insert.length : 0), 0);
  const label = (value) => value.replace(/\s+/g, ' ').trim();
  const printed = { path: resolveProjectPath(project.main, index.name + '.ind'), name: index.name,
    term: label(term), sourceTerm: print(escaped(term)), sourceParent: print(escaped(parent)),
    printStyle: index.printStyle };
  const origin = { from: after(request.from), to: after(request.to), marker: after(at) };
  return { project, changes, path, line: line + added, undoPath: path, entry, setup: request.create, print: index.print, printed, origin };
}
