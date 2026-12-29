import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import { decodePdfTextString } from './pdf-object-graph.js';
import { effectivePageCrop } from './affine.js';
import { resolvedTagRole, structureParentEntries, tagEntries, tagValue } from './tagged-page-objects.js';

const key = PDFName.of;
const fieldTypes = new Set(['Tx', 'Btn', 'Ch', 'Sig']);
const objectLimit = 120_000;
const reviewLimit = 2400;
export const fieldDescriptionLimit = 2000;

const isText = (value) => value instanceof PDFString || value instanceof PDFHexString;
const text = (value) => decodePdfTextString(value) ?? '';
const number = (value) => value instanceof PDFNumber ? value.asNumber() : undefined;
const widget = (dict) => tagValue(dict, 'Subtype') === key('Widget');
const widgetOnly = (dict) => widget(dict) && !dict.has(key('T')) && !dict.has(key('FT'));

function formInventory(pdf) {
  const acro = tagValue(pdf.catalog, 'AcroForm');
  const xfa = Boolean(tagValue(acro, 'XFA'));
  const byWidget = new Map();
  const byField = [];
  const seen = new Set();
  const pending = tagEntries(acro, 'Fields').toReversed().map((ref) => ({ ref, path: '', valid: true, depth: 0 }));
  let partial = Boolean(acro && !(tagValue(acro, 'Fields') instanceof PDFArray));
  let visited = 0;
  while (pending.length) {
    const branch = pending.pop();
    const field = pdf.context.lookup(branch.ref);
    if (!(field instanceof PDFDict) || seen.has(field) || branch.depth > 48) { partial = true; continue; }
    if (++visited > objectLimit) { partial = true; break; }
    seen.add(field);
    const ownName = text(tagValue(field, 'T'));
    const path = ownName ? (branch.path ? branch.path + '.' : '') + ownName.slice(0, 240) : branch.path;
    const fieldType = tagValue(field, 'FT');
    const type = fieldType instanceof PDFName ? fieldType.decodeText() : branch.type;
    const flags = number(tagValue(field, 'Ff')) ?? branch.flags ?? 0;
    const valid = branch.valid && (!fieldType || fieldType instanceof PDFName) && tagValue(field, 'Parent') === branch.parent;
    const children = [];
    const placements = widget(field) ? [field] : [];
    const kids = tagEntries(field, 'Kids');
    for (const ref of kids) {
      const kid = pdf.context.lookup(ref);
      if (!(kid instanceof PDFDict)) { partial = true; continue; }
      if (widgetOnly(kid)) placements.push(kid);
      else children.push(ref);
    }
    if (children.length) {
      if (placements.length) partial = true;
      for (const ref of children.toReversed()) {
        pending.push({ ref, parent: field, path: path.slice(0, 480), type, flags, valid: valid && !placements.length,
          depth: branch.depth + 1 });
      }
      continue;
    }
    if (!placements.length) continue;
    if (!fieldTypes.has(type)) { partial = true; continue; }
    const id = branch.ref instanceof PDFRef ? branch.ref.toString() : null;
    const existing = tagValue(field, 'TU');
    const description = text(existing);
    const editable = Boolean(id && !xfa && valid && (!field.has(key('TU')) || isText(existing)) &&
      description.length <= fieldDescriptionLimit &&
      placements.every((control) => control === field || tagValue(control, 'Parent') === field));
    const entry = { kind: 'field', id: id ?? 'direct-' + byField.length, index: byField.length, name: path,
      type, flags, description, editable, expectedWidgets: placements.length, placed: [], hidden: 0 };
    byField.push(entry);
    for (const control of placements) {
      if (byWidget.has(control)) {
        const other = byWidget.get(control);
        if (other) other.editable = false;
        entry.editable = false;
        byWidget.set(control, null);
        partial = true;
      } else byWidget.set(control, entry);
    }
  }
  return { byField, byWidget, partial, xfa };
}

function widgetBounds(control, crop) {
  const rectangle = tagValue(control, 'Rect');
  if (!(rectangle instanceof PDFArray) || rectangle.size() !== 4 || !crop) return null;
  const [x1, y1, x2, y2] = rectangle.asArray().map((value) => number(rectangle.context.lookup(value)));
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  const bounds = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
  const { x, y, width, height } = crop;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return Math.min(bounds[2], x + width) <= Math.max(bounds[0], x) ||
    Math.min(bounds[3], y + height) <= Math.max(bounds[1], y) ? [] : bounds;
}

function annotationTag(control, page, parentEntries) {
  const index = number(tagValue(control, 'StructParent'));
  if (!Number.isSafeInteger(index) || index < 0) return {};
  const element = control.context.lookup(parentEntries().get(index));
  if (!(tagValue(element, 'S') instanceof PDFName)) return {};
  const elementPage = tagValue(element, 'Pg');
  const bound = tagEntries(element, 'K').some((ref) => {
    const object = control.context.lookup(ref);
    const owner = tagValue(object, 'Pg') ?? elementPage;
    return tagValue(object, 'Type') === key('OBJR') && tagValue(object, 'Obj') === control && (!owner || owner === page.node);
  });
  return { element, index, bound };
}

function widgetTagContext(element, tree) {
  if (!element) return { form: false, label: false };
  const mapping = tagValue(tree, 'RoleMap');
  function role(tag) {
    const namespace = tagValue(tag, 'NS');
    const standard = !namespace || ['http://iso.org/pdf/ssn', 'http://iso.org/pdf2/ssn'].includes(text(tagValue(namespace, 'NS')));
    return standard ? resolvedTagRole(tag, mapping) : null;
  }
  const form = role(element) === key('Form');
  let ancestryKnown = true;
  let ancestor = element;
  for (let depth = 0; ancestor && ancestor !== tree; depth++) {
    if (depth === 48) return { form, label: false, ancestryKnown: false };
    const ancestorRole = role(ancestor);
    if (ancestorRole === key('Artifact')) return { artifact: true };
    if (!ancestorRole) ancestryKnown = false;
    ancestor = tagValue(ancestor, 'P');
  }
  const roles = form ? tagEntries(element, 'K').map((ref) => {
    const child = element.context.lookup(ref);
    return child instanceof PDFDict && child.has(key('S')) ? role(child) : undefined;
  }) : [];
  return { form, label: roles.includes(key('Lbl')), ancestryKnown, labelKnown: !roles.includes(null) };
}

function reviewWidget({ control, ref, tag, tree, field, index, position, place, flags, ownsPage, xfa }) {
  const context = widgetTagContext(tag.element, tree);
  const type = field?.type ?? tagValue(control, 'FT')?.decodeText?.();
  if (context.artifact || !field && !fieldTypes.has(type) && !context.form) return null;
  const contents = tagValue(control, 'Contents');
  const description = text(contents);
  const action = control.has(key('AA'));
  const missing = !description.trim() && context.form && context.ancestryKnown &&
    (action || context.labelKnown && !context.label);
  const label = context.label && tag.bound;
  const widgetHint = field ? place.widgetHint : text(tagValue(control, 'TU')).slice(0, fieldDescriptionLimit);
  return {
    kind: 'widget', id: ref instanceof PDFRef ? ref.toString() : 'direct-' + index, index, position,
    name: field?.name || text(tagValue(control, 'T')).slice(0, 480), type,
    flags: field?.flags ?? number(tagValue(control, 'Ff')) ?? 0, annotationFlags: flags,
    description: description.slice(0, fieldDescriptionLimit), sharedDescription: field?.description.slice(0, fieldDescriptionLimit),
    placements: [{ ...place, widgetHint }], missing, label, action, bound: Boolean(tag.bound), tagIndex: tag.index,
    editable: ref instanceof PDFRef && ownsPage && !xfa && (!control.has(key('Contents')) || isText(contents)) &&
      description.length <= fieldDescriptionLimit,
  };
}

function widgetReview(widgets, scope, review, include, partial) {
  const checked = widgets.filter(({ placements }) => !scope || scope.has(placements[0].page));
  const missing = checked.filter((entry) => entry.missing);
  const records = include ? widgets.filter(({ id, index }) => include(id, index)) :
    review ? [...missing, ...checked.filter((entry) => !entry.missing)].slice(0, reviewLimit) : [];
  return { count: missing.length, actionCount: missing.filter((entry) => entry.action).length,
    inScopeCount: checked.length, pages: [...new Set(missing.map(({ placements }) => placements[0].page))],
    total: widgets.length, partial, overflow: review && checked.length > reviewLimit, records, textLimit: fieldDescriptionLimit };
}

export function collectPreflightFields(pdf, pages, { scope, review = true, include, includeWidgets } = {}) {
  const { byField, byWidget, xfa, partial: fieldLimit } = formInventory(pdf);
  const scanWidgets = !include || includeWidgets;
  const widgets = [];
  const widgetEntries = new Map();
  let partial = fieldLimit || xfa;
  let widgetPartial = xfa;
  const tree = tagValue(pdf.catalog, 'StructTreeRoot');
  let parents;
  function parentEntries() {
    if (!parents) {
      try { parents = structureParentEntries(tree); }
      catch { parents = new Map(); partial = true; widgetPartial = true; }
    }
    return parents;
  }

  const seen = new Set();
  let visited = 0;
  for (let index = 0; index < pages.length && (byWidget.size || scanWidgets); index++) {
    const page = pages[index];
    const inScope = scanWidgets && (!scope || scope.has(index + 1));
    let crop;
    let position = 0;
    for (const ref of tagEntries(page.node, 'Annots')) {
      if (++visited > objectLimit) { partial = true; widgetPartial = true; break; }
      const control = pdf.context.lookup(ref);
      const field = byWidget.get(control);
      if (!field && (!scanWidgets || !widget(control))) continue;
      position++;
      if (seen.has(control)) {
        if (field) { field.editable = false; partial = true; }
        const previous = widgetEntries.get(control);
        if (previous) previous.editable = false;
        if (previous || inScope) widgetPartial = true;
        continue;
      }
      seen.add(control);
      const flags = number(tagValue(control, 'F')) ?? 0;
      if (flags & 2) { if (field) field.hidden++; continue; }
      try { crop ??= effectivePageCrop(page); } catch { crop = null; }
      const bounds = widgetBounds(control, crop);
      if (!bounds) {
        if (field) { field.editable = false; partial = true; }
        if (inScope) widgetPartial = true;
        continue;
      }
      if (bounds.length === 0) { if (field) field.hidden++; continue; }
      const owner = tagValue(control, 'P');
      const ownsPage = !owner || owner === page.node;
      if (field && !ownsPage) { field.editable = false; partial = true; }
      const tag = annotationTag(control, page, parentEntries);
      const place = { page: index + 1, bounds, description: tag.bound
        ? text(tagValue(tag.element, 'Alt')).trim().slice(0, fieldDescriptionLimit) : '',
        widgetHint: widgetOnly(control) ? text(tagValue(control, 'TU')).slice(0, fieldDescriptionLimit) : '',
        printOnly: Boolean(flags & 32), appearanceState: tagValue(control, 'AS')?.toString() ?? '' };
      if (field) field.placed.push(place);
      if (!inScope) continue;
      const record = reviewWidget({ control, ref, tag, tree, field, index: widgets.length, position, place, flags, ownsPage, xfa });
      if (record) { widgets.push(record); widgetEntries.set(control, record); }
    }
    if (visited > objectLimit) break;
  }
  if (visited > objectLimit) for (const entry of widgets) entry.editable = false;
  const records = [], missingPages = new Set();
  let count = 0, inScopeCount = 0, overflow = false, displayed = 0;
  for (const field of byField) {
    const { placed, expectedWidgets, hidden, ...entry } = field;
    const inScope = placed.filter(({ page }) => !scope || scope.has(page));
    if (inScope.length) inScopeCount++;
    const missing = !entry.description.trim() && inScope.some((placement) => !placement.description);
    if (missing) {
      count++;
      for (const placement of inScope) if (!placement.description) missingPages.add(placement.page);
    }
    const selected = include ? include(entry.id, entry.index) : review && inScope.length;
    if (!selected) continue;
    if (!include && displayed + placed.length > reviewLimit) { overflow = true; continue; }
    displayed += placed.length;
    records.push({ ...entry, description: entry.description.slice(0, fieldDescriptionLimit), placements: placed,
      missing, editable: entry.editable && placed.length > 0 && placed.length + hidden === expectedWidgets && !fieldLimit });
  }
  return { count, inScopeCount, total: byField.length, pages: [...missingPages].sort((a, b) => a - b), partial, overflow, records,
    textLimit: fieldDescriptionLimit, widgets: widgetReview(widgets, scope, review, includeWidgets, widgetPartial) };
}
