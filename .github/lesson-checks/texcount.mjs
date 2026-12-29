import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { argv } from 'node:process';
import { checkManuscript, countManuscript } from '../../src/latex/manuscript.js';

// TeXcount reports body, heading and caption words separately. FellowEra
// includes headings and counts both inline and displayed formulas.
function compare(body, captionWords, words, formulas = 0) {
  const main = 'main.tex';
  const input = [
    '\\documentclass{article}', '\\usepackage{graphicx,hyperref}', '\\begin{document}',
    'Rain fell.', body, 'Birds sang.', '\\end{document}',
  ].join('\n');
  const brief = execFileSync('perl', [argv[2], '-brief', '-utf8', '-'], {
    input, encoding: 'utf8', timeout: 5000, env: { PATH: '/usr/bin:/bin' },
  });
  const counts = /^(\d+)\+(\d+)\+(\d+) \(\d+\/\d+\/(\d+)\/(\d+)\) /.exec(brief);
  assert.ok(counts, brief);
  const [text, headings, captions, inline, displayed] = counts.slice(1).map(Number);
  assert.deepEqual([captions, text + headings, inline + displayed], [captionWords, words, formulas], body);
  const project = { main, files: { [main]: input } };
  const expected = { words: text + headings, characters: 0, formulas: inline + displayed };
  assert.deepEqual(countManuscript(project).count, expected, body);
  const [file] = checkManuscript(project).files;
  assert.deepEqual(file, { path: main, ...expected }, body);
}

for (const caption of [
  '\\caption{Daily rainfall totals}',
  '\\caption{Daily \\textbf{\\emph{rainfall}} totals}',
  '\\caption[Brief summary]{Daily \\emph{rainfall} totals}',
  '\\caption{Daily\nrainfall totals\\label{fig:one}}',
  '\\caption{Daily rainfall totals \\cite{study}}',
]) {
  compare('\\begin{figure}[htbp]' + caption + '\\end{figure}', 3, 4);
}
compare('\\begin{table*}[!tbp]\\caption{Daily \\emph{rainfall} totals $x$}\\end{table*}', 3, 4, 1);
compare('\\section{Changing weather} $x$ \\[n=3\\]', 0, 6, 2);
compare('\\href{https://example.org/report}{Daily \\emph{rainfall} totals}', 0, 7);
// Moving the same formatted words out of the caption must change the estimate.
compare('Daily \\emph{rainfall} totals.', 0, 7);
console.log('TeXcount verified body, heading, caption and formula counts across nine English papers.');
