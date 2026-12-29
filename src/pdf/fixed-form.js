import {
  PDFAcroTerminal, PDFArray, PDFBool, PDFCheckBox, PDFDict, PDFDropdown, PDFHexString, PDFName, PDFNumber, PDFOptionList,
  PDFRadioGroup, PDFRef, PDFString, PDFTextField, PDFWidgetAnnotation, StandardFonts, TextAlignment,
  adjustDimsForRotation, componentsToColor, defaultDropdownAppearanceProvider, drawOptionList, layoutMultilineText,
  reduceRotation, rgb, rotateInPlace,
} from 'pdf-lib';
import { formCalculationRule, formCalculations } from './edit/form-calculations.js';
import { fieldKey } from './edit/form-values.js';
import { fixedFormCalculationConflicts } from './fixed-form-selection.js';
import { embedCjkFont } from './font.js';
import { readPdfFieldScript } from './form-action-objects.js';
import { multilineAppearanceSize } from './form-text-fit.js';
import { contentOperations } from './layer-content.js';
import { annotationAppearance, annotationFlags, annotationInventory, annotationPrintFlag, appearanceViewFlags,
  assertAnnotationOrder, isPrintOnlyAnnotation, pageFingerprint, paintAnnotation, placementForAppearance } from './annotation-appearance.js';
import { appendPageObjects } from './page-objects.js';
import { decodePdfTextString, detachPdfObjects, pdfHexString, prunePdfObjects, removePageAnnotations } from './pdf-object-graph.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const widget = name('Widget');
const off = name('Off');
const passwordField = 1 << 13;
const richTextField = 1 << 25;
const fieldAction = name('AA');
const fontCommand = /\/([^\s/()[\]<>]+)\s+([-+.\d]+)\s+Tf\b/g;

function textOf(object, utf8 = false) {
  if (object instanceof PDFName) return object.decodeText();
  if (object instanceof PDFArray) return object.asArray().map((value) => textOf(object.context.lookup(value), utf8)).join(', ');
  return decodePdfTextString(object, utf8) ?? '';
}

function fieldName(model, utf8) {
  const parts = [];
  model.ascend((node) => parts.push(decodePdfTextString(node.T(), utf8)));
  return parts.reverse().join('.');
}

function valueOf(model) {
  return model.dict.context.lookup(model.getInheritableAttribute(name('V')));
}

function listChoices(field, value, utf8) {
  const model = field.acroField;
  const { context } = model.dict;
  const attribute = (key) => context.lookup(model.getInheritableAttribute(name(key)));
  const string = (object) => decodePdfTextString(object, utf8) ?? null;
  const native = attribute('Opt');
  if (native !== undefined && !(native instanceof PDFArray)) return null;
  const options = [];
  for (const item of native?.asArray() ?? []) {
    const option = context.lookup(item);
    if (option instanceof PDFArray && option.size() !== 2) return null;
    const code = string(option instanceof PDFArray ? option.lookup(0) : option);
    const label = string(option instanceof PDFArray ? option.lookup(1) : option);
    if (code === null || label === null) return null;
    options.push({ code, label });
  }
  const values = value instanceof PDFArray ? value.asArray().map((item) => string(context.lookup(item))) :
    value === undefined ? [] : [string(value)];
  if (values.includes(null) || values.length > 1 && !field.isMultiselect()) return null;
  const indices = attribute('I');
  let selected;
  if (indices !== undefined) {
    if (!(indices instanceof PDFArray) || indices.size() !== values.length) return null;
    selected = indices.asArray().map((item) => {
      const index = context.lookup(item);
      return index instanceof PDFNumber ? index.asNumber() : NaN;
    });
    if (selected.some((index, position) => !Number.isSafeInteger(index) || !options[index] ||
        position > 0 && index <= selected[position - 1])) return null;
    const picked = selected.map((index) => options[index].code).sort();
    if ([...values].sort().some((code, position) => code !== picked[position])) return null;
  } else {
    const byCode = new Map();
    options.forEach(({ code }, index) => byCode.set(code, byCode.has(code) ? null : index));
    selected = values.map((code) => byCode.get(code));
    if (selected.some((index) => index == null) || new Set(selected).size !== selected.length) return null;
  }
  return { labels: options.map(({ label }) => label), selected };
}

function listTopIndex(model, widget, list) {
  if (!list) return null;
  const key = name('TI');
  const object = widget.lookup(key) ?? model.dict.context.lookup(model.getInheritableAttribute(key));
  const index = object === undefined ? 0 : object instanceof PDFNumber ? object.asNumber() : NaN;
  return Number.isSafeInteger(index) && index >= 0 && index < Math.max(1, list.labels.length) &&
    list.selected.every((selected) => selected >= index) ? index : null;
}

function choiceLabels(field, utf8) {
  const dropdown = field instanceof PDFDropdown;
  const options = new Map();
  for (const { value, display } of field.acroField.getOptions()) {
    const code = textOf(value, utf8);
    const label = textOf(display, utf8);
    const previous = options.get(code);
    options.set(code, dropdown && previous !== undefined && previous !== label ? null : label);
  }
  return field.acroField.getValues().map((value) => {
    const selected = textOf(value, utf8);
    const label = options.get(selected);
    return dropdown ? label ?? selected : label || selected;
  });
}

function shownValue(field, value, list, utf8) {
  if (value === off) return '';
  if (field instanceof PDFRadioGroup) {
    if (!(value instanceof PDFName)) return '';
    const model = field.acroField;
    const option = model.getExportValues()?.[model.getOnValues().indexOf(value)];
    return textOf(option ?? value, utf8);
  }
  if (field instanceof PDFDropdown) return choiceLabels(field, utf8).join(', ');
  if (field instanceof PDFOptionList) {
    if (list) return list.selected.map((index) => list.labels[index]).join(', ');
    // An existing appearance can still be kept when metadata is unusable for reconstruction.
    try { return choiceLabels(field, utf8).join(', '); }
    catch { return textOf(value, utf8); }
  }
  return textOf(value, utf8);
}

function formInventory(pdf) {
  const utf8 = pdfVersion(pdf) >= 2;
  const { tracked: widgets, pages, tags } = annotationInventory(pdf, (dict) => dict.lookup(name('Subtype')) === widget);
  const acro = pdf.catalog.lookup(name('AcroForm'));
  if (!(acro instanceof PDFDict)) return { status: 'ready', fields: [], pages, unlinked: widgets.size };
  if (acro.has(name('XFA'))) return { status: 'xfa' };
  const pendingAppearances = acro.lookup(name('NeedAppearances')) === PDFBool.True;
  const form = pdf.getForm();
  const models = form.acroForm.getAllFields().filter(([model]) => model instanceof PDFAcroTerminal);
  if (models.length > 20_000 || widgets.size > 80_000) return { status: 'too-large' };
  const wrappers = new Map(form.getFields().map((field) => [field.ref, field]));
  const calculate = acro.lookup(name('CO'));
  const known = new Set();
  const fields = models.map(([model, ref]) => {
    const field = wrappers.get(ref);
    const value = valueOf(model);
    const kind = model.FT();
    const flagsValue = model.getFlags();
    const password = kind === name('Tx') && Boolean(flagsValue & passwordField);
    const listField = field instanceof PDFOptionList;
    const list = listField ? listChoices(field, value, utf8) : null;
    const richText = field instanceof PDFTextField && Boolean(flagsValue & richTextField);
    const repairable = field instanceof PDFTextField && !richText ||
      field instanceof PDFDropdown || listField;
    const fieldWidgets = model.getWidgets().map(({ dict }) => {
      known.add(dict);
      const entry = widgets.get(dict);
      if (!entry || !(entry.ref instanceof PDFRef) || !entry.rectangle) return { reason: 'placement' };
      const flagsValue = annotationFlags(dict);
      const parent = dict.lookup(name('StructParent'));
      const tag = tags.get(dict);
      if ((parent || tags.has(dict)) && (!(parent instanceof PDFNumber) || !tag || entry.hidden)) {
        return { ...entry, reason: 'structure' };
      }
      // A permanent page object cannot preserve a widget that appears only in print.
      if (entry.hidden) return isPrintOnlyAnnotation(dict) ? { ...entry, reason: 'print-only' } : entry;
      if (flagsValue & appearanceViewFlags || entry.rectangle[2] <= entry.rectangle[0] || entry.rectangle[3] <= entry.rectangle[1]) {
        return { ...entry, reason: 'placement' };
      }
      // A pending rich text appearance can contain stale text and cannot be rebuilt from its plain value.
      if (pendingAppearances && richText) return { ...entry, reason: 'appearance' };
      const appearance = annotationAppearance(dict, value);
      const matrix = placementForAppearance(appearance, entry.rectangle);
      const repair = repairable && (pendingAppearances || !matrix);
      const top = repair && listField ? listTopIndex(model, dict, list) : undefined;
      const supported = (matrix || repair) && top !== null;
      return { ...entry, appearance, matrix, repair, parent, tag, top,
        screenOnly: !(flagsValue & annotationPrintFlag), ...(supported ? {} : { reason: 'appearance' }) };
    });
    const buttonStateMismatch = (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) && value instanceof PDFName && value !== off &&
      fieldWidgets.some((entry) => !entry.hidden) && !fieldWidgets.some((entry) => entry.appearance?.state === value || entry.hidden);
    const reason = !(ref instanceof PDFRef) || !field ? 'type' : password ? 'password' : !fieldWidgets.length ? 'placement' :
      (fieldWidgets.find((entry) => entry.reason)?.reason ?? (buttonStateMismatch ? 'appearance' : undefined));
    const qualified = fieldName(model, utf8);
    const display = password || kind === name('Sig') ? '' : shownValue(field, value, list, utf8);
    const filled = Boolean(display) || Boolean(list?.selected.length) || field instanceof PDFDropdown && model.getValues().some((item) => textOf(item, utf8));
    return { model, field, value, list, widgets: fieldWidgets, data: {
      id: String(ref), label: textOf(model.dict.lookup(name('TU')), utf8) || qualified,
      name: qualified, value: display, filled, checkbox: field instanceof PDFCheckBox,
      pages: [...new Set(fieldWidgets.map(({ number }) => number).filter(Boolean))],
      hidden: fieldWidgets.filter((entry) => entry.hidden).length, screenOnly: fieldWidgets.filter((entry) => entry.screenOnly).length,
      regenerate: fieldWidgets.some((entry) => entry.repair), reason,
      calculation: calculate instanceof PDFArray && calculate.indexOf(ref) !== undefined || model.dict.has(fieldAction),
    } };
  });
  const unlinked = [...widgets.keys()].filter((dict) => !known.has(dict)).length;
  return { status: 'ready', fields, pages, unlinked, form, acro };
}

function calculationFieldKind(field) {
  if (field instanceof PDFTextField) return 'text';
  if (field instanceof PDFDropdown) return 'combobox';
  if (field instanceof PDFOptionList) return 'listbox';
  if (field instanceof PDFRadioGroup) return 'radio';
  if (field instanceof PDFCheckBox) return 'checkbox';
}

function calculationDependencies(fields, utf8) {
  if (!fields.some(({ data }) => data.calculation)) return [];
  const refs = fields.map(({ model }) => model.ref);
  if (refs.some((ref) => !(ref instanceof PDFRef) || ref.objectNumber < 1) ||
      new Set(refs.map(({ objectNumber }) => objectNumber)).size !== refs.length) return [];

  const snapshots = fields.map(({ field, model, data }) => {
    const events = model.dict.lookup(fieldAction);
    const kind = calculationFieldKind(field);
    const actions = {};
    if (events instanceof PDFDict && events.has(name('C'))) {
      for (const [key, event] of [['calculate', 'C'], ['format', 'F'], ['keystroke', 'K']]) {
        if (!events.has(name(event))) continue;
        const script = readPdfFieldScript(events, event, utf8)?.script;
        actions[key] = { root: script ? { type: 'javascript', script } : null };
      }
    }
    return { id: data.id, name: data.name, kind, actions, ref: { kind: 'objectNumber', objectNumber: model.ref.objectNumber },
      ...(kind === 'text' && { multiline: field.isMultiline() || field.isRichFormatted() || field.isFileSelector(),
        password: field.isPassword(), comb: field.isCombed() }) };
  });
  const graph = formCalculations({ fields: snapshots });
  if (!graph) return [];

  const available = new Set(snapshots.filter(({ actions }) => !actions.calculate).map(fieldKey));
  const dependencies = [];
  for (const node of graph.ordered) {
    if (node.issue || !node.sources.every((source) => available.has(source))) continue;
    const sources = node.sources.map((source) => graph.fields.get(source));
    const exact = new Set(sources.map(({ name }) => name));
    // A parent-name operand can cover several fields. Keep this check to exact terminal field names.
    if (!formCalculationRule(node.field).sources.every((name) => exact.has(name))) continue;
    available.add(node.key);
    dependencies.push({ target: node.field.id, inputs: [...new Set(sources.map(({ id }) => id))] });
  }
  return dependencies;
}

export async function inspectFixedForm(bytes) {
  const loaded = await loadRewritablePdf(bytes);
  if (loaded.status !== 'ready') return { status: loaded.status };
  const { status, fields, unlinked } = formInventory(loaded.pdf);
  return { status, ...(fields && { fields: fields.map(({ data }) => ({ ...data, value: data.value.slice(0, 320) })), unlinked,
    calculationDependencies: calculationDependencies(fields, pdfVersion(loaded.pdf) >= 2) }) };
}

function slotFont(acro, model) {
  const appearance = model.getDefaultAppearance() || textOf(acro.lookup(name('DA')));
  const key = [...appearance.matchAll(fontCommand)].at(-1)?.[1];
  const resources = acro.lookup(name('DR'));
  const fonts = resources instanceof PDFDict && resources.lookup(name('Font'));
  const dictionary = key && fonts instanceof PDFDict && fonts.lookup(name(key));
  const family = dictionary instanceof PDFDict && textOf(dictionary.lookup(name('BaseFont')));
  return Object.values(StandardFonts).includes(family) ? family : StandardFonts.Helvetica;
}

function fitRebuiltText(model, entry, value) {
  const widget = PDFWidgetAnnotation.fromDict(entry.dict);
  const base = widget.getDefaultAppearance() || model.getDefaultAppearance() || '';
  const command = [...base.matchAll(fontCommand)].at(-1);
  const desired = Math.max(0, Number(command?.[2]) || 0);
  const { width, height } = widget.getRectangle();
  const turn = (widget.getAppearanceCharacteristics()?.getRotation() ?? 0) % 180 !== 0;
  const size = multilineAppearanceSize({ rect: { width: turn ? height : width, height: turn ? width : height },
    strokeWidth: widget.getBorderStyle()?.getWidth(), fontSize: desired }, value);
  if (size !== null) widget.setDefaultAppearance(`${base}\n/${command?.[1] ?? 'Helv'} ${size} Tf`);
}

function rebuildTextAppearance(field, font, acro) {
  const model = field.acroField;
  const key = name('Q');
  const alignment = model.dict.context.lookup(model.getInheritableAttribute(key) ?? acro.get(key));
  if (model.dict.has(key) || !(alignment instanceof PDFNumber) || ![0, 1, 2].includes(alignment.asNumber())) {
    field.defaultUpdateAppearances(font);
    return;
  }
  // PDF-lib's text provider reads quadding from the terminal field only.
  model.dict.set(key, alignment);
  try { field.defaultUpdateAppearances(font); }
  finally { model.dict.delete(key); }
}

function listStyle(model, widget, acro) {
  const inherited = model.dict.context.lookup(model.getInheritableAttribute(name('DA')));
  const source = [textOf(acro.lookup(name('DA'))), textOf(inherited), widget.getDefaultAppearance() ?? ''].join('\n');
  let fontSize = 0, color = rgb(0, 0, 0);
  for (const { value, operands } of contentOperations(source)) {
    if (value === 'Tf' && operands.length === 2 && operands[0].value.startsWith('/')) {
      const size = Number(operands[1].value || NaN);
      if (Number.isFinite(size) && size >= 0) fontSize = size;
    }
    const channels = operands.map(({ value }) => Number(value || NaN));
    if (channels.length === { g: 1, rg: 3, k: 4 }[value] &&
        channels.every((channel) => channel >= 0 && channel <= 1)) color = componentsToColor(channels);
  }
  return { fontSize, color };
}

function rebuildListAppearance(model, entry, list, font, acro) {
  const widget = PDFWidgetAnnotation.fromDict(entry.dict);
  const rect = widget.getRectangle();
  const characteristics = widget.getAppearanceCharacteristics();
  const rotation = reduceRotation(characteristics?.getRotation());
  const { width, height } = adjustDimsForRotation(rect, rotation);
  const borderWidth = widget.getBorderStyle()?.getWidth() ?? 0;
  const inset = 1 + borderWidth;
  const bounds = { x: inset, y: inset, width: width - 2 * inset, height: height - 2 * inset };
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  const style = listStyle(model, widget, acro);
  const layout = { alignment: TextAlignment.Left, font, bounds, fontSize: style.fontSize };
  const { labels, selected } = list;
  const fontSize = layout.fontSize || layoutMultilineText(labels.slice(entry.top).join('\n'), layout).fontSize;
  if (!Number.isFinite(fontSize) || fontSize <= 0) return null;
  layout.fontSize = fontSize;
  const descent = font.heightAtSize(fontSize) - font.heightAtSize(fontSize, { descender: false });
  // Match the stored option index, then project it over every line drawn for that row.
  const pending = new Set(selected);
  const textLines = [];
  const selectedLines = [];
  let lineHeight = 0;
  for (let index = entry.top; index < labels.length; index++) {
    const row = layoutMultilineText(labels[index], layout);
    lineHeight = row.lineHeight;
    const offset = textLines.length * lineHeight;
    if (row.lines.at(-1).y - offset - descent < bounds.y) break;
    if (pending.delete(index)) {
      if (row.lines.some(({ width }) => width > bounds.width)) return null;
      row.lines.forEach((_, line) => selectedLines.push(textLines.length + line));
    }
    for (const line of row.lines) textLines.push({ ...line, y: line.y - offset });
  }
  if (pending.size) return null;
  const context = entry.dict.context;
  const drawing = drawOptionList({
    x: borderWidth / 2, y: borderWidth / 2, width: width - borderWidth, height: height - borderWidth,
    borderWidth, padding: 1, color: componentsToColor(characteristics?.getBackgroundColor()),
    borderColor: componentsToColor(characteristics?.getBorderColor()), textColor: style.color,
    font: font.name, fontSize, lineHeight, textLines, selectedLines, selectedColor: rgb(153 / 255, 193 / 255, 218 / 255),
  });
  const stream = context.formXObject([...rotateInPlace({ ...rect, rotation }), ...drawing], {
    BBox: [0, 0, rect.width, rect.height], Matrix: [1, 0, 0, 1, 0, 0], Resources: { Font: { [font.name]: font.ref } },
  });
  return { stream };
}

async function repairSelectedAppearances(pdf, acro, fields, signal, base) {
  const utf8 = pdfVersion(pdf) >= 2;
  const fonts = new Map();
  const characterSets = new Map();
  let cjk;
  function supports(font, codes) {
    if (!characterSets.has(font)) characterSets.set(font, new Set(font.getCharacterSet()));
    return codes.every((code) => characterSets.get(font).has(code));
  }
  for (const entry of fields) {
    signal?.throwIfAborted();
    if (!entry.data.regenerate) continue;
    const { model, field, list, widgets } = entry;
    // Rebuilding one missing appearance must not replace its already valid siblings.
    const keep = widgets.filter(({ repair }) => !repair).map(({ dict }) => [dict, dict.get(name('AP')), dict.get(name('DA'))]);
    // PDF-lib reads the stored strings again when generating an appearance.
    // Normalize only the selected field and its repaired widgets, never a shared parent.
    if (field instanceof PDFTextField && (entry.value instanceof PDFHexString || entry.value instanceof PDFString)) {
      const value = entry.value instanceof PDFHexString ? pdfHexString(entry.value.asString()) : entry.value;
      // The appearance provider understands UTF-16 but treats a UTF-8 BOM as visible characters.
      if (utf8 && value.decodeText() !== entry.data.value) model.setValue(PDFHexString.fromText(entry.data.value));
      else if (value !== entry.value) model.setValue(value);
    }
    for (const dict of [model.dict, ...widgets.filter(({ repair }) => repair).map(({ dict }) => dict)]) {
      const appearance = dict.lookup(name('DA'));
      if (appearance instanceof PDFHexString) dict.set(name('DA'), pdfHexString(appearance.asString()));
    }
    const family = slotFont(acro, model);
    if (!fonts.has(family)) fonts.set(family, await pdf.embedFont(family));
    let font = fonts.get(family);
    const dropdown = field instanceof PDFDropdown;
    const values = list ? list.labels.join('') : dropdown ?
      choiceLabels(field, utf8)[0] ?? '' : entry.data.value;
    const needs = [...values].map((character) => character.codePointAt(0)).filter((code) => code >= 32 && code !== 127);
    if (!supports(font, needs)) {
      cjk ??= await embedCjkFont(pdf, signal, base);
      font = cjk;
      if (!supports(font, needs)) throw new Error('A field uses characters outside the available appearance font.');
    }
    if (list) {
      for (const placement of widgets.filter(({ repair }) => repair)) {
        const appearance = rebuildListAppearance(model, placement, list, font, acro);
        const matrix = placementForAppearance(appearance, placement.rectangle);
        if (!matrix) throw new Error('Only fields with a supported page appearance can be fixed.');
        Object.assign(placement, { appearance, matrix, repair: false });
      }
      continue;
    }
    if (field instanceof PDFTextField && field.isMultiline()) {
      for (const widget of widgets) if (widget.repair) fitRebuiltText(model, widget, values);
    }
    if (dropdown) {
      // Paint the visible choice without replacing the saved export value.
      field.updateAppearances(font, (choice, widget, appearanceFont) =>
        defaultDropdownAppearanceProvider({ acroField: choice.acroField, getSelected: () => [values] }, widget, appearanceFont));
    } else rebuildTextAppearance(field, font, acro);
    for (const [dict, normal, da] of keep) {
      for (const [key, value] of [[name('AP'), normal], [name('DA'), da]]) {
        if (value) dict.set(key, value);
        else dict.delete(key);
      }
    }
  }
}

function widgetPaint(context, entry, value) {
  const appearance = entry.repair ? annotationAppearance(entry.dict, value) : entry.appearance;
  const matrix = entry.repair ? placementForAppearance(appearance, entry.rectangle) : entry.matrix;
  return paintAnnotation(context, entry, appearance, matrix, 'FixedField');
}

function fieldFingerprint(fields) {
  return fields.map(({ data, model, value, widgets }) => [data.id, data.name, model.getFlags(), value?.toString(),
    widgets.map(({ ref, number }) => [ref?.tag, number])]);
}

export async function fixFormFields(bytes, ids, { signal = new AbortController().signal, base } = {}) {
  const loaded = await loadRewritablePdf(bytes);
  if (loaded.status !== 'ready') return { status: loaded.status };
  const { pdf } = loaded;
  const { context, catalog } = pdf;
  const inventory = formInventory(pdf);
  if (inventory.status !== 'ready') return { status: inventory.status };
  const selected = new Set(ids);
  const fields = inventory.fields.filter(({ data }) => selected.has(data.id));
  if (!fields.length || fields.length !== selected.size || fields.some(({ data }) => data.reason)) {
    throw new Error('Only fields with a supported page appearance can be fixed.');
  }
  const conflicts = fixedFormCalculationConflicts(calculationDependencies(inventory.fields, pdfVersion(pdf) >= 2), selected);
  if (conflicts.length) return { status: 'calculation-dependency', conflicts };
  const remaining = inventory.fields.filter(({ data }) => !selected.has(data.id));
  const expectedFields = JSON.stringify(fieldFingerprint(remaining));
  const targetWidgets = new Map(fields.flatMap(({ widgets, value }) => widgets.map((entry) => [entry.dict, { entry, value }])));
  const removed = new Set(targetWidgets.keys());
  const expectedPages = JSON.stringify(pageFingerprint(inventory, removed));
  assertAnnotationOrder(inventory.pages, removed, 'A selected field is above another annotation. Keep that field editable or include the other field so their stacking order stays intact.');

  await repairSelectedAppearances(pdf, inventory.acro, fields, signal, base);
  let painted = 0;
  for (const { page, entries } of inventory.pages) {
    signal.throwIfAborted();
    const objects = [];
    for (const { dict } of entries) {
      const target = targetWidgets.get(dict);
      if (target && !target.entry.hidden) objects.push(widgetPaint(context, target.entry, target.value));
    }
    if (objects.length) appendPageObjects(page, objects);
    painted += objects.length;
  }
  const calculation = inventory.acro.lookup(name('CO'));
  for (const { model } of fields) {
    inventory.form.acroForm.removeField(model);
    if (calculation instanceof PDFArray) {
      const index = calculation.indexOf(model.ref);
      if (index !== undefined) calculation.remove(index);
    }
    removed.add(model.dict);
  }
  removePageAnnotations(pdf, (dict) => removed.has(dict));
  detachPdfObjects(context, removed);
  if (!remaining.length && !inventory.unlinked && !inventory.form.acroForm.Fields()?.size()) catalog.delete(name('AcroForm'));
  prunePdfObjects(context);
  const output = await saveRewritablePdf(pdf);
  signal.throwIfAborted();
  const reopened = await loadRewritablePdf(output);
  const result = reopened.status === 'ready' ? formInventory(reopened.pdf) : reopened;
  if (result.status !== 'ready' || result.unlinked !== inventory.unlinked ||
    JSON.stringify(fieldFingerprint(result.fields)) !== expectedFields || JSON.stringify(pageFingerprint(result)) !== expectedPages) {
    throw new Error('The rewritten copy did not preserve the expected pages and remaining fields.');
  }
  return { status: 'ready', bytes: output, fixed: fields.length, painted, remaining: remaining.length, unlinked: inventory.unlinked };
}
