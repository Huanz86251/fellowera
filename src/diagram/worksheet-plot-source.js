import { previewPrefix } from '../shared/text-segments.js';
import { isLegacyWorksheetEncoding } from '../spreadsheet/legacy-encoding.js';
import { maxColumns, maxRows } from '../spreadsheet/cells.js';
import { worksheetColumnLimit } from './worksheet-origin.js';

export const maxPlotSeries = 8;
const plotFields = ['x', 'y', 'series', 'lower', 'upper'];

// A shortened label must still distinguish this column from the other series.
export function measurementTrace({ id, address, header }, traces = []) {
  const caption = previewPrefix(header, 40).trim() || address;
  let name = caption;
  let index = 1;
  const used = new Set(traces.map(trace => trace.name.normalize('NFC')));
  while (used.has(name.normalize('NFC'))) {
    const prefix = address + (index === 1 ? '' : ' (' + index + ')') + ' · ';
    name = (prefix + previewPrefix(caption, 40 - prefix.length)).trimEnd();
    index++;
  }
  return { y: id, name, lower: null, upper: null };
}

function singleMapping(mapping, validColumn) {
  const result = Object.fromEntries(plotFields.map((field) => [field, mapping[field] ?? null]));
  const used = Object.values(result).filter((column) => column !== null);
  if (result.x === null || result.y === null || (result.lower === null) !== (result.upper === null) ||
      used.some((column) => !validColumn(column)) || new Set(used).size !== used.length) return null;
  return result;
}

export function normalizePlotMapping(mapping, validColumn = Number.isInteger) {
  if (!mapping) return null;
  if (mapping.traces === undefined) return singleMapping(mapping, validColumn);
  if (!Array.isArray(mapping.traces) || !mapping.traces.length || mapping.traces.length > maxPlotSeries ||
      !validColumn(mapping.x)) return null;
  const traces = [];
  const used = new Set();
  for (const trace of mapping.traces) {
    if (!trace) return null;
    const columns = singleMapping({ x: mapping.x, y: trace.y, lower: trace.lower, upper: trace.upper }, validColumn);
    if (!columns || typeof trace.name !== 'string' || !trace.name.trim() || trace.name.length > 40 || used.has(columns.y)) return null;
    used.add(columns.y);
    traces.push({ name: trace.name.trim(), y: columns.y, lower: columns.lower, upper: columns.upper });
  }
  return { x: mapping.x, traces };
}

export function plotColumns(mapping) {
  const fields = (source) => plotFields.map((field) => source[field]).filter(Number.isInteger);
  const used = mapping.traces ? [mapping.x, ...mapping.traces.flatMap(fields)] : fields(mapping);
  return [...new Set(used)];
}

export function normalizePlotScales(scales = {}) {
  if (!scales || typeof scales !== 'object' || Array.isArray(scales)) return null;
  const { x = 'linear', y = 'linear' } = scales;
  return ['linear', 'log', 'date', 'category'].includes(x) && ['linear', 'log'].includes(y) ? { x, y } : null;
}

export function canStackPlot(mapping) {
  return Number.isInteger(mapping?.series) || (mapping?.traces?.length ?? 0) > 1;
}

export function normalizePlotLayout(layout = 'overlay', mapping) {
  if (layout === 'overlay') return layout;
  return layout === 'stacked' && canStackPlot(mapping) ? layout : null;
}

export function readPlotSource(item, validAttachment) {
  if (item.plot === undefined) return {};
  const { sheet, range, mapping, mode, yTitle, scales, layout, includeHidden, sourceEncoding } = item.plot ?? {};
  const fail = () => { throw new Error('Invalid worksheet plot source.'); };
  if (!validAttachment(item.asset) || !Number.isSafeInteger(sheet) || sheet < 0 || !['line', 'scatter', 'column'].includes(mode) ||
      !range || !mapping || (includeHidden !== undefined && typeof includeHidden !== 'boolean') ||
      (sourceEncoding !== undefined && !isLegacyWorksheetEncoding(sourceEncoding))) fail();
  const { top, bottom, left, right } = range;
  if (![top, bottom, left, right].every(Number.isInteger) || top < 0 || bottom <= top || bottom >= maxRows ||
      left < 0 || right <= left || right >= maxColumns || right - left >= worksheetColumnLimit) fail();
  const normalized = normalizePlotMapping(mapping, (column) => Number.isInteger(column) && column >= left && column <= right);
  const axes = normalizePlotScales(scales);
  const arrangement = normalizePlotLayout(layout, normalized);
  if (!normalized || !axes || !arrangement || (mode === 'column' && axes.y !== 'linear') || (yTitle !== undefined && (typeof yTitle !== 'string' || !yTitle.trim() || yTitle.length > 160))) fail();
  const custom = axes.x !== 'linear' || axes.y !== 'linear' ? { scales: axes } : {};
  return { asset: item.asset, plot: { sheet, range: { top, bottom, left, right }, mapping: normalized, mode,
    ...(includeHidden && { includeHidden }), ...(sourceEncoding && { sourceEncoding }),
    ...(yTitle && { yTitle: yTitle.trim() }), ...custom, ...(arrangement === 'stacked' && { layout: arrangement }) } };
}
