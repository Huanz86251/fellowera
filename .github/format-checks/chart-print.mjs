// The same observations appear with a gap, a blocked estimate and a valid estimate.
import { Buffer } from 'node:buffer';
import { exportChartPdf } from '../../src/evidence/chart-drawing.js';
import { buildLineChart } from '../../src/evidence/line-chart.js';

const files = {};
for (const mode of ['gap', 'conflict', 'estimate']) {
  const rows = [0, 6, null, 2, 9].map((value, index) => ({
    id: 'row' + index, key: [String(index)],
    ...(value === null ? { issues: [{ code: mode === 'conflict' ? 'duplicate-key' : 'missing-value' }] } :
      { result: { fraction: [String(value), '1'], unit: 'ms' } }),
  }));
  const plan = { sources: [{ keys: ['A'] }], display: { kind: 'number', places: 1 } };
  const chart = buildLineChart({ plan, rows }, { title: 'Response time', xLabel: 'Time', yLabel: 'Latency',
    xKind: 'number', interpolation: mode === 'gap' ? 'none' : 'linear' });
  const pdf = await exportChartPdf(chart, AbortSignal.timeout(10_000));
  files[mode] = Buffer.from(await pdf.arrayBuffer()).toString('base64');
}

// Exact series keys can differ even when regular text wrapping would collapse them.
const rows = ['North east', 'North east ', 'North  east'].flatMap((key, i) => [1, 2].map((x) => ({
  id: i + '-' + x, key: [String(x), key], result: { fraction: [String(i * 2 + x), '1'], unit: 'ms' },
})));
const plan = { sources: [{ keys: ['A', 'B'] }], display: { kind: 'number', places: 1 } };
const grouped = buildLineChart({ plan, rows }, { xKind: 'number', seriesKey: 1 });
const pdf = await exportChartPdf(grouped, AbortSignal.timeout(10_000));
files.grouped = Buffer.from(await pdf.arrayBuffer()).toString('base64');
console.log(JSON.stringify(files));
