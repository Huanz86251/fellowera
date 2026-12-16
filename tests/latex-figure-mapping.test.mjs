import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, rgb } from 'pdf-lib';
import { localTexCompiler } from './fixtures/latex-engine.mjs';
import { figureSource } from '../src/latex/authoring.js';
import { figureDestinationManifest, instrumentFigureProject } from '../src/latex/figureMapping.js';

await mkdir('.local', { recursive: true });
const output = await mkdtemp('.local/latex-figure-mapping-');
const compile = await localTexCompiler();

async function image(width, height) {
  const document = await PDFDocument.create();
  document.addPage([width, height]).drawRectangle({ x: 0, y: 0, width, height, color: rgb(0.12, 0.45, 0.7) });
  return new Uint8Array(await document.save());
}

const portrait = await image(240, 2400), wide = await image(480, 24);
const chapter = 'parts/results.tex';
const figure = figureSource('media/plot.pdf', 'Estuary measurements', '', 0.55, { fitPage: true });
const main = '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n\\vspace*{0.64\\textheight}\n\\input{parts/results}\n\\end{document}\n';
const base = { main: 'main.tex', files: { 'main.tex': main, [chapter]: 'Before the figure.\n\n' + figure + '\n\\par After the figure.\n', 'media/plot.pdf': portrait } };
const cases = [
  ['later-page-tall', base, 1],
  ['repeated-file', { ...base, files: { ...base.files, 'main.tex': main.replace('\\input{parts/results}', '\\input{parts/results}\n\\input{parts/results}') } }, 2],
  ['two-columns', { ...base, files: { ...base.files, 'main.tex': main.replace('{article}', '[twocolumn]{article}').replace('\\vspace*{0.64\\textheight}', '') } }, 1],
  ['tiny', { ...base, files: { ...base.files, [chapter]: base.files[chapter].replace('width=0.55', 'width=0.1'), 'media/plot.pdf': wide } }, 1],
  ['comment-and-bom', { ...base, files: { ...base.files, 'main.tex': '\ufeff% Original first-line comment\n' + main } }, 1],
  ['existing-driver-config', { ...base, files: { ...base.files, 'main.tex': main.replace('\\begin{document}', '\\AtBeginDocument{\\special{dvipdfmx:config C 0x0040}}\n\\begin{document}') } }, 1],
  ['copied-page-box', { ...base, files: { ...base.files, 'main.tex': main.replace('\\begin{document}', '\\newbox\\strataSavedPage\n\\AddToHook{shipout/before}{\\global\\setbox\\strataSavedPage=\\copy\\ShipoutBox}\n\\AddToHook{shipout/after}{\\RawShipout\\box\\strataSavedPage}\n\\begin{document}') } }, 0],
];
const run = (command, args) => execFileSync(command, args, { maxBuffer: 32 * 1024 * 1024 });

for (const [name, project, expectedInstances] of cases) test('XeLaTeX figure destinations preserve native layout: ' + name, async (t) => {
  const original = structuredClone(project);
  const plain = await compile(project.files);
  const prepared = instrumentFigureProject(project);
  const marked = await compile(prepared.files);
  assert.deepEqual(project, original);
  const manifest = figureDestinationManifest(marked.log, prepared);
  assert.equal(manifest.destinations.length, expectedInstances);
  const files = [output + '/' + name + '-plain.pdf', output + '/' + name + '-marked.pdf'];
  await writeFile(files[0], plain.pdf); await writeFile(files[1], marked.pdf);
  const destinations = run('pdfinfo', ['-dests', files[1]]).toString('utf8');
  const instancePages = [];
  for (const hint of manifest.destinations) {
    const rows = destinations.split('\n');
    const first = rows.find((line) => line.includes('"' + hint.top + '"'));
    const last = rows.find((line) => line.includes('"' + hint.bottom + '"'));
    assert(first && last, destinations);
    assert.equal(first.trim().split(/\s+/)[0], last.trim().split(/\s+/)[0]);
    instancePages.push(Number(first.trim().split(/\s+/)[0]));
  }
  if (expectedInstances === 2) assert.deepEqual(instancePages, [2, 3]);
  if (name === 'later-page-tall') assert.deepEqual(instancePages, [2]);
  if (name === 'copied-page-box') assert.equal((marked.log.match(/STRATAFIG:/g) || []).length, 2);
  const documents = await Promise.all([plain.pdf, marked.pdf].map((bytes) => PDFDocument.load(bytes)));
  const pages = documents[0].getPageCount();
  assert.equal(pages, documents[1].getPageCount());
  for (const document of documents) assert(document.getPages().every((page) => !page.node.get(PDFName.of('Annots'))));
  const words = files.map((file) => run('pdftotext', ['-bbox', '-enc', 'UTF-8', file, '-']).toString('utf8').match(/<page\b[^>]*>[\s\S]*?<\/page>/g));
  assert.deepEqual(words[0], words[1]);
  for (let page = 1; page <= pages; page++) {
    const rasters = files.map((file) => run('pdftoppm', ['-r', '144', '-singlefile', '-f', String(page), '-l', String(page), file]));
    assert(rasters[0].equals(rasters[1]), '144 dpi RGB pixels changed on page ' + page);
  }
  const receipt = { name, pages, instancePages, instances: expectedInstances, wordGeometryEqual: true, allPageRgbPixelsEqualAt144Dpi: true, noAddedAnnotations: true };
  await writeFile(output + '/' + name + '.json', JSON.stringify(receipt, null, 2) + '\n');
  t.diagnostic(JSON.stringify({ ...receipt, output }));
});
