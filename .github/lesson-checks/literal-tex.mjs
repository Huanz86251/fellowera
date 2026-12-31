import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { manuscriptOutline } from '../../scripts/latex-account-mcp-file-context.mjs';
import { referenceDefinitions } from '../../src/latex/authoring.js';
import { bibliographyCleanupCandidates, unusedBibliographyFiles } from '../../src/latex/bibliography-cleanup.js';
import { scanLiveSourceSyntax } from '../../src/latex/liveSourceSyntax.js';
import { scopedSourceCitationKeys } from '../../src/latex/scopedBibliography.js';
import { documentStructure } from '../../src/latex/structure.js';

// The examples are printed verbatim. The real citations below expand into keys
// which never appear as a complete word in the source.
const main = 'main.tex';
const source = String.raw`\documentclass{article}
\usepackage{fancyvrb}
\usepackage[numbers]{natbib}
\newcommand{\coast}{shore}
\begin{document}
\section{Actual}\label{sec:actual} \begin{Verbatim}
\section{Phantom}
\label{sec:decoy}
\input{ghost}
\cite{example}
} \end{oops}
\end{Verbatim}
\Verb[fontsize=\small]!\section{Inline} }!
\SaveVerb*{snippet}|\section{Saved}|
\UseVerb{snippet}
\section{Tail}\label{sec:tail}
\cite{visible}
\citep *[see \textit{first}][]{east\coast}
\nocite{west\coast}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const files = {
  [main]: source,
  'ghost.tex': 'GhostMarker',
  'refs.bib': [
    '@misc{visible, title={Gardens}, author={Chen}, year={2023}}',
    '@misc{eastshore, title={Tides}, author={Smith}, year={2024}}',
    '@misc{westshore, title={Trees}, author={Ng}, year={2025}}',
    '@misc{spare, title={Other}, author={Hay}, year={2010}}',
  ].join('\n'),
};
const project = { main, files };
const cwd = await mkdtemp(join(tmpdir(), 'lesson-literal-'));
const options = { cwd, timeout: 30_000, encoding: 'utf8', env: { ...env, HOME: cwd } };
try {
  for (const [name, text] of Object.entries(files)) await writeFile(join(cwd, name), text);
  execFileSync('latex', ['-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', '-recorder', main], options);
  const dvi = execFileSync('dvitype', ['-output-level=4', 'main.dvi'], options);
  for (const title of ['Phantom', 'Inline', 'Saved']) assert.ok(dvi.includes('\\section{' + title + '}'), title);
  const aux = await readFile(join(cwd, 'main.aux'), 'utf8');
  const labels = [...aux.matchAll(/\\newlabel\{([^}]+)\}/gu)].map(match => match[1]);
  assert.deepEqual(labels, ['sec:actual', 'sec:tail']);
  assert.doesNotMatch(await readFile(join(cwd, 'main.fls'), 'utf8'), /^INPUT .*ghost\.tex$/mu);
  const structure = documentStructure(project);
  assert.deepEqual(structure.files, [main]);
  assert.deepEqual(scanLiveSourceSyntax(source), { status: 'complete', issues: [] });
  assert.deepEqual(referenceDefinitions({ [main]: source }).map(row => row.name), labels);
  for (const { headings } of [structure, manuscriptOutline(source, 0)]) {
    assert.deepEqual(headings.map(row => row.title), ['Actual', 'Tail']);
  }
  const scoped = [...scopedSourceCitationKeys(source, main, { from: 0, to: source.length })];
  assert.deepEqual(scoped.map(row => row.key), ['visible']);

  execFileSync('bibtex', ['main'], options);
  const bbl = await readFile(join(cwd, 'main.bbl'), 'utf8');
  const cited = [...bbl.matchAll(/\\bibitem\{([^}]+)\}/gu)].map(match => match[1]).sort();
  assert.deepEqual(cited, ['eastshore', 'visible', 'westshore']);
  const suggested = bibliographyCleanupCandidates(project).map(entry => entry.key);
  for (const key of cited) {
    assert.ok(!suggested.includes(key), key);
    assert.throws(() => unusedBibliographyFiles(project, [{ path: 'refs.bib', key }]), /current bibliography audit/);
  }
  const literal = source.replaceAll('east\\coast', 'eastshore').replaceAll('west\\coast', 'westshore');
  assert.deepEqual(bibliographyCleanupCandidates({ main, files: { ...files, [main]: literal } }).map(entry => entry.key), ['spare']);
  console.log('DVI literal examples, manuscript scope and BibTeX-expanded keys agree with the editor and MCP.');
} finally {
  await rm(cwd, { recursive: true, force: true });
}
