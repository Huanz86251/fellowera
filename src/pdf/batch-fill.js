import { delimitedCell } from '../shared/tabular.js';
import { pdfBase, uniquePdfName } from './compression-archive.js';
import { calculateFormValues, formCalculationRule } from './edit/form-calculations.js';
import { formNumberRule } from './edit/form-number.js';
import { fieldKey, fieldLabel, fieldOptions, fieldValue, listSelectionIndices, listValueIndices, supportedFormField } from './edit/form-values.js';
import { makeFormDataPlan } from './form-data-plan.js';
import { convertFormDate, formDateRule } from './form-date.js';

const normalize = (value) => value.trim().normalize('NFKC').toLowerCase();
const choices = new Set(['checkbox', 'radio', 'combobox', 'listbox']);
const accepted = new Set(['change', 'blank', 'same', 'retain']);

export function batchFormFields(fields) {
  const counts = new Map();
  for (const { name } of fields) counts.set(name, (counts.get(name) ?? 0) + 1);
  return fields.filter(supportedFormField).map((field) => ({ field, name: field.name, label: fieldLabel(field),
    allowed: Boolean(field.name && field.ref.objectNumber && counts.get(field.name) === 1 && !field.password && !field.readOnly && !field.signatureLocked &&
      !formCalculationRule(field)) }));
}

export function worksheetColumns({ left, rows }, columnName) {
  return rows[0].cells.map((cell, index) => ({ index, label: cell?.issue ? '' : cell?.text.trim() ?? '', address: columnName(left + index) }));
}

export function autoBatchMapping(fields, columns) {
  const mapping = new Map();
  const aliases = new Map();
  const indexed = columns.map((column) => ({ ...column, normalized: normalize(column.label) }));
  for (const { label } of fields) {
    const alias = normalize(label);
    aliases.set(alias, (aliases.get(alias) ?? 0) + 1);
  }
  for (const { name, label, allowed } of fields) {
    if (!allowed) continue;
    const exact = columns.filter((column) => column.label === name);
    if (exact.length === 1) { mapping.set(name, exact[0].index); continue; }
    if (exact.length > 1) continue;
    const normalized = normalize(name);
    const alias = normalize(label);
    const matches = indexed.filter((column) => column.normalized &&
      (column.normalized === normalized || column.normalized === alias && aliases.get(alias) === 1));
    if (matches.length === 1) mapping.set(name, matches[0].index);
  }
  return mapping;
}

function uniqueChoice(options, text) {
  const codes = options.filter(({ value }) => value === text);
  const matches = codes.length ? codes : options.filter(({ label }) => label === text);
  return matches.length === 1 ? matches[0] : undefined;
}

function listEntry(field, text, pending) {
  let array;
  if (field.multiSelect && text.trimStart().startsWith('[')) {
    try {
      const values = JSON.parse(text);
      if (Array.isArray(values) && values.every((value) => typeof value === 'string')) array = values;
    } catch { /* Keep the literal choice when the cell is not a JSON array. */ }
  }
  const options = fieldOptions(field);
  const values = array ?? [text];
  const matched = values.map((value) => uniqueChoice(options, value));
  const selected = new Set(matched.filter(Boolean));
  if (!selected.size) return [field.name, array ?? text];
  const unresolved = values.filter((_, i) => !matched[i]);
  if (unresolved.length) {
    // Reserve explicit labels first. For a shared code prefer a remaining
    // selected row, then consume the other options in PDF order.
    const preferred = listSelectionIndices(field, pending).map((index) => options[index]);
    const available = [...new Set([...preferred, ...options])].filter((option) => !selected.has(option));
    const indices = listValueIndices(available, unresolved);
    if (indices.length !== unresolved.length) {
      // Let the ordinary validator flag unknown codes and impossible counts.
      return [field.name, values.map((value, i) => matched[i]?.value ?? value)];
    }
    for (const index of indices) selected.add(available[index]);
  }
  const rows = [...selected];
  return [field.name, rows.map(({ value }) => value), rows.map((option) => options.indexOf(option))];
}

function spreadsheetValue(cell, field, date) {
  const { text, type } = cell;
  if (date) {
    const value = cell.calendar ?? text;
    return convertFormDate(value, null, date) ?? value;
  }
  if (!choices.has(field.kind)) return formNumberRule(field) ? cell.raw ?? text : text;
  if (field.kind === 'checkbox') {
    if (type === 'b') return text === 'TRUE';
    if (fieldOptions(field).some((option) => option.value === text)) return text;
    if (/^(?:true|yes|on|1|x)$/iu.test(text.trim())) return true;
    if (/^(?:false|no|off|0)$/iu.test(text.trim())) return false;
  }
  return uniqueChoice(fieldOptions(field), text)?.value ?? text;
}

export function reviewedTemplateDefaults(fields, proposed) {
  const review = makeFormDataPlan(fields, proposed, new Map(), { localized: true });
  if (review.some(({ status }) => !accepted.has(status))) throw new Error('Review the current field drafts before using this PDF as a template.');
  return new Map(review.filter(({ entry }) => entry).map(({ key, entry }) => [key, entry]));
}

export function planBatchFill({ template, table, mapping, filenameColumn, clearEmpty }) {
  if (!template || !table || !mapping.size) return [];
  const fields = template.fields;
  const chosen = batchFormFields(fields).filter(({ name, allowed }) => allowed && mapping.has(name));
  if (!chosen.length) return [];
  const used = new Set();
  const result = [];
  for (const { row, cells } of table.rows.slice(1)) {
    if (!cells.some((cell) => cell?.issue || cell?.text)) continue;
    const number = row + 1;
    const filename = cells[filenameColumn];
    const name = uniquePdfName(pdfBase(!filename?.issue && filename?.text.trim() || `${pdfBase(template.file.name)} - ${number}`), used);
    const pending = [];
    const before = new Map();
    const worksheet = new Map();
    for (const { field } of chosen) {
      const cell = cells[mapping.get(field.name)];
      const draft = template.defaults.get(fieldKey(field));
      const current = draft?.display ?? fieldValue(field);
      const date = formDateRule(field);
      if (cell?.issue) before.set(field.name, { field, before: current, incoming: cell.text, status: 'cell' });
      else if (date && cell?.calendar === null) before.set(field.name, { field, before: current, incoming: cell.text, status: date.kind });
      else if (!cell?.text && !clearEmpty) before.set(field.name, { field, before: current, status: 'retain' });
      else if (field.kind === 'listbox' && cell?.text) pending.push(listEntry(field, cell.text, draft));
      else {
        const value = cell?.text ? spreadsheetValue(cell, field, date) : null;
        if (date && value !== cell?.text) worksheet.set(field.name, cell?.text);
        pending.push([field.name, value]);
      }
    }
    for (const item of makeFormDataPlan(fields, pending, template.defaults)) {
      const sourceValue = worksheet.get(item.name);
      before.set(item.name, sourceValue ? { ...item, worksheet: sourceValue } : item);
    }
    const review = chosen.map(({ name: fieldName }) => before.get(fieldName));
    const invalid = review.filter(({ status }) => !accepted.has(status));
    const entries = new Map(template.defaults);
    for (const { entry, key } of review) if (entry) entries.set(key, entry);
    const written = [...entries.values()];
    const calculated = calculateFormValues(template.calculations, written, invalid.map(({ field }) => fieldKey(field)));
    const issues = invalid.length + calculated.review.filter(({ issue }) => issue).length;
    result.push({ row: number, name, review, calculated: calculated.review, issues, entries: [...written, ...calculated.entries] });
  }
  return result;
}

export function batchFillIndex(rows) {
  const lines = [['Worksheet row', 'PDF file', 'Status']];
  for (const { row, name, status } of rows) lines.push([String(row), name, status]);
  const text = lines.map((line) => line.map((value) => delimitedCell(value, ',', true)).join(',')).join('\r\n');
  return new Blob(['\uFEFF' + text + '\r\n'], { type: 'text/csv' });
}
