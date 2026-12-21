import { formActionScript, readFormCalculationScript } from '../form-actions.js';
export { formCalculationScript } from '../form-actions.js';
import { calculateFormDecimal, formDecimal } from './form-decimal.js';
import { formNumberRange, formNumberRule, readFormNumber } from './form-number.js';
import { formDateRule } from '../form-date.js';
import { formTextLimit, reviewFormText } from './form-text.js';
import { fieldKey, fieldLabel, fieldOptions, fieldValue, formValueDraft, supportedFormField } from './form-values.js';

const operationRules = new WeakMap();
const plainNumber = { format: null };
const noChanges = { entries: [], review: [] };

export function formCalculationRule(field) {
  const isTarget = field.kind === 'text' && !field.multiline && !field.password && !formDateRule(field) || field.kind === 'combobox';
  if (!isTarget || !field.actions?.calculate) return null;
  if (operationRules.has(field)) return operationRules.get(field);
  const rule = readFormCalculationScript(formActionScript(field.actions.calculate, 65_536));
  operationRules.set(field, rule);
  return rule;
}

export function formCalculationNames(fields) {
  const exact = new Map(), groups = new Map();
  for (const field of fields) {
    if (!exact.has(field.name)) exact.set(field.name, []);
    exact.get(field.name).push(field);
    for (let split = field.name.lastIndexOf('.'); split > 0; split = field.name.lastIndexOf('.', split - 1)) {
      const group = field.name.slice(0, split);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(field);
    }
  }
  return (name) => {
    const matches = exact.get(name);
    if (matches) return matches.length === 1 ? matches : [];
    return groups.get(name) ?? [];
  };
}

export function formCalculations(snapshot, permitted) {
  if (!snapshot?.fields.some((field) => field.actions?.calculate)) return null;
  const fields = new Map(snapshot.fields.map((field) => [fieldKey(field), field]));
  const resolve = formCalculationNames(snapshot.fields);
  const keys = new Set((snapshot.calculationOrder ?? []).filter(Boolean).map((ref) => fieldKey({ ref })));
  for (const key of fields.keys()) keys.add(key);
  const nodes = new Map(), consumers = new Map();
  let unsupported = 0;
  for (const key of keys) {
    const field = fields.get(key);
    if (!field?.actions?.calculate) continue;
    const rule = formCalculationRule(field);
    if (!rule) { unsupported++; continue; }
    const sources = [];
    let issue = '';
    for (const name of rule.sources) {
      const matches = resolve(name).filter((input) => supportedFormField(input) && !input.password);
      if (!matches.length) issue = 'calculation-reference';
      for (const match of matches) sources.push(fieldKey(match));
    }
    const node = { key, field, sources, operation: rule.operation, issue };
    nodes.set(key, node);
    for (const input of new Set(sources)) {
      if (!consumers.has(input)) consumers.set(input, []);
      consumers.get(input).push(node);
    }
  }

  // Declared order breaks ties. Dependencies also work when Acrobat's /CO is incomplete or out of order.
  const counts = new Map();
  const ordered = [];
  for (const node of nodes.values()) {
    const count = new Set(node.sources.filter((source) => nodes.has(source))).size;
    counts.set(node.key, count);
    if (!count) ordered.push(node);
  }
  for (let cursor = 0; cursor < ordered.length; cursor++) {
    for (const node of consumers.get(ordered[cursor].key) ?? []) {
      const count = counts.get(node.key) - 1;
      counts.set(node.key, count);
      if (!count) ordered.push(node);
    }
  }
  const cyclic = [...nodes.values()].filter(({ key }) => counts.get(key) > 0);
  return { fields, targets: nodes, ordered, cyclic, consumers, unsupported, permitted };
}

function numericValue(field, value) {
  return readFormNumber(formNumberRule(field) ?? plainNumber, value) || formDecimal(value.trim().replace(',', '.'));
}

function operand(field, change) {
  let value = change ? change.display : fieldValue(field);
  if (field.kind === 'checkbox') {
    if (!value) return '0';
    value = change?.value.value ?? (change ? fieldOptions(field)[0]?.value : field.exportValue) ?? '';
  }
  if (Array.isArray(value)) value = field.multiSelect ? '' : value[0] ?? '';
  return numericValue(field, value) ?? '0';
}

function outputIssue(field, value) {
  if (value === null) return 'calculation-size';
  if (field.kind === 'text') return reviewFormText(value, field).issue;
  if (value.length > formTextLimit(field)) return 'length';
  return !field.edit && !fieldOptions(field).some((option) => option.value === value) ? 'calculation-choice' : null;
}

export function calculateFormValues(plan, changes, invalid = [], recalculate = []) {
  if (!plan?.targets.size || !changes.length && !invalid.length && !recalculate.length) return noChanges;
  const proposed = new Map(changes.map((entry) => [fieldKey(entry), entry]));
  const requested = new Set(recalculate);
  const affected = new Set([...proposed.keys(), ...invalid, ...requested]);
  for (const key of affected) for (const node of plan.consumers.get(key) ?? []) affected.add(node.key);
  const failed = new Set(invalid);
  const review = [], entries = [];
  for (const { field, key, sources, operation, issue: reference } of plan.ordered) {
    if (!affected.has(key)) continue;
    const before = fieldValue(field);
    const row = { field, key, before };
    let issue = reference;
    if (!issue && sources.some((source) => failed.has(source) ||
      plan.fields.get(source).actions?.calculate && !plan.targets.has(source))) issue = 'calculation-input';
    const display = issue ? null : calculateFormDecimal(operation, sources.map((source) => operand(plan.fields.get(source), proposed.get(source))));
    if (!issue) issue = outputIssue(field, display);
    const differs = !issue && (requested.has(key) || display !== numericValue(field, before));
    if (differs && plan.permitted && !plan.permitted.has(field.ref.objectNumber)) issue = 'calculation-locked';
    if (issue) {
      failed.add(key);
      review.push({ ...row, issue });
    } else if (differs) {
      const entry = formValueDraft(field, display);
      proposed.set(key, entry);
      entries.push(entry);
      review.push({ ...row, entry, display });
    }
  }
  for (const { field, key } of plan.cyclic) {
    if (affected.has(key)) review.push({ field, key, before: fieldValue(field), issue: 'calculation-cycle' });
  }
  return { entries, review };
}

export function calculateFormDrafts(plan, drafts, recalculate) {
  if (!plan || !drafts.size && !recalculate?.length) return noChanges;
  const entries = [], invalid = [];
  for (const [key, draft] of drafts) {
    const field = plan.fields.get(key);
    if (field?.kind !== 'text') { entries.push(draft); continue; }
    const result = reviewFormText(draft.display, field, draft.localized);
    if (result.issue) invalid.push(key);
    else entries.push({ ...draft, display: result.value });
  }
  return calculateFormValues(plan, entries, invalid, recalculate);
}

const issues = {
  'calculation-reference': ['找不到计算所需的字段', 'A referenced field could not be found'],
  'calculation-input': ['有字段尚无法用于计算', 'An input is unavailable for calculation'],
  'calculation-locked': ['签名锁定了该结果', 'The signature locks this result'],
  'calculation-cycle': ['字段之间形成了循环引用', 'The fields have a circular dependency'],
  'calculation-size': ['计算结果超出可处理的数值范围', 'The result is too large to calculate'],
  'calculation-choice': ['计算结果不在此字段选项中', 'The result is outside this field’s choices'],
  length: ['计算结果超出字段长度', 'The result exceeds the field length'],
};

export function formCalculationIssue({ field, issue }, t) {
  if (issue === 'range') return formNumberRange(formNumberRule(field), t);
  return t(...(issues[issue] ?? issues['calculation-input']));
}

export function formCalculationError(row, t) {
  const name = fieldLabel(row.field), reason = formCalculationIssue(row, t);
  return t('无法更新「{name}」。{reason}。', 'Could not update “{name}”. {reason}.', { name, reason });
}
