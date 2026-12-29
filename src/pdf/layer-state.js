import { PDFArray, PDFDict, PDFName } from 'pdf-lib';
import { decodePdfTextString } from './pdf-object-graph.js';
import { pdfVersion } from './rewritable-pdf.js';

const name = PDFName.of;
const ocg = name('OCG');
const ocmd = name('OCMD');

export class LayerCleanupError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LayerCleanupError';
  }
}

export function isOptionalLayer(dictionary) {
  return dictionary instanceof PDFDict && [ocg, ocmd].includes(dictionary.get(name('Type')));
}

export function optionalLayerNames(pdf) {
  const properties = pdf.catalog.lookup(name('OCProperties'));
  if (!(properties instanceof PDFDict)) return [];
  const groups = properties.lookup(name('OCGs'));
  if (!(groups instanceof PDFArray)) return [];
  const utf8 = pdfVersion(pdf) >= 2;
  return groups.asArray().map((reference) => {
    const group = pdf.context.lookup(reference);
    const label = group instanceof PDFDict && group.lookup(name('Name'));
    return decodePdfTextString(label, utf8) ?? '';
  });
}

function layersIn(owner, key, fallback = []) {
  const list = owner.lookup(key);
  if (!list) return fallback;
  if (!(list instanceof PDFArray)) throw new LayerCleanupError('The PDF has an invalid list of optional-content groups.');
  return list.asArray().map((reference) => owner.context.lookup(reference));
}

function usesViewIntents(dictionary) {
  const defined = dictionary.lookup(name('Intent'));
  const values = defined instanceof PDFArray ? defined.asArray() : [defined ?? name('View')];
  return values.length === 1 && [name('View'), name('All')].includes(values[0]);
}

export function defaultLayerVisibility(pdf) {
  const { catalog, context } = pdf;
  const properties = catalog.lookup(name('OCProperties'));
  const config = properties instanceof PDFDict && properties.lookup(name('D'));
  if (!(config instanceof PDFDict)) throw new LayerCleanupError('This PDF has no readable default layer configuration.');
  const groups = layersIn(properties, name('OCGs'));
  if (!usesViewIntents(config) || groups.some((group) => group?.get?.(name('Type')) !== ocg || !usesViewIntents(group))) {
    throw new LayerCleanupError('This PDF uses a layer intent outside the default viewing configuration.');
  }
  const base = config.lookup(name('BaseState')) ?? name('ON');
  if (![name('ON'), name('OFF')].includes(base)) throw new LayerCleanupError('The default state of the PDF layers is ambiguous.');
  const states = new Map(groups.map((group) => [group, base === name('ON')]));
  function set(group, state) {
    if (!states.has(group)) throw new LayerCleanupError('A layer configuration refers to an unlisted group.');
    states.set(group, state);
  }
  for (const group of layersIn(config, name('ON'))) set(group, true);
  for (const group of layersIn(config, name('OFF'))) set(group, false);
  for (const application of layersIn(config, name('AS'))) {
    if (!(application instanceof PDFDict)) throw new LayerCleanupError('The PDF has an invalid layer usage rule.');
    if (application.lookup(name('Event')) !== name('View')) continue;
    const categories = layersIn(application, name('Category'));
    if (categories.some((category) => category !== name('View'))) {
      throw new LayerCleanupError('The visible layers depend on viewing conditions such as zoom or language.');
    }
    for (const group of layersIn(application, name('OCGs'), groups)) {
      const usage = group?.lookup?.(name('Usage'));
      const view = usage?.lookup?.(name('View'));
      const state = view?.lookup?.(name('ViewState'));
      if (state === name('ON') || state === name('OFF')) set(group, state === name('ON'));
    }
  }

  function expression(value, depth = 0) {
    const entry = context.lookup(value);
    if (states.has(entry)) return states.get(entry);
    if (!(entry instanceof PDFArray) || depth > 32) throw new LayerCleanupError('A layer visibility expression could not be read.');
    const [operator, ...parts] = entry.asArray();
    if (operator === name('Not') && parts.length === 1) return !expression(parts[0], depth + 1);
    if (parts.length && [name('And'), name('Or')].includes(operator)) {
      const values = parts.map((part) => expression(part, depth + 1));
      return operator === name('And') ? values.every(Boolean) : values.some(Boolean);
    }
    throw new LayerCleanupError('A layer visibility expression contains an unsupported operator.');
  }

  return (reference) => {
    const group = context.lookup(reference);
    if (states.has(group)) return states.get(group);
    if (!(group instanceof PDFDict) || group.get(name('Type')) !== ocmd) {
      throw new LayerCleanupError('A content item points to an unlisted optional layer.');
    }
    if (group.has(name('VE'))) return expression(group.get(name('VE')));
    const member = group.lookup(name('OCGs'));
    if (!member) return true;
    const values = member instanceof PDFArray ? member.asArray().map((item) => expression(item)) : [expression(member)];
    switch (group.get(name('P')) ?? name('AnyOn')) {
      case name('AnyOn'): return values.some(Boolean);
      case name('AllOn'): return values.every(Boolean);
      case name('AnyOff'): return values.some((value) => !value);
      case name('AllOff'): return values.every((value) => !value);
      default: throw new LayerCleanupError('The PDF uses an unrecognized layer membership policy.');
    }
  };
}
