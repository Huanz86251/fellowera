import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { countManuscript } from '../../src/latex/manuscript.js';
import { spellingOccurrences } from '../../src/latex/spelling.js';

// Use ordinary English words shared by the two readers. Spelling deliberately
// skips single letters and acronyms, and the estimate counts CJK separately.
function compare(body, formulas) {
  const source = '\\documentclass{article}\n\\begin{document}\n' + body + '\n\\end{document}\n';
  const output = execFileSync('detex', ['-l', '-n', '-w'], { input: source, encoding: 'utf8', timeout: 10_000 });
  const words = output.trim().split(/\s+/);
  const hits = [...spellingOccurrences(source)];
  assert.deepEqual(hits.map(({ word }) => word), words);
  for (const { from, to, word } of hits) assert.equal(source.slice(from, to), word);
  const { count } = countManuscript({ main: 'main.tex', files: { 'main.tex': source } });
  assert.deepEqual(count, { words: words.length, characters: 0, formulas });
  return words;
}

const survey = String.raw`\section{Coastal survey}
The \textbf{steady \emph{wind}} passed the harbor. % hidden comment
Readings \cite{unprinted} confirmed conditions \ref{unseen}.
The value $x+q$ stayed stable. \label{invisible}`;
const prose = compare(survey, 1);
assert.equal(prose.length, 15);

// Moving the same tokens into prose must change the result at the right place.
assert.deepEqual(compare(survey.replace('\\cite{unprinted}', 'unprinted'), 1),
  prose.toSpliced(9, 0, 'unprinted'));
assert.deepEqual(compare(survey.replace('% hidden', 'hidden'), 1),
  prose.toSpliced(8, 0, 'hidden', 'comment'));

assert.deepEqual(compare(String.raw`\marginpar{Check \emph{these} tides.} \fbox{Survey results}`, 0),
  ['Check', 'these', 'tides', 'Survey', 'results']);
assert.deepEqual(compare(String.raw`Afterward \index{wind!northern} the \index{coast@{\emph{shore}}} tide returned.`, 0),
  ['Afterward', 'the', 'tide', 'returned']);
console.log('OpenDetex verified spelling ranges and manuscript counts for five synthetic LaTeX passages.');
