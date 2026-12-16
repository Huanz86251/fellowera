import { annotationKey, pageTransform } from '@embedpdf/engine';
import { actionWriteOf, WIDGET_STYLE_NAMES, widgetActionsOf } from '@embedpdf/engine-core';
import { overlapArea, uprightBox } from '../viewport.js';
import { fieldKey, supportedFormField, visibleFormWidget } from './form-values.js';

export const maxFormCopyWidgets = 200;
export const isFormToggle = (field) => field.kind === 'radio' || field.kind === 'checkbox';
const bounds = (rects) => {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return { x, y, width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y };
};

export function formCopyWidgets(selected, pageWidgets) {
  if (!selected || !supportedFormField(selected.fieldInfo) || !visibleFormWidget(selected)) return null;
  if (selected.fieldInfo.kind !== 'radio') return [selected];
  const group = pageWidgets.filter((widget) => fieldKey(widget.fieldInfo) === fieldKey(selected.fieldInfo) && visibleFormWidget(widget));
  const options = new Set(group.map(({ onState }) => onState));
  return selected.fieldInfo.widgets.every(({ onState }) => options.has(onState)) ? group : null;
}

export function formCopyTransform(page) {
  return pageTransform(page, { rotation: page.rotation, viewport: { kind: 'scale', scale: page.userUnit || 1 } });
}

export function formCopyTemplate(page, widgets) {
  const transform = formCopyTransform(page);
  const rects = widgets.map((widget) => transform.pageToPixels(widget.rect));
  return { page, widgets, rects, bounds: bounds(rects) };
}

export function formCopyPlan(template, targets, existing, offsets) {
  if (targets.length * offsets.length * template.widgets.length > maxFormCopyWidgets) return null;
  const groups = [];
  for (const page of targets) {
    const transform = formCopyTransform(page);
    const occupied = (existing.get(String(page.ref.objectNumber)) ?? []).filter(visibleFormWidget).map(({ rect }) => transform.pageToPixels(rect));
    const scale = (template.page.userUnit || 1) / (page.userUnit || 1);
    for (const { x, y } of offsets) {
      const rects = template.rects.map((rect) => ({ ...rect, x: rect.x + x, y: rect.y + y }));
      const outside = rects.some((r) => r.x < -.01 || r.y < -.01 || r.x + r.width > transform.width + .01 ||
        r.y + r.height > transform.height + .01);
      const issue = outside ? 'outside' : rects.some((r) => occupied.some((other) => overlapArea(r, other) > .1)) ? 'overlap' : '';
      if (!issue) occupied.push(...rects);
      const move = rects.map((rect, index) => {
        const widget = template.widgets[index];
        const rotation = ((widget.rotation ?? 0) + template.page.rotation + 360 - page.rotation) % 360;
        return { widget, rect: transform.pixelsToPage(rect), box: uprightBox(rect, transform, rotation), rotation };
      });
      groups.push({ page, rects, mark: transform.pixelsToPage(bounds(rects)), issue, scale, move });
    }
  }
  return groups;
}

export function formCopyPreview(groups, page) {
  const selected = groups.filter((group) => group.page === page);
  if (!selected.length) return null;
  const rects = selected.flatMap((group) => group.rects.map((rect) => ({ ...rect, issue: group.issue })));
  const area = bounds(rects);
  const mark = formCopyTransform(page).pixelsToPage(area);
  return { mark, rects: rects.map((rect) => ({ ...rect, style: {
    left: (rect.x - area.x) / area.width * 100 + '%', top: (rect.y - area.y) / area.height * 100 + '%',
    width: rect.width / area.width * 100 + '%', height: rect.height / area.height * 100 + '%',
  } })) };
}

export function copyWidgetStyle(widget, scale) {
  const style = Object.fromEntries(WIDGET_STYLE_NAMES.map((key) => [key, widget[key]]));
  if (widget.fieldKind === 'radio' || widget.fieldKind === 'checkbox') {
    delete style.fontFamily;
    delete style.fontSize;
    delete style.fontColor;
    delete style.textAlign;
  }
  if (scale !== 1) {
    if (style.fontSize != null) style.fontSize *= scale;
    if (style.strokeWidth != null) style.strokeWidth *= scale;
    if (style.dashArray) style.dashArray = style.dashArray.map((value) => value * scale);
  }
  return style;
}

export function linkedPlacement(group, move) {
  const exportValue = move.widget.onState ?? move.widget.exportValue;
  return { page: group.page.ref, rect: move.rect, rotation: move.rotation, ...copyWidgetStyle(move.widget, group.scale),
    ...(exportValue && { exportValue }),
    ...(move.widget.actions && { actions: widgetActionsOf(move.widget.actions) }) };
}

export function toggleCopyDrafts(field, groups, fields) {
  const occupied = new Set();
  for (const entry of fields) {
    for (let name = entry.name; name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) occupied.add(name);
  }
  let suffix = 2;
  const actions = Object.fromEntries(Object.entries(field.actions ?? {}).flatMap(([event, tree]) => {
    const action = tree && actionWriteOf(tree);
    return action?.type === 'javascript' ? [[event, action]] : [];
  }));
  return groups.map((group) => {
    while (occupied.has(field.name + '_' + suffix)) suffix++;
    return { kind: field.kind, name: field.name + '_' + suffix++, readOnly: field.readOnly, required: field.required,
      noExport: field.noExport, alternateName: field.alternateName ?? undefined, mappingName: field.mappingName ?? undefined,
      ...(field.kind === 'radio' && { radiosInUnison: field.radiosInUnison, noToggleToOff: field.noToggleToOff }),
      actions, widgets: group.move.map((move) => linkedPlacement(group, move)) };
  });
}

export function copyRectsEqual(a, b) {
  return ['x', 'y', 'width', 'height'].every((key) => Math.abs(a[key] - b[key]) < .03);
}

export function matchCopiedWidgets(item, group, offset) {
  const used = new Set();
  return group.move.map((entry) => {
    const source = entry.widget.rect;
    const origin = { ...source, x: source.x + offset.x, y: source.y + offset.y };
    const candidates = item.widgets.filter((widget) => !used.has(annotationKey(widget.ref)) && copyRectsEqual(widget.rect, origin));
    if (candidates.length !== 1) throw new Error('The copied field’s original placement could not be identified.');
    used.add(annotationKey(candidates[0].ref));
    return { ...entry, ref: candidates[0].ref, created: candidates[0] };
  });
}
