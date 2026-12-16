import { readChartEvidenceRecord } from '../evidence/line-chart.js';
import { coordinates, readRange } from '../spreadsheet/cells.js';

export const maxLocalChartRecordBytes = 32 * 1024 * 1024;

const sourceId = /^[a-z][a-z0-9_-]{0,47}$/iu;
const workbookDigest = /^sha256:[a-f0-9]{64}$/u;
const worksheetColumn = /^[A-Z]{1,3}$/u;
const month = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/u;

const cleanText = (value, limit) => typeof value === 'string' && value.length <= limit && value.isWellFormed() &&
  !/[\u0000-\u001f\u007f]/u.test(value);

function worksheetReferences(references) {
  if (!Array.isArray(references) || references.length < 1 || references.length > 8) {
    throw new TypeError('Invalid chart workbook references.');
  }
  const ids = new Set();
  const sources = references.map((reference) => {
    const { id, name, sheet, range, revision, header, keys } = reference ?? {};
    if (typeof id !== 'string' || !sourceId.test(id) || ids.has(id) || !cleanText(name, 260) || !name.trim() ||
        !Number.isSafeInteger(sheet?.index) || sheet.index < 0 || !cleanText(sheet.name, 128) || !sheet.name.trim() ||
        !cleanText(range, 32) || typeof revision !== 'string' || !workbookDigest.test(revision) ||
        typeof header !== 'boolean' || !Array.isArray(keys) || keys.length > 4 || new Set(keys).size !== keys.length) {
      throw new TypeError('Invalid chart worksheet reference.');
    }
    const area = readRange(range);
    if (!keys.every((key) => {
      const point = typeof key === 'string' && worksheetColumn.test(key) && coordinates(key + '1');
      return point && point.col >= area.left && point.col <= area.right;
    })) throw new TypeError('Invalid chart key columns.');
    ids.add(id);
    return { id, name, sheet: { index: sheet.index, name: sheet.name }, range, revision, header, keys: [...keys] };
  });
  const count = sources.find(({ keys }) => keys.length)?.keys.length;
  if (!count || sources.some(({ keys }) => keys.length && keys.length !== count)) {
    throw new TypeError('Invalid chart match keys.');
  }
  return { sources, count };
}

function chartSettings(input, keyCount) {
  const { xKind, xKey, seriesKey, title, xLabel, yLabel, start, end, interpolation } = input ?? {};
  const key = (index) => Number.isInteger(index) && index >= 0 && index < keyCount;
  if (!['month', 'number'].includes(xKind) || !key(xKey) ||
      seriesKey !== null && (!key(seriesKey) || seriesKey === xKey) ||
      ![title, xLabel, yLabel].every((value) => cleanText(value, 80)) ||
      ![start, end].every((value) => value === '' || typeof value === 'string' && month.test(value)) ||
      !['none', 'linear'].includes(interpolation)) throw new TypeError('Invalid chart settings.');
  if (xKind === 'month' && start && end) {
    const index = (value) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5));
    const span = index(end) - index(start);
    if (span < 0 || span >= 240) throw new TypeError('Invalid chart period.');
  }
  return { xKind, xKey, seriesKey, title, xLabel, yLabel, start, end, interpolation };
}

export function normalizeCloudTaskChartSource(source) {
  if (source?.kind !== 'chart') throw new TypeError('Chart provenance is required.');
  const { sources, count } = worksheetReferences(source.sources);
  return { kind: 'chart', settings: chartSettings(source.settings, count), sources };
}

export function projectCloudTaskChartSource(record) {
  const { plan, sources, settings } = readChartEvidenceRecord(record);
  const activeSettings = settings.xKind === 'number' ? { ...settings, start: '', end: '' } : settings;
  return normalizeCloudTaskChartSource({ kind: 'chart', settings: { ...activeSettings, interpolation: activeSettings.interpolation ?? 'none' },
    sources: sources.map((reference, index) => ({ ...reference, keys: plan.sources[index].keys })) });
}
