import assert from 'node:assert/strict';
import test from 'node:test';
import * as Y from 'yjs';
import { applyCompileEngineSuggestion, compileEngineIssueSuggestion, compileEngineSuggestion } from '../../src/latex/compileEngineAdvice.js';
import { compileDiagnosticTranslator } from '../../src/latex/diagnosticPresentation.js';
import { compileHintText } from '../../src/latex/diagnosticText.js';
import { collectedCompileDiagnostics, compileLogRange, compileTranscript, diagnostics } from '../../src/latex/diagnostics.js';
import { projectMaps, putProject, snapshot } from '../../src/latex/project.js';

const main = 'main.tex';
const article = '\\documentclass{article}\n\\begin{document}\n预报模型，观测结果。\n\\end{document}\n';
const project = (source, engine = 'pdflatex') => ({ main, engine, files: { [main]: source } });

test('checks the live main header and writes the setting only after a valid switch', () => {
  const first = '\uFEFF% report\r\n% !TEX program = xelatex\r\n' + article;
  const doc = new Y.Doc();
  try {
    putProject(doc, { ...project(first), files: { [main]: first, 'chapter.tex': '% !TEX program = LuaLaTeX\n' } });
    const suggested = compileEngineSuggestion(snapshot(doc));
    assert.equal(suggested.reason, 'directive');
    assert.equal(suggested.engine, 'xelatex');
    assert.equal(snapshot(doc).engine, 'pdflatex');

    const { files, settings } = projectMaps(doc);
    const edited = first.replace('xelatex', 'LuaLaTeX');
    const source = files.get(main);
    doc.transact(() => {
      source.delete(0, source.length);
      source.insert(0, edited);
    });
    assert.equal(applyCompileEngineSuggestion(doc, suggested), false);
    const next = compileEngineSuggestion(snapshot(doc));
    assert.equal(next.engine, 'lualatex');

    settings.set('engine', 'xelatex');
    assert.equal(applyCompileEngineSuggestion(doc, next), false);
    assert.equal(snapshot(doc).engine, 'xelatex');
    assert.equal(applyCompileEngineSuggestion(doc, compileEngineSuggestion(snapshot(doc))), true);
    assert.equal(snapshot(doc).engine, 'lualatex');
    assert.equal(snapshot(doc).files[main], edited);
    assert.equal(compileEngineSuggestion(snapshot(doc)), null);
  } finally { doc.destroy(); }
});

test('looks at active compatibility requirements and respects a compatible LuaLaTeX choice', () => {
  for (const source of [
    '\\documentclass[UTF8]{ ctexart }\n', '\\usepackage{amsmath,ctex}\n',
    '\\RequirePackage[feature={a[b]}]{fontspec}\n', '\\usepackage{unicode-math}\n',
  ]) {
    assert.equal(compileEngineSuggestion(project(source)).engine, 'xelatex');
    assert.equal(compileEngineSuggestion(project(source, 'lualatex')), null);
  }
  assert.equal(compileEngineSuggestion(project('\\usepackage{xeCJK}', 'lualatex')).engine, 'xelatex');
  assert.equal(compileEngineSuggestion(project('\\usepackage{luatexja}', 'xelatex')).engine, 'lualatex');
  assert.equal(compileEngineSuggestion(project('\\usepackage{xeCJK,luacode}')), null);
  assert.equal(compileEngineSuggestion(project('\n% \\usepackage{xeCJK}\n' + article)), null);
  assert.equal(compileEngineSuggestion(project('\\begin{verbatim}\n% !TeX program = xelatex\n\\usepackage{xeCJK}\n\\end{verbatim}\n')), null);
  assert.equal(compileEngineSuggestion(project('\\iffalse\\usepackage{xeCJK}\\fi\n' + article)), null);
  assert.equal(compileEngineSuggestion(project('\\newcommand{\\inside}{\\usepackage{xeCJK}}\n' + article)), null);
  assert.equal(compileEngineSuggestion(project(article + '\\endinput\n\\usepackage{xeCJK}')), null);
});

const message = (character, point) => 'LaTeX Error: Unicode character ' + character + ' (U+' + point + ')';
const native = (character, point) => './main.tex:3: ' + message(character, point);
const failure = (log) => ({ success: false, exitCode: 1, log });

test('groups per-character and punctuation errors without removing other errors or rewriting native logs', () => {
  const draft = project(article);
  const errors = [native('预', '9884'), native('报', '62A5'), native('，', 'FF0C'), native('。', '3002'),
    native('≤', '2264'), './main.tex:4: Undefined control sequence.'];
  const transcript = ['Running pdfTeX', ...errors, './main.tex:4: ==> Fatal error occurred, no output PDF file produced!', ''].join('\r\n');
  const issues = diagnostics(failure(transcript), draft);
  assert.deepEqual(issues.map(({ hint }) => hint), ['cjk-engine', 'unicode', 'command']);
  assert.equal(issues[0].message, message('预', '9884'));
  assert.equal(issues[0].line, 3);
  assert.equal(compileEngineIssueSuggestion(issues[0], draft).engine, 'xelatex');
  assert.deepEqual(compileTranscript(transcript), { log: transcript, logTruncated: false });
  const range = compileLogRange(transcript, issues[0], draft);
  assert.ok(transcript.slice(range.from, range.to).startsWith(errors[0]));

  const more = [errors[0], native('𠮷', '20BB7'), './main.tex:4: Too many }\'s.', ''].join('\n');
  const collected = collectedCompileDiagnostics({ project: draft, issues, anchor: issues[0] }, failure(more));
  assert.equal(collected.issues.filter(({ hint }) => hint === 'cjk-engine').length, 1);
  assert.equal(collected.issues.at(-1).hint, 'extra-brace');
  assert.equal(collected.log, more);
});

test('guides the matching CTeX failure and guards a repair against stale compiled source', () => {
  const source = article.replace('{article}', '{ctexart}');
  const ctex = [
    "/texlive/texmf-dist/tex/latex/ctex/fontset/ctex-fontset-fandol.def:106: Critical Class ctexart Error: CTeX fontset `fandol' is unavailable in",
    '(ctexart)                         current mode.',
    '',
  ].join('\n');
  const doc = new Y.Doc();
  try {
    putProject(doc, project(source));
    const draft = snapshot(doc);
    const [issue] = diagnostics(failure(ctex), draft);
    assert.equal(issue.hint, 'ctex-engine');
    assert.ok(issue.message.endsWith('current mode.'));
    const suggest = compileEngineIssueSuggestion(issue, draft);
    const current = projectMaps(doc).files.get(main);
    current.insert(0, '% changed\n');
    assert.equal(applyCompileEngineSuggestion(doc, suggest, draft), false);
    assert.equal(snapshot(doc).engine, 'pdflatex');
    assert.equal(applyCompileEngineSuggestion(doc, suggest, snapshot(doc)), true);
    assert.equal(snapshot(doc).engine, 'xelatex');
    assert.equal(snapshot(doc).files[main], '% changed\n' + source);
    assert.notEqual(diagnostics(failure(ctex), snapshot(doc))[0].hint, 'ctex-engine');
  } finally { doc.destroy(); }
});

test('localizes the engine guidance and interpolates the action', () => {
  const zh = (chinese, english, values) => values?.engine ? chinese.replace('{engine}', values.engine) : chinese;
  const en = (chinese, english, values) => values?.engine ? english.replace('{engine}', values.engine) : english;
  assert.equal(compileHintText('cjk-engine', compileDiagnosticTranslator('zh-CN', zh)).summary, '检测到中文字符，pdfLaTeX 无法直接编译');
  for (const locale of ['zh-Hant', 'de', 'es-ES', 'fr', 'ja', 'pt-BR']) {
    const copy = compileDiagnosticTranslator(locale, en);
    assert.notEqual(compileHintText('ctex-engine', copy).summary, compileHintText('ctex-engine', en).summary, locale);
    const action = copy('切换到 {engine}', 'Switch to {engine}', { engine: 'XeLaTeX' });
    assert.ok(action.includes('XeLaTeX') && action !== 'Switch to XeLaTeX', locale);
  }
});
