import assert from 'node:assert/strict';
import { stdout } from 'node:process';
import { instance } from '@viz-js/viz';
import { svgFigure } from '../../src/diagram/export.js';
import { planGraphmlDrawing } from '../../src/diagram/graphml-drawing.js';
import { graphmlDocument } from '../../src/diagram/graphml-write.js';
import { planGraphvizDrawing } from '../../src/diagram/graphviz-drawing.js';
import { diagramFile, parseDiagram, translateSelection } from '../../src/diagram/model.js';
import { figureBoard } from '../../src/diagram/scene.js';

async function reopen(plan) {
  assert.equal(plan.issue, undefined);
  return parseDiagram(await diagramFile(plan).text());
}

function render(board) {
  return svgFigure(figureBoard(board), { title: 'Membership', transparent: true });
}

const viz = await instance();
const cases = [];
for (const direction of ['TB', 'BT', 'LR', 'RL']) {
  for (const target of ['Member', 'Team']) {
    const fields = ['taillabel="one"', 'label="contains"', 'headlabel="many"'];
    for (let mask = 1; mask < 8; mask++) {
      const attributes = fields.filter((_, i) => mask & (1 << i)).join(', ');
      const source = `digraph { rankdir=${direction}; Team -> ${target} [${attributes}] }`;
      const original = await reopen(planGraphvizDrawing(viz.renderJSON(source)));
      const graphml = graphmlDocument(original.objects, 'Membership');
      const board = await reopen(planGraphmlDrawing(graphml));
      const destination = board.objects.find(item => item.label === target);
      const objects = translateSelection(board.objects, new Set([destination.id]), 64, 32);
      cases.push({ source, graphml, before: render(original), after: render(board), moved: render({ ...board, objects }) });
    }
  }
}
stdout.write(JSON.stringify(cases));
