import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readDrawioFile } from '../src/diagram/drawio-file.js';
import { drawioFigure } from '../src/diagram/drawio.js';
import { drawingPreview } from '../src/diagram/export.js';
import { planMermaidFlow } from '../src/diagram/mermaid-flow.js';
import { planMermaidStructure } from '../src/diagram/mermaid-structured.js';
import { mermaidSourceKind } from '../src/diagram/mermaid-source.js';
import { planMermaidUml } from '../src/diagram/mermaid-uml.js';
import { diagramFile, maxDiagramObjects, parseDiagram } from '../src/diagram/model.js';
import { figureScene } from '../src/diagram/scene.js';

const objectByLabel = (objects, label) => objects.find((item) => item.label === label);

test('imports Mermaid class members and UML relations as editable native shapes and connectors', async () => {
  const source = [
    'Notes', '~~~mermaid', '---', 'title: Billing', '---', 'classDiagram', 'direction LR',
    'class Account["顧客口座"] {', '  +List~String~ names', '  +add(name) bool', '}', 'Invoice : +total() decimal',
    'Account "1" *-- "many" Invoice : owns', 'Invoice ..|> Record : implements', 'Record <|-- Version : extends',
    'Invoice o-- Payment : accepts', 'Invoice ..> Ledger : posts', '~~~',
  ].join('\n');
  assert.deepEqual(mermaidSourceKind(source), { kind: 'class', name: 'classDiagram', line: 6 });
  const plan = planMermaidUml(source);
  assert.equal(plan.issue, undefined);
  assert.deepEqual({ nodes: plan.nodeCount, links: plan.edgeCount }, { nodes: 6, links: 5 });
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const account = objectByLabel(objects, '顧客口座');
  assert.ok(account.groupFrame);
  for (const member of ['+List~String~ names', '+add(name) bool']) {
    assert.deepEqual(objectByLabel(objects, member).groupIds, [account.id]);
  }
  const invoice = objectByLabel(objects, 'Invoice');
  assert.deepEqual(objectByLabel(objects, '+total() decimal').groupIds, [invoice.id]);
  const ownership = objectByLabel(objects, 'owns · Account: 1 · Invoice: many');
  assert.deepEqual([ownership.from.port.id, ownership.to.port.id], [account.id, invoice.id]);
  assert.deepEqual([ownership.startMarker, ownership.endMarker], ['diamond', 'none']);
  const realization = objectByLabel(objects, 'implements');
  assert.deepEqual([realization.strokeStyle, realization.endMarker], ['dash', 'hollow']);
  assert.equal(objectByLabel(objects, 'extends').startMarker, 'hollow');
  assert.equal(objectByLabel(objects, 'accepts').startMarker, 'hollow-diamond');
  assert.deepEqual(['dash', 'open'], ['strokeStyle', 'endMarker'].map((key) => objectByLabel(objects, 'posts')[key]));

  const signal = new AbortController().signal;
  const xml = await drawioFigure(objects, 'Billing', signal);
  const reopened = await readDrawioFile(new File([xml], 'Billing.drawio'), null, signal, { page: (index) => 'Page ' + index });
  assert.equal(reopened.issue, undefined);
  const received = reopened.project.pages[0].objects;
  assert.equal(objectByLabel(received, '+add(name) bool').kind, 'shape');
  const copiedOwnership = objectByLabel(received, ownership.label);
  assert.deepEqual([copiedOwnership.from.port.id, copiedOwnership.to.port.id],
    [objectByLabel(received, '顧客口座').id, objectByLabel(received, 'Invoice').id]);
  assert.equal(copiedOwnership.startMarker, 'diamond');
});

test('imports distinct state boundaries in each scope and keeps transition text and attachments', async () => {
  const source = [
    'stateDiagram-v2', '[*] --> Queued', 'state "In review" as Review {', '  direction LR',
    '  [*] --> Inspect', '  state Gate <<choice>>', '  Inspect --> Gate : check #amp;', '  Gate --> [*] : accept',
    '}', 'Queued --> Review : open', 'Review --> [*] : submit',
  ].join('\n');
  assert.equal(mermaidSourceKind(source).kind, 'state');
  const plan = planMermaidUml(source);
  assert.equal(plan.issue, undefined);
  assert.equal(plan.groupCount, 1);
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const caption = objectByLabel(objects, 'In review');
  const frame = objects.find(({ id }) => id === caption.groupIds[0]);
  const inspect = objectByLabel(objects, 'Inspect');
  const gate = objectByLabel(objects, 'Gate');
  assert.equal(gate.shape, 'diamond');
  assert.ok(inspect.x < gate.x);
  assert.deepEqual(inspect.groupIds, [frame.id]);
  const starts = objects.filter(({ shape }) => shape === 'ellipse');
  const finishes = objects.filter(({ shape }) => shape === 'double-circle');
  assert.equal(starts.length, 2);
  assert.equal(finishes.length, 2);
  assert.equal(objectByLabel(objects, 'accept').to.port.id, finishes.find(({ groupIds }) => groupIds?.[0] === frame.id).id);
  assert.equal(objectByLabel(objects, 'submit').to.port.id, finishes.find(({ groupIds }) => !groupIds).id);
  const check = objectByLabel(objects, 'check &');
  assert.deepEqual([check.from.port.id, check.to.port.id], [inspect.id, gate.id]);
  assert.equal(objectByLabel(objects, 'open').to.port.id, frame.id);
});

test('keeps unsupported Mermaid headers separate from actionable syntax and object limits', () => {
  assert.deepEqual(planMermaidFlow('Notes\n~~~mermaid\npie\n  name | "(', 50).issue, { code: 'fence', line: 2, detail: undefined });
  assert.deepEqual(planMermaidFlow('Notes\n~~~mermaid\npie\n  name | "(\n~~~', 50).issue, { code: 'unsupported', line: 3, detail: 'pie' });
  assert.deepEqual(planMermaidUml('classDiagram\nParent <|-- Child\nclass Child {\n +name').issue, { code: 'umlBlock', line: 3, detail: undefined });
  assert.deepEqual(planMermaidUml('stateDiagram\n[*] -> Ready').issue, { code: 'umlSyntax', line: 2, detail: undefined });
  assert.deepEqual(planMermaidUml('classDiagram\nParent <|-- Child', 2).issue,
    { code: 'capacity', line: 2, detail: { current: maxDiagramObjects - 2, limit: maxDiagramObjects, count: 3 } });
});

test('retains Mermaid class and state IDs next to directive names', () => {
  const classes = planMermaidUml('classDiagram\nclass Link\nLink --> Target : uses\nLink o-- Class : owns\nClass -- Target : shares');
  assert.equal(classes.issue, undefined);
  assert.deepEqual(classes.notes, []);
  const link = objectByLabel(classes.objects, 'Link');
  const category = objectByLabel(classes.objects, 'Class');
  const target = objectByLabel(classes.objects, 'Target');
  assert.deepEqual(classes.objects.filter(({ kind }) => kind === 'edge').map(({ from, to }) => [from.port.id, to.port.id]),
    [[link.id, target.id], [link.id, category.id], [category.id, target.id]]);

  const states = planMermaidUml('stateDiagram-v2\ndirection LR\nstate Direction\nDirection --> State : change\nState --> [*]');
  assert.equal(states.issue, undefined);
  const from = objectByLabel(states.objects, 'Direction');
  const to = objectByLabel(states.objects, 'State');
  const edge = objectByLabel(states.objects, 'change');
  assert.ok(from.x < to.x);
  assert.deepEqual([edge.from.port.id, edge.to.port.id], [from.id, to.id]);
});

test('renders Mermaid labels as escaped text and skips interactive commands', async () => {
  const text = '<image href="https://example.invalid/picture.svg" />';
  const source = 'classDiagram\nclass A\nA : ' + text + '\nclick A href "https://example.invalid/resource"';
  const plan = planMermaidUml(source);
  assert.deepEqual(plan.notes, [{ code: 'action', line: 4 }]);
  assert.equal(objectByLabel(plan.objects, text).kind, 'shape');
  const svg = await drawingPreview(figureScene(plan.objects), 'Class').text();
  assert.match(svg, /&lt;image/);
  assert.doesNotMatch(svg, /<image\b|<script\b|<a\b|example\.invalid\/resource/);
});

test('Mermaid mind maps retain hierarchy, editable topic shapes and the chosen layout', async () => {
  const source = ['~~~mermaid', 'mindmap', '  root((Research))', '    Goals', '      a[Needs]', '      ::icon(fa fa-book)',
    '      b{{Review}}', '    方法', '      Draft', '~~~'].join('\n');
  assert.equal(mermaidSourceKind(source).kind, 'mindmap');
  const plan = planMermaidStructure(source, 11, 'down');
  assert.equal(plan.issue, undefined);
  assert.equal(plan.nodeCount, 6);
  assert.equal(plan.edgeCount, 5);
  assert.deepEqual(plan.notes, [{ code: 'config', line: 6 }]);
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const goals = objectByLabel(objects, 'Goals');
  assert.equal(objectByLabel(objects, 'Needs').shape, 'rectangle');
  assert.ok(goals.y < objectByLabel(objects, 'Review').y);
  assert.equal(objectByLabel(objects, '方法').topic, 'down');
  assert.equal(plan.outline.children[0].children[1].label, 'Review');
  assert.equal(planMermaidStructure(source, 10).issue.code, 'capacity');
  assert.equal(planMermaidStructure('mindmap\nOne\nTwo').issue.line, 3);
  assert.equal(planMermaidStructure('mindmap\n  root((unfinished)').issue.code, 'unclosed');
});

test('Mermaid timelines and schedule tables keep sections, events, and date expressions editable', async () => {
  const timeline = ['timeline', 'title History', 'section Launch', '2025 : Design : Review', ' : Publish', '2026 : Iterate'].join('\n');
  const tasks = ['gantt', 'title Work', 'dateFormat YYYY-MM-DD', 'section Research', 'Discuss : done, a, 2025-01-02, 10d',
    'Review : crit, after a, 2d', 'Launch : milestone, after a, 0d', 'click a call userCode()'].join('\n');
  for (const source of [timeline, tasks]) {
    const plan = planMermaidStructure(source);
    assert.ok(!plan.issue);
    const { objects } = parseDiagram(await diagramFile(plan).text());
    assert.equal(objects.length, plan.nodeCount);
    assert.ok(objects.every(item => item.kind === 'shape'));
    assert.ok(objectByLabel(objects, 'Review'));
    if (source === timeline) {
      assert.equal(objects.filter(({ label }) => label === '2025').length, 3);
      assert.equal(objectByLabel(objects, 'History').bold, true);
      assert.ok(objectByLabel(objects, 'Publish'));
    } else {
      assert.deepEqual(plan.notes, [{ code: 'action', line: 8 }]);
      assert.ok(objectByLabel(objects, 'crit, after a, 2d'));
      assert.ok(objectByLabel(objects, 'dateFormat YYYY-MM-DD'));
      assert.notEqual(objectByLabel(objects, 'Launch').fill, objectByLabel(objects, 'Discuss').fill);
    }
    assert.equal(planMermaidStructure(source, plan.nodeCount - 1).issue.code, 'capacity');
  }
  assert.equal(planMermaidStructure('timeline\n: No period').issue.line, 2);
  const clock = planMermaidStructure('timeline\n09:30 : Meet by 10:15');
  assert.deepEqual(clock.objects.map(item => item.label), ['09:30', 'Meet by 10:15']);
  assert.equal(planMermaidStructure('gantt\nNo dates').issue.line, 2);
});
