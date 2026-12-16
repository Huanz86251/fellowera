import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import { validOpeningTarget } from './bookmarks.js';
import { outlineObjects, simpleLocalDestination } from './page-extract-outline.js';
import { pdfHexString, walkPdfObjects, writePdfTree } from './pdf-object-graph.js';

const name = PDFName.of;
const limit = 120_000;
const namesKey = name('Names'), destsKey = name('Dests'), destKey = name('Dest'), actionKey = name('A');
const openKey = name('OpenAction'), kidsKey = name('Kids'), limitsKey = name('Limits');
const treeKeys = new Set([namesKey, kidsKey, limitsKey]);
const ascii = /^[ -~]+$/u;
const isString = (value) => value instanceof PDFString || value instanceof PDFHexString;

function operand(value) {
  if (!(value instanceof PDFName) && !isString(value)) return;
  const raw = value instanceof PDFHexString ? pdfHexString(value.asString()) : value;
  const bytes = raw.asBytes();
  let key = '';
  for (const byte of bytes) key += String.fromCharCode(byte);
  return { kind: value instanceof PDFName ? 'legacy' : 'modern', key, bytes };
}

function encodedAlias({ key, bytes }) {
  const encoding = key.startsWith('\xFE\xFF') ? 'utf-16be' : key.startsWith('\xFF\xFE') ? 'utf-16le' :
    key.startsWith('\xEF\xBB\xBF') ? 'utf-8' : undefined;
  if (!encoding) return;
  try { return new TextDecoder(encoding, { fatal: true }).decode(encoding === 'utf-8' ? bytes : bytes.subarray(0, bytes.length & ~1)); }
  catch { return undefined; }
}

function modernEntries(root, context) {
  const entries = [], seen = new Set();
  function read(node, top, depth) {
    if (!(node instanceof PDFDict) || depth > 64 || seen.size >= limit || seen.has(node) ||
        node.keys().some((key) => !treeKeys.has(key))) return false;
    seen.add(node);
    const first = entries.length;
    if (node.has(kidsKey)) {
      const kids = node.lookup(kidsKey);
      if (node.has(namesKey) || !(kids instanceof PDFArray) || !kids.size() ||
          !kids.asArray().every((ref) => read(context.lookup(ref), false, depth + 1))) return false;
    } else {
      const pairs = node.lookup(namesKey);
      if (!(pairs instanceof PDFArray) || pairs.size() % 2 || entries.length + pairs.size() / 2 > limit) return false;
      for (let index = 0; index < pairs.size(); index += 2) {
        const raw = pairs.get(index);
        const item = isString(raw) && operand(raw);
        if (!item?.key.length || entries.length && entries.at(-1).key >= item.key) return false;
        entries.push({ ...item, raw, value: pairs.get(index + 1) });
      }
    }
    if (top && !node.has(limitsKey)) return true;
    const limits = node.lookup(limitsKey);
    return first < entries.length && limits instanceof PDFArray && limits.size() === 2 &&
      isString(limits.lookup(0)) && operand(limits.lookup(0)).key === entries[first].key &&
      isString(limits.lookup(1)) && operand(limits.lookup(1)).key === entries.at(-1).key;
  }
  return read(root, true, 0) ? entries : null;
}

function targetsDeleted(value, context, deleted) {
  const definition = context.lookup(value);
  const array = definition instanceof PDFDict && definition.keys().length === 1 ?
    definition.lookup(name('D')) : definition;
  if (!(array instanceof PDFArray) || !deleted.has(array.get(0))) return false;
  const view = array.lookup(1);
  return view instanceof PDFName && validOpeningTarget({ page: 1, type: view.decodeText(),
    values: array.asArray().slice(2).map((entry) => {
      const number = context.lookup(entry);
      return number === PDFNull ? null : number instanceof PDFNumber ? number.asNumber() : undefined;
    }),
  });
}

export function removeDeletedOpeningDestination(pdf, deletedRefs) {
  const { catalog, context } = pdf;
  const opening = catalog.lookup(openKey);
  const destination = opening instanceof PDFDict ? simpleLocalDestination(context.obj({ A: opening })) : opening;
  if (!(destination instanceof PDFArray) || !targetsDeleted(destination, context, deletedRefs)) return false;
  catalog.delete(openKey);
  return true;
}

function planNamedCleanup(pdf, deleted) {
  const { catalog, context } = pdf;
  const legacy = catalog.lookup(destsKey), names = catalog.lookup(namesKey);
  if (catalog.has(destsKey) && !(legacy instanceof PDFDict) || catalog.has(namesKey) && !(names instanceof PDFDict) ||
      legacy?.keys().length > limit) return;
  const modern = names?.has(destsKey) ? modernEntries(names.lookup(destsKey), context) : [];
  if (!modern) return;
  const definitions = [...(legacy?.entries().map(([raw, value]) => ({ ...operand(raw), raw, value })) ?? []), ...modern];
  const candidates = { legacy: new Map(), modern: new Map() }, spellings = new Map();
  for (const entry of definitions) {
    if (!ascii.test(entry.key) || !targetsDeleted(entry.value, context, deleted)) continue;
    candidates[entry.kind].set(entry.key, entry);
    const matches = spellings.get(entry.key) ?? [];
    matches.push(entry);
    spellings.set(entry.key, matches);
  }
  if (!spellings.size) return;
  const blocked = new Set(), owners = new Map();
  const blockAlias = (item) => {
    for (const entry of spellings.get(encodedAlias(item)) ?? []) blocked.add(entry);
  };
  for (const definition of definitions) blockAlias(definition);
  function stage(owner, slot, value) {
    const item = operand(value);
    const entry = item && candidates[item.kind].get(item.key);
    if (entry) owners.set(owner, { slot, entry });
  }
  const root = catalog.get(name('Outlines'));
  const parents = new Map();
  for (const { node, ref, id, parentId } of outlineObjects(pdf)) {
    parents.set(id, ref);
    if (!(ref instanceof PDFRef) || node.get(name('Parent')) !== (parentId === null ? root : parents.get(parentId)) ||
        node.has(name('SE'))) continue;
    stage(node, node.has(actionKey) ? actionKey : destKey, simpleLocalDestination(node));
  }
  const placements = new Map();
  for (const page of pdf.getPages()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const annotation = context.lookup(ref);
      if (!(annotation instanceof PDFDict) || annotation.lookup(name('Subtype')) !== name('Link')) continue;
      const flags = annotation.lookup(name('F'));
      const bits = flags instanceof PDFNumber ? flags.asNumber() : flags ? NaN : 0;
      const eligible = ref instanceof PDFRef && !annotation.has(name('SE')) &&
        Number.isSafeInteger(bits) && bits >= 0 && !(bits & (64 | 128 | 512)) &&
        (!annotation.has(name('P')) || annotation.get(name('P')) === page.ref);
      placements.set(annotation, !placements.has(annotation) && eligible);
    }
  }
  for (const [annotation, eligible] of placements) {
    if (eligible) stage(annotation, annotation.has(actionKey) ? actionKey : destKey, simpleLocalDestination(annotation));
  }
  if (catalog.has(openKey)) {
    const opening = context.obj({ A: catalog.get(openKey) });
    stage(catalog, openKey, simpleLocalDestination(opening));
  }

  function protect(raw, owner, slot) {
    const item = operand(raw);
    if (!item) return;
    blockAlias(item);
    const entry = candidates[item.kind].get(item.key);
    const staged = owners.get(owner);
    if (entry && !(staged?.entry === entry && staged.slot === slot)) blocked.add(entry);
  }
  function checkAction(value, owner, slot) {
    const action = context.lookup(value);
    if (action instanceof PDFDict && action.lookup(name('S')) === name('GoTo')) {
      protect(action.lookup(name('D')), owner, slot);
    }
  }
  let count = 0;
  walkPdfObjects(context, (object) => {
    if (++count > limit) throw new Error('The PDF navigation graph is too large to verify.');
    if (object instanceof PDFDict) {
      if (object.lookup(name('S')) === name('JavaScript')) throw new Error('The PDF uses executable navigation.');
      protect(object.lookup(destKey), object, destKey);
      protect(object.lookup(openKey), object, openKey);
      for (const [slot, value] of object.entries()) checkAction(value, object, slot);
    } else if (object instanceof PDFArray) {
      for (const value of object.asArray()) checkAction(value);
    }
  });
  const removals = new Set(definitions.filter((entry) => candidates[entry.kind].get(entry.key) === entry && !blocked.has(entry)));
  if (!removals.size) return;
  return { legacy, names, modern, owners, removals };
}

export function removeDeletedNamedDestinations(pdf, deletedRefs) {
  if (!deletedRefs.size || pdf.isEncrypted || pdf.getPages().some(({ ref }) => deletedRefs.has(ref))) return false;
  let plan;
  try { plan = planNamedCleanup(pdf, deletedRefs); } catch { return false; }
  if (!plan) return false;
  const { catalog, context } = pdf;
  const { legacy, names, modern, owners, removals } = plan;
  const retiredLegacy = [...removals].filter(({ kind }) => kind === 'legacy');
  const legacyCopy = retiredLegacy.length ? legacy.clone(context) : null;
  for (const { raw } of retiredLegacy) legacyCopy.delete(raw);
  const survivingModern = modern.filter((entry) => !removals.has(entry));
  const namesCopy = survivingModern.length !== modern.length ? names.clone(context) : null;
  if (namesCopy) {
    if (survivingModern.length) namesCopy.set(destsKey, writePdfTree(context, 'Names', survivingModern.map(({ raw, value }) => [raw, value])));
    else namesCopy.delete(destsKey);
  }
  for (const [owner, { slot, entry }] of owners) if (removals.has(entry)) owner.delete(slot);
  if (legacyCopy) {
    if (legacyCopy.keys().length) catalog.set(destsKey, legacyCopy);
    else catalog.delete(destsKey);
  }
  if (namesCopy) {
    if (namesCopy.keys().length) catalog.set(namesKey, namesCopy);
    else catalog.delete(namesKey);
  }
  return true;
}
