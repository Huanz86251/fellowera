import { atPath, byteLength, canonicalPath, formatJson, formatJsonArrayRecord, formatJsonlRecord, kindOf, limits, mutation, parseDraftJson, pathLabel, previewPrefix, readPath, walk } from './json.js';
import { StructuredIssue } from './diagnostics.js';
import { delimitedCell, delimitedHeadings, delimitedRecord } from '../shared/tabular.js';

export const batchEditLimit = 10_000;
const downloadLimit = 512 * 1024 * 1024;
const chunkLimit = 262_144;
const csvQuoting = { quoteCsvDelimiters: true };
const unpairedSurrogate = /[\uD800-\uDFFF]/u;
// Excel worksheets underflow below this magnitude, even when JavaScript can represent the number.
const excelMinimumPositive = 2.22507385850721e-308;

export async function repairJson({ text }) {
  if (!text || text.length > limits.editChars) throw new StructuredIssue('draft-size', 'Choose up to one million characters to repair.');
  const { jsonrepair } = await import('jsonrepair');
  let suggested;
  try { suggested = jsonrepair(text); }
  catch (error) { throw new StructuredIssue('draft-json', error.message); }
  if (suggested.length > limits.editChars) throw new StructuredIssue('draft-size', 'The repaired draft exceeds the editor size limit.');
  parseDraftJson(suggested);
  return suggested;
}

export function editBudget() {
  let count = 0;
  let bytes = 0;
  return (retained = 0) => {
    count++;
    bytes += retained;
    if (count > batchEditLimit) {
      throw new StructuredIssue('batch-count', 'This batch exceeded the change limit and was not applied.', { count, limit: batchEditLimit });
    }
    if (bytes > limits.historyBytes) {
      throw new StructuredIssue('batch-size', 'This batch exceeded the undo storage limit and was not applied.');
    }
  };
}

export function prepareBatchRule({ action, field, find, replacement }) {
  if (action === 'field') {
    if (!field?.trim()) throw new StructuredIssue('batch-field', 'Choose an existing field to update.');
    const path = readPath(field);
    if (!path.length) throw new StructuredIssue('batch-field', 'Choose a field inside each record.');
    if (replacement?.length > limits.editChars) throw new StructuredIssue('draft-size', 'The draft exceeds the 1 million character edit limit.');
    const text = formatJson(parseDraftJson(replacement ?? ''));
    return { action, path, text };
  }
  if (action !== 'replace' || !find || find.length > 2_000 || replacement?.length > 20_000) {
    throw new StructuredIssue('batch-text', 'Enter the exact text to replace.');
  }
  return { action, find, replacement: replacement ?? '' };
}

function preview(value) {
  const text = typeof value === 'string' ? value : formatJson(value);
  return text.length <= 90 ? text : previewPrefix(text, 89) + '…';
}

export async function planValue(box, base, rule, guard, charge, yieldStep, priorSamples = 0) {
  const changes = [];
  const samples = [];
  function add(path, previous, text) {
    const change = mutation(box, path, { action: 'set', text });
    charge(change.retained);
    if (priorSamples + samples.length < 4) {
      // The same pointer token can be an array index or an object key in different records.
      const target = rule.action === 'field' ? canonicalPath(box.value, path) : path;
      samples.push({ path: pathLabel(target), before: preview(previous), after: preview(parseDraftJson(text)) });
    }
    changes.push(change);
  }
  if (rule.action === 'field') {
    const path = [...base, ...rule.path];
    const previous = atPath(box.value, path);
    if (previous !== undefined && formatJson(previous) !== rule.text) add(path, previous, rule.text);
  } else if (rule.find !== rule.replacement) {
    const start = atPath(box.value, base);
    if (start === undefined) throw new StructuredIssue('path-missing', 'The selected branch has changed.');
    let seen = 0;
    for (const { value, path } of walk(start)) {
      if (typeof value === 'string' && value.includes(rule.find)) {
        if (value.length > limits.editChars) throw new StructuredIssue('draft-size', 'A matching field exceeds the editor size limit.');
        let length = value.length;
        if (rule.replacement.length > rule.find.length) {
          for (let index = value.indexOf(rule.find); index !== -1; index = value.indexOf(rule.find, index + rule.find.length)) {
            length += rule.replacement.length - rule.find.length;
            if (length > limits.editChars) throw new StructuredIssue('draft-size', 'A replacement would make a field too large for the editor.');
          }
        }
        add([...base, ...path], value, JSON.stringify(value.replaceAll(rule.find, () => rule.replacement)));
      }
      if (++seen % 2_000 === 0) { await yieldStep(); guard(); }
    }
  }
  return {
    count: changes.length, samples,
    change: {
      redo: () => changes.forEach((change) => change.redo()),
      undo: () => { for (let index = changes.length - 1; index >= 0; index--) changes[index].undo(); },
      retained: changes.reduce((total, item) => total + item.retained, 0),
    },
  };
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  const kind = kindOf(value);
  return delimitedCell(kind === 'string' ? value : formatJson(value), ',', kind === 'string', csvQuoting);
}

function csvHeader(columns, ref) {
  const labels = columns.map(column => checkedExportText(column.label, column, ref));
  return delimitedRecord(delimitedHeadings(labels).map(label => delimitedCell(label, ',', false, csvQuoting)));
}

function workbookCell(value) {
  const kind = kindOf(value);
  if (value === null || value === undefined) return null;
  if (kind === 'boolean') return { type: 'b', raw: value ? '1' : '0' };
  const raw = kind === 'string' ? value : formatJson(value);
  if (kind === 'number') {
    const digits = raw.split(/[eE]/)[0].replace(/\D/g, '').replace(/^0+/, '');
    const number = Number(raw);
    if (digits.length <= 15 && Number.isFinite(number) && (!digits.length || Math.abs(number) >= excelMinimumPositive)) return { type: 'n', raw };
  }
  return { type: 's', raw };
}

function checkedExportText(value, column, ref, row) {
  // A UTF-8 encoder replaces an isolated surrogate. Paired surrogates are a single character in Unicode mode.
  if (typeof value !== 'string' || !unpairedSurrogate.test(value)) return value;
  const field = column.path ?? [];
  const path = row ? [...ref.path, ...(row.key == null ? [] : [row.key]), ...field] : field;
  throw new StructuredIssue('export-unpaired-surrogate', 'An exported string contains an unpaired UTF-16 surrogate.',
    { path: pathLabel(path), heading: !row, row: row ? row.id ?? ref.row : undefined });
}

function exportValue(row, column, ref) {
  if (column.objectOnly && kindOf(row.value) !== 'object') return undefined;
  if (column.nonObjectOnly && kindOf(row.value) === 'object') return undefined;
  const value = column.recordKey ? row.key : atPath(row.value, column.path);
  return checkedExportText(value, column, ref, row);
}

export async function exportRecords(rows, format, columns, guard, progress, ref = { path: [] }) {
  if (format === 'xlsx') {
    if (!columns.length) throw new StructuredIssue('export-columns-empty', 'Choose at least one column to export.');
    const { makeExcel } = await import('../spreadsheet/ooxml.js');
    let skipped = 0;
    let scanned = 0;
    async function* records() {
      yield columns.map((column) => workbookCell(checkedExportText(column.label, column, ref)));
      for await (const row of rows) {
        guard();
        if (row.state === 'valid') yield columns.map((column) => workbookCell(exportValue(row, column, ref)));
        else skipped++;
        if (++scanned % 2048 === 0) progress({ scanned });
      }
    }
    const result = await makeExcel({ rows: records(), width: columns.length, preserveProjectedRows: true });
    guard();
    return { blob: result.blob, written: result.written - 1, skipped };
  }
  if (!['csv', 'json', 'jsonl'].includes(format)) throw new Error('Choose a supported export format.');
  if (format === 'csv' && !columns.length) throw new StructuredIssue('export-columns-empty', 'Choose at least one column to export.');
  const parts = [];
  let pending = format === 'csv' ? '\uFEFF' + csvHeader(columns, ref) :
    format === 'json' ? '[' : '';
  let scanned = 0;
  let written = 0;
  let bytes = 0;
  function flush() {
    bytes += byteLength(pending);
    if (bytes > downloadLimit) throw new StructuredIssue('export-size', 'This converted copy exceeds 512 MiB. Export fewer records or use Download copy.');
    parts.push(pending);
    pending = '';
  }
  for await (const row of rows) {
    guard();
    scanned++;
    if (row.state === 'valid') {
      pending += format === 'csv' ? delimitedRecord(columns.map((column) => csvCell(exportValue(row, column, ref)))) :
        format === 'jsonl' ? formatJsonlRecord(row.value, written + 1, row.id ?? ref.row) : (written ? ',\n' : '\n') + formatJsonArrayRecord(row.value);
      written++;
      if (pending.length >= chunkLimit) flush();
    }
    if (scanned % 2048 === 0) progress({ scanned });
  }
  guard();
  if (format === 'json') pending += written ? '\n]\n' : ']\n';
  flush();
  const type = { csv: 'text/csv', json: 'application/json', jsonl: 'application/x-ndjson' }[format];
  return { blob: new Blob(parts, { type }), written, skipped: scanned - written };
}
