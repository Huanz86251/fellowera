import { declaredEngine, engineFor, projectDocuments } from './project.js';
import { resolveProjectPath } from './projectPaths.js';
import { literalSource, stripComment, texGroup } from './sourceSyntax.js';

function rootDeclaration(file, source) {
  let line = 0;
  let first;
  for (const [, body] of source.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    line++;
    const text = body.trimStart();
    if (!text) continue;
    if (!text.startsWith('%')) break;
    const match = /^%[ \t]*![ \t]*tex[ \t]+root[ \t]*=[ \t]*(.*)$/i.exec(text);
    if (!match) continue;
    const reference = match[1].trim();
    const name = /^(["'])(.*)\1$/.exec(reference)?.[2] ?? reference;
    const target = resolveProjectPath(file, name.replaceAll('\\', '/'));
    if (first && (first.target !== target || !target && first.reference !== reference)) {
      return { ...first, problem: 'multiple' };
    }
    first ??= { file, line, reference, target };
  }
  return first;
}

function followRoot(start, declarations, paths, documents) {
  const visited = new Set([start]);
  let current = start;
  let declaration;
  while ((declaration = declarations.get(current))) {
    const { target, problem } = declaration;
    if (problem) return { ...declaration, problem };
    if (!target) return { ...declaration, problem: 'outside' };
    if (!paths.has(target)) return { ...declaration, problem: 'missing' };
    if (target === current && documents.has(target)) return { main: target };
    if (visited.has(target)) return { ...declaration, problem: 'cycle' };
    visited.add(target);
    current = target;
  }
  return documents.has(current) ? { main: current }
    : { ...declarations.get(start), target: current, problem: 'incomplete' };
}

function splitDocumentBody(code, source, offset) {
  const begin = /\s*\\begin\s*\{\s*document\s*\}/uy;
  begin.lastIndex = offset;
  if (begin.test(code)) return begin.lastIndex;

  // Metadata arguments may contain braces, but only comments are trivia between commands.
  const head = source.slice(offset, offset + 16_384).split('\n')
    .map((line) => stripComment(line).padEnd(line.length)).join('\n');
  const metadata = /\s*\\(?:title|author|date)(?![a-zA-Z@])/uy;
  let from = 0;
  for (;;) {
    metadata.lastIndex = from;
    if (!metadata.test(head)) return null;
    const group = texGroup(head, metadata.lastIndex);
    if (!group) return null;
    from = group.to;
    begin.lastIndex = from;
    if (begin.test(head)) return offset + begin.lastIndex;
  }
}

function classOnlyPreamble(source) {
  if (typeof source !== 'string') return false;
  const code = literalSource(source);
  return /^\s*\\documentclass\s*(?:\[[^\]]*\]\s*)?\{[\w.-]+\}/u.test(code) &&
    !/(?<!\\)\\begin\s*\{\s*document\s*\}/u.test(code);
}

// Recognize direct literal input before a complete document body.
function splitPreamblePath(files, path) {
  const source = files[path];
  if (typeof source !== 'string' || !source.includes('\\input') || !source.includes('\\begin')) return null;
  const code = literalSource(source);
  const opening = /^\s*\\input\s*\{([\p{L}\p{M}\p{N} ./_-]+)\}/u.exec(code);
  if (!opening) return null;
  const body = splitDocumentBody(code, source, opening[0].length);
  if (body === null || !/(?<!\\)\\end\s*\{\s*document\s*\}\s*$/u.test(code.slice(body))) return null;
  const reference = opening[1].trim();
  const exact = resolveProjectPath(path, reference);
  if (exact && !Object.hasOwn(files, exact) && !/\.\w+$/u.test(reference)) return exact + '.tex';
  return exact;
}

function splitPreambleDocuments(files, { paths, documents }) {
  if (documents.length !== 1 || paths.length === 1) return documents;
  const [preamble] = documents;
  if (!classOnlyPreamble(files[preamble])) return documents;
  const wrappers = paths.filter(path => path !== preamble && splitPreamblePath(files, path) === preamble);
  return wrappers.length ? wrappers : documents;
}

export function importedProjectEngine(files, path) {
  const source = files[path];
  const explicit = declaredEngine(source);
  if (explicit) return engineFor(source);
  const preamblePath = splitPreamblePath(files, path);
  const preamble = preamblePath && files[preamblePath];
  return engineFor(classOnlyPreamble(preamble) ? preamble + '\n' + source : source);
}

export function importedMainChoice(files, savedMain) {
  const { paths, roots } = projectDocuments(files);
  paths.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  const documents = new Set(roots);
  const indexed = { paths, documents: paths.filter((path) => documents.has(path)) };
  const available = new Set(paths);
  if (available.has(savedMain)) return { ...indexed, main: savedMain, reason: 'saved' };
  const options = { ...indexed, documents: splitPreambleDocuments(files, indexed) };
  for (const path of options.documents) documents.add(path);

  const declarations = new Map();
  for (const path of paths) {
    const root = rootDeclaration(path, files[path]);
    if (root) declarations.set(path, root);
  }
  const rootsFromSource = new Map();
  const problems = new Map();
  for (const [path, declaration] of declarations) {
    const result = followRoot(path, declarations, available, documents);
    if (result.main) {
      if (!rootsFromSource.has(result.main)) rootsFromSource.set(result.main, declaration);
    } else {
      problems.set(result.file, result);
    }
  }
  if (problems.size || rootsFromSource.size > 1) {
    return { ...options, reason: 'directives',
      problems: [...problems.values()],
      suggestions: [...rootsFromSource].map(([main, { file, line }]) => ({ main, file, line })) };
  }
  if (rootsFromSource.size === 1) {
    const [[main, evidence]] = rootsFromSource;
    return { ...options, main, reason: 'directive', evidence };
  }
  const candidate = options.documents.length ? options.documents : paths;
  return candidate.length === 1 ? { ...options, main: candidate[0], reason: 'single' }
    : { ...options, reason: 'choose' };
}
