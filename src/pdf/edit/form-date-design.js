import { convertFormDate, formDatePattern, formDatePatterns, formDateRule, formDateValue } from '../form-date.js';
import { formNumberValidation } from './form-number.js';
import { formTextLimit } from './form-text.js';
import { canDesignFieldFormat, fieldValue, formValueDraft } from './form-values.js';

function dateActions(rule) {
  const action = (event) => {
    const prefix = rule.kind === 'time' ? 'Time' : 'Date';
    return { type: 'javascript', script: 'AF' + prefix + '_' + event + 'Ex(' + JSON.stringify(rule.pattern) + ');' };
  };
  return rule ? { format: action('Format'), keystroke: action('Keystroke') } : { format: null, keystroke: null };
}

export function formDatePlacement({ kind, datePattern, defaultValue }) {
  if (!Object.hasOwn(formDatePatterns, kind)) return null;
  const patterns = formDatePatterns[kind];
  const rule = formDatePattern(patterns.includes(datePattern) ? datePattern : patterns[0]);
  const value = formDateValue(defaultValue ?? '', rule);
  return { rule, issue: value === null, patch: { kind: 'text', actions: dateActions(rule), ...(value && { defaultValue: value }) } };
}

export function planFormDateFormat(field, draft, pending) {
  if (!canDesignFieldFormat(field)) return { issue: 'target' };
  const before = formDateRule(field);
  const native = field.actions ?? {};
  if (!before && (native.format || native.keystroke) || before && !native.format && !native.keystroke) {
    return { issue: 'temporal-custom' };
  }
  if (draft.category !== 'plain' && (native.calculate || formNumberValidation(native.validate))) {
    return { issue: 'temporal-conflict' };
  }
  const date = draft.category === 'plain' ? null : formDatePattern(draft.pattern);
  if (date?.kind !== draft.category && draft.category !== 'plain') return { issue: 'temporal-settings' };
  const original = fieldValue(field);
  const priorDefault = field.defaultValue ?? '';
  if (before?.pattern === date?.pattern) return { field, date, value: original };

  const updates = dateActions(date);
  const actions = { ...native };
  for (const [key, replacement] of Object.entries(updates)) {
    if (replacement) actions[key] = { root: replacement };
    else delete actions[key];
  }
  const previewField = { ...field, actions, dateRule: undefined };
  const result = { field: previewField, date, value: original };
  const limit = formTextLimit(field);
  if (date && date.maximumLength > limit) return { ...result, issue: 'temporal-length' };
  const value = convertFormDate(original, before, date);
  if (value === null || value.length > limit) return { ...result, issue: 'temporal-saved' };
  const defaultValue = convertFormDate(priorDefault, before, date);
  if (defaultValue === null || defaultValue.length > limit) return { ...result, value, issue: 'temporal-default' };
  let nextDraft = pending;
  if (pending) {
    const display = convertFormDate(pending.display, before, date);
    if (display === null || display.length > limit) return { ...result, value, issue: 'temporal-draft' };
    if (display !== pending.display) nextDraft = formValueDraft(previewField, display);
  }
  const patch = { actions: updates };
  if (defaultValue !== priorDefault) patch.defaultValue = defaultValue || null;
  const valueChanged = value !== original;
  return { ...result, value, defaultValue, nextDraft, patch, valueChanged,
    entry: valueChanged ? formValueDraft(previewField, value) : undefined };
}
