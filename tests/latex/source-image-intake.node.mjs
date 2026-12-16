import assert from 'node:assert/strict';
import test from 'node:test';
import { applySourcePatches, fileByteLimit } from '../../src/latex/project.js';
import { figureAnchors, figurePlan, figureSnippet, generatedFigure } from '../../src/latex/figures.js';
import { prepareSourceImages, sourceImageGraphicx, sourceImagePlan } from '../../src/latex/sourceImageIntake.js';

const main = 'paper/report.tex';
const chapter = 'paper/chapters/results.tex';
const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNYq+sOAAKsASIyN1rmAAAAAElFTkSuQmCC', 'base64'));
const clipboard = new File([png], 'image.png', { type: 'image/png' });
const date = new Date(2026, 11, 6, 14);
const beginning = ['\\documentclass{article}', '\\begin{document}', '\\input{chapters/results}', '\\end{document}', ''].join('\r\n');

function project(source = '\\section{Results}\r\n🧪 Observed before after.\r\n') {
  return { main, files: { [main]: beginning, [chapter]: source } };
}

function location(source, piece) {
  const offset = source.indexOf(piece);
  assert.ok(offset >= 0);
  return { path: chapter, from: offset, to: offset };
}

test('preserves clipboard PNG bytes and CRLF, skips file, folder and label collisions and focuses the empty caption', async () => {
  const { images, other } = await prepareSourceImages([clipboard]);
  assert.deepEqual(other, []);
  assert.deepEqual(images[0].data, png);
  const input = project('\\section{Results}\r\n\\label{fig:paste-1206-2}\r\n🧪 Observed before after.\r\n');
  input.files['paper/figures/paste-1206-1.PNG'] = png;
  input.folders = ['paper/figures/paste-1206-3.png'];
  const source = input.files[chapter];
  const point = location(source, 'after.');
  const plan = sourceImagePlan(input, images, point, { clipboard: true, date });
  assert.deepEqual(Object.keys(plan.files), ['paper/figures/paste-1206-4.png']);
  assert.deepEqual(plan.files['paper/figures/paste-1206-4.png'], png);
  assert.equal(plan.assets[0].label, 'fig:paste-1206-4');
  assert.equal(plan.generated.replaceAll('\r\n', '').includes('\n'), false);
  const after = applySourcePatches({ ...input.files, ...plan.files }, plan.changes);
  assert.equal(after[chapter].slice(plan.range.from, plan.range.to), plan.generated);
  assert.equal(after[chapter].slice(0, plan.range.from), source.slice(0, point.from));
  assert.equal(after[chapter].slice(plan.range.to), source.slice(point.from));
  const argument = plan.assets[0].argument;
  assert.equal(after[chapter].slice(argument.from, argument.to), 'figures/paste-1206-4.png');
  assert.equal(after[chapter].slice(plan.caret - 9, plan.caret + 1), '\\caption{}');
  assert.equal(after[main], beginning);
});

test('uses the compiler directory of a separately compilable TeX root', async () => {
  const response = 'response/rebuttal.tex';
  const manuscript = ['\\documentclass{article}', '\\begin{document}', 'Reply here.', '\\end{document}', ''].join('\n');
  const draft = project();
  draft.files[response] = manuscript;
  const { images } = await prepareSourceImages([clipboard]);
  const offset = manuscript.indexOf('Reply here.');
  const plan = sourceImagePlan(draft, images, { path: response, from: offset, to: offset }, { clipboard: true, date });
  assert.equal(plan.main, response);
  assert.deepEqual(Object.keys(plan.files), ['response/figures/paste-1206-1.png']);
  assert.match(plan.generated, /\{figures\/paste-1206-1\.png\}/u);
  const files = applySourcePatches({ ...draft.files, ...plan.files }, plan.changes);
  const packageChange = sourceImageGraphicx({ ...draft, main: plan.main, files });
  assert.equal(packageChange.path, response);
  assert.ok(packageChange.patch);
  assert.equal(files[main], beginning);
});

test('keeps nonfigures separate, normalizes graphic extensions and allocates SVG original and rendered companion', async () => {
  const csv = new File(['station,value\nH,7'], 'notes.csv', { type: 'text/csv' });
  const mixed = await prepareSourceImages([new File([png], 'plot.PNG', { type: 'image/png' }), csv]);
  assert.deepEqual(mixed.other, [csv]);
  assert.equal(mixed.images[0].name, 'plot.png');
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
  const input = project();
  const source = input.files[chapter];
  const plan = sourceImagePlan(input, [...mixed.images, { name: 'plot.svg', format: 'svg', data: svg, companion: png }],
    location(source, 'after.'), { otherFiles: { 'notes.csv': await csv.text() } });
  assert.deepEqual(Object.keys(plan.files), [
    'paper/figures/plot.png', 'paper/figures/plot.svg', 'paper/figures/plot-render.png', 'paper/figures/notes.csv',
  ]);
  assert.deepEqual(plan.files['paper/figures/plot.svg'], svg);
  assert.deepEqual(plan.files['paper/figures/plot-render.png'], png);
  assert.equal(plan.files['paper/figures/notes.csv'], await csv.text());
  assert.deepEqual(plan.assets[1].members, ['paper/figures/plot.svg', 'paper/figures/plot-render.png']);
  assert.equal(plan.assets[1].label, 'fig:plot-2');
  assert.match(plan.generated, /\{figures\/plot-render\.png\}/u);
  assert.doesNotMatch(plan.generated, /notes\.csv|\.svg/u);
});

test('rejects oversized and mislabeled inputs before planning and rejects unsafe source contexts', async () => {
  const big = { name: 'too-large.png', type: 'image/png', size: fileByteLimit + 1, arrayBuffer() { assert.fail('An oversized file was read'); } };
  await assert.rejects(prepareSourceImages([big]), { code: 'source-image-file-limit', path: 'too-large.png' });
  await assert.rejects(prepareSourceImages([new File(['not PNG bytes'], 'wrong.png', { type: 'image/png' })]), { code: 'source-image-unsupported' });
  await assert.rejects(prepareSourceImages([new File([png], '../wrong.png', { type: 'image/png' })]), { code: 'source-image-unsafe-name' });
  const { images } = await prepareSourceImages([clipboard]);
  for (const source of ['% before after.\n', 'Text $before after$.\n', '\\newcommand{\\written}{before after.}\n',
    '\\begingroup\nbefore after.\n\\endgroup\n', '\\begin{verbatim}\nbefore after.\n\\end{verbatim}\n']) {
    assert.throws(() => sourceImagePlan(project(source), images, location(source, 'after')), { code: 'source-image-target' });
  }
  const input = project();
  const src = input.files[chapter];
  const middleOfEmoji = src.indexOf('🧪') + 1;
  const middleOfLineBreak = src.indexOf('\r\n') + 1;
  for (const offset of [middleOfEmoji, middleOfLineBreak]) {
    assert.throws(() => sourceImagePlan(input, images, { path: chapter, from: offset, to: offset }), { code: 'source-image-target' });
  }
  input.files['paper/figures'] = 'Occupied';
  assert.throws(() => sourceImagePlan(input, images, location(src, 'after.')), { code: 'source-image-folder-conflict' });
});

test('detects linked preamble packages and keeps a separate CRLF addition for hidden graphicx declarations', async () => {
  const input = project();
  const linked = 'paper/preamble/settings.tex';
  input.files[main] = beginning.replace('\\begin{document}', '\\input{preamble/settings}\r\n\\begin{document}');
  input.files[linked] = '\\usepackage[draft=false]{booktabs,graphicx}\r\n';
  assert.deepEqual(sourceImageGraphicx(input), { path: main, status: 'present' });
  const hidden = '% \\usepackage{graphicx}\r\n\\newcommand{\\unused}{\\RequirePackage{graphicx}}\r\n\\iffalse\r\n\\RequirePackage{graphicx}\r\n\\fi\r\n';
  input.files[linked] = hidden;
  assert.equal(sourceImageGraphicx(input).status, 'missing');
  const { patch } = sourceImageGraphicx(input);
  assert.equal(patch.insert, '\\usepackage{graphicx}\r\n');
  assert.equal(input.files[main].slice(patch.from, patch.to + 16), '\\begin{document}');
  input.files[linked] = hidden + 'Setup prose.\r\n';
  const { images } = await prepareSourceImages([clipboard]);
  const offset = input.files[linked].indexOf('Setup');
  assert.throws(() => sourceImagePlan(input, images, { path: linked, from: offset, to: offset }), { code: 'source-image-target' });
});

test('reopens both native figure placements and preserves the generated h placement, caption and CRLF on edit', async () => {
  const input = project();
  input.files[main] = beginning.replace('\\begin{document}', '\\usepackage{graphicx}\r\n\\begin{document}');
  const { images } = await prepareSourceImages([clipboard]);
  const plan = sourceImagePlan(input, images, location(input.files[chapter], 'after.'), { clipboard: true, date });
  const files = applySourcePatches({ ...input.files, ...plan.files }, plan.changes);
  const opened = { ...input, files };
  const h = generatedFigure(opened, { path: chapter, line: plan.line });
  assert.equal(h.placement, 'h');
  assert.equal(h.caption, '');
  assert.equal(h.label, 'fig:paste-1206-1');
  assert.equal(h.width, 0.8);
  assert.equal(h.newline, '\r\n');
  assert.equal(figureAnchors(opened).get(chapter + ':' + (h.line + 2)).asset, h.asset);
  assert.equal(figureSnippet(h.relative, h.caption, h.label, h.width, '', { captionMode: h.captionMode, fitPage: h.fitPage, placement: h.placement })
    .replaceAll('\n', h.newline), h.raw);
  const resized = figurePlan(opened, { ...h, width: 0.64 }, null, h);
  assert.equal(resized.snippet, h.raw.replace('width=0.8', 'width=0.64'));
  const captioned = figurePlan(opened, { ...h, caption: 'Observed & signed' }, null, h);
  assert.equal(captioned.snippet, h.raw.replace('\\caption{}', '\\caption{Observed \\& signed}'));
  const unsafe = { ...opened, files: { ...files, [chapter]: files[chapter].replace('width=', 'angle=90,width=') } };
  assert.equal(generatedFigure(unsafe, { path: chapter, line: plan.line }), null);
  const oldSnippet = figureSnippet(h.relative, 'Classic caption', 'fig:classic', 0.8);
  const legacy = { ...opened, files: { ...files, [chapter]: oldSnippet + '\nExisting prose.' } };
  const htbp = generatedFigure(legacy, { path: chapter, line: 4 });
  assert.equal(htbp.placement, 'htbp');
  assert.equal(figurePlan(legacy, htbp, null, htbp).snippet, oldSnippet);
  assert.throws(() => figurePlan(legacy, { ...htbp, caption: '' }, null, htbp), /Add a caption/u);
});
