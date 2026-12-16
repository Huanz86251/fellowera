import { PDFArray, PDFDict, PDFName, PDFNumber } from 'pdf-lib';
import { affinePoint } from './affine.js';
import { pdfGeometry } from './page-objects.js';

const name = PDFName.of;

function numbers(array) {
  return array instanceof PDFArray && array.size() <= 120_000 ? pdfGeometry(array, array.size()) : null;
}

function transformedPoints(values, matrix) {
  if (!values || values.length % 2 || !values.length) throw new Error('annotation-geometry');
  return Array.from({ length: values.length / 2 }, (_, index) => affinePoint(matrix, values.slice(index * 2, index * 2 + 2))).flat();
}

export function projectAnnotationPoints(dict, matrix, keys = ['QuadPoints', 'Vertices', 'L', 'CL']) {
  const geometry = new Map();
  for (const key of keys) {
    if (dict.has(name(key))) geometry.set(key, transformedPoints(numbers(dict.lookup(name(key))), matrix));
  }
  const ink = dict.lookup(name('InkList'));
  if (ink && (!(ink instanceof PDFArray) || ink.size() > 10_000)) throw new Error('annotation-geometry');
  const strokes = ink?.asArray().map((entry) => transformedPoints(numbers(dict.context.lookup(entry)), matrix));
  return { geometry, strokes };
}

export function writeAnnotationPoints(dict, { rectangle, geometry, strokes }) {
  const { context } = dict;
  dict.set(name('Rect'), context.obj(rectangle));
  for (const [key, value] of geometry) dict.set(name(key), context.obj(value));
  if (strokes) dict.set(name('InkList'), context.obj(strokes));
}

export function scaleAnnotationBorder(dict, scale, dash = false) {
  const { context } = dict;
  const border = dict.lookup(name('Border'));
  if (border instanceof PDFArray && border.size() >= 3) {
    const copied = border.clone(context);
    for (const index of [0, 1, 2]) {
      const value = copied.lookup(index);
      if (value instanceof PDFNumber) copied.set(index, PDFNumber.of(value.asNumber() * scale));
    }
    const pattern = dash && numbers(border.lookup(3));
    if (pattern) copied.set(3, context.obj(pattern.map((value) => value * scale)));
    dict.set(name('Border'), copied);
  }
  const bs = dict.lookup(name('BS'));
  if (bs instanceof PDFDict) {
    const width = bs.lookup(name('W'));
    const pattern = dash && numbers(bs.lookup(name('D')));
    if (width instanceof PDFNumber || pattern) {
      const copied = bs.clone(context);
      if (width instanceof PDFNumber) copied.set(name('W'), PDFNumber.of(width.asNumber() * scale));
      if (pattern) copied.set(name('D'), context.obj(pattern.map((value) => value * scale)));
      dict.set(name('BS'), copied);
    }
  }
}
