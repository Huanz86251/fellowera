import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { bibliographyInventory, parseBibliographyInput } from '../../src/latex/bibliographyImport.js';
import { bibliographyImportChange, intakeRows, intakeSelection } from '../../src/latex/bibliographyPlan.js';

function pandoc(input, from, to) {
  const args = ['--from', from, '--to', to, '--wrap=none'];
  if (to === 'html') args.push('--citeproc');
  return execFileSync('pandoc', args, { input, encoding: 'utf8', timeout: 10_000 });
}

const journal = {
  type: 'article-journal', author: [{ given: 'Eva', family: 'Ríos' }],
  'container-title': 'Coastal Letters', issued: { 'date-parts': [[2025]] }, volume: 8,
};
const source = JSON.stringify([
  { id: 'atlas', type: 'book', title: 'Atlas of H<sub>2</sub>O and 10<sup>3</sup> Tracers',
    editor: [{ given: 'Lee', family: 'Wu' }], edition: 2, publisher: 'Delta Press', issued: { 'date-parts': [[2024]] } },
  { ...journal, id: 'ions', title: 'Ionic Fe<sup>2+</sup> in SO<sub>4</sub><sup>2−</sup>', issue: 0, page: '7-14' },
  { ...journal, id: 'masses', title: 'Mass at 10<sup>−12</sup> Units', issue: '0', page: '15-19' },
  { ...journal, id: 'plants', title: 'Plant Density', issue: 4, page: '24-27' },
  { ...journal, id: 'control', title: 'Reference Number', issue: 0, number: 42, page: '32-39' },
]);
const parsed = parseBibliographyInput('references.json', new TextEncoder().encode(source));
const inventory = bibliographyInventory({});
const { selected, issues } = intakeSelection(intakeRows(parsed, inventory), inventory, {});
assert.equal(issues.size, 0);
const { addition } = bibliographyImportChange({ parsed, project: { files: {} }, path: 'references.bib', append: false, selected });

// Compare the two readers on the same records, including scientific markup and numeric fields.
function records(data, from) {
  return Object.fromEntries(JSON.parse(pandoc(data, from, 'csljson')).map(({ id, title, edition, editor, volume, issue, page }) =>
    [id, { title, edition, editor, volume, issue, page }]));
}
assert.deepEqual(records(addition, 'bibtex'), records(source, 'csljson'));

// BibTeX protects case with braces. Ignore the corresponding spans, preserving script tags.
function render(data, from) {
  return pandoc(data, from, 'html').replace(/<\/?span\b[^>]*>/g, '');
}
const baseline = render(source, 'csljson');
assert.match(baseline, /H<sub>2<\/sub>O/);
assert.match(baseline, /10<sup>−12<\/sup>/);
assert.equal(render(addition, 'bibtex'), baseline);
console.log('Checked scientific titles, editions, issue numbers and page ranges with Pandoc and citeproc.');

const dated = [[2024], [2024, 2], [2024, 2, 29]];
const datedCsl = JSON.stringify(dated.map((parts, index) => ({
  ...journal, id: 'coast' + index, title: 'Weather station ' + index, issued: { 'date-parts': [parts] },
})));
const expected = JSON.parse(pandoc(datedCsl, 'csljson', 'csljson')).map(record => record.issued);
for (const tag of ['CSL', 'Y1', 'DA', 'PY']) {
  const data = tag === 'CSL' ? datedCsl : ['2024///', '2024/02//', '2024/02/29/'].map((date, index) =>
    ['TY  - JOUR', 'ID  - coast' + index, 'TI  - Weather station ' + index, tag + '  - ' + date, 'ER  -', ''].join('\n')).join('\n');
  const name = tag === 'CSL' ? 'coast.json' : 'coast.ris';
  const batch = parseBibliographyInput(name, new TextEncoder().encode(data));
  const bib = batch.entries.map(({ prefix, key, suffix }) => prefix + key + suffix).join('\n');
  const actual = JSON.parse(pandoc(bib, 'bibtex', 'csljson')).map(record => record.issued);
  assert.deepEqual(actual, expected, tag + ' must retain publication date precision');
}
console.log('Pandoc matched CSL and RIS publication dates at year, month and day precision.');

// Use Pandoc's RIS reader directly. The independently parsed chapter must
// survive both the import and a second read of the generated BibTeX.
const chapter = ['TY  - CHAP', 'ID  - river', 'TI  - Rainfall measurement', 'AU  - Smith, Alice',
  'BT  - River studies', 'ED  - Green, Ana', 'ED  - García, Eva', 'PB  - Water Press',
  'SP  - 7', 'EP  - 21', 'PY  - 2024', 'ER  -', ''].join('\n');
const [original] = JSON.parse(pandoc(chapter, 'ris', 'csljson'));
assert.equal(original['container-title'], 'River studies');
assert.deepEqual(original.editor, [{ family: 'Green', given: 'Ana' }, { family: 'García', given: 'Eva' }]);
function importedBibtex(input) {
  const [entry] = parseBibliographyInput('river.ris', new TextEncoder().encode(input)).entries;
  return entry.prefix + entry.key + entry.suffix;
}
function checkContribution(source, expected) {
  const records = JSON.parse(pandoc(importedBibtex(source), 'bibtex', 'csljson'));
  assert.equal(records.length, 1);
  for (const key of ['title', 'container-title', 'author', 'editor', 'publisher', 'type', 'page', 'issued']) {
    assert.deepEqual(records[0][key], expected[key], 'RIS ' + expected.type + ' ' + key);
  }
}
for (const source of [chapter, chapter.replace('CHAP', 'ECHAP').replace('TI  -', 'T1  -')]) {
  checkContribution(source, original);
}
// A supplied editor list takes priority. BT alone may instead name a book.
const preferred = chapter.replaceAll('ED  -', 'A2  -');
assert.equal(importedBibtex(preferred.replace('ER  -', 'ED  - Other, Jan\nER  -')), importedBibtex(preferred));
const book = importedBibtex(chapter.replace('CHAP', 'BOOK').replace('TI  - Rainfall measurement\n', ''));
assert.match(book, /title = \{\{River studies\}\}/u);
assert.doesNotMatch(book, /booktitle =/u);
console.log('Pandoc matched a RIS parent volume and both editors with the converted BibTeX chapter.');

// An edited book can have no author. Both editors must appear in the printed citation.
for (const type of ['BOOK', 'EBOOK', 'EDBOOK']) {
  const input = ['TY  - ' + type, 'ID  - tide', 'TI  - Tidal Ranges', 'ED  - Shore, Anna',
    'ED  - García, Eva', 'PB  - Delta Press', 'PY  - 2024', 'ER  -', ''].join('\n');
  const expected = render(input, 'ris');
  assert.match(expected, /Shore/u);
  assert.match(expected, /García/u);
  assert.equal(render(importedBibtex(input), 'bibtex'), expected, type);
}
console.log('Pandoc and citeproc matched both editors in RIS and BibTeX book citations.');

// Compare both RIS tag conventions for conference papers with Pandoc's reader.
const paper = ['TY  - CPAPER', 'ID  - coast2024', 'TI  - Measuring coastal rainfall', 'AU  - White, Maya',
  'BT  - Coastal water symposium', 'ED  - Shore, Anna', 'ED  - Hart, Leo', 'SP  - 181', 'EP  - 188',
  'PY  - 2024', 'PB  - Sound Press', 'ER  -', ''].join('\n');
for (const type of ['CPAPER', 'CONF']) {
  const legacy = paper.replace('CPAPER', type);
  const modern = legacy.replace('BT  -', 'T2  -').replaceAll('ED  -', 'A2  -');
  for (const input of [legacy, modern]) {
    const [expected] = JSON.parse(pandoc(input, 'ris', 'csljson'));
    assert.equal(expected['container-title'], 'Coastal water symposium');
    assert.equal(expected.editor.length, 2);
    checkContribution(input, expected);
  }
}
console.log('Pandoc matched conference paper titles, proceedings and editors in RIS and BibTeX.');

// Read the resolver URL from RIS and compare its DOI with the saved BibTeX.
const resolver = 'https://doi.org/10.1234/Blue%2FWave.v2?source=library#abstract';
const ris = ['TY  - JOUR', 'ID  - wave', 'TI  - Wave heights', 'DO  - ' + resolver, 'ER  -', ''].join('\n');
const [fromRis] = JSON.parse(pandoc(ris, 'ris', 'csljson'));
const [fromBib] = JSON.parse(pandoc(importedBibtex(ris), 'bibtex', 'csljson'));
assert.equal(fromRis.DOI, resolver);
assert.equal(fromBib.DOI, '10.1234/Blue/Wave.v2');
console.log('Pandoc read the DOI resolver URL from RIS and the decoded DOI from BibTeX.');
