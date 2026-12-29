import { annotationKey, pageTransform } from '@embedpdf/engine';
import { encodeFieldRefKey, tabOrderOf } from '@embedpdf/engine-core';
import { formActionScript } from '../form-actions.js';
import { overlapArea } from '../viewport.js';
import { formNumberAppearance, formNumberRule, readFormNumber } from './form-number.js';
import { reviewFormText } from './form-text.js';

const supported = new Set(['text', 'checkbox', 'radio', 'combobox', 'listbox']);

export const supportedFormField = (field) => supported.has(field.kind);
export const fieldKey = (field) => encodeFieldRefKey(field.ref);
export const fieldLabel = (field) => field.alternateName || field.name;
export const canDesignFieldFormat = (field) => field?.kind === 'text' && !field.multiline && !field.password && !field.comb &&
  !field.signatureLocked && field.widgets?.length > 0;
export const visibleFormWidget = (widget) => !widget.invisible && !widget.hidden && !widget.noView &&
  widget.rect.width > 0 && widget.rect.height > 0;

export function formPlacementNames(placements, repeatedName) {
  const groups = new Map();
  const names = new Map();
  for (const { key, field, label } of placements) {
    const group = JSON.stringify([fieldKey(field), label]);
    if (!groups.has(group)) groups.set(group, { label, keys: [] });
    groups.get(group).keys.push(key);
  }
  for (const { label, keys } of groups.values()) {
    keys.forEach((key, index) => names.set(key, keys.length === 1 ? label : repeatedName(label, index + 1, keys.length)));
  }
  return names;
}

export function fieldValue(field) {
  if (field.kind === 'checkbox') return Boolean(field.checked);
  if (field.kind === 'listbox') return field.selectedValues ?? [];
  return field.kind === 'radio' && field.value === 'Off' ? '' : field.value ?? '';
}

export function screenOnlyFormFields(snapshot, pages) {
  if (snapshot?.formKind !== 'acroform') return [];
  const crops = new Map(pages.map(({ ref, boxes }) => [ref.objectNumber, boxes?.crop]));
  const widgetsByField = new Map();
  for (const widget of snapshot.widgets) {
    if (!widget.field) continue;
    const key = fieldKey({ ref: widget.field });
    if (!widgetsByField.has(key)) widgetsByField.set(key, []);
    widgetsByField.get(key).push(widget);
  }
  return snapshot.fields.flatMap((field) => {
    if (!supportedFormField(field) || field.password || !field.widgets?.length) return [];
    const widgets = widgetsByField.get(fieldKey(field));
    if (widgets?.length !== field.widgets.length) return [];
    // Check every placement, including one that is printable but hidden on screen.
    const refs = new Set(field.widgets.map(({ ref }) => annotationKey(ref)));
    if (!widgets.every((widget) => widget.print === false && refs.delete(annotationKey(widget.ref)))) return [];
    const visible = widgets.filter((widget) => {
      const crop = crops.get(widget.page?.objectNumber);
      return crop && visibleFormWidget(widget) && overlapArea(widget.rect, crop) > 0;
    });
    return visible.length ? [{ field, visible }] : [];
  });
}

export function filledScreenOnlyFieldCount(snapshot, candidates, drafts, preview) {
  if (!candidates.length || preview.review.some(({ issue }) => issue)) return 0;
  const values = new Map();
  if (drafts.size) {
    const fields = new Map(snapshot.fields.map((field) => [fieldKey(field), field]));
    for (const [key, draft] of drafts) {
      const field = fields.get(key);
      if (!field) return 0;
      const { issue, value } = field.kind === 'text' ? reviewFormText(draft.display, field, true) : { value: draft.display };
      if (issue) return 0;
      values.set(key, value);
    }
  }
  for (const entry of preview.entries) values.set(fieldKey(entry), entry.display);
  return candidates.filter(({ field, visible }) => {
    const key = fieldKey(field);
    if (field.kind === 'radio') return visible.some((widget) => radioWidgetChecked(field, widget, drafts.get(key)));
    const value = values.has(key) ? values.get(key) : fieldValue(field);
    return Array.isArray(value) ? value.length > 0 : typeof value === 'string' ? value.trim().length > 0 : value === true;
  }).length;
}

export function radioWidgetChecked(field, widget, draft) {
  const ref = annotationKey(widget.ref);
  const placement = field.widgets.find((item) => annotationKey(item.ref) === ref);
  if (!placement || !draft) return Boolean(placement?.checked);
  if (!draft.display || placement.exportValue !== draft.display) return false;
  const target = field.widgets.find((item) => draft.value.widgetObjectNumber == null ?
    item.exportValue === draft.display : item.objectNumber === draft.value.widgetObjectNumber);
  return Boolean(target?.exportValue === draft.display && (target === placement || field.radiosInUnison && target.onState === placement.onState));
}

export function radioFieldOptions(field) {
  const groups = new Set();
  return field.widgets.filter((widget) => {
    if (!widget.exportValue || widget.exportValue === 'Off' || !widget.onState || widget.onState === 'Off') return false;
    if (!field.radiosInUnison) return true;
    const key = JSON.stringify([widget.exportValue, widget.onState]);
    if (groups.has(key)) return false;
    groups.add(key);
    return true;
  });
}

export function fieldDraftValue(field, draft) {
  if (!draft) return fieldValue(field);
  const rule = formNumberRule(field);
  return rule && draft.localized ? readFormNumber(rule, draft.display, true) ?? draft.display : draft.display;
}

export function pdfFieldValue(field, value) {
  if (field.kind === 'checkbox') return { checked: value };
  if (field.kind === 'listbox') {
    if (field.multiSelect && new Set(value).size < value.length) {
      const selectedIndices = listValueIndices(field.options, value);
      if (selectedIndices.length === value.length) return { selectedIndices };
    }
    return { selectedValues: value };
  }
  return { value: value || null };
}

export function fieldOptions(field) {
  if (field.options) return field.options;
  const values = [...new Set(field.widgets.map((widget) => widget.exportValue).filter(Boolean))];
  return values.map((value) => ({ value, label: value }));
}

// An export code can belong to several distinct rows. Each occurrence
// consumes one row, in PDF option order, unless we know the exact indices.
export function listValueIndices(options, values) {
  const remaining = new Map();
  for (const value of values) remaining.set(value, (remaining.get(value) ?? 0) + 1);
  const indices = [];
  options.forEach(({ value }, index) => {
    const count = remaining.get(value);
    if (count) {
      indices.push(index);
      remaining.set(value, count - 1);
    }
  });
  return indices;
}

export function listSelectionIndices(field, draft) {
  if (draft?.value.selectedIndices) return draft.value.selectedIndices;
  if (!draft) return field.options.flatMap(({ selected }, index) => selected ? [index] : []);
  return listValueIndices(field.options, draft.display);
}

export function fieldAppearanceText(field, display, numberAppearance = formNumberAppearance(formNumberRule(field), display)) {
  if (numberAppearance) return numberAppearance.fallbackText;
  if (field.kind === 'checkbox' || field.kind === 'radio') return '';
  const values = Array.isArray(display) ? display : [display];
  return values.map((value) => field.options?.find((option) => option.value === value)?.label ?? value).join('');
}

export function formValueDraft(field, display, value = pdfFieldValue(field, display)) {
  const numberAppearance = formNumberAppearance(formNumberRule(field), display);
  const appearance = value.selectedIndices ? value.selectedIndices.map((index) => field.options[index].label).join('') :
    fieldAppearanceText(field, display, numberAppearance);
  // A list appearance repaints its visible choices, including unselected labels.
  const fallbackSample = field.kind === 'listbox' && field.options ?
    field.options.map(({ label }) => label).join('') : undefined;
  return {
    ref: field.ref, display, value, appearance,
    ...(fallbackSample && { fallbackSample }),
    ...(numberAppearance && { numberAppearance }),
    ...(field.kind === 'combobox' && appearance !== display && { choiceLabel: true }),
    multiline: field.kind === 'text' && field.multiline,
  };
}

export function valueEquals(left, right) {
  return Array.isArray(left) ? Array.isArray(right) && left.length === right.length && left.every((value, i) => value === right[i]) :
    left === right;
}

export function verifyFormFieldFormat(snapshot, plan, previous) {
  const key = fieldKey(plan.field);
  const field = snapshot.fields.find((candidate) => fieldKey(candidate) === key);
  const original = previous.fields.find((candidate) => fieldKey(candidate) === key);
  const events = ['format', 'keystroke', 'validate', 'calculate'];
  const order = (snapshot.calculationOrder ?? []).map((ref) => ref ? fieldKey({ ref }) : null);
  const priorOrder = (previous.calculationOrder ?? []).map((ref) => ref ? fieldKey({ ref }) : null);
  if (!field || fieldValue(field) !== plan.value || (field.defaultValue ?? '') !== plan.defaultValue ||
      field.readOnly !== original.readOnly || field.widgets.length !== original.widgets.length ||
      events.some((event) => {
        const expected = plan.field.actions?.[event];
        const actual = field.actions?.[event];
        return Boolean(actual) !== Boolean(expected) || formActionScript(actual, 65_536) !== formActionScript(expected, 65_536);
      }) || order.length !== priorOrder.length || order.some((ref, index) => ref !== priorOrder[index])) {
    throw new Error('The native field did not match the reviewed format.');
  }
}

export function formWidgetOrder(widgetsByPage, pages, actionOf) {
  const widgets = [];
  for (const page of pages) {
    const candidates = widgetsByPage.get(String(page.ref.objectNumber)) ?? [];
    if (!candidates.length) continue;
    const layout = page.tabOrder;
    const visual = page.rotation && (layout === 'rows' || layout === 'columns') ?
      pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: 1 } }) : null;
    for (const widget of candidates) {
      if (!visibleFormWidget(widget) || widget.fieldInfo.readOnly) continue;
      const reset = actionOf?.(widget);
      if (!reset && !supportedFormField(widget.fieldInfo)) continue;
      widgets.push({
        subtype: 'widget', page: page.ref, rect: visual ? visual.pageToPixels(widget.rect) : widget.rect,
        structurePosition: widget.structurePosition ?? null, widget, key: annotationKey(widget.ref), ...(reset && { reset }),
      });
    }
  }
  return tabOrderOf(widgets, pages);
}

export function tabStopKey(entry) {
  return entry.widget.fieldInfo.kind === 'radio' ?
    'radio:' + fieldKey(entry.widget.fieldInfo) + ':page:' + entry.page.objectNumber : entry.key;
}

export function formTabStops(order, valueFor, draftFor) {
  const stops = new Map();
  const selected = new Set();
  for (const entry of order) {
    const group = tabStopKey(entry);
    const { widget } = entry;
    const field = widget.fieldInfo;
    if (field.kind === 'radio' && !selected.has(group)) {
      const display = valueFor(field);
      const draft = draftFor?.(field) ?? (display === fieldValue(field) ? undefined : { display, value: {} });
      if (radioWidgetChecked(field, widget, draft)) {
        selected.add(group);
        stops.set(group, entry);
      }
    }
    if (!stops.has(group)) stops.set(group, entry);
  }
  return [...stops.values()];
}
