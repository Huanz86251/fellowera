import { PDFArray, PDFDict, PDFName } from 'pdf-lib';
import { affineBounds } from './affine.js';
import { pdfRectangle } from './page-objects.js';
import { tagEntries, tagList, tagValue } from './tagged-page-objects.js';

const name = PDFName.of;
const boxKey = name('BBox');

function layoutBox(dict) {
  const box = pdfRectangle(dict.lookup(boxKey));
  if (!box) throw new Error('A reading tag has an unreadable layout box.');
  return box;
}

export function tagLayoutBoxes(entry, classes) {
  const { context } = entry;
  const attributes = tagList(tagValue(entry, 'A'));
  const inherited = tagList(tagValue(entry, 'C')).flatMap((item) => {
    const key = context.lookup(item);
    return key instanceof PDFName ? tagList(tagValue(classes, key.decodeText())) : [];
  });
  return [...attributes, ...inherited].flatMap((item) => {
    const dict = context.lookup(item);
    if (!(dict instanceof PDFDict) || tagValue(dict, 'O') !== name('Layout') || !dict.has(boxKey)) return [];
    return [layoutBox(dict)];
  });
}

export function projectTagLayoutAttribute(dict, matrix) {
  if (!(dict instanceof PDFDict) || tagValue(dict, 'O') !== name('Layout') || !dict.has(boxKey)) return dict;
  const copy = dict.clone();
  if (!matrix) copy.delete(boxKey);
  else copy.set(boxKey, dict.context.obj(affineBounds(matrix, layoutBox(dict))));
  return copy;
}

function mapTagEntries(context, raw, update) {
  const value = context.lookup(raw);
  if (!(value instanceof PDFArray)) {
    const next = update(value);
    return next === value ? raw : next;
  }
  const initial = value.asArray();
  const mapped = initial.map((item) => {
    const entry = context.lookup(item);
    const next = update(entry);
    return next === entry ? item : next;
  });
  return mapped.some((item, index) => item !== initial[index]) ? context.obj(mapped) : raw;
}

export function transformPageTagLayout(pdf, matrices) {
  const { context } = pdf;
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  if (!(root instanceof PDFDict)) return;
  const classes = tagValue(root, 'ClassMap');
  const seen = new Set();
  const variants = new Map();
  let serial = 0;

  function classVariant(key, matrix) {
    if (!(key instanceof PDFName) || !(classes instanceof PDFDict)) return key;
    const raw = classes.get(key);
    if (!raw) return key;
    const variant = `${key}:${matrix?.join(',') ?? ''}`;
    if (!variants.has(variant)) {
      const projected = mapTagEntries(context, raw, (dict) => projectTagLayoutAttribute(dict, matrix));
      if (projected === raw) variants.set(variant, key);
      else {
        let next;
        do { next = name(`${key.decodeText()}-Strata-${++serial}`); } while (classes.has(next));
        classes.set(next, projected);
        variants.set(variant, next);
      }
    }
    return variants.get(variant);
  }

  function visit(raw, inherited) {
    const object = context.lookup(raw);
    const explicit = object instanceof PDFDict ? object.get(name('Pg'))?.tag : undefined;
    const page = explicit ?? inherited;
    if (!(object instanceof PDFDict) || !object.has(name('S')) || seen.has(object)) return { page, changed: matrices.has(page) };
    seen.add(object);
    const children = tagEntries(object, 'K').map((child) => visit(child, page));
    const childPages = new Set(children.map((child) => child.page).filter((entry) => entry !== undefined));
    const resolved = explicit ?? (childPages.size === 1 ? childPages.values().next().value : childPages.size ? null : inherited);
    const changed = matrices.has(resolved) || children.some((child) => child.changed);
    if (changed && (resolved === null || matrices.has(resolved))) {
      const matrix = matrices.get(resolved);
      for (const [key, update] of [['A', (dict) => projectTagLayoutAttribute(dict, matrix)], ['C', (value) => classVariant(value, matrix)]]) {
        const original = object.get(name(key));
        if (original) object.set(name(key), mapTagEntries(context, original, update));
      }
    }
    return { page: resolved, changed };
  }
  for (const child of tagEntries(root, 'K')) visit(child, undefined);
}
