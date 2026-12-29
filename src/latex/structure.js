import { assetInsertion, assetInsertionAt, assetName, atDocumentLevel, headingSpans, literalSource, outline, plainText,
  sectionLevels, sourceCommands, sourceLines, sourcePoint, sourceScope, texEscape, texGroup } from './authoring.js';
import { resolveProjectPath } from './projectPaths.js';

export const sections = {
  introduction: ['引言', 'Introduction'],
  methods: ['方法', 'Methods'],
  results: ['结果', 'Results'],
  discussion: ['讨论', 'Discussion'],
  conclusion: ['结论', 'Conclusion'],
};

const sectionInputs = ['input', 'include'];
const abstractTitle = ['摘要', 'Abstract'];
const withChapters = /^(?:book|report|memoir|scrbook|scrreprt|ctexbook|ctexrep)$/i;
const withAbstract = /^(?:article|report|IEEEtran|amsart|acmart|scrartcl|scrreprt|ctexart|ctexrep)$/i;
const rows = (source) => sourceLines(source).map(row => row.code);

export function texInputPath(main, value) {
  const name = value.trim().replace(/^\.\//, '');
  if (!name || /[\\{}#$\n]/.test(name)) return null;
  return resolveProjectPath(main, name + (/\.[\w]+$/.test(name) ? '' : '.tex'));
}

// A TeX primitive input also accepts a filename without braces. Read only
// complete literal names. Offsets must still point into the unmasked source.
const bareFilename = /[ \t\r\n]+([\p{L}\p{M}\p{N}._/-]+)(?=[ \t\r\n]|\\relax(?![A-Za-z@])|$)/uy;

export function bareInput(code, { name, to }, source = code) {
  if (name !== 'input') return null;
  bareFilename.lastIndex = to;
  const match = bareFilename.exec(code);
  if (!match) return null;
  const text = match[1], end = bareFilename.lastIndex, start = end - text.length;
  // A trailing percent joins the next line to the name. A masked verb or a
  // paragraph break before the name is not a separator either.
  if (source[end] && source[end] !== code[end] && !/[\r\n]/u.test(source[end])) return null;
  if (source.slice(start, end) !== text) return null;
  const lines = source.slice(to, start).split(/\r\n?|\n/u);
  if (!/^[ \t]*$/u.test(lines.pop()) || lines.some((line, i) =>
    !(i ? /^[ \t]*%/u : /^[ \t]*(?:%|$)/u).test(line))) return null;
  return { text, from: start, start, end, to: end };
}

export function inputArgument(code, command, source) {
  return texGroup(code, command.to) ?? bareInput(code, command, source);
}

function collectDocumentFiles(project, documentCode, collected, path, onInput) {
  if (collected.has(path) || typeof project.files[path] !== 'string') return;
  collected.add(path);
  const code = documentCode(path);
  for (const command of sourceCommands(code)) {
    if (!sectionInputs.includes(command.name)) continue;
    const group = inputArgument(code, command, project.files[path]);
    if (!group || /[{}\n]/.test(group.text)) continue;
    const name = texInputPath(project.main, group.text);
    if (!name || typeof project.files[name] !== 'string') continue;
    onInput?.(path, name, command.from);
    collectDocumentFiles(project, documentCode, collected, name, onInput);
  }
}

export function documentFiles(project, documentCode = (path) => literalSource(project.files[path]), onInput) {
  const collected = new Set();
  collectDocumentFiles(project, documentCode, collected, project.main, onInput);
  return [...collected];
}

function classStructure(project) {
  const source = project.files[project.main];
  const mainClass = typeof source === 'string'
    ? /\\documentclass\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/.exec(rows(source).join('\n'))?.[1].trim() || '' : '';
  const levels = mainClass.toLowerCase() === 'letter' ? [] : [
    ...(withChapters.test(mainClass) ? ['chapter'] : []), 'section', 'subsection',
    ...(mainClass.toLowerCase() === 'beamer' ? [] : ['subsubsection']),
  ];
  return { mainClass, levels, abstract: withAbstract.test(mainClass) || withChapters.test(mainClass) };
}

export function externalDocumentDeclarations(project) {
  const declarations = [];
  for (const path of documentFiles(project)) {
    const source = project.files[path];
    if (!/\\external(?:cite)?document\b/.test(source)) continue;
    const code = literalSource(source);
    for (const command of sourceCommands(code)) {
      if (!['externaldocument', 'externalcitedocument'].includes(command.name)) continue;
      const prefix = texGroup(code, command.to, '[', ']');
      const option = prefix && texGroup(code, prefix.to, '[', ']');
      const file = texGroup(code, option?.to ?? prefix?.to ?? command.to);
      if (!file) continue;
      const name = file.text.trim().replace(/^"(.*)"$/, '$1') + '.aux';
      declarations.push({ name, auxiliary: resolveProjectPath(project.main, name), prefix: prefix?.text || '',
        path, line: sourcePoint(source, command.from).line,
        direct: atDocumentLevel(code, command.from) || atDocumentLevel(code, command.from, 'document') });
    }
  }
  return declarations;
}

export function documentStructure(project) {
  const files = documentFiles(project);
  const headings = files.flatMap((path) => outline(project.files[path]).map((item) => ({ ...item, path })));
  return { ...classStructure(project), headings, files };
}

export function fullDocumentPlan(project, documentCode = (path) => literalSource(project.files[path])) {
  const preamble = new Set(), changes = {}, restrictions = [], blocked = [];
  function visit(path) {
    if (preamble.has(path) || preamble.size >= 256 || typeof project.files[path] !== 'string') return;
    preamble.add(path);
    const code = documentCode(path);
    for (const command of sourceCommands(code)) {
      if (command.name !== 'begin' && command.name !== 'input') continue;
      const group = inputArgument(code, command, project.files[path]);
      if (command.name === 'begin' && group?.text === 'document' && atDocumentLevel(code, command.from)) break;
      if (command.name !== 'input' || !group || !atDocumentLevel(code, command.from)) continue;
      const input = texInputPath(project.main, group.text);
      if (input) visit(input);
    }
  }
  visit(project.main);
  for (const path of documentFiles(project, documentCode)) {
    const source = project.files[path], code = documentCode(path);
    for (const command of sourceCommands(code)) {
      if (command.name !== 'includeonly') continue;
      const group = texGroup(code, command.to);
      const line = sourcePoint(source, command.from).line;
      if (!group || !preamble.has(path) || !atDocumentLevel(code, command.from)) {
        blocked.push({ path, line }); continue;
      }
      const before = source.slice(command.from, group.to);
      // Replace only the command, retaining every physical line and CRLF pair.
      const insert = before.replace(/[^\r\n]/g, ' ');
      (changes[path] ??= []).push({ from: command.from, to: group.to, insert });
      restrictions.push({ path, line, from: command.from, to: group.to, insert, before });
    }
  }
  if (!restrictions.length || blocked.length) return { project, restrictions, blocked, changes: null };
  return { project, restrictions, blocked, changes, path: restrictions[0].path, line: restrictions[0].line };
}

const sectionStops = ['appendix', 'frontmatter', 'mainmatter', 'backmatter', 'bibliography', 'bibliographystyle', 'printbibliography'];

export function documentIncludeOnly(project) {
  if (!Object.values(project.files).some((file) => typeof file === 'string' && file.includes('\\includeonly'))) return null;
  const { restrictions, blocked } = fullDocumentPlan(project);
  if (!restrictions.length && !blocked.length) return null;
  if (restrictions.length !== 1 || blocked.length) return false;
  const group = texGroup(literalSource(restrictions[0].before), '\\includeonly'.length);
  if (!group || /[\\{}#$]/.test(group.text)) return false;
  return new Set(group.text.split(',').map((name) => name.trim()));
}

function precedingComments(source, code, offset) {
  let start = code.lastIndexOf('\n', offset - 1) + 1;
  if (source.slice(start, offset).trim()) return offset;
  while (start > 0) {
    const previous = code.lastIndexOf('\n', start - 2) + 1;
    if (!/^[ \t]*%/.test(source.slice(previous, start))) break;
    start = previous;
  }
  return start;
}

function sectionBoundary(code, scope, from, root) {
  if (!scope || scope.braces || scope.conditional || scope.explicitGroups ||
      root && scope.environments[0] !== 'document') return null;
  let boundary = from;
  for (let i = scope.environments.length - 1; i >= Number(root); i--) {
    const name = scope.environments[i];
    const opening = scope.environmentStarts[i], environment = texGroup(code, opening + '\\begin'.length);
    let after = environment.to;
    if (name === 'multicols' || name === 'multicols*') {
      const columns = texGroup(code, after);
      if (!columns || !/^(?:[2-9]|10)$/.test(columns.text.trim()) || /^\s*\[/.test(code.slice(columns.to))) return null;
      after = columns.to;
    } else if (name !== 'landscape') {
      return null;
    }
    // Keep an opening layout with its first content and any accompanying comments.
    if (!code.slice(after, boundary).trim()) boundary = opening;
  }
  return boundary;
}

function orderedSections(project) {
  const events = [], live = new Set(), visits = new Map(), visibleFiles = new Set(), uncertainInputs = new Set();
  const includes = documentIncludeOnly(project);
  let excessive = false, dynamicInput = false, inputs = 0;

  function uncertain(input = false, child = null) {
    events.push({ kind: 'uncertain' });
    if (child) uncertainInputs.add(child);
    else if (input) dynamicInput = true;
  }

  function visit(path, entry = null, visible = true) {
    if (++inputs > 1024) {
      excessive = true;
      return;
    }
    const source = project.files[path];
    if (live.has(path) || typeof source !== 'string') {
      uncertain(true, path);
      return;
    }
    visits.set(path, (visits.get(path) || 0) + 1);
    if (visible) visibleFiles.add(path);
    live.add(path);
    const code = literalSource(source);
    const headings = new Map([...headingSpans(source, code)].map((heading) => [heading.from, heading]));
    const root = path === project.main;
    let opened = !root, exit = code.length, headingEnd = 0;
    for (const command of sourceCommands(code)) {
      const { name, from, to } = command;
      const heading = headings.get(from), headingCommand = sectionLevels.includes(name);
      const input = sectionInputs.includes(name), stop = sectionStops.includes(name);
      if (!headingCommand && !input && !stop && !['begin', 'end', 'endinput'].includes(name)) continue;
      const argument = input ? inputArgument(code, command, source) : name === 'begin' || name === 'end' ? texGroup(code, to) : null;
      const document = argument?.text === 'document', bibliography = argument?.text === 'thebibliography';
      if (!headingCommand && !input && !stop && name !== 'endinput' && !document && !bibliography) continue;
      const scope = sourceScope(code, from);
      if (!opened) {
        opened = name === 'begin' && document && scope && !scope.braces && !scope.conditional &&
          !scope.explicitGroups && !scope.environments.length;
        continue;
      }

      const boundary = sectionBoundary(code, scope, from, root);
      const child = input && argument && !argument.text.includes('\n') ? texInputPath(project.main, argument.text) : null;
      if (boundary === null || from < headingEnd || headingCommand && !heading ||
          input && (!child || name === 'include' && includes === false)) {
        uncertain(input, child);
        continue;
      }

      const local = { path, at: precedingComments(source, code, boundary), visible };
      const at = entry && !code.slice(0, boundary).trim() ? entry : local;
      if (name === 'endinput') {
        const end = code.indexOf('\n', to);
        if (code.slice(code.lastIndexOf('\n', from - 1) + 1, from).trim() ||
            code.slice(to, end === -1 ? code.length : end).trim()) uncertain();
        exit = from;
        break;
      } else if (input) {
        const childVisible = visible && (name !== 'include' || !includes || includes.has(argument.text.trim()));
        visit(child, at, childVisible);
        if (excessive) break;
      } else if (heading) {
        headingEnd = heading.to;
        events.push({ kind: 'heading', heading: { ...heading, path }, at, visible });
      } else if (stop || name === 'begin' && bibliography) {
        events.push({ kind: 'stop', at, command: stop ? '\\' + name : '\\begin{thebibliography}' });
      } else if (root && name === 'end' && document) {
        events.push({ kind: 'stop', at, command: '\\end{document}' });
        break;
      } else if (document) {
        uncertain();
      }
    }
    if (!root && (!atDocumentLevel(code, exit) || sourceScope(code, exit)?.explicitGroups)) uncertain();
    live.delete(path);
  }

  visit(project.main);
  if (excessive || dynamicInput) return null;
  const ambiguous = new Set();
  for (const path of uncertainInputs) {
    collectDocumentFiles(project, (file) => literalSource(project.files[file]), ambiguous, path);
  }
  return { events, visits, ambiguous, visibleFiles };
}

export function documentBodyFiles(project) {
  const flow = orderedSections(project);
  if (!flow) return [];
  return [...flow.visibleFiles].filter((path) => flow.visits.get(path) === 1 && !flow.ambiguous.has(path));
}

export function headingInsertionContext(project, target) {
  if (target?.kind !== 'heading') return null;
  const { levels } = classStructure(project);
  const flow = orderedSections(project);
  if (!flow) return null;
  const { events, visits, ambiguous } = flow;
  const matches = events.filter(({ heading }) => heading?.path === target.path &&
    heading.titleFrom <= target.from && target.to <= heading.titleTo);
  if (matches.length !== 1 || !matches[0].visible || visits.get(target.path) !== 1 || ambiguous.has(target.path)) return null;
  const match = matches[0], { heading } = match;
  const level = levels.indexOf(heading.type);
  if (level === -1) return null;
  const following = events.slice(events.indexOf(match) + 1).find((event) =>
    event.kind !== 'heading' || sectionLevels.indexOf(event.heading.type) <= sectionLevels.indexOf(heading.type));
  if (!following?.at?.visible || visits.get(following.at.path) !== 1 || ambiguous.has(following.at.path)) return null;
  const { path, at } = following.at;
  const headings = events.filter((event) => event.kind === 'heading' && event.visible).map((event) => event.heading);
  return { heading, headings, levels: levels.slice(level, level + 2), target: {
    path, at, line: sourcePoint(project.files[path], at).line,
    before: following.heading?.title || following.command,
  } };
}

function abstractPlacement(project, structure) {
  for (const path of structure.files) {
    const index = rows(project.files[path]).findIndex((line) => /\\begin\s*\{abstract\}/.test(line));
    if (index >= 0) return { existing: { path, line: index + 1 } };
  }
  const existing = structure.headings.find(({ title }) => abstractTitle.some((name) => name.toLowerCase() === title.trim().toLowerCase()));
  if (existing) return { existing };

  const body = project.files[project.main];
  const lines = sourceLines(body);
  const code = lines.map(row => row.code);
  const begin = code.findIndex((line) => /^\s*\\begin\s*\{document\}\s*$/.test(line));
  const end = code.findIndex((line, index) => index > begin && /^\s*\\end\s*\{document\}\s*$/.test(line));
  if (begin < 0 || end < 0) throw new Error('Put \\begin{document} and \\end{document} on their own lines before adding an abstract.');
  const inBody = (expression) => code.findIndex((line, index) => index > begin && index < end && expression.test(line));
  const title = inBody(/^\s*\\maketitle\b/);
  const front = inBody(/^\s*\\frontmatter\b/);
  const beforeTitle = /^(?:amsart|acmart)$/i.test(structure.mainClass);
  const after = beforeTitle ? (title >= 0 ? title - 1 : begin) : Math.max(begin, front, title);
  const snippet = withAbstract.test(structure.mainClass) ? '\\begin{abstract}\n\n\\end{abstract}' : '\\chapter*{Abstract}';
  const at = lines[after + 1].start;
  const newline = body[at - 1] === '\r' ? '\r' : '\n';
  return { path: project.main, line: after + 4, changes: {
    [project.main]: [{ from: at, to: at, insert: newline + snippet.replaceAll('\n', newline) + newline.repeat(2) }],
  }, additions: {} };
}

function headingPlacement(project, structure, location, level) {
  const path = structure.files.includes(location?.path) ? location.path : project.main;
  const code = rows(project.files[path]);
  const begin = path === project.main ? code.findIndex((line) => /\\begin\s*\{document\}/.test(line)) + 1 : 0;
  const cursor = location?.path === path && location.line > begin ? location.line : begin;
  const heading = cursor > begin && structure.headings.find((item) => item.path === path && item.line > cursor &&
    structure.levels.indexOf(item.type) >= 0 && structure.levels.indexOf(item.type) <= structure.levels.indexOf(level));
  const tail = code.findIndex((line, index) => index + 1 > cursor &&
    /^\s*\\(?:appendix|backmatter|bibliographystyle|bibliography|printbibliography)\b/.test(line)) + 1;
  const line = Math.min(heading?.line || Infinity, tail || Infinity);
  return { path, line: Number.isFinite(line) ? line : undefined, before: true };
}

export function structureInsertion(project, location, { kind, title, level, separate, unnumbered = false, context, model }) {
  const structure = model ?? documentStructure(project);
  if (kind === 'abstract') {
    if (!structure.abstract) throw new Error('The active document class has no supported abstract block.');
    return abstractPlacement(project, structure);
  }
  if (!(context?.levels || structure.levels).includes(level)) throw new Error('Choose a heading level supported at this position.');
  const name = texEscape(title);
  if (!name) throw new Error('Enter a heading title.');
  if (Object.hasOwn(sections, kind)) {
    const names = [title, ...sections[kind]].map((value) => value.trim().toLowerCase());
    const existing = (context?.headings ?? structure.headings).find((item) => names.includes(item.title.trim().toLowerCase()));
    if (existing) return { existing };
  }
  const snippet = '\\' + level + (unnumbered ? '*' : '') + '{' + name + '}';
  const target = context?.target ?? headingPlacement(project, structure, location, level);
  const insert = (value) => context ? assetInsertionAt(project, target.path, target.at, value) : assetInsertion(project, target, value);
  const heading = { title: plainText(name) ?? title.trim(), raw: snippet };
  if (!separate) {
    const change = insert(snippet);
    const patch = change.changes[change.path][0];
    const from = patch.from + patch.insert.indexOf(snippet);
    return { ...change, additions: {}, heading: { ...heading, path: change.path, from } };
  }
  const stem = title.normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 64).toLowerCase() || level;
  const folder = level === 'chapter' ? 'chapters' : 'sections';
  const { path, relative } = assetName(stem + '.tex', project, folder);
  const change = insert('\\input{' + relative.slice(0, -4) + '}');
  return { ...change, path, line: 2, additions: { [path]: snippet + '\n\n' },
    heading: { ...heading, path, from: 0 } };
}
