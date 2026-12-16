import { AcroButtonFlags, AcroChoiceFlags, AcroTextFlags, PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef } from 'pdf-lib';
import { formCalculationScript, readFormCalculationScript } from './form-actions.js';
import { readPdfFieldScript } from './form-action-objects.js';
import { decodePdfTextString } from './pdf-object-graph.js';
import { pdfVersion } from './rewritable-pdf.js';
import { annotationEntries, matchPageAnnotations, tagValue } from './tagged-page-objects.js';

const name = PDFName.of;
const widget = name('Widget');
const fieldTypes = new Set(['Btn', 'Ch', 'Tx'].map(name));
const resetKeys = new Set(['Type', 'S', 'Fields', 'Flags'].map(name));
const number = (value) => value instanceof PDFNumber ? value.asNumber() : undefined;
const conflict = () => new Error('The copied form reset targets could not be verified.');
const calculationConflict = () => new DOMException('The copied form calculation inputs could not be verified.', 'CopiedFormCalculationError');

function namedReset(dict, utf8) {
  if (tagValue(dict, 'Subtype') !== widget || dict.has(name('A')) && dict.has(name('AA'))) return;
  const events = tagValue(dict, 'AA');
  if (dict.has(name('AA')) && (!(events instanceof PDFDict) || events.keys().length !== 1 || !events.has(name('U')))) return;
  const action = events ? tagValue(events, 'U') : tagValue(dict, 'A');
  if (tagValue(action, 'S') !== name('ResetForm') || action.keys().some((key) => !resetKeys.has(key)) ||
      action.has(name('Type')) && tagValue(action, 'Type') !== name('Action') ||
      action.has(name('Flags')) && number(tagValue(action, 'Flags')) !== 0) return;
  const fields = tagValue(action, 'Fields');
  if (!(fields instanceof PDFArray) || !fields.size()) return;
  const names = fields.asArray().map((ref) => decodePdfTextString(dict.context.lookup(ref), utf8));
  if (!names.some(Boolean)) return;
  return { action, events, fields, names };
}

export function hasPageNamedReset(source, numbers) {
  const pages = source.getPages();
  const utf8 = pdfVersion(source) >= 2;
  return numbers.some((number) => annotationEntries(pages[number - 1]).some(({ dict }) => namedReset(dict, utf8)));
}

function addUnique(index, key, value) {
  index.set(key, index.has(key) ? null : value);
}

function formFields(pdf, utf8) {
  const acroForm = tagValue(pdf.catalog, 'AcroForm'), fields = tagValue(acroForm, 'Fields');
  if (!(fields instanceof PDFArray) || acroForm.has(name('XFA'))) return;
  const byName = new Map(), byWidget = new Map(), roots = new Set(fields.asArray());
  for (const ref of fields.asArray()) {
    const dict = pdf.context.lookup(ref);
    const rawName = tagValue(dict, 'T'), fieldName = decodePdfTextString(rawName, utf8);
    if (!fieldName) continue;
    const type = tagValue(dict, 'FT'), flags = number(tagValue(dict, 'Ff')) ?? 0;
    const merged = tagValue(dict, 'Subtype') === widget;
    const kids = tagValue(dict, 'Kids');
    const widgets = merged && !dict.has(name('Kids')) ? [ref] : !dict.has(name('Subtype')) && kids instanceof PDFArray ? kids.asArray() : [];
    const valid = ref instanceof PDFRef && !dict.has(name('Parent')) && fieldTypes.has(type) &&
      widgets.length && new Set(widgets).size === widgets.length && widgets.every((child) => {
        const placement = pdf.context.lookup(child);
        return child instanceof PDFRef && tagValue(placement, 'Subtype') === widget && (merged ||
          placement.get(name('Parent')) === ref && !placement.has(name('FT')) && !placement.has(name('T')) && !placement.has(name('Kids')));
      });
    const field = valid ? { ref, fieldName, rawName, type, flags, widgets } : null;
    addUnique(byName, fieldName, field);
    if (field) for (const placement of widgets) addUnique(byWidget, placement, field);
  }
  return { byName, byWidget, roots };
}

function widgetPages(pages, candidates) {
  const owners = new Map();
  for (const { ref: page, node } of pages) {
    for (const ref of node.Annots()?.asArray() ?? []) {
      if (!candidates.has(ref)) continue;
      const owner = node.context.lookup(ref).get(name('P'));
      addUnique(owners, ref, !owner || owner === page ? page : null);
    }
  }
  return owners;
}

function pushButton(field) {
  return field?.type === name('Btn') && (field.flags & AcroButtonFlags.PushButton) !== 0;
}

function formFieldCopies(originals, pages, pairs, originalFields, copiedFields, { acrossDocuments, widgetFloatRect }) {
  const staged = new Map();
  for (const [original, copy] of pairs) {
    const matches = matchPageAnnotations(original, copy, { widgetFloatRect });
    for (const { ref, dict } of annotationEntries(original)) {
      if (tagValue(dict, 'Subtype') !== widget) continue;
      addUnique(staged, ref, { from: original.ref, to: copy.ref, match: matches.get(dict) });
    }
  }
  const originalOwners = widgetPages(originals, originalFields.byWidget);
  const copiedOwners = widgetPages(pages, copiedFields.byWidget);
  const verified = new Map();
  function resolve(field) {
    if (acrossDocuments && field.widgets.some((ref) => !originalOwners.get(ref))) return;
    const placements = field.widgets.filter((ref) => staged.has(ref));
    if (!placements.length) return null;
    const refs = [];
    for (const ref of placements) {
      const placement = staged.get(ref);
      if (!placement?.match || originalOwners.get(ref) !== placement.from ||
          copiedOwners.get(placement.match.ref) !== placement.to || originalFields.byWidget.get(ref) !== field) return;
      refs.push(placement.match.ref);
    }
    const copy = copiedFields.byWidget.get(refs[0]);
    if (!copy || copiedFields.byName.get(copy.fieldName) !== copy || copy.type !== field.type || copy.flags !== field.flags ||
        !acrossDocuments && (originalFields.roots.has(copy.ref) || copiedFields.byName.get(field.fieldName)?.ref !== field.ref) ||
        copy.widgets.length !== refs.length || new Set(refs).size !== refs.length ||
        refs.some((ref) => copiedFields.byWidget.get(ref) !== copy)) return;
    return copy;
  }
  return { placements: staged, field(field) {
    if (!verified.has(field)) verified.set(field, resolve(field));
    return verified.get(field);
  } };
}

export function repairCopiedResetForms(source, output, mapping, { acrossDocuments = false } = {}) {
  const originals = source.getPages(), pages = output.getPages();
  const originalUtf8 = pdfVersion(source) >= 2, copiedUtf8 = pdfVersion(output) >= 2;
  const pairs = mapping.map(({ from, to }) => [originals[from - 1], pages[to]]);
  const buttons = pairs.flatMap(([original]) => annotationEntries(original).flatMap(({ ref, dict }) => {
    const reset = namedReset(dict, originalUtf8);
    return reset ? [{ ref, reset }] : [];
  }));
  if (!buttons.length) return;
  const originalFields = formFields(source, originalUtf8), copiedFields = formFields(output, copiedUtf8);
  if (!originalFields || !copiedFields) {
    if (acrossDocuments) throw conflict();
    return;
  }
  const bindings = formFieldCopies(originals, pages, pairs, originalFields, copiedFields, { acrossDocuments });
  function copiedField(field) {
    const copy = bindings.field(field);
    if (copy === undefined) throw conflict();
    return copy;
  }
  const repairs = [];
  for (const { ref, reset } of buttons) {
    const button = originalFields.byWidget.get(ref);
    if (!pushButton(button) || originalFields.byName.get(button.fieldName) !== button) {
      if (acrossDocuments) throw conflict();
      continue;
    }
    const targets = reset.names.map((value) => value && !value.includes('.') ? originalFields.byName.get(value) : null);
    const copies = targets.map((field) => field && !pushButton(field) ? copiedField(field) : null);
    if (!acrossDocuments && copies.every((field) => !field)) continue;
    if (targets.some((field) => !field || pushButton(field)) || new Set(reset.names).size !== targets.length) throw conflict();
    if (!acrossDocuments &&
        targets.some((field, index) => !copies[index] && copiedFields.byName.get(field.fieldName)?.ref !== field.ref)) throw conflict();
    const copy = copiedField(button), match = bindings.placements.get(ref)?.match;
    const current = match && namedReset(match.object, copiedUtf8);
    if (!pushButton(copy) || !current || Boolean(current.events) !== Boolean(reset.events) ||
        current.names.length !== targets.length ||
        current.names.some((value, index) => value !== targets[index].fieldName && value !== copies[index]?.fieldName)) throw conflict();
    const values = acrossDocuments ? copies.filter(Boolean).map(({ ref }) => ref) :
      copies.map((field, index) => field?.rawName ?? current.fields.lookup(index));
    repairs.push({ dict: match.object, current, values });
  }
  for (const { dict, current, values } of repairs) {
    // An empty ResetForm array can reset the whole assembled form in other viewers.
    if (!values.length) {
      dict.delete(name(current.events ? 'AA' : 'A'));
      continue;
    }
    const action = current.action.clone(output.context);
    action.set(name('Fields'), output.context.obj(values));
    if (current.events) {
      const events = current.events.clone(output.context);
      events.set(name('U'), action);
      dict.set(name('AA'), events);
    } else dict.set(name('A'), action);
  }
}

function calculationAction(pdf, field, utf8) {
  const dict = pdf.context.lookup(field.ref);
  const events = tagValue(dict, 'AA');
  const script = readPdfFieldScript(events, 'C', utf8);
  return script && { dict, events, ...script };
}

const calculatedField = (field) => field.type === name('Tx') && !(field.flags &
  (AcroTextFlags.Multiline | AcroTextFlags.Password | AcroTextFlags.RichText | AcroTextFlags.FileSelect)) ||
  field.type === name('Ch') && (field.flags & AcroChoiceFlags.Combo) !== 0;

function fieldCalculation(pdf, fields, field, utf8) {
  if (!field || !calculatedField(field) || field.fieldName.includes('.') || fields.byName.get(field.fieldName) !== field) return;
  const previous = calculationAction(pdf, field, utf8);
  const rule = readFormCalculationScript(previous?.script);
  if (!rule) return;
  const inputs = rule.sources.map((fieldName) => fields.byName.get(fieldName));
  if (rule.sources.some((fieldName, index) => {
    const input = inputs[index];
    return fieldName.includes('.') || (input ? pushButton(input) ||
      input.type === name('Tx') && (input.flags & AcroTextFlags.Password) : fields.byName.has(fieldName));
  })) return;
  return { previous, rule, inputs };
}

export function hasPageFormCalculation(source, numbers) {
  const utf8 = pdfVersion(source) >= 2;
  const fields = formFields(source, utf8);
  if (!fields) return false;
  const pages = source.getPages();
  const checked = new Set();
  return numbers.some((number) => annotationEntries(pages[number - 1]).some(({ ref }) => {
    const field = fields.byWidget.get(ref);
    if (!field || checked.has(field)) return false;
    checked.add(field);
    return Boolean(fieldCalculation(source, fields, field, utf8));
  }));
}

export function repairCopiedFormCalculations(source, output, mapping, { acrossDocuments = false } = {}) {
  const originalUtf8 = pdfVersion(source) >= 2, copiedUtf8 = pdfVersion(output) >= 2;
  const originalFields = formFields(source, originalUtf8), copiedFields = formFields(output, copiedUtf8);
  if (!originalFields || !copiedFields) {
    if (acrossDocuments) throw calculationConflict();
    return;
  }
  const originals = source.getPages(), pages = output.getPages();
  const pairs = mapping.map(({ from, to }) => [originals[from - 1], pages[to]]);
  const bindings = formFieldCopies(originals, pages, pairs, originalFields, copiedFields,
    { acrossDocuments, widgetFloatRect: acrossDocuments });
  const repairs = [];
  for (const field of originalFields.byName.values()) {
    if (!field?.widgets.some((ref) => bindings.placements.has(ref))) continue;
    const calculation = fieldCalculation(source, originalFields, field, originalUtf8);
    if (!calculation) continue;
    const { previous, rule, inputs } = calculation;
    const copy = bindings.field(field);
    // The field action owns its operands. The native calculation order remains separate.
    const current = copy && !copy.fieldName.includes('.') && calculationAction(output, copy, copiedUtf8);
    if (current?.script !== previous.script) {
      if (acrossDocuments) throw calculationConflict();
      continue;
    }
    const sources = rule.sources.map((fieldName, index) => {
      const input = inputs[index];
      if (!input) return acrossDocuments && !copiedFields.byName.has(fieldName) ? fieldName : undefined;
      const counterpart = bindings.field(input);
      if (counterpart === undefined || counterpart?.fieldName.includes('.')) return;
      if (counterpart) return counterpart.fieldName;
      // An unselected donor operand must never resolve to a different document's field.
      if (acrossDocuments ? !copiedFields.byName.has(fieldName) : copiedFields.byName.get(fieldName)?.ref === input.ref) return fieldName;
    });
    if (sources.some((value) => !value)) {
      if (acrossDocuments) throw calculationConflict();
      continue;
    }
    if (sources.every((value, index) => value === rule.sources[index])) continue;
    const script = formCalculationScript(rule.operation, sources, previous.script);
    if (script && script.length <= 65_536) repairs.push({ current, script });
    else if (acrossDocuments) throw calculationConflict();
  }

  for (const { current, script } of repairs) {
    const action = current.action.clone(output.context), events = current.events.clone(output.context);
    action.set(name('JS'), PDFHexString.fromText(script));
    events.set(name('C'), action);
    current.dict.set(name('AA'), events);
  }
}
