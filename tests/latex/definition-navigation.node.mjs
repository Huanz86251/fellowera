import assert from 'node:assert/strict';
import test from 'node:test';
import { webLocales } from '../../src/app/web-locales.js';
import copy from '../../src/latex/definition-navigation-copy.json' with { type: 'json' };
import { definitionTargets, definitionTokenAt, definitionTokens } from '../../src/latex/definitionNavigation.js';

function targets(project, path, command, name) {
  const token = definitionTokens(project.files[path]).find(item => item.command === command && item.name === name);
  assert.ok(token, `${command}{${name}} has a source token`);
  return definitionTargets(project, path, token);
}

test('locates literal reference, citation, and include names in CRLF TeX', () => {
  const source = [
    '🎯 \\ref{tab:rt} \\eqref {eq:α} \\autoref*{fig:coast} \\pageref{tab:rt}',
    '\\cref{tab:rt, eq:α,',
    '  fig:coast} \\Cref{sec:method}',
    '\\cite[see \\ref{tab:rt}][p.~12]{paper,',
    '  book} \\textcite{other}',
    '\\input{ sections/coast } \\include{../shared/method.tex}',
  ].join('\r\n');
  const tokens = definitionTokens(source);
  assert.deepEqual(tokens.map(({ kind, command, name }) => [kind, command, name]), [
    ['reference', 'ref', 'tab:rt'], ['reference', 'eqref', 'eq:α'],
    ['reference', 'autoref', 'fig:coast'], ['reference', 'pageref', 'tab:rt'],
    ['reference', 'cref', 'tab:rt'], ['reference', 'cref', 'eq:α'], ['reference', 'cref', 'fig:coast'],
    ['reference', 'Cref', 'sec:method'], ['reference', 'ref', 'tab:rt'],
    ['citation', 'cite', 'paper'], ['citation', 'cite', 'book'], ['citation', 'textcite', 'other'],
    ['input', 'input', 'sections/coast'], ['input', 'include', '../shared/method.tex'],
  ]);
  for (const { name, from, to, commandFrom, commandTo, command } of tokens) {
    assert.equal(source.slice(from, to), name);
    assert.ok(source.slice(commandFrom, commandTo).startsWith('\\' + command));
    assert.equal(source[commandTo - 1], '}');
  }
  const [first] = tokens;
  assert.equal(first.from, source.indexOf('tab:rt'));
  assert.equal(definitionTokenAt(tokens, first.from), first);
  assert.equal(definitionTokenAt(tokens, first.to, -1), first);
  assert.equal(definitionTokenAt(tokens, first.from, -1), null);
  assert.equal(definitionTokenAt(tokens, first.to), null);
});

test('skips comments, verbatim, escaped commands, dynamic paths, and incomplete arguments', () => {
  const source = [
    '% \\ref{commented}', '\\verb|\\cite{inline-verb}|',
    '\\begin{minted}{tex}', '\\input{literal-minted}', '\\end{minted}',
    '\\\\ref{escaped}', '\\nocite{*} \\nocite{not-a-reference}',
    '\\ref{#1} \\eqref{\\macro} \\ref{nested{fake}} \\ref{a,b}',
    '\\input{\\directory/root} \\include{/absolute} \\input{dir/^^7efile}',
    '\\ref{bad% annotation after truncated key', ' suffix}', '\\ref{missing',
    '\\ref% comment between command and argument', '  {ok}',
  ].join('\n');
  assert.deepEqual(definitionTokens(source).map(({ name }) => name), ['ok']);
});

test('uses the reachable literal label and returns its actual multiline key position and caption', () => {
  const main = 'paper/main.tex';
  const project = { main, files: {
    [main]: '\\documentclass{article}\r\n\\begin{document}\r\n\\ref{tab:rt}\r\n\\input{sections/results}\\input{sections/results}\r\n\\end{document}',
    'paper/sections/results.tex': '\\begin{table}\r\n\\caption{Radiation table}\r\n\\label\r\n  {tab:rt}\r\n\\end{table}',
    'paper/offline.tex': '\\label{tab:rt}',
    'paper/backup.txt': '\\label{tab:rt}',
  } };
  assert.deepEqual(targets(project, main, 'ref', 'tab:rt'), [
    { path: 'paper/sections/results.tex', line: 4, column: 4, selectionLength: 6, definitionLine: 3, title: 'Radiation table' },
  ]);
});

test('finds exact reachable keys after raw filtering despite comments and literal examples', () => {
  const main = 'main.tex';
  const project = { main, files: {
    [main]: '\\ref{sec:actual}\\ref{sec:another}\\ref{sec:missing}\n\\input{actual}\\input{examples}\n% \\input{detached}',
    'actual.tex': '\\section{Pine coast}\r\n\\label % keep the key on its own line\r\n  {sec:actual}\r\n\\label{sec:another}',
    'examples.tex': '% \\label{sec:actual}\n\\verb|\\label{sec:actual}|\n\\label{sec:actual-copy}\\ref{sec:missing}',
    'detached.tex': '\\label{sec:actual}\\label{sec:missing}',
  } };
  const exact = { path: 'actual.tex', line: 3, column: 4, selectionLength: 10, definitionLine: 2, title: 'Pine coast' };
  const first = targets(project, main, 'ref', 'sec:actual');
  assert.deepEqual(first, [exact]);
  first[0].line = 99;
  assert.deepEqual(targets(project, main, 'ref', 'sec:actual'), [exact]);
  assert.deepEqual(targets(project, main, 'ref', 'sec:another'), [
    { path: 'actual.tex', line: 4, column: 8, selectionLength: 11, title: 'Pine coast' },
  ]);
  assert.deepEqual(targets(project, main, 'ref', 'sec:missing'), []);
});

test('keeps separate duplicate labels and invalidates the cached index for a different main or files snapshot', () => {
  const main = 'paper/main.tex';
  const handout = 'handout/main.tex';
  const files = {
    [main]: '\\ref{case}\\input{sections/duplicate}\\input{sections/secondary}',
    [handout]: '\\ref{case}\\label{case}',
    'paper/sections/duplicate.tex': '\\label{Case}\r\\label{case}\\label{case}',
    'paper/sections/secondary.tex': '\\label{case}',
  };
  assert.deepEqual(targets({ main, files }, main, 'ref', 'case').map(({ path, line, column }) => [path, line, column]), [
    ['paper/sections/duplicate.tex', 2, 8], ['paper/sections/duplicate.tex', 2, 20], ['paper/sections/secondary.tex', 1, 8],
  ]);
  assert.deepEqual(targets({ main: handout, files }, handout, 'ref', 'case'), [
    { path: handout, line: 1, column: 18, selectionLength: 4 },
  ]);
  assert.deepEqual(targets({ main, files: { ...files, 'paper/sections/duplicate.tex': '' } }, main, 'ref', 'case'), [
    { path: 'paper/sections/secondary.tex', line: 1, column: 8, selectionLength: 4 },
  ]);
  assert.deepEqual(targets({ main: handout, files }, main, 'ref', 'case'), []);
});

test('resolves a nested include against the compiler main directory and only opens existing text files', () => {
  const main = 'paper/main.tex';
  const path = 'paper/sections/source.tex';
  const project = { main, files: {
    [main]: '\\input{sections/source}',
    [path]: '\\input{sections/helper}\\include{../shared/results.tex}\\input{../../escape}\\input{video.mp4}\\input{absent}',
    'paper/sections/helper.tex': 'Main-relative helper',
    'paper/sections/sections/helper.tex': 'Wrong directory',
    'shared/results.tex': 'Shared results',
    'paper/video.mp4': new Uint8Array([1]),
  } };
  assert.deepEqual(targets(project, path, 'input', 'sections/helper'), [{ path: 'paper/sections/helper.tex', line: 1, column: 1 }]);
  assert.deepEqual(targets(project, path, 'include', '../shared/results.tex'), [{ path: 'shared/results.tex', line: 1, column: 1 }]);
  for (const name of ['../../escape', 'video.mp4', 'absent']) assert.deepEqual(targets(project, path, 'input', name), []);
});

test('returns exact BibTeX key locations only in libraries linked at the citation', () => {
  const main = 'paper/main.tex';
  const path = 'paper/sections/cites.tex';
  const source = '\\cite[see][p.~12]{one,\r\n  two}\r\n\\cite{alias}\\cite{Two}\\cite{data}';
  const project = { main, files: {
    [main]: '\\documentclass{article}\n\\begin{document}\n\\input{sections/cites}\n\\bibliography{../shared/local}\n\\end{document}',
    [path]: source,
    'shared/local.bib': '@book{one,title={River Methods},ids={alias}}\r\n@book{two,title={Second Method}}\r\n@xdata{data,title={Other}}',
    'shared/detached.bib': '@book{two,title={Detached Method}}',
  } };
  assert.deepEqual(targets(project, path, 'cite', 'two'), [
    { path: 'shared/local.bib', line: 2, column: 7, selectionLength: 3 },
  ]);
  for (const name of ['alias', 'Two', 'data']) assert.deepEqual(targets(project, path, 'cite', name), []);
  const linked = { ...project, files: { ...project.files, [main]: project.files[main].replace('shared/local', 'shared/local,../shared/detached') } };
  assert.deepEqual(targets(linked, path, 'cite', 'two'), [
    { path: 'shared/local.bib', line: 2, column: 7, selectionLength: 3 },
    { path: 'shared/detached.bib', line: 1, column: 7, selectionLength: 3 },
  ]);
});

test('does not infer unique citations with malformed linked data or unsupported bibliography scopes', () => {
  const main = 'main.tex';
  const global = '\\documentclass{article}\n\\usepackage{biblatex}\n\\addbibresource{global.bib}\n\\begin{document}\n';
  const files = { 'global.bib': '@book{same,title={Known Global Record}}' };
  const withGlobal = (body, extra) => ({ main, files: { ...files, ...extra, [main]: global + body + '\\end{document}' } });
  const dangling = withGlobal('\\cite{same}', { 'global.bib': files['global.bib'] + '\n@book{same, title={editing now}' });
  assert.deepEqual(targets(dangling, main, 'cite', 'same'), []);
  const local = withGlobal('\\begin{refsection}[local.bib]\\cite{same}\\end{refsection}', { 'local.bib': '@book{same,title={Local}}' });
  assert.deepEqual(targets(local, main, 'cite', 'same'), []);
  assert.deepEqual(targets(withGlobal('\\endinput\n\\cite{same}'), main, 'cite', 'same'), []);
  assert.deepEqual(targets(withGlobal('% \\begin{refsection}\n\\cite{same}'), main, 'cite', 'same'), [
    { path: 'global.bib', line: 1, column: 7, selectionLength: 4 },
  ]);
});

test('provides all 13 definition messages in the 30 workbench locales', () => {
  const keys = Object.keys(copy.en).sort();
  assert.equal(keys.length, 13);
  assert.deepEqual(Object.keys(copy).sort(), webLocales.map(({ id }) => id).sort());
  for (const { id, dir } of webLocales) {
    assert.deepEqual(Object.keys(copy[id]).sort(), keys, id);
    for (const key of keys) {
      const text = copy[id][key];
      assert.ok(text.trim().length, `${id}: ${key}`);
      assert.deepEqual(text.match(/\{\w+\}/gu), key.match(/\{\w+\}/gu), `${id}: ${key}`);
      if (dir === 'rtl') assert.match(text, /[\p{Script=Arabic}\p{Script=Hebrew}]/u);
    }
  }
  for (const key of keys) assert.equal(copy.en[key], key);
});

test('bare input navigation keeps original offsets and rejects stale names and incomplete arguments', () => {
  const main = 'paper/main.tex';
  const source = ['🎯', '\\input% Notes', '  chapters/field.tex', '\\input hidden\\macro', '\\input hidden%joined',
    'part', '\\input', '', 'hidden', '\\include hidden', '\\verb|\\input hidden|', '\\\\input hidden'].join('\r\n');
  const chapter = 'paper/chapters/field.tex';
  const project = { main, files: { [main]: source, [chapter]: 'Page', 'paper/hidden.tex': 'Not included' } };
  const tokens = definitionTokens(source);
  assert.deepEqual(tokens.map(token => source.slice(token.from, token.to)), ['chapters/field.tex']);
  assert.deepEqual(definitionTargets(project, main, tokens[0]), [{ path: chapter, line: 1, column: 1 }]);
  for (const next of ['chapters/field.texx', 'chapters/field.tex\\suffix']) {
    const updated = { ...project, files: { ...project.files, [main]: source.replace('chapters/field.tex', next) } };
    assert.deepEqual(definitionTargets(updated, main, tokens[0]), []);
  }
});
