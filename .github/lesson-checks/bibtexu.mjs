import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { bibliographyCleanupCandidates, unusedBibliographyFiles } from '../../src/latex/bibliography-cleanup.js';

const manuscript = String.raw`\documentclass{article}
\begin{document}
The studies are cited here. \cite{eastshore,westshore}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const parent = `@proceedings{summit,
  editor = {Simon, René}, title = {Coastal observations},
  booktitle = {Coastal observations}, publisher = {Ocean Press}, year = {2025}
}`;
const library = `@inproceedings{eastshore,
  author = {García, Ana}, title = {Harbor winds}, pages = {10--14}, crossref = {summit}
}
@inproceedings{westshore,
  author = {Åberg, Liv}, title = {Tidal currents}, pages = {26--29}, crossref = {summit}
}
@misc{uncited, author = {Ríos, Tomas}, title = {River maps}, year = {2011}}
${parent}
`;

function project(source) {
  return { main: 'main.tex', files: { 'main.tex': source, 'refs.bib': library } };
}

function keys(bibliography) {
  return [...bibliography.matchAll(/\\bibitem\{([^}]+)\}/g)].map(match => match[1]);
}

const root = await mkdtemp(join(tmpdir(), 'lesson-bibtexu-'));
async function build(name, files, missingParent = false) {
  const cwd = join(root, name);
  await mkdir(cwd);
  for (const file of ['main.tex', 'refs.bib']) await writeFile(join(cwd, file), files[file]);
  const options = { cwd, timeout: 30_000, encoding: 'utf8', env: { ...env, HOME: cwd } };
  // Let TeX resolve comments and write the citation keys for the native reader.
  execFileSync('pdflatex', ['-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', 'main.tex'], options);
  const result = spawnSync('bibtexu', ['-l', 'en', '-o', 'en', '-M', '2', 'main'], options);
  if (result.error) throw result.error;
  const log = await readFile(join(cwd, 'main.blg'), 'utf8');
  if (missingParent) {
    assert.notEqual(result.status, 0);
    assert.match(log, /bad cross reference/i);
    assert.match(log, /"summit"/);
    return;
  }
  assert.equal(result.status, 0, log);
  assert.doesNotMatch(log, /Warning--/);
  return readFile(join(cwd, 'main.bbl'), 'utf8');
}

try {
  const original = project(manuscript);
  const before = await build('original', original.files);
  assert.deepEqual(keys(before), ['westshore', 'eastshore', 'summit']);
  for (const text of ['Åberg', 'García', 'René', 'Tidal currents', 'Harbor winds', 'Coastal observations']) {
    assert.ok(before.includes(text), text);
  }
  const candidates = bibliographyCleanupCandidates(original);
  assert.deepEqual(candidates.map(({ key }) => key), ['uncited']);
  const { files } = unusedBibliographyFiles(original, candidates);
  assert.ok(!files['refs.bib'].includes('uncited'));
  assert.equal(await build('cleaned', files), before);

  // Prove that dropping the shared parent would break the native build.
  await build('broken', { ...files, 'refs.bib': library.replace(parent, '') }, true);

  const wrapped = project(manuscript.replace('eastshore', 'east% continued key\n  shore'));
  assert.equal(await build('wrapped', wrapped.files), before);
  assert.deepEqual(bibliographyCleanupCandidates(wrapped).map(({ key }) => key), ['uncited']);

  // Native TeX joins a continued citation at a lone CR too. Audit raw files
  // before and after removal so a parser that skips the entire library fails.
  const archived = project(wrapped.files['main.tex'].replaceAll('\n', '\r'));
  archived.files['refs.bib'] = '% Archive\r' + library.replaceAll('\n', '\r');
  assert.equal(await build('archive', archived.files), before);
  const archivedCandidates = bibliographyCleanupCandidates(archived);
  assert.deepEqual(archivedCandidates.map(({ key }) => key), ['uncited']);
  const cleaned = unusedBibliographyFiles(archived, archivedCandidates);
  assert.equal(cleaned.removals[0].line, 8);
  assert.equal(await build('archive-cleaned', cleaned.files), before);

  const wildcards = {
    comment: '\\nocite % Include all {datasets}.\n  {*}',
    single: '\\nocite*',
    grouped: '\\nocite{{eastshore},*}',
  };
  for (const [name, command] of Object.entries(wildcards)) {
    const all = project(manuscript.replace('\\bibliographystyle', command + '\n\\bibliographystyle'));
    const full = await build(name, all.files);
    assert.deepEqual(keys(full), ['westshore', 'eastshore', 'uncited', 'summit']);
    assert.deepEqual(bibliographyCleanupCandidates(all), []);
    assert.throws(() => unusedBibliographyFiles(all, candidates), /current bibliography audit/);
  }
  console.log('BibTeXu verified cleanup across LF and CR files, continued keys, wildcard inclusion and a missing parent.');
} finally {
  await rm(root, { recursive: true, force: true });
}
