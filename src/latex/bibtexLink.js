import { atDocumentLevel, literalSource, sourceCommands, sourceLines, sourcePoint, texGroup } from './authoring.js';
import { bibliographyKeyBindings } from './bibtexEntries.js';
import { relativeProjectPath, resolveProjectPath } from './projectPaths.js';
import { usesSiglum } from './project.js';
import { documentFiles, fullDocumentPlan, inputArgument, texInputPath } from './structure.js';

const library = /\\(bibliography|addbibresource)(?![A-Za-z@])(?:\s*\[([^\]\n]*)\])?\s*\{([^{}\n]+)\}/g;
const style = /\\bibliographystyle(?![A-Za-z@])\s*\{([\w./-]+)\}/g;
const packageUse = /\\(?:usepackage|RequirePackage)(?![A-Za-z@])(?:\s*\[[^\]]*\])?\s*\{([^{}\n]+)\}/g;
const normalName = (name) => name.trim().replace(/^\.\/+/, '');
const argumentFreeControls = new Set(['relax', 'makeatletter', 'makeatother', 'par', 'ignorespaces', 'fi']);

function portableName(name) {
  return /^[A-Za-z0-9_./-]+$/.test(name) && name.split('/').every((part) => part && part !== '.' && part !== '..');
}

function localResource(name, options) {
  return /^[\p{L}\p{N}_. /-]+\.bib$/iu.test(name) && (!options || options.split(',').every((part) =>
    /^\s*(?:location\s*=\s*local|glob\s*=\s*false|datatype\s*=\s*bibtex|label\s*=\s*[\w.-]+)\s*$/.test(part)));
}

function classicLibraryPath(main, name) {
  if (!name || /[\\#{}$]/.test(name)) return null;
  return resolveProjectPath(main, name + (/\.bib$/i.test(name) ? '' : '.bib'));
}

function stripArgumentFreeControls(code) {
  return code.replace(/\\([A-Za-z@]+)/g, (token, name) => argumentFreeControls.has(name) ? '' : token);
}

function literalEndInput(code, { from, to }, previous, line, lineEnd) {
  if (previous && !argumentFreeControls.has(previous.name) && /^\s*=?\s*$/.test(code.slice(previous.to, from))) return false;
  const prefix = stripArgumentFreeControls(code.slice(line, from).replace(packageUse, '').replace(library, '').replace(style, ''));
  const suffix = stripArgumentFreeControls(code.slice(to, lineEnd).replace(library, (text, kind) => kind === 'addbibresource' ? '' : text));
  return !prefix.trim() && !suffix.trim() &&
    (atDocumentLevel(code, from) || atDocumentLevel(code, from, 'document'));
}

function bibliographySource(source) {
  const code = literalSource(source);
  let previous;
  for (const command of sourceCommands(code)) {
    if (command.name === 'endinput') {
      const line = code.lastIndexOf('\n', command.from - 1) + 1;
      const boundary = code.indexOf('\n', command.to);
      // A direct terminator lets TeX finish reading its physical line.
      const limit = boundary < 0 ? code.length : boundary + 1;
      if (literalEndInput(code, command, previous, line, limit)) return { code: code.slice(0, limit), reachable: limit };
      // Another input on the same line may consume the pending end-of-file. Keep every possible declaration for review.
      return { code, reachable: command.from };
    }
    previous = command;
  }
  return { code, reachable: Infinity };
}

function chapterSelection(project, documentCode, sources) {
  const { restrictions, blocked } = fullDocumentPlan(project, documentCode);
  const [restriction] = restrictions;
  const only = restrictions.length === 1 && !blocked.length && restriction.from < sources.get(restriction.path).reachable
    ? texGroup(literalSource(restriction.before), '\\includeonly'.length) : null;
  return new Set(only?.text.split(',').map((name) => name.trim()));
}

function inspect(project) {
  const sources = new Map();
  const codes = new Map();
  function documentCode(path) {
    if (!codes.has(path)) codes.set(path, bibliographySource(project.files[path]));
    return codes.get(path).code;
  }
  const declarations = [];
  const resources = [];
  const styles = [];
  const biblatex = [];
  let manual = false;
  let printing = false;
  let restrictedChapters = false;
  let commands = 0;
  let resourceCommands = 0;
  let styleCommands = 0;
  for (const path of documentFiles(project, documentCode)) {
    const source = project.files[path];
    const code = documentCode(path);
    const rows = sourceLines(source).map((row) => ({ ...row, code: code.slice(row.start, row.start + row.raw.length) }));
    const parsed = [...sourceCommands(code)];
    const offsets = new Set(parsed.map(({ from }) => from));
    const begin = parsed.find(({ name, from, to }) => name === 'begin' && texGroup(code, to)?.text === 'document' && atDocumentLevel(code, from));
    const end = path === project.main && parsed.find(({ name, from, to }) => name === 'end' && texGroup(code, to)?.text === 'document' &&
      atDocumentLevel(code, from, 'document'));
    sources.set(path, { rows, code, original: source, reachable: codes.get(path).reachable, begin: begin?.from ?? Infinity, end: end?.from ?? Infinity });
    manual ||= /\\(?:newrefsection|newrefsegment|bibliographyunit)\b|\\begin\s*\{(?:thebibliography|refsection|refsegment|bibunit)\}/i.test(code);
    printing ||= /\\printbibliography(?![A-Za-z@])/.test(code);
    restrictedChapters ||= parsed.some(({ name }) => name === 'includeonly');
    commands += parsed.filter(({ name }) => name === 'bibliography').length;
    resourceCommands += parsed.filter(({ name }) => name === 'addbibresource').length;
    styleCommands += parsed.filter(({ name }) => name === 'bibliographystyle').length;
    for (const match of code.matchAll(packageUse)) {
      if (!offsets.has(match.index)) continue;
      const names = match[1].split(',').map((name) => name.trim());
      if (names.includes('biblatex')) biblatex.push({ path, from: match.index });
      manual ||= names.some((name) => ['chapterbib', 'bibunits', 'multibib', 'bibtopic'].includes(name));
    }
    for (const match of code.matchAll(style)) if (offsets.has(match.index)) styles.push({ path, from: match.index });
    for (const match of code.matchAll(library)) {
      if (!offsets.has(match.index)) continue;
      const [, kind, options, argument] = match;
      const names = kind === 'bibliography' ? argument.split(',').map(normalName) : [normalName(argument)];
      const from = match.index;
      const to = from + match[0].length;
      const argFrom = from + match[0].lastIndexOf('{') + 1;
      if (kind === 'bibliography') declarations.push({ path, names, argument, from, to, argFrom });
      else resources.push({ path, from, to, name: names[0], options });
    }
  }

  const included = restrictedChapters ? chapterSelection(project, documentCode, sources) : null;
  const linked = new Set();
  for (const { path, from, names } of declarations) {
    if (!inSourceLevel(project.main, sources, path, from, 'document', { included })) continue;
    for (const name of names) {
      const file = classicLibraryPath(project.main, name);
      if (file) linked.add(file);
    }
  }
  for (const { path, from, name, options } of resources) {
    if (!localResource(name, options) || !inSourceLevel(project.main, sources, path, from)) continue;
    const file = resolveProjectPath(project.main, name);
    if (file) linked.add(file);
  }
  return { sources, linked, included, declarations, resources, commands, resourceCommands, styleCommands, styles, biblatex, manual, printing };
}

export function linkedBibliographies(project, citation) {
  const { linked, sources, included } = inspect(project);
  if (!citation) return linked;
  const { main } = project;
  const { path, to } = citation;
  const source = sources.get(path);
  const before = sources.get(main)?.end ?? Infinity;
  if (!source || to > source.reachable) return null;
  if (path === main) return to <= before ? linked : null;
  const reached = includesAtLevel(main, sources, path, 'document', { before, included }) || includesAtLevel(main, sources, path, undefined, { included });
  return reached ? linked : null;
}

export function bibliographyResourceLocation(project, name) {
  const { sources, resources, resourceCommands } = inspect(project);
  if (resourceCommands !== resources.length || resources.some((resource) => /[\\#]/.test(resource.name + (resource.options || '')))) return null;
  const matches = resources.filter((resource) => resource.name === name && inSourceLevel(project.main, sources, resource.path, resource.from));
  if (matches.length !== 1) return null;
  const { path, from } = matches[0];
  return { path, line: sourcePoint(project.files[path], from).line };
}

function includesAtLevel(main, sources, target, environment, { before = Infinity, included = null } = {}) {
  const visited = new Set();
  function visit(path) {
    if (path === target) return true;
    const source = sources.get(path);
    if (!source || visited.has(path)) return false;
    visited.add(path);
    const boundary = Math.min(source.reachable, path !== main ? Infinity : environment ? before : source.begin);
    for (const command of sourceCommands(source.code)) {
      if (command.from >= boundary) break;
      if (command.name !== 'input' && command.name !== 'include') continue;
      if (!environment && command.name === 'include') continue;
      const group = inputArgument(source.code, command, source.original);
      if (command.name === 'include' && included && !included.has(group?.text.trim())) continue;
      if (group && !/[{}\n]/.test(group.text) && atDocumentLevel(source.code, command.from, path === main ? environment : undefined)
        && visit(texInputPath(main, group.text))) return true;
    }
    return false;
  }
  return visit(main);
}

function inSourceLevel(main, sources, path, from, environment, bounds) {
  const source = sources.get(path);
  return source && from <= source.code.length && from < source.reachable && (path !== main || environment || from < source.begin) &&
    atDocumentLevel(source.code, from, path === main ? environment : undefined) &&
    includesAtLevel(main, sources, path, environment, bounds);
}

function inBody(project, configuration, target, start, before) {
  if (target.path === project.main && (target.from <= start.start + start.raw.length || target.from >= before)) return false;
  const { sources, included } = configuration;
  return target.from >= 0 && inSourceLevel(project.main, sources, target.path, target.from, 'document', { before, included });
}

function planBiblatex(project, configuration, paths, target, start, end) {
  const { sources, resources, biblatex, manual, commands, styleCommands, resourceCommands } = configuration;
  const main = sources.get(project.main);
  if (manual || biblatex.length !== 1 || commands || styleCommands || resourceCommands !== resources.length) return null;
  const declare = ({ path, from }) => inSourceLevel(project.main, sources, path, from)
    && (path !== project.main || from < start.start);
  if (!atDocumentLevel(main.code, start.start) || !declare(biblatex[0]) ||
    resources.some((entry) => !declare(entry) || !localResource(entry.name, entry.options) ||
      !resolveProjectPath(project.main, entry.name))) return null;

  if (!inBody(project, configuration, target, start, end.start)) return null;

  const names = paths.map((path) => relativeProjectPath(project.main, path));
  if (names.some((name) => !localResource(name))) return null;
  const after = names.map((name) => '\\addbibresource{' + name + '}').join('\n');
  return { path: project.main, from: start.start, to: start.start, insert: after + '\n', before: '', after,
    line: main.rows.indexOf(start) + 1 };
}

function planDeclaration(project, configuration, paths, target) {
  const { sources, declarations, commands, resourceCommands, styleCommands, styles, biblatex, manual, printing } = configuration;
  const main = sources.get(project.main);
  if (!main) return null;
  const start = main.rows.find(({ code }) => code.trim() === '\\begin{document}');
  const end = main.rows.find(({ code }) => code.trim() === '\\end{document}');
  if (!start || !end || start.start >= main.reachable || end.start >= main.reachable) return null;
  if (biblatex.length) return planBiblatex(project, configuration, paths, target, start, end);

  if (manual || printing || resourceCommands || commands !== declarations.length ||
    declarations.length > 1 || styles.length !== styleCommands || styles.length > 1) return null;
  const root = project.main.slice(0, project.main.lastIndexOf('/') + 1);
  if (paths.some((path) => !path.startsWith(root) || !/\.bib$/.test(path) || !portableName(path.slice(root.length)))) return null;
  const added = paths.map((path) => path.slice(root.length, -4));
  const existing = declarations[0];
  if (!inBody(project, configuration, target, start, existing?.from ?? end.start)) return null;
  const configured = styles[0];
  if (configured && !atDocumentLevel(sources.get(configured.path).code, configured.from, 'document')) return null;
  const defaultStyle = configured ? '' : '\\bibliographystyle{plain}\n';
  if (!existing) {
    if (!atDocumentLevel(main.code, end.start, 'document')) return null;
    const after = defaultStyle + '\\bibliography{' + added.join(',') + '}';
    return { path: project.main, from: end.start, to: end.start, insert: '\n' + after + '\n', before: '', after, line: main.rows.indexOf(end) + 1 };
  }
  const before = project.files[project.main].slice(existing.from, existing.to);
  const rowStart = main.code.lastIndexOf('\n', existing.from - 1) + 1;
  const nextBreak = main.code.indexOf('\n', existing.to);
  const rowEnd = nextBreak < 0 ? main.code.length : nextBreak;
  if (existing.path !== project.main || existing.to > end.start ||
    existing.names.some((name) => !portableName(name)) || before.includes('\n') ||
    main.code.slice(rowStart, existing.from).trim() || main.code.slice(existing.to, rowEnd).trim() ||
    !atDocumentLevel(main.code, existing.from, 'document')) return null;
  const tail = existing.argument.match(/\s*$/)[0];
  const argument = existing.argument.trimEnd() + ',' + added.join(',') + tail;
  const after = defaultStyle + before.slice(0, existing.argFrom - existing.from) + argument + '}';
  return { path: project.main, from: existing.from, to: existing.to, insert: after, before, after, line: main.code.slice(0, rowStart).split('\n').length };
}

function keyLocation(source, path, { key, from, alias }) {
  return { path, alias, ...(Number.isInteger(from) ? { ...sourcePoint(source, from), length: key.length } : {}) };
}

export function bibliographyEntryLocation(project, path, key, entryFrom) {
  const source = project.files[path];
  if (typeof source !== 'string') return null;
  let found;
  for (const binding of bibliographyKeyBindings(source)) {
    if (!binding.citable || binding.key !== key || (entryFrom !== undefined && entryFrom !== binding.entryFrom)) continue;
    if (found) return { path };
    found = binding;
  }
  return found ? keyLocation(source, path, found) : { path };
}

function conflictingKey(files, linked, paths, aliases) {
  const owners = new Map();
  const added = new Set(paths);
  for (const path of [...linked, ...paths]) {
    const source = files[path];
    if (typeof source !== 'string') continue;
    for (const binding of bibliographyKeyBindings(source)) {
      const { key, alias } = binding;
      if (alias && !aliases) continue;
      const id = key.toLowerCase();
      const previous = owners.get(id);
      if (previous && added.has(path)) {
        return { key, locations: [keyLocation(files[previous.path], previous.path, previous.binding), keyLocation(source, path, binding)] };
      }
      if (!previous) owners.set(id, { path, binding });
    }
  }
  return null;
}

function declarationLocations(project, { declarations, resources }, paths) {
  const wanted = new Set(paths);
  return [...declarations.filter(({ names }) => names.some((name) => wanted.has(classicLibraryPath(project.main, name)))),
    ...resources.filter(({ name }) => wanted.has(resolveProjectPath(project.main, name)))]
    .map(({ path, from, to }) => ({ path, ...sourcePoint(project.files[path], from), length: to - from }));
}

export function reviewBibliographyLink(project, selectedPaths, target) {
  const configuration = inspect(project);
  const { linked, biblatex } = configuration;
  const paths = [...new Set(selectedPaths)].filter((path) => !linked.has(path));
  if (!paths.length || paths.some((path) => !/\.bib$/i.test(path) || typeof project.files[path] !== 'string')) return { link: null };
  if (usesSiglum(project.engine)) {
    const conflict = conflictingKey(project.files, linked, paths, biblatex.length > 0);
    if (conflict) return { link: null, conflict };
    const link = planDeclaration(project, configuration, paths, target);
    if (link) return { link };
  }
  return { link: null, declarations: declarationLocations(project, configuration, paths) };
}

export function bibliographyLinkPlan(project, selectedPaths, target) {
  return usesSiglum(project.engine) ? reviewBibliographyLink(project, selectedPaths, target).link : null;
}
