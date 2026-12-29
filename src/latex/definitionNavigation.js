import { referenceDefinitions, sourcePoint } from './authoring.js';
import { bibtexBlocks } from './bibtexEntries.js';
import { linkedBibliographies } from './bibtexLink.js';
import { citationCommand, hasCitationPrefix, literalCitation, validReferenceKey } from './citationSyntax.js';
import { labelReferenceDetails } from './labelReferences.js';
import { literalSource, sourceCommands, texGroup } from './sourceSyntax.js';
import { bareInput, documentFiles, texInputPath } from './structure.js';

const references = new Set(['ref', 'eqref', 'autoref', 'nameref', 'cref', 'Cref', 'pageref']);
const inputs = new Set(['input', 'include']);
const flatArgument = /\s*\{([^{}\\]*)\}/uy;
const staticInput = /^(?!\/)[^"\\{}#$%^~:\u0000-\u001f\u007f]+$/u;
const navigationPrefix = /\\(?:ref|eqref|autoref|nameref|[cC]ref|pageref|input|include)/u;
const inputPrefix = /\\(?:input|include)(?![A-Za-z@])/u;
const sourceLinesOnly = (source) => source.replace(/\r(?!\n)/gu, '\n');

function sourceToken(kind, command, commandTo, { key: name, from, to }) {
  return { kind, name, from, to, commandFrom: command.from, commandTo, command: command.name };
}

export function definitionTokens(source) {
  if (typeof source !== 'string' || (!navigationPrefix.test(source) && !hasCitationPrefix(source))) return [];
  const code = literalSource(sourceLinesOnly(source));
  const tokens = [];
  for (const command of sourceCommands(code)) {
    const { name, to } = command;
    if (citationCommand(name)) {
      const citation = literalCitation(code, command);
      if (!citation || citation.inclusion) continue;
      for (const key of citation.keys) {
        if (source.slice(key.from, key.to) === key.key) tokens.push(sourceToken('citation', command, citation.to, key));
      }
      continue;
    }
    const input = inputs.has(name);
    if (!input && !references.has(name)) continue;
    const bare = bareInput(code, command, source);
    if (bare) {
      if (staticInput.test(bare.text)) tokens.push(sourceToken('input', command, bare.to, { key: bare.text, from: bare.start, to: bare.end }));
      continue;
    }
    // Reference names and input paths are flat literal arguments. Stop at a
    // nested group or macro without scanning for its matching closing brace.
    flatArgument.lastIndex = to + Number(!input && code[to] === '*');
    const argument = flatArgument.exec(code);
    if (!argument) continue;
    const commandTo = flatArgument.lastIndex;
    const names = name === 'cref' || name === 'Cref' ? argument[1].split(',') : [argument[1]];
    let start = commandTo - argument[1].length - 1;
    for (const value of names) {
      const key = value.trim();
      const from = start + value.indexOf(key);
      const to = from + key.length;
      if ((input ? staticInput.test(key) : validReferenceKey(key)) && source.slice(from, to) === key) {
        tokens.push(sourceToken(input ? 'input' : 'reference', command, commandTo, { key, from, to }));
      }
      start += value.length + 1;
    }
  }
  return tokens.sort((left, right) => left.from - right.from);
}

export function definitionTokenAt(tokens, position, side = 1) {
  const offset = position - Number(side < 0);
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const token = tokens[middle];
    if (offset < token.from) high = middle;
    else if (offset >= token.to) low = middle + 1;
    else return token;
  }
  return null;
}

// Workbench file snapshots are immutable. Cache scopes separately when the
// main document changes and leave bibliography work lazy until a citation.
const projectIndexes = new WeakMap();

function projectIndex(project) {
  const { main, files } = project;
  let byMain = projectIndexes.get(files);
  if (!byMain) projectIndexes.set(files, byMain = new Map());
  let index = byMain.get(main);
  if (!index) {
    const masked = new Map();
    function maskedSource(path) {
      if (!masked.has(path)) masked.set(path, literalSource(sourceLinesOnly(files[path])));
      return masked.get(path);
    }
    const paths = new Set(documentFiles(project, path => inputPrefix.test(files[path]) ? maskedSource(path) : ''));
    index = { paths, maskedSource, labelEntries: new Map(), labelTargets: new Map(), labelTitles: new Map(),
      citationScopes: new Map(), bibliographyKeys: new Map() };
    byMain.set(main, index);
  }
  return index;
}

function addLocation(locations, key, location) {
  if (!locations.has(key)) locations.set(key, []);
  locations.get(key).push(location);
}

function locateLabels(project, index, name) {
  const targets = [];
  const literalKey = '{' + name + '}';
  for (const path of index.paths) {
    const raw = project.files[path];
    // The exact parser requires a flat key with no whitespace, so this raw
    // prefilter also admits a comment or line break before the opening brace.
    if (!raw.includes(literalKey) || !raw.includes('\\label') || /\.bib$/iu.test(path)) continue;
    const source = sourceLinesOnly(raw);
    if (!index.labelEntries.has(path)) {
      index.labelEntries.set(path, referenceDefinitions({ [path]: source }, { positions: true }));
    }
    for (const { name: key, from, to, line: definitionLine } of index.labelEntries.get(path)) {
      if (key !== name) continue;
      if (!index.labelTitles.has(path)) index.labelTitles.set(path, labelReferenceDetails(source));
      const details = index.labelTitles.get(path).get(from);
      const title = details?.candidateOnly ? undefined : details?.title;
      const point = sourcePoint(source, to - name.length - 1);
      targets.push({ path, ...point, selectionLength: name.length,
        ...(point.line !== definitionLine && { definitionLine }), ...(title && { title }) });
    }
  }
  return targets;
}

function labelTargets(project, index, name) {
  if (!index.labelTargets.has(name)) index.labelTargets.set(name, locateLabels(project, index, name));
  return index.labelTargets.get(name).map(target => ({ ...target }));
}

const bibliographyEnvironments = new Set(['refsection', 'bibunit', 'thebibliography']);
const bibliographyPackages = new Set(['chapterbib', 'bibunits', 'multibib', 'bibtopic']);
const sectionOption = /(?:^|,)\s*refsection\s*=/u;
const bibliographyScopeWords = /refsection|bibunit|bibliographyunit|thebibliography|chapterbib|multibib|bibtopic/u;

// Global library declarations cannot identify the library selected by a
// local refsection or separate bibliography unit.
function scopedBibliography(code) {
  for (const { name, to } of sourceCommands(code)) {
    if (name === 'newrefsection' || name === 'bibliographyunit') return true;
    if (name === 'begin' && bibliographyEnvironments.has(texGroup(code, to)?.text)) return true;
    if (name === 'ExecuteBibliographyOptions' && sectionOption.test(texGroup(code, to)?.text ?? '')) return true;
    if (name !== 'usepackage' && name !== 'RequirePackage') continue;
    const options = texGroup(code, to, '[', ']');
    const packages = texGroup(code, options?.to ?? to)?.text.split(',').map(part => part.trim()) ?? [];
    if (packages.some(pkg => bibliographyPackages.has(pkg)) ||
        packages.includes('biblatex') && options && sectionOption.test(options.text)) return true;
  }
  return false;
}

function citationLibraries(project, index, path, to) {
  index.scoped ??= [...index.paths].some(path => bibliographyScopeWords.test(project.files[path]) && scopedBibliography(index.maskedSource(path)));
  if (index.scoped) return null;
  if (!index.citationScopes.has(path)) index.citationScopes.set(path, new Map());
  const scopes = index.citationScopes.get(path);
  if (!scopes.has(to)) scopes.set(to, linkedBibliographies(project, { path, to }));
  return scopes.get(to);
}

function libraryKeys(source) {
  const locations = new Map();
  try {
    for (const { type, key, keyFrom } of bibtexBlocks(source, false)) {
      if (key && type !== 'xdata') addLocation(locations, key, keyFrom);
    }
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  return locations;
}

function citationTargets(project, index, path, token) {
  const results = [];
  for (const library of citationLibraries(project, index, path, token.commandTo) ?? []) {
    const source = project.files[library];
    if (!/\.bib$/iu.test(library) || typeof source !== 'string') continue;
    if (!index.bibliographyKeys.has(library)) index.bibliographyKeys.set(library, libraryKeys(source));
    const locations = index.bibliographyKeys.get(library);
    if (!locations) return [];
    for (const at of locations.get(token.name) ?? []) {
      results.push({ path: library, ...sourcePoint(sourceLinesOnly(source), at), selectionLength: token.name.length });
    }
  }
  return results;
}

export function definitionTargets(project, path, token) {
  const source = project?.files?.[path];
  if (typeof source !== 'string' || typeof project.main !== 'string' || typeof project.files[project.main] !== 'string' || !token ||
      source.slice(token.from, token.to) !== token.name ||
      !source.startsWith('\\' + token.command, token.commandFrom)) return [];
  const index = projectIndex(project);
  if (!index.paths.has(path)) return [];
  if (token.kind === 'input' && token.commandTo === token.to) {
    const command = { name: token.command, to: token.commandFrom + token.command.length + 1 };
    const bare = bareInput(index.maskedSource(path), command, source);
    if (!bare || bare.start !== token.from || bare.end !== token.to) return [];
  } else if (source[token.commandTo - 1] !== '}') return [];
  if (token.kind === 'reference') return labelTargets(project, index, token.name);
  if (token.kind === 'citation') return citationTargets(project, index, path, token);
  if (token.kind !== 'input') return [];
  const target = texInputPath(project.main, token.name);
  return target && Object.hasOwn(project.files, target) && typeof project.files[target] === 'string'
    ? [{ path: target, line: 1, column: 1 }] : [];
}
