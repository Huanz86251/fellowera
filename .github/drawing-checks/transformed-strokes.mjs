// Compare the imported figure after a native save with resvg's raster of the
// original SVG. This also catches width changes in serialization and export.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { svgFigure } from '../../src/diagram/export.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';
import { figureBoard } from '../../src/diagram/scene.js';
import { readSvgFile } from '../../src/diagram/svg-file.js';

const { Resvg } = createRequire(new URL('../quality/package.json', import.meta.url))('@resvg/resvg-js');
const signal = AbortSignal.timeout(30_000);

function raster(svg) {
  const image = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
  assert.deepEqual([image.width, image.height], [240, 180]);
  return image.pixels;
}

function compare(before, after) {
  let original = 0, saved = 0, error = 0;
  for (let i = 3; i < before.length; i += 4) {
    original += before[i];
    saved += after[i];
    error += Math.abs(before[i] - after[i]);
  }
  assert.ok(original > 255 * 300, 'The reference line must be visible');
  return { area: Math.abs(original - saved) / original, error: error / original };
}

const instruments = [
  '<line x1="20" y1="20" x2="100" y2="20"/>',
  '<path d="M20 20V80"/>',
  '<polyline points="20,20 90,80"/>',
];
const transforms = [
  'scale(2 .5)', 'translate(40 0) scale(.5 2)', 'matrix(1 .4 .4 1 0 0)',
  'matrix(-1 .4 .4 -1 160 120)', 'matrix(1 0 .5 1 0 0)', 'rotate(30 60 60)',
];
for (const transform of transforms) {
  for (const instrument of instruments) {
    const description = transform + ' ' + instrument;
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180">' +
      '<g fill="none" stroke="#126044" stroke-width="8" transform="' + transform + '">' + instrument + '</g></svg>';
    const { project, frame, notes } = await readSvgFile(new File([source], 'Instrument.svg'), signal);
    const packed = await packDrawingFile('project', [project], project.assets, undefined, signal);
    const reopened = await openDrawingFile(new File([packed], 'Instrument.strata-diagram'), signal);
    const scene = figureBoard(reopened.entries[0].pages[0]);
    const exported = svgFigure(scene, { title: 'Instrument', transparent: true }, new Map(), { box: frame, regions: [] });
    const reference = raster(source);
    const { area, error } = compare(reference, raster(exported));
    const aligned = transform.includes('scale') && !instrument.startsWith('<polyline');
    // The editor has a single stroke width. Skewed caps cannot be represented
    // exactly, so bound the lost ink and the total spatial error separately.
    assert.ok(area < .02 && error < .08, description + ' ' + JSON.stringify({ area, error }));
    if (aligned) assert.equal(error, 0, description);
    if (transform.startsWith('matrix')) assert.ok(notes.some(note => note.code === 'svgStroke'), description);
    if (transform.startsWith('rotate')) assert.deepEqual(notes, []);
    const thin = source.replace('stroke-width="8"', 'stroke-width="4"');
    assert.ok(compare(reference, raster(thin)).area > .4, 'Missed a halved stroke: ' + description);
  }
}
console.log('resvg verified 18 transformed strokes after native save and detected all 18 thinner controls.');
