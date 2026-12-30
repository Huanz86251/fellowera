import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { suggestWorkflowColumns, worksheetSource } from '../../src/diagram/worksheet-flow.js';
import { boxItem, diagramDefaults, duplicateSelection, edgeItem, throughPort } from '../../src/diagram/model.js';
import { contourBounds, projectPathCommands } from '../../src/diagram/paths.js';
import { readSvgPath } from '../../src/diagram/svg-path.js';
import { planWorksheetSlides, WorksheetSlideLayoutError } from '../../src/diagram/worksheet-slides.js';
import { readSvgTransform } from '../../src/diagram/svg-style.js';

const position = fc.integer({ min: -500, max: 500 });
const size = fc.integer({ min: 16, max: 250 });

test('SVG import keeps both peaks of a rotated and scaled smooth quadratic path', () => {
  const scale = fc.constantFrom(-2, -1, -.5, .5, 1, 1.25, 2);
  fc.assert(fc.property(position, position, size, size, scale, scale, (x, y, width, height, sx, sy) => {
    // Each quadratic peaks halfway to its control point. The smooth continuation reflects it.
    const path = readSvgPath(`M0 0 q${width / 2} ${-2 * height} ${width} 0 t${width} 0`);
    const matrix = readSvgTransform(`translate(${x},${y}) rotate(90) scale(${sx},${sy})`);
    const bounds = contourBounds([{ commands: projectPathCommands(path, matrix) }]);
    const radius = height * Math.abs(sy), end = y + 2 * width * sx;
    const expected = [x - radius, Math.min(y, end), x + radius, Math.max(y, end)];
    expected.forEach((value, i) => assert.ok(Math.abs(bounds[i] - value) < 1e-8, `${bounds} vs ${expected}`));
  }));
});

test('duplicated connectors follow copied shapes and detach at the current position of uncopied shapes', () => {
  const side = fc.constantFrom('top', 'bottom', 'left', 'right');
  const box = fc.record({ x: position, y: position, width: size, height: size });
  fc.assert(fc.property(box, box, side, side, fc.boolean(), fc.boolean(), size, (a, b, start, end, copyA, copyB, gap) => {
    const left = boxItem(1, 'shape', 'rectangle', a);
    const right = boxItem(2, 'shape', 'ellipse', b);
    const from = throughPort(left, start), to = throughPort(right, end);
    const link = { ...edgeItem(3, [from.point, to.point], diagramDefaults, [], 0, true), from, to };
    // The stored endpoints predate the shape moves. A detached copy must use the live anchors.
    const moved = [{ ...left, x: left.x + 30 }, { ...right, y: right.y - 20 }];
    const picked = new Set([link.id]);
    if (copyA) picked.add(left.id);
    if (copyB) picked.add(right.id);
    const copies = duplicateSelection([...moved, link], picked, gap);
    const arrow = copies.find(item => item.kind === 'edge');
    const endpoints = [[arrow.from, from, left, 30, 0], [arrow.to, to, right, 0, -20]];
    for (const [endpoint, original, node, dx, dy] of endpoints) {
      const shape = copies.find(item => item.shape === node.shape);
      assert.equal(Boolean(shape), picked.has(node.id));
      if (shape) assert.notEqual(shape.id, node.id);
      assert.deepEqual(endpoint.port, shape && { ...original.port, id: shape.id });
      const [x, y] = original.point;
      assert.ok(Math.abs(endpoint.point[0] - (x + dx + gap)) < 1e-8);
      assert.ok(Math.abs(endpoint.point[1] - (y + dy + gap)) < 1e-8);
    }
  }));
});

test('worksheet pagination includes every visible cell and never reintroduces a hidden heading or body cell', async () => {
  const indices = [0, 1, 2, 3, 4, 5];
  const cells = indices.map(r => indices.map(c => r + '-' + c));
  const hidden = fc.subarray(indices);
  const repeat = fc.integer({ min: 0, max: 2 });
  const signal = new AbortController().signal;
  await fc.assert(fc.asyncProperty(hidden, hidden, repeat, repeat, async (hiddenRows, hiddenColumns, repeatRows, repeatColumns) => {
    const snapshot = { cells, row: 4, column: 6, hiddenRows, hiddenColumns };
    const options = { name: 'Survey', repeatRows, repeatColumns, rowBreaks: [3, 4], columnBreaks: [3, 4] };
    const visible = cells.filter((_, r) => !hiddenRows.includes(r)).flatMap(row => row.filter((_, c) => !hiddenColumns.includes(c)));
    if (!visible.length) {
      await assert.rejects(planWorksheetSlides(snapshot, options, signal),
        error => error instanceof WorksheetSlideLayoutError && error.issue === 'noVisibleCells');
      return;
    }
    const plan = await planWorksheetSlides(snapshot, options, signal);
    const values = new Set();
    for (let i = 0; i < plan.count; i++) {
      for (const cell of plan.slideAt(i).table.preview.cells.flat()) values.add(cell);
    }
    assert.deepEqual(values, new Set(visible));
  }));
});

test('refreshing an unchanged worksheet retains the selected ID column across long or similar headings', () => {
  const offset = fc.integer({ min: 0, max: 31 });
  const length = fc.integer({ min: 154, max: 164 });
  const suffix = fc.constantFrom('é', 'q\u0307', '🇨🇦', '👩🏽‍🔬', 'न', 'ا', 'ー');
  fc.assert(fc.property(offset, length, suffix, fc.boolean(), (left, count, end, reversed) => {
    const prefix = 'A'.repeat(count);
    const headers = [prefix + end + ' reference', prefix];
    if (reversed) headers.reverse();
    headers.push('Title');
    const mapping = { ...suggestWorkflowColumns(headers, left), id: left + Number(reversed) };
    const range = { top: 0, bottom: 1, left, right: left + 2 };
    const saved = worksheetSource({ totalRows: 2 }, { name: 'Process' }, range, headers, mapping);
    assert.deepEqual(suggestWorkflowColumns(headers, left, saved.columns), mapping);
    const swapped = [headers[1], headers[0], 'Title'];
    assert.equal(suggestWorkflowColumns(swapped, left, saved.columns).id, left + Number(!reversed));
    const moved = ['Other', headers[Number(reversed)], 'Title'];
    assert.equal(suggestWorkflowColumns(moved, left, saved.columns).id, left + 1);
  }));
});
