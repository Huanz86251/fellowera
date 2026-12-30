import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { contentText, pageContentStreams } from './content-stream.js';
import { decodePdfTextString, pdfTreePairs, writePdfTree } from './pdf-object-graph.js';

const name = PDFName.of;

export const tagDictionary = (object) => object instanceof PDFRawStream ? object.dict : object instanceof PDFDict ? object : undefined;
export const tagValue = (dict, key) => dict instanceof PDFDict ? dict.lookup(name(key)) : undefined;
// Native copies can replace a line-wrapped hex string with its literal equivalent.
export function tagText(dict, key) {
  const value = tagValue(dict, key);
  return value instanceof PDFName ? value.decodeText() : decodePdfTextString(value);
}
export const tagList = (value) => value instanceof PDFArray ? value.asArray() : value == null ? [] : [value];
export function tagEntries(dict, key) {
  const resolved = tagValue(dict, key);
  return resolved instanceof PDFArray ? resolved.asArray() : resolved == null ? [] : [dict.get(name(key))];
}

export function structureParentEntries(root, limit = 120_000) {
  const result = new Map();
  for (const [key, value] of pdfTreePairs(tagValue(root, 'ParentTree'), 'Nums', limit)) {
    const index = key instanceof PDFNumber ? key.asNumber() : -1;
    if (!Number.isSafeInteger(index) || index < 0 || result.has(index)) throw new Error('The PDF has conflicting structure keys.');
    result.set(index, value);
  }
  return result;
}

export function writeStructureParents(root, parents) {
  const pairs = [...parents].sort(([a], [b]) => a - b).map(([key, value]) => [PDFNumber.of(key), value]);
  root.set(name('ParentTree'), writePdfTree(root.context, 'Nums', pairs));
}

export function discardTagReferences(root, removed, entries) {
  if (!removed.size) return;
  const { context } = root;
  const ids = pdfTreePairs(tagValue(root, 'IDTree'), 'Names', 120_000);
  const retainedIds = ids.filter(([, value]) => !removed.has(context.lookup(value)));
  if (retainedIds.length !== ids.length) {
    if (retainedIds.length) root.set(name('IDTree'), writePdfTree(context, 'Names', retainedIds));
    else root.delete(name('IDTree'));
  }
  if (!entries) {
    entries = new Set();
    const pending = tagEntries(root, 'K').slice();
    while (pending.length) {
      const entry = context.lookup(pending.pop());
      if (!(tagValue(entry, 'S') instanceof PDFName) || entries.has(entry)) continue;
      if (entries.size >= 120_000) throw new Error('The PDF’s reading structure is too large to update safely.');
      entries.add(entry);
      for (const child of tagEntries(entry, 'K')) pending.push(child);
    }
  }
  for (const entry of entries) {
    if (removed.has(entry)) continue;
    const references = tagEntries(entry, 'Ref');
    const retained = references.filter((value) => !removed.has(context.lookup(value)));
    if (references.length !== retained.length) {
      if (retained.length) entry.set(name('Ref'), context.obj(retained));
      else entry.delete(name('Ref'));
    }
  }
}

export function resolvedTagRole(entry, mapping, limit = 12) {
  let role = tagValue(entry, 'S');
  const seen = new Set();
  for (let index = 0; role instanceof PDFName && index < limit; index++) {
    if (seen.has(role)) return null;
    seen.add(role);
    const next = mapping instanceof PDFDict ? mapping.lookup(role) : null;
    if (!(next instanceof PDFName) || next === role) break;
    role = next;
  }
  return role;
}

function resourcePairs(source, target, visit, seen) {
  const sourceObjects = tagValue(source, 'XObject');
  const targetObjects = tagValue(target, 'XObject');
  if (!(sourceObjects instanceof PDFDict)) return;
  const visited = seen.get(sourceObjects) ?? new Set();
  if (visited.has(targetObjects)) return;
  visited.add(targetObjects);
  seen.set(sourceObjects, visited);
  for (const [key, original] of sourceObjects.entries()) {
    const sourceStream = sourceObjects.context.lookup(original);
    if (!(sourceStream instanceof PDFRawStream)) continue;
    const copy = targetObjects instanceof PDFDict ? targetObjects.get(key) : undefined;
    const targetStream = targetObjects instanceof PDFDict ? targetObjects.context.lookup(copy) : undefined;
    visit(sourceStream, targetStream, copy);
    resourcePairs(tagValue(sourceStream.dict, 'Resources'), tagValue(tagDictionary(targetStream), 'Resources'), visit, seen);
  }
}

export function annotationEntries(page, { widgetFloatRect = false } = {}) {
  return (page.node.Annots()?.asArray() ?? []).flatMap((ref) => {
    const dict = page.node.context.lookup(ref);
    if (!(dict instanceof PDFDict)) return [];
    const action = tagValue(dict, 'A');
    const uri = tagValue(action, 'S') === name('URI') ? tagText(action, 'URI') : undefined;
    const subtype = tagValue(dict, 'Subtype');
    const coordinates = (key) => tagList(tagValue(dict, key)).map((value) => {
      const number = dict.context.lookup(value);
      // The native widget rectangle uses PDFium's single-precision coordinates.
      if (widgetFloatRect && subtype === name('Widget') && key === 'Rect' && number instanceof PDFNumber) {
        const pdfiumNumber = Math.fround(number.asNumber());
        if (Number.isFinite(pdfiumNumber)) return String(pdfiumNumber);
      }
      return number?.toString();
    });
    const key = [subtype?.toString(), coordinates('Rect'), coordinates('QuadPoints'),
      tagText(dict, 'NM'), tagText(dict, 'Contents'), uri];
    return [{ ref, dict, key: JSON.stringify(key) }];
  });
}

export function matchPageAnnotations(source, target, options) {
  const objects = new Map();
  const original = annotationEntries(source, options), copied = annotationEntries(target, options);
  const counts = new Map(), copies = new Map();
  for (const item of original) counts.set(item.key, (counts.get(item.key) ?? 0) + 1);
  for (const item of copied) copies.set(item.key, copies.has(item.key) ? null : item);
  for (const entry of original) {
    const item = counts.get(entry.key) === 1 ? copies.get(entry.key) : null;
    if (item?.ref instanceof PDFRef) objects.set(entry.dict, { ref: item.ref, object: item.dict });
  }
  return objects;
}

export function taggedPageObjects(page) {
  const objects = new Set([page.node]);
  for (const { dict } of annotationEntries(page)) objects.add(dict);
  for (const stream of pageContentStreams(page) ?? []) objects.add(stream.dict);
  resourcePairs(page.node.Resources(), undefined, (stream) => objects.add(stream.dict), new Map());
  return objects;
}

function markedProperties(resources) {
  const entries = tagValue(resources, 'Properties');
  if (!(entries instanceof PDFDict)) return [];
  return entries.keys().flatMap((key) => {
    const dict = entries.lookup(key);
    const id = dict instanceof PDFDict ? tagValue(dict, 'MCID') : undefined;
    return id instanceof PDFNumber ? [[key.toString(), id.asNumber()]] : [];
  }).sort((first, second) => first[0].localeCompare(second[0]));
}

function sameMarkedContent(source, target, sourceResources, targetResources) {
  return contentText(source).trim() === contentText(target).trim() &&
    JSON.stringify(markedProperties(sourceResources)) === JSON.stringify(markedProperties(targetResources));
}

export function createPageTagBindings(source, target, replacement) {
  const form = replacement?.form;
  const targetResources = form ? tagValue(form.object.dict, 'Resources') : target.node.Resources();
  let objects;
  const checked = new Set();
  function lookupObjects() {
    if (objects) return objects;
    objects = replacement ? new Map() : matchPageAnnotations(source, target);
    const sourceStreams = pageContentStreams(source);
    const targetStreams = replacement?.streams?.map(({ object }) => object) ?? pageContentStreams(target);
    if (!form && sourceStreams?.length && sourceStreams.length === targetStreams?.length) {
      const contents = target.node.get(name('Contents'));
      const resolved = target.node.Contents();
      const refs = replacement?.streams?.map(({ ref }) => ref) ?? (resolved instanceof PDFArray ? resolved.asArray() : [contents]);
      sourceStreams.forEach((stream, index) => {
        if (refs[index] instanceof PDFRef) objects.set(stream, { ref: refs[index], object: targetStreams[index] });
      });
    }
    resourcePairs(source.node.Resources(), targetResources, (stream, output, ref) => {
      if (!(output instanceof PDFRawStream) || !(ref instanceof PDFRef) ||
          tagValue(stream.dict, 'Subtype') !== tagValue(output.dict, 'Subtype')) return;
      if (objects.has(stream) && objects.get(stream)?.ref !== ref) objects.set(stream, null);
      else objects.set(stream, { ref, object: output });
    }, new Map());
    return objects;
  }
  function objectCopy(original) {
    const output = lookupObjects().get(original);
    if (!output) throw new Error('A tagged annotation or form could not be matched to its copied page.');
    return output;
  }
  return {
    objectCopy,
    markedCopy(stream) {
      if (!stream) {
        if (!checked.has(source.node)) {
          const streams = form ? [form.object] : replacement?.streams?.map(({ object }) => object) ?? pageContentStreams(target);
          if (!sameMarkedContent(pageContentStreams(source), streams, source.node.Resources(), targetResources)) {
            throw new Error('The copied page content differs from its source tag references.');
          }
          checked.add(source.node);
        }
        return form ?? { object: target.node };
      }
      const result = objectCopy(stream);
      if (!(result.object instanceof PDFRawStream) || !(stream instanceof PDFRawStream)) throw new Error('A tagged stream is unavailable.');
      if (!checked.has(stream)) {
        if (!sameMarkedContent([stream], [result.object], tagValue(stream.dict, 'Resources'), tagValue(result.object.dict, 'Resources'))) {
          throw new Error('The copied form content differs from its source tag references.');
        }
        checked.add(stream);
      }
      return result;
    },
  };
}
