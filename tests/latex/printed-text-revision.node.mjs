import assert from 'node:assert/strict';
import test from 'node:test';
import { currentPrintedText } from '../../src/latex/printedTextRevision.js';
import { visualStyleTarget } from '../../src/latex/authoring.js';
import { indexPreviewTarget } from '../../src/latex/indexAuthoring.js';

const path = 'paper.tex';
const text = String.raw`\begin{document}
First paragraph.

\section{Temperatures}
The sample was measured
in the evening.

Next paragraph.
\end{document}`;
const project = (source, other = '') => ({ main: path, engine: 'pdflatex', files: { [path]: source, 'notes.tex': other } });
const printed = project(text);
const hit = line => [{ path, line, score: 0, horizontal: 0, vertical: 0 }];
const positions = hit(5);
const selection = visualStyleTarget(printed.files, positions, positions, 'measured');

test('a printed passage survives edits in other files and on both sides', () => {
  assert.equal(selection.text, 'measured');
  assert.equal(currentPrintedText(printed, project(text, 'new'), selection), selection);
  const updated = text.replace('First', 'Two lines\nof longer').replace('Next', 'Edited');
  for (const pick of [selection, indexPreviewTarget(printed, positions, positions, 'measured')]) {
    const next = currentPrintedText(printed, project(updated), pick);
    assert.equal(next.line, 6);
    assert.equal(updated.slice(next.from, next.to), 'measured');
    assert.equal(next.from, updated.indexOf('measured'));
  }
});

test('changing a different line of the same paragraph requires a new PDF', () => {
  for (const changed of [
    text.replace('evening', 'morning'),
    text.replace('in the evening.', 'in the evening.\nAn extra result.'),
    text.replace('The sample', 'Another sample'), text.replace('The sample', 'Extra line\nThe sample'),
    text.replace('Next paragraph.', 'The sample was measured\nin the evening.'),
    text.replace('\\section{Temperatures}', '\\begin{verbatim}'),
    text.replace('\\section{Temperatures}', '\\begin{quote}'),
    text.replace('First', '$First'), text.replace('First', '\\iffalse First'),
  ]) assert.equal(currentPrintedText(printed, project(changed), selection), null, changed);
});

test('never retarget a missing, repeated, or structurally incompatible source', () => {
  const copy = project(text.replace('First paragraph.', 'The sample was measured\nin the evening.'));
  const second = { ...selection, from: copy.files[path].lastIndexOf('measured'), to: copy.files[path].lastIndexOf('measured') + 8 };
  assert.equal(currentPrintedText(copy, printed, second), null);
  for (const edit of [{ files: {} }, { engine: 'xelatex' }, { main: 'notes.tex' }, { publicFont: 'different' }]) {
    assert.equal(currentPrintedText(printed, { ...printed, ...edit }, selection), null);
  }
  const updated = project('% more\n' + text);
  for (const kind of ['formula', 'cell']) {
    assert.equal(currentPrintedText(printed, updated, { ...selection, kind }), null);
  }
  const heading = visualStyleTarget(printed.files, hit(4), hit(4), 'Temperatures');
  assert.equal(currentPrintedText(printed, updated, heading)?.line, 5);
});

test('keeps an identical paragraph only at verified coordinates with the entire repeated span intact', () => {
  const repeated = 'Counts rose.';
  const body = ['\\begin{document}', repeated, '', repeated, '', 'A report.', '\\end{document}'].join('\n');
  const from = body.lastIndexOf(repeated);
  const target = { path, kind: 'paragraph', line: 4, from, to: from + repeated.length };
  const compiled = project(body);
  assert.equal(currentPrintedText(compiled, project(body.replace('A report.', 'Changed.')), target)?.from, from);
  for (const change of [
    body.replace(repeated, 'Counts fell.'), body.replace(repeated, ''), body.replace('A report.', repeated),
    '% a new line\n' + body, body.replace('\n\n', '\n \n'), body.slice(0, from),
  ]) assert.equal(currentPrintedText(compiled, project(change), target), null, change);
});
