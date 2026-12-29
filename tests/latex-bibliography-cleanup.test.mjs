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

test('withholds removals for wildcard arguments split by comments or grouped in nocite', () => {
  const [entry] = bibliographyCleanupCandidates(project);
  for (const argument of [' % Include every {dataset}.\r\n  {*}', ' '.repeat(125) + '{*}', '*', '{{*}}', '{{used2026},*}']) {
    const source = main.replace('\\cite{used2026}', '\\nocite' + argument);
    const revised = { ...project, files: { ...project.files, 'main.tex': source } };
    assert.deepEqual(bibliographyCleanupCandidates(revised).map(({ key }) => key), [], argument);
    assert.throws(() => unusedBibliographyFiles(revised, [entry]), /current bibliography audit/);
  }
  const ordinary = main.replace('\\cite{used2026}', '\\nocite{{used2026}} $x*y$');
  const files = { ...project.files, 'main.tex': ordinary };
  assert.deepEqual(bibliographyCleanupCandidates({ ...project, files }).map(({ key }) => key), ['unused2026']);
});

test('protects citation keys continued after comments without dropping raw source matches', () => {
  const source = main.replace('\\cite{used2026}', '\\verb|%| \\cite{us% wrapped key\n   ed% another break\r\n  2026}');
  const revised = { ...project, files: { ...project.files, 'main.tex': source } };
  assert.deepEqual(bibliographyCleanupCandidates(revised).map(({ key }) => key), ['unused2026']);
  assert.throws(() => unusedBibliographyFiles(revised, [{ path: 'refs.bib', key: 'used2026' }]), /current bibliography audit/);
  const annotated = { ...revised.files, 'notes.tex': '% Review unused2026\n' };
  assert.deepEqual(bibliographyCleanupCandidates({ ...project, files: annotated }), []);
});
