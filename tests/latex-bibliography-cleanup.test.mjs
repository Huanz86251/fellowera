import assert from 'node:assert/strict';
import test from 'node:test';
import { bibliographyCleanupCandidates, unusedBibliographyFiles } from '../src/latex/bibliography-cleanup.js';

const main = String.raw`\documentclass{article}
\begin{document}
\cite{used2026}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}`;
const library = `% keep this header
@misc{used2026, title={A used article}, crossref={parent2026}}
% keep this spacing
@misc{unused2026, title={An unused record}}
@misc{parent2026, title={The linked parent}}
`;
const project = { main: 'main.tex', files: { 'main.tex': main, 'refs.bib': library, 'other.bib': '@misc{loose2026, title={A donor record}}' } };

test('proposes a unique unused entry only from the linked bibliography and preserves neighboring source', () => {
  assert.deepEqual(bibliographyCleanupCandidates(project).map(({ key }) => key), ['unused2026']);
  assert.throws(() => unusedBibliographyFiles(project, [{ path: 'refs.bib', key: 'parent2026' }]));
  const entry = { path: 'refs.bib', key: 'unused2026' };
  assert.throws(() => unusedBibliographyFiles(project, [entry, entry]));
  const { files, removals } = unusedBibliographyFiles(project, [entry]);
  assert.deepEqual(removals, [{ ...entry, line: 4 }]);
  assert.equal(files['refs.bib'], library.replace('@misc{unused2026, title={An unused record}}', ''));
  assert.equal(files['other.bib'], project.files['other.bib']);
});

test('withholds candidates when a wildcard or a computed bibliography relationship prevents confirmation', () => {
  assert.deepEqual(bibliographyCleanupCandidates({ ...project, files: { ...project.files,
    'main.tex': main.replace('\\cite{used2026}', '\\nocite{*}') } }), []);
  assert.deepEqual(bibliographyCleanupCandidates({ ...project, files: { ...project.files,
    'refs.bib': library.replace('crossref={parent2026}', 'crossref=dynamicKey') } }), []);
});
