import assert from 'node:assert/strict';
import { svgFigure } from '../../src/diagram/export.js';
import { diagramFile, parseDiagram } from '../../src/diagram/model.js';
import { figureBoard } from '../../src/diagram/scene.js';
import { readSvgFile } from '../../src/diagram/svg-file.js';

const samples = {};
for (const fill of ['black', 'none', 'transparent', 'removed']) {
  const middle = fill === 'removed' ? '' : `<tspan fill="${fill}">Reserve</tspan>`;
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="65" viewBox="0 0 420 65">
    <text x="30" y="38" font-size="24"><tspan>Left</tspan>${middle}<tspan fill="#ff0000">Right</tspan></text>
  </svg>`;
  const result = await readSvgFile(new File([source], 'Labels.svg'), AbortSignal.timeout(5000));
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.notes, []);
  const saved = await diagramFile(result.project.pages[0]).text();
  const scene = figureBoard(parseDiagram(saved));
  const exported = svgFigure(scene, { title: 'Labels', transparent: true }, new Map(), { box: result.frame, regions: [] });
  samples[fill] = { source, exported };
}
console.log(JSON.stringify(samples));
