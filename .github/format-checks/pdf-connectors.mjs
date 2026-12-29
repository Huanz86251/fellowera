import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { SaxesParser } from 'saxes';
import { boxItem, edgeItem, diagramDefaults, throughPort } from '../../src/diagram/model.js';
import { exportFigure } from '../../src/diagram/export.js';

async function exportPanel(detach) {
  const box = (id, x, y) => boxItem(id, 'shape', 'rectangle', { x, y, width: 40, height: 40 }, diagramDefaults, '');
  const source = box(1, 20, 20);
  const target = box(2, 180, 80);
  const from = throughPort(source, 'right');
  const to = throughPort(target, 'left');
  const line = {
    ...edgeItem(3, [from.point, to.point], { ...diagramDefaults, color: '#ff0000' }, [], 0),
    from, to: detach ? { point: to.point } : to, waypoints: [[130, 40], [130, 100]],
  };
  target.x = 200; // Only a bound connector will follow this move.
  const file = await exportFigure([source, target, line], {
    format: 'pdf', title: 'Route', widthMm: 127, transparent: true,
    scope: '7', panels: [{ id: 7, x: 10, y: 10, width: 300, height: 150 }],
  }, AbortSignal.timeout(5000));
  return Buffer.from(await file.arrayBuffer());
}

const close = (a, b) => Math.abs(a - b) < 0.02; // PDF points
const near = ([x, y], [u, v]) => close(x, u) && close(y, v);

// Cairo emits absolute line segments, optionally followed by a close and an empty move.
// Fail explicitly if a future reader changes its path syntax or introduces group transforms.
function vertices({ d, transform, style, stroke }) {
  const paint = stroke ?? style?.match(/(?:^|;)\s*stroke:\s*([^;]+)/)?.[1];
  assert(paint && paint !== 'none', 'Expected a stroked path');
  const matrix = transform ? transform.match(/^matrix\(([^)]+)\)$/)?.[1].trim().split(/[\s,]+/).map(Number) : [1, 0, 0, 1, 0, 0];
  assert(matrix?.length === 6 && matrix.every(Number.isFinite), 'Unsupported Cairo transform: ' + transform);
  const [a, b, c, e, tx, ty] = matrix;
  const tokens = d.trim().split(/[\s,]+/);
  const points = ['M', 'L', 'L', 'L'].map(command => {
    assert.equal(tokens.shift(), command, 'Unsupported Cairo path: ' + d);
    const x = Number(tokens.shift()), y = Number(tokens.shift());
    return [a * x + c * y + tx, b * x + e * y + ty];
  });
  const closed = tokens.length !== 0;
  if (closed) {
    assert.equal(tokens.shift().toUpperCase(), 'Z');
    if (tokens.length) assert(tokens.length === 3 && tokens[0] === 'M', 'Unexpected second subpath: ' + d);
  }
  return { points, closed };
}

function endpointOffset(pdf) {
  const svg = execFileSync('pdftocairo', ['-svg', '-', '-'], { input: pdf, encoding: 'utf8', timeout: 10_000 });
  const parser = new SaxesParser();
  const boxes = [], lines = [];
  parser.on('opentag', ({ name, attributes }) => {
    if (name === 'svg') {
      assert.deepEqual(attributes.viewBox.trim().split(/[\s,]+/).map(Number), [0, 0, 360, 180]);
      assert.equal(parseFloat(attributes.width), 360);
      assert.equal(parseFloat(attributes.height), 180);
    }
    if (name !== 'path') return assert.equal(attributes.transform, undefined, 'Unexpected parent transform');
    const { points, closed } = vertices(attributes);
    (closed ? boxes : lines).push(points);
  });
  parser.write(svg).close();
  assert.equal(boxes.length, 2);
  assert.equal(lines.length, 1);

  // A 127 mm page is 360 pt wide. Subtract (10,10) and scale by 360/300.
  for (const [x, y] of [[12, 12], [228, 84]]) {
    const corners = [[x, y], [x + 48, y], [x + 48, y + 48], [x, y + 48]];
    assert(boxes.some(box => corners.every(corner => box.some(point => near(point, corner)))),
      'Missing 48 pt box at ' + [x, y]);
  }
  const [start, bend1, bend2, end] = lines[0];
  assert(near(start, [60, 36]) && near(bend1, [144, 36]) && near(bend2, [144, 108]), 'Wrong connector route');
  assert(close(end[1], 108), 'Wrong target height');
  return end[0] - 228;
}

const attached = endpointOffset(await exportPanel(false));
assert(close(attached, 0), 'Attached connector missed the box by ' + attached + ' pt');
const detached = endpointOffset(await exportPanel(true));
assert(!close(detached, 0) && close(detached, -24), 'Expected a 24 pt gap after detaching the target');
console.log('Poppler checked the 360 × 180 pt panel, two rectangles and two bends. Endpoint offsets (pt):', { attached, detached });
