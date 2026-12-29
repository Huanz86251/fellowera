import { PDFArray, PDFBool, PDFDict, PDFName, PDFRef } from 'pdf-lib';
import { decodePdfTextString, walkPdfObjects } from './pdf-object-graph.js';
import { pdfVersion } from './rewritable-pdf.js';
import { tagValue } from './tagged-page-objects.js';

const key = PDFName.of;
const formActions = new Set(['Hide', 'ImportData', 'JavaScript', 'ResetForm', 'SubmitForm'].map(key));
const advancedFormKeys = ['A', 'AA', 'StructParent', 'StructParents', 'RV', 'Lock', 'SV'].map(key);
const simpleFormDictionary = (object) => object instanceof PDFDict && !advancedFormKeys.some((name) => object.has(name));
const generationZeroRef = (ref) => ref instanceof PDFRef && ref.generationNumber === 0;

function simpleFieldName(field, utf8) {
  const name = decodePdfTextString(tagValue(field, 'T'), utf8);
  return name && !name.includes('.') ? name : null;
}

function readParentField(context, ref, cache, utf8) {
  if (cache.has(ref)) return cache.get(ref);
  cache.set(ref, null);
  if (!generationZeroRef(ref)) return null;
  const dict = context.lookup(ref);
  if (!simpleFormDictionary(dict) || dict.has(key('Subtype'))) return null;
  // Native deletion can leave an empty ancestor. Do not admit inherited values that would remain there.
  if (dict.has(key('V')) || dict.has(key('DV'))) return null;
  const kids = dict.get(key('Kids'));
  if (!(kids instanceof PDFArray) || !kids.size()) return null;
  const children = new Set();
  const names = new Set();
  for (const childRef of kids.asArray()) {
    if (!generationZeroRef(childRef) || children.has(childRef)) return null;
    const child = context.lookup(childRef);
    const partial = simpleFieldName(child, utf8);
    const subtype = tagValue(child, 'Subtype');
    if (!simpleFormDictionary(child) || child.get(key('Parent')) !== ref || !partial || names.has(partial) ||
        (subtype !== undefined && subtype !== key('Widget'))) return null;
    children.add(childRef);
    names.add(partial);
  }
  const parent = { dict, children };
  cache.set(ref, parent);
  return parent;
}

function verifiedFieldPath(context, fieldRef, field, candidate, { roots, parents, utf8 }) {
  if (!field.has(key('Parent'))) {
    return roots.get(fieldRef.objectNumber) === fieldRef && tagValue(field, 'FT') === key('Tx') &&
      decodePdfTextString(tagValue(field, 'T'), utf8) === candidate.name ? [] : null;
  }
  const names = [];
  const incoming = [];
  const seen = new Set([fieldRef]);
  let ref = fieldRef, dict = field, type = tagValue(field, 'FT');
  while (true) {
    const partial = simpleFieldName(dict, utf8);
    if (!partial) return null;
    names.push(partial);
    if (!dict.has(key('Parent'))) break;
    const parentRef = dict.get(key('Parent'));
    if (seen.has(parentRef)) return null;
    const parent = readParentField(context, parentRef, parents, utf8);
    if (!parent?.children.has(ref)) return null;
    // Each parent is owned once from above and once by each child's backlink.
    incoming.push([parentRef, 1 + parent.children.size]);
    seen.add(parentRef);
    ref = parentRef;
    dict = parent.dict;
    type ??= tagValue(dict, 'FT');
  }
  return roots.get(ref.objectNumber) === ref && type === key('Tx') &&
    names.reverse().join('.') === candidate.name ? incoming : null;
}

function validIndirectAnnotations(context, ref, entries) {
  return generationZeroRef(ref) && new Set(entries).size === entries.length && entries.every((entry) =>
    entry instanceof PDFRef && tagValue(context.lookup(entry), 'Subtype') instanceof PDFName);
}

function widgetOwners(pdf, wanted) {
  const owners = new Map();
  for (const { ref: owner, node } of pdf.getPages()) {
    const annotations = node.lookup(key('Annots'));
    if (!(annotations instanceof PDFArray)) continue;
    const entries = annotations.asArray();
    const widgets = entries.filter((ref) => wanted.has(ref?.objectNumber));
    if (!widgets.length) continue;
    const raw = node.get(key('Annots'));
    const arrayRef = raw instanceof PDFRef ? raw : null;
    const valid = generationZeroRef(owner) && (raw === annotations || validIndirectAnnotations(pdf.context, arrayRef, entries));
    const placement = valid ? { page: owner, arrayRef } : null;
    for (const ref of widgets) owners.set(ref, owners.has(ref) ? null : placement);
  }
  return owners;
}

function verifiedFormReferences(pdf, fieldRef, candidate, owners, tree) {
  if (!generationZeroRef(fieldRef)) return;
  const field = pdf.context.lookup(fieldRef);
  if (!simpleFormDictionary(field)) return;
  const ancestors = verifiedFieldPath(pdf.context, fieldRef, field, candidate, tree);
  if (!ancestors) return;
  const merged = tagValue(field, 'Subtype') === key('Widget');
  if (merged ? field.has(key('Kids')) : field.has(key('Subtype'))) return;
  const children = field.get(key('Kids'));
  const refs = merged ? [fieldRef] : children instanceof PDFArray ? children.asArray() : [];
  if (refs.length !== candidate.widgets.length || new Set(refs).size !== refs.length) return;
  const arrays = new Set();
  for (const [index, ref] of refs.entries()) {
    const { objectNumber, page } = candidate.widgets[index];
    const widget = pdf.context.lookup(ref);
    const owner = owners.get(ref);
    if (!generationZeroRef(ref) || ref.objectNumber !== objectNumber || owner?.page.objectNumber !== page.objectNumber) return;
    if (!simpleFormDictionary(widget) || tagValue(widget, 'Subtype') !== key('Widget') ||
        widget.has(key('P')) && widget.get(key('P')) !== owner.page) return;
    if (!merged && (widget.get(key('Parent')) !== fieldRef || widget.has(key('Kids')) || widget.has(key('FT')) || widget.has(key('T')))) return;
    if (owner.arrayRef) arrays.add(owner.arrayRef);
  }
  // The field tree and page array own each widget. Only the page may own its indirect array.
  const incoming = merged ? [[fieldRef, 2]] : [[fieldRef, 1 + refs.length], ...refs.map((ref) => [ref, 2])];
  for (const ref of arrays) incoming.push([ref, 1]);
  return [...incoming, ...ancestors];
}

export function inspectPageFormRemovals(pdf, candidates) {
  if (!candidates.length || pdf.catalog.has(key('StructTreeRoot'))) return [];
  const acroForm = tagValue(pdf.catalog, 'AcroForm');
  const fields = acroForm instanceof PDFDict ? acroForm.get(key('Fields')) : null;
  const appearances = tagValue(acroForm, 'NeedAppearances');
  if (!(fields instanceof PDFArray) || acroForm.has(key('XFA')) || acroForm.has(key('CO')) || acroForm.has(key('SigFlags')) ||
      appearances !== undefined && appearances !== PDFBool.False) return [];
  const topLevel = new Map();
  for (const ref of fields.asArray()) if (ref instanceof PDFRef) {
    topLevel.set(ref.objectNumber, topLevel.has(ref.objectNumber) ? null : ref);
  }
  const owners = widgetOwners(pdf, new Set(candidates.flatMap(({ widgets }) => widgets.map(({ objectNumber }) => objectNumber))));
  const tree = { roots: topLevel, parents: new Map(), utf8: pdfVersion(pdf) >= 2 };
  const checked = candidates.flatMap((candidate) => {
    const id = candidate.field.objectNumber;
    if (!Number.isSafeInteger(id) || id <= 0) return [];
    const refs = verifiedFormReferences(pdf, PDFRef.of(id, 0), candidate, owners, tree);
    return refs ? [{ id, refs }] : [];
  });
  if (!checked.length) return [];
  let advancedAction = false;
  const incoming = new Map(checked.flatMap(({ refs }) => refs.map(([ref]) => [ref, 0])));
  function countReference(ref) {
    if (incoming.has(ref)) incoming.set(ref, incoming.get(ref) + 1);
  }
  Object.values(pdf.context.trailerInfo).forEach(countReference);
  walkPdfObjects(pdf.context, (object) => {
    // An indirect object can itself contain a reference to the array.
    if (object instanceof PDFRef) countReference(pdf.context.lookup(object));
    if (formActions.has(tagValue(object, 'S'))) advancedAction = true;
    const items = object instanceof PDFDict ? object.values() : object instanceof PDFArray ? object.asArray() : [];
    items.forEach(countReference);
  });
  if (advancedAction) return [];
  return checked.filter(({ refs }) => refs.every(([ref, count]) => incoming.get(ref) === count)).map(({ id }) => id);
}
