import assert from 'node:assert/strict';
import test from 'node:test';
import { planGraphmlDrawing } from '../src/diagram/graphml-drawing.js';
import { graphmlDocument } from '../src/diagram/graphml-write.js';
import { buildFlow, diagramFile, edgePath, maxDiagramLabel, parseDiagram, resolveEnd, shapeMap } from '../src/diagram/model.js';
import { groupedGraphml, modernGraphml } from './diagram-graphml-fixture.mjs';

test('retains literal GraphML labels on groups, nodes and ordinary edges through the Unicode limit', () => {
  const { objects } = planGraphmlDrawing(groupedGraphml);
  const full = ' ' + '😀'.repeat(maxDiagramLabel - 2) + ' ';
  const labels = ['  Review  ', full, '<html>3 < 5 and 5 > 1</html>', '   ', full, '\nA &amp; B\n'];
  objects.forEach((item, i) => { item.label = labels[i]; });
  objects[1].underline = objects[4].underline = true;
  const xml = graphmlDocument(objects, 'Literal captions');
  const { objects: next, notes } = planGraphmlDrawing(xml);
  assert.ok(!notes.some(item => item.code === 'labels'));
  assert.deepEqual(next.map(item => item.label), labels);
  assert.equal(next[1].underline, true);
  assert.equal(next[4].underline, true);
  const plain = planGraphmlDrawing(xml.replace(/<data key="(?:node|edge)Graphics">.*?<\/data>/gsu, ''));
  assert.equal(plain.objects[2].label, labels[2]);
  assert.ok(plain.objects[1].label.endsWith('…'));
  const oversized = planGraphmlDrawing(xml.replaceAll(full, full + 'x'));
  assert.ok(oversized.notes.some(item => item.code === 'labels'));
  assert.ok(oversized.objects[1].label.endsWith('…'));
});

test('reads edited yEd HTML as text with paragraph breaks, entities and numeric comparisons', () => {
  const xml = graphmlDocument(buildFlow(['Old', 'A &amp; B']), 'Changed label');
  const changed = xml.replace('>Old</y:NodeLabel>', '><![CDATA[<html><p>Cost &amp; scale</p>' +
    '<p>p < 0.05 and n > 30</p></html>]]></y:NodeLabel>');
  const { objects, notes } = planGraphmlDrawing(changed);
  assert.equal(objects[0].label, 'Cost & scale\np < 0.05 and n > 30');
  assert.equal(objects[1].label, 'A &amp; B');
  assert.deepEqual(notes.map(item => item.code), ['labels']);
});

test('respects explicit GraphML data before defaults and keeps repeated edge IDs distinct across scopes', () => {
  const source = `<graphml xmlns="http://graphml.graphdrawing.org/xmlns">
    <key id="name" for="node" attr.name="label" attr.type="string"/>
    <key id="fill" for="node" attr.name="fill" attr.type="string"/>
    <key id="fallback" for="all" attr.name="label" attr.type="string"><default>Unknown</default></key>
    <key id="color" for="all" attr.name="fill" attr.type="string"><default>#333333</default></key>
    <graph edgedefault="directed">
      <node id="group"><graph edgedefault="directed">
        <node id="a"><data key="name">In</data><data key="fill">#abcdef</data></node><node id="b"/>
        <edge id="0" source="a" target="b"/>
      </graph></node>
      <edge id="0" source="b" target="group"/>
    </graph>
  </graphml>`;
  const { objects } = planGraphmlDrawing(source);
  const xml = graphmlDocument(objects, 'Groups');
  const [group, a, b, inside, outside] = planGraphmlDrawing(xml).objects;
  assert.deepEqual([a.label, b.label, a.fill, b.fill], ['In', 'Unknown', '#abcdef', '#333333']);
  assert.deepEqual(inside.groupIds, group.groupIds);
  assert.deepEqual([inside.from.port.id, inside.to.port.id, outside.from.port.id, outside.to.port.id],
    [a.id, b.id, b.id, group.id]);
  assert.equal(new Set([...xml.matchAll(/<edge id="([^"]+)"/gu)].map(match => match[1])).size, 2);
  assert.equal(planGraphmlDrawing(source.replace('id="b"', 'id="a"')).issue.code, 'nodeId');
});

test('preserves fixed GraphML endpoints, bends and anchored captions through native save and resize', async () => {
  const [a, b, edge] = buildFlow(['Decision', 'Finish']);
  a.shape = 'diamond';
  b.shape = 'ellipse';
  edge.from.port.fixed = [.5, .5];
  edge.to.port.fixed = [.25, .75];
  edge.label = 'One\nMany';
  edge.labelAnchors = [{ end: 'from', offset: [12, 12] }, { end: 'to', offset: [-12, -12] }];
  const xml = graphmlDocument([a, b, edge], 'Fixed sites');
  const plan = planGraphmlDrawing(xml);
  const { objects } = parseDiagram(await diagramFile(plan).text());
  const [start, finish, next] = objects;
  assert.deepEqual(edgePath(next, shapeMap(objects)), edgePath(edge, shapeMap([a, b])));
  assert.deepEqual(next.labelAnchors, edge.labelAnchors);
  start.width += 40;
  finish.height += 40;
  assert.deepEqual(resolveEnd(next.from, shapeMap(objects)), [start.x + start.width / 2, start.y + start.height / 2]);
  assert.deepEqual(resolveEnd(next.to, shapeMap(objects)), [finish.x + finish.width / 4, finish.y + .75 * finish.height]);
});

test('does not pin automatic yEd paths, edited offsets or ambiguous or invalid fixed sites', () => {
  const [a, b, edge] = buildFlow(['A', 'B']);
  edge.elbow = null;
  edge.from.port.fixed = edge.to.port.fixed = [.5, .5];
  const xml = graphmlDocument([a, b, edge], 'Centers');
  const site = '<data key="fixedSource">0.5,0.5</data>';
  const read = source => planGraphmlDrawing(source).objects[2];
  assert.deepEqual(read(xml).from.port.fixed, [.5, .5]);
  const auto = read(xml.replace(site, '').replace(site.replace('Source', 'Target'), ''));
  assert.equal(auto.from.port.fixed, undefined);
  assert.equal(auto.to.port.fixed, undefined);
  assert.deepEqual(auto.from.point, edge.from.point);
  for (const changed of [xml.replace(site, site + site), xml.replace('sx="0"', 'sx="-82"'),
    xml.replace('sx="0"', ''), xml.replace(site, site.replace('0.5', '2'))]) {
    assert.equal(read(changed).from.port.fixed, undefined);
    assert.deepEqual(read(changed).to.port.fixed, [.5, .5]);
  }
});

test('honors a named yFiles free port inside a diamond and retains its site on export', () => {
  const source = modernGraphml.replace('Ratio="1,0.5" Offset="-35,-20"', 'Ratio="0.5,0.5" Offset="0,0"');
  const { objects } = planGraphmlDrawing(source);
  for (const [, , edge] of [objects, planGraphmlDrawing(graphmlDocument(objects, 'Free port')).objects]) {
    assert.deepEqual(edge.from.point, [27.5, 68]);
    assert.deepEqual(edge.from.port.fixed, [.5, .5]);
  }
});
