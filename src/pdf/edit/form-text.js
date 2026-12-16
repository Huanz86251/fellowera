import { formDateLabel, formDateRule, formDateValue, validFormDate } from '../form-date.js';
import { formNumberIssue, formNumberRule, readFormNumber } from './form-number.js';

export const formTextInputLimit = 10_000;
const fileSelectFlag = 1 << 20;

export const formTextLimit = (field) => Math.min(field.maxLength ?? formTextInputLimit, formTextInputLimit);

function textShapeIssue(value, { maxLength, multiline }) {
  if (maxLength != null && value.length > maxLength) return 'length';
  if (!multiline && /[\r\n\u2028\u2029]/u.test(value)) return 'lines';
  return null;
}

export function formTextValueIssue(value, format) {
  return textShapeIssue(value, format) ?? (validFormDate(value, format.dateRule) ? null : format.dateRule.kind);
}

export function reviewFormText(input, field, localized = false) {
  const date = formDateRule(field);
  const constraints = { multiline: field.multiline, maxLength: formTextLimit(field) };
  if (date) {
    if (/[\r\n\u2028\u2029]/u.test(input)) return { value: input, issue: 'lines' };
    const value = formDateValue(input, date);
    return value === null ? { value: input, issue: date.kind } : { value, issue: textShapeIssue(value, constraints) };
  }
  const rule = formNumberRule(field);
  if (!rule) return { value: input, issue: textShapeIssue(input, constraints) };
  if (/[\r\n\u2028\u2029]/u.test(input)) return { issue: 'lines' };
  const value = readFormNumber(rule, input, localized);
  const issue = formNumberIssue(rule, value) ?? textShapeIssue(value, constraints);
  return { value, issue };
}

export async function textFieldUsesFilePicker(reader, pageNumber, objectNumber, signal) {
  const page = await reader.page(pageNumber);
  signal.throwIfAborted();
  const widgets = await page.getAnnotations({ intent: 'any' });
  signal.throwIfAborted();
  const field = widgets.find(({ id, fieldType }) => fieldType === 'Tx' && Number(/^(\d+)R\d*$/u.exec(id)?.[1]) === objectNumber);
  return Number.isSafeInteger(field?.fieldFlags) ? Boolean(field.fieldFlags & fileSelectFlag) : null;
}

export function formTextDraft(field) {
  return {
    textMode: field?.comb ? 'boxes' : field?.multiline ? 'multiline' : 'single',
    limit: field?.maxLength == null ? '' : String(field.maxLength),
    defaultValue: field?.defaultValue ?? '',
  };
}

export function formTextPlan(field, draft, pending) {
  const original = formTextDraft(field);
  const limit = draft.limit.trim().normalize('NFKC');
  const maxLength = limit ? Number(limit) : null;
  if (limit && limit !== original.limit && (!/^\d+$/u.test(limit) || maxLength < 1 || maxLength > formTextInputLimit)) {
    return { issue: { kind: 'limit' } };
  }
  const modeChanged = draft.textMode !== original.textMode;
  const multiline = field && !modeChanged ? field.multiline : draft.textMode === 'multiline';
  const comb = field && !modeChanged ? field.comb : draft.textMode === 'boxes';
  const dateRule = formDateRule(field);
  if (dateRule && modeChanged && (multiline || comb)) return { issue: { kind: 'temporal-mode' } };
  if (dateRule && maxLength !== (field.maxLength ?? null) && maxLength !== null && maxLength < dateRule.maximumLength) {
    return { issue: { kind: 'temporal-length', pattern: formDateLabel(dateRule) } };
  }
  const format = { maxLength, multiline, comb, ...(dateRule && { dateRule }) };
  const patch = {};
  if (maxLength !== (field?.maxLength ?? null)) patch.maxLength = maxLength;
  if (modeChanged) {
    patch.multiline = multiline;
    patch.comb = comb;
  }
  const formatChanged = !field || Object.keys(patch).length > 0;
  if (comb && !maxLength && formatChanged) return { format, issue: { kind: 'boxes' } };
  const defaultChanged = draft.defaultValue !== original.defaultValue;
  if (defaultChanged) {
    if (draft.defaultValue.length > formTextInputLimit) return { format, issue: { kind: 'default-limit' } };
    patch.defaultValue = draft.defaultValue || null;
  }
  const reviewed = [
    ...(formatChanged && field ? [['saved', field.value], ['draft', pending]] : []),
    ...(formatChanged || defaultChanged ? [['default', draft.defaultValue]] : []),
  ];
  for (const [subject, value] of reviewed) {
    if (value == null) continue;
    const kind = formTextValueIssue(value, format);
    if (kind) return { format, issue: { kind, subject, length: value.length, maxLength,
      ...(dateRule?.kind === kind && { pattern: formDateLabel(dateRule) }) } };
  }
  return { format, patch: Object.keys(patch).length ? patch : null };
}
