import assert from 'node:assert/strict';
import test from 'node:test';
import { maxDiagramObjects } from '../src/diagram/model.js';
import { readSvgFile } from '../src/diagram/svg-file.js';
import { svgRules } from '../src/diagram/svg-style.js';

function read(body, viewport = '') {
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" ' + viewport +
    ' fill="none" stroke="#123456" stroke-width="8">' + body + '</svg>';
  return readSvgFile(new File([source], 'Rulers.svg'), AbortSignal.timeout(10_000));
}

test('SVG widths follow each line direction under nested viewports, reflections and non-scaling strokes', async () => {
  const { project } = await read([
    '<defs><line id="ruler" x1="5" y1="30" x2="85" y2="30"/></defs>',
    '<use href="#ruler"/>',
    '<use href="#ruler" transform="translate(90 0) rotate(90)"/>',
    '<polyline points="10,60 40,60 80,60" transform="translate(90 0) scale(-1 1)"/>',
    '<path d="M10 90H90" vector-effect="non-scaling-stroke"/>',
    '<path d="M10 110H90" stroke-width="1"/>',
    '<path d="M10 130V180" stroke-width="10"/>',
  ].join(''), 'viewBox="0 0 120 320" preserveAspectRatio="none"');
  const [{ objects }] = project.pages;
  assert.deepEqual(objects.map(item => item.weight), [4, 16, 4, 8, 1, 16]);
  assert.ok(objects.every(item => item.kind === 'edge'));
});

test('SVG equal-length skew axes trigger an approximation notice and preserve perpendicular line width', async () => {
  const shape = '<line x1="20" y1="20" x2="70" y2="70"/>';
  const { project, notes } = await read('<g transform="matrix(1 .5 .5 1 0 0)">' +
    shape + '<line x1="20" y1="70" x2="70" y2="20"/>' +
    '<line x1="20" y1="80" x2="80" y2="80" vector-effect="non-scaling-stroke"/></g>');
  assert.deepEqual(notes.map(note => [note.code, note.count]), [['svgStroke', 2]]);
  const [along, across, fixed] = project.pages[0].objects;
  assert.ok(Math.abs(along.weight - 4) < 1e-8);
  assert.ok(Math.abs(across.weight - 12) < 1e-8);
  assert.equal(fixed.weight, 8);
  const rotated = await read('<g transform="rotate(20 50 50)">' + shape + '</g>');
  assert.deepEqual(rotated.notes, []);
  assert.ok(Math.abs(rotated.project.pages[0].objects[0].weight - 8) < 1e-8);
});

test('SVG bent and compound paths include closing segments and exclude jumps between subpaths', async () => {
  const { project } = await read('<g transform="scale(2 1)">' +
    '<path d="M10 10H50V30H10Z"/><path d="M10 40H50M80 80V100"/>' +
    '<path d="M10 70C20 70 40 70 50 70"/></g>');
  const [box, paths, curve] = project.pages[0].objects;
  assert.equal(box.weight, 8 * 2 * 120 / 200);
  assert.equal(paths.weight, 8 * 2 * 60 / 100);
  assert.equal(curve.weight, 8);
});

test('SVG styles keep complete declarations before a long blank or unfinished tail', () => {
  for (const tail of [' '.repeat(64_000), '.unfinished'.repeat(6000)]) {
    const rules = svgRules([{ body: 'rect{fill:blue}path{fill:red}' + tail }], assert.fail);
    assert.deepEqual(rules.map(rule => rule.fields[0][1]), ['blue', 'red']);
  }
});

test('a full SVG page opens, an oversized page fails cleanly, and the next import has fresh state', async () => {
  const line = '<path d="M15 30H90" transform="matrix(1 .4 .4 1 0 0)"/>';
  const full = await read(line.repeat(maxDiagramObjects));
  assert.equal(full.summary.edgeCount, maxDiagramObjects);
  assert.equal(full.notes[0].count, maxDiagramObjects);
  const over = await read(line.repeat(maxDiagramObjects + 1));
  assert.equal(over.issue.code, 'capacity');
  assert.equal(over.project, undefined);
  const next = await read('<path d="M15 30H90"/>');
  assert.deepEqual(next.notes, []);
  assert.equal(next.summary.edgeCount, 1);
  assert.equal(next.project.pages[0].objects[0].weight, 8);
});
