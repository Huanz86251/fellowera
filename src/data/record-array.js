import { StructuredIssue } from './diagnostics.js';
import { atPath, kindOf } from './json.js';
import { NumberPages, yieldToWorker } from './lines.js';
import { compareCells } from './table.js';

const rowsPerStep = 1024;

export async function scanRecordArray(value, filter, check, progress) {
  const ids = new NumberPages();
  const total = value.length;
  let lastReport = performance.now();
  progress({ scanned: 0, total, matched: 0 });
  for (let start = 0; start < total; start += rowsPerStep) {
    check();
    const end = Math.min(start + rowsPerStep, total);
    for (let index = start; index < end; index++) {
      if (filter.matchLine({ value: value[index], state: 'valid' })) ids.push(index);
    }
    if (end === total || performance.now() - lastReport >= 90) {
      progress({ scanned: end, total, matched: ids.length });
      lastReport = performance.now();
    }
    if (end < total) await yieldToWorker();
  }
  check();
  return ids;
}

export const recordOrderValue = (value) => ['number', 'string', 'boolean'].includes(kindOf(value)) ? value : undefined;

export function relativeRecordOrder(desc) {
  const direction = desc ? -1 : 1;
  return (a, b) => (a === undefined || b === undefined ? 1 : direction) * compareCells(a, b);
}

export function prepareRecordOrder(count, path, desc, check, progress) {
  if (count > 1_000_000) {
    throw new StructuredIssue('sort-count', 'Filter to one million records or fewer before sorting by a field.');
  }
  const records = new Uint32Array(count);
  const cells = [];
  let budget = 0;
  let lastReport = performance.now();
  progress({ phase: 'order', scanned: 0, total: count });

  function add(row, id) {
    const cell = recordOrderValue(row.state === 'valid' ? atPath(row.value, path) : undefined);
    if (typeof cell === 'string' || kindOf(cell) === 'number') budget += String(cell).length;
    if (budget > 16_000_000) {
      throw new StructuredIssue('sort-size', 'The sort values are too large. Filter to fewer records or choose a shorter field.');
    }
    records[cells.length] = id;
    cells.push(cell);
  }

  function update() {
    if (cells.length === count || performance.now() - lastReport < 90) return;
    lastReport = performance.now();
    progress({ phase: 'order', scanned: cells.length, total: count });
  }

  async function finish() {
    check();
    if (cells.length <= 1) return records.subarray(0, cells.length);
    progress({ phase: 'arrange-records' });
    await yieldToWorker();
    check();
    const order = Uint32Array.from(records.subarray(0, cells.length), (_, index) => index);
    const compare = relativeRecordOrder(desc);
    order.sort((a, b) => compare(cells[a], cells[b]) || records[a] - records[b]);
    return order.map((index) => records[index]);
  }

  return { add, update, finish };
}

export async function orderRecordArray(value, ids, path, desc, check, progress) {
  const count = ids?.length ?? value.length;
  const order = prepareRecordOrder(count, path, desc, check, progress);
  for (let start = 0; start < count; start += rowsPerStep) {
    check();
    const end = Math.min(start + rowsPerStep, count);
    for (let index = start; index < end; index++) {
      const id = ids ? ids.get(index) : index;
      order.add({ value: value[id], state: 'valid' }, id);
    }
    order.update();
    if (end < count) await yieldToWorker();
  }
  return order.finish();
}
