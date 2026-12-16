import { literalSource, sourceCommands, texGroup } from './sourceSyntax.js';
import { resolveProjectPath } from './projectPaths.js';
import { localLanguageFont, scriptForFont } from './languageFonts.js';

const fontKey = name => name.toLowerCase().replace(/[ -]/gu, '');

// TeX Live language.dat.lua names. The ordinary file-to-package index contains
// sty/cls files but omits these loader .tex and pattern .txt files.
const languages = new Set(('afrikaans albanian ancientgreek arabic armenian basque belarusian bulgarian catalan chinese ' +
  'churchslavonic coptic croatian czech danish dutch english esperanto estonian ethiopic farsi finnish french friulan galician ' +
  'georgian german greek hebrew hungarian icelandic indic indonesian interlingua irish italian kazakh kurmanji latin latvian ' +
  'lithuanian macedonian mongolian norwegian occitan piedmontese polish portuguese romanian romansh russian sanskrit serbian ' +
  'slovak slovenian spanish swedish thai turkish turkmen ukrainian uppersorbian vietnamese welsh').split(' '));
const aliases = new Map(Object.entries({
  ancientgreek: 'ibycus', chinese: 'pinyin', english: 'ukenglish british usenglishmax', ethiopic: 'amharic geez',
  farsi: 'persian', finnish: 'schoolfinnish', french: 'patois francais', german: 'ngerman swissgerman',
  greek: 'polygreek monogreek', indic: 'assamese bengali gujarati hindi kannada malayalam marathi oriya pali panjabi punjabi tamil telugu',
  latin: 'classiclatin liturgicallatin', mongolian: 'mongolianlmc', norwegian: 'bokmal norsk nynorsk', portuguese: 'portuges brazil brazilian',
  serbian: 'serbianc', slovenian: 'slovene', spanish: 'espanol',
}).flatMap(([name, variants]) => variants.split(' ').map(alias => [alias, name])));

const scriptForLanguage = new Map(Object.entries({
  Arabic: 'arabic farsi persian urdu', Armenian: 'armenian', Bengali: 'bengali', Devanagari: 'hindi marathi sanskrit nepali',
  Ethiopic: 'amharic', Georgian: 'georgian', Gujarati: 'gujarati', Gurmukhi: 'punjabi', Hebrew: 'hebrew',
  Kannada: 'kannada', Khmer: 'khmer', Lao: 'lao', Malayalam: 'malayalam', Myanmar: 'burmese', Oriya: 'odia oriya',
  Sinhala: 'sinhala', Tamil: 'tamil', Telugu: 'telugu', Thai: 'thai',
}).flatMap(([script, names]) => names.split(' ').map(name => [name, script])));
const rtlLanguages = new Set(['arabic', 'farsi', 'hebrew', 'urdu', 'sindhi', 'pashto']);
const fontCommand = /^(?:set(?:main|sans|mono|roman)font|fontspec|newfontf(?:ace|amily)|babelfont)$/u;
const fileProbe = /^(?:Input)?IfFileExists$/u;
const specialSource = /\\(?:babelprovide|IfFontExistsTF|(?:Input)?IfFileExists|set(?:main|other|default)languages?|babelfont|usepackage|RequirePackage|input|include|documentclass|LoadClass|set(?:main|sans|mono|roman)font|fontspec|newfontf(?:ace|amily))\b/u;
const localFile = /^[a-zA-Z0-9][a-zA-Z0-9+_.-]*\.(?:sty|cls|def|fd|clo|cfg|ldf|tex|bbx|cbx|bst|lbx|lua)$/u;

function literalProbes(code, register) {
  // A short wrapper can repeatedly check different literal names. Resolve
  // only plain argument substitution, leaving all macro execution to TeX.
  const wrappers = new Map();
  const definition = /\\(?:newcommand|renewcommand|providecommand)\*?\s*(?:\{\\([A-Za-z@]+)\}|\\([A-Za-z@]+))\s*\[([12])\]\s*\{\s*\\((?:Input)?IfFileExists|IfFontExistsTF)\s*\{([a-zA-Z0-9._#-]+)\}/gu;
  for (const [, braced, plain, count, type, template] of code.matchAll(definition)) {
    wrappers.set(braced || plain, { count: Number(count), type, template });
  }
  for (const { name, to } of sourceCommands(code)) {
    const wrapper = wrappers.get(name);
    if (!wrapper && !fileProbe.test(name) && name !== 'IfFontExistsTF') continue;
    const args = code.slice(to, to + 1024);
    const first = texGroup(args, 0);
    if (!first) continue;
    const second = wrapper?.count === 2 && texGroup(args, first.to);
    if (wrapper?.count === 2 && !second) continue;
    const value = wrapper ? wrapper.template.replace('#1', () => first.text).replace('#2', () => second?.text ?? '') : first.text;
    if (!/[{}#\\]/u.test(value)) register(wrapper?.type ?? name, value.trim());
  }
}

function addFontNames(code, add) {
  for (const { name, to } of sourceCommands(code)) {
    if (!fontCommand.test(name)) continue;
    const args = code.slice(to, to + 2048);
    const options = texGroup(args, 0, '[', ']');
    let index = options?.to ?? 0;
    if (name.startsWith('newfontf')) {
      const command = /^\s*(?:\\[A-Za-z@]+|\{\\[A-Za-z@]+\})/u.exec(args.slice(index));
      if (!command) continue;
      index += command[0].length;
    } else if (name === 'babelfont') {
      const family = texGroup(args, index);
      if (!family) continue;
      index = family.to;
    }
    const features = texGroup(args, index, '[', ']');
    const family = texGroup(args, features?.to ?? index);
    if (!family || /[{}#\\/]/u.test(family.text)) continue;
    const extra = texGroup(args, family.to, '[', ']');
    if ([options, features, extra].some(group => /(?:^|,)\s*(?:Path|Extension|UprightFont)\s*=/iu.test(group?.text ?? ''))) continue;
    add(family.text.trim(), name === 'babelfont');
  }
}

export function languageResources(project) {
  const lua = project.engine === 'lualatex';
  const packages = new Set(), fonts = new Set(), fileChecks = new Set(), fontChecks = new Set(), bundles = new Set();
  const defaultScripts = new Map(), namedProbes = new Set();
  let bidi = false, polyglossia = false, modernBabel = false, biblatex = false, customFont = false;
  function language(input) {
    const name = input.trim().toLowerCase();
    const archive = aliases.get(name) || name;
    if (scriptForLanguage.has(name)) defaultScripts.set(name, scriptForLanguage.get(name));
    bidi ||= rtlLanguages.has(archive);
    if (lua && languages.has(archive) && name !== 'english') packages.add('hyphen-' + archive);
  }
  function font(name, check) {
    if (!lua || !name) return;
    const file = localLanguageFont(name);
    if (file) fonts.add(file);
    else if (check) fontChecks.add(name);
  }
  const sources = new Set([project.main]);
  for (const path of sources) {
    const raw = project.files[path];
    if (typeof raw !== 'string' || !specialSource.test(raw)) continue;
    const code = literalSource(raw.replace(/\r\n?/gu, '\n'), undefined, { keepFencePrefix: true });
    // Follow literal inputs and local packages only. Other independent main
    // files in a thesis ZIP must not affect this document's language hooks.
    for (const [, command, body] of code.matchAll(/\\(input|include|documentclass|LoadClass|usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/gu)) {
      const ext = /^(?:input|include)$/u.test(command) ? 'tex' : /class$/iu.test(command) ? 'cls' : 'sty';
      for (const item of body.split(',')) {
        const name = item.trim();
        const child = resolveProjectPath(project.main, /\.[\w]+$/u.test(name) ? name : name + '.' + ext);
        if (child && Object.hasOwn(project.files, child)) sources.add(child);
        else if (!lua && name === 'lmodern' && ext === 'sty') bundles.add('fonts-lm-type1');
      }
    }
    if (code.includes('IfFileExists') || code.includes('IfFontExistsTF')) {
      literalProbes(code, (type, value) => {
        if (type === 'IfFontExistsTF') {
          font(value, true);
          if (/^[a-zA-Z0-9][a-zA-Z0-9 -]{0,127}$/u.test(value)) namedProbes.add(value);
        }
        else if (localFile.test(value) && !Object.hasOwn(project.files, resolveProjectPath(project.main, value))) fileChecks.add(value);
      });
    }
    if (!lua) continue;
    if (/font|Font/u.test(code)) addFontNames(code, font);
    customFont ||= /\\(?:setmainfont|setromanfont|newfontfamily|babelfont)\b/u.test(code);
    modernBabel ||= /\\babelprovide\b/u.test(code);
    for (const match of code.matchAll(/\\(?:set(?:main|other|default)languages?|babelprovide)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/gu)) {
      for (const name of match[1].split(',')) language(name);
    }
    for (const [, options, libraries] of code.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\]\s*)?\{([^{}]+)\}/gu)) {
      for (const item of libraries.split(',')) {
        const library = item.trim();
        if (library === 'babel' && options) for (const name of options.split(',')) language(name);
        polyglossia ||= library === 'polyglossia';
        biblatex ||= library === 'biblatex';
      }
    }
  }
  if (polyglossia || modernBabel) {
    for (const pkg of bidi && polyglossia ? ['fontspec', 'luabidi'] : ['fontspec']) {
      if (!Object.hasOwn(project.files, resolveProjectPath(project.main, pkg + '.sty'))) packages.add(pkg);
    }
  }
  if (customFont || !(polyglossia || modernBabel)) defaultScripts.clear();
  for (const script of defaultScripts.values()) font('Noto Sans ' + script);
  return { packages, fonts, fileChecks, fontChecks, bundles, defaultScripts, namedProbes, polyglossia, rtlBibliography: bidi && polyglossia && biblatex };
}

const dictionaryLanguages = new Map([['Thai', 'th'], ['Lao', 'lo'], ['Khmer', 'km'], ['Myanmar', 'my']]);
const longRun = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]{16,}/u;

// LuaTeX has no equivalent to XeTeX's ICU line breaker. Add discretionary
// glue at word boundaries only in ordinary prose, never inside a command's
// arguments, comments or verbatim text. Keep all source line numbers intact.
export function dictionaryBreaks(source, main) {
  if (!Intl.Segmenter || !longRun.test(source)) return source;
  const code = literalSource(source);
  const start = main ? /\\begin\s*\{document\}/u.exec(code) : null;
  if (main && !start) return source;
  const tokens = /\\(?:[a-zA-Z@]+|.)|[{}$]|[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]{16,}/gu;
  if (start) tokens.lastIndex = start.index + start[0].length;
  const segmenters = new Map();
  let depth = 0, math = false, cursor = 0, output = '', token;
  while ((token = tokens.exec(code))) {
    const [text] = token;
    if (text === '{') depth++;
    else if (text === '}') depth--;
    else if (text === '$') math = !math;
    else if (!depth && !math && !text.startsWith('\\')) {
      const language = [...dictionaryLanguages].find(([script]) => new RegExp('^\\p{Script=' + script + '}+$', 'u').test(text))?.[1];
      if (!language || !Intl.Segmenter.supportedLocalesOf(language).length) continue;
      if (!segmenters.has(language)) segmenters.set(language, new Intl.Segmenter(language, { granularity: 'word' }));
      const words = Array.from(segmenters.get(language).segment(text), ({ segment }) => segment);
      output += source.slice(cursor, token.index) + words.join('\\hskip0pt plus 0.1em\\relax ');
      cursor = tokens.lastIndex;
    }
  }
  return output + source.slice(cursor);
}

function addLanguageHooks(prepared, main, { fonts, defaultScripts, namedProbes, polyglossia, rtlBibliography }) {
  let hook = '';
  // Fontspec normally constructs a full font just to check its name. For
  // literal families, use the same LuaOTFLoad name resolver without allocating
  // glyph tables. Filenames and computed requests retain the native test.
  if (namedProbes.size) {
    hook += '\\makeatletter';
    for (const name of namedProbes) hook += '\\expandafter\\def\\csname fellow@check@' + name + '\\endcsname{}';
    hook += '\\def\\fellow@hasfont#1{\\ifnum\\directlua{local ok,f=pcall(luaotfload.aux.resolve_fontname,"\\luaescapestring{#1}") ' +
      'tex.sprint(ok and f and 1 or 0)}=1 \\expandafter\\@firstoftwo\\else\\expandafter\\@secondoftwo\\fi}' +
      '\\def\\fellow@maybe#1{\\@ifundefined{fellow@check@\\detokenize{#1}}{\\fellow@nativefont{#1}}{\\fellow@hasfont{#1}}}' +
      '\\AddToHook{package/fontspec/after}{\\let\\fellow@nativefont\\IfFontExistsTF\\let\\IfFontExistsTF\\fellow@maybe}\\makeatother';
  }
  const delivered = new Set([...fonts].filter(file => prepared.files[file]).map(scriptForFont).filter(Boolean));
  if (delivered.size) {
    // The site's script-specific OFL subsets omit some Latin digits and
    // punctuation. Only the named script faces get a Latin Modern fallback.
    hook += '\\AddToHook{package/fontspec/after}{\\directlua{luaotfload.add_fallback("fellowlatin",{"file:lmroman10-regular.otf:mode=harf;"})}';
    for (const script of delivered) hook += '\\defaultfontfeatures+[Noto Sans ' + script + ']{RawFeature={fallback=fellowlatin}}';
    hook += '}';
    if (polyglossia) {
      for (const script of new Set(defaultScripts.values())) {
        if (delivered.has(script)) hook += '\\AddToHook{package/polyglossia/after}{\\newfontfamily\\' +
          script.toLowerCase() + 'font[Script=' + script + ']{Noto Sans ' + script + '}}';
      }
    } else {
      for (const [language, script] of defaultScripts) {
        if (delivered.has(script)) hook += '\\AddToHook{begindocument/before}{\\babelfont[' + language + ']{rm}{Noto Sans ' + script + '}}';
      }
    }
  }
  // luabidi's list layout unboxes RTL labels across direction boundaries,
  // breaking luaotfload's HarfBuzz direction stack. Keep the label intact,
  // retaining biblatex's own style and numbering.
  if (rtlBibliography) hook += '\\makeatletter\\def\\fellow@protectlabel{\\let\\fellow@label\\makelabel\\def\\makelabel##1{\\hbox{\\fellow@label{##1}}}}' +
    '\\AddToHook{package/biblatex/after}{\\AtBeginBibliography{\\fellow@protectlabel}}\\makeatother';
  if (!hook) return;
  const text = prepared.files[main];
  const offset = Number(text.startsWith('\uFEFF'));
  prepared.files[main] = text.slice(0, offset) + hook + text.slice(offset);
  prepared.prefixLength += hook.length;
}

async function supplyFont(files, filename, root, signal) {
  if (Object.hasOwn(files, filename)) return;
  const userPath = Object.keys(files).find(path => path.endsWith('/' + filename));
  if (userPath) {
    files[filename] = files[userPath];
    return;
  }
  try {
    const response = await fetch(new URL('engines/pdf-edit/' + filename, root), { signal });
    if (!response.ok) return;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length >= 12 && new DataView(bytes.buffer).getUint32(0) === 0x00010000) files[filename] = bytes;
  } catch {
    // A font probe is optional. TeX can still use its own fallback branch.
    signal?.throwIfAborted();
  }
}

// Apply the same font, line-breaking and direction rules to both compile
// and diagnostics copies. The user's draft and exported ZIP stay untouched.
export async function prepareLanguageSources(project, prepared, root, signal) {
  const resources = languageResources(project);
  if (project.engine === 'lualatex') {
    for (const [path, text] of Object.entries(prepared.files)) {
      if (typeof text === 'string' && /\.tex$/iu.test(path)) prepared.files[path] = dictionaryBreaks(text, path === project.main);
    }
    await Promise.all(Array.from(resources.fonts, file => supplyFont(prepared.files, file, root, signal)));
    addLanguageHooks(prepared, project.main, resources);
  }
  return resources;
}

// Resolve probes against the installed manifest or TeX Live index, never
// arbitrary network paths. Diagnostics do not initiate package downloads.
export async function prepareLanguageResources(project, prepared, runner, root, signal) {
  const { packages, fileChecks, fontChecks, bundles } = await prepareLanguageSources(project, prepared, root, signal);
  const fetcher = runner.ctanFetcher;
  const probeArchives = new Set();
  if (fileChecks.size) {
    for (const [path, entry] of Object.entries(runner.bundleManager.fileManifest || {})) {
      if (fileChecks.delete(path.slice(path.lastIndexOf('/') + 1))) bundles.add(entry.bundle);
    }
    for (const name of fileChecks) {
      const archive = await fetcher.lookupPackageForFile(name);
      if (archive) { packages.add(archive); probeArchives.add(archive); }
    }
  }
  for (const name of fontChecks) {
    if (/^Latin Modern /iu.test(name)) continue;
    const archive = await fetcher.lookupPackageForFontName(name);
    if (archive) { packages.add(archive); probeArchives.add(archive); }
  }
  signal?.throwIfAborted();
  if (packages.size) await fetcher.batchFetchPackages([...packages], { signal });
  signal?.throwIfAborted();
  // A probe may name one file in an archive with hundreds of fonts. Keep
  // those in persistent storage and mount only the files under test. An
  // actual package or font declaration always receives the entire archive.
  const excludedProbeFiles = new Set();
  if (probeArchives.size) {
    const requested = new Set(Array.from(fontChecks, fontKey));
    const activated = new Set();
    for (const [path, raw] of Object.entries(project.files)) {
      if (typeof raw !== 'string' || !/\.(?:tex|sty|cls)$/iu.test(path)) continue;
      addFontNames(raw, name => activated.add(name));
      for (const [, list] of raw.matchAll(/\\(?:RequirePackage|usepackage|documentclass|LoadClass)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/gu)) {
        for (const name of list.split(',')) {
          probeArchives.delete(name.trim());
          probeArchives.delete(await fetcher.lookupPackageForFile(name.trim() + '.sty'));
          probeArchives.delete(await fetcher.lookupPackageForFile(name.trim() + '.cls'));
        }
      }
    }
    for (const name of activated) probeArchives.delete(await fetcher.lookupPackageForFontName(name));
    for (const archive of probeArchives) {
      signal?.throwIfAborted();
      const record = await fetcher.loadPackageFromCache(archive);
      for (const path of record?.files.keys() ?? []) {
        const file = path.slice(path.lastIndexOf('/') + 1);
        if (fileChecks.has(file)) continue;
        const regular = /^(.*?)(?:-?regular)?\.(?:otf|ttf)$/iu.exec(file);
        if (regular && requested.has(fontKey(regular[1]))) continue;
        excludedProbeFiles.add(path);
      }
    }
  }
  return { probeBundles: [...bundles], excludedProbeFiles };
}
