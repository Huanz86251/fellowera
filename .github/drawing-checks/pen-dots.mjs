// Inkscape reports the visible extents of a drawing, including stroke caps.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { svgFigure } from '../../src/diagram/export.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';
import { figureBoard } from '../../src/diagram/scene.js';
import { readSvgFile } from '../../src/diagram/svg-file.js';
import { verifyPenRaster } from './pen-raster.mjs';

function bounds(input) {
  const output = execFileSync('inkscape', ['--pipe', '--query-x', '--query-y', '--query-width', '--query-height'],
    { input, encoding: 'utf8', timeout: 15_000, stdio: 'pipe' });
  return output.trim().split(/\s+/).map(Number);
}

const source = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120">
  <g fill="none" stroke="#105e24" stroke-width="12">
    <path d="M30 60h0" stroke-linecap="round"/>
    <line x1="80" y1="60" x2="80" y2="60" stroke-linecap="square"/>
    <path d="M130 60v0" stroke-linecap="butt"/>
    <path d="M180 60h24" stroke-linecap="round"/>
  </g>
</svg>`;
const expected = bounds(source);
assert.deepEqual(expected, [24, 54, 186, 12]);
assert.notDeepEqual(bounds(source.replace('M30 60h0', 'M32 60h0')), expected, 'Two-pixel movement went undetected');

const signal = AbortSignal.timeout(10_000);
const { project, frame, notes } = await readSvgFile(new File([source], 'Pen.svg'), signal);
assert.deepEqual(notes, []);
const packed = await packDrawingFile('project', [project], project.assets, undefined, signal);
const reopened = await openDrawingFile(new File([packed], 'Pen.strata-diagram'), signal);
const scene = figureBoard(reopened.entries[0].pages[0]);
const exported = svgFigure(scene, { title: 'Pen', transparent: true }, new Map(), { box: frame, regions: [] });
assert.deepEqual(bounds(exported), expected);
console.log('Inkscape matched the pen drawing bounds after saving and reopening, and detected a two-pixel movement.');
await verifyPenRaster(source, exported);
