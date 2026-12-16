import assert from 'node:assert/strict';
import test from 'node:test';
import { readDrawioFile } from '../src/diagram/drawio-file.js';
import { readDxfFile } from '../src/diagram/dxf-file.js';
import { readGraphmlFile } from '../src/diagram/graphml-file.js';
import { planMermaidFlow } from '../src/diagram/mermaid-flow.js';
import { boxItem, diagramFile, duplicateSelection, maxDiagramObjects, parseDiagram } from '../src/diagram/model.js';

const signal = new AbortController().signal;

function flowSource(nodes, direction = 'TD') {
  const lines = Array.from({ length: nodes - 1 }, (_, index) =>
    'N' + index + '[Step ' + index + '] --> N' + (index + 1) + '[Step ' + (index + 1) + ']');
  return ['flowchart ' + direction, ...lines].join('\n');
}

function graphmlSource(nodes, connect = false) {
  const boxes = Array.from({ length: nodes }, (_, index) => '<node id="n' + index + '"/>');
  const links = connect ? Array.from({ length: nodes - 1 }, (_, index) =>
    '<edge source="n' + index + '" target="n' + (index + 1) + '"/>') : [];
  return '<graphml xmlns="http://graphml.graphdrawing.org/xmlns"><graph edgedefault="directed">' +
    boxes.join('') + links.join('') + '</graph></graphml>';
}

function drawioSource(nodes) {
  const cells = Array.from({ length: nodes }, (_, index) => '<mxCell vertex="1" id="n' + index + '" parent="1" value="Step ' + index + '">' +
    '<mxGeometry x="' + (index % 20) * 100 + '" y="' + Math.floor(index / 20) * 70 +
    '" width="80" height="50" as="geometry"/></mxCell>');
  return '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' + cells.join('') + '</root></mxGraphModel>';
}

function dxfSource(lines) {
  const records = Array.from({ length: lines }, (_, index) => {
    const x = index % 40 * 20;
    const y = Math.floor(index / 40) * 20;
    return [0, 'LINE', 8, '0', 10, x, 20, y, 11, x + 8, 21, y + 7].join('\n');
  });
  return ['0', 'SECTION', '2', 'ENTITIES', ...records, '0', 'ENDSEC', '0', 'EOF'].join('\n') + '\n';
}

async function reopen(page) {
  const reopened = parseDiagram(await diagramFile(page).text());
  const byId = new Map(reopened.objects.map((item) => [item.id, item]));
  assert.equal(byId.size, page.objects.length);
  const nodes = reopened.objects.filter(({ kind }) => kind === 'shape');
  const edges = reopened.objects.filter(({ kind }) => kind === 'edge');
  assert.equal(new Set(nodes.map(({ x, y }) => x + ':' + y)).size, nodes.length);
  for (const edge of edges) {
    for (const end of [edge.from, edge.to]) {
      if (end.port) assert.equal(byId.get(end.port.id)?.kind, 'shape');
      else assert.ok(end.point.every(Number.isFinite));
    }
  }
  return { nodes, edges, byId };
}

test('imports and reopens large native Mermaid, GraphML, draw.io and DXF diagrams', async () => {
  const mermaid = planMermaidFlow(flowSource(300, 'LR'));
  assert.equal(mermaid.issue, undefined);
  const flow = await reopen(mermaid);
  assert.deepEqual([flow.nodes.length, flow.edges.length], [300, 299]);
  assert.deepEqual(flow.edges.map(({ from, to }) => [flow.byId.get(from.port.id).label, flow.byId.get(to.port.id).label]),
    Array.from({ length: 299 }, (_, index) => ['Step ' + index, 'Step ' + (index + 1)]));

  const graphml = await readGraphmlFile(new File([graphmlSource(500, true)], 'network.graphml'), maxDiagramObjects, signal);
  assert.equal(graphml.issue, undefined);
  const graph = await reopen(graphml);
  assert.deepEqual([graph.nodes.length, graph.edges.length], [500, 499]);

  const drawio = await readDrawioFile(new File([drawioSource(300)], 'process.drawio'), null, signal);
  assert.equal(drawio.issue, undefined);
  const drawing = await reopen(drawio.project.pages[0]);
  assert.deepEqual([drawing.nodes.length, drawing.edges.length], [300, 0]);

  const dxf = await readDxfFile(new File([dxfSource(1000)], 'plan.dxf'), signal);
  assert.equal(dxf.issue, undefined);
  const lines = await reopen(dxf.project.pages[0]);
  assert.deepEqual([lines.nodes.length, lines.edges.length], [0, 1000]);
  assert.equal(new Set(lines.edges.map(({ from, to }) => JSON.stringify([from.point, to.point]))).size, 1000);
});

test('reports existing and incoming object counts when the next import would exceed the page limit', async () => {
  assert.equal(maxDiagramObjects, 2000);
  const flow = planMermaidFlow(flowSource(1001));
  assert.deepEqual(flow.issue.detail, { current: 0, limit: 2000, count: 2001 });

  const graph = await readGraphmlFile(new File([graphmlSource(3)], 'network.graphml'), 2, signal);
  assert.deepEqual(graph.issue.capacity, { current: 1998, limit: 2000, count: 3 });

  const drawio = await readDrawioFile(new File([drawioSource(2001)], 'process.drawio'), null, signal);
  assert.deepEqual(drawio.issue.capacity, { current: 0, limit: 2000, count: 2001 });
  const dxf = await readDxfFile(new File([dxfSource(2001)], 'plan.dxf'), signal);
  assert.deepEqual(dxf.issue.capacity, { current: 0, limit: 2000, count: 2001 });

  const boxes = Array.from({ length: 1000 }, (_, index) => boxItem(index + 1, 'shape', 'rectangle',
    { x: index % 40 * 40, y: Math.floor(index / 40) * 40, width: 22, height: 22 }));
  const copies = duplicateSelection(boxes, new Set(boxes.map(({ id }) => id)), 8);
  assert.equal(copies.length, boxes.length);
  const atLimit = [...boxes, ...copies];
  assert.equal((await reopen({ objects: atLimit })).nodes.length, 2000);
  assert.equal(duplicateSelection(atLimit, new Set([1]), 8), null);
});

test('keeps a 100-step top-down Mermaid chain in order with straight connected ranks', async () => {
  const layout = await reopen(planMermaidFlow(flowSource(100)));
  assert.equal(layout.nodes.length, 100);
  assert.equal(layout.edges.length, 99);
  assert.equal(new Set(layout.nodes.map(({ x }) => x)).size, 1);
  assert.ok(layout.nodes.every(({ y }, index, nodes) => !index || y > nodes[index - 1].y));
  assert.ok(layout.edges.every(({ elbow, from, to }) => !elbow && from.port.side === 'bottom' && to.port.side === 'top'));
});
