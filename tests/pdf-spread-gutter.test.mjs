import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { suggestSpreadGutter } from '../src/pdf/spread-gutter.js';
import { spreadSelection } from '../src/pdf/spread-plan.js';
import { gutterRaster, transposeRaster } from './pdf-gutter-fixture.mjs';

function expectNear(estimate, position, kind) {
  assert.equal(estimate.kind, kind, JSON.stringify(estimate));
  assert.ok(Math.abs(estimate.position - position) <= 1.5, String(estimate.position));
}

test('estimates off-center paper gutters in both displayed axes', () => {
  for (const position of [36, 46, 54, 65]) expectNear(suggestSpreadGutter(gutterRaster('paper', position)), position, 'gap');
  expectNear(suggestSpreadGutter(transposeRaster(gutterRaster('paper', 57))), 57, 'gap');
});

test('uses the persistent binding shadow and reviews blank, competing and illustrated seams', () => {
  expectNear(suggestSpreadGutter(gutterRaster('spine')), 58, 'spine');
  for (const type of ['artwork', 'crossing', 'ambiguous']) assert.equal(suggestSpreadGutter(gutterRaster(type)).position, null, type);
  const blank = gutterRaster('paper');
  blank.rgba.fill(255);
  assert.equal(suggestSpreadGutter(blank).position, null);
});

test('keeps a verified line clear of native text and lets reviewed manual settings take precedence', () => {
  const sample = gutterRaster('paper', 46);
  assert.equal(suggestSpreadGutter({ ...sample, protectedRanges: [[.40, .52]] }).position, null);
  const pages = [{ width: 300, height: 400 }, { width: 500, height: 300 }, { width: 500, height: 300 }, { width: 500, height: 300 }];
  const plan = spreadSelection(pages, { mode: 'auto', axis: 'vertical', included: new Map(), position: 50,
    positions: new Map([[2, 47]]), suggestions: new Map([[2, { position: 46, kind: 'gap' }], [3, { position: 58, kind: 'spine' }],
      [4, { position: null, kind: 'review' }]]) });
  assert.deepEqual(plan.selected, [[2, 47], [3, 58], [4, 50]]);
  assert.equal(plan.rows[2].suggestion.kind, 'spine');
  assert.equal(plan.rows[2].manual, false);
  assert.equal(plan.rows[1].manual, true);
});
