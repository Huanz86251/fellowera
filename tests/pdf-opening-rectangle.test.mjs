import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { bookmarkView } from '../src/pdf/bookmarks.js';
import { writePdfPropertiesCopy } from '../src/pdf/document-properties.js';
import { openingTargetFromDestination } from '../src/pdf/opening-view.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { qpdfObjectEdits } from '../src/pdf/qpdf-json.js';
import { pdfRectangleScrollOffset, viewportBox } from '../src/pdf/viewport.js';
import { openingRectangleCases } from './pdf-opening-rectangle-fixture.mjs';
import { bookmarkUserUnitPdf } from './pdf-bookmark-user-unit-fixture.mjs';

const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const padding = 22;

test('centers a native FitR opening rectangle on the spare axis of the viewer', async (suite) => {
  const qpdf = await openQpdf(wasm);
  const source = await bookmarkUserUnitPdf();
  for (const { label, page, rectangle, area, spare } of openingRectangleCases) await suite.test(label, async () => {
    const openingTarget = { page, type: 'FitR', values: rectangle };
    const result = await writePdfPropertiesCopy(qpdf, source, { openingTarget, openingLayout: 'SinglePage' });
    assert.equal(result.status, 'ready');
    assert.equal(qpdfObjectEdits(qpdf, result.bytes).passesStrictCheck(), true);
    const loading = getDocument({ data: result.bytes.slice(), verbosity: 0 });
    try {
      const document = await loading.promise;
      const destination = (await document.getOpenAction()).get('dest');
      const number = await document.getPageIndex(destination[0]) + 1;
      assert.deepEqual(openingTargetFromDestination({ page: number, destination }), openingTarget);
      const target = await document.getPage(number);
      const view = bookmarkView(destination, target.getViewport({ scale: 1 }), ...area, true);
      const viewport = target.getViewport({ scale: view.scale });
      const box = viewportBox(viewport, view.rectangle);
      const frame = area.map((size) => size + 2 * padding);
      const offset = pdfRectangleScrollOffset(viewport, view.rectangle, ...frame);
      const leading = [box.left, box.top];
      const size = [box.width, box.height];
      const paper = [viewport.width, viewport.height];
      assert.ok(frame[spare] - size[spare] > 350);
      for (const [axis, limit] of frame.entries()) {
        const scroll = padding + offset[axis];
        assert.ok(scroll > 0 && scroll < paper[axis] - area[axis], 'the reading stage can reach the centered position');
        const screenStart = padding + leading[axis] - scroll;
        assert.ok(Math.abs(screenStart - (limit - screenStart - size[axis])) < 0.001, 'equal space on both sides');
      }
    } finally { await loading.destroy(); }
  });
});
