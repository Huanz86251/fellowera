import { maxColumns, maxRows, worksheetPreviewTextLimit } from '../spreadsheet/cells.js';
import { maxLaneName } from './swimlanes.js';

export const worksheetColumnLimit = 64;
export const worksheetFlowFields = ['id', 'label', 'next', 'role', 'phase', 'edgeLabel', 'shape'];

const text = (value, length) => typeof value === 'string' && value.length <= length;
const index = (value, limit) => Number.isInteger(value) && value >= 0 && value < limit;
const stepKey = (value) => text(value, 160) && Boolean(value.trim()) && value === value.trim();

function invalidOrigin() {
  throw new Error('Invalid worksheet workflow source.');
}

function readSource(source) {
  const { sheet, range, tail, columns } = source ?? {};
  const { top, bottom, left, right } = range ?? {};
  if (!text(sheet, 160) || !index(top, maxRows) || !index(bottom, maxRows) || bottom <= top ||
      !index(left, maxColumns) || !index(right, maxColumns) || right < left || right - left >= worksheetColumnLimit ||
      typeof tail !== 'boolean' || !columns || (source.includeHidden !== undefined && typeof source.includeHidden !== 'boolean')) invalidOrigin();
  const mapped = {};
  for (const key of worksheetFlowFields) {
    const entry = columns[key];
    if (entry === null || key === 'next' && entry === 'order') {
      if (key === 'id' || key === 'label') invalidOrigin();
      mapped[key] = entry;
    } else {
      const { at, heading, continuation } = entry ?? {};
      if (!index(at, maxColumns) || at < left || at > right || !text(heading, 160)) invalidOrigin();
      if (continuation !== undefined && !text(continuation, worksheetPreviewTextLimit - heading.length)) invalidOrigin();
      mapped[key] = { at, heading, ...(continuation !== undefined && { continuation }) };
    }
  }
  return { sheet, range: { top, bottom, left, right }, tail, columns: mapped, ...(source.includeHidden && { includeHidden: true }) };
}

function readBandKeys(list, validId) {
  if (!Array.isArray(list) || list.length > 32) invalidOrigin();
  const keys = new Set();
  const ids = new Set();
  return list.map((entry) => {
    const { key, id } = entry ?? {};
    if (!text(key, maxLaneName) || !key.trim() || !validId(id) || keys.has(key) || ids.has(id)) invalidOrigin();
    keys.add(key);
    ids.add(id);
    return { key, id };
  });
}

export function readWorksheetOrigin(item, validId, validShape) {
  if (item.worksheet === undefined) return {};
  const { id, key, role, phase, shape, label, from, to, lanes, phases, source } = item.worksheet ?? {};
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) invalidOrigin();
  const base = { id, ...(source !== undefined && { source: readSource(source) }) };
  if (item.kind === 'shape') {
    if (item.lanePool) return { worksheet: { ...base, lanes: readBandKeys(lanes, validId), phases: readBandKeys(phases, validId) } };
    if (!stepKey(key) || !text(role, maxLaneName) || !text(phase, maxLaneName) || !validShape(shape) ||
        !text(label, 160) || !label.trim()) invalidOrigin();
    return { worksheet: { ...base, key, role, phase, label, shape } };
  }
  if (item.kind === 'edge' && stepKey(from) && stepKey(to) && text(label, 160) && !base.source) {
    return { worksheet: { id, from, to, label } };
  }
  return invalidOrigin();
}

export function withoutWorksheetOrigin(item) {
  if (!item.worksheet) return item;
  const { worksheet, ...shape } = item;
  return shape;
}
