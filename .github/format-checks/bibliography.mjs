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
