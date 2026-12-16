import inventory from './overleaf-runtime-inventory.json' with { type: 'json' };
import { sourceScope } from './authoring.js';
import { localLanguageFont } from './languageFonts.js';
import { glyphtexFandolArchiveBytes } from './glyphtexFandol.js';
import { applySourcePatches, declaredEngine, engines, languageEngine, usesSiglum } from './project.js';
import { importedMainChoice } from './projectImport.js';
import { resolveProjectPath } from './projectPaths.js';
import { literalSource, sourceCommands, texBranches, texGroup, topLevelCommands } from './sourceSyntax.js';
import { texInputPath } from './structure.js';
import { glyphtexBundleSha256, glyphtexLatinModernMath, glyphtexLatinModernRoman } from './runtime-config.js';
import { pinnedTexLiveArchives } from './texlive-packages.js';

const configLimit = 32 * 1024;
const sourceLimit = 4 * 1024 * 1024;
const sourceFileLimit = 256 * 1024;
const commandLimit = 1_500;
const findingLimit = 150;
const rcFiles = ['latexmkrc', '.latexmkrc'];
const rcEngines = { 1: 'pdflatex', 4: 'lualatex', 5: 'xelatex' };
const engineCommand = /^\$?(?:pdf|xe|lua)?latex$/u;
const shellFlag = /(?:^|\s)--?shell-escape(?:\s|$)/u;
const latexName = /^[A-Za-z][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*$/u;
const plainPath = /^[\p{L}\p{M}\p{N} ._/-]+$/u;
const packageCommands = new Set(['usepackage', 'RequirePackage', 'RequirePackageWithOptions']);
const classCommands = new Set(['documentclass', 'LoadClass', 'LoadClassWithOptions']);
const ctexClasses = new Set(['ctexart', 'ctexbook', 'ctexrep', 'ctexbeamer']);
// The default CTeX serif family includes bold and italic.
const fandolSerifFonts = ['FandolSong-Regular.otf', 'FandolSong-Bold.otf', 'FandolKai-Regular.otf'];
const ctexEngineFile = { lualatex: 'ctex-engine-luatex.def', xelatex: 'ctex-engine-xetex.def' };
const ctexOverrides = ['ctexopts.cfg', 'ctex-fontset-fandol.def',
  ...fandolSerifFonts.map(name => name.replace(/\.otf$/u, '.fontspec'))];
const fontCommands = new Set(['setmainfont', 'setsansfont', 'setmonofont', 'setmathfont',
  'setCJKmainfont', 'setCJKsansfont', 'setCJKmonofont']);
const mintedCommands = new Set(['mint', 'mintinline', 'inputminted', 'newmint', 'newminted', 'newmintinline', 'newmintedfile',
  'usemintedstyle', 'setminted', 'setmintedinline', 'listoflistings']);
const directShellCommands = new Set(['ShellEscape', 'DelayedShellEscape', 'immediateShellEscape']);
const inspectedCommands = new Set([...packageCommands, ...classCommands, ...fontCommands, ...mintedCommands, ...directShellCommands,
  'input', 'include', 'includeonly', 'bibliography', 'addbibresource', 'printbibliography', 'begin', 'end', 'endinput',
  'defaultfontfeatures', 'babelprovide', 'babelfont', 'IfFontExistsTF', 'directlua', 'latelua', 'write']);
const decoder = new TextDecoder('utf-8', { fatal: true });
const fontFile = /\.(?:otf|ttf|ttc)$/iu;

function readLatexmkSettings(files) {
  const candidates = rcFiles.filter(path => Object.hasOwn(files, path));
  if (!candidates.length) return { issues: [] };
  const issues = [];
  const settings = [];
  for (const path of candidates) {
    const value = files[path];
    if (value.length > configLimit) { issues.push({ kind: 'latexmkrc-unread', path }); continue; }
    let source;
    try { source = typeof value === 'string' ? value : decoder.decode(value); }
    catch { issues.push({ kind: 'latexmkrc-unread', path }); continue; }
    const settingsForFile = new Map();
    let complex = false;
    for (const [index, raw] of source.split(/\r\n?|\n/u).entries()) {
      const text = raw.trim();
      const line = index + 1;
      if (!text || text.startsWith('#')) continue;
      const main = /^@default_files\s*=\s*\(\s*(['"])([^'"]+)\1\s*,?\s*\)\s*;\s*(?:#.*)?$/u.exec(text);
      const scalar = /^\$([A-Za-z_]\w*)\s*=\s*(?:([0-9]+)|(['"])([^'"\\$@]*)\3)\s*;\s*(?:#.*)?$/u.exec(text);
      if (!main && !scalar) { complex = true; continue; }
      const key = main ? 'main' : scalar[1];
      const data = main?.[2] ?? scalar[2] ?? scalar[4];
      if (settingsForFile.has(key) && settingsForFile.get(key).value !== data) complex = true;
      settingsForFile.set(key, { value: data, path, line });
      if (engineCommand.test(key) && shellFlag.test(data)) issues.push({ kind: 'shell-escape', path, line });
    }
    if (complex) { issues.push({ kind: 'latexmkrc-unread', path }); continue; }
    const engine = settingsForFile.get('pdf_mode');
    const main = settingsForFile.get('main');
    const selected = engine && Object.hasOwn(rcEngines, engine.value) ? rcEngines[engine.value] : null;
    if (engine && !selected) issues.push({ kind: 'latexmkrc-engine', path, line: engine.line });
    const command = settingsForFile.get(selected ?? 'pdflatex');
    if (command && command.value !== selected && !new RegExp('^' + (selected ?? 'pdflatex') + ' (?:%O |%S |%O|%S)+$', 'u').test(command.value)) {
      issues.push({ kind: 'latexmkrc-command', path, line: command.line });
    }
    settings.push({ main, engine: selected && { ...engine, value: selected } });
  }
  if (candidates.length !== 1) return { issues: [...issues, { kind: 'latexmkrc-ambiguous', path: candidates[0] }] };
  const [setting] = settings;
  return { ...setting, issues };
}

export function overleafArchivePlan(plan) {
  const choice = plan.choice ?? importedMainChoice(plan.files);
  const { main } = readLatexmkSettings(plan.files);
  const named = main && plainPath.test(main.value) && resolveProjectPath('root.tex', main.value);
  if (choice.reason === 'saved' || !named || !choice.paths.includes(named)) return { ...plan, choice };
  return { ...plan, main: named, choice: { ...choice, main: named, reason: 'latexmkrc', evidence: main } };
}

const bundledSiglum = new Set(inventory.siglum.bundled);
const bundledGlyphtex = new Set(inventory.glyphtex.bundled);
const siglumDownloads = new Map(Object.entries(inventory.siglum.archives).flatMap(([archive, [digest, bytes, files]]) =>
  pinnedTexLiveArchives[archive] === digest ? files.map(file => [file, { archive, bytes }]) : []));
const glyphtexDownloads = new Map(Object.entries(inventory.glyphtex.archives).flatMap(([archive, [bytes, requires, files]]) =>
  files.map(file => [file, { archive, bytes,
    requiredArchives: requires.map(name => ({ archive: name, bytes: inventory.glyphtex.archives[name]?.[0] })).filter(entry => entry.bytes) }])));

function packageState(files, main, engine, requirement) {
  const file = requirement.name + (requirement.kind === 'class' ? '.cls' : '.sty');
  const local = resolveProjectPath(main, file);
  if (requirement.name === 'minted') return { state: 'unsupported' };
  if (local && Object.hasOwn(files, local)) return { state: 'included' };
  const siglum = usesSiglum(engine);
  if (siglum || inventory.glyphtex.bundleSha256 === glyphtexBundleSha256) {
    if ((siglum ? bundledSiglum : bundledGlyphtex).has(file)) return { state: 'bundled' };
    const resource = (siglum ? siglumDownloads : glyphtexDownloads).get(file);
    if (resource && (resource.archive !== 'luatexja' || engine === 'lualatex')) return { state: 'download', ...resource };
  }
  return { state: 'unverified' };
}

function selectsFandol(options = '', defaultPreset = false) {
  const entries = options.split(',').map(option => option.trim());
  const selections = entries.filter(option => /^fontset(?:\s*=|$)/u.test(option));
  // Limit this check to literal, flat options and one fontset selection.
  if (defaultPreset && !selections.length) return entries.every(option => !/[{}\\]/u.test(option));
  return selections.length === 1 && /^fontset\s*=\s*(?:fandol|\{\s*fandol\s*\})$/u.test(selections[0]) &&
    entries.every(option => option === selections[0] || !/[{}\\]/u.test(option));
}

function reportSources(files, main) {
  const visited = new Set();
  const active = new Set();
  const knownBranches = new Set(texBranches);
  const requirements = new Map();
  const issues = new Map();
  const bibliography = { resources: [], backends: new Set() };
  let xe = false, languageTools = false;
  let inspected = 0, commands = 0, partial = false, includes, unicode = false, lua = false, fandol, customFontDefaults = false;
  let documentStarted = false, includesFromInput = false;
  function problem(kind, evidence, detail, suppliedBy) {
    if (issues.size >= findingLimit) { partial = true; return; }
    const key = JSON.stringify([kind, evidence.path, detail, suppliedBy]);
    if (!issues.has(key)) issues.set(key, { kind, ...evidence, ...(detail && { detail }), suppliedBy });
  }
  function visit(path, documentInput = false) {
    const supplied = files[path];
    // Repeated preamble inputs can replace the active include selection.
    if (typeof supplied !== 'string' || visited.has(path) && (!documentInput || documentStarted)) return;
    if (active.has(path) || inspected >= sourceLimit || commands >= commandLimit) { partial = true; return; }
    const source = supplied.slice(0, Math.min(sourceFileLimit, sourceLimit - inspected));
    if (source.length < supplied.length) partial = true;
    inspected += source.length;
    visited.add(path);
    active.add(path);
    const code = literalSource(source);
    const lineBreak = /\n/gu;
    let nextLine = lineBreak.exec(code), line = 1;
    function invalidateIncludeSelection() {
      if (documentInput && !documentStarted && includesFromInput) {
        includes = undefined;
        includesFromInput = false;
      }
    }
    for (const { name, from, to } of topLevelCommands(code, knownBranches, invalidateIncludeSelection)) {
      if (name.startsWith('XeTeX')) xe = true;
      if (!inspectedCommands.has(name)) continue;
      if (name === 'babelprovide' || name === 'babelfont' || name === 'IfFontExistsTF') languageTools = true;
      if (commands === commandLimit) { partial = true; break; }
      commands++;
      const args = code.slice(to + Number(name === 'defaultfontfeatures' && code[to] === '+'), to + 4096);
      const options = texGroup(args, 0, '[', ']');
      const argument = texGroup(args, options?.to ?? 0);
      const value = argument?.text.trim();
      if (name === 'endinput' || path === main && name === 'end' && value === 'document') break;
      if (documentInput && name === 'begin' && value === 'document') documentStarted = true;
      while (nextLine && nextLine.index < from) { nextLine = lineBreak.exec(code); line++; }
      const evidence = { path, line };
      if (classCommands.has(name) || packageCommands.has(name)) {
        const kind = classCommands.has(name) ? 'class' : 'package';
        for (const requested of value?.split(',').map(item => item.trim()) ?? []) {
          if (!latexName.test(requested)) { partial = true; continue; }
          const key = kind + ':' + requested;
          if (!requirements.has(key)) {
            if (requirements.size === findingLimit) { partial = true; continue; }
            requirements.set(key, { name: requested, kind, ...evidence });
          }
          if (requested === 'polyglossia') languageTools = true;
          if (requested === 'xeCJK') xe = true;
          if (requested === 'minted') problem('minted', evidence);
          if (/^(?:fontspec|unicode-math|xeCJK|ctex(?:art|book|rep|beamer)?)$/iu.test(requested)) unicode = true;
          if (/^(?:luacode|luatexja(?:-fontspec)?|luamplib)$/u.test(requested)) lua = true;
          if (requested === 'biblatex') {
            const backend = /(?:^|,)\s*backend\s*=\s*\{?([A-Za-z0-9]+)\}?\s*(?:,|$)/u.exec(options?.text ?? '')?.[1];
            bibliography.backends.add(backend ?? 'biber');
            bibliography.evidence ??= evidence;
          }
          const child = resolveProjectPath(main, requested + (kind === 'class' ? '.cls' : '.sty'));
          if (!fandol && !customFontDefaults && (kind === 'class' ? ctexClasses.has(requested) : requested === 'ctex') &&
              !Object.hasOwn(files, child)) {
            // A leading class uses the runtime default unless it declares a preset. Earlier
            // commands can set options or load configuration beyond this static analysis.
            const defaultPreset = name === 'documentclass' && path === main && !code.slice(0, from).trim();
            if (selectsFandol(options?.text, defaultPreset)) fandol = { name: requested, evidence };
          }
          if (child) visit(child);
        }
      } else if (name === 'input' || name === 'include') {
        const reference = value ?? /^\s*([\p{L}\p{M}\p{N}._/-]+)(?=\s|$)/u.exec(args)?.[1];
        const child = reference && texInputPath(main, reference);
        if (child && (name === 'input' || !includes || includes.has(child))) {
          visit(child, documentInput && name === 'input' && !options);
        }
      } else if (name === 'includeonly' && value !== undefined && (path === main || documentInput && !documentStarted)) {
        const paths = value.split(',').filter(item => item.trim()).map(item => texInputPath(main, item));
        includes = path === main || paths.every(Boolean) ? new Set(paths) : undefined;
        includesFromInput = Boolean(includes) && path !== main;
      } else if (name === 'bibliography' || name === 'addbibresource') {
        if (name === 'bibliography') bibliography.classic = true;
        if (name === 'addbibresource') bibliography.biblatex = true;
        bibliography.evidence ??= evidence;
        for (const entry of value?.split(',').map(item => item.trim()) ?? []) {
          if (bibliography.resources.length >= findingLimit) { partial = true; break; }
          if (/^(?:[a-z][a-z0-9+.-]*:|\/)/iu.test(entry)) { problem('external-bibliography', evidence); continue; }
          if (!plainPath.test(entry)) { partial = true; continue; }
          const resource = resolveProjectPath(main, /\.bib$/iu.test(entry) ? entry : entry + '.bib');
          if (resource && !bibliography.resources.includes(resource)) bibliography.resources.push(resource);
          if (!resource || typeof files[resource] !== 'string') problem('bibliography-file', evidence, resource ?? entry);
        }
      } else if (name === 'printbibliography') {
        bibliography.biblatex = true;
        bibliography.evidence ??= evidence;
      } else if (name === 'begin' && value === 'thebibliography') {
        bibliography.manual = true;
        bibliography.evidence ??= evidence;
      } else if (name === 'defaultfontfeatures' && /(?:^|,)\s*(?:Path|Extension|UprightFont|BoldFont|ItalicFont|FontFace)\s*=/u.test(value ?? '')) {
        const families = options?.text.split(',').map(family => family.trim());
        if (!families || families.some(family => fandolSerifFonts.includes(family + '.otf'))) customFontDefaults = true;
      } else if (name === 'directlua' || name === 'latelua') lua = true;
      else if (mintedCommands.has(name)) problem('minted', evidence);
      else if (directShellCommands.has(name) || name === 'write' && /^\s*18\b/u.test(args)) {
        problem('shell-escape', evidence);
      } else if (fontCommands.has(name) && value && value.length <= 120 && !/[{}\\]/u.test(value)) {
        const fontOptions = options ?? texGroup(args, argument.to, '[', ']');
        const fontPath = /(?:^|,)\s*Path\s*=\s*\{?([^{}",]+)\}?/iu.exec(fontOptions?.text ?? '')?.[1]?.trim() ?? '';
        if (fontFile.test(value)) {
          const local = resolveProjectPath(main, fontPath + value);
          if (!local) problem('font-outside-project', evidence, value);
          else if (!Object.hasOwn(files, local)) {
            // The bare filename resolves when the bundled unicode-math package is loaded.
            const suppliedBy = name === 'setmathfont' && !fontOptions && value === glyphtexLatinModernMath.original
              && requirements.has('package:unicode-math') ? { engine: 'xelatex', archive: glyphtexLatinModernMath.archive } : undefined;
            problem('font-file', evidence, local, suppliedBy);
          }
        } else {
          let suppliedBy = name === 'setmainfont' && !fontOptions && value === glyphtexLatinModernRoman.name
            ? { engine: 'xelatex' } : undefined;
          if (name === 'setmathfont' && !fontOptions && value === glyphtexLatinModernMath.name && requirements.has('package:unicode-math')) {
            const { original, alias, path, archive } = glyphtexLatinModernMath;
            const overrides = [original, alias, path].some(key => Object.hasOwn(files, resolveProjectPath(main, key)));
            if (!overrides) suppliedBy = { engine: 'xelatex', archive };
          }
          if (!fontPath && !customFontDefaults && localLanguageFont(value)) {
            languageTools = true;
            suppliedBy = { engine: 'lualatex' };
          }
          problem('font-name', evidence, value, suppliedBy);
        }
      }
    }
    active.delete(path);
  }
  if (main) visit(main, true);
  return { requirements: [...requirements.values()], issues: [...issues.values()], bibliography, unicode, lua, partial, fandol, languageTools, xe };
}

function reportBibliography({ backends, classic, biblatex, manual, evidence, resources }, main, files) {
  const [backend] = backends;
  const method = backends.size > 1 ? 'unverified' : backend === 'bibtex' || backend === 'bibtex8' ? 'bibtex' :
    backend === 'biber' ? 'biber' : backend || biblatex ? 'unverified' : classic ? 'bibtex' : manual ? 'manual' : 'none';
  const saved = main?.replace(/\.tex$/iu, '.bbl');
  return { method, resources, ...(evidence && { evidence }), ...(saved && Object.hasOwn(files, saved) && { supplied: saved }) };
}

export function inspectOverleafProject(plan, { main = plan.choice?.main, engine } = {}) {
  const { files } = plan;
  if (typeof files[main] !== 'string') main = null;
  const config = readLatexmkSettings(files);
  const sources = reportSources(files, main);
  const header = main && /^[ \t\r\n]*(?:%[^\r\n]*(?:\r\n?|\n|$)[ \t\r\n]*)*/u.exec(files[main].slice(0, configLimit))[0];
  const directive = header && declaredEngine(header);
  const saved = plan.choice?.reason === 'saved' && main === plan.choice.main && engines.includes(plan.engine) ? plan.engine : null;
  const detected = main && (sources.lua ? 'lualatex' : sources.unicode ? 'xelatex' : 'pdflatex');
  const language = main && languageEngine(sources);
  const recommended = saved || language || config.engine?.value || directive || detected || null;
  const selected = engines.includes(engine) ? engine : recommended;
  const basis = !selected ? null : selected !== recommended ? 'selected' : saved ? 'saved' : language ? 'source' : config.engine ? 'latexmkrc' :
    directive ? 'directive' : selected === 'pdflatex' ? 'default' : 'source';
  const packages = main && selected ? sources.requirements.map(requirement => ({
    ...requirement, ...packageState(files, main, selected, requirement),
  })) : [];
  const hasProjectFile = name => Object.hasOwn(files, resolveProjectPath(main, name));
  const luaCtex = selected === 'lualatex' && packages.find(({ name, kind, archive }) =>
    archive === 'ctex' && (kind === 'class' ? ctexClasses.has(name) : name === 'ctex'));
  if (luaCtex && !hasProjectFile(ctexEngineFile.lualatex) &&
      !packages.some(({ name, kind }) => name === 'luatexja' && kind === 'package')) {
    const requirement = { kind: 'package', name: 'luatexja', path: luaCtex.path, line: luaCtex.line };
    packages.push({ ...requirement, ...packageState(files, main, selected, requirement) });
  }
  const archives = new Set(packages.filter(({ state }) => state === 'download').map(({ archive }) => archive));
  const issues = [...config.issues];
  for (const { suppliedBy, ...issue } of sources.issues) {
    if (suppliedBy && suppliedBy.engine === selected && (!suppliedBy.archive || archives.has(suppliedBy.archive))) continue;
    issues.push(issue);
  }
  const fandolMacros = selected === 'xelatex' ? 'east-asian-macros-v2' : luaCtex ? 'ctex' : null;
  if (fandolMacros && sources.fandol &&
      packages.some(({ name, archive }) => name === sources.fandol.name && archive === fandolMacros) &&
      !hasProjectFile(ctexEngineFile[selected]) && !ctexOverrides.some(hasProjectFile) &&
      fandolSerifFonts.some(name => !hasProjectFile(name))) {
    packages.push({ kind: 'font', name: 'Fandol', state: 'download', archive: 'fandol',
      bytes: glyphtexFandolArchiveBytes, ...sources.fandol.evidence });
  }
  const named = config.main && plainPath.test(config.main.value) && resolveProjectPath('root.tex', config.main.value);
  if (config.main && (!named || !plan.choice?.paths.includes(named))) issues.push({ kind: 'latexmkrc-main', ...config.main });
  const bibliography = reportBibliography(sources.bibliography, main, files);
  if (selected && !usesSiglum(selected) && bibliography.method === 'biber' && !bibliography.supplied) {
    issues.push({ kind: 'biber-engine', ...bibliography.evidence });
  }
  return { main: main || null, mainBasis: main === plan.choice?.main ? plan.choice.reason : 'selected', engine: selected,
    engineBasis: basis, ...(basis === 'latexmkrc' && { engineEvidence: config.engine }),
    packages, bibliography, issues, partial: sources.partial };
}

const listingsLanguages = new Map([['python', 'Python'], ['bash', 'bash'], ['c', 'C'], ['cpp', 'C++'], ['java', 'Java'],
  ['tex', 'TeX'], ['text', '']]);

const repairSourceFile = /\.(?:tex|ltx|sty|cls|cfg|def|clo|ldf|bbx|cbx|lbx|ins|dtx|tikz|bbl)$/iu;
const mintedMacro = /^(?:mint[A-Za-z@]*|inputminted|newmint[A-Za-z@]*|usemintedstyle|setminted(?:inline)?|listoflistings|listingscaption|listoflistingscaption)$/u;
const mintedDeclaration = /^([ \t]*)(\\usepackage[ \t]*\{[ \t]*minted[ \t]*\})[ \t]*\r?$/gmu;
const endOfLine = /^[ \t]*(?:%[^\r\n]*)?\r?$/u;
const inputLayerPackages = new Set(['import', 'subfiles', 'standalone', 'docmute', 'combine']);
const localTeXSupport = /\.(?:sty|cls|clo|cfg|def|fd|fontspec|ldf|bbx|cbx|lbx|ltx|ins|dtx|tikz|pgf|bbl)$/iu;
const bracedBodyCommands = new Set(['begin', 'end', 'documentclass', 'usepackage', 'RequirePackage', 'input', 'include',
  'title', 'author', 'date', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph',
  'textbf', 'textit', 'texttt', 'emph', 'label', 'ref', 'pageref', 'cite', 'includegraphics', 'caption', 'pagestyle', 'thispagestyle']);
const optionalBodyCommands = new Set(['documentclass', 'usepackage', 'RequirePackage', 'chapter', 'section', 'subsection',
  'subsubsection', 'paragraph', 'subparagraph', 'cite', 'includegraphics', 'caption']);
const starredBodyCommands = new Set(['chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'includegraphics']);
const argumentlessBodyCommands = new Set(['maketitle', 'tableofcontents', 'newpage', 'clearpage', 'cleardoublepage', 'par',
  'appendix', 'frontmatter', 'mainmatter', 'backmatter', 'raggedright', 'centering', 'hfill', 'newline', 'item', 'TeX', 'LaTeX',
  '{', '}', '$', '%', '_', '#', '&', '[', ']', '(', ')', '\\', ' ']);
const simpleBodyEnvironments = new Set(['document', 'abstract', 'center', 'flushleft', 'flushright', 'quote', 'quotation',
  'itemize', 'enumerate', 'description', 'figure', 'figure*', 'table', 'table*', 'equation', 'equation*', 'align', 'align*', 'displaymath']);

function mintedRepairEvidence(source) {
  const fences = [];
  let listing = false, literalOpen = false;
  function markFence(action, name, from, to) {
    literalOpen = action === 'begin';
    if (name === 'lstlisting') listing = true;
    if (name === 'minted') fences.push({ action, from, to });
  }
  const code = literalSource(source, undefined, {
    keepFencePrefix: true,
    onFenceStart: (...match) => markFence('begin', ...match),
    onFenceEnd: (...match) => markFence('end', ...match),
  });
  if (literalOpen) return null;
  // An unmatched canonical closer is masked by literalSource. Mark only those
  // closers, then use the same comment and literal-block rules to find real ones.
  const matched = new Set(fences.filter(({ action }) => action === 'end').map(({ from }) => from));
  const unmatched = new Set();
  const marked = source.replace(/\\end(?=[ \t]*\{minted\})/gu, (token, from) => {
    if (matched.has(from)) return token;
    unmatched.add(from);
    return '\\edX';
  });
  if (unmatched.size && [...sourceCommands(literalSource(marked, undefined, { keepFencePrefix: true }))].some(({ from }) => unmatched.has(from))) return null;
  return { code, fences, listing };
}

function projectMintedEvidence(files, main) {
  const paths = new Set([main, ...Object.keys(files).filter(path => repairSourceFile.test(path))]);
  const sources = new Map();
  let visited = 0, existingListing = false;
  for (const path of paths) {
    const input = files[path];
    if (!(typeof input === 'string' || input instanceof Uint8Array) || input.length > sourceFileLimit ||
        visited + input.length > sourceLimit) return null;
    visited += input.length;
    let source;
    try { source = (typeof input === 'string' ? input : decoder.decode(input)).replace(/\r(?!\n)/gu, '\n'); }
    catch { return null; }
    const evidence = mintedRepairEvidence(source);
    if (!evidence ||
        /(?:\blisting engine\s*=\s*minted|\bminted (?:language|options)\s*=|\\csname\s*(?:mint|inputminted|newmint))/u.test(evidence.code)) return null;
    const inputs = [];
    let declarations = 0, inputOverrides = false;
    for (const { name, from, to } of sourceCommands(evidence.code)) {
      if (mintedMacro.test(name)) return null;
      const packageProbe = name === 'tcbuselibrary' || name === '@ifpackageloaded' || name.startsWith('IfPackageLoaded');
      if (name !== 'begin' && name !== 'end' && name !== 'input' && name !== 'include' &&
          name !== 'PassOptionsToPackage' && !packageProbe && !packageCommands.has(name)) continue;
      const args = evidence.code.slice(to, to + 4096);
      const options = packageCommands.has(name) ? texGroup(args, 0, '[', ']') : null;
      const group = texGroup(args, options?.to ?? 0);
      const value = group?.text.trim();
      if (packageCommands.has(name)) {
        const packages = value?.split(',').map(item => item.trim()) ?? [];
        if (packages.includes('minted')) declarations++;
        if ((options && packages.includes('listings')) || packages.some(item => inputLayerPackages.has(item))) inputOverrides = true;
      }
      if ((name === 'begin' || name === 'end') && /^(?:minted|listing)\*?$/u.test(value ?? '')) return null;
      if (packageProbe && value?.split(',').some(item => item.trim() === 'minted')) return null;
      if (name === 'PassOptionsToPackage') {
        const packages = texGroup(args, group?.to ?? args.length)?.text.split(',').map(item => item.trim()) ?? [];
        if (packages.includes('minted')) return null;
        if (packages.includes('listings')) inputOverrides = true;
      }
      if (name === 'input' || name === 'include') {
        const reference = value ?? /^\s*([\p{L}\p{M}\p{N}._/-]+)(?=\s|$)/u.exec(args)?.[1];
        const child = reference && texInputPath(main, reference);
        if (!child || !Object.hasOwn(files, child)) return null;
        inputs.push({ name, from, end: group && to + group.to, value, child });
        paths.add(child);
      }
    }
    sources.set(path, { ...evidence, source, declarations, inputs, inputOverrides });
    existingListing ||= evidence.listing;
  }
  return { sources, existingListing };
}

function restOfLine(source, offset) {
  const end = source.indexOf('\n', offset);
  return source.slice(offset, end < 0 ? source.length : end);
}

function exactSourceScope(code, offset, environment) {
  const scope = sourceScope(code, offset);
  if (!scope || scope.braces || scope.conditional || scope.explicitGroups ||
      (environment ? scope.environments.length !== 1 || scope.environments[0] !== environment : scope.environments.length)) return false;
  // A line inside a multiline optional argument is not an independent statement.
  const mathEnd = { '$': '$', '$$': '$$', '\\[': '\\]', '\\(': '\\)' };
  let brackets = 0, math;
  for (const [token] of code.slice(0, offset).matchAll(/\\[^\n]|\$\$?|[\[\]]/gu)) {
    if (math) {
      if (token === math) math = undefined;
    } else if (token === '[') brackets++;
    else if (token === ']') {
      if (!brackets) return false;
      brackets--;
    } else if (Object.hasOwn(mathEnd, token)) math = mathEnd[token];
  }
  return !brackets && !math;
}

function hasCompleteBodyCommands(code) {
  // TeX can take a control sequence on the next row as an omitted argument. For
  // child repairs, require recognized commands with complete literal arguments.
  if (code.includes('^^')) return false;
  for (const { name, to } of sourceCommands(code)) {
    if (argumentlessBodyCommands.has(name)) continue;
    if (!bracedBodyCommands.has(name)) return false;
    const optionsAllowed = optionalBodyCommands.has(name);
    const start = to + Number(starredBodyCommands.has(name) && code[to] === '*');
    const options = optionsAllowed && texGroup(code, start, '[', ']');
    const argument = texGroup(code, options?.to ?? start);
    if (!argument || ((name === 'begin' || name === 'end') && !simpleBodyEnvironments.has(argument.text.trim()))) return false;
  }
  return true;
}

function provenMintedBodyInputs(main, files, sources, children, declarationAt) {
  // An implicit local class option, style or configuration can change input rules.
  if (Object.keys(files).some(path => localTeXSupport.test(path))) return false;
  const mainSource = sources.get(main);
  const documents = [...topLevelCommands(mainSource.code)].filter(({ name, to }) =>
    (name === 'begin' || name === 'end') && texGroup(mainSource.code, to)?.text.trim() === 'document');
  if (documents.length !== 2 || documents[0].name !== 'begin' || documents[1].name !== 'end' ||
      declarationAt >= documents[0].from) return false;

  // Each reachable file must close its own groups, branches and environments.
  const reachable = new Set([main]);
  for (const path of reachable) {
    const { code, inputOverrides, inputs } = sources.get(path);
    if (inputOverrides || !exactSourceScope(code, code.length) || !hasCompleteBodyCommands(code)) return false;
    for (const input of inputs) reachable.add(input.child);
  }

  const references = new Map(children.map(path => [path, []]));
  for (const [path, { inputs }] of sources) {
    for (const input of inputs) references.get(input.child)?.push({ ...input, path });
  }
  for (const child of children) {
    const uses = references.get(child);
    if (sources.get(child).declarations || !/\.tex$/iu.test(child) || typeof files[child] !== 'string' || uses.length !== 1) return false;
    const [{ path, name, from, end, value }] = uses;
    if (path !== main || name !== 'input' || !end || !value || !plainPath.test(value) ||
        from < documents[0].to || end > documents[1].from) return false;
    const exact = resolveProjectPath(main, value);
    const { source, code } = mainSource;
    const rowStart = source.lastIndexOf('\n', from - 1) + 1;
    if ((exact !== child && Object.hasOwn(files, exact)) || source.slice(rowStart, from).trim() ||
        source.slice(from, end).includes('\n') || !endOfLine.test(restOfLine(source, end)) ||
        !exactSourceScope(code, from, 'document')) return false;
  }
  return true;
}

function simpleMintedPatches({ source, code, fences }, fragment = false) {
  // Restore a token at each fence so the importer's top-level parser can reject
  // fences in macro definitions, conditional branches and explicit groups.
  let cursor = 0;
  const tokens = fences.map(({ from, to }) => {
    const token = code.slice(cursor, from) + '\\mintFence'.padEnd(to - from);
    cursor = to;
    return token;
  });
  const markup = tokens.join('') + code.slice(cursor);
  const active = new Set();
  let inDocument = fragment;
  for (const { name, from, to } of topLevelCommands(markup)) {
    if ((name === 'begin' || name === 'end') && texGroup(markup, to)?.text.trim() === 'document') {
      if (fragment) return null;
      inDocument = name === 'begin';
    } else if (inDocument && name === 'mintFence') {
      if (fragment && !exactSourceScope(markup, from)) return null;
      active.add(from);
    }
  }
  const changes = [];
  let opening;
  for (const { action, from, to } of fences) {
    const rowStart = source.lastIndexOf('\n', from - 1) + 1;
    const suffix = restOfLine(source, to);
    const nameFrom = to - 'minted}'.length;
    if (!active.has(from) || source.slice(rowStart, from).trim()) return null;
    if (action === 'begin') {
      const argument = /^[ \t]*\{([A-Za-z]+)\}/u.exec(suffix);
      if (opening !== undefined || !argument || !listingsLanguages.has(argument[1]) ||
          !endOfLine.test(suffix.slice(argument[0].length))) return null;
      const language = listingsLanguages.get(argument[1]);
      opening = to;
      changes.push({ from: nameFrom, to: to + argument[0].length, insert: 'lstlisting}' + (language ? '[language=' + language + ']' : '') });
    } else {
      if (opening === undefined || !endOfLine.test(suffix) || /\\end\s*\{lstlisting\}/u.test(source.slice(opening, from))) return null;
      opening = undefined;
      changes.push({ from: nameFrom, to: to - 1, insert: 'lstlisting' });
    }
  }
  return opening === undefined && changes.length < findingLimit ? changes : null;
}

export function prepareOverleafMintedRepair(plan, report) {
  const { main } = report;
  const { files } = plan;
  const source = files[main];
  if (typeof source !== 'string' || report.partial || Object.hasOwn(files, resolveProjectPath(main, 'minted.sty')) ||
      report.issues.some(item => item.kind === 'minted' && item.path !== main)) return null;
  const listed = report.packages.find(item => item.kind === 'package' && item.name === 'minted');
  if (listed?.path !== main) return null;
  const project = projectMintedEvidence(files, main);
  const evidence = project?.sources.get(main);
  if (evidence?.declarations !== 1) return null;
  const declarations = [...evidence.code.matchAll(mintedDeclaration)];
  if (declarations.length !== 1) return null;
  const [declaration] = declarations;
  if (listed.line !== evidence.source.slice(0, declaration.index).split('\n').length) return null;

  const children = [...project.sources].filter(([path, entry]) => path !== main && entry.fences.length).map(([path]) => path);
  if (children.length && !provenMintedBodyInputs(main, files, project.sources, children, declaration.index)) return null;
  const converting = evidence.fences.length > 0 || children.length > 0;
  const hasListings = report.packages.some(item => item.kind === 'package' && item.name === 'listings');
  if (converting && !hasListings && project.existingListing) return null;
  const changes = converting ? simpleMintedPatches(evidence) : [];
  if (!changes) return null;
  const patches = { [main]: changes };
  let editCount = changes.length;
  for (const child of children) {
    const edits = simpleMintedPatches(project.sources.get(child), true);
    if (!edits || (editCount += edits.length) >= findingLimit) return null;
    patches[child] = edits;
  }
  const from = declaration.index + declaration[1].length;
  const to = from + declaration[2].length;
  if (!endOfLine.test(restOfLine(evidence.source, to))) return null;
  if (converting && !hasListings) {
    const name = from + declaration[2].indexOf('minted');
    changes.push({ from: name, to: name + 'minted'.length, insert: 'listings' });
  } else {
    const note = converting ? 'uses the existing listings package' : 'disabled unused minted because it requires shell escape';
    changes.push({ from, to, insert: '% ' + source.slice(from, to) + ' % FellowEra ' + note + '.' });
  }

  const editedFiles = applySourcePatches({ ...files }, patches);
  const edits = Object.keys(patches).flatMap(path => {
    const updated = editedFiles[path].split(/\r\n?|\n/u);
    return files[path].split(/\r\n?|\n/u).flatMap((before, index) => before === updated[index] ? [] :
      [{ path, line: index + 1, before, after: updated[index] }]);
  });
  return { kind: converting ? 'replace-with-listings' : 'comment-unused', plan: { ...plan, files: editedFiles }, edits };
}

export function replaceSimpleOverleafMinted(plan, report) {
  return prepareOverleafMintedRepair(plan, report)?.plan ?? null;
}
