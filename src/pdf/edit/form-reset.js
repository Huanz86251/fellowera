import { fieldKey, fieldOptions, fieldValue, formPlacementNames, formValueDraft, listSelectionIndices, listValueIndices, supportedFormField, valueEquals } from './form-values.js';
import { reviewFormText } from './form-text.js';

function defaultAnswer(field) {
  const value = field.defaultValueEntry;
  if (!value || value.kind === 'unsupported') return null;
  if (field.kind === 'listbox') {
    const requested = value.kind === 'array' ? value.values : value.kind === 'scalar' ? [value.value] : [];
    const options = fieldOptions(field);
    if (!field.multiSelect && requested.length > 1) return null;
    const indices = listValueIndices(options, requested);
    if (indices.length !== requested.length) return null;
    return indices.map((index) => options[index].value);
  }
  if (value.kind === 'array') return null;
  const scalar = value.kind === 'scalar' ? value.value : '';
  if (field.kind === 'checkbox' || field.kind === 'radio') {
    if (!scalar || scalar === 'Off') return field.kind === 'checkbox' ? false : '';
    const widget = field.widgets.find(({ onState }) => onState === scalar);
    return widget ? (field.kind === 'checkbox' ? true : widget.exportValue) : null;
  }
  if (field.kind === 'combobox' && !field.edit && scalar && !fieldOptions(field).some(({ value }) => value === scalar)) return null;
  if (field.kind === 'text' && reviewFormText(scalar, field).issue) return null;
  return scalar;
}

function radioWidgetNumbers(widgets) {
  return widgets.map(({ objectNumber }) => objectNumber).sort((a, b) => a - b);
}

function radioResetTarget(field) {
  const entry = field.defaultValueEntry;
  if (field.kind !== 'radio' || entry?.kind !== 'scalar' || !entry.value || entry.value === 'Off') return undefined;
  const matches = field.widgets.filter(({ onState }) => onState === entry.value);
  if (!matches.length) return undefined;
  const { exportValue } = matches[0];
  if (matches.length > 1 && (!field.radiosInUnison || matches.some((widget) => widget.exportValue !== exportValue))) return null;
  // A unique export already identifies the default choice in the reset review.
  if (field.widgets.filter((widget) => widget.exportValue === exportValue).length === 1) return undefined;
  const widgets = radioWidgetNumbers(matches);
  if (widgets.some((number) => !Number.isSafeInteger(number) || number < 1) ||
      new Set(widgets).size !== widgets.length) return null;
  return { state: entry.value, widgets };
}

function radioMatchesResetTarget(field, target) {
  const current = field.valueEntry;
  const defaults = field.defaultValueEntry;
  if (current?.kind !== 'scalar' || current.value !== target.state ||
      defaults?.kind !== 'scalar' || defaults.value !== target.state) return false;
  const checked = field.widgets.filter((widget) => widget.checked);
  return checked.every(({ onState }) => onState === target.state) && valueEquals(radioWidgetNumbers(checked), target.widgets);
}

function radioDraftWidgets(field, draft) {
  const choices = field.widgets.filter(({ exportValue }) => exportValue === draft.display);
  const objectNumber = draft.value?.widgetObjectNumber;
  if (objectNumber == null) {
    if (choices.length < 2) return choices;
    return field.radiosInUnison && choices.every(({ onState }) => onState === choices[0].onState) ? choices : [];
  }
  const target = choices.find((widget) => widget.objectNumber === objectNumber);
  if (!target) return [];
  return field.radiosInUnison ? choices.filter(({ onState }) => onState === target.onState) : [target];
}

function radioResetPlacements(field, answer, widgets) {
  const choices = field.widgets.filter(({ exportValue }) => exportValue === answer);
  if (choices.length < 2 || !widgets.length) return undefined;
  const placements = choices.map(({ objectNumber }) => ({ key: objectNumber, field, label: answer }));
  const positions = formPlacementNames(placements, (_, index) => index);
  const selected = new Set(widgets);
  return choices.flatMap(({ objectNumber }) => selected.has(objectNumber) ? [positions.get(objectNumber)] : []);
}

export function sameRadioResetTarget(left, right) {
  return left?.state === right?.state && valueEquals(left?.widgets, right?.widgets);
}

export function formResetMatches(field, answer, target) {
  return Boolean(field && valueEquals(fieldValue(field), answer) && (!target || radioMatchesResetTarget(field, target)));
}

export function formResetReview(fields, drafts, scope) {
  const rows = [];
  for (const field of fields) {
    if (!supportedFormField(field) || formCalculationRule(field)) continue;
    const key = fieldKey(field);
    if (scope && !scope.has(key)) continue;
    const saved = fieldValue(field);
    const draft = drafts.get(key);
    const before = draft?.display ?? saved;
    const radioTarget = radioResetTarget(field);
    const after = radioTarget === null ? null : defaultAnswer(field);
    const writes = !formResetMatches(field, after, radioTarget);
    const currentWidgets = radioTarget && radioWidgetNumbers(draft ? radioDraftWidgets(field, draft) :
      field.widgets.filter((widget) => widget.checked));
    const draftMatches = valueEquals(before, after) && (!radioTarget || valueEquals(currentWidgets, radioTarget.widgets));
    if (after !== null && !writes && draftMatches) continue;
    const issue = field.signatureLocked ? 'signature' : field.readOnly ? 'readonly' : after === null ? 'default' : '';
    rows.push({ key, field, before, after, draft: Boolean(draft), writes, issue,
      appearance: issue ? '' : formValueDraft(field, after).appearance,
      ...(field.kind === 'listbox' && { beforeIndices: listSelectionIndices(field, draft) }),
      ...(radioTarget && { radioTarget, beforePlacements: radioResetPlacements(field, before, currentWidgets),
        afterPlacements: radioResetPlacements(field, after, radioTarget.widgets) }),
    });
  }
  return rows;
}

export function formResetAction(widget) {
  if (widget.fieldInfo.kind !== 'pushbutton') return null;
  const tree = widget.actions?.activate ?? widget.actions?.mouseUp;
  const root = tree?.root;
  return root?.type === 'reset-form' && !tree.incomplete && !tree.warnings?.length && !root.next?.length ? root : null;
}

export function resetButtonFields(fields) {
  return fields.filter((field) => supportedFormField(field) && !field.readOnly && !field.signatureLocked && !formCalculationRule(field));
}

export function resetButtonAction(fields) {
  return { type: 'reset-form', exclude: false,
    fields: fields.map(({ ref }) => ({ kind: 'objectNumber', objectNumber: ref.objectNumber })) };
}

function resetFieldIndex(fields) {
  const byNumber = new Map();
  const byName = new Map();
  const sharedNumbers = new Set();
  const addNumber = (number, key) => {
    if (number == null) return;
    if (byNumber.has(number) && byNumber.get(number) !== key) sharedNumbers.add(number);
    byNumber.set(number, key);
  };
  for (const field of fields) {
    const key = fieldKey(field);
    addNumber(field.ref.objectNumber, key);
    for (const { ref } of field.widgets) addNumber(ref.objectNumber, key);
    for (let name = field.name; name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(key);
    }
  }
  return { byNumber, byName, sharedNumbers };
}

function resetTargetFields(target, { byNumber, byName }, groups) {
  if (target.kind === 'name') return byName.get(target.name) ?? null;
  const key = byNumber.get(target.objectNumber);
  if (key) return [key];
  if (!groups) return undefined;
  if (!groups.has(target.objectNumber)) return null;
  return [...groups.get(target.objectNumber)].flatMap((number) => byNumber.get(number) ?? []);
}

export function formResetScope(action, fields, groups) {
  if (!action.fields) return { keys: null, missing: [], invalid: false };
  const lookup = resetFieldIndex(fields);
  const selected = new Set();
  const missing = [];
  let invalid = false;
  for (const target of action.fields) {
    const matches = resetTargetFields(target, lookup, groups);
    if (matches === undefined) missing.push(target.objectNumber);
    else if (matches === null) invalid = true;
    else for (const key of matches) selected.add(key);
  }
  return { keys: action.exclude ? new Set(fields.map(fieldKey).filter((key) => !selected.has(key))) : selected, missing, invalid };
}

function resetActionsForFieldChange(form, field, name) {
  if (form.formKind !== 'acroform' || field.ref.kind !== 'objectNumber') return [];
  const changedKey = fieldKey(field);
  const fields = new Map(form.fields.map((field) => [fieldKey(field), field]));
  const original = fields.get(changedKey);
  if (!original || original.name !== field.name || !supportedFormField(original)) return [];
  const lookup = resetFieldIndex(form.fields);
  if (lookup.sharedNumbers.has(field.ref.objectNumber)) return [];
  const renaming = name !== undefined;
  if (renaming && (!name || name.length > 2048 || /[.\u0000-\u001f\u007f]/u.test(name) || !original.name || original.name.includes('.') ||
      lookup.byName.get(original.name)?.length !== 1 || lookup.byName.has(name))) return [];
  const placements = new Map();
  for (const { ref } of form.widgets) {
    if (ref.kind === 'objectNumber') placements.set(ref.objectNumber, (placements.get(ref.objectNumber) ?? 0) + 1);
  }

  return form.widgets.flatMap((widget) => {
    if (!widget.field || widget.ref.kind !== 'objectNumber' || placements.get(widget.ref.objectNumber) !== 1) return [];
    const key = fieldKey({ ref: widget.field });
    const fieldInfo = fields.get(key);
    if (!fieldInfo || key === changedKey || lookup.sharedNumbers.has(widget.ref.objectNumber)) return [];
    const events = Object.keys(widget.actions ?? {});
    if (events.length !== 1 || !['activate', 'mouseUp'].includes(events[0])) return [];
    const action = formResetAction({ ...widget, fieldInfo });
    if (!action?.fields?.length) return [];
    const retained = [];
    let changed = false;
    for (const target of action.fields) {
      const matches = resetTargetFields(target, lookup);
      if (!matches?.length || lookup.sharedNumbers.has(target.objectNumber)) return [];
      if (matches.length !== 1 || matches[0] !== changedKey || renaming && target.kind !== 'name') {
        retained.push(target);
        continue;
      }
      if (target.kind === 'name' && target.name !== original.name) return [];
      if (renaming) retained.push({ kind: 'name', name });
      changed = true;
    }
    if (!changed) return [];
    // An empty include array resets the whole form in some viewers. An empty exclusion does so by intent.
    const updated = retained.length ? { type: 'reset-form', exclude: action.exclude, fields: retained } :
      action.exclude ? { type: 'reset-form', exclude: false, fields: null } : null;
    return [{ type: 'forms.updateWidget', widget: widget.ref, expect: { actions: widget.actions },
      patch: { actions: { [events[0]]: updated } } }];
  });
}

export function resetActionsForFieldDeletion(form, field) {
  return resetActionsForFieldChange(form, field);
}

export function resetActionsForFieldRename(form, field, name) {
  if (typeof name !== 'string' || name === field.name) return [];
  return resetActionsForFieldChange(form, field, name);
}
import { formCalculationRule } from './form-calculations.js';
