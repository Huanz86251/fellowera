import assert from 'node:assert/strict';
import test from 'node:test';
import { dashPattern } from '../src/diagram/styles.js';
import { calculate, changedCalculationRows, replayCarriedCalculation, validateCalculationPlan } from '../src/evidence/calculation.js';
import { exactDecimal, parseDecimal, roundedDecimal } from '../src/evidence/decimal.js';
import { buildLineChart, chartEvidenceRecord, layoutLineChart, readChartEvidenceRecord } from '../src/evidence/line-chart.js';
import { publicationSource } from '../src/evidence/publication-sources.js';

function cell(value) {
  if (value == null || typeof value === 'object') return value;
  return { text: String(value), raw: String(value), type: typeof value === 'number' ? 'n' : 's', issue: false };
}

function table(id, values, { revision = 'one', first = 4 } = {}) {
  return {
    id, documentId: id + '-workbook', name: id + '.xlsx', revision, sheet: { index: 0, name: 'Purchases' },
    range: 'B' + first + ':E' + (first + values.length), left: 1,
    rows: [['Match ID', 'Amount', 'Adjustment', 'Unit'], ...values].map((row, i) => ({
      row: first - 1 + i, cells: row.map(cell),
    })),
  };
}

function plan() {
  return {
    version: 1, sources: [{ id: 'A', keys: ['B'] }, { id: 'B', keys: ['B'] }],
    inputs: [
      { id: 'amount', source: 'A', column: 'C', unit: 'items', unitColumn: 'E' },
      { id: 'excluded', source: 'A', column: 'D', unit: 'items', unitColumn: 'E' },
      { id: 'partOne', source: 'B', column: 'C', unit: 'items', unitColumn: 'E' },
      { id: 'partTwo', source: 'B', column: 'D', unit: 'items', unitColumn: 'E' },
    ],
    steps: [
      { id: 'baseline', op: 'subtract', args: ['amount', 'excluded'] },
      { id: 'comparison', op: 'add', args: ['partOne', 'partTwo'] },
      { id: 'difference', op: 'subtract', args: ['baseline', 'comparison'] },
      { id: 'decline', op: 'divide', args: ['difference', 'baseline'] },
    ],
    output: 'decline', display: { kind: 'percent', places: 1 },
  };
}

const january = ['2026-01', 1200, 200, 'items'];
const januaryB = ['2026-01', 420, 438, 'items'];
const march = ['2026-03', 800, 100, 'items'];
const marchB = ['2026-03', 230, 370, 'items'];

test('matches the two original ranges by key and retains the 14.2% operands and exact steps', () => {
  const receipt = calculate(plan(), [table('A', [march, january]), table('B', [januaryB, marchB])]);
  const row = receipt.rows.find(({ key }) => key[0] === '2026-01');
  assert.deepEqual(row.result, { exact: '0.142', display: '14.2%', unit: '', fraction: ['71', '500'] });
  assert.deepEqual(row.inputs.map(({ location, raw }) => [location.revision, location.range, raw]), [
    ['one', 'C6', '1200'], ['one', 'D6', '200'], ['one', 'C5', '420'], ['one', 'D5', '438'],
  ]);
  assert.deepEqual(row.steps.map(({ exact }) => exact), ['1000', '858', '142', '0.142']);
  assert.deepEqual(row.matches.map(({ locations }) => locations[0].keys[0].location.range), ['B6', 'B5']);
  assert.equal(receipt.rounding, 'half-away-from-zero');
  assert.deepEqual(JSON.parse(JSON.stringify(receipt)), receipt);
});

test('recalculates the published 14.2% and detects changes to the carried steps or result', () => {
  const { rows: [row] } = calculate(plan(), [table('A', [january]), table('B', [januaryB])]);
  const carried = publicationSource({ row }, null, (_zh, en) => en);
  assert.deepEqual(replayCarriedCalculation(carried), { status: 'matched', display: '14.2%' });

  const misleading = structuredClone(carried);
  misleading.result.display = '14.3%';
  assert.deepEqual(replayCarriedCalculation(misleading), { status: 'mismatch', display: '14.2%' });
  const fractionChanged = structuredClone(carried);
  fractionChanged.result.fraction = ['72', '500'];
  assert.deepEqual(replayCarriedCalculation(fractionChanged), { status: 'mismatch', display: '14.2%' });

  const incorrectStep = structuredClone(carried);
  incorrectStep.steps[1].exact = '859';
  assert.deepEqual(replayCarriedCalculation(incorrectStep), { status: 'mismatch', step: 'comparison' });
  const missingInput = structuredClone(carried);
  missingInput.inputs.pop();
  assert.deepEqual(replayCarriedCalculation(missingInput), { status: 'unavailable' });
  const incompatible = structuredClone(carried);
  incompatible.inputs[2].unit = 'kg';
  assert.deepEqual(replayCarriedCalculation(incompatible), { status: 'unavailable', reason: 'unit-conflict' });
});

test('replays a carried direct result with a long exact fraction and reports a zero denominator', () => {
  const draft = plan();
  draft.output = 'amount';
  draft.display = { kind: 'number', places: 2 };
  const tiny = { text: '1e-200', raw: '1e-200', type: 'n' };
  const { rows: [row] } = calculate(draft, [table('A', [['2026-01', tiny, 200, 'items']]), table('B', [januaryB])]);
  assert.match(row.result.exact, /^1\/1[0]{200}$/u);
  const carried = publicationSource({ row }, null, (_zh, en) => en);
  assert.deepEqual(replayCarriedCalculation(carried), { status: 'matched', display: '0.00' });

  carried.inputs.push({ id: 'zero', exact: '0', unit: '' });
  carried.steps.push({ id: 'ratio', op: 'divide', args: ['amount', 'zero'] });
  assert.deepEqual(replayCarriedCalculation(carried), { status: 'unavailable', reason: 'zero-denominator' });
});

test('replays on independently reordered sheets and records changed locations and values', () => {
  const before = calculate(plan(), [table('A', [march, january]), table('B', [januaryB, marchB])]);
  const after = calculate(before.plan, [
    table('A', [january, march], { revision: 'two' }),
    table('B', [marchB, ['2026-01', 430, 438, 'items']], { revision: 'two' }),
  ]);
  const changes = changedCalculationRows(before, after);
  assert.equal(changes.length, 2);
  const jan = changes.find(({ key }) => key[0] === '2026-01');
  assert.equal(jan.before.result.display, '14.2%');
  assert.equal(jan.after.result.display, '13.2%');
  assert.equal(jan.after.inputs[2].location.range, 'C6');
  assert.equal(jan.after.inputs[2].location.revision, 'two');
  assert.deepEqual(changedCalculationRows(after, after), []);
});

test('preserves a text key with leading zeros and reports both duplicate candidates', () => {
  const a = ['0041', 1200, 200, 'items'];
  const b = ['0041', 420, 438, 'items'];
  const { rows } = calculate(plan(), [table('A', [a, a]), table('B', [['41', 420, 438, 'items'], b])]);
  assert.deepEqual(rows.map(({ result, issues }) => [result, issues[0].code]), [[null, 'duplicate-key'], [null, 'missing-row']]);
  assert.deepEqual(rows[0].matches[0].locations.map(({ keys }) => keys[0].location.range), ['B5', 'B6']);
});

test('reports missing row, blank operands, worksheet errors and empty match keys', () => {
  const broken = { raw: '#DIV/0!', text: '#DIV/0!', type: 'e', issue: true };
  const result = calculate(plan(), [
    table('A', [january, march, ['', 400, 20, 'items']]),
    table('B', [['2026-01', null, broken, 'items']]),
  ]);
  assert.deepEqual(result.rows[0].issues.map(({ code }) => code), ['missing-value', 'cell-error']);
  assert.equal(result.rows[1].issues[0].code, 'missing-row');
  assert.equal(result.issues[0].location.range, 'B7');
  assert.equal(result.issues[0].code, 'missing-key');
});

test('preserves stored formula values and requires an explicit cache choice', () => {
  const cached = { raw: '420', text: '420.0', type: 'n', formula: 'SUM(F2:G2)', issue: false };
  const empty = { raw: '', text: '', type: 'n', formula: 'H2', issue: true };
  const input = [table('A', [january]), table('B', [['2026-01', cached, 438, 'items']])];
  const draft = plan();
  assert.equal(calculate(draft, input).rows[0].issues[0].code, 'formula-cache-review');
  draft.inputs[2].acceptCached = true;
  const row = calculate(draft, input).rows[0];
  assert.equal(row.result.display, '14.2%');
  assert.equal(row.inputs[2].formula, 'SUM(F2:G2)');
  assert.equal(row.inputs[2].text, '420.0');
  assert.equal(calculate(draft, [input[0], table('B', [['2026-01', empty, 438, 'items']])]).rows[0].issues[0].code,
    'formula-cache-missing');
});

test('distinguishes a saved empty formula string from a missing cache in worksheet calculations', () => {
  const empty = { raw: '', text: '', type: 's', formula: 'IF(1=1,"","no")', issue: false };
  const missing = { raw: '', text: '', type: 's', formula: '2+3', issue: true };
  const sources = [table('dispatch', [['0017', empty, missing, 42]])];
  const draft = {
    version: 1, sources: [{ id: 'dispatch', keys: ['B'], acceptCached: true, filters: [{ column: 'C', equals: '' }] }],
    inputs: [{ id: 'quantity', source: 'dispatch', column: 'E' }], steps: [], output: 'quantity',
  };
  const approved = calculate(draft, sources);
  assert.deepEqual(approved.issues, []);
  const result = approved.rows[0];
  assert.equal(result.result.exact, '42');
  assert.equal(result.matches[0].locations[0].filters[0].raw, '');

  draft.sources[0].acceptCached = false;
  assert.equal(calculate(draft, sources).issues[0].code, 'formula-cache-review');

  draft.sources[0].acceptCached = true;
  draft.sources[0].filters[0].column = 'D';
  assert.equal(calculate(draft, sources).issues[0].code, 'formula-cache-missing');

  draft.sources[0].filters = [];
  draft.inputs[0].column = 'C';
  draft.inputs[0].acceptCached = true;
  const operand = calculate(draft, sources).rows[0];
  assert.equal(operand.result, null);
  assert.equal(operand.issues[0].code, 'missing-value');
});

test('rejects zero denominators, conflicting worksheet units and a unit-bearing percentage', () => {
  const a = table('A', [['2026-01', 200, 200, 'items']]);
  const b = table('B', [januaryB]);
  assert.equal(calculate(plan(), [a, b]).rows[0].issues[0].code, 'zero-denominator');
  assert.equal(calculate(plan(), [a, table('B', [['2026-01', 420, 438, 'kg']])]).rows[0].issues[0].code, 'unit-conflict');
  const draft = plan();
  draft.output = 'baseline';
  assert.equal(calculate(draft, [a, b]).rows[0].issues[0].code, 'percent-requires-ratio');
});

test('uses literal filters, exact decimal rounding and simple aggregates', () => {
  const draft = plan();
  draft.sources[0].filters = [{ column: 'E', equals: 'items' }];
  draft.steps = [{ id: 'mean', op: 'mean', args: ['amount', 'excluded', 'partOne', 'partTwo'] }];
  draft.output = 'mean';
  draft.display = { kind: 'number', places: 2 };
  const a = table('A', [['2026-01', 1.005, 1.005, 'items'], ['2026-01', 6, 8, 'kg']]);
  const b = table('B', [['2026-01', 1.005, 1.005, 'items']]);
  const row = calculate(draft, [a, b]).rows[0];
  assert.equal(row.result.display, '1.01');
  assert.equal(row.result.exact, '1.005');
  assert.equal(row.matches[0].locations[0].filters[0].location.range, 'E5');
  assert.equal(roundedDecimal(parseDecimal('-1.005'), 2, false), '-1.01');
  assert.equal(exactDecimal(parseDecimal('+.5e-2')), '0.005');
});

test('uses a count-only workbook as an exact denominator and marks affected key results on replay', () => {
  const divideByRows = {
    version: 1, sources: [{ id: 'B', keys: [] }, { id: 'A', keys: ['B'] }],
    inputs: [{ id: 'quantity', source: 'A', column: 'C', unit: 'items' }, { id: 'count', source: 'B', measure: 'dataRows' }],
    steps: [{ id: 'perRow', op: 'divide', args: ['quantity', 'count'] }],
    output: 'perRow', display: { kind: 'number', places: 2 },
  };
  const keyed = table('A', [['2026-01', 858, null, 'items']]);
  const rows = Array.from({ length: 39 }, () => [null, null, null, null]);
  rows[1][0] = 'Unrelated row label';
  const before = calculate(divideByRows, [keyed, table('B', rows)]);
  const value = before.rows[0];
  assert.deepEqual(value.result, { exact: '22', display: '22.00', unit: 'items / rows', fraction: ['22', '1'] });
  assert.deepEqual(value.matches.map(({ source }) => source), ['A']);
  assert.deepEqual(value.inputs[0].dimensions, { rows: 40, columns: 4, headerRows: 1, dataRows: 39,
    populatedDataRows: 1, populatedDataColumns: 1 });
  assert.equal(value.inputs[0].location.range, 'B4:E43');
  assert.equal(value.inputs[0].measure, 'dataRows');
  assert.equal(value.inputs[1].location.range, 'C5');
  assert.equal(before.sources[0].header, true);
  const chart = buildLineChart(before, { xKind: 'month' });
  assert.equal(chart.series[0].points[0].value.exact, '22');
  assert.equal(chart.series[0].points[0].rowId, value.id);
  const after = calculate(before.plan, [keyed, table('B', [...rows, [null, null, null, null]], { revision: 'two' })]);
  const [changed] = changedCalculationRows(before, after);
  assert.equal(changed.after.result.exact, '21.45');
  assert.equal(changed.after.inputs[0].location.revision, 'two');
});

test('counts populated rows independently of formula value cache and guards a zero count', () => {
  const draft = plan();
  draft.sources[1].keys = [];
  draft.inputs = [draft.inputs[0], { id: 'rowCount', source: 'B', measure: 'populatedDataRows' }];
  draft.steps = [{ id: 'ratio', op: 'divide', args: ['amount', 'rowCount'] }];
  draft.output = 'ratio';
  draft.display = { kind: 'number', places: 0 };
  const a = table('A', [january]);
  const blank = table('B', [[null, null, null, null]]);
  assert.equal(calculate(draft, [a, blank]).rows[0].issues[0].code, 'zero-denominator');
  const uncached = { raw: '', text: '', type: 'n', formula: 'D2', issue: true };
  const present = table('B', [[null, null, uncached, null]]);
  const result = calculate(draft, [a, present]).rows[0];
  assert.deepEqual(result.issues, []);
  assert.equal(result.result.exact, '1200');
  assert.equal(result.inputs[1].raw, '1');
  assert.throws(() => validateCalculationPlan({ ...draft, inputs: [draft.inputs[0], { ...draft.inputs[1], column: 'D' }] }),
    /without column/);
});

test('validates unique mapping identifiers, references and complete physical reads', () => {
  const draft = plan();
  draft.steps[0].args = ['comparison', 'excluded'];
  assert.throws(() => validateCalculationPlan(draft), /earlier step/);
  const invalid = plan();
  invalid.inputs[2].column = 'A';
  const tables = [table('A', [january]), table('B', [januaryB])];
  assert.throws(() => calculate(invalid, tables), /outside B.xlsx/);
  tables[0].rows[1].row = 0;
  assert.throws(() => calculate(plan(), tables), /physical data range/);
});

test('builds a sorted monthly series with a real gap and links the points to calculation rows', () => {
  const receipt = calculate(plan(), [table('A', [march, january]), table('B', [januaryB, marchB])]);
  const chart = buildLineChart(receipt, { xKind: 'month', title: 'Monthly decline', yLabel: 'Decline' });
  assert.deepEqual(chart.series[0].points.map(({ label, status, value }) => [label, status, value?.display]), [
    ['2026-01', 'calculated', '14.2%'], ['2026-02', 'missing', undefined], ['2026-03', 'calculated', '14.3%'],
  ]);
  const claim = receipt.rows.find(({ id }) => chart.series[0].points[0].rowId === id);
  assert.equal(claim.inputs[0].location.range, 'C6');
  assert.equal(chart.unit, '%');
  assert.deepEqual(layoutLineChart(chart).series[0].segments.map((segment) => segment.length), [1, 1]);
});

test('distinguishes collapsed chart labels without merging or renaming source keys', () => {
  function plot(names) {
    const rows = names.map((name, i) => ({
      id: 'row' + i, key: ['1', name], result: { fraction: [String(i), '1'], unit: 'ms' },
    }));
    return buildLineChart({ rows, plan: { sources: [{ keys: ['A', 'B'] }], display: { kind: 'number' } } },
      { xKind: 'number', seriesKey: 1 });
  }
  const names = ['North  east', 'North east', 'North east '];
  const chart = plot(names);
  for (const width of [280, 560]) {
    const labels = layoutLineChart(chart, width).legend.entries;
    assert.deepEqual(labels.map(({ lines }) => lines.map(({ value }) => value).join(' ')),
      ['[1] North··east', '[2] North·east', '[3] North·east·']);
    assert.deepEqual(labels.map(({ color }) => color), chart.series.map(({ color }) => color));
  }
  assert.deepEqual(chart.series.map(({ name, points }) => [name, points[0].rowId]),
    names.map((name, i) => [name, 'row' + i]));
  const mixed = plot(['A B', 'A\tB', 'A·B', '[1] A·B']);
  const visible = layoutLineChart(mixed).legend.entries.map(({ lines }) => lines.map(({ value }) => value).join(' '));
  assert.equal(new Set(visible).size, 4);
  const usual = ['North east', 'North west'];
  assert.deepEqual(layoutLineChart(plot(usual)).legend.entries.map(({ name }) => name), usual);
});

test('keeps the available source row when a month is unresolved', () => {
  const receipt = calculate(plan(), [table('A', [january, march]), table('B', [januaryB])]);
  const chart = buildLineChart(receipt, { xKind: 'month' });
  const point = chart.series[0].points[2];
  assert.equal(point.status, 'unresolved');
  assert.equal(point.y, null);
  assert.equal(receipt.rows.find(({ id }) => point.rowId === id).inputs[0].location.range, 'C6');
});

test('derives only bracketed months and retains the original gaps and precise endpoint proof', () => {
  const tables = [
    table('A', [march, january], { revision: 'sha256:' + 'a'.repeat(64) }),
    table('B', [januaryB, marchB], { revision: 'sha256:' + 'b'.repeat(64) }),
  ];
  const receipt = calculate(plan(), tables);
  const options = { xKind: 'month', start: '2025-12', end: '2026-04' };
  const plain = buildLineChart(receipt, options);
  const chart = buildLineChart(receipt, { ...options, interpolation: 'linear' });
  const series = chart.series[0];
  assert.deepEqual(series.points, plain.series[0].points);
  assert.deepEqual(series.points.filter(({ value }) => !value).map(({ label }) => label), ['2025-12', '2026-02', '2026-04']);
  const [span] = series.interpolations;
  assert.equal(series.interpolations.length, 1);
  assert.deepEqual([span.from.label, span.to.label], ['2026-01', '2026-03']);
  const [february] = span.points;
  assert.equal(february.label, '2026-02');
  assert.equal(february.status, 'interpolated');
  assert.equal(february.weight, '0.5');
  assert.deepEqual(february.value, { exact: '997/7000', fraction: ['997', '7000'], display: '14.2%', unit: '' });
  assert.equal(receipt.rows.find(({ id }) => id === span.from.rowId).inputs[0].location.range, 'C6');
  assert.equal(receipt.rows.find(({ id }) => id === span.to.rowId).inputs[0].location.range, 'C5');
  const plotted = layoutLineChart(chart);
  assert.deepEqual(plotted.series[0].segments.map((segment) => segment.length), [1, 1]);
  assert.equal(plotted.legend.entries[0].strokeStyle, 'dash');
  const [dash, gap] = dashPattern('dash', 2);
  for (const width of [280, 560]) {
    const { legend } = layoutLineChart(chart, width);
    assert.ok(legend.sampleWidth >= 2 * dash + gap);
    assert.ok(legend.labelInset > legend.sampleWidth);
  }
  assert.match(plotted.legend.entries[0].name, /Linear interpolation.*2026-01.*2026-03/u);

  const portable = JSON.parse(JSON.stringify(chartEvidenceRecord(chart, receipt)));
  assert.equal(portable.derivedSeries[0].method, 'linear');
  assert.equal(portable.derivedSeries[0].intervals[0].points[0].value.exact, '997/7000');
  const restored = readChartEvidenceRecord(portable);
  assert.equal(restored.settings.interpolation, 'linear');
  const moved = calculate(plan(), [table('A', [january, march]), table('B', [marchB, januaryB])]);
  const rebuilt = buildLineChart(moved, restored.settings);
  assert.deepEqual(rebuilt.series[0].interpolations, series.interpolations);
  assert.equal(moved.rows.find(({ id }) => id === span.from.rowId).inputs[0].location.range, 'C5');
  assert.throws(() => readChartEvidenceRecord({ ...portable, chart: { ...portable.chart, interpolation: 'spline' } }),
    /chart settings/u);
  assert.equal(readChartEvidenceRecord(chartEvidenceRecord(plain, receipt)).settings.interpolation, undefined);
});

test('uses exact ordered numeric spacing and breaks the derived spans at unresolved duplicate keys', () => {
  const entries = ['2', '5', '10'].map((key) => [key, 1200, 200, 'items']);
  const current = [['2', 420, 438, 'items'], ['10', 280, 320, 'items']];
  const settings = { xKind: 'number', interpolation: 'linear' };
  const receipt = calculate(plan(), [table('A', entries), table('B', current)]);
  const [series] = buildLineChart(receipt, settings).series;
  assert.deepEqual(series.points.map(({ label }) => label), ['2', '5', '10']);
  assert.equal(series.points[1].status, 'unresolved');
  const [estimate] = series.interpolations[0].points;
  assert.deepEqual({ label: estimate.label, weight: estimate.weight, exact: estimate.value.exact, display: estimate.value.display },
    { label: '5', weight: '0.375', exact: '0.23875', display: '23.9%' });

  const repeat = ['6', 1200, 200, 'items'];
  const conflicted = calculate(plan(), [table('A', [...entries, repeat, repeat]), table('B', current)]);
  assert.deepEqual(buildLineChart(conflicted, settings).series[0].interpolations, []);
});

test('orders numeric keys by value and rejects two spellings of the same plotted X', () => {
  const input = [table('A', [['10', 1200, 200, 'items'], ['2', 1200, 200, 'items']]),
    table('B', [['2', 420, 438, 'items'], ['10', 420, 438, 'items']])];
  const chart = buildLineChart(calculate(plan(), input), { xKind: 'number' });
  assert.deepEqual(chart.series[0].points.map(({ label }) => label), ['2', '10']);
  const duplicate = [table('A', [['10.00', 1200, 200, 'items'], ['10', 1200, 200, 'items']]), input[1]];
  assert.throws(() => buildLineChart(calculate(plan(), duplicate), { xKind: 'number' }), /one result/);
});

function measuredChart(values, kind = 'number') {
  const rows = values.map((label, id) => {
    const { n, d } = parseDecimal(label);
    return { id, key: [label], result: { fraction: [String(n), String(d)], unit: 'ms' } };
  });
  return buildLineChart({ plan: { sources: [{ keys: ['A'] }], display: { kind } }, rows },
    { xKind: 'number', yLabel: 'Latency' });
}

test('keeps tightly spaced coordinates distinct on both chart axes', () => {
  for (const values of [['100000', '100001'], ['-23.0000002', '-23.0000001'],
    ['1e-80', '1.000002e-80'], ['10000000000000000', '10000000000000002']]) {
    const chart = measuredChart(values);
    for (const width of [280, 560]) {
      const { xTicks, yTicks, bounds, series } = layoutLineChart(chart, width, 188);
      assert.equal(Number(xTicks[0].label), chart.xMin);
      assert.equal(Number(xTicks.at(-1).label), chart.xMax);
      for (const ticks of [xTicks, yTicks]) {
        assert.ok(ticks.length >= 2, values.join(' to '));
        for (let i = 1; i < ticks.length; i++) assert.ok(Number(ticks[i].label) > Number(ticks[i - 1].label), values.join(' to '));
      }
      const [a, b] = series[0].points;
      assert.equal(a.px, bounds.left);
      assert.equal(b.px, bounds.right);
      assert.ok(a.py > b.py && a.py <= bounds.bottom && b.py >= bounds.top);
    }
  }
});

test('plots equal intervals at a large numeric offset without shifting the middle reading', () => {
  const values = ['1000000000000000', '1000000000000001', '1000000000000002'];
  const plot = layoutLineChart(measuredChart(values));
  const [a, b, c] = plot.series[0].points;
  assert.deepEqual([a.x, b.x, c.x], values.map(Number));
  assert.equal(b.px, (a.px + c.px) / 2);
  assert.equal(b.py, (a.py + c.py) / 2);
  const percent = measuredChart(['0.25000001', '0.25000002'], 'percent');
  assert.deepEqual(percent.series[0].points.map(point => point.y), [25.000001, 25.000002]);
});

test('rounds exact chart values once and refuses to plot distinct observations as identical', () => {
  const near = measuredChart(['1', '1.00000000000000011103']);
  assert.deepEqual(near.series[0].points.map(({ y }) => y), [1, 1 + Number.EPSILON]);
  const row = (month, n, d = '1') => ({
    id: month, key: [month], result: { fraction: [n, d], unit: 'ms' },
  });
  const rows = [row('2026-01', '9007199254740992'), row('2026-02', '18014398509481984', '2'),
    row('2026-03', '9007199254740993')];
  const receipt = { plan: { sources: [{ keys: ['A'] }], display: { kind: 'number' } }, rows };
  assert.throws(() => buildLineChart(receipt, { xKind: 'month' }), /chart scale/);
  const chart = buildLineChart(receipt, { xKind: 'month', end: '2026-02' });
  assert.deepEqual(chart.series[0].points.map(({ y }) => y), [2 ** 53, 2 ** 53]);
});

test('numeric tick labels keep their positions when adjacent readings use scientific notation', () => {
  const plot = layoutLineChart(measuredChart(['1e-50', '1.00123e-50']));
  const span = 1.00123e-50 - 1e-50;
  for (const { x, label } of plot.xTicks) {
    const fraction = (Number(label) - 1e-50) / span;
    const distance = Math.abs(plot.bounds.left + fraction * (plot.bounds.right - plot.bounds.left) - x);
    assert.ok(distance < 0.1, label + ' is displaced by ' + distance + ' pixels');
  }
});
