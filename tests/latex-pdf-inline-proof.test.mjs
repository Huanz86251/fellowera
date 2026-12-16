import assert from 'node:assert/strict';
import { test } from 'node:test';
import { literalReplacement, visualTarget } from '../src/latex/authoring.js';
import { templateProject } from '../src/latex/templates.js';

const location = (path, line) => ({ path, line, score: 0, vertical: 0, horizontal: 0 });
const pick = (files, candidate, items, index, offset) => visualTarget(files, [candidate], items[index], {
  offset, printedFlow: () => ({ items, index, offset }),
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
