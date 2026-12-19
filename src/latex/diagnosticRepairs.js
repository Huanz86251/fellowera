import { plainText, preamblePackagePatch, sourcePoint, sourceScope } from './authoring.js';
import { bibliographyLinkPlan } from './bibtexLink.js';
import { compileCommandMatchesSource, compileEnvironmentStart, mismatchedEnvironment, runawayOpening, textUnderscoreError } from './diagnosticSourceDetails.js';
import { scanLiveSourceSyntax } from './liveSourceSyntax.js';
import { compileWarningTopic, missingCompilePackage } from './diagnostics.js';
import { graphicAlternatives } from './figures.js';
import { mathBlocks } from './mathEditing.js';
import { closestReferenceKey, manuscriptReferences } from './manuscript.js';
import { projectPath, resolveProjectPath } from './projectPaths.js';
import { referenceRows, referenceSearchForm } from './referenceTools.js';
import { commonTexPackages, coreTexCommandNames } from './sourceCompletion.js';
import { literalSource, sourceCommands, sourceLineRange, sourceSpanForLines, stripComment, texGroup } from './sourceSyntax.js';

export function compilePackageRepair(project, issue, previous) {
  const staged = previous?.packages ?? [];
  const suggestion = issue?.packageRepair;
  if (!suggestion || staged.includes(suggestion.package) || typeof project?.files[issue.path] !== 'string') return null;
  const path = project.main;
  const source = project.files[path];
  if (typeof source !== 'string') return null;
  let planned;
  try {
    planned = preamblePackagePatch(project, [...staged, suggestion.package].join(','), { afterPackages: true });
  } catch { return null; }
  if (!planned?.packages.includes(suggestion.package)) return null;
  const { patch, packages } = planned;
  const updated = source.slice(0, patch.from) + patch.insert + source.slice(patch.to);
  const start = patch.from + patch.insert.indexOf('\\usepackage');
  const anchors = [...(previous?.anchors ?? [])];
  const failing = (previous?.draft ?? project).files[issue.path];
  if (Number.isInteger(suggestion.offset) && suggestion.offset >= 0 &&
      failing.slice(suggestion.offset, suggestion.offset + suggestion.command.length) === suggestion.command) {
    let offset = suggestion.offset;
    if (previous && issue.path === path && offset >= previous.patch.from) {
      offset -= previous.patch.insert.length - (previous.patch.to - previous.patch.from);
    }
    if (offset >= 0 && project.files[issue.path].slice(offset, offset + suggestion.command.length) === suggestion.command) {
      anchors.push({ path: issue.path, offset, command: suggestion.command, package: suggestion.package });
    }
  }
  return { path, patch, packages, issue, anchors, ...sourcePoint(updated, start),
    draft: { ...project, files: { ...project.files, [path]: updated } } };
}

// Match the compiler's literal filename against the exact argument ending
// on the reported line. An inferred path or a macro expansion isn't a patch.
export function missingGraphicRepair(issue, project) {
  const { path, line, severity, message } = issue;
  if (severity !== 'error' || !project?.main || !/\.tex$/iu.test(path)) return null;
  const expected = /(?:^|:\s*)File\s+[`'‘“"]([^'’”"\\{}\r\n]+)['’”"]\s+(?:was )?not found\b/iu.exec(message)?.[1];
  const missing = resolveProjectPath(project.main, expected);
  if (!missing || Object.hasOwn(project.files, missing)) return null;
  const source = project.files[path];
  const row = sourceSpanForLines(source, line, line);
  if (!row || !source.slice(row.from, row.to).includes(expected)) return null;
  const code = literalSource(source.slice(0, row.to));
  let fix;
  for (const command of sourceCommands(code)) {
    if (command.name !== 'includegraphics') continue;
    const offset = command.to + (code[command.to] === '*' ? 1 : 0);
    const options = texGroup(code, offset, '[', ']');
    const group = texGroup(code, options?.to ?? offset);
    if (!group || group.start < row.from || group.text !== expected || source.slice(group.start, group.end) !== expected) continue;
    if (fix) return null;
    fix = { path, line, from: group.start, to: group.end, kind: 'replace', expected };
  }
  if (!fix) return null;
  const paths = graphicAlternatives(project, expected);
  return paths.length ? { fix, paths } : null;
}

export function graphicRepairTopic(plan, insert) {
  return { type: 'syntax', key: plan.fix.expected, fix: { ...plan.fix, insert } };
}

export function diagnosticSubject(issue, project, opening) {
  if (!project) return null;
  if (issue.severity === 'error') {
    if (issue.index) return issue.index;
    const spelling = spellingRepair(issue, project);
    if (spelling) return { type: 'spelling', key: spelling.expected, fix: spelling };
    const syntax = syntaxRepair(issue, project, opening);
    if (syntax) return { type: 'syntax', key: syntax.expected || syntax.insert.trim(), fix: syntax };
    const biber = /^Biber: Biber could not find (.+\.bib)\. Add that file to the project\.$/i.exec(issue.message);
    const bibtex = /^BibTeX failed: I couldn.t open database file (.+\.bib)\.?$/i.exec(issue.message);
    const path = biber?.[1] || (bibtex && resolveProjectPath(project.main, bibtex[1]));
    if (path && !Object.keys(project.files).some((name) => name.toLowerCase() === path.toLowerCase())) {
      try { return { type: 'database', path: projectPath(path) }; }
      catch { return null; }
    }
    return null;
  }
  const topic = compileWarningTopic(issue.message);
  return ['citation', 'reference', 'duplicate'].includes(topic.type) ? topic : null;
}

// Offer a diff only for a single authored token in a known context. In
// particular, never trade the document terminator for another environment.
function syntaxRepair(issue, project, opening) {
  const { hint, path, line } = issue;
  if (hint === 'brace') return closeHeading(project, opening === undefined ? runawayOpening(issue, project.files) : opening);
  if (!['text-underscore', 'text-ampersand', 'environment-mismatch'].includes(hint)) return null;
  if (!/\.tex$/iu.test(path) || !Object.hasOwn(project.files, path)) return null;
  const source = project.files[path];
  const row = sourceSpanForLines(source, line, line);
  if (!row) return null;
  const code = literalSource(source.slice(0, row.to));
  const raw = code.slice(row.from);
  if (hint === 'environment-mismatch') {
    const start = compileEnvironmentStart(issue, project.files);
    if (!start || start.line >= line) return null;
    const [, opened, , closed] = mismatchedEnvironment.exec(issue.message);
    const end = '\\end{' + closed + '}';
    if (raw.trim() !== end) return null;
    const from = row.from + raw.indexOf(end);
    const scope = sourceScope(code, from);
    if (!scope || scope.braces || scope.conditional || scope.explicitGroups ||
        scope.environments.length !== 2 || scope.environments[0] !== 'document' || scope.environments[1] !== opened ||
        sourceLineRange(source, scope.environmentStarts[1], scope.environmentStarts[1] + 1).fromLine !== start.line) return null;
    const replacement = '\\end{' + opened + '}';
    if (closed === 'document') {
      if (path !== project.main || !/^(?:itemize|enumerate|description|quote|quotation|center|flushleft|flushright)$/u.test(opened)) return null;
      const newline = source.slice(row.from - 2, row.from) === '\r\n' ? '\r\n' : '\n';
      return { path, line, from, to: from, kind: 'insert', expected: '', insert: replacement + newline + raw.slice(0, from - row.from) };
    }
    // Do not guess which side of an unrelated or nested pair the author meant.
    const lists = ['enumerate', 'itemize', 'description'];
    if (!lists.includes(opened) || !lists.includes(closed)) return null;
    return { path, line, from, to: from + end.length, kind: 'replace', expected: end, insert: replacement };
  }
  const symbol = hint === 'text-underscore' ? '_' : '&';
  const offset = raw.indexOf(symbol);
  if (offset < 0 || raw.lastIndexOf(symbol) !== offset || /[\\{}$]/u.test(raw)) return null;
  const from = row.from + offset;
  const scope = sourceScope(code, from);
  if (!scope || scope.braces || scope.conditional || scope.explicitGroups ||
      scope.environments.length !== 1 || scope.environments[0] !== 'document') return null;
  if (symbol === '_') {
    if (!textUnderscoreError(issue, project.files, raw.slice(0, offset + 1))) return null;
  } else if (!/^(?:LaTeX Error:\s*)?Misplaced alignment tab character &\.?$/iu.test(issue.message) ||
      mathBlocks(code, { includeUnclosed: true }).some(block => from >= block.from && from < block.to)) return null;
  return { path, line, from, to: from + 1, kind: 'replace', expected: symbol, insert: '\\' + symbol };
}

// The end of a paragraph is not necessarily the end of a macro argument.
// Only preview a closing brace for an isolated, single-line heading with
// literal text. A new scan must confirm that the patch restores structure.
function closeHeading(project, opening) {
  if (!opening || !/\.tex$/iu.test(opening.path)) return null;
  const { path, line, command } = opening;
  const source = project.files[path];
  const row = sourceSpanForLines(source, line, line);
  const prefix = source.slice(row.from, opening.to);
  const heading = /^\s*\\(part|chapter|(?:sub){0,2}section|(?:sub)?paragraph)\*?\s*(?:\[[^\[\]{}\\%]*\]\s*)?\{$/u.exec(prefix);
  if (!heading || (command && ![heading[1], '@xdblarg', '@sect', '@ssect', '@chapter', '@schapter'].includes(command))) return null;
  const tail = source.slice(opening.to, row.to);
  const title = stripComment(tail).trimEnd();
  if (!title.trim() || !plainText(title) || tail[title.length] === '%') return null;
  const scope = sourceScope(literalSource(source.slice(0, row.from)), row.from);
  if (!scope || scope.braces || scope.conditional || scope.explicitGroups ||
      scope.environments.length !== 1 || scope.environments[0] !== 'document') return null;
  const from = opening.to + title.length;
  const check = scanLiveSourceSyntax(source.slice(0, from) + '}' + source.slice(from));
  return check.status === 'complete' && !check.issues.length ?
    { path, line, from, to: from, kind: 'insert', expected: '', insert: '}' } : null;
}

function uniqueSpelling(name, choices) {
  return name.length >= 4 && !choices.includes(name) ? closestReferenceKey(name, choices) : null;
}

function spellingRepair(issue, project) {
  if (!issue.packageRepair && issue.hint !== 'command-expansion' && compileCommandMatchesSource(issue, project.files)) {
    const { command, offset: from } = issue.commandLocation;
    const name = uniqueSpelling(command.slice(1), coreTexCommandNames);
    return name ? { path: issue.path, line: issue.line, from, to: from + command.length,
      kind: 'replace', expected: command, insert: '\\' + name } : null;
  }
  const filename = missingCompilePackage(issue);
  if (!filename?.endsWith('.sty') || typeof project.main !== 'string' ||
      Object.hasOwn(project.files, resolveProjectPath(project.main, filename))) return null;
  const name = filename.slice(0, -4);
  const replacement = uniqueSpelling(name, commonTexPackages);
  if (!replacement) return null;
  const { path, line } = issue;
  const source = project.files[path];
  const row = sourceSpanForLines(source, line, line);
  if (!row || !/\.(?:tex|sty|cls)$/iu.test(path)) return null;
  const code = literalSource(source.slice(0, row.to));
  let fix;
  for (const command of sourceCommands(code)) {
    if (command.name === 'endinput' || command.name === 'begin' && texGroup(code, command.to)?.text.trim() === 'document') break;
    if (!['usepackage', 'RequirePackage', 'RequirePackageWithOptions'].includes(command.name)) continue;
    const options = texGroup(code, command.to, '[', ']');
    const group = texGroup(code, options?.to ?? command.to);
    if (!group || !/^\s*[\w.-]+(?:\s*,\s*[\w.-]+)*\s*$/u.test(group.text)) continue;
    const names = [...group.text.matchAll(/[\w.-]+/gu)];
    if (!names.some(([value]) => value === name || value === replacement)) continue;
    const scope = sourceScope(code, command.from);
    if (!scope || scope.environments.length || scope.braces || scope.conditional || scope.explicitGroups) continue;
    if (names.some(([value]) => value === replacement)) return null;
    for (const item of names) {
      if (item[0] !== name) continue;
      if (fix) return null;
      const from = group.start + item.index;
      const to = from + name.length;
      fix = { path, line: sourceLineRange(source, from, to).fromLine, from, to,
        kind: 'replace', expected: name, insert: replacement };
    }
  }
  return fix ?? null;
}

export function diagnosticGuidance(project, topic) {
  if (topic.type === 'index-entry') return topic;
  if (topic.type === 'database') return { ...topic, locations: [], fixes: [] };
  if (topic.type === 'spelling' || topic.type === 'syntax') return { ...topic, locations: [topic.fix], fixes: [topic.fix] };
  const { references, labels } = manuscriptReferences(project);
  if (topic.type === 'duplicate') return { ...topic, fixes: [], locations: labels.filter(({ name }) => name === topic.key) };
  const kind = topic.type === 'citation' ? 'cite' : 'ref';
  const locations = references.filter((entry) => entry.kind === kind && entry.key === topic.key);
  const definitions = kind === 'cite' ? referenceRows(project).filter((entry) => entry.kind === 'cite') : labels;
  const exact = definitions.filter(({ name }) => name === topic.key);
  if (kind === 'cite' && exact.length === 1 && !exact[0].linked && !exact[0].unusable) {
    const library = exact[0].path;
    const patch = locations.map(({ path, commandFrom: from }) => bibliographyLinkPlan(project, [library], { path, from })).find(Boolean);
    return { ...topic, locations, library, fixes: patch ? [{ ...patch, kind: 'link', expected: patch.before, library }] : [] };
  }
  const counts = new Map();
  for (const { name } of definitions) counts.set(name, (counts.get(name) ?? 0) + 1);
  const eligible = definitions.filter(({ name, linked, unusable }) => counts.get(name) === 1 && linked !== false && !unusable);
  const replacement = !exact.length && closestReferenceKey(topic.key, eligible.map(({ name }) => name));
  const fixes = replacement ? locations.map((location) => ({ ...location, kind: 'replace', expected: topic.key, insert: replacement })) : [];
  return { ...topic, locations, fixes, ambiguous: exact.length > 1 };
}

export function filterDiagnostics(rows, query, file) {
  const words = referenceSearchForm(query).trim().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    const locations = row.locations ?? [];
    if (file && !locations.some(({ path }) => path === file)) return false;
    if (!words.length) return true;
    const searchable = referenceSearchForm([row.message, row.searchText, row.key,
      ...locations.map(({ path, line }) => line ? path + ':' + line : path)].join(' '));
    return words.every((word) => searchable.includes(word));
  });
}
