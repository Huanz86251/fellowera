import assert from 'node:assert/strict';
import { stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { instance } from '@viz-js/viz';
import { planGraphvizDrawing } from '../../src/diagram/graphviz-drawing.js';
import { diagramFile, parseDiagram } from '../../src/diagram/model.js';

const viz = await instance();
for (const { source, labels, relations, links } of await json(stdin)) {
  const plan = planGraphvizDrawing(viz.renderJSON(source));
  assert.equal(plan.groupCount, 1, source);
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const frame = objects.find(item => item.groupFrame);
  const cells = objects.filter(item => item.kind === 'shape' && !item.groupFrame && item.groupIds?.includes(frame.id));
  assert.deepEqual(cells.map(item => item.label), labels, source);
  for (const [i, j, side] of relations) {
    const a = cells[i];
    const b = cells[j];
    if (side === 'left') assert.ok(a.x + a.width <= b.x + 0.1, source);
    else assert.ok(a.y + a.height <= b.y + 0.1, source);
  }
  const names = new Map(objects.map(item => [item.id, item.label]));
  const edges = objects.filter(item => item.kind === 'edge');
  assert.deepEqual(Object.fromEntries(edges.map(item =>
    [item.label, [names.get(item.from.port.id), names.get(item.to.port.id)]])), links, source);
}
