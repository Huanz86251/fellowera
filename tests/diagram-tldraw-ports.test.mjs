import assert from 'node:assert/strict';
import test from 'node:test';
import { diagramFile, edgePath, parseDiagram, resizeItem, shapeMap, translateItem } from '../src/diagram/model.js';
import { readTldrawFile } from '../src/diagram/tldraw-file.js';
import { tldrawFixture } from './diagram-tldraw-fixture.mjs';

async function readArrow({ inline = false, exact = false, precise = false, start = .75, end = .25, rotation = 0, width = 160, relation } = {}) {
  const drawing = tldrawFixture();
  const shape = id => drawing.records.find(record => record.id === 'shape:' + id);
  for (const [id, x] of [['source', 0], ['target', 320]]) {
    Object.assign(shape(id), { x, y: 0, rotation: id === 'target' ? rotation : 0 });
    Object.assign(shape(id).props, { w: id === 'target' ? width : 160, h: 80, geo: 'rectangle' });
  }
  if (relation === 'contains') {
    Object.assign(shape('target'), { x: 40, y: 20 });
    Object.assign(shape('target').props, { w: 80, h: 40 });
  }
  for (const binding of drawing.records.filter(record => record.typeName === 'binding')) {
    const { terminal } = binding.props;
    const normalizedAnchor = { x: terminal === 'start' ? start : end, y: .5 };
    Object.assign(binding.props, { isExact: exact, isPrecise: precise, normalizedAnchor });
    if (relation === 'same') binding.toId = 'shape:source';
    if (relation === 'legacy') delete binding.props.isPrecise;
    if (inline) shape('arrow').props[terminal] = { ...binding.props, type: 'binding', boundShapeId: binding.toId };
  }
  if (inline) drawing.records = drawing.records.filter(record => record.typeName !== 'binding');
  const file = new File([JSON.stringify(drawing)], 'Anchor.tldr');
  const { project, notes } = await readTldrawFile(file, AbortSignal.timeout(5000));
  const { objects } = parseDiagram(await diagramFile(project.pages[1]).text());
  const edge = objects.find(item => item.kind === 'edge');
  const nodes = shapeMap(objects);
  return { edge, nodes, path: edgePath(edge, nodes), warnings: notes.filter(note => note.code === 'attachments') };
}

for (const inline of [false, true]) {
  test('keeps exact tldraw ' + (inline ? 'inline' : 'record') + ' anchors through save, move and resize', async () => {
    const { edge, nodes, path, warnings } = await readArrow({ inline, exact: true, precise: true });
    assert.deepEqual(path, [[120, 40], [360, 40]]);
    assert.deepEqual(warnings, []);
    const moved = translateItem(nodes.get(edge.to.port.id), 20, 10);
    nodes.set(moved.id, resizeItem(moved, [moved.x + 320, moved.y + 160]));
    assert.deepEqual(edgePath(edge, nodes), [[120, 40], [420, 90]]);
  });
}

test('tldraw center anchors distinguish exact points from precise and imprecise perimeter glue', async () => {
  const center = { start: .5, end: .5 };
  assert.deepEqual((await readArrow({ ...center, exact: true })).path, [[80, 40], [400, 40]]);
  for (const precise of [false, true]) {
    const { edge, path } = await readArrow({ ...center, precise });
    assert.deepEqual(path, [[160, 40], [320, 40]]);
    assert.equal(edge.to.port.fixed, undefined);
  }
  const boundary = await readArrow({ exact: true, precise: true, start: 1, end: 0 });
  // tldraw places handles just inside the page bounds (0.1% per axis).
  assert.ok(Math.abs(boundary.path[0][0] - 159.84) < 1e-6);
  assert.ok(Math.abs(boundary.path[1][0] - 320.16) < 1e-6);
  assert.deepEqual(boundary.warnings, []);
});

test('tldraw exact anchors use the imported frame after rotation or size limits', async () => {
  const rotated = await readArrow({ exact: true, precise: true, rotation: Math.PI / 2 });
  assert.deepEqual(rotated.path[1], [280, 40]);
  const capped = await readArrow({ exact: true, precise: true, width: 4000 });
  assert.deepEqual(capped.path[1], [920, 40]);
  const invalid = await readArrow({ exact: true, precise: true, end: 2 });
  assert.deepEqual(invalid.warnings, [{ code: 'attachments', count: 1 }]);
  assert.equal(invalid.edge.to.port.fixed, undefined);
});

test('tldraw exact bindings respect precision, legacy fields and related targets', async () => {
  for (const inline of [true, false]) {
    const ordinary = await readArrow({ inline, exact: true, precise: false });
    assert.deepEqual(ordinary.path, [[80, 40], [400, 40]]);
    const same = await readArrow({ inline, exact: true, relation: 'same' });
    assert.deepEqual(same.path, [[120, 40], [40, 40]]);
    const contains = await readArrow({ inline, exact: true, relation: 'contains' });
    assert.deepEqual(contains.path, [[120, 40], [80, 40]]);
  }
  const legacy = await readArrow({ inline: true, exact: true, relation: 'legacy' });
  assert.deepEqual(legacy.path, [[120, 40], [360, 40]]);
});
