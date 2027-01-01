import assert from 'node:assert/strict';
import test from 'node:test';
import { readExcalidrawFile } from '../src/diagram/excalidraw-file.js';
import { excalidrawDocument } from '../src/diagram/excalidraw-write.js';
import { buildFlow, diagramFile, parseDiagram, resolveEnd, shapeMap, throughPort, translateItem } from '../src/diagram/model.js';

const signal = new AbortController().signal;
const arrow = scene => scene.elements.find(item => item.type === 'arrow');
const write = objects => excalidrawDocument({ objects }, [], new Map(), signal);
async function read(scene, abort = signal) {
  const file = new File([JSON.stringify(scene)], 'Bindings.excalidraw');
  const { project, issue } = await readExcalidrawFile(file, null, abort);
  assert.equal(issue, undefined);
  return project.pages[0].objects;
}

function connected(objects) {
  const edge = objects.find(item => item.kind === 'edge');
  const nodes = shapeMap(objects);
  return [nodes.get(edge.from.port.id), nodes.get(edge.to.port.id), edge];
}

function pair(fixed = true) {
  const [a, b, edge] = buildFlow(['Review', 'Done']);
  a.shape = 'diamond';
  b.shape = 'ellipse';
  edge.elbow = null;
  if (fixed) {
    edge.from = throughPort(a, 'right', .5, [.5, .5]);
    edge.to = throughPort(b, 'left', .5, [.25, .75]);
  }
  return [a, b, edge];
}

test('keeps both Excalidraw inside bindings through native save, movement and resize', async () => {
  const objects = pair();
  const scene = write(objects);
  const { startBinding, endBinding } = arrow(scene);
  assert.deepEqual(startBinding, { elementId: 'object-1', mode: 'inside', fixedPoint: [.5, .5] });
  assert.deepEqual(endBinding, { elementId: 'object-2', mode: 'inside', fixedPoint: [.25, .75] });
  const page = parseDiagram(await diagramFile({ objects: await read(scene) }).text());
  const [a, b, edge] = connected(page.objects);
  assert.deepEqual(edge.from.point, objects[2].from.point);
  assert.deepEqual(edge.to.point, objects[2].to.point);
  const moved = translateItem(a, 20, -10);
  const nodes = shapeMap([moved, { ...b, width: b.width + 80 }]);
  assert.deepEqual(resolveEnd(edge.from, nodes), [a.x + a.width / 2 + 20, a.y + a.height / 2 - 10]);
  assert.deepEqual(resolveEnd(edge.to, nodes), [b.x + b.width / 4 + 20, b.y + .75 * b.height]);
});

test('preserves orbit snapping and ignores invalid, missing or stale Excalidraw fixed points', async () => {
  const outline = pair(false);
  const control = write(outline);
  assert.equal(arrow(control).startBinding.mode, 'orbit');
  const [start, end, link] = connected(await read(control));
  assert.equal(link.from.port.fixed, undefined);
  assert.equal(link.to.port.fixed, undefined);
  assert.deepEqual(link.from.point, throughPort(start, 'right').point);
  assert.deepEqual(link.to.point, throughPort(end, 'left').point);
  for (const change of [{ mode: 'orbit' }, { mode: undefined }, { fixedPoint: undefined },
    { fixedPoint: [.5] }, { fixedPoint: ['0.5', .5] }, { fixedPoint: [2, .5] }, { fixedPoint: [.75, .5] }]) {
    const scene = write(pair());
    Object.assign(arrow(scene).startBinding, change);
    const [owner, , edge] = connected(await read(scene));
    assert.equal(owner.shape, 'diamond');
    assert.equal(edge.from.port.fixed, undefined);
    assert.deepEqual(edge.to.port.fixed, [.25, .75]);
  }
  await assert.rejects(read(control, AbortSignal.abort()), { name: 'AbortError' });
});

test('resolves a rotated Excalidraw inside point in the imported shape frame', async () => {
  const objects = pair();
  Object.assign(objects[0], { x: 100, y: 40, width: 160, height: 80 });
  objects[2].from = throughPort(objects[0], 'top', .5, [.5, 0]);
  const scene = write(objects);
  scene.elements.find(item => item.type === 'diamond').angle = Math.PI / 2;
  const binding = arrow(scene).startBinding;
  binding.fixedPoint = [.25, .5];
  const [, , edge] = connected(await read(scene));
  assert.deepEqual(edge.from.point, [180, 40]);
  assert.deepEqual(edge.from.port.fixed, [.5, .25]);
});

test('uses unflipped frame coordinates for rotated Excalidraw picture bindings', () => {
  const objects = pair();
  const [, image, edge] = objects;
  Object.assign(image, { kind: 'image', asset: 'test-photo', width: 80, height: 160,
    imageRotation: 90, imageFlip: { horizontal: true } });
  for (const [to, expected, mode] of [[throughPort(image, 'top'), [0, .5], 'orbit'],
    [throughPort(image, 'right', .5, [.75, .25]), [.25, .25], 'inside']]) {
    edge.to = to;
    const scene = excalidrawDocument({ objects }, [], new Map([[image.asset, 'data:image/png;base64,AA==']]), signal);
    assert.deepEqual(arrow(scene).endBinding, { elementId: 'object-2', mode, fixedPoint: expected });
  }
});

test('keeps Excalidraw inside points when the renderer nudges a center ratio to 0.5001', async () => {
  const scene = write(pair());
  const owner = scene.elements.find(item => item.type === 'diamond');
  const start = arrow(scene);
  assert.deepEqual(start.startBinding.fixedPoint, [.5, .5]);
  // The binding still stores the center even if the rendered start moved.
  start.x += owner.width * .0001;
  start.y += owner.height * .0001;
  start.points.at(-1)[0] -= owner.width * .0001;
  start.points.at(-1)[1] -= owner.height * .0001;
  const [a, , edge] = connected(await read(scene));
  assert.deepEqual(edge.from.port.fixed, [.5, .5]);
  assert.deepEqual(edge.from.point, [a.x + a.width / 2, a.y + a.height / 2]);
  start.x += 1;
  assert.equal(connected(await read(scene))[2].from.port.fixed, undefined);
});
