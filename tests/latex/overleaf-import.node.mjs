import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, BlobWriter, TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { exportProject, localFiles, openProjectArchive } from '../../src/latex/archive.js';
import { inspectOverleafProject, overleafArchivePlan, prepareOverleafMintedRepair, replaceSimpleOverleafMinted } from '../../src/latex/overleafImport.js';

const tex = String.raw;

async function inspect(files, options) {
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const [path, source] of Object.entries(files)) {
    const reader = typeof source === 'string' ? new TextReader(source) : new Uint8ArrayReader(source);
    await zip.add('Submission/' + path, reader, { useCompressionStream: false, useWebWorkers: false });
  }
  const opened = await openProjectArchive(new File([await zip.close()], 'Submission.zip'), { includeChoice: true });
  const plan = overleafArchivePlan(opened);
  return { plan, report: inspectOverleafProject(plan, options) };
}

const packageByName = (report, name) => report.packages.find(item => item.name === name);

test('reports the pinned float archive and prefers a project copy', async () => {
  const files = { 'main.tex': tex`\documentclass{article}
\usepackage{float}
\begin{document}An ordinary float.\end{document}` };
  const { report } = await inspect(files);
  assert.equal(report.engine, 'pdflatex');
  assert.deepEqual(packageByName(report, 'float'), {
    name: 'float', kind: 'package', path: 'main.tex', line: 2, state: 'download', archive: 'float', bytes: 2708,
  });
  const local = await inspect({ ...files, 'float.sty': tex`\endinput` });
  assert.equal(packageByName(local.report, 'float').state, 'included');
});

test('lists exact first-party downloads for a methods section and honors local styles', async () => {
  const files = { 'main.tex': tex`\documentclass{article}
\usepackage{blindtext,chemgreek,makecell,mhchem,setspace,threeparttable}
\begin{document}Laboratory sample.\end{document}` };
  const { report } = await inspect(files);
  const archives = { blindtext: 10500, chemgreek: 7132, makecell: 4452, mhchem: 185132, setspace: 7372, threeparttable: 5440 };
  for (const [name, bytes] of Object.entries(archives)) {
    const entry = packageByName(report, name);
    assert.equal(entry.state, 'download', name);
    assert.equal(entry.archive, name);
    assert.equal(entry.bytes, bytes, name);
  }
  const local = await inspect({ ...files, 'makecell.sty': tex`\endinput` });
  assert.equal(packageByName(local.report, 'makecell').state, 'included');
});

test('inspects an IEEE archive with literal latexmkrc, a second complete document and a BibTeX source', async () => {
  const rc = '@default_files = ("paper.tex");\n$pdf_mode = 1; # publisher instructions\n';
  const { plan, report } = await inspect({
    latexmkrc: rc,
    'paper.tex': tex`\documentclass[conference]{IEEEtran}
\usepackage{graphicx,amsmath}
\begin{document}
Observations follow \cite{source}.
\bibliographystyle{IEEEtran}
\bibliography{sources}
\end{document}`,
    'sources.bib': '@misc{source,title={Marine instruments}}',
    'sample.tex': tex`\documentclass{article}\usepackage{minted}`,
  });
  assert.equal(new TextDecoder().decode(plan.files.latexmkrc), rc);
  assert.equal(report.main, 'paper.tex');
  assert.equal(report.mainBasis, 'latexmkrc');
  assert.equal(report.engine, 'pdflatex');
  assert.equal(report.engineEvidence.line, 2);
  assert.equal(packageByName(report, 'graphicx').state, 'bundled');
  assert.equal(packageByName(report, 'IEEEtran').state, 'download');
  assert.equal(packageByName(report, 'IEEEtran').bytes, 89368);
  assert.equal(report.bibliography.method, 'bibtex');
  assert.deepEqual(report.bibliography.resources, ['sources.bib']);
  assert.deepEqual(report.issues, []);
});

test('reports the exact publisher class attached to the selected Elsevier manuscript', async () => {
  const { report } = await inspect({
    'main.tex': tex`\documentclass{elsarticle}
\usepackage{caption}
\begin{document}A local manuscript.\end{document}`,
    'elsarticle.cls': tex`\ProvidesClass{elsarticle}\LoadClass{article}\RequirePackage{booktabs}`,
  });
  assert.equal(report.main, 'main.tex');
  assert.deepEqual([packageByName(report, 'elsarticle').state, packageByName(report, 'elsarticle').line], ['included', 1]);
  assert.equal(packageByName(report, 'article').path, 'elsarticle.cls');
  assert.equal(packageByName(report, 'booktabs').path, 'elsarticle.cls');
});

test('selects a split LuaLaTeX thesis and detects a local Biber library without scanning other documents', async () => {
  const { plan, report } = await inspect({
    '.latexmkrc': "$pdf_mode = 4;\n@default_files = ('thesis.tex');",
    'thesis.tex': tex`\input{parts/preamble}
\begin{document}
\includeonly{chapters/results}
\include{chapters/results}
\include{chapters/unused}
\printbibliography
\end{document}`,
    'parts/preamble.tex': tex`\documentclass{book}
\usepackage[backend=biber]{biblatex}
\addbibresource{bib/refs.bib}`,
    'chapters/results.tex': tex`\chapter{Results}Data reported by \cite{author}.`,
    'chapters/unused.tex': tex`\usepackage{minted}\write18{example}`,
    'bib/refs.bib': '@book{author,title={A study},author={A. Author},year={2022}}',
  });
  assert.equal(plan.main, 'thesis.tex');
  assert.equal(report.engine, 'lualatex');
  assert.equal(report.engineBasis, 'latexmkrc');
  assert.equal(report.bibliography.method, 'biber');
  assert.equal(report.bibliography.evidence.path, 'parts/preamble.tex');
  assert.deepEqual(report.bibliography.resources, ['bib/refs.bib']);
  assert.equal(packageByName(report, 'minted'), undefined);
  assert.deepEqual(report.issues, []);
});

test('follows includeonly in direct and nested inputs of the selected preamble', async () => {
  const restrict = tex`\includeonly{chapters/live, chapters/supplement}`;
  const main = tex`\documentclass{book}
\input{parts/settings}
\begin{document}
\include{chapters/live}
\include{chapters/supplement}
\include{chapters/draft}
\end{document}`;
  const draft = tex`\inputminted{python}{demo.py}`;
  for (const settings of [restrict, tex`\includeonly{chapters/draft}
\input parts/selection
`]) {
    const { plan, report } = await inspect({
      'main.tex': main,
      'parts/settings.tex': settings,
      'parts/selection.tex': restrict,
      'chapters/live.tex': tex`\bibliography{live}`,
      'chapters/supplement.tex': tex`\bibliography{supplement}`,
      'chapters/draft.tex': draft,
      'live.bib': '@misc{live,title={Live paper}}',
      'supplement.bib': '@misc{supplement,title={Supporting study}}',
    });
    assert.deepEqual(report.issues, []);
    assert.deepEqual(report.bibliography.resources, ['live.bib', 'supplement.bib']);
    assert.equal(plan.files['main.tex'], main);
    assert.equal(plan.files['parts/settings.tex'], settings);
    assert.equal(plan.files['chapters/draft.tex'], draft);
  }
});

test('keeps reporting included chapters when split inputs cannot establish a literal preamble selection', async () => {
  const restrict = tex`\includeonly{chapters/live}`;
  const controls = [
    [tex`\begin{document}\input{parts/settings}`, restrict],
    [tex`\input{parts/start}\input{parts/settings}`, restrict],
    [tex`\input{parts/settings}\begin{document}`, tex`\includeonly{\chapterSelection}`],
    [tex`\usepackage{settings}\begin{document}`, restrict],
    [tex`\iffalse\input{parts/settings}\fi\begin{document}`, restrict],
    [tex`\input{parts/settings}\begin{document}`, tex`\ifdefined\draftmode${restrict}\fi`],
    [tex`\input{parts/settings}\begin{document}`, tex`\newcommand{\selectChapters}{${restrict}}`],
    [tex`\newif\ifdraft\input{parts/settings}\begin{document}`, tex`\ifdraft${restrict}\fi`],
    [tex`\input{parts/flags}\ifdraft\input{parts/settings}\fi\begin{document}`, restrict],
  ];
  for (const [opening, settings] of controls) {
    const { report } = await inspect({
      'main.tex': tex`\documentclass{book}
${opening}
\include{chapters/draft}
\end{document}`,
      'parts/start.tex': tex`\begin{document}`,
      'parts/settings.tex': settings,
      'parts/flags.tex': tex`\newif\ifdraft`,
      'settings.sty': settings,
      'chapters/draft.tex': tex`\inputminted{python}{demo.py}`,
    });
    assert.deepEqual(report.issues, [{ kind: 'minted', path: 'chapters/draft.tex', line: 1 }]);
  }
});

test('uses the last literal preamble selection even when its input already ran', async () => {
  const draft = tex`\includeonly{chapters/draft}`;
  const live = tex`\includeonly{chapters/live}`;
  const { report } = await inspect({
    'main.tex': tex`\documentclass{book}
\input{parts/draft}
\input{parts/live}
\input{parts/draft}
\begin{document}
\include{chapters/live}
\include{chapters/draft}
\end{document}`,
    'parts/draft.tex': draft,
    'parts/live.tex': live,
    'chapters/live.tex': tex`\bibliography{live}`,
    'chapters/draft.tex': tex`\inputminted{python}{demo.py}`,
    'live.bib': '@misc{live,title={Live paper}}',
  });
  assert.deepEqual(report.issues, [{ kind: 'minted', path: 'chapters/draft.tex', line: 1 }]);
  assert.deepEqual(report.bibliography.resources, []);
  assert.equal(report.partial, false);
});

test('treats conditional preamble changes to an input selection as unresolved until a literal selection', async () => {
  const literal = tex`\includeonly{chapters/live}`;
  const input = tex`\input{parts/live}`;
  const selectDraft = tex`\includeonly{chapters/draft}`;
  const controls = [
    { first: input, conditional: selectDraft, last: '', draft: true },
    { first: input, conditional: tex`\input{parts/draft}`, last: '', draft: true },
    { first: input, conditional: selectDraft, last: input, draft: false },
    { first: literal, conditional: selectDraft, last: '', draft: false },
  ];
  for (const { first, conditional, last, draft } of controls) {
    const { report } = await inspect({
      'main.tex': tex`\documentclass{book}
${first}
\newif\ifdraft
\drafttrue
\ifdraft
${conditional}
\fi
${last}
\begin{document}
\include{chapters/live}
\include{chapters/draft}
\end{document}`,
      'parts/live.tex': literal,
      'parts/draft.tex': selectDraft,
      'chapters/live.tex': 'Live copy.',
      'chapters/draft.tex': tex`\inputminted{python}{demo.py}`,
    });
    assert.deepEqual(report.issues, draft ? [{ kind: 'minted', path: 'chapters/draft.tex', line: 1 }] : []);
  }
});

test('marks a recursive preamble input partial and continues inspecting the document', async () => {
  const { report } = await inspect({
    'main.tex': tex`\documentclass{book}
\input{parts/a}
\begin{document}
\include{chapters/draft}
\end{document}`,
    'parts/a.tex': tex`\input{parts/b}`,
    'parts/b.tex': tex`\input{parts/a}`,
    'chapters/draft.tex': tex`\inputminted{python}{demo.py}`,
  });
  assert.equal(report.partial, true);
  assert.deepEqual(report.issues, [{ kind: 'minted', path: 'chapters/draft.tex', line: 1 }]);
});

test('keeps beamer and ctex engine selection and keeps package verification engine-specific', async () => {
  const slides = await inspect({
    'deck.tex': tex`\documentclass{beamer}
\usepackage{pgfplots}
\begin{document}
\begin{frame}{Welcome}First slide.\end{frame}
\end{document}`,
  }, { engine: 'xelatex' });
  assert.equal(slides.report.main, 'deck.tex');
  assert.equal(slides.report.engineBasis, 'selected');
  assert.equal(packageByName(slides.report, 'beamer').state, 'bundled');
  assert.equal(packageByName(slides.report, 'pgfplots').state, 'bundled');
  const chinese = await inspect({
    '稿件.tex': tex`\documentclass[UTF8]{ctexart}
\usepackage{fontspec}
\begin{document}这里保留原始中文。\end{document}`,
  });
  assert.equal(chinese.report.main, '稿件.tex');
  assert.equal(chinese.report.engine, 'xelatex');
  assert.equal(chinese.report.engineBasis, 'source');
  const ctex = packageByName(chinese.report, 'ctexart');
  assert.equal(ctex.state, 'download');
  assert.equal(ctex.archive, 'east-asian-macros-v2');
  assert.equal(ctex.bytes, 605_234);
  assert.equal(packageByName(chinese.report, 'fontspec').state, 'download');
  assert.ok(packageByName(chinese.report, 'fontspec').bytes > 0);

  const unicodePackages = await inspect({
    'main.tex': tex`\documentclass{article}
\usepackage{ctex,xeCJK,unicode-math}
\begin{document}研究记录 $\symbf{v}$.\end{document}`,
  }, { engine: 'xelatex' });
  const fontDependencies = [{ archive: 'science', bytes: 33_860 }, { archive: 'opentype-fonts', bytes: 106_853 }];
  for (const name of ['ctex', 'xeCJK']) {
    const info = packageByName(unicodePackages.report, name);
    assert.equal(info.state, 'download');
    assert.equal(info.archive, 'east-asian-macros-v2');
    assert.equal(info.bytes, 605_234);
    assert.deepEqual(info.requiredArchives, fontDependencies);
  }
  const math = packageByName(unicodePackages.report, 'unicode-math');
  assert.equal(math.state, 'download');
  assert.equal(math.archive, 'unicode-math-local');
  assert.equal(math.bytes, 564_259);
  assert.deepEqual(math.requiredArchives, fontDependencies);
});

test('reports separate QR and chemistry package downloads for XeLaTeX', async () => {
  const { report } = await inspect({
    'main.tex': tex`\documentclass{article}
\usepackage{qrcode,chemfig}
\begin{document}\qrcode{sample} \chemfig{H-O-H}\end{document}`,
  }, { engine: 'xelatex' });
  const qr = packageByName(report, 'qrcode');
  assert.equal(qr.state, 'download');
  assert.equal(qr.archive, 'qrcode-local');
  assert.equal(qr.bytes, 21_502);
  assert.deepEqual(qr.requiredArchives, [{ archive: 'writing', bytes: 88_424 }, { archive: 'review', bytes: 35_385 }]);
  const chemistry = packageByName(report, 'chemfig');
  assert.equal(chemistry.state, 'download');
  assert.equal(chemistry.archive, 'chemfig-local');
  assert.equal(chemistry.bytes, 33_013);
  assert.deepEqual(chemistry.requiredArchives, []);
});

test('recognizes the pinned XeLaTeX text family without suppressing other font warnings', async () => {
  const source = tex`\documentclass{article}
\usepackage{fontspec}
\setmainfont{Latin Modern Roman}
\setsansfont{Another Host Font}
\begin{document}Source proof.\end{document}`;
  const { plan, report } = await inspect({ 'main.tex': source });
  assert.equal(report.engine, 'xelatex');
  assert.deepEqual(report.issues.map(({ detail }) => detail), ['Another Host Font']);
  assert.equal(inspectOverleafProject(plan, { engine: 'pdflatex' }).issues[0].detail, 'Latin Modern Roman');
});

test('recognizes the exact XeLaTeX math font from the verified optional package', async () => {
  const body = tex`\begin{document}The sample is $x^2$.\end{document}`;
  const packageLine = tex`\usepackage{unicode-math}`;
  const fileLine = tex`\setmathfont{latinmodern-math.otf}`;
  const familyLine = tex`\setmathfont{Latin Modern Math}`;
  const document = (...lines) => [tex`\documentclass{article}`, ...lines, body].join('\n');
  const { plan, report } = await inspect({ 'main.tex': document(packageLine, fileLine) });
  assert.equal(report.engine, 'xelatex');
  const { state, archive, bytes } = packageByName(report, 'unicode-math');
  assert.deepEqual({ state, archive, bytes }, { state: 'download', archive: 'unicode-math-local', bytes: 564_259 });
  assert.deepEqual(report.issues, []);

  for (const engine of ['lualatex', 'pdflatex']) {
    assert.deepEqual(inspectOverleafProject(plan, { engine }).issues, [
      { kind: 'font-file', path: 'main.tex', line: 3, detail: 'latinmodern-math.otf' },
    ]);
  }

  const { report: missing } = await inspect({ 'main.tex': document(fileLine) }, { engine: 'xelatex' });
  assert.deepEqual(missing.issues, [{ kind: 'font-file', path: 'main.tex', line: 2, detail: 'latinmodern-math.otf' }]);

  const { report: custom } = await inspect({
    'main.tex': document(packageLine, fileLine),
    'unicode-math.sty': tex`\ProvidesPackage{unicode-math}`,
  });
  assert.equal(packageByName(custom, 'unicode-math').state, 'included');
  assert.deepEqual(custom.issues, [{ kind: 'font-file', path: 'main.tex', line: 3, detail: 'latinmodern-math.otf' }]);

  const { plan: familyPlan, report: family } = await inspect({ 'main.tex': document(packageLine, familyLine) });
  assert.deepEqual(family.issues, []);
  assert.deepEqual(inspectOverleafProject(familyPlan, { engine: 'lualatex' }).issues, [
    { kind: 'font-name', path: 'main.tex', line: 3, detail: 'Latin Modern Math' },
  ]);
  for (const key of ['latinmodern-math.otf', 'Latin Modern Math.otf', 'LatinModernMath.fontspec', 'unicode-math.sty']) {
    const { report: overridden } = await inspect({
      'paper/main.tex': document(packageLine, familyLine), ['paper/' + key]: 'A project-supplied font dependency.',
    });
    assert.deepEqual(overridden.issues, [{ kind: 'font-name', path: 'paper/main.tex', line: 3, detail: 'Latin Modern Math' }]);
  }
});

test('keeps reporting explicit paths, configured family names and unavailable CJK fonts', async () => {
  const source = tex`\documentclass{article}
\usepackage{unicode-math,xeCJK}
\setmathfont{latinmodern-math.otf}
\setmathfont{latinmodern-math.otf}[Path=fonts/]
\setmathfont{./latinmodern-math.otf}
\setmathfont{LatinModern-math.otf}
\setmathfont{Latin Modern Math}[Path=fonts/]
\setCJKmainfont{FandolSong-Regular.otf}
\begin{document}Result.\end{document}`;
  const { report } = await inspect({ 'main.tex': source });
  assert.deepEqual(report.issues.map(({ kind, detail, line }) => [kind, detail, line]), [
    ['font-file', 'fonts/latinmodern-math.otf', 4],
    ['font-file', 'latinmodern-math.otf', 5],
    ['font-file', 'LatinModern-math.otf', 6],
    ['font-name', 'Latin Modern Math', 7],
    ['font-file', 'FandolSong-Regular.otf', 8],
  ]);
});

test('lists the verified Fandol download for missing files beside the selected CTeX main', async () => {
  const files = {
    latexmkrc: '@default_files = ("paper/main.tex");\n$pdf_mode = 5;',
    'paper/main.tex': tex`% selected manuscript
\documentclass[UTF8, fontset = {fandol}]{ctexbook}
\begin{document}文字。\end{document}`,
    'paper/FandolSong-Regular.otf': Uint8Array.of(1),
    'FandolSong-Bold.otf': Uint8Array.of(1),
  };
  const { plan, report } = await inspect(files);
  assert.equal(report.engine, 'xelatex');
  assert.equal(packageByName(report, 'ctexbook').state, 'download');
  const missingFiles = ['FandolSong-Bold.otf', 'FandolKai-Regular.otf'];
  assert.deepEqual(report.issues, []);
  const download = {
    kind: 'font', name: 'Fandol', state: 'download', archive: 'fandol', bytes: 21_582_588, path: 'paper/main.tex', line: 2,
  };
  assert.deepEqual(packageByName(report, 'Fandol'), download);
  assert.deepEqual(packageByName(inspectOverleafProject(plan, { engine: 'lualatex' }), 'Fandol'), download);
  assert.equal(packageByName(inspectOverleafProject(plan, { engine: 'pdflatex' }), 'Fandol'), undefined);
  for (const name of missingFiles) files['paper/' + name] = Uint8Array.of(1);
  const { plan: completePlan, report: complete } = await inspect(files);
  assert.deepEqual(complete.issues, []);
  assert.equal(packageByName(complete, 'Fandol'), undefined);
  assert.equal(packageByName(inspectOverleafProject(completePlan, { engine: 'lualatex' }), 'Fandol'), undefined);
});

test('reports the pinned LuaLaTeX dependencies for an unchanged split CTeX manuscript', async () => {
  const main = tex`\documentclass[UTF8]{ctexart}
\begin{document}
\section{中文论文}
\input{chapters/body}
\end{document}`;
  const sources = { 'main.tex': main, 'chapters/body.tex': '研究记录。这里是正文。', latexmkrc: '$pdf_mode = 5;' };
  const { plan, report: defaultReport } = await inspect(sources);
  assert.equal(defaultReport.engine, 'xelatex');
  assert.equal(packageByName(defaultReport, 'luatexja'), undefined);
  const report = inspectOverleafProject(plan, { engine: 'lualatex' });
  assert.equal(report.engineBasis, 'selected');
  assert.deepEqual(report.issues, []);
  assert.deepEqual(report.packages.map(({ name, state, archive, path, line }) => [name, state, archive, path, line]), [
    ['ctexart', 'download', 'ctex', 'main.tex', 1],
    ['luatexja', 'download', 'luatexja', 'main.tex', 1],
    ['Fandol', 'download', 'fandol', 'main.tex', 1],
  ]);
  assert.equal(packageByName(report, 'luatexja').bytes, 201_448);
  assert.equal(packageByName(report, 'Fandol').bytes, 21_582_588);
  assert.equal(plan.files['main.tex'], main);
  assert.equal(plan.files['chapters/body.tex'], sources['chapters/body.tex']);

  const localEngine = await inspect({ ...sources, 'ctex-engine-luatex.def': tex`\endinput` }, { engine: 'lualatex' });
  assert.equal(packageByName(localEngine.report, 'luatexja'), undefined);
  assert.equal(packageByName(localEngine.report, 'Fandol'), undefined);
  const explicit = await inspect({ ...sources,
    'main.tex': main.replace('[UTF8]', '[UTF8,fontset=none]').replace(tex`\begin{document}`, tex`\usepackage{luatexja}
\begin{document}`),
  }, { engine: 'lualatex' });
  assert.deepEqual(explicit.report.packages.filter(({ name }) => name === 'luatexja'), [{
    kind: 'package', name: 'luatexja', state: 'download', archive: 'luatexja', bytes: 201_448, path: 'main.tex', line: 2,
  }]);
  assert.equal(packageByName(explicit.report, 'Fandol'), undefined);
  assert.equal(packageByName(inspectOverleafProject(explicit.plan, { engine: 'pdflatex' }), 'luatexja').state, 'unverified');
});

test('recognizes the CTeX package preset and leaves overridden or uncertain presets unclassified', async () => {
  const source = tex`\documentclass{article}
\usepackage[fontset=fandol]{ctex}
\begin{document}文字。\end{document}`;
  const files = { 'main.tex': source };
  const { report } = await inspect(files);
  assert.deepEqual(report.issues, []);
  assert.equal(packageByName(report, 'Fandol').line, 2);
  for (const replacement of ['fontset=none', tex`fontset=\chosen`, 'other={a,fontset=fandol,b}', 'fontset=fandol,fontset=none']) {
    const custom = (await inspect({ 'main.tex': source.replace('fontset=fandol', replacement) })).report;
    assert.deepEqual(custom.issues, []);
    assert.equal(packageByName(custom, 'Fandol'), undefined);
  }
  for (const override of ['ctex.sty', 'ctexopts.cfg', 'ctex-fontset-fandol.def', 'FandolSong-Regular.fontspec']) {
    const custom = (await inspect({ ...files, [override]: tex`\endinput` })).report;
    assert.deepEqual(custom.issues, []);
    assert.equal(packageByName(custom, 'Fandol'), undefined);
  }
});

test('reports the pinned default for a leading CTeX class with no previous option commands', async () => {
  const main = tex`% A submission that previously used the host's default fonts
\documentclass[UTF8]{ctexart}
\begin{document}文字。\end{document}`;
  const { report } = await inspect({ 'main.tex': main });
  assert.deepEqual(report.issues, []);
  assert.equal(packageByName(report, 'Fandol').line, 2);
  const withOptions = tex`\PassOptionsToClass{fontset=none}{ctexart}` + '\n' + main;
  const custom = (await inspect({ 'main.tex': withOptions })).report;
  assert.deepEqual(custom.issues, []);
  assert.equal(packageByName(custom, 'Fandol'), undefined);
});

test('honors fontspec defaults set before CTeX without silencing unrelated file checks', async () => {
  const { report } = await inspect({ 'main.tex': tex`\documentclass{article}
\usepackage{fontspec}
\defaultfontfeatures[FandolSong-Regular]{Path=fonts/}
\usepackage[fontset=fandol]{ctex}
\setsansfont{Unrelated.otf}` });
  assert.deepEqual(report.issues, [{ kind: 'font-file', detail: 'Unrelated.otf', path: 'main.tex', line: 5 }]);
  const unrelatedDefaults = [tex`\defaultfontfeatures[LMRoman10-Regular]{Path=fonts/}`, tex`\defaultfontfeatures{Ligatures=TeX}`];
  for (const features of unrelatedDefaults) {
    const sample = tex`\documentclass{article}
\usepackage{fontspec}
${features}
\usepackage[fontset=fandol]{ctex}`;
    assert.equal(packageByName((await inspect({ 'main.tex': sample })).report, 'Fandol').state, 'download');
  }
});

test('reports only literal evidence and never treats a script or comments as confirmed settings', async () => {
  const { plan, report } = await inspect({
    latexmkrc: ["if (1) {", '@default_files = ("example.tex");', '$pdf_mode = 4;', '}', '$pdflatex = "pdflatex -shell-escape %O %S";'].join('\n'),
    'main.tex': tex`% !TeX program = XeLaTeX
\documentclass{article}
% \usepackage{comment-only}
\iffalse \usepackage{dead-branch}\fi
\newcommand{\unused}{\usepackage{definition-only}}
\usepackage{minted,unmapped-macro-package}
\usepackage[backend=bibtex]{biblatex}
\addbibresource{https://bibliography.invalid/export.bib}
\setmainfont{Missing Fixture Font}
\begin{document}
\verb|\write18{synthetic}|
\immediate\write18{synthetic}
\end{document}
\RequirePackage{after-document}`,
    'example.tex': tex`\documentclass{article}`,
  }, { main: 'main.tex' });
  assert.equal(plan.choice.reason, 'choose');
  assert.equal(report.engine, 'xelatex');
  assert.equal(report.engineBasis, 'directive');
  assert.equal(report.bibliography.method, 'bibtex');
  assert.deepEqual(report.packages.map(item => item.name), ['article', 'minted', 'unmapped-macro-package', 'biblatex']);
  assert.equal(packageByName(report, 'minted').state, 'unsupported');
  assert.equal(packageByName(report, 'unmapped-macro-package').state, 'unverified');
  assert.ok(report.issues.some(issue => issue.kind === 'latexmkrc-unread'));
  assert.ok(report.issues.some(issue => issue.kind === 'shell-escape' && issue.path === 'latexmkrc' && issue.line === 5));
  assert.ok(report.issues.some(issue => issue.kind === 'shell-escape' && issue.path === 'main.tex' && issue.line === 12));
  assert.ok(report.issues.some(issue => issue.kind === 'external-bibliography'));
  assert.ok(report.issues.some(issue => issue.kind === 'font-name' && issue.detail === 'Missing Fixture Font'));
});

test('replaces a simple minted listing in the proposed local copy and preserves unsupported source exactly', async () => {
  const source = tex`\documentclass{article}
\usepackage{minted} % retain this note
\begin{document}
\begin{minted}{python} % preserve the language note
print("A retained example")
\end{minted}
\end{document}`;
  const { plan, report } = await inspect({ 'source.tex': source });
  const replaced = replaceSimpleOverleafMinted(plan, report);
  assert.equal(replaced.files['source.tex'], source.replace('usepackage{minted}', 'usepackage{listings}')
    .replace('begin{minted}{python}', 'begin{lstlisting}[language=Python]').replace('end{minted}', 'end{lstlisting}'));
  assert.equal(plan.files['source.tex'], source);
  assert.equal(inspectOverleafProject(replaced).issues.some(issue => issue.kind === 'minted'), false);
  const complex = await inspect({ 'source.tex': source.replace('begin{minted}{python}', 'begin{minted}[frame=lines]{python}') });
  assert.equal(replaceSimpleOverleafMinted(complex.plan, complex.report), null);
});

test('offers a reversible unused minted repair for a CRLF Overleaf ZIP that already uses listings and Biber', async () => {
  const declaration = '  \\usepackage { minted } % keep the original package note';
  const lines = ['\\documentclass{article}', '\\usepackage{listings}', declaration,
    '\\usepackage[backend=biber]{biblatex}', '\\addbibresource{refs.bib}', '\\begin{document}', '\\input{sections/intro}',
    '\\begin{lstlisting}[language=Python]', 'print("hello")', '\\begin{minted}{python}', '\\end{minted}', '\\end{lstlisting}',
    '% \\end{minted} is literal documentation.', '\\printbibliography', '\\end{document}', ''];
  const files = {
    'main.tex': lines.join('\r\n'),
    'sections/intro.tex': 'Introduction. \\verb|\\mintinline{python}{example}|\r\n% \\inputminted{python}{sample.py}\r\n',
    'refs.bib': '@misc{paper, title={Cite the \\mintinline command}}\r\n',
    'figures/blue.png': new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
  };
  const { plan, report } = await inspect(files);
  assert.equal(report.bibliography.method, 'biber');
  assert.equal(packageByName(report, 'minted').line, 3);
  const imported = prepareOverleafMintedRepair(plan, report);
  assert.equal(imported.kind, 'comment-unused');
  assert.deepEqual(imported.plan.files, { ...plan.files, 'main.tex': imported.plan.files['main.tex'] });
  assert.equal(imported.plan.files['main.tex'].includes('\r'), false);
  const exactPlan = { ...plan, files };
  const exactReport = inspectOverleafProject(exactPlan);
  const repair = prepareOverleafMintedRepair(exactPlan, exactReport);
  const commented = '  % \\usepackage { minted } % FellowEra disabled unused minted because it requires shell escape. % keep the original package note';
  const expected = files['main.tex'].replace(declaration, commented);
  assert.equal(imported.plan.files['main.tex'], expected.replace(/\r\n/gu, '\n'));
  assert.equal(repair.kind, 'comment-unused');
  assert.deepEqual(repair.edits, [{ path: 'main.tex', line: 3, before: declaration, after: commented }]);
  assert.deepEqual(repair.plan.files, { ...files, 'main.tex': expected });
  assert.equal(files['main.tex'], lines.join('\r\n'));
  assert.equal(repair.plan.files['figures/blue.png'], files['figures/blue.png']);
  const repaired = inspectOverleafProject(repair.plan);
  assert.equal(packageByName(repaired, 'minted'), undefined);
  assert.deepEqual(repaired.bibliography, report.bibliography);
  assert.equal(repair.plan.files['main.tex'].match(/\\usepackage\{listings\}/gu).length, 1);
  const noListings = await inspect({ 'main.tex': '\\documentclass{article}\n\\usepackage{minted}\n\\begin{document}Hi.\\end{document}\n' });
  const removed = prepareOverleafMintedRepair(noListings.plan, noListings.report);
  assert.equal(removed.kind, 'comment-unused');
  assert.equal(packageByName(inspectOverleafProject(removed.plan), 'listings'), undefined);
});

test('converts a simple minted block using an already declared listings package and keeps ordinary listings verbatim', async () => {
  const rows = ['\\documentclass{article}', '\\usepackage{listings}', '\\usepackage{minted}',
    '\\begin{document}', '\\input{chapter}', '\\begin{lstlisting}', 'print("existing")', '\\end{lstlisting}',
    '  \\begin{minted}{python} % translated example', 'print("converted")', '  \\end{minted} % end example', '\\end{document}', ''];
  const source = rows.join('\r\n');
  const child = 'A regular child document.\r\n';
  const { plan } = await inspect({ 'main.tex': source, 'chapter.tex': child });
  const exactPlan = { ...plan, files: { 'main.tex': source, 'chapter.tex': child } };
  const repair = prepareOverleafMintedRepair(exactPlan, inspectOverleafProject(exactPlan));
  const replacements = new Map([
    [3, '% \\usepackage{minted} % FellowEra uses the existing listings package.'],
    [9, '  \\begin{lstlisting}[language=Python] % translated example'],
    [11, '  \\end{lstlisting} % end example'],
  ]);
  assert.equal(repair.kind, 'replace-with-listings');
  assert.deepEqual(repair.edits, [...replacements].map(([line, after]) => ({ path: 'main.tex', line, before: rows[line - 1], after })));
  assert.equal(repair.plan.files['main.tex'], rows.map((row, index) => replacements.get(index + 1) ?? row).join('\r\n'));
  assert.equal(repair.plan.files['chapter.tex'], child);
  assert.equal(exactPlan.files['main.tex'], source);
  assert.equal(inspectOverleafProject(repair.plan).issues.some(issue => issue.kind === 'minted'), false);
});

test('previews a simple minted block in a direct document body input with exact file locations', async () => {
  const main = ['\\documentclass{article}', '\\usepackage{minted}', '\\begin{document}',
    'First paragraph.', '  \\input{sections/program} % keep this reference', '\\end{document}', ''].join('\r\n');
  const chapter = ['\\section{Code}', '% keep this header', '  \\begin{minted}{python} % retained note',
    'print("source in a separate file")', '  \\end{minted}', ''].join('\r\n');
  const files = { 'main.tex': main, 'sections/program.tex': chapter, 'sections/dormant.tex': 'Other material.',
    'figures/inline.png': new Uint8Array([137, 80, 78, 71]) };
  const { plan, report } = await inspect(files);
  const imported = prepareOverleafMintedRepair(plan, report);
  const exactPlan = { ...plan, files };
  const exact = prepareOverleafMintedRepair(exactPlan, inspectOverleafProject(exactPlan));
  const edits = [
    { path: 'main.tex', line: 2, before: '\\usepackage{minted}', after: '\\usepackage{listings}' },
    { path: 'sections/program.tex', line: 3, before: '  \\begin{minted}{python} % retained note',
      after: '  \\begin{lstlisting}[language=Python] % retained note' },
    { path: 'sections/program.tex', line: 5, before: '  \\end{minted}', after: '  \\end{lstlisting}' },
  ];
  assert.equal(imported.kind, 'replace-with-listings');
  assert.deepEqual(imported.edits, edits);
  assert.deepEqual(exact.edits, edits);
  assert.equal(exact.plan.files['main.tex'], main.replace('{minted}', '{listings}'));
  assert.equal(exact.plan.files['sections/program.tex'], chapter.replace(edits[1].before, edits[1].after).replace(edits[2].before, edits[2].after));
  assert.equal(exact.plan.files['sections/dormant.tex'], files['sections/dormant.tex']);
  assert.equal(exact.plan.files['figures/inline.png'], files['figures/inline.png']);
  assert.equal(exactPlan.files['main.tex'], main);
  assert.equal(exactPlan.files['sections/program.tex'], chapter);
  assert.equal(plan.files['main.tex'], main.replace(/\r\n/gu, '\n'));
  assert.equal(plan.files['sections/program.tex'], chapter.replace(/\r\n/gu, '\n'));
  const checked = inspectOverleafProject(exact.plan);
  assert.equal(packageByName(checked, 'minted'), undefined);
  assert.equal(packageByName(checked, 'listings')?.path, 'main.tex');
});

test('shares one existing listings declaration across two literal inputs under the selected main folder', async () => {
  const main = tex`\documentclass{article}
\usepackage{listings}
\usepackage{minted}
\title{A split manuscript}
\begin{document}
\maketitle
\input{parts/code.tex}
\input{parts/text}
\end{document}`;
  const files = {
    'submission/main.tex': main,
    'submission/parts/code.tex': '\\begin{minted}{python}\nprint("First listing")\n\\end{minted}\n',
    'submission/parts/text.tex': '\\begin{minted}{text}\nSecond listing.\n\\end{minted}\n',
  };
  const { plan } = await inspect({ 'README.md': 'Folder layout.', ...files });
  const report = inspectOverleafProject(plan, { main: 'submission/main.tex' });
  const repair = prepareOverleafMintedRepair(plan, report);
  assert.equal(repair.kind, 'replace-with-listings');
  assert.deepEqual(repair.edits.map(({ path, line }) => [path, line]), [
    ['submission/main.tex', 3], ['submission/parts/code.tex', 1], ['submission/parts/code.tex', 3],
    ['submission/parts/text.tex', 1], ['submission/parts/text.tex', 3],
  ]);
  assert.match(repair.plan.files['submission/main.tex'], /% FellowEra uses the existing listings package/u);
  assert.match(repair.plan.files['submission/parts/code.tex'], /^\\begin\{lstlisting\}\[language=Python\]/u);
  assert.match(repair.plan.files['submission/parts/text.tex'], /^\\begin\{lstlisting\}\n/u);
  for (const [path, source] of Object.entries(files)) assert.equal(plan.files[path], source);
});

test('keeps minted when project source, options or complex syntax can still use it', async () => {
  const header = '\\documentclass{article}\n\\usepackage{minted}\n';
  const document = body => header + '\\begin{document}\n' + body + '\n\\end{document}';
  const input = '\\input{sections/program}';
  const fence = '\\begin{minted}{python}\nprint("external block")\n\\end{minted}';
  const split = (main, child = fence) => ({ 'main.tex': main, 'sections/program.tex': child });
  const cases = [
    { 'main.tex': document('\\mintinline{python}{print("inline")}') },
    split(document('A dormant child.')),
    split(header + input + '\n\\begin{document}Preamble input.\\end{document}'),
    split('\\documentclass{article}\n\\begin{document}\n\\usepackage{minted}\n' + input + '\n\\end{document}'),
    split(document('\\iffalse\n' + input + '\n\\fi')),
    split(document('\\iftrue\n' + input + '\n\\fi')),
    split(document('\\bgroup\n' + input + '\n\\egroup')),
    split(document('\\begin{center}\n' + input + '\n\\end{center}')),
    split(document('\\textbf{\n' + input + '\n}')),
    split(document('\\section[\n' + input + '\n]{Either scope}')),
    split(document('\\[\n' + input + '\n\\]')),
    split(document(input), '\\section[\n' + fence + '\n]{Either scope}'),
    split('\\PassOptionsToPackage{draft}{listings}\n' + document(input)),
    split(document('\\section\n' + input)),
    split(document('\\IfPackageLoadedTF{graphicx}\n' + input)),
    split(document(input), '\\IfPackageLoadedTF{graphicx}\n' + fence),
    { ...split(document(input)), 'size10.clo': '\\AtBeginDocument{\\expandafter\\def\\csname input\\endcsname#1{}}' },
    split(document('\\noexpand\n' + input)),
    split(document(input).replace('\\begin{document}', '\\usepackage{import}\n\\begin{document}')),
    { ...split(document(input)), 'sections/program': new Uint8Array([65]) },
    { ...split(document(input)), 'listings.cfg': '\\lstset{escapeinside={(*}{*)}}' },
    split(document('\\include{sections/program}')),
    split(document('No input before ending.') + '\n' + input),
    split(document(input + '\n\\input{sections/program.tex}')),
    split(document(input), '\\endinput\n' + fence),
    split(document(input), '\\begin{center}\n' + fence + '\n\\end{center}'),
    split(document(input), '\\begin{minted}[linenos]{python}\nprint("options")\n\\end{minted}'),
    split(document('\\input{sections/\\name}')),
    { ...split(document('\\input{sections/wrapper}')), 'sections/wrapper.tex': input },
    { ...split(document('\\input{sections/start}\n' + input + '\n\\fi')), 'sections/start.tex': '\\iffalse' },
    { ...split(document(input)), 'article.cls': '\\ProvidesClass{article}\\LoadClass{report}' },
    { 'main.tex': document('\\input{fragments/source.txt}'), 'fragments/source.txt': '\\inputminted{python}{fixture.py}' },
    { 'main.tex': document('A dormant subproject.'), 'other.tex': '\\newminted{c}{linenos}' },
    { 'main.tex': document('\\input{missing-chapter}') },
    { 'main.tex': document('\\begin{listing}\n\\begin{minted}{python}\nprint("float")\n\\end{minted}\n\\end{listing}') },
    { 'main.tex': document('\\begin{minted}[linenos]{python}\nprint("options")\n\\end{minted}') },
    { 'main.tex': document('\\begin{minted}{unknownlang}\nprint("language")\n\\end{minted}') },
    { 'main.tex': document('\\begin{minted}{text}\n\\end{lstlisting}\n\\end{minted}') },
    { 'main.tex': document('Unmatched \\end{minted}') },
    { 'main.tex': header.replace('{minted}', '{minted}\\verb|other live text|') + '\\begin{document}Hi.\\end{document}' },
    { 'main.tex': document('\\begin{minted*}{python}\nprint("unknown environment")\n\\end{minted*}') },
    { 'main.tex': header + '\\tcbuselibrary{theorems,minted}\n\\begin{document}Hi.\\end{document}' },
    { 'main.tex': document('\\csname mintinline\\endcsname{python}{print("dynamic")}') },
    { 'main.tex': document('\\iffalse\n\\begin{minted}{python}\nprint("conditional")\n\\end{minted}\n\\fi') },
    { 'main.tex': document('\\newcommand{\\snippet}{\n\\begin{minted}{python}\nprint("nested")\n\\end{minted}\n}') },
    { 'main.tex': '\\PassOptionsToPackage{frozencache}{minted}\n' + document('Package options.') },
    { 'main.tex': document('Package command list.').replace('{minted}', '{minted,graphicx}') },
    { 'main.tex': document('Repeated package command.').replace('{minted}', '{minted}\n\\usepackage[finalizecache]{minted}') },
  ];
  for (const files of cases) {
    const { plan, report } = await inspect(files);
    assert.equal(prepareOverleafMintedRepair(plan, report), null, JSON.stringify(files));
    assert.deepEqual({ ...plan.files }, files);
  }
});

test('checks named fonts separately from exact font filenames in the archive', async () => {
  const { plan, report } = await inspect({
    'main.tex': tex`% !TeX program = XeLaTeX
\documentclass{article}
\usepackage{fontspec}
\setmainfont{Another Host Font}
\setsansfont{Included.otf}[Path=fonts/]
\setmonofont{Missing.otf}[Path=fonts/]
\setmathfont{/usr/share/fonts/External.otf}
\begin{document}Source example.\end{document}`,
    'fonts/Included.otf': new Uint8Array([79, 84, 84, 79, 0, 0]),
  });
  assert.equal(report.engine, 'xelatex');
  assert.deepEqual(report.issues, [
    { kind: 'font-name', path: 'main.tex', line: 4, detail: 'Another Host Font' },
    { kind: 'font-file', path: 'main.tex', line: 6, detail: 'fonts/Missing.otf' },
    { kind: 'font-outside-project', path: 'main.tex', line: 7, detail: '/usr/share/fonts/External.otf' },
  ]);
  assert.deepEqual(plan.files['fonts/Included.otf'], new Uint8Array([79, 84, 84, 79, 0, 0]));
  assert.ok(inspectOverleafProject(plan, { engine: 'lualatex' }).issues.some(issue => issue.kind === 'font-name'));
});


test('exports portable nested TeX and Biber inputs as ordinary ZIP members', async () => {
  const { plan, report } = await inspect({
    latexmkrc: "@default_files = ('稿件.tex');\n$pdf_mode = 4;\n",
    'example.tex': tex`\documentclass{article}\begin{document}Unused example.\end{document}`,
    '稿件.tex': tex`\documentclass{article}
\usepackage[backend=biber]{biblatex}
\addbibresource{bibliography/field-records.bib}
\begin{document}
\input{chapters/观测}
\printbibliography
\end{document}`,
    'chapters/观测.tex': tex`The observations extend \cite{record}.`,
    'bibliography/field-records.bib': '@book{record, author={Liu, Lin}, title={Coastal Measurements}, date={2022}}',
    'assets/measurement.dat': new Uint8Array([255, 0, 127, 1]),
    'assets/binary-crlf.dat': new Uint8Array([0, 13, 10, 1]),
    'assets/editable.dat': 'time amplitude\r\n0 0\r\n1 2\r\n',
  });
  assert.equal(report.main, '稿件.tex');
  assert.equal(report.engine, 'lualatex');
  assert.equal(report.bibliography.method, 'biber');
  assert.deepEqual(report.bibliography.resources, ['bibliography/field-records.bib']);
  assert.deepEqual(plan.files['assets/measurement.dat'], new Uint8Array([255, 0, 127, 1]));
  assert.deepEqual(plan.files['assets/binary-crlf.dat'], new Uint8Array([0, 13, 10, 1]));
  assert.equal(plan.files['assets/editable.dat'], 'time amplitude\n0 0\n1 2\n');
  const direct = await localFiles([new File([plan.files['assets/measurement.dat']], 'measurement.dat')]);
  assert.deepEqual(direct['measurement.dat'], plan.files['assets/measurement.dat']);
  const legacy = Uint8Array.of(255);
  const imported = await inspect({ '稿件.tex': plan.files['稿件.tex'], 'legacy-text.dat': legacy });
  assert.deepEqual(imported.plan.files['legacy-text.dat'], legacy);
  await assert.rejects(inspect({ '稿件.tex': legacy }), /Save this text file as UTF-8 before importing: 稿件\.tex/);

  const zip = await exportProject({ ...plan, main: report.main, engine: report.engine, folders: ['empty'] });
  const ordinary = new ZipReader(new BlobReader(zip));
  try {
    const entries = await ordinary.getEntries();
    const names = [...Object.keys(plan.files), 'empty/'];
    assert.deepEqual(entries.map(({ filename }) => filename).sort(), names.sort());
    for (const entry of entries) {
      if (entry.filename === 'empty/') {
        assert.equal(entry.directory, true);
      } else {
        const authored = plan.files[entry.filename];
        const bytes = typeof authored === 'string' ? new TextEncoder().encode(authored) : authored;
        assert.deepEqual(await entry.getData(new Uint8ArrayWriter()), bytes, entry.filename);
      }
    }
  } finally {
    await ordinary.close();
  }
  const downloaded = new File([zip], 'Thesis.source.zip');
  const memberBytes = Object.values(plan.files).reduce((total, data) =>
    total + (typeof data === 'string' ? new TextEncoder().encode(data).length : data.byteLength), 0);
  await assert.rejects(openProjectArchive(downloaded, { maxExpandedBytes: memberBytes - 1 }),
    { code: 'project-archive-expanded-limit' });
  const reopened = await openProjectArchive(downloaded, { includeChoice: true, maxExpandedBytes: memberBytes });
  assert.equal(reopened.choice.reason, 'saved');
  assert.equal(reopened.main, report.main);
  assert.equal(reopened.engine, report.engine);
  assert.deepEqual(reopened.folders, ['empty']);
});
