import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyPdfViewHistory, recordPdfView, stepPdfView } from '../src/pdf/view-history.js';

test('PDF view history retains recent locations in a bounded session stack', () => {
  const history = Array.from({ length: 80 }, (_, index) => ({ page: index + 1 }))
    .reduce(recordPdfView, emptyPdfViewHistory);
  assert.equal(history.back.length, 64);
  assert.equal(history.back[0].page, 17);
  assert.equal(history.back.at(-1).page, 80);
  assert.equal(emptyPdfViewHistory.back.length, 0);
});

test('back and forward keep exact locations and a new jump clears the forward path', () => {
  const source = { page: 3, zoom: '200', point: { x: .16, y: .4 } };
  const target = { page: 14, zoom: '150', point: { x: .08, y: .1 } };
  const history = recordPdfView(emptyPdfViewHistory, source);
  const returned = stepPdfView(history, 'back', target);
  assert.equal(returned.location, source);
  assert.equal(stepPdfView(returned.history, 'back', source), null);
  const advanced = stepPdfView(returned.history, 'forward', source);
  assert.equal(advanced.location, target);
  assert.deepEqual(advanced.history.back, [source]);
  assert.equal(advanced.history.revision, 2);
  const branch = recordPdfView(returned.history, source);
  assert.equal(stepPdfView(branch, 'forward', { page: 72 }), null);
});
