import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { unpackTarGz } from 'glyphtex-engine';
import { PDFDocument, rgb } from 'pdf-lib';
import { compiledReferences, instrumentReferenceProject } from '../src/latex/compiledReferences.js';
import { observeExternalReferences } from '../src/latex/externalReferenceProof.js';
import { formattedReferencePlan, referenceCommand, referenceRows, referenceStyles } from '../src/latex/referenceTools.js';
import { formattedReferenceIssue } from '../src/latex/referenceFormatBuild.js';
import { glyphtexRuntime } from '../src/latex/runtime-config.js';
import { localTexCompiler } from './fixtures/latex-engine.mjs';

await mkdir('.local', { recursive: true });
const output = await mkdtemp('.local/latex-reference-compilation-');
const compile = await localTexCompiler();
const article = (preamble, body) => '\\documentclass{article}\n' + preamble + '\n\\begin{document}\n' + body + '\n\\end{document}\n';
const project = (source, files = {}, main = 'main.tex') => ({ main, engine: 'xelatex', files: { [main]: source, ...files } });
const asset = await PDFDocument.create();
asset.addPage([120, 30]).drawRectangle({ x: 0, y: 0, width: 120, height: 30, color: rgb(0.2, 0.6, 0.8) });
const assetBytes = new Uint8Array(await asset.save());
const xrPack = Object.fromEntries([...(await unpackTarGz(await readFile('public/' + glyphtexRuntime + 'companion-references.tar.gz')))]
  .map(([name, bytes]) => ['paper/' + name, bytes]));
const attachedAuxiliary = 'archive/nested-and-deliberately-long-companion-data-directory-for-thesis-evidence/out';
const cases = [
  ['same-name-parent-and-main', project(article('', '\\input{chapter}\n\\input{../chapter}'), {
    'paper/chapter.tex': '\\section{Inner chapter}\\label{sec:inner}',
    'chapter.tex': '\\section{Outer chapter}\\label{sec:outer}',
  }, 'paper/main.tex'), (proof) => {
    assert.deepEqual(proof.rows.map(({ name, path }) => ({ name, path })), [
      { name: 'sec:inner', path: 'paper/chapter.tex' }, { name: 'sec:outer', path: 'chapter.tex' },
    ]);
  }],
  ['inactive-branches', project(article('\\newcommand{\\future}{\\section{Future}\\label{sec:ghost}}',
    '\\section{Actual}\\label{sec:live}\n\\iffalse\\input{hidden}\\fi'), { 'hidden.tex': '\\label{sec:live}' }), (proof, rows) => {
    assert.deepEqual(proof.rows.map(({ name }) => name), ['sec:live']);
    assert.equal(rows.find(({ confirmed }) => confirmed).duplicate, false);
    assert.equal(rows.find(({ name }) => name === 'sec:ghost').confirmed, false);
  }],
  ['changed-counter', project(article('\\newcommand{\\switchcounter}{\\refstepcounter{table}}',
    '\\begin{equation}\nx=1\\switchcounter\\label{eq:wrong}\n\\end{equation}')), (proof, rows) => {
    assert.equal(proof.rows[0].counter, 'table');
    assert.equal(rows.find(({ confirmed }) => confirmed).type, 'label');
    assert.equal(rows.find(({ confirmed }) => confirmed).bindingChanged, true);
  }],
  ['dynamic-macro-key', project(article('\\newcommand{\\target}[1]{\\section{#1}\\label{sec:\\thesection}}',
    '\\target{Dynamic target}')), (proof, rows) => {
    assert.equal(proof.rows[0].name, 'sec:1');
    assert.equal(rows.find(({ confirmed }) => confirmed).name, 'sec:1');
    assert.equal(rows.find(({ confirmed }) => confirmed).number, '1');
  }],
  ['included-auxiliary', project(article('', '\\section{Main}\\label{sec:main}\n\\include{parts/chapter}'),
    { 'paper/parts/chapter.tex': '\\section{Chapter}\\label{sec:chapter}' }, 'paper/main.tex'), (proof) => {
    assert.deepEqual(proof.rows.map(({ name }) => name), ['sec:main', 'sec:chapter']);
    assert.equal(proof.rows[1].path, 'paper/parts/chapter.tex');
    assert.equal(proof.rows[1].page, '2');
  }],
  ['labels-in-moving-titles', project(article('',
    '\\section{A title \\label{sec:inside}}\n\\begin{figure}[htbp]\n\\centering\\rule{60pt}{20pt}\n\\caption{A caption \\label{fig:inside}}\n\\end{figure}')), (proof) => {
    assert.deepEqual(proof.rows.map(({ name }) => name), ['sec:inside', 'fig:inside']);
    assert.equal(proof.rows[1].counter, 'figure');
  }],
  ['package-label-hooks', project(article('\\usepackage{hyperref,cleveref}',
    '\\begin{equation}x=2\\label[equation]{eq:optional}\\end{equation}\n\\cref{eq:optional}.')), (proof) => {
    assert(proof.rows.some(({ name, counter }) => name === 'eq:optional' && counter === 'equation'));
    assert(!proof.rows.some(({ name }) => name.endsWith('@cref')));
  }],
  ['bom-and-roman-pages', project('\ufeff% Initial comment\n' + article('',
    '\\pagenumbering{roman}\n\\section{Roman page}\\label{sec:roman}')), (proof) => {
    assert.equal(proof.rows[0].page, 'i');
    assert.equal(proof.rows[0].number, '1');
  }],
  ['late-user-label-hook', project(article('\\AddToHookWithArguments{label}[test-counter]{\\refstepcounter{table}}',
    '\\section{Source section}\\label{sec:changed}')), (proof) => {
    assert.equal(proof.rows[0].counter, 'table');
    assert.equal(proof.rows[0].number, '1');
  }],
  ['parent-folder-resources', project(article('\\usepackage{graphicx}',
    '\\input{../notes/outside}\n\\begin{figure}[htbp]\\centering\\includegraphics{../media/plot.pdf}\\caption{Parent resource}\\label{fig:outside}\\end{figure}'),
    { 'notes/outside.tex': '\\section{Outside resources}\\label{sec:outside}', 'media/plot.pdf': assetBytes }, 'paper/main.tex'), (proof) => {
    assert.deepEqual(proof.rows.map(({ name }) => name), ['sec:outside', 'fig:outside']);
    assert.equal(proof.rows[0].path, 'notes/outside.tex');
  }],
  ['executed-external-references', project(article(
    '\\usepackage{xr-hyper}\\usepackage{hyperref}\n\\newcommand{\\archivepath}{../' + attachedAuxiliary + '}\n'
      + '\\newcommand{\\prefix}{Archive:}\n\\externaldocument[\\prefix][nocite]{\\archivepath}[external.pdf]\n'
      + '\\iffalse\\externaldocument[Hidden:]{\\archivepath}\\fi',
    'The native location is section \\ref{Archive:results} on page \\pageref{Archive:results}.'),
  { ...xrPack, [attachedAuxiliary + '.aux']: '\\newlabel{results}{{14}{ix}{Archived results}{section.14}{}}\n'
      + '\\newlabel{results@cref}{{[section][14][]14}{[9][9][]ix}{}{}{}}\n' }, 'paper/main.tex'),
  (_proof, _rows, observation) => {
    assert(observation.complete);
    assert.deepEqual(observation.files, [attachedAuxiliary + '.aux']);
    assert.deepEqual(observation.labels.map(({ name, number, page, destination, packageMetadata }) => [name, number, page, destination, packageMetadata]),
      [['Archive:results', '14', 'ix', 'external.pdf', false], ['Archive:results@cref', '[section][14][]14', '[9][9][]ix', 'external.pdf', true]]);
  }],
];
const run = (command, args) => execFileSync(command, args, { maxBuffer: 32 * 1024 * 1024 });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('uses current native formatting tuples and preserves custom named ranges in the prepared PDF', async () => {
  const body = [
    '\\section{Instrument check}\\label{literal@cref}',
    ...['one', 'two', 'three'].map((key, index) => '\\begin{equation}x=' + (index + 1) + '\\label{eq:' + key + '}\\end{equation}'),
    'Confirmed identities.',
  ];
  const main = article('\\usepackage{amsmath,hyperref,cleveref}\n\\crefname{equation}{identity}{identities}', body.join('\n'));
  const original = project(main);
  async function build(document) {
    const prepared = instrumentReferenceProject(document);
    const outcome = await compile(prepared.files, document.main);
    const proof = compiledReferences({ ...outcome.referencesAux, epoch: prepared.epoch }, prepared.record, document);
    assert(proof?.complete);
    return { project: document, issues: [], result: { project: document, references: proof, log: outcome.log }, pdf: outcome.pdf };
  }
  const baseline = await build(original);
  assert.deepEqual(baseline.result.references.formats, { equation: true, named: true });
  const rows = referenceRows(original, new Map(), baseline.result);
  const entries = ['eq:three', 'eq:one', 'eq:two'].map((name) => rows.find((row) => row.name === name));
  assert(entries.every(({ equation, namedType }) => equation && namedType === 'equation'));
  assert.equal(rows.find(({ name }) => name === 'literal@cref').number, '1');
  assert(!rows.some(({ name }) => name === 'eq:one@cref'));
  assert.equal(referenceCommand(entries, 'number'), '\\ref{eq:three}, \\ref{eq:one}, \\ref{eq:two}');
  const style = referenceStyles(entries, original, baseline.result, original.main).find(({ id }) => id === 'named');
  assert.equal(style.package, null);
  const at = main.indexOf('Confirmed identities.') + 'Confirmed identities'.length;
  const plan = formattedReferencePlan(original, { path: original.main, from: at, to: at, line: main.slice(0, at).split('\n').length }, entries, style);
  assert.equal(plan.packageChange, undefined);
  assert.equal(plan.command, '\\cref{eq:three,eq:one,eq:two}');
  const trial = await build(plan.draft);
  assert.equal(formattedReferenceIssue(plan, trial), null);
  const pdf = output + '/named-reference-range.pdf';
  await writeFile(pdf, trial.pdf);
  const text = run('pdftotext', [pdf, '-']).toString('utf8').replace(/\s+/g, ' ');
  assert.match(text, /Confirmed identities identities \(1\) to \(3\)\./);
  assert(!text.includes('??'));
});

for (const [name, data, verify] of cases) test('native reference recording preserves the document: ' + name, async (t) => {
  const original = structuredClone(data);
  const plain = await compile(data.files, data.main);
  const prepared = instrumentReferenceProject(data);
  const recorded = await compile(prepared.files, data.main);
  assert.deepEqual(data, original);
  recorded.referencesAux.epoch = prepared.epoch;
  const proof = compiledReferences(recorded.referencesAux, prepared.record, data);
  assert(proof?.complete, JSON.stringify(recorded.referencesAux));
  const rows = referenceRows(data, new Map(), { project: data, references: proof, log: recorded.log });
  await writeFile(output + '/' + name + '-aux.json', JSON.stringify(recorded.referencesAux, null, 2));
  await writeFile(output + '/' + name + '.log', recorded.log);
  const observed = observeExternalReferences(recorded, prepared.epoch, data.main);
  verify(proof, rows, observed.externalObservation);
  const files = [output + '/' + name + '-plain.pdf', output + '/' + name + '-recorded.pdf'];
  await writeFile(files[0], plain.pdf); await writeFile(files[1], recorded.pdf);
  const pages = (await PDFDocument.load(plain.pdf)).getPageCount();
  assert.equal(pages, (await PDFDocument.load(recorded.pdf)).getPageCount());
  const words = files.map((file) => run('pdftotext', ['-bbox', '-enc', 'UTF-8', file, '-']).toString('utf8').match(/<page\b[^>]*>[\s\S]*?<\/page>/g));
  assert.deepEqual(words[0], words[1]);
  for (let page = 1; page <= pages; page++) {
    const rasters = files.map((file) => run('pdftoppm', ['-r', '144', '-singlefile', '-f', String(page), '-l', String(page), file]));
    assert(rasters[0].equals(rasters[1]), 'RGB pixels changed on page ' + page);
    if (name === 'parent-folder-resources') assert(rasters[1].includes(Buffer.from([51, 153, 204, 51, 153, 204])), 'The actual parent-folder PDF asset must render.');
  }
  const result = { name, pages, plainPdfSha256: hash(plain.pdf), recordedPdfSha256: hash(recorded.pdf),
    wordGeometryEqual: true, allPageRgbPixelsEqualAt144Dpi: true, references: proof.rows };
  await writeFile(output + '/' + name + '.json', JSON.stringify(result, null, 2) + '\n');
  t.diagnostic(JSON.stringify({ name, pages, labels: proof.rows.map(({ name }) => name), output }));
});

test('does not treat an includeonly chapter auxiliary from an earlier run as current source execution', async (t) => {
  const main = article('', '\\include{parts/a}\n\\include{parts/b}');
  const data = project(main, { 'parts/a.tex': '\\section{Current chapter}\\label{sec:a}',
    'parts/b.tex': '\\section{Earlier chapter}\\label{sec:b}' });
  const first = instrumentReferenceProject(data);
  const full = await compile(first.files);
  const earlier = compiledReferences({ ...full.referencesAux, epoch: first.epoch }, first.record, data);
  assert(earlier?.complete);
  assert.deepEqual(earlier.rows.map(({ name }) => name), ['sec:a', 'sec:b']);
  const revised = { ...data, files: { ...data.files,
    'main.tex': main.replace('\\begin{document}', '\\includeonly{parts/a}\n\\begin{document}'),
    'parts/b.tex': '\\section{Changed chapter}\\label{sec:new-b}',
  } };
  const next = instrumentReferenceProject(revised);
  assert.equal(next.record, first.record); assert.notEqual(next.epoch, first.epoch);
  const partial = await compile(next.files, revised.main, { retainOutputs: true });
  const context = { ...partial.referencesAux, epoch: next.epoch };
  assert(JSON.stringify(context.files).includes(first.epoch), 'The regression must actually retain the old chapter auxiliary.');
  const proof = compiledReferences(context, next.record, revised);
  assert(proof?.complete);
  assert.deepEqual(proof.rows.map(({ name }) => name), ['sec:a']);
  const rows = referenceRows(revised, new Map(), { project: revised, references: proof, log: partial.log });
  assert.equal(rows.find(({ name }) => name === 'sec:new-b').confirmed, false);
  assert(!rows.some(({ name, confirmed }) => name === 'sec:b' && confirmed));
  await writeFile(output + '/includeonly-aux.json', JSON.stringify(context, null, 2));
  await writeFile(output + '/includeonly.pdf', partial.pdf);
  const collision = { ...revised, files: { ...revised.files,
    'main.tex': revised.files['main.tex'].replace('\\begin{document}', '\\begin{document}\nReference \\ref{sec:b}.'),
    'parts/a.tex': '\\section{Current chapter}\\label{sec:b}',
  } };
  const last = instrumentReferenceProject(collision);
  const duplicated = await compile(last.files, collision.main, { retainOutputs: true });
  const duplicateContext = { ...duplicated.referencesAux, epoch: last.epoch };
  const duplicateProof = compiledReferences(duplicateContext, last.record, collision);
  assert(duplicateProof?.complete);
  assert.equal(duplicateProof.rows.find(({ name }) => name === 'sec:b').duplicate, true);
  const target = referenceRows(collision, new Map(), { project: collision, references: duplicateProof, log: duplicated.log })
    .find(({ confirmed, name }) => confirmed && name === 'sec:b');
  assert(target?.duplicate); assert.equal(target.number, ''); assert.equal(target.page, '');
  assert.throws(() => referenceCommand([target]), /unambiguous/);
  await writeFile(output + '/includeonly-duplicate.pdf', duplicated.pdf);
  await writeFile(output + '/includeonly-duplicate-aux.json', JSON.stringify(duplicateContext, null, 2));
  assert(run('pdftotext', [output + '/includeonly-duplicate.pdf', '-']).toString().includes('Reference 2.'));
  const swapped = { ...collision, files: { ...collision.files,
    'main.tex': collision.files['main.tex'].replace('\\include{parts/a}\n\\include{parts/b}', '\\include{parts/b}\n\\include{parts/a}'),
  } };
  const reordered = instrumentReferenceProject(swapped);
  const reorderedOutput = await compile(reordered.files, swapped.main, { retainOutputs: true });
  const reorderedProof = compiledReferences({ ...reorderedOutput.referencesAux, epoch: reordered.epoch }, reordered.record, swapped);
  assert(reorderedProof?.complete);
  assert.equal(reorderedProof.rows.find(({ name }) => name === 'sec:b').duplicate, true);
  const resolved = { ...revised, files: { ...revised.files, 'main.tex': main } };
  const restored = instrumentReferenceProject(resolved);
  const restoredOutput = await compile(restored.files, resolved.main, { retainOutputs: true });
  const restoredProof = compiledReferences({ ...restoredOutput.referencesAux, epoch: restored.epoch }, restored.record, resolved);
  assert(restoredProof?.complete);
  assert.deepEqual(restoredProof.duplicateKeys, []);
  const usable = referenceRows(resolved, new Map(), { project: resolved, references: restoredProof, log: restoredOutput.log })
    .find(({ name, confirmed }) => name === 'sec:a' && confirmed);
  assert.equal(usable.number, '1'); assert.equal(usable.duplicate, false);
  assert.equal(referenceCommand([usable]), '\\ref{sec:a}');
  t.diagnostic(JSON.stringify({ output, currentLabels: proof.rows.map(({ name }) => name), retainedEarlierEpoch: first.epoch }));
});
