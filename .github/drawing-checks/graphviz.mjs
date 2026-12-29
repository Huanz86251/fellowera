import assert from 'node:assert/strict';
import { stdout } from 'node:process';
import { instance } from '@viz-js/viz';
import { svgFigure } from '../../src/diagram/export.js';
import { planGraphvizDrawing } from '../../src/diagram/graphviz-drawing.js';
import { diagramFile, parseDiagram } from '../../src/diagram/model.js';
import { figureBoard } from '../../src/diagram/scene.js';

const viz = await instance();
const samples = [];
for (const attributes of [
  'fillcolor=transparent', 'fillcolor=none', 'fillcolor="#ffaa0000"',
  'color=transparent', 'shape=ellipse, color="#12345600"', 'penwidth=0',
  'color="#123456"', 'fillcolor="#ffffff"',
]) {
  const source = `digraph { node [shape=box, style=filled, fillcolor="#297154", color="#304152"] A [${attributes}] }`;
  const plan = planGraphvizDrawing(viz.renderJSON(source));
  assert.equal(plan.nodeCount, 1);
  const board = parseDiagram(await diagramFile(plan).text());
  const exported = svgFigure(figureBoard(board), { transparent: true, title: 'Paint' });
  samples.push({ source, exported });
}
stdout.write(JSON.stringify(samples));
