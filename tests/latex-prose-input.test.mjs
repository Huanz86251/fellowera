import assert from 'node:assert/strict';
import test from 'node:test';
import { formattedReplacement, generatedTable, literalReplacement, literalTextRange, plainText, tableSource, visualTarget } from '../src/latex/authoring.js';
import { formattedClipboard } from '../src/latex/formattedPaste.js';
import { wordDestinations, wordManuscriptPlan, wordReview, wordSections } from '../src/latex/wordManuscript.js';
import { columnBody, columnLayoutSource, columnPlainText, generatedColumnLayout } from '../src/latex/columnLayout.js';

const paragraph = { kind: 'paragraph' };
const bold = { weight: 'bold' };

test('TeX double quotes round-trip as single glyphs, including source selection offsets', () => {
  const source = literalReplacement(paragraph, 'The "warm evening" effect.  Next.  5" ruler.');
  assert.equal(source, "The ``warm evening'' effect. Next. 5\" ruler.");
  const displayed = 'The “warm evening” effect. Next. 5" ruler.';
  assert.equal(plainText(source), displayed);
  assert.deepEqual(literalTextRange(source, displayed, 4, 5), { from: 4, to: 6 });
  assert.deepEqual(literalTextRange(source, displayed, 17, 18), { from: 18, to: 20 });
  assert.equal(literalReplacement(paragraph, displayed), source);
  const path = 'main.tex';
  const point = { path, line: 1, vertical: 0, horizontal: 0, score: 0 };
  assert.equal(visualTarget({ [path]: source }, [point], displayed).text, displayed);
  assert.equal(literalReplacement(paragraph, '他说"你好"。「研究」'), "他说``你好''。「研究」");
  assert.equal(literalReplacement({ kind: 'heading' }, 'A "title" & 20%'), "A ``title'' \\& 20\\%");
  assert.throws(() => formattedReplacement({ kind: 'heading' }, 'One\n\nTwo', bold, 0, 3), /heading/);
});

test('paragraph formatting follows normalization, preserving line breaks and reopening blocks', () => {
  const text = 'A  "warm evening".\r\n \r\nThen\nnext.';
  const edited = formattedReplacement(paragraph, text, bold, 4, 16);
  assert.equal(edited, "A ``\\textbf{warm evening}''.\n\nThen\\newline{}next.");
  assert.equal(formattedReplacement(paragraph, 'First\n\nLast', bold), '\\textbf{First}\n\n\\textbf{Last}');
  const leading = literalReplacement(paragraph, '\nStarts on the next line.');
  assert.equal(leading, '\\leavevmode\\newline{}Starts on the next line.');
  assert.equal(plainText(leading), '\nStarts on the next line.');
  const block = columnBody({ mode: 'text', value: text });
  assert.equal(columnPlainText(block), 'A  “warm evening”.\n\nThen\nnext.');
});

test('data cells preserve repeated spaces, quotes, apostrophes and multi-line values in both table formats', () => {
  const data = [['Item', 'Label'], ['"a  b"', "12''\nB"]];
  for (const fit of [true, false]) {
    const tex = tableSource(data, '', '', true, fit);
    assert.deepEqual(generatedTable({ 'main.tex': tex }, { path: 'main.tex', line: 6 }).rows, data);
  }
});

test('resizing and editing an old column preserve its original explicit spacing', () => {
  const path = 'main.tex';
  const blocks = [{ mode: 'text', value: 'A B' }, { mode: 'text', value: 'C' }];
  const old = columnLayoutSource({ blocks, widths: 'equal', spacing: 'standard' }).replace('A B', 'A\\ {}\\ {}B');
  const reopened = generatedColumnLayout({ [path]: old }, { path, line: 6 });
  assert.equal(reopened.blocks[0].mode, 'text');
  assert.equal(reopened.blocks[0].value, 'A  B');
  assert.equal(columnLayoutSource(reopened), old);
  reopened.blocks[0].value = 'A  D';
  assert.equal(columnLayoutSource(reopened), old.replace('A\\ {}\\ {}B', 'A\\ {}\\ {}D'));
});

test('column text retains repeated spaces around literal symbols, newlines and paragraph breaks', () => {
  const path = 'study.tex';
  const value = 'Profit 50% & cost $10 #1 ~x^2 {a}\n\nSecond paragraph with   three spaces.\n  More rows.  ';
  const blocks = [value, 'B'].map(value => ({ mode: 'text', value }));
  const raw = columnLayoutSource({ blocks, widths: 'custom', spacing: 'compact', leftShare: 61.5 });
  const reopened = generatedColumnLayout({ [path]: raw }, { path, line: 6 });
  assert.equal(reopened.blocks[0].mode, 'text');
  assert.equal(reopened.blocks[0].value, value);
  assert.equal(columnLayoutSource(reopened), raw);
});

test('Word and Markdown can split quoted prose across styles without changing code literals', () => {
  const expected = "The ``\\textbf{warm evening}'' effect.";
  const markdown = formattedClipboard({ markdown: 'The "**warm evening**" effect.' });
  assert.equal(markdown.source, expected);
  assert.equal(markdown.text, 'The “warm evening” effect.');
  const code = 'x = "a  b"';
  const literal = '\\texttt{x = "a\\ {}\\ {}b"}';
  assert.equal(formattedClipboard({ markdown: '`' + code + '`' }).source, literal);
  const project = { main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n',
  } };
  const rows = [{ t: 'Para', c: [
    { t: 'Str', c: 'The "' }, { t: 'Strong', c: [{ t: 'Str', c: 'warm evening' }] },
    { t: 'Str', c: '" effect.' }, { t: 'Space' }, { t: 'Code', c: [['', [], []], code] },
  ] }];
  const sections = wordSections(rows);
  const plan = wordManuscriptPlan(project, wordDestinations(project)[0], sections, { media: {} }, false, sections, wordReview(rows));
  assert.ok(plan.draft.files[project.main].includes(expected + ' ' + literal));
});

test('Markdown references decode once in prose and destinations, never in literal code or plain text', () => {
  const markdown = '**Caf&eacute; 50&percnt;** &frac12; &CounterClockwiseContourIntegral; &#X1f34e; ' +
    '\\&copy; &amp;copy; ' + '\x60&copy;\x60' + ' &#87654321; &#x0000041; &bogus; [site](https://example.org/a&sol;b)';
  const result = formattedClipboard({ markdown });
  assert.equal(result.text, 'Café 50% ½ ∳ 🍎 &copy; &copy; &copy; &#87654321; &#x0000041; &bogus; site');
  assert.ok(result.source.startsWith('\\textbf{Café 50\\%}'));
  assert.ok(result.source.includes('\\texttt{\\&copy;}'));
  assert.ok(result.source.endsWith('\\href{https://example.org/a/b}{site}'));
  assert.equal(formattedClipboard({ text: 'Caf&eacute;' }, { mode: 'plain' }).text, 'Caf&eacute;');
  assert.equal(formattedClipboard({ text: '\\section{Caf&eacute;}' }), null);
  assert.deepEqual(formattedClipboard({ markdown: '[blocked](javascript&colon;noop)' }).omitted, ['links']);
});

test('Markdown keeps autolinks literal and empty links preserve just the visible text', () => {
  const result = formattedClipboard({ markdown: '<https://example.org/path\\*?x=&copy;> [label]() [other]\n\n[other]: <>\n[label]: https://example.org/unused' });
  assert.equal(result.text, 'https://example.org/path\\*?x=&copy; label other');
  assert.ok(result.source.includes('\\href{https://example.org/path\\%5C*?x=&copy;}'));
  assert.ok(!result.source.includes('unused'));
  assert.deepEqual(result.omitted, ['links']);
});

test('unresolved brackets keep their contents without stealing surrounding Markdown links or emphasis', () => {
  const markdown = '[Data [part [1]]][record] *foo [bar* baz] [ẞ] [bar][foo\\!] [foo][bar][baz]\n\n' +
    '[record]: https://example.org/paper\n[SS]: https://example.org/a\n[foo!]: https://example.org/b\n[baz]: https://example.org/c';
  const result = formattedClipboard({ markdown });
  assert.equal(result.text, 'Data [part [1]] foo [bar baz] ẞ [bar][foo!] [foo]bar');
  assert.ok(result.source.includes('\\href{https://example.org/paper}{Data [part [1]]}'));
  assert.ok(result.source.includes('\\emph{foo [bar} baz]'));
  assert.ok(result.source.includes('\\href{https://example.org/a}{ẞ}'));
  assert.ok(!result.source.includes('example.org/b'));
  assert.ok(result.source.endsWith('[foo]\\href{https://example.org/c}{bar}'));
});

test('Markdown references preserve dotless i as a distinct link key', () => {
  const result = formattedClipboard({ markdown: '[item][ı] [item][i]\n\n[ı]: https://example.org/one\n[i]: https://example.org/two' });
  assert.equal(result.source, '\\href{https://example.org/one}{item} \\href{https://example.org/two}{item}');
});
