import { fieldOptions, fieldValue, valueEquals } from './form-values.js';

export const isChoiceField = (field) => field.kind === 'combobox' || field.kind === 'listbox';

export const choiceExportValue = (row) => row.value ?? row.label;

function readSelection(rows, input, preferred = []) {
  const values = Array.isArray(input) ? input : input ? [input] : [];
  const ids = [];
  const custom = [];
  for (const value of values) {
    const row = preferred.find((item) => item.value === value && !ids.includes(item.id)) ??
      rows.find((item) => item.value === value && !ids.includes(item.id));
    if (row) ids.push(row.id);
    else custom.push(value);
  }
  return { ids, custom };
}

export function formChoiceDraft(field, current = fieldValue(field), selectedIndices) {
  const rows = fieldOptions(field).map(({ label, value, selected }, index) => ({
    id: index + 1, label: label ?? value, value, selected: Boolean(selected),
  }));
  const preferred = selectedIndices ? selectedIndices.map((index) => rows[index]).filter(Boolean) :
    valueEquals(current, fieldValue(field)) ? rows.filter(({ selected }) => selected) : [];
  return {
    rows,
    current: readSelection(rows, current, preferred),
    reset: readSelection(rows, field.defaultValue),
    edit: Boolean(field.edit),
    multiSelect: Boolean(field.multiSelect),
  };
}

function choiceValue(field, rows, selection, draft) {
  const marked = new Set(selection.ids);
  const values = rows.filter(({ id }) => marked.has(id)).map(choiceExportValue);
  if (selection.custom.length) {
    if (field.kind !== 'combobox' || !draft.edit || values.length || selection.custom.length !== 1) {
      throw new Error('Choose a listed option or clear the previous value.');
    }
    values.push(selection.custom[0]);
  }
  if ((field.kind === 'combobox' || !draft.multiSelect) && values.length > 1) {
    throw new Error('Keep one choice for a single-selection field.');
  }
  return field.kind === 'listbox' ? values : values[0] ?? null;
}

export function formChoicePlan(field, draft) {
  const { rows, edit, multiSelect } = draft;
  const existing = fieldOptions(field);
  if (!rows.length && (field.kind !== 'combobox' || !edit)) throw new Error('Add at least one option.');
  for (const row of rows) {
    if (!row.label.trim() && (row.label !== (existing[row.id - 1]?.label ?? existing[row.id - 1]?.value))) {
      throw new Error('Enter display text for each option.');
    }
  }
  const options = rows.map((row) => ({ label: row.label, value: choiceExportValue(row) }));
  if (new Set(options.map(({ value }) => value)).size !== options.length) {
    throw new Error('Use a different export value for each option.');
  }
  const current = choiceValue(field, rows, draft.current, draft);
  const reset = choiceValue(field, rows, draft.reset, draft);
  const original = existing.map(({ label, value }) => ({ label: label ?? value, value }));
  const changedOptions = options.length !== original.length || options.some(({ label, value }, i) =>
    label !== original[i].label || value !== original[i].value);
  const list = field.kind === 'listbox';
  const originalReset = list ? field.defaultValue ?? [] : field.defaultValue || null;
  const patch = {};
  if (changedOptions) patch.options = options;
  if (!valueEquals(reset, originalReset)) patch.defaultValue = list && !reset.length ? null : reset;
  if (list ? multiSelect !== field.multiSelect : edit !== field.edit) {
    Object.assign(patch, list ? { multiSelect } : { edit });
  }
  const hasPatch = Object.keys(patch).length > 0;
  const originalValue = list ? fieldValue(field) : fieldValue(field) || null;
  const hasValue = !valueEquals(originalValue, current);
  if (!hasPatch && !hasValue) return null;
  return {
    patch: hasPatch ? { kind: field.kind, ...patch } : null,
    value: hasValue ? (list ? { selectedValues: current } : { value: current }) : null,
    distinctDisplay: !list && (changedOptions || hasValue || edit !== field.edit) &&
      options.some(({ value, label }) => value === current && label && value !== label),
    appearance: options.map(({ label }) => label).join('') + draft.current.custom.join(''),
  };
}
