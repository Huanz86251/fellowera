import assert from 'node:assert/strict';
import test from 'node:test';
import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { Doc } from 'yjs';
import { canOpenInlineMath } from '../../src/latex/mathEditing.js';
import { projectMaps, putProject } from '../../src/latex/project.js';
import { referenceKeySlot } from '../../src/latex/referenceTools.js';
import { literalSource } from '../../src/latex/sourceSyntax.js';
import { localizedSourceTemplate, texSourceCompletion } from '../../src/latex/sourceCompletion.js';

function fixture(t) {
  const doc = new Doc();
  t.after(() => doc.destroy());
  const main = 'main.tex';
  putProject(doc, { main, title: 'Completion',
    files: {
      [main]: String.raw`\documentclass{article}
\usepackage{amsmath,cleveref,booktabs}
\input{definitions}
\begin{document}
\end{document}`,
      'definitions.tex': String.raw`\newcommand{\myvectors}[2]{#1 + #2}
\newenvironment{projectnote}{\begin{quote}}{\end{quote}}
% \newcommand{\discarded}{Ignore}`,
      'unused.tex': String.raw`\newcommand{\excludethis}{Ignore}`,
    },
  });
  const source = texSourceCompletion(doc, main);
  const original = projectMaps(doc).files.get(main).toString().replace('\\end{document}', '');
  return (input, offset = input.length) => {
    const pos = original.length + offset;
    const state = EditorState.create({ doc: original + input, selection: { anchor: pos } });
    return source(new CompletionContext(state, pos, true));
  };
}

test('ranks common LaTeX commands by their actual prefixes and includes loaded or reachable definitions', (t) => {
  const complete = fixture(t);
  const names = ['begin', 'section', 'subsection', 'textbf', 'emph', 'label', 'includegraphics', 'input', 'usepackage', 'cite',
    'footnote', 'item', 'caption', 'hline', 'centering', 'documentclass', 'chapter', 'protect', 'underline', 'author',
    'date', 'maketitle', 'tableofcontents', 'bibliography', 'listoffigures', 'renewcommand', 'vspace', 'hspace', 'small', 'multicolumn'];
  const mismatches = names.filter(name => complete('\\' + name.slice(0, 3))?.options[0]?.label !== '\\' + name);
  assert.ok(mismatches.length <= 3, JSON.stringify(mismatches));
  t.diagnostic(JSON.stringify({ topMatches: names.length - mismatches.length, total: names.length, mismatches }));
  assert.equal(complete('\\ci').options[0].label, '\\cite');
  assert.equal(complete('\\biblio').options[0].label, '\\bibliography');
  assert.equal(complete('\\bibliographys').options[0].label, '\\bibliographystyle');
  assert.equal(complete('\\parag').options[0].label, '\\paragraph');
  assert.equal(complete('\\myv').options[0].label, '\\myvectors');
  assert.equal(complete('\\midr').options[0].label, '\\midrule');
  assert.ok(!complete('\\discarded').options.some(({ label }) => label === '\\discarded'));
  assert.ok(!complete('\\excludethis').options.some(({ label }) => label === '\\excludethis'));
  assert.ok(!complete('\\setmainfont').options.some(({ label }) => label === '\\setmainfont'));
  assert.equal(complete('% \\foo'), null);
  assert.equal(complete('\\verb|\\foo'), null);
  assert.equal(complete('\\\\foo'), null);
});

test('localizes note placeholders for footnote and marginpar in every supported language', (t) => {
  const locales = ['zh', 'en', 'zh-hant', 'fr', 'es-es', 'es-ar', 'pt-pt', 'pt-br', 'vi', 'fil-ph', 'ms-my', 'ar', 'de',
    'it', 'ja', 'ko', 'hi', 'id', 'ru', 'th', 'tr', 'nl', 'pl', 'uk', 'bn', 'fa', 'ur', 'he', 'sw', 'ta'];
  const samples = new Set();
  for (const locale of locales) {
    const footnote = localizedSourceTemplate('footnote', '{¤{note}}', locale);
    const margin = localizedSourceTemplate('marginpar', '{¤{note}}', locale);
    assert.notEqual(footnote, margin, locale);
    assert.match(margin, /^\{¤\{[^{}]+\}\}$/u, locale);
    if (locale !== 'en') assert.notEqual(margin, '{¤{Margin note}}', locale);
    assert.notEqual(footnote, '{¤{note}}', locale);
    assert.match(footnote, /^\{¤\{[^{}]+\}\}$/u, locale);
    samples.add(footnote);
  }
  assert.equal(localizedSourceTemplate('marginpar', '{¤{note}}', 'en'), '{¤{Margin note}}');
  assert.equal(localizedSourceTemplate('footnote', '{¤{note}}', 'en'), '{¤{Footnote}}');
  assert.ok(samples.size >= 25, 'common translations may share wording, but the supported set is localized');
  assert.equal(localizedSourceTemplate('cite', '{¤{key}}', 'zh'), '{¤{key}}', 'unrelated placeholders retain their meaning');
  t.diagnostic(JSON.stringify({ supportedLocales: locales.length, distinctSlotLabels: samples.size }));
});

test('offers environments and package segments without taking adjacent arguments or package names', (t) => {
  const complete = fixture(t);
  assert.equal(complete('\\begin{it}'), null);
  const env = complete('\\begin{itemx}', 10);
  assert.equal(env.options[0].label, 'itemize');
  assert.equal(env.to - env.from, 'itemx'.length);
  assert.equal(complete('\\end{proj').options[0].label, 'projectnote');
  assert.equal(complete('\\begin{alig').options[0].label, 'align');
  assert.equal(complete('\\usepackage{ama').options[0].label, 'amsmath');
  assert.equal(complete('\\usepackage[opt]{geometry, ams').options[0].label, 'amsmath');
  const packages = complete('\\usepackage{amsmath, ams,hyperref}', '\\usepackage{amsmath, ams'.length);
  assert.ok(packages.options.some(({ label }) => label === 'amssymb'));
  assert.ok(!packages.options.some(({ label }) => label === 'amsmath'));
  assert.equal(packages.to - packages.from, 3);
});

test('completes a single cleveref key and keeps existing siblings and spaces intact', () => {
  const marked = 'See \\cref{fig:blue,  sec:in|t , eq:one} for details';
  const source = marked.replace('|', '');
  const slot = referenceKeySlot(source, literalSource(source), marked.indexOf('|'));
  assert.equal(source.slice(slot.from, slot.to), 'sec:int');
  assert.deepEqual(slot.siblings, ['fig:blue', 'eq:one']);
  for (const command of ['eqref', 'autoref', 'nameref', 'Cref', 'pageref', 'ref']) {
    const source = '\\' + command + '{cache:key}';
    assert.equal(referenceKeySlot(source, literalSource(source), source.indexOf('}') - 1).command, command);
  }
  const commented = '% \\cref{fig:blue}';
  assert.equal(referenceKeySlot(commented, literalSource(commented), commented.indexOf('}')), null);
});

test('opens inline math at a prose boundary and preserves literal source and existing math', () => {
  for (const source of ['Compute ', 'See $x$ and ', String.raw`An escaped \$ and `,
    String.raw`\verb|$literal| and `, '% $comment\nContinue ']) {
    assert.equal(canOpenInlineMath(source, ''), true, JSON.stringify(source));
  }
  for (const source of ['Compute $x', 'Display $$\n x ', String.raw`Display \(x`,
    String.raw`\begin{align*}` + '\n x ', 'Price \\', '% comment ', String.raw`\verb|literal `,
    String.raw`\begin{lstlisting}` + '\ncode ']) {
    assert.equal(canOpenInlineMath(source, ''), false, JSON.stringify(source));
  }
  for (const suffix of ['letter', '日本語', '١٢٣', 'é', '$']) {
    assert.equal(canOpenInlineMath('Prose ', suffix), false, suffix);
  }
  assert.equal(canOpenInlineMath('Prose ', '.'), true);
});
