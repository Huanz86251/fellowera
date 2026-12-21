import { atPath, compareScalar, kindOf, listChildren, members, summarize } from './json.js';
import { StructuredIssue } from './diagnostics.js';

export const valueColumn = { id: 'value', path: [], label: 'Value', types: [] };
export const exportColumnLimit = 32;

export function sampleColumns(rows) {
  const fields = new Map();
  let objects = 0;
  for (const { value } of rows) {
    if (kindOf(value) !== 'object') continue;
    objects++;
    for (const child of listChildren(value, 0, 64)) {
      addField([child.key], child.kind);
      if (child.kind === 'object') {
        for (const nested of listChildren(value[child.key], 0, 16)) addField([child.key, nested.key], nested.kind);
      }
    }
  }
  function addField(path, kind) {
    const id = JSON.stringify(path);
    const field = fields.get(id);
    if (field) {
      field.count++;
      if (!field.types.includes(kind)) field.types.push(kind);
    } else if (fields.size < 96) {
      fields.set(id, { id, path, label: path.map((key) => key === '' ? '""' : key).join(' \u203A '), count: 1, types: [kind] });
    }
  }
  const columns = [...fields.values()];
  const defaults = columns.filter(({ path }) => path.length === 1).slice(0, 5);
  if (objects !== rows.length || !defaults.length) defaults.push(valueColumn);
  return { columns: [...columns, valueColumn], defaults, sampled: rows.length, objects };
}

export async function discoverExportColumns(rows, { keyedTable = false, check = () => {}, progress } = {}) {
  const fields = new Set();
  let hasValues = false;
  let scanned = 0;
  function checkCapacity() {
    if (fields.size + Number(hasValues) + Number(keyedTable) > exportColumnLimit) {
      throw new StructuredIssue('export-columns-limit', 'Select up to 32 columns.');
    }
  }
  for await (const row of rows) {
    check();
    if (row.state === 'valid') {
      if (kindOf(row.value) === 'object') {
        const { count, key } = members(row.value);
        for (let index = 0; index < count; index++) {
          fields.add(key(index));
          checkCapacity();
        }
      } else {
        hasValues = true;
        checkCapacity();
      }
    }
    if (++scanned % 2048 === 0) progress?.({ scanned });
  }
  check();
  progress?.({ scanned });
  const headings = new Set([...fields].map((field) => field.toLowerCase()));
  function heading(base) {
    let label = base;
    for (let suffix = 2; headings.has(label.toLowerCase()); suffix++) label = base + '_' + suffix;
    headings.add(label.toLowerCase());
    return label;
  }
  // Numeric object keys also match array indices in explicit paths. Inferred
  // fields belong to objects only, since arrays already have a Value column.
  const columns = [...fields].map((field) => ({
    path: [field], label: field === '' ? heading('""') : field, objectOnly: hasValues,
  }));
  if (hasValues || !columns.length) columns.push({ ...valueColumn, label: heading('Value'), nonObjectOnly: hasValues });
  if (keyedTable) columns.unshift({ label: heading('Key'), recordKey: true });
  return columns;
}

export function tableCell(value, path) {
  const cell = atPath(value, path);
  return cell === undefined ? null : summarize(cell, 112);
}

export function branchRows(value, offset, count) {
  const collection = members(value);
  const rows = [];
  for (let index = offset; index < Math.min(collection.count, offset + count); index++) {
    const key = collection.key(index);
    rows.push({ key, value: value[key], state: 'valid' });
  }
  if (collection.count === 0 && !['object', 'array'].includes(kindOf(value)) && offset === 0) {
    rows.push({ key: null, value, state: 'valid' });
  }
  return rows;
}

export function compareCells(a, b) {
  if (a === undefined) return b === undefined ? 0 : 1;
  if (b === undefined) return -1;
  const ordered = compareScalar(a, b);
  if (!Number.isNaN(ordered)) return ordered;
  return kindOf(a).localeCompare(kindOf(b));
}
