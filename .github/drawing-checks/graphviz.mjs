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
for (const attributes of [
  'penwidth=0, dir=none', 'penwidth=0, arrowhead=onormal', 'penwidth=0, arrowhead=odot',
  'penwidth=0, color=red, fillcolor=none', 'penwidth=0, dir=back, arrowtail=dot', 'penwidth=0, fillcolor=red',
  'penwidth=0, dir=none, label="Status"', 'penwidth=0, dir=both, arrowhead=odiamond, arrowtail=onormal',
  'color=transparent', 'color=none', 'color="#abcdef00"', 'color=none, dir=none',
  'color=none, dir=back', 'color=transparent, dir=both, arrowtail=dot', 'color=none, style=dashed',
  'color="transparent:transparent"', 'color=none, fillcolor=red, arrowhead=onormal',
  'color=none, fillcolor=red', 'color=none, dir=back, arrowtail=dot, fillcolor=red',
  // Dashed paths and solid markers let the reader check each layer separately.
  ...['color=transparent', 'color=none, fillcolor="#336699"', 'penwidth=0, fillcolor="#336699"',
    'color="#225577"'].flatMap(paint =>
    ['label=Status', 'xlabel=Side', 'headlabel=End, taillabel=Start', 'dir=back, arrowtail=dot',
      'dir=none, label=Solo', 'dir=both, arrowtail=diamond, label=Both'].map(style => paint + ', ' + style + ', style=dashed')),
  'color=transparent, label="Status"', 'color=transparent, xlabel="Status"',
  'color="transparent:red"', 'color="#12345680"', 'color="#123456", style=dashed',
]) {
  // Leave the two node boxes unpainted so only the edge can add visible ink.
  const source = `digraph { node [shape=box, color=transparent, label=""] A -> B [${attributes}] }`;
  const plan = planGraphvizDrawing(viz.renderJSON(source));
  assert.equal(plan.nodeCount, 2);
  const board = parseDiagram(await diagramFile(plan).text());
  const exported = svgFigure(figureBoard(board), { transparent: true, title: 'Edge' });
  samples.push({ source, exported, separate: attributes.endsWith('style=dashed'), edges: board.objects.filter(item => item.kind === 'edge').length });
}
stdout.write(JSON.stringify(samples));
