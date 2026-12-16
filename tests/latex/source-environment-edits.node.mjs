import assert from 'node:assert/strict';
import test from 'node:test';
import { environmentPairInsertion, environmentRenamePatch } from '../../src/latex/sourceEnvironmentEdits.js';

function atHeader(source, header) {
  const start = source.indexOf(header);
  assert.notEqual(start, -1, header);
  return start + header.length;
}

function pair(source, header) {
  return environmentPairInsertion(source, atHeader(source, header));
}

function rename(source, opening, insert) {
  const from = source.indexOf('\\begin{' + opening + '}') + '\\begin{'.length;
  assert.ok(from >= '\\begin{'.length, opening);
  return environmentRenamePatch(source, { from, to: from + opening.length, insert });
}

test('plans one Enter with an exact caret and closer at the original indentation', () => {
  const source = '  \\begin{itemize}';
  assert.deepEqual(environmentPairInsertion(source, source.length), {
    from: source.length, insert: '\n    \n  \\end{itemize}', anchor: source.length + 5,
  });
});

test('retains literal optional and mandatory header arguments and original CRLF', () => {
  for (const [header, name] of [
    ['  \\begin{table}[h]', 'table'], ['  \\begin{tabular}{l}', 'tabular'],
    ['  \\begin{tabular}[t]{@{}l@{}} % Layout set by the author', 'tabular'],
  ]) {
    const source = '\\begin{document}\r\n' + header + '\r\n\\end{document}\r\n';
    const from = atHeader(source, header);
    assert.deepEqual(pair(source, header), {
      from, insert: '\r\n    \r\n  \\end{' + name + '}', anchor: from + 6,
    });
    assert.equal(source.slice(from, from + 2), '\r\n');
  }
});

test('leaves completed same-level closers alone and pairs after a different sibling has closed', () => {
  const source = ['\\begin{itemize}', '\\item One', '\\end{itemize}', '  \\begin{itemize}'].join('\n');
  assert.equal(pair(source, '\\begin{itemize}'), null);
  assert.equal(pair(source, '  \\begin{itemize}').insert, '\n    \n  \\end{itemize}');
  const complete = ['\\begin{quote}', '  \\begin{quote}', 'Nested body.', '  \\end{quote}', '\\end{quote}'].join('\n');
  assert.equal(pair(complete, '  \\begin{quote}'), null);
});

test('does not borrow the only closing name from an outer same-name environment', () => {
  const source = ['\\begin{quote}', '  \\begin{quote}', 'Outer body.', '\\end{quote}'].join('\n');
  assert.equal(pair(source, '  \\begin{quote}').insert, '\n    \n  \\end{quote}');
  const deeper = ['\\begin{quote}', '  \\begin{quote}', '    \\begin{quote}', 'Enclosing body.',
    '  \\end{quote}', '\\end{quote}'].join('\n');
  assert.equal(pair(deeper, '    \\begin{quote}').insert, '\n      \n    \\end{quote}');
});

test('accepts an expected outer closer while refusing unresolved or crossing frames', () => {
  const known = ['\\begin{document}', '  \\begin{quote}', '\\end{document}'].join('\n');
  assert.equal(pair(known, '  \\begin{quote}').insert, '\n    \n  \\end{quote}');
  for (const lines of [
    ['\\begin{document}', '  \\begin{quote}'],
    ['\\begin{document}', '  \\begin{quote}', '\\end{itemize}', '\\end{document}'],
    ['\\begin{document}', '  \\begin{quote}', '\\end{document}', '\\end{quote}'],
    ['\\ifcustom', '  \\begin{quote}', '\\fi'],
    ['\\begingroup', '  \\begin{quote}', '\\endgroup'],
  ]) assert.equal(pair(lines.join('\n'), '  \\begin{quote}'), null, lines.join(' · '));
});

test('pairs a true literal fence while preserving apparent commands inside its body', () => {
  const openFence = ['\\begin{document}', '  \\begin{verbatim}', '\\end{document}'].join('\n');
  assert.equal(pair(openFence, '  \\begin{verbatim}').insert, '\n    \n  \\end{verbatim}');
  const complete = ['\\begin{verbatim}', '  \\begin{quote}', '\\end{verbatim}'].join('\n');
  assert.equal(pair(complete, '\\begin{verbatim}'), null);
  assert.equal(pair(complete, '  \\begin{quote}'), null);
  assert.equal(pair(openFence + '\n\\end{verbatim}', '  \\begin{verbatim}'), null);
});

test('declines comments, inline literals, incomplete headers and macro bodies', () => {
  for (const source of [
    '% \\begin{quote}', String.raw`\\begin{quote}`, '\\verb|\\begin{quote}|', '\\begin{\\computed}',
    '\\begin{quote', '\\begin{table}[h', '\\begin{table}{l', '\\begin{table}[h] ordinary suffix',
    '\\newcommand{\\sample}{\n  \\begin{quote}',
  ]) assert.equal(environmentPairInsertion(source, source.length), null, source);
  const declaration = '\\newcommand{\\sample}{\n  \\begin{quote}\n  \\end{quote}\n}';
  assert.equal(pair(declaration, '  \\begin{quote}'), null);
  const beforeHeader = '\\newcommand{\\sample}{\\end{quote}}\n  \\begin{quote}';
  assert.equal(environmentPairInsertion(beforeHeader, beforeHeader.length).insert, '\n    \n  \\end{quote}');
});

test('renames only the exact closer among repeated or nested environments', () => {
  const source = [
    '% 🌊 heading', '\\begin{quote}', '  \\begin{quote}[h]', 'Text.', '  \\end{quote}',
    '\\end{quote}', '\\begin{quote}', 'Another block.', '\\end{quote}',
  ].join('\r\n');
  const outer = rename(source, 'quote', 'quotation');
  const expectedOuterFrom = source.indexOf('\r\n\\end{quote}') + '\r\n\\end{'.length;
  assert.deepEqual(outer, { from: expectedOuterFrom, to: expectedOuterFrom + 5, insert: 'quotation' });
  const innerFrom = source.indexOf('  \\begin{quote}') + '  \\begin{'.length;
  const innerClose = source.indexOf('  \\end{quote}') + '  \\end{'.length;
  assert.deepEqual(environmentRenamePatch(source, { from: innerFrom + 5, to: innerFrom + 5, insert: '*' }),
    { from: innerClose, to: innerClose + 5, insert: 'quote*' });
  assert.equal(source.slice(outer.from, outer.to), 'quote');
});

test('supports a single ordinary deletion, a snippet name and multiline opening whitespace', () => {
  const snippet = '\\begin{environment}\n  \n\\end{environment}';
  assert.equal(rename(snippet, 'environment', 'itemize').insert, 'itemize');
  const source = '\\begin\n  {align*}\r  \\end{align*}';
  const star = source.indexOf('*');
  const from = source.lastIndexOf('{') + 1;
  assert.deepEqual(environmentRenamePatch(source, { from: star, to: star + 1, insert: '' }),
    { from, to: from + 6, insert: 'align' });
});

test('can rename an outer environment to the same ordinary name as its balanced child', () => {
  const source = '\\begin{quote}\n\\begin{quotation}\nBody.\n\\end{quotation}\n\\end{quote}';
  const from = source.lastIndexOf('{quote}') + 1;
  assert.deepEqual(rename(source, 'quote', 'quotation'), { from, to: from + 5, insert: 'quotation' });
});

test('renames a genuine verbatim fence only when the resulting physical closer is still exact', () => {
  const plain = '\\begin{verbatim}\nExample text.\n\\end{verbatim}';
  assert.equal(rename(plain, 'verbatim', 'quote').insert, 'quote');
  const regular = '\\begin{quote}\nA simple paragraph.\n\\end{quote}';
  assert.equal(rename(regular, 'quote', 'verbatim').insert, 'verbatim');
  const inert = '\\begin{verbatim}\n\\begin{quote}\n\\end{verbatim}';
  assert.equal(rename(inert, 'verbatim', 'quote'), null);
  assert.equal(rename(inert, 'quote', 'quotation'), null);
  const rebind = '\\begin{quote}\nText \\end{verbatim}\n\\end{quote}';
  assert.equal(rename(rebind, 'quote', 'verbatim'), null);
});

test('declines literal fence renames with a raw earlier closer despite inline or comment masking', () => {
  const sample = '\\verb|\\end{verbatim}|';
  const ordinary = '\\begin{quote}\n' + sample + '\n\\end{quote}';
  const starredFence = '\\begin{verbatim*}\n' + sample + '\n\\end{verbatim*}';
  const ambiguousOld = '\\begin{verbatim}\n' + sample + '\n\\end{verbatim}';
  assert.equal(rename(ordinary, 'quote', 'verbatim'), null);
  assert.equal(rename(starredFence, 'verbatim*', 'verbatim'), null);
  assert.equal(rename(ambiguousOld, 'verbatim', 'quote'), null);
  assert.equal(rename(ordinary, 'quote', 'quotation').insert, 'quotation');
  for (const fence of ['comment', 'minted', 'lstlisting']) {
    const example = '\\begin{quote}\n% Example \\end {' + fence + '}\n\\end{quote}';
    assert.equal(rename(example, 'quote', fence), null, fence);
  }
});

test('declines broad, invalid, unmatched and macro name rewrites', () => {
  const source = '\\begin{quote}\nBody.\n\\end{quote}';
  assert.equal(environmentRenamePatch(source, { from: 0, to: '\\begin{quote}'.length, insert: '' }), null);
  for (const name of ['', 'quote', 'two names', '\\computed', 'bad\nname']) assert.equal(rename(source, 'quote', name), null);
  for (const invalid of [
    '% \\begin{quote}\n\\end{quote}', '\\begin{quote}\n\\end{itemize}', '\\newcommand{\\sample}{' + source + '}',
    '\\newcommand{\\sample}{\\begin{verbatim}\nfoo\n\\end{verbatim}}',
  ]) {
    const old = invalid.includes('verbatim') ? 'verbatim' : 'quote';
    assert.equal(rename(invalid, old, 'quotation'), null, invalid);
  }
});
