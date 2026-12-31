import assert from 'node:assert/strict';
import test from 'node:test';
import { planGraphmlDrawing } from '../src/diagram/graphml-drawing.js';
import { graphmlDocument } from '../src/diagram/graphml-write.js';
import { groupedGraphml } from './diagram-graphml-fixture.mjs';

test('keeps nested GraphML captions in both standard fields and yFiles graphics', () => {
  const { objects } = planGraphmlDrawing(groupedGraphml);
  const captions = ['Top & <Group>', '', 'Read "this"', 'Étape', '', 'A & <B>'];
  objects.forEach((item, i) => { item.label = captions[i]; });
  const document = graphmlDocument(objects, 'Groups');

  // Either representation must stand alone, including the intentionally
  // empty captions of one child and the connector inside its group.
  const plain = document.replace(/<data key="(?:node|edge)Graphics">.*?<\/data>/gsu, '');
  const visual = document.replace(/<data key="(?:nodeLabel|label)">.*?<\/data>/gsu, '');
  for (const source of [document, plain, visual]) {
    const plan = planGraphmlDrawing(source);
    assert.equal(plan.issue, undefined);
    assert.deepEqual(plan.notes, []);
    assert.equal(plan.objects[0].groupFrame, true);
    assert.deepEqual(plan.objects.map(item => item.label), captions);
  }
});
