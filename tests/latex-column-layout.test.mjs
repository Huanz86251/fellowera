import test from 'node:test';
import assert from 'node:assert/strict';
import { webLocales } from '../src/app/web-locales.js';
import { columnLayoutCopy } from '../src/latex/columnLayoutCopy.js';
import {
  columnBlockProblem, columnFitPlan, columnLayoutAnchors, columnLayoutSource, generatedColumnLayout, splitColumnText,
} from '../src/latex/columnLayout.js';

const text = (value) => ({ mode: 'text', value });
const source = (value) => ({ mode: 'source', value });
const project = (preamble) => ({ main: 'main.tex', files: { 'main.tex': preamble + '\n\\begin{document}\n\\end{document}' } });
const layout = (block) => ({ blocks: [text('Left'), block], spacing: 'standard', widths: 'equal' });

test('checks floats inside nested layout code before serialising any row', () => {
  for (const name of ['figure', 'table', 'figure*', 'table*', 'sidewaysfigure', 'sidewaystable*', 'algorithm', 'listing']) {
    const block = source('\\begin{center}\n{\\begin % layout\n{' + name + '}[ht]X\\end{' + name + '}}\n\\end{center}');
    assert.equal(columnBlockProblem(block), name);
    assert.throws(() => columnLayoutSource({ ...layout(block), blocks: [text('A'), text('B'), text('C'), block] }), /outside/);
  }
  for (const name of ['marginpar', 'documentclass', 'usepackage', 'includeonly']) {
    assert.equal(columnBlockProblem(source('\\' + name + '{example}')), '\\' + name);
  }
  assert.equal(columnBlockProblem(source('\\begin{document}X\\end{document}')), 'document');
  assert.equal(columnBlockProblem(source('% End Strata content block')), '% End Strata content block');
  assert.equal(columnBlockProblem(text('\\begin{figure}')), null);
});

test('keeps literal examples, definitions, valid non-floating figures and ordinary tables intact', () => {
  const figure = '\\begin{figure}X\\end{figure}';
  for (const raw of [
    '% ' + figure, '\\verb|' + figure + '|', '\\verb*+' + figure + '+', '\\\\begin{figure}',
    '\\begin{verbatim}\n' + figure + '\n\\end{verbatim}', '\\begin{lstlisting}\n' + figure + '\n\\end{lstlisting}',
    '\\newcommand{\\example}{' + figure + '}', '\\def\\example{' + figure + '}', '\\iffalse ' + figure + '\\fi',
    '\\begin{tabular}{cc}a&b\\end{tabular}', '\\begin{longtable}{l}a\\end{longtable}',
    '\\includegraphics[width=\\linewidth]{photo.png}', '\\begin{algorithmic}X\\end{algorithmic}',
  ]) {
    assert.equal(columnBlockProblem(source(raw)), null, raw);
    assert.ok(columnLayoutSource(layout(source(raw))).includes(raw));
  }
  assert.equal(columnBlockProblem(source(figure), project('\\documentclass[aspectratio=169]{beamer}')), null);
  const here = source('\\begin{figure}% pinned\n[H]X\\end{figure}');
  assert.equal(columnBlockProblem(here, project('\\documentclass{article}\n\\usepackage{graphicx,float}')), null);
  assert.equal(columnBlockProblem(here, project('\\documentclass{article}\n% \\usepackage{float}')), 'figure');
  assert.equal(columnBlockProblem(source(figure), project('\\documentclass{article}\n\\usepackage{float}')), 'figure');
});

test('reopens a broken saved block for repair but never auto-fits it', () => {
  const bad = '\\begin{figure}[h]X\\end{figure}';
  const path = 'main.tex';
  const files = { [path]: columnLayoutSource(layout(text('Right'))).replace('Right', bad) };
  const anchor = { path, line: 1, block: 1, key: 'main.tex:1' };
  const opened = generatedColumnLayout(files, anchor);
  assert.equal(opened.blocks[1].value, bad);
  assert.throws(() => columnLayoutSource(opened), /figure/);
  const issue = { type: 'width', box: { anchor } };
  assert.equal(columnFitPlan({ main: path, files }, [issue], issue), null);
});

test('reads older layout markers without changing author text, offsets or PDF anchors', () => {
  const path = 'main.tex';
  const blocks = [text('Strata survey'), text('Data'), text('West'), text('East')];
  const current = columnLayoutSource({ ...layout(blocks[1]), blocks });
  assert.ok(current.startsWith('% FellowEra content layout\n'));
  const old = current.replaceAll('FellowEra', 'Strata').replaceAll('\n', '\r\n');
  const files = { [path]: 'Introduction.\r\n' + old + '\r\nResult.' };
  const record = generatedColumnLayout(files, { path, line: 2 });
  assert.equal(files[path].slice(record.from, record.to), old);
  assert.equal(columnLayoutSource(record), current);
  assert.equal(columnLayoutAnchors(files).size, 4);
  assert.equal(generatedColumnLayout({ [path]: old.replace('% End Strata content layout', '% End FellowEra content layout') },
    { path, line: 1 }), null);
});

test('splitting at the cursor preserves both columns and never overwrites a hidden draft', () => {
  const blocks = [text('Left'), text('段落🎵\nSecond paragraph')];
  const result = splitColumnText(blocks, 1, 4);
  assert.equal(result[0], blocks[0]);
  assert.equal(result[1].value, '段落🎵');
  assert.equal(result[2].value, '');
  assert.equal(result[3].value, '\nSecond paragraph');
  assert.equal(result[1].value + result[3].value, blocks[1].value);
  assert.equal(blocks.length, 2);
  for (const offset of [-1, 0, 3, 50]) assert.equal(splitColumnText(blocks, 1, offset), null);
  assert.equal(splitColumnText(result, 1, 1), null);
  assert.equal(splitColumnText(result, 3, 5), null);
  assert.equal(splitColumnText([source('\\emph{Title}'), text('')], 0, 5), null);
});

test('all site locales have layout guidance, a split action and a repair example', () => {
  const en = columnLayoutCopy('en');
  for (const { id, tag } of webLocales) {
    const copy = columnLayoutCopy(tag);
    assert.match(copy.outside, /\\includegraphics.*tabular/);
    assert.match(copy.height, /multicol/);
    for (const key of Object.keys(en)) {
      assert.ok(copy[key]?.length, [id, key].join(' '));
      if (id !== 'en') assert.notEqual(copy[key], en[key], [id, key].join(' '));
    }
  }
});

test('reopening and resizing plain text columns preserves repeated spaces and paragraph breaks', () => {
  const blocks = [text('Left with   spaces'), text('Second paragraph   with three spaces.\n\nCount  42.')];
  const raw = columnLayoutSource({ ...layout(blocks[1]), blocks });
  const reopen = value => generatedColumnLayout({ 'main.tex': value }, { path: 'main.tex', line: 1 });
  const opened = reopen(raw);
  assert.equal(columnLayoutSource(opened), raw);
  const resized = reopen(columnLayoutSource({ ...opened, widths: 'left' }));
  assert.equal(resized.widths, 'left');
  for (const result of [opened, resized]) assert.deepEqual(result.blocks.map(b => b.value), blocks.map(b => b.value));
});
