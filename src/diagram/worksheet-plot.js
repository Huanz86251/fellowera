import { previewPointPrefix, previewPrefix } from '../shared/text-segments.js';
import { projectionRowLimit } from '../spreadsheet/cells.js';
import { formatCalendarStamp } from '../spreadsheet/calendar.js';
import { fitImportedContour } from './imported-geometry.js';
import { boxItem, diagramDefaults, groupSelection, maxDiagramObjects, maxDiagramLabel } from './model.js';
import { maxContourCommands, pathCommand } from './paths.js';
import { measureFigureText } from './scene.js';
import { maxPlotSeries, normalizePlotLayout, normalizePlotMapping, normalizePlotScales } from './worksheet-plot-source.js';
import { worksheetCalendarScale } from './worksheet-plot-calendar.js';
export { plotColumns } from './worksheet-plot-source.js';

export const plotRowLimit = projectionRowLimit;
const seriesStyles = [
  ['#22538d', 'solid', 'circle'], ['#a24525', 'dash', 'square'],
  ['#1f7359', 'dash-dot', 'diamond'], ['#7b4583', 'dot', 'triangle'],
  ['#746310', 'solid', 'square'], ['#a32e57', 'dash', 'diamond'],
  ['#344c51', 'dash-dot', 'triangle'], ['#314b9a', 'dot', 'circle'],
];
const ink = '#263943';
const grid = '#dce5ea';
const segment = (x, y, endX, endY) => [pathCommand('M', x, y), pathCommand('L', endX, endY)];

function firstMatching(headers, pattern) {
  return headers.findIndex((label) => label !== null && pattern.test(label.trim()));
}

export function suggestPlotColumns(headers, left) {
  const series = firstMatching(headers, /^(?:series|group|trace|condition|组别|分组|系列|条件)\s*(?:[（(]|$)/iu);
  const lower = firstMatching(headers, /^(?:lower(?:\s+bound)?|low|下限|下界)\s*(?:[（(]|$)/iu);
  const upper = firstMatching(headers, /^(?:upper(?:\s+bound)?|high|上限|上界)\s*(?:[（(]|$)/iu);
  const candidates = headers.map((_, index) => index).filter((index) => headers[index] !== null && ![series, lower, upper].includes(index));
  const namedX = firstMatching(headers, /^(?:x|time|时间)\s*(?:[（(]|$)/iu);
  const namedY = firstMatching(headers, /^(?:y|signal|voltage|信号|电压)\s*(?:[（(]|$)/iu);
  // Reserve a recognized Y column before guessing X. Prefer a named column
  // over a blank spacer, but keep unlabeled data selectable.
  const other = reserved => candidates.find(index => index !== reserved && headers[index].trim()) ??
    candidates.find(index => index !== reserved);
  const x = namedX >= 0 ? namedX : other(namedY);
  const y = namedY >= 0 ? namedY : other(x);
  const at = (index) => index >= 0 ? index + left : null;
  return { x: at(x), y: at(y), series: at(series), lower: upper >= 0 ? at(lower) : null, upper: lower >= 0 ? at(upper) : null };
}

function axisLabels(values) {
  // Distinct labels can still imply a noticeably different position. Bound
  // rounding by the closer adjacent tick, including on logarithmic scales.
  const tolerance = values.map((value, index) => .001 * Math.min(...[values[index - 1], values[index + 1]]
    .filter(Number.isFinite).map((neighbor) => Math.abs(neighbor - value))));
  let labels;
  for (const digits of [6, 8, 10, 12, 14, 16, 17]) {
    labels = values.map((value) => typeof value === 'string' ? value : String(Number(value.toPrecision(digits))));
    if (labels.every((label, index) => typeof values[index] === 'string' ||
      Number.isFinite(Number(label)) && Math.abs(Number(label) - values[index]) <= tolerance[index])) break;
  }
  return labels;
}

function closeRangeScale(min, max, logarithmic = false) {
  const span = max - min;
  const magnitude = Math.max(Math.abs(min), Math.abs(max));
  if (!span) {
    if (!min || magnitude * Number.EPSILON > Number.MIN_VALUE) return null;
    return { at: () => .5, ticks: [{ fraction: .5, label: String(min) }] };
  }
  if (span > magnitude * Math.sqrt(Number.EPSILON) && span * Number.EPSILON > Number.MIN_VALUE) return null;

  // Subtract the origin before scaling. At large offsets even distinct
  // integers can have identical log10 values or unequal normalized steps.
  const offset = logarithmic ? (value) => Math.log1p((value - min) / min) : (value) => value - min;
  const extent = offset(max);
  const at = (value) => (.06 + offset(value) / extent) / 1.12;
  // Reduce the number of divisions when intermediate values round onto
  // each other or would leave visibly uneven gaps.
  let values;
  for (let steps = 4; steps > 0; steps--) {
    values = [min];
    for (let i = 1; i < steps; i++) {
      const delta = extent * (i / steps);
      values.push(min + (logarithmic ? min * Math.expm1(delta) : delta));
    }
    values.push(max);
    if (values.every((value, i) => Math.abs(offset(value) / extent * steps - i) < .01)) break;
  }
  const ticks = axisLabels(values).map((label) => ({ fraction: at(Number(label)), label }));
  return { at, ticks };
}

function axisScale(values) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const close = closeRangeScale(min, max);
  if (close) return close;
  const unit = Math.max(Math.abs(min), Math.abs(max)) || 1;
  let low = min / unit;
  let high = max / unit;
  if (low === high) {
    low -= .2;
    high += .2;
  }
  const pad = (high - low) * .06;
  low -= pad;
  high += pad;
  const stride = (high - low) / 5;
  // Use round steps in input units when the multiplication stays representable.
  const power = 10 ** Math.floor(Math.log10(stride * unit));
  const step = [1, 2, 2.5, 5, 10].map((multiple) => power * multiple / unit)
    .find((candidate) => Number.isFinite(candidate) && candidate >= stride) ?? stride;
  const first = Math.ceil(low / step);
  const last = Math.floor(high / step);
  const valuesAt = Number.isSafeInteger(first) && Number.isSafeInteger(last) && last - first >= 2 && last - first <= 9
    ? Array.from({ length: last - first + 1 }, (_, index) => (first + index) * step)
    : Array.from({ length: 5 }, (_, index) => low + (high - low) * (index + 1) / 6);
  const finiteTicks = valuesAt.filter((value) => Number.isFinite(value * unit));
  const labels = axisLabels(finiteTicks.map((value) => value * unit));
  return {
    at: (value) => (value / unit - low) / (high - low),
    ticks: finiteTicks.map((value, index) => ({ fraction: (value - low) / (high - low), label: labels[index] })),
  };
}

function logarithmicScale(values) {
  const close = closeRangeScale(Math.min(...values), Math.max(...values), true);
  if (close) return close;
  const logs = values.map(Math.log10);
  let low = Math.min(...logs);
  let high = Math.max(...logs);
  if (low === high) { low -= .25; high += .25; }
  const pad = (high - low) * .06;
  low -= pad;
  high += pad;
  const span = high - low;
  const first = Math.ceil(low);
  const last = Math.floor(high);
  const step = Math.max(1, Math.ceil((last - first + 1) / 7));
  const divisions = [];
  for (let power = Math.ceil(first / step) * step; power <= last; power += step) divisions.push(power);
  const positions = divisions.length > 1 ? divisions : Array.from({ length: 5 }, (_, index) => low + span * (index + 1) / 6);
  const labels = axisLabels(positions.map((power) => {
    const value = 10 ** power;
    return Number.isFinite(value) && value > 0 ? value : '10^' + Number(power.toFixed(2));
  }));
  const ticks = positions.map((power, index) => ({ fraction: (power - low) / span, label: labels[index] }));
  return { at: (value) => (Math.log10(value) - low) / span, ticks };
}

function markerCommands(kind, x, y) {
  const r = 4.7;
  if (kind === 'circle') {
    const k = .5522847498 * r;
    return [pathCommand('M', x - r, y), pathCommand('C', x - r, y - k, x - k, y - r, x, y - r),
      pathCommand('C', x + k, y - r, x + r, y - k, x + r, y),
      pathCommand('C', x + r, y + k, x + k, y + r, x, y + r),
      pathCommand('C', x - k, y + r, x - r, y + k, x - r, y), pathCommand('Z')];
  }
  const polygon = kind === 'square' ? [[-r, -r], [r, -r], [r, r], [-r, r]] :
    kind === 'diamond' ? [[0, -r * 1.3], [r, 0], [0, r * 1.3], [-r, 0]] : [[0, -r * 1.3], [r, r], [-r, r]];
  return [...polygon.map(([dx, dy], index) => pathCommand(index ? 'L' : 'M', x + dx, y + dy)), pathCommand('Z')];
}

function markPieces(samples, xAt, yAt) {
  const runs = [];
  let run = [];
  for (const sample of samples) {
    if (sample.y === null) {
      if (run.length > 1) runs.push(run);
      run = [];
    } else run.push(pathCommand(run.length ? 'L' : 'M', xAt(sample.x), yAt(sample.y)));
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

function vectorBox(commands) {
  const xs = [], ys = [];
  for (const { values } of commands) {
    for (let index = 0; index < values.length; index += 2) {
      xs.push(values[index]);
      ys.push(values[index + 1]);
    }
  }
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(16, Math.max(...xs) - x), height: Math.max(16, Math.max(...ys) - y) };
}

// A worksheet format can print different numeric keys alike. Preserve literal
// labels (including CSV codes such as 001) and only expand ambiguous numbers.
function plotLabels(rows, index, limit) {
  const variants = new Map();
  for (const { values, numbers } of rows) {
    // Whitespace inside a quoted key belongs to the value. Trim only the
    // printed tick or legend, after the data has been grouped.
    const label = values[index];
    if (!label?.trim()) continue;
    if (!variants.has(label)) variants.set(label, new Map());
    variants.get(label).set(numbers[index] ?? null, label);
  }
  const used = new Set(variants.keys());
  for (const [label, keys] of variants) {
    if (keys.size < 2) continue;
    for (const number of keys.keys()) {
      if (number === null) continue;
      let name = String(number);
      if (name === label && !keys.has(null)) continue;
      if (!/^[+-]?\d+(?:\.\d+)?$/u.test(label) || used.has(name)) {
        // Keep units and dates readable. Reserve literal names before adding
        // a suffix so that a generated name cannot merge two other groups.
        let attempt = 1;
        do {
          const suffix = ' [' + number + (attempt === 1 ? '' : '#' + attempt) + ']';
          name = previewPrefix(label, limit - suffix.length).trimEnd() + suffix;
          attempt++;
        } while (used.has(name));
      }
      used.add(name);
      keys.set(number, name);
    }
  }
  return (values, numbers) => variants.get(values[index])?.get(numbers[index] ?? null) ?? '';
}

// Shortening a tick or rendering canonically equivalent Unicode must not
// make separate series or positions indistinguishable. Reserve literal names.
function distinctCaptions(captions, limit) {
  const reserved = new Set(captions.map(text => text.normalize()));
  const used = new Set();
  return captions.map(text => {
    let name = text;
    let index = 2;
    if (used.has(name.normalize())) {
      do {
        const suffix = ' (' + index++ + ')';
        const head = text.length + suffix.length <= limit ? text : previewPrefix(text, limit - suffix.length - 1).trimEnd() + '…';
        name = head + suffix;
      } while (reserved.has(name.normalize()) || used.has(name.normalize()));
    }
    used.add(name.normalize());
    return name;
  });
}

function categoryScale(labels) {
  const at = (value) => (value + .5) / labels.length;
  const stride = Math.max(1, Math.ceil(labels.length / 8));
  const ticks = labels.flatMap((key, index) => {
    if (index % stride) return [];
    const label = key.trim();
    const characters = [...label];
    return [{ fraction: at(index), label: characters.length > 32 ? previewPointPrefix(label, 31) + '…' : label }];
  });
  const captions = distinctCaptions(ticks.map(tick => tick.label), 32);
  return { at, ticks: ticks.map((tick, index) => ({ ...tick, label: captions[index] })) };
}

function columnPath(x, y, baseline, width) {
  const left = x - width / 2, right = x + width / 2;
  return y === baseline ? segment(left, baseline, right, baseline) :
    [pathCommand('M', left, baseline), pathCommand('L', left, y), pathCommand('L', right, y),
      pathCommand('L', right, baseline), pathCommand('Z')];
}

function renderPlot(series, points, titles, mode, showLegend, scales, panelTitles, categories) {
  const scale = { linear: axisScale, log: logarithmicScale, date: worksheetCalendarScale };
  const columns = mode === 'column';
  const xScale = categories ? categoryScale(categories) : scale[scales.x](points.map(({ x }) => x));
  const yScale = (values) => scale[scales.y](values.flatMap(({ y, lower, upper }) => lower === null ? [y] : [lower, y, upper])
    .concat(columns ? [0] : []));
  const context = xScale.context ? ' · ' + xScale.context : '';
  const xTitle = previewPrefix(titles.x, maxDiagramLabel - context.length) + context;
  const traces = series.map((entry, index) => ({
    ...entry, index, measured: entry.samples.filter(({ y }) => y !== null),
  }));
  const panels = panelTitles ? traces.map((trace, index) => ({
    title: panelTitles[index], traces: [trace], yScale: yScale(trace.measured),
  })) : [{ title: titles.y, traces, yScale: yScale(points) }];
  const widest = (ticks) => Math.max(1, ...ticks.map(({ label }) => label.length));
  const left = Math.max(62, ...panels.map((panel) => 25 + widest(panel.yScale.ticks) * 9));
  // Adjacent ticks can be much closer than the overall span suggests.
  // Size each editable box for a single line, allowing for its text inset.
  const tickWidths = xScale.ticks.map(({ label }) => Math.max(40, Math.ceil(measureFigureText(label, 17) / .89) + 2));
  let horizontal = 452;
  for (let i = 1; i < xScale.ticks.length; i++) {
    const interval = xScale.ticks[i].fraction - xScale.ticks[i - 1].fraction;
    const room = (tickWidths[i - 1] + tickWidths[i]) / 2 + 10;
    if (interval > 0) horizontal = Math.max(horizontal, Math.ceil(room / interval));
  }
  const right = left + horizontal;
  const legend = showLegend ? series.map(({ name }) => ({ width: Math.min(horizontal, Math.max(58, name.length * 8 + 46)) })) : [];
  let legendX = left;
  let legendY = 64;
  for (const entry of legend) {
    if (legendX + entry.width > right) { legendX = left; legendY += 24; }
    entry.x = legendX;
    entry.y = legendY;
    legendX += entry.width;
  }
  const xAt = (value) => left + xScale.at(value) * horizontal;
  const xTicks = xScale.ticks.map(({ fraction, label }) => ({ x: left + fraction * horizontal, label }));
  const positions = columns ? [...new Set(points.map(({ x }) => xAt(x)))].sort((a, b) => a - b) : [];
  const spacing = categories ? horizontal / categories.length : Math.min(horizontal,
    ...positions.slice(1).map((x, index) => x - positions[index]));
  const edgeRoom = Math.min(positions[0] - left, right - positions.at(-1));
  const clusterWidth = Math.min(64, spacing * .82, edgeRoom > 0 ? 2 * edgeRoom : 64);

  const items = [];
  const unitPoints = [];

  function vector(pieces, color, weight, strokeStyle = 'solid', fill = 'none') {
    function add(commands) {
      const box = vectorBox(commands);
      items.push({ ...boxItem(items.length + 1, 'shape', 'rectangle', box,
        { ...diagramDefaults, color, fill, weight, strokeStyle }),
      contours: [fitImportedContour(commands, box, box.width, box.height)] });
    }
    let commands = [];
    for (const piece of pieces) {
      if (commands.length + piece.length > maxContourCommands) { add(commands); commands = []; }
      commands.push(...piece);
    }
    if (commands.length) add(commands);
  }

  function label(value, x, y, width, fontSize, bold = false, height = 1.5 * fontSize) {
    const item = boxItem(items.length + 1, 'text', null, { x: x - width / 2, y: y - height / 2, width, height },
      { ...diagramDefaults, color: ink, fontSize, bold }, value);
    items.push(item);
    return item.id;
  }

  function drawAxes(panel, top, bottom, showXLabels) {
    const yTicks = panel.yScale.ticks.map(({ fraction, label }) => ({ y: bottom - fraction * (bottom - top), label }));
    vector([...yTicks.map(({ y }) => segment(left, y, right, y)),
      ...(panelTitles ? xTicks.map(({ x }) => segment(x, top, x, bottom)) : [])], grid, 1);
    vector([segment(left, top, left, bottom), segment(left, bottom, right, bottom),
      ...yTicks.map(({ y }) => segment(left - 5, y, left, y)),
      ...xTicks.map(({ x }) => segment(x, bottom, x, bottom + 5))], ink, 1.5);
    if (columns) {
      const zero = bottom - panel.yScale.at(0) * (bottom - top);
      vector([segment(left, zero, right, zero)], ink, 1.35);
    }
    const yLabelRoom = Math.max(34, widest(panel.yScale.ticks) * 10);
    yTicks.forEach(({ y, label: text }) => label(text, left - 12 - yLabelRoom / 2, y, yLabelRoom, 17));
    if (showXLabels) xTicks.forEach(({ x, label: text }, i) => label(text, x, bottom + 20, tickWidths[i], 17));
    const titleWidth = Math.min(horizontal, Math.max(80, panel.title.length * (panelTitles ? 20 : 13)));
    label(panel.title, left + titleWidth / 2, panelTitles ? top - 28 : 32, titleWidth, 21, true, panelTitles ? 48 : undefined);
    return showXLabels ? label(xTitle, left + horizontal / 2, bottom + 47, horizontal, 21, true) : null;
  }

  function drawTrace({ name, samples, measured, index }, yAt) {
    const [color, stroke, marker] = seriesStyles[index];
    if (mode === 'line') vector(markPieces(samples, xAt, yAt), color, 2.4, stroke);
    const groupSize = panelTitles ? 1 : traces.length;
    const step = clusterWidth / groupSize;
    const shift = panelTitles ? 0 : (index - (groupSize - 1) / 2) * step;
    const pointX = (value) => xAt(value) + (columns ? shift : 0);
    if (columns) {
      const zero = yAt(0);
      vector(measured.map(({ x, y }) => columnPath(pointX(x), yAt(y), zero, .88 * step)), color, 1.25, 'solid', color);
    }

    const backBars = [], frontBars = [];
    for (const { x, lower, upper } of measured) {
      if (lower === null) continue;
      const at = pointX(x), low = yAt(lower), high = yAt(upper);
      const bar = [...segment(at, high, at, low), ...segment(at - 4.5, high, at + 4.5, high),
        ...segment(at - 4.5, low, at + 4.5, low)];
      // An opaque point marker can cover a small interval on the paper.
      (low - high < 12.5 ? frontBars : backBars).push(bar);
    }
    vector(backBars, color, 1.3);
    const markers = [];
    for (const point of measured) {
      const x = pointX(point.x), y = yAt(point.y);
      unitPoints.push({ ...point, series: name, plotX: x, plotY: y,
        ...(columns && { plotBaseline: yAt(0) }), ...(point.lower !== null && { plotLower: yAt(point.lower), plotUpper: yAt(point.upper) }) });
      if (!columns) markers.push(markerCommands(marker, x, y));
    }
    vector(markers, color, 2.05, 'solid', '#ffffff');
    vector(frontBars, color, 1.3);
    if (showLegend) {
      const { x, y, width } = legend[index];
      if (mode === 'line') vector([segment(x + 2, y, x + 24, y)], color, 2.2, stroke);
      vector([markerCommands(columns ? 'square' : marker, x + 13, y)], color, 1.65, 'solid', columns ? color : '#ffffff');
      label(name, x + 28 + (width - 29) / 2, y, width - 29, 16);
    }
  }
  const panelHeight = panelTitles ? 212 : 260;
  const firstTop = panelTitles ? 60 : showLegend ? legendY + 24 : 53;
  const panelMembers = [];
  let anchor;
  for (const [position, panel] of panels.entries()) {
    const start = items.length;
    const top = firstTop + position * (panelHeight + 60);
    const bottom = top + panelHeight;
    const yAt = (value) => bottom - panel.yScale.at(value) * panelHeight;
    const xTitle = drawAxes(panel, top, bottom, position === panels.length - 1);
    if (xTitle) anchor = xTitle;
    for (const trace of panel.traces) drawTrace(trace, yAt);
    if (panelTitles) panelMembers.push(new Set(items.slice(start).map(({ id }) => id)));
  }
  const grouped = panelMembers.reduce(groupSelection, items);
  return { items: groupSelection(grouped, new Set(items.map(({ id }) => id))), anchor, unitPoints };
}

export function planWorksheetPlot(projection, columns, mapping, {
  mode = 'line', titles = { x: 'X', y: 'Y' }, available = maxDiagramObjects, scales: inputScales, layout: inputLayout,
} = {}) {
  if (projection.oversized) return { issues: [projection.oversized] };
  if (projection.overflow) return { issues: [{ code: 'tooManyRows' }] };
  const position = new Map(columns.map((column, index) => [column, index]));
  const configured = normalizePlotMapping(mapping, (column) => Number.isInteger(column) && position.has(column));
  if (!configured) return { issues: [{ code: 'columns' }] };
  const scales = normalizePlotScales(inputScales);
  if (!scales) return { issues: [{ code: 'scale' }] };
  const layout = normalizePlotLayout(inputLayout, configured);
  if (!layout) return { issues: [{ code: 'layout' }] };
  const stacked = layout === 'stacked';
  const calendar = scales.x === 'date';
  const categories = scales.x === 'category' ? new Map() : null;
  const categoryLabel = categories && plotLabels(projection.rows, position.get(configured.x), 32);
  const seriesLabel = Number.isInteger(configured.series) && plotLabels(projection.rows, position.get(configured.series), 40);
  const column = mode === 'column';
  if (column && scales.y !== 'linear') return { issues: [{ code: 'linearColumn' }] };

  const issues = new Map();
  const series = new Map();
  const points = [];
  let gaps = 0;
  const wide = Boolean(configured.traces);
  const datasets = configured.traces ?? [configured];
  for (const dataset of datasets) {
    const fields = { ...dataset, x: configured.x };
    for (const { row, values, numbers, date } of projection.rows) {
      const text = (field) => values[position.get(fields[field])]?.trim() ?? '';
      const value = (field) => numbers[position.get(fields[field])] ?? null;
      const issue = (code, field) => {
        const column = fields[field];
        issues.set([code, row, column].join(':'), { code, row, column });
      };
      const [rawY, lower, upper] = ['y', 'lower', 'upper'].map(value);
      const category = categories ? categoryLabel(values, numbers) : '';
      if (category && !categories.has(category)) categories.set(category, categories.size);
      const x = categories ? (categories.get(category) ?? null) : calendar ? (Number.isFinite(date) ? date : null) : value('x');
      const sourceName = wide ? dataset.name : text('series');
      const name = seriesLabel ? seriesLabel(values, numbers) : sourceName;
      if (x === null) { issue(categories ? 'emptyCategory' : calendar ? 'invalidDate' : 'invalidX', 'x'); continue; }
      if (scales.x === 'log' && x <= 0) { issue('logX', 'x'); continue; }
      const invalidY = scales.y === 'log' && rawY !== null && rawY <= 0;
      const y = invalidY ? null : rawY;
      if (Number.isInteger(fields.series) && !name) { issue('noSeries', 'series'); continue; }
      if (sourceName.length > 40) { issue('longSeries', 'series'); continue; }
      if (y === null) {
        if (invalidY) issue('logY', 'y');
        else if (text('y')) issue('invalidY', 'y');
        gaps++;
      }
      const hasBounds = Boolean(text('lower') || text('upper') || lower !== null || upper !== null);
      const nonpositive = scales.y === 'log' && lower !== null && lower <= 0;
      const validBounds = y !== null && lower !== null && upper !== null && lower <= y && y <= upper && !nonpositive;
      if (hasBounds && !validBounds && !invalidY) issue(nonpositive ? 'logBounds' : 'bounds', 'lower');
      const point = { x, y, lower: validBounds ? lower : null, upper: validBounds ? upper : null, row, column: fields.y,
        ...(calendar && { xText: formatCalendarStamp(x) }), ...(categories && { xText: category }) };
      const key = wide ? dataset.y : name;
      if (!series.has(key)) series.set(key, { name, samples: [] });
      const trace = series.get(key);
      if (column && y !== null) {
        trace.columnPositions ??= new Set();
        if (trace.columnPositions.has(x)) issue('duplicateColumn', 'x');
        trace.columnPositions.add(x);
      }
      trace.samples.push(point);
      if (y !== null) points.push(point);
    }
  }

  const diagnostics = [...issues.values()];
  const duplicates = diagnostics.filter(({ code }) => code === 'duplicateColumn');
  if (duplicates.length) return { issues: duplicates };
  if (!points.length) return { issues: [...diagnostics, { code: 'empty' }] };
  const data = [];
  for (const { name, samples } of series.values()) {
    if (samples.some(({ y }) => y !== null)) data.push({ name, samples: samples.sort((a, b) => a.x - b.x || a.row - b.row) });
    else if (stacked) diagnostics.push({ code: 'emptyPanel', name });
  }
  if (data.length > maxPlotSeries) return { issues: [{ code: 'seriesCount' }] };
  if (stacked && data.length < 2) return { issues: [...diagnostics, { code: 'panelCount' }] };
  const title = (value, axis) => {
    const suffix = { log: ' (log10)', date: ' (UTC)' }[scales[axis]] ?? '';
    return (previewPrefix(value.trim(), maxDiagramLabel - suffix.length) || axis.toUpperCase()) + suffix;
  };
  const legends = distinctCaptions(data.map(trace => trace.name.trim()), 40);
  data.forEach((trace, index) => { trace.name = legends[index]; });
  const showLegend = !stacked && (wide || Number.isInteger(configured.series));
  const panelTitles = stacked ? data.map(({ name }) => title(wide ? name : name + ' · ' + titles.y, 'y')) : null;
  const drawing = renderPlot(data, points, { x: title(titles.x, 'x'), y: title(titles.y, 'y') }, mode, showLegend, scales, panelTitles, categories && [...categories.keys()]);
  if (drawing.items.length > available) return { issues: [{ code: 'capacity' }] };
  return { ...drawing, issues: diagnostics, gaps, points: points.length, series: data.length, intervals: points.filter(({ lower }) => lower !== null).length };
}
