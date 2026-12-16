import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileEngineSuggestion } from '../../src/latex/compileEngineAdvice.js';
import { instrumentReferenceProject } from '../../src/latex/compiledReferences.js';
import { localLanguageFont } from '../../src/latex/languageFonts.js';
import { inspectOverleafProject, overleafArchivePlan } from '../../src/latex/overleafImport.js';
import { engineFor } from '../../src/latex/project.js';
import { importedProjectEngine } from '../../src/latex/projectImport.js';
import { dictionaryBreaks, languageResources, prepareLanguageResources } from '../../src/latex/texLanguageSupport.js';
import { withArchiveDependencies } from '../../src/latex/texPackagePrescan.js';

const main = 'paper/main.tex';
const project = (source, files = {}) => ({ main, engine: 'lualatex', files: { [main]: source, ...files } });
const article = (preamble, body = 'Text') => '% !TeX program = xelatex\n\\documentclass{article}\n' + preamble +
  '\n\\begin{document}\n' + body + '\n\\end{document}';

test('opening a multilingual ZIP and advising a saved draft choose the same available engine', () => {
  for (const preamble of [
    '\\usepackage{amsmath,polyglossia}\n\\setmainlanguage{arabic}',
    '\\usepackage{babel}\n\\babelprovide[import,main]{persian}',
    '\\usepackage{fontspec}\n\\setmainfont{Noto Sans Devanagari}',
  ]) {
    const source = article(preamble);
    const draft = project(source);
    assert.equal(engineFor(source), 'lualatex');
    assert.equal(importedProjectEngine(draft.files, main), 'lualatex');
    const plan = overleafArchivePlan({ files: draft.files });
    assert.equal(inspectOverleafProject(plan).engine, 'lualatex');
    assert.equal(inspectOverleafProject(plan, { engine: 'xelatex' }).engine, 'xelatex');
    assert.equal(compileEngineSuggestion({ ...draft, engine: 'xelatex' }).engine, 'lualatex');
    assert.equal(compileEngineSuggestion(draft), null);
    assert.equal(draft.files[main], source);
  }
  for (const preamble of ['% \\usepackage{polyglossia}', '\\usepackage{xeCJK,polyglossia}', '\\XeTeXlinebreaklocale "th"\\usepackage{polyglossia}']) {
    assert.equal(engineFor(article(preamble)), 'xelatex');
  }
});

test('catalogue probes handle literal file names and wrappers without fetching project files, comments or examples', () => {
  const source = article('\\usepackage{fontspec}', [
    '\\newcommand{\\pkg}[2]{\\IfFileExists{#1.#2}{yes}{no}}',
    '\\newcommand{\\face}[1]{\\IfFontExistsTF{#1}{yes}{no}}',
    '\\pkg{pgfplots}{sty}\\pkg{IEEEtran}{cls}\\pkg{mine}{sty}',
    '\\IfFileExists{tikz.sty}{}{}\\IfFileExists{../some.sty}{}{}',
    '\\face{Amiri}\\face{Noto Sans Devanagari}',
    '\\verb|\\pkg{acmart}{cls}| % \\face{Norasi}',
    '\\begin{verbatim}\n\\pkg{minted}{sty}\n\\end{verbatim}',
  ].join('\n'));
  const resources = languageResources(project(source, { 'paper/mine.sty': '\\endinput' }));
  assert.deepEqual([...resources.fileChecks], ['pgfplots.sty', 'IEEEtran.cls', 'tikz.sty']);
  assert.deepEqual([...resources.fontChecks], ['Amiri']);
  assert.deepEqual([...resources.fonts], ['NotoSansDevanagari-Regular.ttf']);
});

test('active language resources follow project inputs, TeX Live aliases and the RTL bibliography condition', () => {
  const draft = project(article('\\input{setup}'), {
    'paper/setup.tex': '\\usepackage{polyglossia,biblatex}\\setmainlanguage{persian}\\setotherlanguages{thai,hindi}',
    'paper/alternate.tex': article('\\usepackage{babel}\\babelprovide[import]{hebrew}'),
  });
  const selected = languageResources(draft);
  assert.equal(selected.rtlBibliography, true);
  assert.deepEqual([...selected.packages], ['hyphen-farsi', 'hyphen-thai', 'hyphen-indic', 'fontspec', 'luabidi']);
  assert.deepEqual([...selected.fonts], ['NotoSansArabic-Regular.ttf', 'NotoSansThai-Regular.ttf', 'NotoSansDevanagari-Regular.ttf']);
  const babel = languageResources(project(article('\\usepackage{babel}\\babelprovide[import,main]{arabic}\\babelfont{rm}{Amiri}')));
  assert.equal(babel.packages.has('hyphen-arabic'), true);
  assert.equal(babel.fontChecks.has('Amiri'), true);
  assert.equal(babel.fonts.size, 0);
  assert.equal(babel.rtlBibliography, false);
  const custom = languageResources(project(article('\\usepackage{polyglossia}\\setmainlanguage{hindi}\\newfontfamily\\devanagarifont[Path=fonts/]{Noto Sans Devanagari}')));
  assert.equal(custom.fonts.size, 0);
});

test('automatic fonts are real site assets, only the compile copy is enriched and local fonts take precedence', async t => {
  const scripts = ['Arabic', 'Armenian', 'Bengali', 'Devanagari', 'Ethiopic', 'Georgian', 'Gujarati', 'Gurmukhi',
    'Hebrew', 'Kannada', 'Khmer', 'Lao', 'Malayalam', 'Myanmar', 'Oriya', 'Sinhala', 'Tamil', 'Telugu', 'Thai'];
  for (const script of scripts) {
    const name = localLanguageFont('Noto Sans ' + script);
    const bytes = await readFile(new URL('../../public/engines/pdf-edit/' + name, import.meta.url));
    assert.equal(bytes.readUInt32BE(0), 0x00010000);
  }
  const source = article('\\usepackage{polyglossia}\\setmainlanguage{hindi}', 'हिन्दी');
  const filename = 'NotoSansDevanagari-Regular.ttf';
  const asset = await readFile(new URL('../../public/engines/pdf-edit/' + filename, import.meta.url));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname);
    return new Response(asset);
  });
  const runner = { ctanFetcher: { batchFetchPackages: async () => {} } };
  for (const local of [false, true]) {
    const draft = project(source, local ? { ['paper/fonts/' + filename]: asset } : {});
    const prepared = instrumentReferenceProject(draft);
    await prepareLanguageResources(draft, prepared, runner, 'https://example.test/', new AbortController().signal);
    assert.deepEqual(Buffer.from(prepared.files[filename]), asset);
    assert.match(prepared.files[main], /\\newfontfamily\\devanagarifont/);
    assert.match(prepared.files[main], /fallback=fellowlatin/);
    assert.equal(prepared.files[main].slice(prepared.prefixLength), source);
    assert.equal(draft.files[main], source);
    assert.equal(Object.hasOwn(draft.files, filename), false);
  }
  assert.deepEqual(calls, ['/engines/pdf-edit/' + filename]);
});

test('Thai prose gains word breaks without editing labels, comments, verbatim content, metadata or line numbers', () => {
  const thai = 'ผู้ใหญ่และกุ้งน้ำจืดเป็นคำทดสอบการตัดคำในย่อหน้าที่ยาวพอสมควร';
  const source = article('\\title{' + thai + '}', [
    thai + '\\footnote{note}', '\\label{' + thai + '}', '% ' + thai, '\\verb|' + thai + '|',
    '\\begin{verbatim}\n' + thai + '\n\\end{verbatim}',
  ].join('\n'));
  const lines = source.split('\n');
  const output = dictionaryBreaks(source, true).split('\n');
  const position = lines.indexOf(thai + '\\footnote{note}');
  assert.match(output[position], /\\hskip0pt/u);
  output[position] = output[position].replaceAll('\\hskip0pt plus 0.1em\\relax ', '');
  assert.deepEqual(output, lines);
});

test('probe resolution uses indexed package names and bundles, retaining explicit project assets', async () => {
  const draft = project(article('\\usepackage{fontspec}', '\\IfFileExists{amsmath.sty}{}{}\\IfFileExists{tikz.sty}{}{}\\IfFontExistsTF{Amiri}{}{}'));
  const calls = [];
  const runner = {
    bundleManager: { fileManifest: { '/tex/amsmath.sty': { bundle: 'amsmath' } } },
    ctanFetcher: {
      loadPackageFromCache: async name => name === 'amiri'
        ? { files: new Map([['/font/Amiri-Regular.ttf', 1], ['/font/Amiri-Bold.ttf', 2]]) } : null,
      lookupPackageForFile: async name => name === 'tikz.sty' ? 'pgf' : null,
      lookupPackageForFontName: async name => name === 'Amiri' ? 'amiri' : null,
      batchFetchPackages: async packages => calls.push(packages),
    },
  };
  const prepared = instrumentReferenceProject(draft);
  const result = await prepareLanguageResources(draft, prepared, runner);
  assert.match(prepared.files[main], /luaotfload\.aux\.resolve_fontname/u);
  assert.equal(prepared.files[main].slice(prepared.prefixLength), draft.files[main]);
  assert.deepEqual([...result.excludedProbeFiles], ['/font/Amiri-Bold.ttf']);
  assert.deepEqual(result.probeBundles, ['amsmath']);
  assert.deepEqual(calls, [['pgf', 'amiri']]);
});

test('the archive graph augments rather than replaces bundled dependencies', () => {
  const original = { packages: { tcolorbox: ['pgf'], glossaries: ['xfor'] } };
  const { packages } = withArchiveDependencies(original);
  assert.deepEqual(packages.tcolorbox, ['pgf', 'tikzfill.image']);
  assert.deepEqual(original.packages.tcolorbox, ['pgf']);
  for (const edge of ['mfirstuc', 'xfor', 'datatool-base', 'tracklang']) assert.ok(packages.glossaries.includes(edge));
  assert.deepEqual(packages.chemfig, ['simplekv']);
  assert.deepEqual(packages.mhchem, ['chemgreek']);
});
