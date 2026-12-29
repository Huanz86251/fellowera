// Export the editable objects at the source viewport, without automatic cropping.
import assert from 'node:assert/strict';
import { readSvgFile } from '../../src/diagram/svg-file.js';
import { figureBoard } from '../../src/diagram/scene.js';
import { svgFigure } from '../../src/diagram/export.js';

const drawings = {
  'inline styles': `
    <style>.Tile { fill: #1c783d ! important }</style>
    <rect x="10" y="20" width="90" height="65" fill="red" style="/* sample */ fill:#1c783d /* green */"/>
    <rect x="110" y="20" width="90" height="65" class="Tile" style="fill:red"/>
    <g fill="#1c783d"><rect x="210" y="20" width="90" height="65" fill="INHERIT"/></g>`,
  'nested series and hidden drafts': `
    <style>
      .chart > .series rect { fill: #1c783d }
      .chart > .series .draft { display: none }
      .chart > .series > rect { fill: #aa0000 }
    </style>
    <g class="chart"><g class="series"><g class="series">
      <rect x="10" y="20" width="90" height="65" fill="#aa0000"/>
      <rect x="110" y="20" width="90" height="65" class="draft"/>
    </g></g></g>`,
  'hidden overlays': `
    <rect x="10" y="20" width="290" height="65" fill="#1c783d"/>
    <g style="display: NoNe"><rect x="10" y="20" width="50" height="65" fill="red"/></g>
    <rect x="65" y="20" width="50" height="65" fill="red" opacity="-0.5"/>
    <rect x="120" y="20" width="50" height="65" fill="red" fill-opacity="-35%"/>
    <rect x="175" y="20" width="50" height="65" fill="rgba(255,0,0,-0.5)"/>
    <g visibility="hidden"><rect x="230" y="20" width="50" height="65" fill="#0376ca" visibility="VISIBLE"/></g>`,
  'referenced symbols': `
    <defs><symbol id="Badge" viewBox="10 10 50 50">
      <rect x="10" y="10" width="46" height="42" fill="currentColor"/>
    </symbol></defs>
    <g color="#aa1199"><use xlink:href="#Badge" x="36" y="22" width="120" height="76" color="INHERIT"/></g>
    <use xlink:href="#Badge" x="190" y="30" width="84" height="84" color="#235776"/>`,
  'nested viewport': `
    <svg x="42" y="15" width="160" height="90" viewBox="10 0 100 100">
      <rect x="10%" y="20%" width="84%" height="65%" fill="#3399cc"/>
    </svg>`,
  'physical units and transforms': `
    <rect x="1cm" y=".3in" width="5pc" height="27pt" fill="#775511"/>
    <path d="M0 0h28v16h-28Z" transform="translate (35 102) scale (1.5)" fill="#1c783d"/>
    <g transform="translate(166,26) rotate(17,50,40) scale(1.2)">
      <rect x="15" y="20" width="96" height="65" fill="#3399cc"/>
    </g>`,
  'caps and joins': `
    <g fill="none" stroke="#345678" stroke-width="12">
      <path d="M20 110H90V20"/>
      <polyline points="120,110 150,24 180,110" style="stroke-linecap:square; stroke-linejoin:bevel"/>
      <path d="M210 110Q240 20 250 110L290 20" stroke-linecap="round" stroke-miterlimit="1.5"/>
    </g>`,
  'curves and strokes': `
    <path d="M50 18Q275 127 29 116Z" fill="#a59833" stroke="#332633" stroke-width="4" stroke-linejoin="round"/>
    <path d="M76 80H190V20L258 120" fill="none" stroke="#3399cc" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>`,
};
const samples = [];
for (const [name, content] of Object.entries(drawings)) {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="320" height="160">${content}</svg>`;
  const result = await readSvgFile(new File([source], name + '.svg'), AbortSignal.timeout(5000));
  assert.equal(result.issue, undefined, name);
  assert.deepEqual(result.notes, [], name);
  const scene = figureBoard(result.project.pages[0]);
  const exported = svgFigure(scene, { title: name, transparent: true }, new Map(), { box: result.frame, regions: [] });
  samples.push({ name, source, exported });
}
console.log(JSON.stringify(samples));
