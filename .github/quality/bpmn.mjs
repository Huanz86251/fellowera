import assert from 'node:assert/strict';
import { BpmnModdle } from 'bpmn-moddle';
import { readBpmnViews } from '../../src/diagram/bpmn-source.js';
import { approvalBpmn } from '../../tests/diagram-bpmn-fixture.mjs';

const model = new BpmnModdle();
async function load(source) {
  const { rootElement, warnings } = await model.fromXML(source);
  assert.deepEqual(warnings, []);
  const [diagram] = rootElement.diagrams;
  const [view] = readBpmnViews(source, 1);
  return { rootElement, diagram, view };
}

function verify({ diagram, view }) {
  const paths = diagram.plane.planeElement.filter((item) => item.$type === 'bpmndi:BPMNEdge');
  const boxes = diagram.plane.planeElement.filter((item) => item.$type === 'bpmndi:BPMNShape');
  assert.equal(boxes.length, 8);
  assert.equal(paths.length, 4);
  assert.equal(view.byKey.size, boxes.length);
  assert.equal(view.links.length, paths.length);
  for (const { bpmnElement: item, bounds } of boxes) {
    const record = view.byKey.get(item.id);
    for (const key of ['x', 'y', 'width', 'height']) assert.equal(record[key], bounds[key], item.id + ' ' + key);
    const label = record.label || view.nodes.find((row) => row.kind === 'text' && row.parents.at(-1) === record.id)?.label;
    assert.equal(label, item.name, item.id + ' label');
  }
  const absolute = (id, [x, y]) => {
    const box = view.byKey.get(id);
    return [box.x + box.width / 2 + x, box.y + box.height / 2 + y];
  };
  for (const { bpmnElement: flow, waypoint } of paths) {
    const edge = view.links.find(({ from, to }) => from === flow.sourceRef.id && to === flow.targetRef.id);
    assert.ok(edge, flow.id + ' endpoints');
    assert.equal(edge.label, flow.name ?? '');
    const actual = [absolute(edge.from, edge.fromOffset), ...edge.bends, absolute(edge.to, edge.toOffset)];
    assert.deepEqual(actual, waypoint.map(({ x, y }) => [x, y]), flow.id + ' waypoints');
  }
}
const original = await load(approvalBpmn);
verify(original);
const elements = original.diagram.plane.planeElement;
const task = elements.find((item) => item.bpmnElement.id === 'Task_Review');
task.bpmnElement.name = 'Review & sign <today> — 東京';
task.bounds.x += 3.5;
const line = elements.find((item) => item.bpmnElement.id === 'F1');
line.waypoint.at(-1).x += 3.5;
for (const format of [true, false]) {
  const { xml } = await model.toXML(original.rootElement, { format });
  const revised = await load(xml);
  verify(revised);
  const edge = revised.view.links[0];
  edge.toOffset[0]++;
  assert.throws(() => verify(revised), /waypoints/u);
  edge.to = 'Start';
  assert.throws(() => verify(revised), /endpoints/u);
}
console.log('bpmn-moddle verified 8 boxes, captions and 4 paths in the original and 2 rewrites. Both negative controls failed as intended.');
