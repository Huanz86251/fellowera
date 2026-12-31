import assert from 'node:assert/strict';
import test from 'node:test';
import { bibliographyCleanupCandidates, unusedBibliographyFiles } from '../../src/latex/bibliography-cleanup.js';
import { bibliographyFieldComparison, bibliographyFieldGroups } from '../../src/latex/bibliographyReuse.js';
import { bibliographyKeyBindings, bibtexBlocks, bibtexFieldLiteral, validBibtexFieldExpression } from '../../src/latex/bibtexEntries.js';
import { referenceDefinitions } from '../../src/latex/authoring.js';

const main = 'paper.tex';
const path = 'refs.bib';
const unused = '@misc{spare, title={Other}}';
const record = '@misc{eastshore, title={Tides}}';

test('cleanup protects continued keys and wildcard citations across CR, LF and CRLF files', () => {
  for (const newline of ['\r', '\n', '\r\n']) {
    const source = ['\\documentclass{article}', '\\begin{document}', '\\cite{east% continued', '  shore}',
      '\\bibliography{refs}', '\\end{document}'].join(newline);
    const library = [record, unused, ''].join(newline);
    const project = { main, files: { [main]: source, [path]: library } };
    const candidates = bibliographyCleanupCandidates(project);
    assert.deepEqual(candidates.map(row => row.key), ['spare']);
    assert.throws(() => unusedBibliographyFiles(project, [{ path, key: 'eastshore' }]), /current bibliography audit/);
    const { files, removals } = unusedBibliographyFiles(project, candidates);
    assert.equal(files[path], library.replace(unused, ''));
    assert.deepEqual(removals, [{ path, key: 'spare', line: 2 }]);
    project.files[main] = source.replace(/\\cite\{[^}]+\}/, '\\nocite % all {records}' + newline + '  {*}');
    assert.deepEqual(bibliographyCleanupCandidates(project), []);
  }
});

test('mixed BibTeX line endings preserve key, alias and field offsets and diagnostic lines', () => {
  const library = '% Header\r@comment archived records\r\n' + record + '\n' +
    '@misc{coast,\r% description\r title={High\rTide},\r\n ids={oldkey} % alias\r}\r';
  const [, coast] = bibtexBlocks(library);
  assert.deepEqual(referenceDefinitions({ [path]: library }).map(({ name, line }) => [name, line]),
    [['eastshore', 3], ['coast', 4]]);
  const bindings = [...bibliographyKeyBindings(library)];
  assert.deepEqual(bindings.map(binding => binding.key), ['eastshore', 'coast', 'oldkey']);
  for (const { from, key } of bindings) assert.equal(library.slice(from, from + key.length), key);
  const [title] = coast.fields;
  assert.equal(bibtexFieldLiteral(title).contents, 'High\rTide');
  assert.equal(library.slice(title.valueFrom, title.valueFrom + title.value.length), title.value);
  assert.ok(validBibtexFieldExpression({ value: '{Coast} % note\r # "line"' }));
  assert.equal(validBibtexFieldExpression({ value: '{Coast} % note\r #' }), false);
  assert.throws(() => bibtexBlocks(library + '@article missing'), /BibTeX line 10: Expected/);
});

test('reused bibliography fields follow the next field’s own break and indentation', () => {
  const incoming = { prefix: '@misc{', proposed: 'incoming', suffix: ',year={2026}}' };
  for (const separator of ['\r  ', '\n\t', '\r\n  ', ' ']) {
    const library = '% Header\r\n@misc{coast,' + separator + 'title={Tides}}';
    const match = { ...bibtexBlocks(library)[0], path };
    const comparison = bibliographyFieldComparison({ files: { [path]: library } }, incoming, match);
    const [change] = bibliographyFieldGroups(comparison, ['year']);
    assert.equal(change.from, library.indexOf('title'));
    assert.equal(change.saved, 'year = {2026},' + separator);
  }
});
