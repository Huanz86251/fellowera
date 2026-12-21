import assert from 'node:assert/strict';
import test from 'node:test';
import { compileFailureLabel } from '../../src/latex/compileFailureLabel.js';
import { compileDiagnosticTranslator } from '../../src/latex/diagnosticPresentation.js';
import { filterDiagnostics } from '../../src/latex/diagnosticRepairs.js';
import { compileDiagnosticSourceNotes, compileHintText } from '../../src/latex/diagnosticText.js';
import { compileLogRange, compileTranscript, diagnostics } from '../../src/latex/diagnostics.js';

const first = 'report/chapters/part.tex';
const second = 'report/appendices/part.tex';
const source = ['\\section{Observation}', '\\ref{sec:missing}', 'Observed $x$ with (\\pvalue{0.01}).', ''].join('\n');
const project = {
  main: 'report/paper.tex',
  engine: 'pdflatex',
  files: {
    'report/paper.tex': '\\input{chapters/part}\n\\input{appendices/part}\n',
    [first]: source,
    [second]: source,
    'report/decoy/part.tex': source,
  },
};

const message = 'Undefined control sequence.';
// The following three rows came from real pdfTeX for both files.
const errorBlock = path => [
  path + ':3: ' + message,
  'l.3 Observed $x$ with (\\pvalue',
  '                              {0.01}).',
];
const firstBlock = errorBlock('./chapters/part.tex');
const secondBlock = errorBlock('./appendices/part.tex');

function errors(log, input = project, nativeErrors) {
  return diagnostics({ success: false, log, nativeErrors }, input).filter(issue => issue.severity === 'error');
}

test('locates identical commands and source lines in separate same-name files in the retained log', () => {
  for (const newline of ['\n', '\r\n']) {
    const retained = ['Test input µ and 🧪.', ...firstBlock, 'Between reports', ...secondBlock, ''].join(newline);
    const issues = errors(retained);
    assert.deepEqual(issues.map(({ path, line, commandLocation }) => [path, line, commandLocation.command]), [
      [first, 3, '\\pvalue'], [second, 3, '\\pvalue'],
    ]);
    const actual = issues.map(issue => compileLogRange(retained, issue, project));
    assert.deepEqual(actual.map(({ line }) => line), [2, 6]);
    for (const [index, expected] of [firstBlock, secondBlock].entries()) {
      const text = expected.join(newline);
      const { from, to } = actual[index];
      assert.equal(from, retained.indexOf(text));
      assert.equal(retained.slice(from, to), text);
    }
  }
});

test('searches visible diagnostic guidance and commands alongside native messages and file filters', () => {
  const translate = (_zh, en) => en;
  const arabic = compileDiagnosticTranslator('ar', translate);
  const guidance = compileHintText('command', arabic).guidance;
  const rows = errors([...firstBlock, '', ...secondBlock].join('\n')).map((issue) => ({
    message: issue.message,
    locations: [{ path: issue.path, line: issue.line }],
    searchText: [...compileDiagnosticSourceNotes(issue, translate), guidance].join(' '),
  }));
  const timeout = {
    message: 'The compiler download stopped receiving data. Check the connection and retry Compile.',
    searchText: compileFailureLabel({ code: 'download-stalled' }, 'ar'),
  };
  const all = [...rows, timeout];

  assert.equal(rows.length, 2);
  assert.deepEqual(filterDiagnostics(all, '\\pvalue', second), [rows[1]]);
  assert.deepEqual(filterDiagnostics(all, guidance, ''), rows);
  assert.deepEqual(filterDiagnostics(all, message, ''), rows);
  assert.deepEqual(filterDiagnostics(all, first + ':3', ''), [rows[0]]);
  assert.deepEqual(filterDiagnostics(all, timeout.searchText, ''), [timeout]);
  assert.deepEqual(filterDiagnostics(all, 'compiler download', ''), [timeout]);
});

test('keeps a verified raw location for a different native error without an excerpt', () => {
  const heading = './chapters/part.tex:3: Missing $ inserted.';
  const log = ['Before the error', heading, '<inserted text>', '                $', 'l.3 Observed text', ''].join('\r\n');
  const [issue] = errors(log);
  assert.equal(issue.compileExcerpt, undefined);
  const range = compileLogRange(log, issue, project);
  assert.equal(range.line, 2);
  assert.equal(log.slice(range.from, range.to), heading);
});

test('declines unrelated text, runtime basenames, a missing projected block and a truncated excerpt', () => {
  const [issue] = errors(firstBlock.join('\n'));
  const unrelated = [
    'Note for authors. Undefined control sequence.',
    './part.tex:3: ' + message,
    '/outside/chapters/part.tex:3: ' + message,
    ...secondBlock,
  ].join('\n');
  assert.equal(compileLogRange(unrelated, issue, project), null);
  const rawPrefix = firstBlock.slice(0, 2).join('\n') + '\n';
  assert.equal(compileLogRange(rawPrefix, issue, project), null);
  const { log, logTruncated } = compileTranscript(firstBlock.join('\n') + '\n' + 'A retained line of native progress.\n'.repeat(18_000));
  assert.equal(logTruncated, true);
  assert.equal(compileLogRange(log, issue, project), null);
  assert.equal(compileLogRange(firstBlock.join('\n'), issue, { ...project, files: { ...project.files, [first]: '% changed\n' + source } }), null);
});

test('declines identical repeats of an owned block', () => {
  const raw = [...firstBlock, '', ...firstBlock, ''].join('\n');
  const [issue] = errors(raw);
  assert.equal(compileLogRange(raw, issue, project), null);
});

test('uses an exact callback excerpt for XeLaTeX and declines repeated unowned blocks', () => {
  const input = { ...project, engine: 'xelatex' };
  const block = ['! ' + message, ...firstBlock.slice(1)];
  const callback = ['./chapters/part.tex:3: ' + message];
  const raw = ['Before the error', ...block, ''].join('\n');
  const [issue] = errors(raw, input, callback);
  assert.equal(issue.path, first);
  assert.equal(issue.compileExcerpt, block.join('\n'));
  const range = compileLogRange(raw, issue, input);
  assert.equal(range.line, 2);
  assert.equal(raw.slice(range.from, range.to), issue.compileExcerpt);
  assert.equal(compileLogRange([...block, '', ...block].join('\n'), issue, input), null);
});

test('a compact transcript keeps adjacent file errors out of wrapped LaTeX warnings', () => {
  const reference = "LaTeX Warning: Reference `sec:missing' on page 1 undefined on input line 2.";
  const warning = 'Package example Warning: An unusually long heading will not fit the running header.';
  const wrapped = "Package natbib Warning: Citation `missing-key' on page 1 undefined on input line 2.";
  for (const entry of [reference, warning, wrapped]) {
    const rows = entry === wrapped ? [entry.slice(0, 79), entry.slice(79)] : [entry];
    const log = [...rows, ...firstBlock].join('\r\n');
    const issues = diagnostics({ success: false, log }, project);
    const notice = issues.find(item => item.severity === 'warning');
    assert.equal(notice.message, entry);
    assert.equal(notice.line, entry === warning ? undefined : 2);
    const error = issues.find(item => item.severity === 'error');
    assert.equal(error.path, first);
    assert.equal(error.line, 3);
    assert.equal(compileLogRange(log, error, project).line, rows.length + 1);
  }
});
