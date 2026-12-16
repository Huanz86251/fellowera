import { formActionScript } from '../form-actions.js';
import { formDateRule } from '../form-date.js';
import { compareFormDecimals, formDecimal } from './form-decimal.js';
import { editFormNumber, formNumberAppearance, formNumberKeystroke, formNumberRule, formNumberSeparators,
  formNumberValidation, readFormNumber, readFormNumberBound } from './form-number.js';
import { formTextLimit, reviewFormText } from './form-text.js';
import { canDesignFieldFormat, fieldValue, formValueDraft } from './form-values.js';

export function formNumberDraft(field) {
  const rule = formNumberRule(field);
  const format = rule?.format;
  return {
    category: !format ? 'plain' : format.percent ? 'percent' : format.unit ? 'currency' : 'number',
    places: String(format?.places ?? 2),
    separator: format ? formNumberSeparators.indexOf(format.separators) : 0,
    negative: format?.negative ?? 0,
    symbol: format && !format.percent ? format.unit.trim() : '',
    separated: format && !format.percent && Boolean(format.unit) ? format.unit !== format.unit.trim() : true,
    prepend: format?.prepend ?? true,
    percentPrepend: Boolean(format?.percent && format.prepend),
    min: rule?.min ?? '',
    max: rule?.max ?? '',
  };
}

function proposedFormat(draft, previous) {
  if (draft.category === 'plain') return { format: null };
  if (!['number', 'currency', 'percent'].includes(draft.category)) return { issue: 'settings' };
  const percent = draft.category === 'percent';
  const currency = draft.category === 'currency';
  const places = Number(draft.places);
  if (!/^\d{1,3}$/u.test(draft.places) || places > 100) return { issue: 'places' };
  const separators = formNumberSeparators[draft.separator];
  const negative = percent ? 0 : draft.negative;
  if (!separators || ![0, 1, 2, 3].includes(negative)) return { issue: 'settings' };
  const prepend = percent ? draft.percentPrepend : currency && draft.prepend;
  const symbol = draft.symbol.trim().normalize('NFC');
  const keepUnit = currency && previous?.unit && !previous.percent && previous.prepend === prepend &&
    previous.unit.trim().normalize('NFC') === symbol && (previous.unit !== previous.unit.trim()) === draft.separated;
  const unit = keepUnit ? previous.unit :
    percent ? '%' : !currency ? '' : !draft.separated ? symbol : prepend ? symbol + ' ' : ' ' + symbol;
  if (currency && (!/[\p{L}\p{Sc}]/u.test(symbol) || /[\x00-\x1f\x7f\u2028\u2029]/u.test(draft.symbol) || unit.length > 32)) {
    return { issue: 'symbol' };
  }
  return { format: { places, separators, negative, unit, prepend, percent } };
}

function sameFormat(left, right) {
  return left && right && left.places === right.places && left.separators === right.separators &&
    left.negative === right.negative && left.unit === right.unit && left.percent === right.percent &&
    (!left.unit || left.prepend === right.prepend);
}

function actionFor(format, event) {
  if (!format) return null;
  const settings = [format.places, formNumberSeparators.indexOf(format.separators)];
  if (!format.percent) settings.push(format.negative, 0, JSON.stringify(format.unit), format.prepend);
  else if (format.prepend && event === 'Format') settings.push(true);
  return { type: 'javascript', script: `AF${format.percent ? 'Percent' : 'Number'}_${event}(${settings.join(', ')});` };
}

function portableBound(exact) {
  const number = Number(exact);
  const literal = String(number);
  return Number.isFinite(number) && formDecimal(literal) === exact ? literal : null;
}

function planBounds(field, draft) {
  const before = formNumberValidation(field.actions?.validate);
  if (field.actions?.validate && !before) return { customRange: true };
  const minInput = readFormNumberBound(draft.min ?? before?.min ?? '');
  const maxInput = readFormNumberBound(draft.max ?? before?.max ?? '');
  if (minInput === null) return { issue: 'min' };
  if (maxInput === null) return { issue: 'max' };
  const min = minInput || null;
  const max = maxInput || null;
  const oldMin = before?.min ?? null;
  const oldMax = before?.max ?? null;
  if (min === oldMin && max === oldMax) return {};
  if (min !== null && max !== null && compareFormDecimals(min, max) > 0) return { issue: 'range-order' };
  const minimum = min === null ? '0' : portableBound(min) ?? (min === oldMin ? min : null);
  const maximum = max === null ? '0' : portableBound(max) ?? (max === oldMax ? max : null);
  if (minimum === null) return { issue: 'min-precision' };
  if (maximum === null) return { issue: 'max-precision' };
  if (min === null && max === null) return { validate: null };
  const script = `AFRange_Validate(${min !== null}, ${minimum}, ${max !== null}, ${maximum});`;
  const validate = { type: 'javascript', script };
  return formActionScript({ root: validate }) ? { validate } : { issue: 'range-length' };
}

function storedValue(value, before, after) {
  if (!after) return value;
  const exact = (before && readFormNumber(before, value)) ?? readFormNumber(after, value);
  if (exact === null) return null;
  // Some imported writers store a decorated answer. Keep the stored text whenever the new rule reads the same number.
  return exact === readFormNumber(after, value) ? value : exact;
}

export function planFormNumberFormat(field, draft, pending) {
  if (!canDesignFieldFormat(field)) return { issue: 'target' };
  const before = formNumberRule(field);
  const existingFormat = before?.format;
  const existingInput = formNumberKeystroke(field.actions?.keystroke);
  if (formDateRule(field) || field.actions?.format && !existingFormat || field.actions?.keystroke && !existingInput) {
    return { issue: 'custom' };
  }
  const { format, issue } = proposedFormat(draft, existingFormat);
  if (issue) return { issue };
  const bounds = planBounds(field, draft);
  if (bounds.issue) return { issue: bounds.issue };
  const actions = { ...field.actions };
  const updates = {};
  function replaceAction(key, replacement) {
    updates[key] = replacement;
    if (replacement) actions[key] = { root: replacement };
    else delete actions[key];
  }
  const formatChanged = Boolean(existingFormat || format) && !sameFormat(existingFormat, format);
  if (formatChanged) {
    replaceAction('format', actionFor(format, 'Format'));
    const expected = format?.percent ? { ...format, prepend: false } : format;
    if ((existingInput || expected) && !sameFormat(existingInput, expected)) {
      replaceAction('keystroke', actionFor(format, 'Keystroke'));
    }
  }
  const rangeChanged = bounds.validate !== undefined;
  if (rangeChanged) replaceAction('validate', bounds.validate);
  const previewField = { ...field, actions };
  const after = formNumberRule(previewField);
  const current = fieldValue(field);
  const value = formatChanged ? storedValue(current, before, after) : current;
  const initial = field.defaultValue ?? '';
  const nextDefault = formatChanged ? storedValue(initial, before, after) : initial;
  const result = { field: previewField, value, rule: after, customRange: bounds.customRange };
  if (formatChanged && (value === null || value.length > formTextLimit(field))) return { ...result, issue: 'saved' };
  if (formatChanged && (nextDefault === null || nextDefault.length > formTextLimit(field))) return { ...result, issue: 'default' };
  const patch = Object.keys(updates).length ? { actions: updates } : null;
  if (!patch) return result;
  if (nextDefault !== initial) patch.defaultValue = nextDefault || null;

  let nextDraft = pending;
  if (pending && formatChanged) {
    const exact = before || after ? readFormNumber(before ?? after, pending.display, Boolean(pending.localized)) : pending.display;
    if (exact === null || exact.length > formTextLimit(field)) return { ...result, issue: 'draft' };
    const display = after ? editFormNumber(after, exact) : exact;
    nextDraft = { ...formValueDraft(previewField, display, { value: exact || null }), ...(after && { localized: true }) };
  }
  const attention = rangeChanged && bounds.validate ? [
    ['saved', value, false],
    ['default', nextDefault, false],
    ['draft', nextDraft?.display, true],
  ].flatMap(([name, display, localized]) => {
    if (display == null) return [];
    const { issue } = reviewFormText(display, previewField, localized);
    return issue === 'range' || issue === 'number' ? [{ name, issue }] : [];
  }) : [];
  const saved = { ...result, patch, defaultValue: nextDefault, nextDraft, rangeChanged, attention, valueChanged: value !== current };
  if (!formatChanged) return saved;
  const entry = formValueDraft(previewField, value);
  const previousAppearance = formNumberAppearance(before, current);
  if (!entry.numberAppearance) {
    // Clearing the field actions leaves the old widget stream in place.
    entry.numberAppearance = { text: entry.appearance, fallbackText: entry.appearance };
  }
  if (previousAppearance?.fontColor === '#ff0000' && !entry.numberAppearance.fontColor) {
    entry.numberAppearance.fontColor = '#000000';
  }
  return { ...saved, entry };
}
