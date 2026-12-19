import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatPrintedTarget, formattedReplacement, inlineTextCaret, literalReplacement, sourceTitle,
  toggleInlineStyle, visualStyleTarget, visualTarget,
} from '../src/latex/authoring.js';
import { templateProject } from '../src/latex/templates.js';

const location = (path, line) => ({ path, line, score: 0, vertical: 0, horizontal: 0 });
const pick = (files, candidate, items, index, offset) => visualTarget(files, [candidate], items[index], {
  offset, printedFlow: () => ({ items, index, offset }),
});

const patch = (source, target, insert) => source.slice(0, target.from) + insert + source.slice(target.to);

test('edits the Quick Start title in place and toggles inherited bold without removing its size or paragraph', () => {
  const path = 'main.tex', title = 'FellowEra Quick Start';
  const source = '  {\\Huge\\bfseries ' + title + '\\par} % title\n';
  const point = location(path, 1);
  const target = pick({ [path]: source }, point, [title], 0, 10);
  assert.equal(target.kind, 'heading');
  assert.equal(target.style.weight, 'bold');
  assert.equal(source.slice(target.from, target.to), title);
  assert.equal(inlineTextCaret(target.text, title, 10), 10);
  const edited = literalReplacement(target, 'FellowEra 100% & 初稿');
  assert.equal(patch(source, target, edited), '  {\\Huge\\bfseries FellowEra 100\\% \\& 初稿\\par} % title\n');
  assert.throws(() => literalReplacement(target, 'One\nTwo'), /heading/);
  const normal = formatPrintedTarget(target, toggleInlineStyle(target.style, 'weight'));
  assert.equal(normal, '{\\mdseries FellowEra Quick Start}');
  const changed = patch(source, target, normal);
  const restored = pick({ [path]: changed }, point, [title], 0, 5);
  assert.equal(restored.style.weight, 'normal');
  assert.equal(changed.slice(restored.from, restored.to), normal);
  assert.equal(patch(changed, restored, formatPrintedTarget(restored, toggleInlineStyle(restored.style, 'weight'))), source);
});

test('edits text and formats just the selection, including selections inside a resized title', () => {
  const path = 'main.tex', source = '{\\Huge\\bfseries Original\\par}';
  const point = [location(path, 1)];
  const target = visualTarget({ [path]: source }, point, 'Original');
  const text = 'New draft & results';
  const resized = formattedReplacement(target, text, { ...target.style, size: '18' }, 4, 4);
  assert.equal(resized, '{\\fontsize{18pt}{21.6pt}\\selectfont New draft \\& results}');
  const next = patch(source, target, resized);
  const part = visualStyleTarget({ [path]: next }, point, point, 'draft');
  assert.equal(part.style.weight, 'bold');
  assert.equal(part.style.size, '18');
  assert.equal(next.slice(part.from, part.to), 'draft');
  const italic = toggleInlineStyle(part.style, 'shape');
  const nested = patch(next, part, formattedReplacement(part, 'paper', italic));
  assert.equal(nested, next.replace('draft', '\\textit{paper}'));
  const inner = visualTarget({ [path]: nested }, point, 'paper');
  assert.equal(inner.style.shape, 'italic');
  assert.equal(inner.style.size, '18');
  assert.equal(literalReplacement(inner, 'paper #2'), '\\textit{paper \\#2}');
  const partial = formattedReplacement(target, text, toggleInlineStyle(target.style, 'shape'), 4, 9);
  assert.equal(partial, 'New \\textit{draft} \\& results');
  assert.equal(sourceTitle(partial), text);
  assert.throws(() => formattedReplacement(target, 'a😄b', italic, 1, 2), RangeError);
});

test('keeps generated numbering, short titles, labels and author metadata outside the edit', () => {
  const path = 'main.tex';
  const point = [location(path, 1)];
  const source = '\\section[Short]{Start a new project}\\label{sec:start}';
  const target = pick({ [path]: source }, point[0], ['1.2 Start a new project'], 0, 9);
  assert.equal(target.headingType, 'section');
  assert.equal(target.caret, 5);
  assert.equal(target.text, 'Start a new project');
  assert.equal(patch(source, target, literalReplacement(target, 'Draft')), '\\section[Short]{Draft}\\label{sec:start}');
  const section = visualStyleTarget({ [path]: source }, point, point, '1 Start a new project');
  assert.equal(formatPrintedTarget(section, toggleInlineStyle(section.style, 'weight')), '{\\mdseries Start a new project}');
  assert.equal(visualStyleTarget({ [path]: source }, point, point, '1 project'), null);
  assert.equal(visualStyleTarget({ [path]: source }, point, point, '1'), null);
  const year = visualTarget({ [path]: '\\section{2026 Results}' }, point, '2026 Results');
  assert.equal(year.text, '2026 Results');
});

test('resolves a local title from the maketitle SyncTeX line and rejects ambiguous or generated content', () => {
  const path = 'main.tex';
  const source = '\\documentclass{article}\n\\title{My report}\n\\author{A. Writer}\n\\begin{document}\n\\maketitle\n\\end{document}';
  const points = [location(path, 5)];
  const target = visualTarget({ [path]: source }, points, 'My report');
  assert.equal(target.line, 2);
  assert.equal(patch(source, target, literalReplacement(target, 'New report')), source.replace('My report', 'New report'));
  const author = visualStyleTarget({ [path]: source }, points, points, 'A. Writer');
  assert.equal(author.line, 3);
  assert.equal(formatPrintedTarget(author, toggleInlineStyle(author.style, 'weight')), '\\textbf{A. Writer}');
  const map = (edited) => visualTarget({ [path]: edited }, points, 'My report');
  assert.equal(map(source.replace('A. Writer', 'My report')), null);
  assert.equal(map(source.replace('\\author', '\\title')), null);
  assert.equal(map(source.replace('My report', '\\custom{My report}')), null);
  assert.equal(map(source.replace('My report', '$My report$')), null);
  assert.equal(map(source.replace('\\title', '%\\title')), null);
});

test('partial styling in a multiline cell keeps one shortstack with correctly escaped text', () => {
  const result = formattedReplacement({ kind: 'cell' }, 'A & B\nC D', { weight: 'bold' }, 4, 7);
  assert.equal(result, '\\shortstack[l]{A \\& \\textbf{B}\\\\\\textbf{C} D}');
});

test('preserves font declarations in the Chinese article and line breaks in the résumé header', () => {
  const path = 'main.tex';
  for (const [id, text, pattern] of [['zh', '研究方法', /\\maketitle/], ['resume', 'Your Name', /Your Name/]]) {
    const { files } = templateProject(id, text);
    const line = files[path].split('\n').findIndex(row => pattern.test(row)) + 1;
    const target = visualTarget(files, [location(path, line)], text);
    assert.equal(target.kind, 'heading');
    assert.equal(target.style.weight, 'bold');
    assert.equal(target.style.family, id === 'zh' ? 'sans' : '');
    const replacement = formattedReplacement(target, 'Draft', toggleInlineStyle(target.style, 'weight'));
    assert.equal(patch(files[path], target, replacement), files[path].replace(text, '{\\mdseries Draft}'));
  }
});

test('edits the wrapped literal before a printed citation in the Research article template', () => {
  const path = 'sections/introduction.tex';
  const { files } = templateProject('paper');
  const items = ['1', 'Introduction', 'Describe the problem and the gap addressed by this study. For an example', 'citation, see [1].', '2', 'Methods'];
  const target = pick(files, location(path, 2), items, 3, 4);
  assert.equal(target.text, 'Describe the problem and the gap addressed by this study. For an example citation, see');
  assert.equal(target.caret, target.text.indexOf('citation') + 4);
  assert.equal(files[path].slice(target.to), ' \\cite{example}.\n');
  const next = files[path].slice(0, target.from) + literalReplacement(target, 'Define the new scope & see') + files[path].slice(target.to);
  assert.equal(next, '\\section{Introduction}\nDefine the new scope \\& see \\cite{example}.\n');
  assert.equal(pick(files, location(path, 2), items, 3, items[3].indexOf('1')), null);
  assert.equal(pick(files, location(path, 2), items.slice(3), 0, 4), null);
  assert.equal(pick(files, location(path, 2), [...items, ...items], 3, 4), null);
  assert.equal(pick(files, location(path, 2), items, 3, null), null);
});

test('keeps printed references and formatting arguments read-only while editing Chinese prose', () => {
  const path = 'main.tex';
  const line = '依据第\\ref{sec:record}节，并保留\\emph{原始记录}以便复核。';
  const files = { [path]: '\\begin{document}\n' + line + '% note\n\\end{document}' };
  const candidate = location(path, 2);
  const items = ['依据第1节，并保留', '原始记录', '以便复核。'];
  const target = pick(files, candidate, items, 0, 7);
  assert.equal(target.text, '节，并保留');
  assert.equal(files[path].slice(target.from, target.to), '节，并保留');
  assert.equal(files[path].slice(target.to), '\\emph{原始记录}以便复核。% note\n\\end{document}');
  assert.equal(pick(files, candidate, items, 0, 1).text, '依据第');
  assert.equal(pick(files, candidate, items, 1, 2), null);
  assert.equal(pick(files, candidate, items, 2, 2).text, '以便复核。');

  const changed = (before, after) => ({ [path]: files[path].replace(before, after) });
  assert.equal(pick(changed('\\emph', '\\custom'), candidate, items, 0, 7), null);
  assert.equal(pick(changed('\\emph{原始记录}', '\\emph{\\textit{原始记录}}'), candidate, items, 0, 7), null);
  assert.equal(pick(changed('\\begin{document}', '\\begin{document}\\iftrue'), candidate, items, 0, 7), null);
  assert.equal(pick(changed('\\ref{sec:record}', '\\ref[unknown]{sec:record}'), candidate, items, 0, 7), null);
  assert.equal(pick(files, candidate, ['依据第A节，并保留', ...items.slice(1)], 0, 7), null);
});

test('a clipped Latin word stays whole and ambiguous duplicate literals stay read-only', () => {
  const path = 'main.tex';
  const source = 'Groundwater recharge depends on the timing of intense rainfall.';
  const candidate = location(path, 1);
  const visible = 'ing of intense rainfall.';
  const target = pick({ [path]: source }, candidate, [visible], 0, 7);
  assert.equal(target.text, 'timing of intense rainfall.');
  assert.equal(target.caret, 10);
  assert.equal(source.slice(target.from, target.to), target.text);
  assert.equal(pick({ [path]: source + ' ' + source }, candidate, [visible], 0, 7), null);
  assert.equal(visualTarget({ [path]: source }, [candidate], visible).text, visible);
});

function clickProse(body, items, word, line = 3, index = 0) {
  const path = 'paper.tex';
  const source = '\\documentclass{article}\n\\begin{document}\n' + body + '\n\\end{document}';
  const offset = items[index].indexOf(word);
  assert.ok(offset !== -1, 'fixture must contain ' + word);
  const target = pick({ [path]: source }, location(path, line), items, index, offset + 1);
  return { source, target };
}

test('edits ordinary words on both sides of protected TeX while preserving commands and punctuation verbatim', () => {
  for (const [sourceAtom, printedAtom] of [
    ['$\\bar{x}=42.5$', 'x̄ = 42.5'], ['\\(x_i^2\\leq 4\\)', 'xi2 ≤ 4'], ['$\\alpha+\\beta$', 'α + β'],
    ['Table~\\ref{tab:counts}', 'Table 1'], ['Table \\ref{tab:counts}', 'Table 1'],
    ['\\eqref{eq:mean}', '(1.2)'], ['\\cite{swifts,mill}', '[1, 2]'],
    ['pages 1--10', 'pages 1–10'], ['---', '—'], ["\x60\x60warm evening''", '“warm evening”'],
    ['12\\%', '12%'], ['e.g.\\ swifts', 'e.g. swifts'], ['\\emph{much}', 'much'],
    ['\\footnote{From the \\emph{mill}.}', '1'], ['\\LaTeX{}', 'LaTeX'], ['\\TeX{}', 'TeX'],
    ['\\ldots{}', '…'], ['bird\\,counts', 'bird counts'],
  ]) {
    const body = 'Before ' + sourceAtom + ' after rain. % notes';
    const items = ['Before ' + printedAtom + ' after rain.'];
    for (const word of ['Before', 'after']) {
      const { source, target } = clickProse(body, items, word);
      assert.ok(target, body + ' ' + word);
      assert.equal(target.caret ?? inlineTextCaret(target.text, items[0], items[0].indexOf(word) + 1), target.text.indexOf(word) + 1);
      assert.equal(patch(source, target, literalReplacement(target, target.text.replace(word, 'Updated'))),
        source.replace(word, 'Updated'), body);
    }
  }
});

test('recovers a single source line when PDF items join lines and split formulas', () => {
  const body = 'Counts peaked in May with $\\bar{x}=42.5$ birds.\n  Rain continued for six nights. % notes';
  const items = ['Counts peaked in May with ¯', 'x', '= 42', '.', '5 birds. Rain continued', 'for six nights.'];
  for (const line of [3, 4, 5]) {
    const { source, target } = clickProse(body, items, 'continued', line, 4);
    assert.equal(target.line, 4);
    assert.equal(target.caret, 'Rain c'.length);
    assert.equal(target.text, 'Rain continued for six nights.');
    assert.equal(patch(source, target, literalReplacement(target, 'Clear skies.')), source.replace(target.text, 'Clear skies.'));
    assert.equal(clickProse(body, items, 'peaked', line).target.text, 'Counts peaked in May with');
    assert.equal(clickProse(body, items, '42', line, 2).target, null);
  }
  const wrapped = 'The light faded\nas night fell at the old mill.';
  const joined = ['The light faded as night fell', 'at the old mill.'];
  assert.equal(clickProse(wrapped, joined, 'night').target.text, 'as night fell at the old mill.');
  for (const separator of ['\n\n', '\n\\par\n', '\n\\section{Elsewhere}\n']) {
    assert.equal(clickProse(wrapped.replace('\n', separator), joined, 'night').target, null);
  }
  assert.equal(clickProse('雨燕飞回。\n数量为~\\ref{sec:number}。', ['雨燕飞回。数量为 2。'], '数量').target.text, '数量为');
});

test('does not guess protected content or choose between duplicate source or printed passages', () => {
  for (const malformed of ['$x=2$', '$x=1', '$$x=1$$', '$\\custom{x}=1$', '\\formula{x=1}', '\\(x=1', '\\ref{sec:num}']) {
    assert.equal(clickProse('Check ' + malformed + ' here.', ['Check x = 1 here.'], 'Check').target, null, malformed);
  }
  const body = 'Counts were $45$ here.';
  assert.equal(clickProse(body, ['Counts were 45 here.'], '45').target, null);
  assert.equal(clickProse(body, ['Counts were 45 here.', 'Counts were 45 here.'], 'Counts').target, null);
  const first = location('paper.tex', 3), second = location('paper.tex', 5);
  const files = { 'paper.tex': '\\documentclass{article}\n\\begin{document}\nCounts rose.\n\nCounts rose.\n\\end{document}' };
  const printedFlow = () => ({ items: ['Counts rose.'], index: 0, offset: 8 });
  for (const hits of [[first, second], [second, first], [...Array(10).fill(first), second]]) {
    assert.equal(visualTarget(files, hits, 'Counts rose.', { offset: 8, printedFlow }), null);
  }
});

test('edits the SyncTeX line when the same standalone paragraph occurs twice', () => {
  for (const line of [3, 5]) {
    const { source, target } = clickProse('Counts rose.\n\nCounts rose.', ['Counts rose.'], 'rose', line);
    assert.equal(target.line, line);
    const expected = source.split('\n');
    expected[line - 1] = 'Counts fell.';
    assert.equal(patch(source, target, 'Counts fell.'), expected.join('\n'));
  }
});

test('keeps heading numbering, title styling, equations and citation arguments outside the edited phrase', () => {
  const body = '\\section[Short]{Finding $n=2$ birds in May}\\label{sec:counts}';
  const { source, target } = clickProse(body, ['2.3 Finding n = 2 birds in May'], 'birds');
  assert.equal(target.kind, 'heading');
  assert.equal(target.headingType, 'section');
  assert.equal(target.style.weight, 'bold');
  assert.equal(target.text, 'birds in May');
  assert.equal(patch(source, target, literalReplacement(target, 'nests')), source.replace('birds in May', 'nests'));
  const title = '\\title{A study of $x$ in May}\n\\maketitle';
  assert.equal(clickProse(title, ['A study of x in May'], 'study', 4).target.line, 3);
});

test('keeps authored hyphens and ignores a TeX line-break hyphen only at a PDF item boundary', () => {
  const items = ['The groundwa-', 'ter flow was steady at 4.'];
  for (const word of ['groundwater', 'groundwa-ter']) {
    const body = 'The ' + word + ' flow was steady at $4$.';
    const result = clickProse(body, items, 'ter', 3, 1);
    assert.equal(result.target.caret, body.indexOf('ter') + 1);
    assert.equal(result.target.text, 'The ' + word + ' flow was steady at');
  }
  assert.equal(clickProse('The groundwater flow was steady at $4$.', [items.join('')], 'flow').target, null);
});

test('keeps selection tools available when the first word or entire line was just styled', () => {
  const path = 'paper.tex';
  const point = [location(path, 3)];
  const target = (body, word) => visualStyleTarget({
    [path]: '\\documentclass{article}\n\\begin{document}\n' + body + '\n\n\\end{document}',
  }, point, point, word);
  for (const [command, key, style] of [['textbf', 'weight', 'bold'], ['textit', 'shape', 'italic']]) {
    const wrapped = '\\' + command + '{Measure the notebook}';
    const selected = target(wrapped, 'Measure the notebook');
    assert.equal(selected.style[key], style);
    assert.equal(selected.to - selected.from, wrapped.length);
    assert.equal(target('\\' + command + '{Measure} the notebook', 'notebook').style[key], '');
    assert.equal(target('\\' + command + '{Measure} the notebook', 'Measure').style[key], style);
  }
  assert.equal(target('\\textbf{Measure the notebook', 'Measure'), null);
  assert.equal(target('\\textbfCustom{Measure}', 'Measure'), null);
});

test('supports another edit after formatting a word next to a formula or TeX logo', () => {
  const body = 'Write \\textbf{another} report in \\LaTeX{} on $\\Delta t$.';
  const legacy = body.replace('\\textbf{another}', '{\\bfseries another}');
  const items = ['Write ', 'another', ' report in LATEX on Δt.'];
  const { source, target } = clickProse(body, items, 'another', 3, 1);
  assert.equal(target.style.weight, 'bold');
  assert.equal(patch(source, target, literalReplacement(target, 'this')), source.replace('another', 'this'));
  const { target: after } = clickProse(body, items, 'report', 3, 2);
  const old = clickProse(legacy, items, 'another', 3, 1);
  assert.equal(old.target.style.weight, 'bold');
  assert.equal(patch(old.source, old.target, literalReplacement(old.target, 'this')),
    source.replace('another', 'this'));
  assert.equal(after.text, 'report in');
  assert.equal(after.caret, 1);
  assert.equal(pick({ 'paper.tex': source }, location('paper.tex', 3), items, 2, 1).caret, 0);
});
