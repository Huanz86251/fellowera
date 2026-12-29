import { formNumberRule, readFormNumber } from './edit/form-number.js';
import { fieldDraftValue, fieldKey, fieldOptions, formValueDraft, listSelectionIndices, listValueIndices, supportedFormField, valueEquals } from './edit/form-values.js';
import { formTextLimit, reviewFormText } from './edit/form-text.js';

function fieldsByName(fields) {
  const result = new Map();
  for (const field of fields) {
    const list = result.get(field.name);
    if (list) list.push(field);
    else result.set(field.name, [field]);
  }
  return result;
}

const empty = (value) => value === null || value === '' || Array.isArray(value) && value.length === 0;

function checkboxValue(field, before, pending) {
  if (!before) return 'Off';
  return (pending ? pending.value.value ?? fieldOptions(field)[0]?.value : field.exportValue) || fieldOptions(field)[0]?.value || 'Yes';
}

function proposedValue(field, incoming, before, localized, indices) {
  if (indices !== undefined) {
    // A batch template can carry exact rows. Validate against the current
    // options before using them, even when the exported codes look unchanged.
    if (field.kind !== 'listbox' || !Array.isArray(incoming) || !Array.isArray(indices) ||
      indices.length !== incoming.length || indices.length > 1 && !field.multiSelect ||
      new Set(indices).size !== indices.length || indices.some((index, at) =>
        !Number.isSafeInteger(index) || index < 0 || index >= field.options.length || field.options[index].value !== incoming[at])) {
      return { issue: 'choice' };
    }
    const selectedIndices = [...indices].sort((a, b) => a - b);
    return { display: selectedIndices.map((index) => field.options[index].value), native: { selectedIndices } };
  }
  const blank = empty(incoming);
  const choices = ['checkbox', 'radio', 'listbox', 'combobox'].includes(field.kind) ? fieldOptions(field).map(({ value }) => value) : [];
  if (field.kind === 'checkbox') {
    if (blank || incoming === 'Off' || incoming === false) return { display: false, token: 'Off' };
    if (incoming === true) return { display: true, token: choices[0] || field.exportValue || 'Yes' };
    if (typeof incoming === 'string' && choices.includes(incoming) && incoming !== 'Off') {
      return { display: true, token: incoming, native: { value: incoming } };
    }
    return { issue: 'choice' };
  }
  if (field.kind === 'listbox') {
    const requested = blank ? [] : Array.isArray(incoming) ? incoming : [incoming];
    // Preserve the existing deduplication of repeated requests for a unique
    // option. For shared codes the count matters, so reject an impossible count.
    const available = new Map();
    for (const code of choices) available.set(code, (available.get(code) ?? 0) + 1);
    const single = new Set();
    const selected = requested.filter((code) => {
      if (available.get(code) !== 1) return true;
      if (single.has(code)) return false;
      single.add(code);
      return true;
    });
    const rows = listValueIndices(field.options, selected);
    if (rows.length !== selected.length || rows.length > 1 && !field.multiSelect) return { issue: 'choice' };
    return { display: rows.map((index) => choices[index]) };
  }
  if (!blank && typeof incoming !== 'string') return { issue: 'type' };
  const display = blank ? '' : incoming;
  if (field.kind === 'radio') {
    const value = display === 'Off' ? '' : display;
    return value && !choices.includes(value) || !value && before && field.noToggleToOff ? { issue: 'choice' } : { display: value };
  }
  if (field.kind === 'combobox' && !field.edit && display && !choices.includes(display)) return { issue: 'choice' };
  if (field.kind === 'text') {
    const { issue, value } = reviewFormText(display, field, localized);
    return issue ? { issue } : { display: value };
  }
  if (display.length > formTextLimit(field)) return { issue: 'length' };
  return { display };
}

export function makeFormDataPlan(fields, entries, drafts, { localized = false } = {}) {
  const targets = fieldsByName(fields);
  return entries.map(([name, incoming, indices]) => {
    const matches = targets.get(name);
    const row = { name, incoming };
    if (!matches?.length) return { ...row, status: 'missing' };
    if (matches.length !== 1) return { ...row, status: 'ambiguous' };
    const field = matches[0];
    if (!supportedFormField(field) || !field.ref.objectNumber) return { ...row, field, status: 'unsupported' };
    if (field.password) return { ...row, field, incoming: undefined, status: 'password' };
    const key = fieldKey(field);
    const pending = drafts.get(key);
    const before = fieldDraftValue(field, pending);
    const current = { ...row, field, key, before, pending: Boolean(pending) };
    if (field.signatureLocked) return { ...current, status: 'locked' };
    if (formCalculationRule(field)) return { ...current, status: 'calculated' };
    if (field.readOnly) return { ...current, status: 'readonly' };
    if (incoming === undefined) return { ...current, status: 'type' };
    const { display, token, native, issue } = proposedValue(field, incoming, before, localized, indices);
    if (issue) return { ...current, status: issue };
    const rule = formNumberRule(field);
    const prior = rule && !pending ? readFormNumber(rule, before) ?? before : before;
    // Matching exported list values must keep the underlying selected rows.
    const matchingList = field.kind === 'listbox' && field.multiSelect && Array.isArray(incoming) && valueEquals(prior, incoming);
    const unchanged = field.kind === 'checkbox' ? token === checkboxValue(field, before, pending) :
      native?.selectedIndices ? valueEquals(native.selectedIndices, listSelectionIndices(field, pending)) :
        matchingList || valueEquals(prior, display);
    if (unchanged) return { ...current, status: 'same' };
    return { ...current, status: empty(incoming) || rule && display === '' ? 'blank' : 'change', display,
      entry: formValueDraft(field, display, native) };
  });
}

export function exportableFormData(fields, drafts, calculatedDrafts = []) {
  const values = calculatedDrafts.length ? new Map([...drafts, ...calculatedDrafts.map((entry) => [fieldKey(entry), entry])]) : drafts;
  const offered = [];
  const withheld = new Set();
  let excluded = 0;
  for (const [name, matches] of fieldsByName(fields)) {
    const [field] = matches;
    if (!supportedFormField(field)) { if (name) withheld.add(name); continue; }
    if (!name || matches.length !== 1 || field.noExport || field.password) {
      excluded++;
      if (name) withheld.add(name);
      continue;
    }
    const pending = values.get(fieldKey(field));
    const display = fieldDraftValue(field, pending);
    const xfdf = field.kind === 'checkbox' ? checkboxValue(field, display, pending) :
      field.kind === 'radio' && !display ? 'Off' : display;
    const json = field.kind === 'checkbox' && display && fieldOptions(field).length > 1 ? xfdf : display;
    offered.push({ name, field, json, xfdf, blank: empty(display), pending: Boolean(pending) });
  }
  return { offered, excluded, withheld };
}
import { formCalculationRule } from './edit/form-calculations.js';
