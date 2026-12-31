import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { scaleLinear, scaleLog, scaleUtc } from 'd3-scale';
import { worksheetCalendarScale } from '../../src/diagram/worksheet-plot-calendar.js';
import { planWorksheetPlot } from '../../src/diagram/worksheet-plot.js';
import { chartDrawing } from '../../src/evidence/chart-drawing.js';
import { parseDecimal } from '../../src/evidence/decimal.js';
import { buildLineChart, layoutLineChart } from '../../src/evidence/line-chart.js';

// Construct precise decimal observations immediately below, on and above
// a rounding boundary. D3 sees only numbers, so it cannot check this step.
const Precise = Decimal.clone({ precision: 110 });
for (const kind of ['percent', 'number']) {
  for (const sign of [-1, 1]) {
    for (let power = -40; power <= 40; power++) {
      const left = new Precise(2).pow(power).mul(sign);
      const right = left.plus(left.mul(new Precise(2).pow(-52)));
      const midpoint = left.plus(right).div(2);
      for (const delta of ['-1e-28', '0', '1e-28']) {
        const expected = delta === '1e-28' ? right : left;
        const input = midpoint.plus(left.mul(delta)).div(kind === 'percent' ? 100 : 1).toString();
        const { n, d } = parseDecimal(input);
        const chart = buildLineChart({
          plan: { sources: [{ keys: ['A'] }], display: { kind } },
          rows: [{ id: 0, key: [input], result: { fraction: [String(n), String(d)], unit: '' } }],
        }, { xKind: 'number' });
        const [point] = chart.series[0].points;
        assert.equal(point.x, Number(input), 'Horizontal coordinate for ' + input);
        assert.equal(point.y, expected.toNumber(), kind + ' height for ' + input);
      }
    }
  }
}

const samples = [
  [-2, -1, 0, 3, 10],
  [0.17, 0.18, 0.22],
  [100000, 100000.25, 100001],
  [-23.0000002, -23.00000012, -23.0000001],
  [1e-50, 1.00031e-50, 1.00123e-50],
  [1700000000000000, 1700000000000001, 1700000000000002],
];

function near(actual, expected, context) {
  assert.ok(Math.abs(actual - expected) < 0.02, context + ' expected ' + expected + 'px, got ' + actual + 'px');
}

function endpoints(values) {
  return [values[0], values.at(-1)];
}

function checkTicks(ticks, axis, scale) {
  assert.ok(ticks.length >= 2);
  let previous = -Infinity;
  for (const tick of ticks) {
    const value = Number(tick.label);
    assert.ok(value > previous, 'Repeated or unordered tick ' + tick.label);
    near(tick[axis], scale(value), axis + ' label ' + tick.label);
    previous = value;
  }
}

function checkEvidence(values) {
  const rows = values.map((value, id) => {
    const { n, d } = parseDecimal(String(value));
    return { id, key: [String(value)], result: { fraction: [String(n), String(d)], unit: 'ms' } };
  });
  const chart = buildLineChart({ plan: { sources: [{ keys: ['A'] }], display: { kind: 'number' } }, rows },
    { xKind: 'number', yLabel: 'Latency' });
  for (const width of [280, 560]) {
    const { bounds, xTicks, yTicks, series } = layoutLineChart(chart, width);
    // Y includes padding. Read its displayed endpoints as a reader would.
    const x = scaleLinear(endpoints(values), [bounds.left, bounds.right]);
    const y = scaleLinear(endpoints(yTicks).map(tick => Number(tick.label)), [bounds.bottom, bounds.top]);
    checkTicks(xTicks, 'x', x);
    checkTicks(yTicks, 'y', y);
    assert.equal(series[0].points.length, values.length);
    for (const [i, value] of values.entries()) {
      const { px, py } = series[0].points[i];
      near(px, x(value), 'Sample X ' + value);
      near(py, y(value), 'Sample Y ' + value);
      assert.ok(py >= bounds.top && py <= bounds.bottom);
    }
    if (width === 560) {
      const labels = chartDrawing(chart).filter(item => item.kind === 'text').map(item => item.label);
      for (const tick of [...xTicks, ...yTicks]) assert.ok(labels.includes(tick.label));
    }
  }
}

function checkWorksheet(values, scale) {
  const rows = values.map((value, row) => ({ row, values: [String(value), String(value)], numbers: [value, value] }));
  const { unitPoints } = planWorksheetPlot({ rows }, [0, 1], { x: 0, y: 1 }, { scales: { x: scale, y: scale } });
  assert.equal(unitPoints.length, values.length);
  const [first, last] = endpoints(unitPoints);
  assert.ok(last.plotX - first.plotX > 100 && first.plotY - last.plotY > 50);
  // Fit to the two markers to allow for the plot's margins and padding.
  for (const axis of ['plotX', 'plotY']) {
    const makeScale = scale === 'log' ? scaleLog : scaleLinear;
    const reference = makeScale(endpoints(values), [first[axis], last[axis]]);
    for (const [i, value] of values.entries()) {
      near(unitPoints[i][axis], reference(value), scale + ' ' + axis + ' ' + value);
    }
  }
}

for (const values of samples) {
  checkEvidence(values);
  checkWorksheet(values, 'linear');
}
for (const values of [[0.1, 1, 10, 100], [2, 3, 11, 97], [1e-5, 0.01, 100, 1e5]]) {
  checkWorksheet(values, 'log');
}
// Rebuild instants from the printed UTC ticks and any shared axis caption.
for (const start of ['1900-02-28', '1969-12-31', '2024-02-29', '2025-12-31T23:59:59.992Z']) {
  for (const duration of [16, 15000, 86400000, 86400000 * 180, 86400000 * 1500]) {
    const times = [Date.parse(start), Date.parse(start) + duration];
    const axis = worksheetCalendarScale(times);
    const reference = scaleUtc(times, times.map(axis.at));
    const prefix = axis.context && axis.context + (axis.context.length === 4 ? '-' : ' ');
    assert.ok(axis.ticks.length > 1);
    for (const { label, fraction } of axis.ticks) {
      const full = prefix + label;
      const time = Date.parse(full.includes(' ') ? full.replace(' ', 'T') + 'Z' : full);
      assert.ok(Math.abs(reference(time) - fraction) < 1e-6, full);
    }
  }
}
console.log('Decimal.js verified 972 boundary coordinates. D3 verified worksheet positions, UTC ticks, evidence axes and editable chart labels.');
