import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { parseBibliographyInput } from '../../src/latex/bibliographyImport.js';

const books = [
  { id: 'family', author: [{ family: 'Nguyễn', suffix: 'Jr.', 'comma-suffix': true }] },
  { id: 'joined', author: [{ family: 'O’Connor', given: 'Ana and Bea' }] },
  { id: 'suffix', author: [{ family: 'Sánchez', given: 'Alex', suffix: 'Jr., MD' }] },
  { id: 'given', author: [{ family: 'Dupont', given: 'Marie, Louise' }] },
  { id: 'editor', editor: [{ family: 'Studio, East', given: 'Lin', suffix: 'II' }] },
  { id: 'particle', author: [{ family: 'Silva', given: 'María', 'non-dropping-particle': 'da' }] },
  { id: 'compound', author: [
    { family: 'López and Smith', given: 'María', 'non-dropping-particle': 'de' },
    { family: 'Rao', given: 'Maya' },
  ] },
  { id: 'literal', author: [{ literal: 'Arts and Sciences, West' }] },
].map(book => ({ ...book, type: 'book', title: '海岸の測定', publisher: 'Ocean Press', issued: { 'date-parts': [[2026]] } }));
const ris = ['TY  - BOOK', 'ID  - survey', 'TI  - Étude des rivières', 'AU  - Field and Water, José',
  'AU  - 王, 明', 'PB  - River Press', 'PY  - 2026', 'ER  -'].join('\r\n');

function bibliography(name, text) {
  return parseBibliographyInput(name, new TextEncoder().encode(text)).entries
    .map(entry => entry.prefix + entry.key + entry.suffix).join('\n');
}
const source = bibliography('books.json', JSON.stringify(books)) + '\n' + bibliography('survey.ris', ris);

// Ask the native parser for the person count and the four parts of the first name.
const style = `ENTRY { author editor } {} {}
STRINGS { people }
FUNCTION {book} { skip$ }
FUNCTION {names}
{ author empty$ { editor } { author } if$ 'people :=
  cite$ write$ "|" write$ people num.names$ int.to.str$ write$
  "|" write$ people #1 "{ff}" format.name$ write$
  "|" write$ people #1 "{vv}" format.name$ write$
  "|" write$ people #1 "{ll}" format.name$ write$
  "|" write$ people #1 "{jj}" format.name$ write$ newline$
}
READ
ITERATE {names}
`;

const cwd = await mkdtemp(join(tmpdir(), 'lesson-upbibtex-'));
async function read(styleName, library = source) {
  await writeFile(join(cwd, 'refs.bib'), library);
  await writeFile(join(cwd, 'check.aux'), `\\relax\n\\citation{*}\n\\bibstyle{${styleName}}\n\\bibdata{refs}\n`);
  const log = execFileSync('upbibtex', ['-kanji=utf8', '-no-guess-input-enc', 'check'], {
    cwd, encoding: 'utf8', timeout: 15_000, env: { ...env, HOME: cwd },
  });
  assert.doesNotMatch(log, /Warning--/u, 'Unexpected upBibTeX warning for ' + styleName);
  return readFile(join(cwd, 'check.bbl'), 'utf8');
}

try {
  await writeFile(join(cwd, 'parts.bst'), style);
  const labels = await read('alpha');
  assert.match(labels, /\\bibitem\[dLR26\]\{compound\}/u, 'Citation label includes the particle and both family initials');
  const merged = source.replace('de {López and Smith}', '{de López and Smith}');
  assert.match(await read('alpha', merged), /\\bibitem\[dR26\]\{compound\}/u, 'Bracing the particle hides the family initial');
  const names = await read('parts');
  assert.deepEqual(names.trim().split(/\r?\n/u).sort(), [
    'compound|2|María|de|{López and Smith}|',
    'editor|1|Lin||{Studio, East}|II',
    'family|1|||{Nguyễn, Jr.}|',
    'given|1|{Marie, Louise}||Dupont|',
    'joined|1|{Ana and Bea}||O’Connor|',
    'literal|1|||{Arts and Sciences, West}|',
    'particle|1|María|da|Silva|',
    'suffix|1|Alex||Sánchez|{Jr., MD}',
    'survey|2|José||{Field and Water}|',
  ], 'Imported person counts and name parts');
  for (const format of ['plain', 'abbrv']) {
    const output = await read(format);
    assert.match(output, /\\bibitem\{family\}\s+\{Nguyễn, Jr\.\}/u, 'No invented initial in ' + format);
    assert.equal(output.match(/海岸の測定/gu)?.length, books.length, 'Japanese book titles in ' + format);
    assert.ok(output.includes('Étude des rivières'), 'Accented RIS title in ' + format);
  }
  const chapter = bibliography('winter.ris', [
    'TY  - ECHAP', 'ID  - winter', 'T1  - Ice thickness', 'AU  - Lee, Jane',
    'BT  - Winter surveys', 'ED  - Green, Ana', 'ED  - García, Eva', 'PB  - Lake Press', 'PY  - 2025', 'ER  -',
  ].join('\n'));
  const citation = (await read('plain', chapter)).replace(/\s+/gu, ' ');
  assert.ok(citation.includes('In Ana Green and Eva García, editors, {\\em Winter surveys}'), citation);
  const paper = bibliography('coast.ris', [
    'TY  - CPAPER', 'ID  - coast2024', 'TI  - Measuring coastal rainfall', 'AU  - White, Maya',
    'BT  - Coastal water symposium', 'ED  - Shore, Anna', 'ED  - Hart, Leo', 'PY  - 2024', 'ER  -',
  ].join('\n'));
  const proceedings = (await read('plain', paper)).replace(/\s+/gu, ' ');
  assert.ok(proceedings.includes('In Anna Shore and Leo Hart, editors, {\\em Coastal water symposium}'), proceedings);
  const unprotected = await read('parts', source.replace('{Ana and Bea}', 'Ana and Bea'));
  assert.match(unprotected, /^joined\|2\|/mu, 'An unprotected conjunction must create an extra author');
  console.log('upBibTeX verified CSL and RIS names, chapter and conference editors, parent titles, suffixes and citation labels in three styles.');
} finally {
  await rm(cwd, { recursive: true, force: true });
}
