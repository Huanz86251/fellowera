import assert from 'node:assert/strict';
import { SVGPathData } from 'svg-pathdata';
import { shapeGeometry } from '../../src/diagram/catalog.js';
import { readSvgFile } from '../../src/diagram/svg-file.js';

function bounds(path) {
  // Resolve reflected handles before converting quadratics so S after Q starts at the current point.
  const { minX, minY, maxX, maxY } = new SVGPathData(path).toAbs().normalizeST().qtToC().getBounds();
  return [minX, minY, maxX, maxY];
}

function compare(actual, expected, tolerance, label) {
  expected.forEach((value, i) => assert.ok(Math.abs(actual[i] - value) <= tolerance,
    `${label} bound ${i} expected ${value}, got ${actual[i]}`));
}

async function check(path) {
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">
    <path fill="none" stroke="black" d="${path}"/>
  </svg>`;
  const { issue, project, notes } = await readSvgFile(new File([source], 'Geometry.svg'), AbortSignal.timeout(3000));
  assert.equal(issue, undefined, path);
  assert.deepEqual(notes, [], path);
  const [item] = project.pages[0].objects;
  assert.equal(item.kind, 'shape', path);

  const expected = bounds(path);
  const [left, top, right, bottom] = expected;
  // Arc imports use cubic approximations. Emitted path coordinates round to two decimals.
  const tolerance = /[aA]/u.test(path) ? 0.0005 * Math.max(right - left, bottom - top) : 1e-8;
  const verify = ({ x, y, width, height }) => compare([x, y, x + width, y + height], expected, tolerance, path);
  verify(item);
  const [outline] = shapeGeometry(item.shape, item);
  compare(bounds(outline.d), expected, tolerance + 0.0051, path);
  assert.throws(() => verify({ ...item, x: item.x + 1 }), /bound 0/u);
}

const paths = [
  'M30 20H200V80Z M45 35H155V50Z',
  'M90 80q30-60 60 0t60 0 60 0',
  'M100 150Q0 50 60 150S150 75 180 150',
  'M90 45c-50 20 0 105 40 110s60-30 60-85t50 20',
  'M1e2 1e2 160.5 80.3 140 120z l-30 20',
  'M500 500m-440-450q50 120 90 0 M400 300 M50 120h130 M650 450',
];
for (const rotation of [0, 30, 90]) {
  for (const flags of ['00', '01', '10', '11']) {
    paths.push(`M300 260a90 50 ${rotation} ${flags}110 45`, `M300 260A35 20 ${rotation} ${flags}410 305`);
  }
}
for (const path of paths) await check(path);
console.log(`svg-pathdata verified selection and output bounds for ${paths.length} SVG paths and rejected shifted controls.`);
