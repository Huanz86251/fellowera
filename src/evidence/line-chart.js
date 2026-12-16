import { measureFigureText, wrapFigureText } from '../diagram/scene.js';
import { add, compare, divide, exactDecimal, fraction, multiply, parseDecimal, roundedDecimal, subtract } from './decimal.js';
import { validateCalculationPlan } from './calculation.js';
import { readRange } from '../spreadsheet/cells.js';

const colors = ['#224d93', '#9e4122', '#277052', '#773e91', '#1b686e', '#805f16'];
const monthLabel = (index) => String(Math.floor(index / 12)).padStart(4, '0') + '-' + String(index % 12 + 1).padStart(2, '0');
const interpolationMethods = ['none', 'linear'];
const missingIssues = new Set(['missing-row', 'missing-value']);

function monthValue(text) {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text);
  if (!match || match[1] === '0000') throw new Error('Use months in YYYY-MM format.');
  return Number(match[1]) * 12 + Number(match[2]) - 1;
}

function pointValue(result, percent, allowSmall = false) {
  if (!result) return null;
  const [n, d] = result.fraction;
  if (n === '0') return 0;
  const magnitude = n.replace(/^-/, '');
  const mantissa = (digits) => Number(digits[0] + '.' + digits.slice(1, 17));
  const exponent = magnitude.length - d.length + (percent ? 2 : 0);
  const absolute = mantissa(magnitude) / mantissa(d) * 10 ** exponent;
  if (!Number.isFinite(absolute) || absolute > 1e100 || !allowSmall && absolute < 1e-100) {
    throw new Error('A value exceeds the supported chart scale.');
  }
  return n.startsWith('-') ? -absolute : absolute;
}

const axisFraction = (order) => typeof order === 'number' ? fraction(BigInt(order)) : order;
const resultFraction = ({ fraction: [n, d] }) => fraction(BigInt(n), BigInt(d));

function interpolateGaps(source, plotted, missingRows, seriesIndex, display) {
  const intervals = [];
  let previous = -1;
  const percent = display.kind === 'percent';
  for (let index = 0; index < source.length; index++) {
    const point = source[index];
    if (!point.value) {
      if (point.status !== 'missing' && !missingRows.has(point.rowId)) previous = -1;
      continue;
    }
    if (previous >= 0 && index - previous > 1) {
      const from = plotted[previous];
      const to = plotted[index];
      const left = axisFraction(source[previous].order);
      const span = subtract(axisFraction(point.order), left);
      const start = resultFraction(from.value);
      const change = subtract(resultFraction(to.value), start);
      const points = source.slice(previous + 1, index).map((missing, offset) => {
        const weight = divide(subtract(axisFraction(missing.order), left), span);
        const number = add(start, multiply(change, weight));
        const value = { exact: exactDecimal(number), display: roundedDecimal(number, display.places, percent),
          fraction: [String(number.n), String(number.d)], unit: from.value.unit };
        return { id: 'linear:' + seriesIndex + ':' + (previous + 1 + offset), label: missing.label,
          x: plotted[previous + 1 + offset].x, y: pointValue(value, percent, true), value,
          status: 'interpolated', weight: exactDecimal(weight) };
      });
      intervals.push({ from, to, points });
    }
    previous = index;
  }
  return intervals;
}

export function chartKeyColumns(receipt) {
  return receipt.plan.sources.find(({ keys }) => keys.length)?.keys ?? [];
}

export function buildLineChart(receipt, settings) {
  const { xKind, xKey = 0, seriesKey = null, title = '', xLabel = '', yLabel = '', start = '', end = '', interpolation = 'none' } = settings;
  const keyCount = chartKeyColumns(receipt).length;
  if (!['month', 'number'].includes(xKind) || !Number.isInteger(xKey) || xKey < 0 || xKey >= keyCount ||
    seriesKey !== null && (!Number.isInteger(seriesKey) || seriesKey < 0 || seriesKey >= keyCount || seriesKey === xKey)) {
    throw new Error('Choose a match key for the horizontal axis and a different key for the series.');
  }
  if (!interpolationMethods.includes(interpolation)) throw new Error('Choose a supported method for missing observations.');
  const percent = receipt.plan.display.kind === 'percent';
  const units = new Set(receipt.rows.flatMap(({ result }) => result ? [result.unit] : []));
  if (units.size > 1) throw new Error('Choose calculation rows with one vertical unit.');
  const unit = percent ? '%' : ([...units][0] ?? '');
  const groups = new Map();
  for (const row of receipt.rows) {
    const label = row.key[xKey];
    const series = seriesKey === null ? '' : row.key[seriesKey];
    const order = xKind === 'month' ? monthValue(label) : parseDecimal(label);
    if (!groups.has(series)) groups.set(series, new Map());
    const group = groups.get(series);
    const key = xKind === 'month' ? order : order.n.toString() + '/' + order.d.toString();
    if (group.has(key)) throw new Error('Choose one result for each horizontal value in a series.');
    group.set(key, { label, order, rowId: row.id, value: row.result, y: pointValue(row.result, percent),
      status: row.result ? 'calculated' : 'unresolved' });
  }
  if (!groups.size) throw new Error('Calculate at least one matched key before building the chart.');
  if (groups.size > colors.length) throw new Error('Choose up to six plotted series.');
  const orders = [...groups.values()].flatMap((group) => [...group.values()].map(({ order }) => order));
  let first;
  let last;
  if (xKind === 'month') {
    first = start ? monthValue(start) : orders.reduce((a, b) => Math.min(a, b));
    last = end ? monthValue(end) : orders.reduce((a, b) => Math.max(a, b));
    if (last < first || last - first >= 240) throw new Error('Choose a time range from one to 240 months.');
  }
  const missingRows = new Set(interpolation === 'linear' ? receipt.rows.filter(({ result, issues }) =>
    !result && issues?.length && issues.every(({ code }) => missingIssues.has(code))).map(({ id }) => id) : []);
  const series = [...groups.keys()].sort().map((name, index) => {
    const group = groups.get(name);
    const points = xKind === 'month' ? Array.from({ length: last - first + 1 }, (_, i) => {
      const order = first + i;
      return group.get(order) ?? { label: monthLabel(order), order, rowId: null, value: null, y: null, status: 'missing' };
    }) : [...group.values()].sort((a, b) => compare(a.order, b.order));
    const plotted = points.map(({ order, ...point }) => ({
      ...point, x: xKind === 'month' ? order : pointValue({ fraction: [String(order.n), String(order.d)] }, false),
    }));
    return { name, color: colors[index], points: plotted, ...(interpolation === 'linear' && {
      interpolations: interpolateGaps(points, plotted, missingRows, index, receipt.plan.display),
    }) };
  });
  const xValues = series.flatMap(({ points }) => points.map(({ x }) => x));
  const xMin = Math.min(...xValues);
  const xMax = Math.max(...xValues);
  if (xKind === 'number' && new Set(xValues).size !== new Set(orders.map(({ n, d }) => String(n) + '/' + String(d))).size) {
    throw new Error('The horizontal values are too close together to show at this chart scale.');
  }
  return {
    version: 1, settings: { xKind, xKey, seriesKey, title, xLabel, yLabel, start, end, ...(interpolation !== 'none' && { interpolation }) },
    unit, series, xMin, xMax, aggregation: 'one-result-per-key', interpolation,
  };
}

export function chartEvidenceRecord(chart, receipt) {
  return { version: 1, chart: chart.settings, receipt, ...(chart.interpolation === 'linear' && {
    derivedSeries: chart.series.filter(({ interpolations }) => interpolations.length)
      .map(({ name, interpolations }) => ({ name, method: 'linear', intervals: interpolations })),
  }) };
}

export function readChartEvidenceRecord(value) {
  const { chart, receipt } = value ?? {};
  if (value?.version !== 1 || receipt?.version !== 1 || !Array.isArray(receipt.sources) ||
      !Array.isArray(receipt.rows) || !chart || !['month', 'number'].includes(chart.xKind)) {
    throw new Error('Choose a version 1 chart record saved with Download data and sources.');
  }
  const plan = validateCalculationPlan(receipt.plan);
  const references = new Map(receipt.sources.map((source) => [source?.id, source]));
  if (references.size !== receipt.sources.length || references.size !== plan.sources.length) {
    throw new Error('The chart record needs one original range for every source.');
  }
  const sources = plan.sources.map(({ id }) => {
    const source = references.get(id);
    if (source?.kind !== 'workbook' || typeof source.name !== 'string' || !source.name ||
        !Number.isInteger(source.sheet?.index) || source.sheet.index < 0 || typeof source.sheet.name !== 'string' ||
        typeof source.range !== 'string' || source.header !== undefined && typeof source.header !== 'boolean') {
      throw new Error('The chart record has an invalid worksheet reference.');
    }
    if (typeof source.revision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(source.revision)) {
      throw new Error('A saved chart needs the revision of a saved workbook. Recalculate with the saved file to reopen it elsewhere.');
    }
    readRange(source.range);
    return { id, name: source.name, sheet: { index: source.sheet.index, name: source.sheet.name }, range: source.range,
      revision: source.revision, header: source.header ?? true };
  });
  const { xKind, xKey = 0, seriesKey = null, title = '', xLabel = '', yLabel = '', start = '', end = '', interpolation = 'none' } = chart;
  const keys = chartKeyColumns({ plan });
  if (!Number.isInteger(xKey) || !keys[xKey] ||
      seriesKey !== null && (!Number.isInteger(seriesKey) || !keys[seriesKey] || seriesKey === xKey) ||
      !interpolationMethods.includes(interpolation) ||
      [title, xLabel, yLabel].some((text) => typeof text !== 'string' || text.length > 80) ||
      [start, end].some((month) => typeof month !== 'string' || month.length > 7)) {
    throw new Error('Check the chart settings in the saved record.');
  }
  return { plan, sources, settings: { xKind, xKey, seriesKey, title, xLabel, yLabel, start, end, ...(interpolation !== 'none' && { interpolation }) } };
}

function ticks(minimum, maximum, count) {
  return Array.from({ length: count }, (_, i) => minimum + i * (maximum - minimum) / (count - 1));
}

function tickText(value) {
  return Number(value.toPrecision(5)).toString();
}

function spacedHorizontalTicks(ticks) {
  const separated = [ticks[0]];
  const last = ticks.at(-1);
  function fits(left, right) {
    const gap = (measureFigureText(left.label, 13) + measureFigureText(right.label, 13)) / 2 + 10;
    return right.x - left.x >= gap;
  }
  for (const tick of ticks.slice(1, -1)) {
    if (fits(separated.at(-1), tick) && fits(tick, last)) separated.push(tick);
  }
  if (ticks.length > 1 && fits(separated.at(-1), last)) separated.push(last);
  return separated;
}

function verticalTicks(minimum, maximum) {
  const ideal = (maximum - minimum) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(ideal));
  const step = magnitude * [1, 2, 2.5, 5, 10].find((multiple) => multiple >= ideal / magnitude);
  const first = Math.floor(minimum / step);
  const last = Math.ceil(maximum / step);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

function layoutSeriesLegend(series, width, height, interpolationLabel) {
  const fontSize = 12;
  const lineHeight = 16;
  const inset = 24;
  const gutter = 18;
  const labelInset = 18;
  const entries = [];
  const labels = series.length > 1 ? series.map(({ name, color }, index) => ({ id: index, name, color })) : [];
  const intervals = series.flatMap(({ interpolations }) => interpolations);
  if (intervals.length) {
    const { from, to } = intervals[0];
    const name = intervals.length === 1 ? interpolationLabel + ' · ' + from.label + '–' + to.label : interpolationLabel;
    labels.push({ id: 'linear', name, color: '#566d62', strokeStyle: 'dash' });
  }
  if (!labels.length) return { height, fontSize, labelInset, entries };

  const columns = width >= 480 && labels.length > 1 ? 2 : 1;
  const columnWidth = (width - 2 * inset - (columns - 1) * gutter) / columns;
  let baseline = height + 8;
  for (let index = 0; index < labels.length; index += columns) {
    const row = labels.slice(index, index + columns).map((label, column) => {
      const x = inset + column * (columnWidth + gutter);
      const lines = wrapFigureText(label.name, columnWidth - labelInset, fontSize, measureFigureText)
        .map((value, line) => ({ value, y: baseline + line * lineHeight }));
      return { ...label, x, y: baseline - 4, lines };
    });
    entries.push(...row);
    baseline += Math.max(...row.map(({ lines }) => lines.length)) * lineHeight + 5;
  }
  return { height: baseline - 2, fontSize, labelInset, entries };
}

export function layoutLineChart(chart, width = 560, height = 310, interpolationLabel = 'Linear interpolation') {
  const bounds = {
    left: 94, right: width - 34,
    top: chart.settings.title ? 49 : 28, bottom: height - 56,
  };
  const domain = chart.series.flatMap(({ points }) => points.flatMap(({ y }) => y === null ? [] : [y]));
  const minimum = domain.length ? Math.min(...domain) : 0;
  const maximum = domain.length ? Math.max(...domain) : 1;
  const padding = (maximum - minimum) * 0.09 || (Math.abs(maximum) * 0.09 || 1);
  const scaleTicks = verticalTicks(minimum - padding, maximum + padding);
  const yMin = scaleTicks[0];
  const yMax = scaleTicks.at(-1);
  const scaleX = (x) => chart.xMin === chart.xMax ? (bounds.left + bounds.right) / 2 :
    bounds.left + (bounds.right - bounds.left) * (x - chart.xMin) / (chart.xMax - chart.xMin);
  const scaleY = (y) => bounds.bottom - (bounds.bottom - bounds.top) * (y - yMin) / (yMax - yMin);
  const tickCount = Math.max(2, Math.min(6, 1 + Math.floor((bounds.right - bounds.left) / 62)));
  const xDomain = chart.xMin === chart.xMax ? [chart.xMin] : ticks(chart.xMin, chart.xMax,
    chart.settings.xKind === 'month' ? Math.min(chart.xMax - chart.xMin + 1, tickCount) : Math.min(5, tickCount));
  const xTicks = spacedHorizontalTicks(xDomain.map((value) => chart.settings.xKind === 'month' ?
    { x: scaleX(Math.round(value)), label: monthLabel(Math.round(value)) } : { x: scaleX(value), label: tickText(value) }));
  const yTicks = scaleTicks.map((y) => ({ y: scaleY(y), label: tickText(y) }));
  const place = (point) => ({ ...point, px: scaleX(point.x), py: point.y === null ? null : scaleY(point.y) });
  const series = chart.series.map((entry) => {
    const segments = [];
    let segment = [];
    const points = entry.points.map((point) => {
      const display = place(point);
      if (display.py === null) {
        if (segment.length) segments.push(segment);
        segment = [];
      } else segment.push(display);
      return display;
    });
    if (segment.length) segments.push(segment);
    const interpolations = (entry.interpolations ?? []).map(({ from, to, points }) => ({
      from: place(from), to: place(to), points: points.map(place),
    }));
    return { ...entry, points, segments, interpolations };
  });
  return { width, height, bounds, xTicks, yTicks, series, legend: layoutSeriesLegend(series, width, height, interpolationLabel) };
}
