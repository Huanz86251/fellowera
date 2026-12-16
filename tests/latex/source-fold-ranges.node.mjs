import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { sourceFoldRanges, sourceHeadingPath, sourceStructure } from '../../src/latex/sourceFoldRanges.js';
import { literalSource } from '../../src/latex/sourceSyntax.js';

const outline = (ranges) => ranges.map(({ kind, line, hiddenLines }) => [kind, line, hiddenLines]);

test('folds the part-through-subsubsection hierarchy before its peer or enclosing closer', () => {
  const source = [
    '\\begin{document}', '\\part{Atlas}', 'Overview.', '\\chapter{Coast}', 'Introduction.',
    '\\section*[Short]{A long', 'heading}', 'First paragraph.', '\\subsection{Harbor}',
    'Second paragraph.', '\\subsubsection{Tides}', 'Third paragraph.', '\\paragraph{Inline rank}',
    'Fourth paragraph.', '\\section{Next}', 'Other results.', '\\chapter{Second}', 'More results.',
    '\\end{document}', 'A scratch line outside the document.',
  ].join('\n');
  const folds = sourceFoldRanges(source);
  assert.deepEqual(outline(folds), [
    ['environment', 1, 17], ['section', 2, 16], ['section', 4, 12], ['section', 7, 7],
    ['section', 9, 5], ['section', 11, 3], ['section', 15, 1], ['section', 17, 1],
  ]);
  assert.equal(source.slice(folds[3].from, folds[3].from + 18), '\nFirst paragraph.\n');
  assert.ok(source.slice(folds[3].to).startsWith('\n\\section{Next}'));
  assert.ok(source.slice(folds[7].to).startsWith('\n\\end{document}'));
  assert.ok(source.slice(folds[0].to).startsWith('\\end{document}\n'));
});

test('keeps nested same-name delimiters and opener options visible without inserting a newline', () => {
  const source = [
    '\\begin{table}[h]', '🧪 Measurements', '\\begin{table}[b]', '  Inner body.', '  \\end{table}',
    'Outer body.', '\\end{table}', 'Adjacent text.',
  ].join('\r\n');
  const [outer, inner] = sourceFoldRanges(source);
  assert.deepEqual(outline([outer, inner]), [['environment', 1, 5], ['environment', 3, 1]]);
  assert.equal(outer.from, '\\begin{table}[h]'.length);
  assert.equal(outer.to, source.lastIndexOf('\\end{table}'));
  assert.equal(source.slice(inner.from, inner.to), '\r\n  Inner body.\r\n');
  assert.equal(source.slice(0, outer.from) + ' ⋯ 5 lines ⋯ ' + source.slice(outer.to),
    '\\begin{table}[h] ⋯ 5 lines ⋯ \\end{table}\r\nAdjacent text.');
});

test('folds multiline literal command arguments at their visible gutter lines', () => {
  const source = '\\begin\n  {quote}\n  Body.\n  \\end\n  {quote}\n';
  const [fold] = sourceFoldRanges(source);
  assert.deepEqual(fold, { kind: 'environment', line: 2, from: 16, to: 25, hiddenLines: 1 });
  assert.equal(source.slice(fold.from, fold.to), '\n  Body.\n');
  assert.equal(source.slice(fold.to), '  \\end\n  {quote}\n');
});

test('leaves crossing, unfinished, computed, inline and zero-body environments open', () => {
  const source = [
    '\\begin{outer}', '\\begin{inner}', 'Crossing start.', '\\end{outer}', 'Crossing end.', '\\end{inner}',
    '\\begin{itemize}', '\\item Valid sibling.', '\\end{itemize}', '\\begin{empty}', '\\end{empty}',
    '\\begin{inline}Same line.\\end{inline}', 'prefix \\begin{quote}', 'Inline boundaries.', 'suffix \\end{quote}',
    '\\begin{\\dynamic}', 'Computed name.', '\\end{\\dynamic}', '\\begin{unfinished}', 'Still editing.',
  ].join('\n');
  assert.deepEqual(outline(sourceFoldRanges(source)), [['environment', 7, 1]]);
});

test('retains literal fence pairs and leaves their apparent headings, comments and environments inert', () => {
  const source = [
    '\\begin{lstlisting}[language=TeX]', '\\section{An example, not a heading}',
    '%% one', '%% two', '%% three', '\\begin{quote}', 'Quoted example.', '\\end{quote}',
    '\\end{lstlisting}', '\\section{A real heading}', 'Body text.', '\\begin{verbatim}',
    '%% unfinished', '%% unfinished', '%% unfinished', '\\subsection{Still literal}',
  ].join('\n');
  assert.deepEqual(outline(sourceFoldRanges(source)), [['environment', 1, 7], ['section', 10, 6]]);
  const delimiters = [];
  const masked = literalSource(source, undefined, {
    onFenceStart(name, from, to) { delimiters.push([name, source.slice(from, to)]); },
    onFenceEnd(name, from, to) { delimiters.push([name, source.slice(from, to)]); },
  });
  assert.equal(masked, literalSource(source));
  assert.deepEqual(delimiters, [
    ['lstlisting', '\\begin{lstlisting}'], ['lstlisting', '\\end{lstlisting}'], ['verbatim', '\\begin{verbatim}'],
  ]);
});

test('ignores escaped fence commands, inline verbatim and known macro declaration bodies', () => {
  const source = [
    String.raw`\\begin{verbatim}`, String.raw`\verb|\begin{minted}|`,
    '\\newcommand{\\example}{', '\\section{Sample headings}', 'Sample text.',
    '\\begin{quote}', 'Sample body.', '\\end{quote}', '}',
    '\\begin{quote}', 'Real body.', '\\end{quote}',
  ].join('\n');
  assert.deepEqual(outline(sourceFoldRanges(source)), [['environment', 10, 1]]);
});

test('counts only hidden rows in consecutive comment runs and preserves the EOF newline', () => {
  const source = [
    '%% two lines', '%% remain visible', '', '  %% one', '\t%% two', '%%% three', '% a single percent breaks a run',
    '%% one', '%% two', '%% three', '%% four', '',
  ].join('\r');
  const [first, last] = sourceFoldRanges(source);
  assert.deepEqual(outline([first, last]), [['comment', 4, 2], ['comment', 8, 3]]);
  assert.equal(source.slice(first.from, first.to), '\r\t%% two\r%%% three');
  assert.equal(source.slice(last.from, last.to), '\r%% two\r%% three\r%% four');
  assert.equal(source.slice(last.to), '\r');
  assert.deepEqual(sourceFoldRanges('%% first\n\n%% last'), []);
});

test('preserves the next heading and authored terminal line break', () => {
  for (const ending of ['', '\n', '\r\n']) {
    const source = '\\section{Last}\nOne last line.' + ending;
    const [fold] = sourceFoldRanges(source);
    assert.equal(fold.hiddenLines, 1);
    assert.equal(source.slice(fold.from, fold.to), '\nOne last line.');
    assert.equal(source.slice(fold.to), ending);
  }
  assert.deepEqual(sourceFoldRanges('\\section{First}\n\\section{Next}\n'), []);
  assert.deepEqual(sourceFoldRanges('ordinary prose only'), []);
});

test('indexes named headings with exact offsets, including duplicates and headings without folds', () => {
  const lines = [
    '🧪 Prematter.', '% \\section{Comment decoy}', '\\newcommand{\\fake}{\\section{Macro decoy}}',
    '\\begin{document}', '\\part{Atlas}', '\\chapter{Coast}', '\\section*[Short]{Estuary', '\\textbf{results}}',
    '\\subsection{Table 1}\\subsubsection*{Table 1}', 'Find this passage.', '\\paragraph{Note}',
    '\\begin{verbatim}', '\\section{Literal decoy}', '\\end{verbatim}', '\\section*{Tail}',
    '\\end{document}', 'Scratch text.',
  ];
  for (const newline of ['\n', '\r\n', '\r']) {
    const source = lines.join(newline);
    const { ranges, headings } = sourceStructure(source);
    assert.deepEqual(ranges, sourceFoldRanges(source));
    assert.deepEqual(headings.map(({ title, level, parent }) => [title, level, parent]), [
      ['Atlas', 0, -1], ['Coast', 1, 0], ['Estuary results', 2, 1],
      ['Table 1', 3, 2], ['Table 1', 4, 3], ['Note', 5, 4], ['Tail', 2, 1],
    ]);
    assert.equal(source.slice(headings[2].from, headings[2].to),
      ['\\section*[Short]{Estuary', '\\textbf{results}}'].join(newline));
    assert.equal(headings[2].scopeEnd, source.indexOf('\\section*{Tail}'));
    assert.equal(headings[6].scopeEnd, source.indexOf('\\end{document}'));
    assert.equal(ranges.some(({ kind, line }) => kind === 'section' && line === 15), false);

    const path = (offset) => sourceHeadingPath(headings, offset);
    assert.deepEqual(path(source.indexOf('Macro decoy')), []);
    assert.deepEqual(path(headings[4].from - 1), headings.slice(0, 4));
    assert.deepEqual(path(headings[4].from), headings.slice(0, 5));
    assert.strictEqual(path(source.indexOf('Find this passage.')).at(-1), headings[4]);
    assert.deepEqual(path(source.indexOf('Literal decoy')), headings.slice(0, 6));
    assert.deepEqual(path(headings[6].from), [headings[0], headings[1], headings[6]]);
    assert.deepEqual(path(source.indexOf('\\end{document}')), []);
    assert.deepEqual(path(source.length), []);
  }
});

test('restores the enclosing heading when a same-rank heading in an environment closes', () => {
  const source = [
    '\\part{Atlas}', '\\section{Open coast}', '\\begin{outer}', '\\section{Boxed coast}',
    '\\begin{inner}', '\\subsection{Inlet}', 'Inlet body.', '\\end{inner}',
    'Outer body.', '\\end{outer}', 'Open coast continues.', '\\section{New coast}',
    '\\subsection{}', 'Unnamed subsection.',
  ].join('\n');
  const { headings } = sourceStructure(source);
  assert.deepEqual(headings.map(({ title, parent }) => [title, parent]), [
    ['Atlas', -1], ['Open coast', 0], ['Boxed coast', 0], ['Inlet', 2], ['New coast', 0], ['', 4],
  ]);
  const pathAt = (text) => sourceHeadingPath(headings, source.indexOf(text)).map(({ title }) => title);
  assert.deepEqual(pathAt('Inlet body.'), ['Atlas', 'Boxed coast', 'Inlet']);
  assert.deepEqual(pathAt('\\end{inner}'), ['Atlas', 'Boxed coast']);
  assert.deepEqual(pathAt('Outer body.'), ['Atlas', 'Boxed coast']);
  assert.deepEqual(pathAt('\\end{outer}'), ['Atlas', 'Open coast']);
  assert.deepEqual(pathAt('Open coast continues.'), ['Atlas', 'Open coast']);
  assert.deepEqual(pathAt('Unnamed subsection.'), ['Atlas', 'New coast']);
  assert.equal(headings.at(-1).scopeEnd, source.length + 1);
  assert.deepEqual(sourceHeadingPath(headings, source.length), [headings[0], headings[4]]);
  assert.deepEqual(sourceHeadingPath(headings, source.length + 1), []);
});

test('the source worker returns the existing array and the structured heading result', { timeout: 5000 }, async () => {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    globalThis.self = {
      addEventListener: (type, receive) => parentPort.on(type, (data) => receive({ data })),
      postMessage: (data) => parentPort.postMessage(data),
    };
    void import(workerData);
  `, { eval: true, workerData: new URL('../../src/latex/source-fold-ranges.worker.js', import.meta.url).href });
  const payload = '\\section{One}\r\nFirst paragraph.\r\n\\subsection*{Second}';
  try {
    for (const [id, action, value] of [[1, 'index', sourceFoldRanges(payload)], [2, 'structure', sourceStructure(payload)]]) {
      const response = once(worker, 'message');
      worker.postMessage({ id, action, payload });
      assert.deepEqual(await response, [{ id, value }]);
    }
  } finally {
    await worker.terminate();
  }
});
