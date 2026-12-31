import assert from 'node:assert/strict';
import test from 'node:test';
import { safeTextContext, visualTarget } from '../../src/latex/authoring.js';
import { literalSource, sourceCommands, sourceLines } from '../../src/latex/sourceSyntax.js';
import { maxLiveSourceSyntaxIssues, maxLiveSourceSyntaxUnits, scanLiveSourceSyntax } from '../../src/latex/liveSourceSyntax.js';

function located(source, status = 'complete') {
  const scan = scanLiveSourceSyntax(source);
  assert.equal(scan.status, status);
  return scan.issues.map(({ kind, from, to, ...names }) => ({ kind, text: source.slice(from, to), from, ...names }));
}

test('points to exact unmatched braces in UTF-16 source with original line breaks', () => {
  const source = '🌊 a }\r\nplain\r{draft';
  assert.deepEqual(scanLiveSourceSyntax(source), {
    status: 'complete', issues: [
      { kind: 'unexpected-close-brace', from: 5, to: 6 },
      { kind: 'unclosed-brace', from: 14, to: 15 },
    ],
  });
  assert.deepEqual(located(''), []);
  assert.deepEqual(located('plain {balanced {inside}}'), []);
});

test('keeps escaped symbols and comments out of the brace and environment stacks', () => {
  const source = [String.raw`\{ \} \% {ordinary} % }} \end{not-source}`,
    String.raw`\string{ \string\end{quoted}`, String.raw`\\}`, String.raw`\\\}`].join('\n');
  const from = source.indexOf(String.raw`\\}`) + 2;
  assert.deepEqual(located(source), [{ kind: 'unexpected-close-brace', text: '}', from }]);
});

test('marks the literal name of an orphan, dangling or mismatched environment', () => {
  const orphan = '\\end\r\n {quote}';
  const dangling = '🌊 \\begin % split header\r\n  {θεώρημα*}';
  const mismatch = '\\begin{quote}\rText.\r\\end{center}';
  assert.deepEqual(located(orphan), [{ kind: 'unexpected-end-environment', text: 'quote', from: orphan.indexOf('quote'), actual: 'quote' }]);
  assert.deepEqual(located(dangling), [{ kind: 'unclosed-environment', text: 'θεώρημα*', from: dangling.indexOf('θεώρημα*'), expected: 'θεώρημα*' }]);
  assert.deepEqual(located(mismatch), [{ kind: 'mismatched-environment', text: 'center', from: mismatch.indexOf('center'),
    expected: 'quote', actual: 'center' }]);
});

test('handles direct grouping, repeated names and crossing pairs without cascading markers', () => {
  const good = String.raw`{\begin{quote}\begin{quote}\end{quote}\end{quote}}`;
  const crossing = String.raw`\begin{a}\begin{b}\end{a}\end{b}`;
  const extraCloser = String.raw`\begin{quote}\end{center}\end{quote}`;
  assert.deepEqual(located(good), []);
  assert.deepEqual(located(crossing), [{ kind: 'mismatched-environment', text: 'a', from: crossing.indexOf('\\end{a}') + 5,
    expected: 'b', actual: 'a' }]);
  assert.deepEqual(located(extraCloser).map(({ kind }) => kind), ['mismatched-environment']);
});

test('skips inline verbatim and genuine literal bodies while checking source after their boundaries', () => {
  const cases = ['verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment'];
  for (const name of cases) {
    const source = [String.raw`\verb*|% { \end{fake}|`, `\\begin{${name}}`, String.raw`% literal } { \end{fake}`,
      `\\end{${name}} }`].join('\r\n');
    assert.deepEqual(located(source), [{ kind: 'unexpected-close-brace', text: '}', from: source.length - 1 }]);
  }
  const unfinished = '\\begin{quote}\n\\begin{verbatim}\nExample }';
  assert.deepEqual(located(unfinished), [{ kind: 'unclosed-environment', text: 'verbatim', from: unfinished.indexOf('verbatim'), expected: 'verbatim' }]);
  assert.deepEqual(located(String.raw`\verb! incomplete }`, 'limited'), []);
  assert.deepEqual(located(String.raw`\begin{verbatim} inline \end{verbatim}`, 'limited'), []);
});

test('holds a spaced raw literal terminator and permits whitespace in ordinary environment headers', () => {
  const literal = '\\begin{verbatim}\n\\end {verbatim} }\n\\begin{quote}';
  assert.deepEqual(located(literal, 'limited'), []);
  const ordinary = '\\begin {quote}\r\n\\end\r\n  {quote} }';
  assert.deepEqual(located(ordinary), [{ kind: 'unexpected-close-brace', text: '}', from: ordinary.length - 1 }]);
});

test('consumes complete macro replacements before recognizing any live environment token', () => {
  const source = [String.raw`\newcommand{\example}[1][{[value]}]{% } comment`, String.raw`  \begin{verbatim}#1}`,
    String.raw`\newenvironment{example2}{\begin{quote}}{\end{center}}`,
    String.raw`\NewDocumentCommand{\x}{m}{\begin{verbatim}#1}`, String.raw`\def\quoteExample#1{\end{hidden}#1}`,
    String.raw`\begin{figure}\end{figure}`, '}'].join('\n');
  assert.deepEqual(located(source), [{ kind: 'unexpected-close-brace', text: '}', from: source.length - 1 }]);
  assert.deepEqual(located(String.raw`\newcommand{\example}{\begin{verbatim}`, 'limited'), []);
  assert.deepEqual(located(String.raw`\AtBeginDocument{\begin{verbatim}}`, 'limited'), []);
  assert.deepEqual(located('\\par {\\begin{verbatim}\n{ literal body\n\\end{verbatim}\n}', 'limited'), []);
});

test('checks independent local pairs after dynamic names, conditional bodies and include boundaries', () => {
  const source = [String.raw`\newif\ifcustom`, String.raw`\ifcustom`, String.raw`  \begin{quote} }`,
    String.raw`  \ifx\ifcustom\undefined \else \end{verbatim} \fi`, String.raw`\else { \end{nobody} \fi`,
    String.raw`\begin{\dynamic}\end{chapter}`, String.raw`\begin{mixed}{\input{chapter}\end{mixed}}`,
    String.raw`\begin{figure}\end{table}`].join('\n');
  assert.deepEqual(located(source, 'limited'), [{ kind: 'mismatched-environment', text: 'table', from: source.indexOf('table'),
    expected: 'figure', actual: 'table' }]);
  const resumed = String.raw`\input{chapter}\begin{foreword}`;
  assert.deepEqual(located(resumed, 'limited'), [{ kind: 'unclosed-environment', text: 'foreword', from: resumed.indexOf('foreword'), expected: 'foreword' }]);
  assert.deepEqual(located(String.raw`\begin{quote}\include{continuation}`, 'limited'), []);
  assert.deepEqual(located(String.raw`\ifx\foo\bar \end{nobody}`, 'limited'), []);
});

test('withholds dependent findings after changed lexical rules or an incomplete dynamic name', () => {
  const source = '}\n' + String.raw`\catcode` + '`' + String.raw`\%=12 } \end{literal}`;
  assert.deepEqual(located(source, 'limited'), [{ kind: 'unexpected-close-brace', text: '}', from: 0 }]);
  const name = String.raw`\begin{draft`;
  assert.deepEqual(located(name, 'limited'), [{ kind: 'unclosed-brace', text: '{', from: name.indexOf('{') }]);
});

test('stops at document termination and treats an endinput line as part of the source', () => {
  const document = String.raw`\begin{document} body \end{document} } \end{trailing}`;
  assert.deepEqual(located(document), []);
  const file = String.raw`\endinput }` + '\n{ ignored';
  assert.deepEqual(located(file), [{ kind: 'unexpected-close-brace', text: '}', from: file.indexOf('}') }]);
  assert.deepEqual(located(String.raw`\newcommand{\x}{\endinput} }`).map(({ kind }) => kind), ['unexpected-close-brace']);
});

test('caps source, output and nesting and handles straight dense source up to the limit', () => {
  assert.deepEqual(scanLiveSourceSyntax('x'.repeat(maxLiveSourceSyntaxUnits + 1)), { status: 'too-large', issues: [] });
  assert.deepEqual(located('\\'.repeat(maxLiveSourceSyntaxUnits)), []);
  assert.deepEqual(located('{}% balanced\n'.repeat(Math.floor(maxLiveSourceSyntaxUnits / 13))), []);
  const literal = '\\begin{verbatim}\n% {}\n  \\end{verbatim}\n';
  assert.deepEqual(located(literal.repeat(Math.floor(maxLiveSourceSyntaxUnits / literal.length))), []);
  assert.deepEqual(scanLiveSourceSyntax('{'.repeat(257)), { status: 'limited', issues: [] });
  assert.deepEqual(scanLiveSourceSyntax('\\begin{a}'.repeat(257)), { status: 'limited', issues: [] });
  const positions = located('}'.repeat(maxLiveSourceSyntaxIssues + 1), 'limited');
  assert.equal(positions.length, maxLiveSourceSyntaxIssues);
  assert.deepEqual(positions.map(({ from }) => from), Array.from({ length: maxLiveSourceSyntaxIssues }, (_, index) => index));
  assert.equal(scanLiveSourceSyntax('}'.repeat(maxLiveSourceSyntaxIssues)).status, 'complete');
});

test('fancyvrb literals stay outside live diagnostics and PDF text edits across line endings', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    for (const name of ['Verbatim', 'BVerbatim', 'LVerbatim', 'SaveVerbatim', 'VerbatimOut']) {
      const arg = name === 'SaveVerbatim' ? '{sample}' : name === 'VerbatimOut' ? '{sample.txt}' : '';
      for (const star of ['', '*']) {
        const env = name + star;
        const source = ['\\begin{' + env + '}' + arg, '\\section{Hidden} }', '\\end{' + env + '}', '\\section{Shown} }'].join(newline);
        assert.deepEqual(located(source), [{ kind: 'unexpected-close-brace', text: '}', from: source.length - 1 }]);
        assert.equal(safeTextContext(sourceLines(source), 2), false, env);
        const code = literalSource(source);
        assert.equal(code.length, source.length);
        assert.equal(code.indexOf('Shown'), source.indexOf('Shown'));
        assert.equal(code.includes('Hidden'), false);
      }
    }
  }
});

test('inline literal delimiters handle stars, options and saved names without swallowing later commands', () => {
  for (const example of [
    '\\Verb|% }|', '\\Verb*[fontsize=\\small]!}!', '\\SaveVerb{part}|}|',
    '\\SaveVerb*[formatcom={\\bfseries}]{part}+}+', '\\Verb🌊}🌊', '\\verb A}A',
  ]) {
    const source = example + '\\section{Here} }';
    assert.deepEqual(located(source), [{ kind: 'unexpected-close-brace', text: '}', from: source.length - 1 }]);
    assert.equal(literalSource(source), ' '.repeat(example.length) + '\\section{Here} }');
  }
  for (const example of ['\\SaveVerb[fontfamily=tt', '\\SaveVerb{part', '\\Verb|unfinished', '\\Verb']) {
    const source = example + '\r\n\\section{Next} }';
    assert.deepEqual(located(source, 'limited'), [{ kind: 'unexpected-close-brace', text: '}', from: source.length - 1 }]);
    assert.equal(literalSource(source).indexOf('Next'), source.indexOf('Next'));
  }
  const escaped = '\\\\Verb|\\section{Here}| \\VerbatimInput{example}';
  assert.equal(literalSource(escaped), escaped);
});

test('long runs of escaped backslashes still form pairs before a lone control word', () => {
  for (const length of [40_000, 40_001]) {
    const tokens = [...sourceCommands('\\'.repeat(length) + 'section{One}')];
    assert.equal(tokens.length, Math.ceil(length / 2));
    assert.equal(tokens.at(-1).name, length % 2 ? 'section' : '\\');
  }
});

test('PDF edits remain available after printed braces, but never inside a literal environment', () => {
  const path = 'sample.tex';
  const at = line => [{ path, line, vertical: 0, horizontal: 0, score: 0 }];
  const text = 'Final prose here.';
  for (const example of ['\\begin{BVerbatim}\n' + text + '\n}\n\\end{BVerbatim}', '\\Verb|}|', '\\verb|$|']) {
    const source = example + '\n' + text;
    const editable = visualTarget({ [path]: source }, at(sourceLines(source).length), text);
    assert.equal(editable?.from, source.lastIndexOf(text));
    if (example.includes(text)) assert.equal(visualTarget({ [path]: source }, at(2), text), null);
  }
  const math = '\\Verb|%| and $x\n' + text;
  assert.equal(visualTarget({ [path]: math }, at(2), text), null);
});
