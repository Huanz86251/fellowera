import {
  PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream,
  concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState,
} from 'pdf-lib';
import { contentText } from './content-stream.js';
import { decodePdfTextString, walkPdfObjects } from './pdf-object-graph.js';

const name = PDFName.of;
const contentsKey = name('Contents'), resourcesKey = name('Resources'), objectsKey = name('XObject');

export function pageUserUnit(page) {
  const unit = page.node.get(name('UserUnit')) ? page.node.lookup(name('UserUnit'))?.asNumber?.() : 1;
  if (!Number.isFinite(unit) || unit <= 0) throw new Error('page-geometry');
  return unit;
}

export function pdfGeometry(array, count) {
  if (!(array instanceof PDFArray) || array.size() !== count) return null;
  const values = array.asArray().map((entry) => array.context.lookup(entry));
  if (!values.every((value) => value instanceof PDFNumber && Number.isFinite(value.asNumber()))) return null;
  return values.map((value) => value.asNumber());
}

export function pdfRectangle(array) {
  const values = pdfGeometry(array, 4);
  if (!values) return null;
  const [x0, y0, x1, y1] = values;
  return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
}

export function appearancePlacement(rectangle, box, matrix) {
  const [left, bottom, right, top] = box;
  const [a, b, c, d, e, f] = matrix;
  if (a * d - b * c === 0 || right <= left || top <= bottom) return null;
  const corners = [[left, bottom], [left, top], [right, bottom], [right, top]];
  const xs = corners.map(([x, y]) => a * x + c * y + e);
  const ys = corners.map(([x, y]) => b * x + d * y + f);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const sx = (rectangle[2] - rectangle[0]) / (Math.max(...xs) - x);
  const sy = (rectangle[3] - rectangle[1]) / (Math.max(...ys) - y);
  const result = [sx, 0, 0, sy, rectangle[0] - sx * x, rectangle[1] - sy * y];
  return sx > 0 && sy > 0 && result.every((value) => Number.isFinite(value) && Math.abs(value) <= 1e9) ? result : null;
}

export function paintPageObject(key, matrix) {
  return [pushGraphicsState(), concatTransformationMatrix(...matrix), drawObject(key), popGraphicsState()];
}

export function contentReferences(page) {
  const { node } = page;
  const raw = node.get(contentsKey), resolved = node.context.lookup(raw);
  return resolved instanceof PDFArray ? resolved.asArray() : raw ? [raw] : [];
}

function unusedPageObjectNames(page, retained, resources, keys) {
  const { node } = page, { context } = node;
  const names = new Map([...keys].map((key) => [key.decodeText(), key]));
  let room = 16 * 1024 * 1024;
  const read = (content) => {
    const text = contentText(content, room, '');
    room -= text.length;
    // Raw matching keeps possible users even when an inline image contains comment-like bytes.
    const decoded = text.replace(/#([\da-f]{2})/giu, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
    for (const value of names.keys()) if (decoded.includes('/' + value)) names.delete(value);
  };
  try {
    read(retained.map((ref) => context.lookup(ref)));
    if (!names.size) return [];
    const xObjects = resources.lookup(objectsKey);
    const appearances = (node.Annots()?.asArray() ?? []).map((ref) => context.lookup(ref)?.get?.(name('AP')));
    const otherResources = resources.entries().flatMap(([key, ref]) => key === objectsKey ?
      xObjects.entries().filter(([alias]) => !keys.has(alias)).map(([, object]) => object) : [ref]);
    const streams = new Set();
    // Keep a possible name user in a Form, appearance, tiling pattern or Type 3 glyph.
    walkPdfObjects(context, (object) => {
      if (object instanceof PDFRawStream && object.dict.has(name('BBox'))) streams.add(object);
      if (object instanceof PDFDict && object.lookup(name('Subtype')) === name('Type3')) {
        const glyphs = object.lookup(name('CharProcs'));
        if (glyphs instanceof PDFDict) for (const ref of glyphs.values()) streams.add(context.lookup(ref));
      }
    }, [...otherResources, ...appearances]);
    for (const stream of streams) {
      if (!names.size) break;
      read([stream]);
    }
    return [...names.values()];
  } catch {
    // Keep resource bindings whose remaining users cannot be verified.
    return [];
  }
}

export function removeUnusedPageObjectNames(page, keys) {
  const { node } = page;
  const resources = node.Resources();
  const unused = unusedPageObjectNames(page, contentReferences(page), resources, keys);
  if (!unused.length) return;
  const local = resources.clone(node.context);
  const objects = resources.lookup(objectsKey).clone(node.context);
  for (const key of unused) objects.delete(key);
  local.set(objectsKey, objects);
  node.set(resourcesKey, local);
}

export function appendPageObjects(page, objects, { behind = false, replace } = {}) {
  const { node } = page;
  const { context } = node;
  const current = node.Contents();
  const before = replace && contentReferences(page);
  if (replace && before.filter((entry) => entry === replace.ref).length !== 1) throw new Error('The page artwork has changed.');
  if (!replace && !behind && current instanceof PDFArray) node.set(contentsKey, current.clone(context));
  // A page can inherit or share both resource dictionaries. Add names only to this page.
  const resources = node.Resources()?.clone(context) ?? context.obj({});
  const inherited = resources.lookup(objectsKey);
  const xObjects = inherited instanceof PDFDict ? inherited.clone(context) : context.obj({});
  resources.set(objectsKey, xObjects);
  node.set(resourcesKey, resources);
  const operators = [];
  const names = [];
  for (const { ref, matrix, prefix } of objects) {
    const key = xObjects.uniqueKey(prefix);
    xObjects.set(key, ref);
    names.push(key);
    operators.push(...paintPageObject(key, matrix));
  }
  const stream = context.contentStream(operators);
  const ref = context.register(stream);
  if (replace) {
    const otherStreams = before.filter((entry) => entry !== replace.ref);
    for (const key of unusedPageObjectNames(page, otherStreams, resources, new Set([replace.key]))) xObjects.delete(key);
    node.set(contentsKey, context.obj(before.map((entry) => entry === replace.ref ? ref : entry)));
  } else if (behind) node.set(contentsKey, context.obj([ref, ...contentReferences(page)]));
  else node.addContentStream(ref);
  return { stream, names, ref };
}

export function appendOwnedPageObject(page, { marker, prefix, ref, matrix, settings, behind, replace }) {
  const { node } = page, { context } = node;
  const { stream, names } = appendPageObjects(page, [{ ref, matrix, prefix }], { behind, replace });
  stream.dict.set(marker, context.obj({ Resource: names[0], Settings: settings }));
  node.delete(name('Thumb'));
}

export function ownedPageObjects(page, marker, prefix) {
  const { node } = page;
  const context = node.context, resources = node.Resources()?.lookup(objectsKey);
  if (!(resources instanceof PDFDict)) return [];
  return contentReferences(page).flatMap((ref) => {
    const stream = context.lookup(ref);
    if (!(stream instanceof PDFRawStream) || !stream.dict.has(marker)) return [];
    const claim = stream.dict.lookup(marker);
    if (!(claim instanceof PDFDict)) return [];
    const key = claim.lookup(name('Resource')), settings = claim.lookup(name('Settings'));
    if (!(key instanceof PDFName) || !key.decodeText().startsWith(prefix + '-') || !(settings instanceof PDFHexString)) return [];
    const formRef = resources.get(key);
    const form = context.lookup(formRef);
    if (!(form instanceof PDFRawStream) || form.dict.lookup(name('Subtype')) !== name('Form') ||
      form.dict.lookup(marker) !== name('Artwork1')) return [];
    try {
      // A copied marker cannot claim a stream that draws other page objects.
      const tokens = contentText([stream], 2048).trim().split(/\s+/u);
      if (tokens.length !== 11 || tokens[0] !== 'q' || tokens[7] !== 'cm' || tokens[8] !== key.toString() ||
          tokens[9] !== 'Do' || tokens[10] !== 'Q' || tokens.slice(1, 7).some((value) => !Number.isFinite(Number(value)))) return [];
      const encoded = decodePdfTextString(settings);
      return encoded.length <= 4096 ? [{ ref, key, form, formRef, matrix: tokens.slice(1, 7).map(Number),
        settings: JSON.parse(encoded) }] : [];
    } catch { return []; }
  });
}

export function eraseOwnedPageObjects(page, records) {
  if (!records.length) return false;
  const { node } = page, { context } = node;
  const removed = new Set(records.map(({ ref }) => ref));
  const retained = contentReferences(page).filter((ref) => !removed.has(ref));
  const resources = node.Resources().clone(context);
  const objects = resources.lookup(objectsKey).clone(context);
  const keys = new Set(records.map(({ key }) => key));
  for (const key of unusedPageObjectNames(page, retained, resources, keys)) objects.delete(key);
  node.set(contentsKey, context.obj(retained));
  resources.set(objectsKey, objects);
  node.set(resourcesKey, resources);
  node.delete(name('Thumb'));
  return true;
}
