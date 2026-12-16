import { formActionScript } from '../form-actions.js';
import { formDateRule } from '../form-date.js';
import { calculateFormValues, formCalculationNames, formCalculationRule, formCalculationScript, formCalculations } from './form-calculations.js';
import { fieldKey, fieldLabel, fieldValue, formValueDraft, supportedFormField } from './form-values.js';

export const formCalculationOperations = ['SUM', 'PRD', 'AVG', 'MIN', 'MAX'];
const usableName = (name) => name.length > 0 && name.length <= 2048 && !/[\x00-\x1f\x7f\u2028\u2029]/u.test(name);
const usableInput = (field) => supportedFormField(field) && !field.password && usableName(field.name);
const fieldRefKey = (ref) => fieldKey({ ref });
const sameOrder = (left, right) => left.length === right.length && left.every((key, index) => key === right[index]);
const javascript = (script) => ({ type: 'javascript', script });

export function canDesignFormCalculation(field) {
  return field?.kind === 'text' && !field.password && !field.multiline && !formDateRule(field);
}

export function formCalculationDraft(field) {
  const rule = formCalculationRule(field);
  return { operation: rule?.operation ?? '', sources: rule?.sources ?? [], readOnly: field.readOnly };
}

export function formCalculationChoices(snapshot, target, selected) {
  const resolve = formCalculationNames(snapshot.fields);
  const choices = new Map();
  for (const field of snapshot.fields) {
    if (fieldKey(field) === fieldKey(target) || !usableInput(field) || resolve(field.name).length !== 1) continue;
    choices.set(field.name, { name: field.name, label: fieldLabel(field), fields: [field] });
  }
  for (const name of selected) {
    if (!choices.has(name)) choices.set(name, { name, label: name, fields: resolve(name).filter(usableInput) });
  }
  return [...choices.values()].sort((left, right) => left.label.localeCompare(right.label) || left.name.localeCompare(right.name));
}

export function formCalculationRenameOperations(snapshot, field, name) {
  if (snapshot.formKind !== 'acroform' || name === field.name || field.name.includes('.') ||
      name.includes('.') || !usableName(name)) return [];
  const resolve = formCalculationNames(snapshot.fields);
  const owners = resolve(field.name);
  if (owners.length !== 1 || fieldKey(owners[0]) !== fieldKey(field) || !usableInput(owners[0]) ||
      snapshot.fields.some((field) => field.name === name || field.name.startsWith(name + '.'))) return [];
  // The native script update would append a calculation that does not already appear in /CO.
  const ordered = new Set((snapshot.calculationOrder ?? []).filter(Boolean).map(fieldRefKey));
  return snapshot.fields.flatMap((target) => {
    if (!ordered.has(fieldKey(target)) || fieldKey(target) === fieldKey(field)) return [];
    const rule = formCalculationRule(target);
    if (!rule?.sources.includes(field.name) || rule.sources.some((source) => !resolve(source).some(usableInput))) return [];
    const sources = rule.sources.map((source) => source === field.name ? name : source);
    const script = formCalculationScript(rule.operation, sources, formActionScript(target.actions.calculate, 65_536));
    if (!script || script.length > 65_536) return [];
    return [{ type: 'forms.update', field: target.ref, expect: { name: target.name.split('.').at(-1) },
      patch: { actions: { calculate: javascript(script) } } }];
  });
}

export function formCalculationDeletionBlocker(snapshot, field) {
  if (snapshot.formKind !== 'acroform') return undefined;
  const key = fieldKey(field);
  const graph = formCalculations(snapshot);
  return graph?.consumers.get(key)?.find((node) => node.key !== key && !node.issue &&
    !graph.cyclic.includes(node) && canDesignFormCalculation(node.field))?.field;
}

function preservesDependencies(keys, graph) {
  if (!graph) return true;
  const places = new Map(keys.map((key, index) => [key, index]));
  return graph.ordered.every(({ key, sources }) => !places.has(key) ||
    sources.every((input) => !places.has(input) || places.get(input) < places.get(key)));
}

function orderFormCalculations(natural, graph, preferred) {
  const known = new Set(natural);
  if (preferred?.length === natural.length && new Set(preferred).size === natural.length &&
      preferred.every((key) => known.has(key)) && preservesDependencies(preferred, graph)) return preferred;
  if (preservesDependencies(natural, graph)) return natural;
  // Keep opaque and unusable entries in their slots while correcting known dependencies.
  const ordered = graph.ordered.map(({ key }) => key).filter((key) => known.has(key));
  const movable = new Set(ordered);
  let cursor = 0;
  return natural.map((key) => movable.has(key) ? ordered[cursor++] : key);
}

export function canMoveFormCalculation(plan, index, delta) {
  const earlier = plan.order[Math.min(index, index + delta)];
  const later = plan.order[Math.max(index, index + delta)];
  if (Math.abs(delta) !== 1 || !earlier || !later) return false;
  const first = plan.orderRules.get(fieldKey(earlier));
  const second = plan.orderRules.get(fieldKey(later));
  return Boolean(first && second && !second.sources.includes(first.key));
}

export function moveFormCalculation(plan, index, delta) {
  if (!canMoveFormCalculation(plan, index, delta)) return null;
  const order = plan.order.map(fieldKey);
  [order[index], order[index + delta]] = [order[index + delta], order[index]];
  return order;
}

export function planFormCalculation(snapshot, key, draft, preferredOrder) {
  const fields = new Map(snapshot.fields.map((field) => [fieldKey(field), field]));
  const target = fields.get(key);
  if (!canDesignFormCalculation(target)) return { issue: 'target' };
  const existing = formCalculationRule(target);
  if (target.actions?.calculate && !existing) return { issue: 'custom' };
  const { operation, sources, readOnly } = draft;
  if (operation && (!formCalculationOperations.includes(operation) || !sources.length)) return { issue: 'sources' };
  const resolve = formCalculationNames(snapshot.fields);
  if (operation && sources.some((name) => !usableName(name) || !resolve(name).some(usableInput))) return { issue: 'reference' };
  const changedRule = operation !== (existing?.operation ?? '') || Boolean(operation && !sameOrder(sources, existing?.sources ?? []));
  const script = operation && changedRule ? formCalculationScript(operation, sources) :
    formActionScript(target.actions?.calculate, 65_536);
  if (script.length > 65_536) return { issue: 'sources' };

  const patch = {};
  if (readOnly !== target.readOnly) patch.readOnly = readOnly;
  const updated = { ...target, readOnly, actions: { ...target.actions } };
  if (changedRule) {
    patch.actions = { calculate: operation ? javascript(script) : null };
    if (operation) updated.actions.calculate = { root: javascript(script) };
    else delete updated.actions.calculate;
  }
  const before = (snapshot.calculationOrder ?? []).filter(Boolean).map(fieldRefKey);
  if (before.length !== (snapshot.calculationOrder?.length ?? 0) || new Set(before).size !== before.length ||
      before.some((field) => !fields.has(field))) return { issue: 'order' };
  const records = snapshot.fields.map((field) => fieldKey(field) === key ? updated : field);
  const graph = formCalculations({ ...snapshot, fields: records });
  if (operation && graph?.cyclic.some((node) => node.key === key)) return { issue: 'cycle' };
  const hasPatch = Object.keys(patch).length > 0;
  let result = calculateFormValues(graph, [], [], operation && hasPatch ? [key] : []);
  const invalid = result.review.find(({ issue }) => issue);
  if (invalid) return { issue: 'value', invalid, graph, result };
  if (!operation && hasPatch) {
    // The native field patch redraws the raw answer. Keep its existing formatted appearance.
    const retained = formValueDraft(updated, fieldValue(target));
    if (retained.numberAppearance) result = { ...result, entries: [retained, ...result.entries] };
  }

  const operations = hasPatch ? [{ type: 'forms.update', field: target.ref, patch }] : [];
  const natural = before.filter((field) => field !== key || !changedRule || Boolean(operation));
  const registered = new Set(natural);
  if (changedRule && operation && !registered.has(key)) {
    registered.add(key);
    natural.push(key);
  }
  for (const node of graph?.ordered ?? []) {
    if (registered.has(node.key) || node.issue) continue;
    const native = formActionScript(node.field.actions.calculate, 65_536);
    operations.push({ type: 'forms.update', field: node.field.ref, patch: { actions: { calculate: javascript(native) } } });
    registered.add(node.key);
    natural.push(node.key);
  }
  const ordered = orderFormCalculations(natural, graph, preferredOrder);
  const order = ordered.map((field) => fields.get(field));
  if (!sameOrder(ordered, natural)) operations.push({ type: 'forms.reorderCalculations', fields: order.map(({ ref }) => ref), position: 'start' });
  const orderRules = new Map((graph?.ordered ?? []).filter((node) => !node.issue).map((node) => [node.key, node]));
  return { key, target, operation, readOnly, script: operation ? script : '', graph, order, orderRules, operations, result };
}

export function verifyFormCalculationDesign(snapshot, plan, checkValues = false) {
  const order = snapshot.calculationOrder.map(fieldRefKey);
  const fields = new Map(snapshot.fields.map((field) => [fieldKey(field), field]));
  const field = fields.get(plan.key);
  if (!field || field.readOnly !== plan.readOnly ||
      formActionScript(field.actions?.calculate, 65_536) !== plan.script ||
      !sameOrder(order, plan.order.map(fieldKey))) throw new Error('The native calculation or its order differed from the reviewed settings.');
  if (checkValues && plan.result.entries.some((entry) => {
    const actual = fields.get(fieldKey(entry));
    return !actual || fieldValue(actual) !== entry.display;
  })) throw new Error('The native calculation result differed from the reviewed value.');
}
