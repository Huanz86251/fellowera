// Compare what natbib prints, including a chapter whose only locator is its number.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { bibliographyInventory, parseBibliographyInput } from '../../src/latex/bibliographyImport.js';
import { bibliographyImportChange, intakeRows, intakeSelection } from '../../src/latex/bibliographyPlan.js';
import { bibliographyFieldComparison, bibliographyFieldGroups } from '../../src/latex/bibliographyReuse.js';
import { bibtexBlocks } from '../../src/latex/bibtexEntries.js';

const reference = `@incollection{delta, author={Fox, Mia}, title={{Dunes}}, booktitle={Atlas},
  year={2024}, publisher={Coast Press}, volume={3}, series={Tide Notes}, chapter={7}}
@book{coast, author={Lake, Jo}, title={{Winds}}, year={2025}, publisher={Sand Press},
  series={Wind Notes}, number={4}}`;
const ris = [
  'TY  - CHAP', 'ID  - delta', 'AU  - Fox, Mia', 'TI  - Dunes', 'T2  - Atlas', 'PY  - 2024',
  'PB  - Coast Press', 'VL  - 3', 'T3  - Tide Notes', 'SE  - 7', 'ER  -', '',
  'TY  - BOOK', 'ID  - coast', 'AU  - Lake, Jo', 'TI  - Winds', 'PY  - 2025',
  'PB  - Sand Press', 'T2  - Wind Notes', 'M1  - 4', 'ER  -', '',
].join('\n');
const csl = JSON.stringify([
  { id: 'delta', type: 'chapter', author: [{ family: 'Fox', given: 'Mia' }], title: 'Dunes', 'container-title': 'Atlas',
    issued: { 'date-parts': [[2024]] }, publisher: 'Coast Press', volume: 3, 'collection-title': 'Tide Notes', 'chapter-number': 7 },
  { id: 'coast', type: 'book', author: [{ family: 'Lake', given: 'Jo' }], title: 'Winds',
    issued: { 'date-parts': [[2025]] }, publisher: 'Sand Press', 'collection-title': 'Wind Notes', 'collection-number': 4 },
]);

function library(name, source) {
  const parsed = parseBibliographyInput(name, new TextEncoder().encode(source));
  const inventory = bibliographyInventory({});
  const { selected, issues } = intakeSelection(intakeRows(parsed, inventory), inventory, {});
  assert.equal(issues.size, 0);
  return bibliographyImportChange({ parsed, project: { files: {} }, path: 'refs.bib', append: false, selected }).addition;
}

async function print(source) {
  const cwd = await mkdtemp(join(tmpdir(), 'lesson-natbib-'));
  const options = { cwd, encoding: 'utf8', env: { ...env, HOME: cwd }, timeout: 15000 };
  const latex = () => execFileSync('latex', ['-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', 'paper.tex'], options);
  try {
    await writeFile(join(cwd, 'refs.bib'), source);
    await writeFile(join(cwd, 'paper.tex'), String.raw`\documentclass{article}
\usepackage{natbib}
\begin{document}
\citet{delta,coast}
\bibliographystyle{plainnat}
\bibliography{refs}
\end{document}
`);
    latex();
    assert.doesNotMatch(execFileSync('bibtex', ['paper'], options), /Warning--/u);
    latex();
    assert.doesNotMatch(latex(), /undefined citations/iu);
    return execFileSync('dvi2tty', ['-q', '-w110', 'paper.dvi'], options).replace(/\s+/gu, ' ').trim();
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const expected = await print(reference);
assert.match(expected, /Atlas, volume 3 of Tide Notes, chapter 7/u);
assert.match(expected, /Number 4 in Wind Notes/u);
assert.equal(await print(library('refs.ris', ris)), expected);
assert.equal(await print(library('refs.json', csl)), expected);

// Updating an existing reference must not combine a volume and a series
// number. Plainnat warns and omits the number in that case.
const partial = reference.replace(', series={Tide Notes}, chapter={7}', '');
const numbered = ris.replace('VL  - 3', 'SV  - 8');
const [entry] = parseBibliographyInput('chapters.ris', new TextEncoder().encode(numbered)).entries;
const [match] = bibtexBlocks(partial);
const comparison = bibliographyFieldComparison({ files: { 'refs.bib': partial } }, { ...entry, proposed: 'new' },
  { ...match, path: 'refs.bib' });
const [insert] = bibliographyFieldGroups(comparison, ['number', 'chapter', 'series']);
const revised = partial.slice(0, insert.from) + insert.saved + partial.slice(insert.to);
assert.equal(await print(revised), expected);
console.log('dvi2tty matched the natbib series, volume, chapter and series number after RIS and CSL imports.');
