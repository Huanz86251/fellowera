import { PDFDict, PDFName, PDFRef, PDFStream, clip, concatTransformationMatrix, endPath,
  popGraphicsState, pushGraphicsState, rectangle as drawRectangle } from 'pdf-lib';
import { affineBounds, affinePoint, composeAffine } from './affine.js';
import { annotationFlags, appearanceViewFlags } from './annotation-appearance.js';
import { appearancePlacement, paintPageObject, pdfGeometry, pdfRectangle } from './page-objects.js';
import { materializeReviewAppearance, rebuildReviewAppearance } from './review-appearance.js';
import { projectAnnotationPoints, scaleAnnotationBorder, writeAnnotationPoints } from './page-annotation-geometry.js';

const name = PDFName.of;
const identity = [1, 0, 0, 1, 0, 0];
const nativeMarks = new Set(['Link', 'Popup']);

function appearancePlan(stream, rectangle, ref) {
  const box = pdfRectangle(stream.dict.lookup(name('BBox')));
  const matrix = stream.dict.has(name('Matrix')) ? pdfGeometry(stream.dict.lookup(name('Matrix')), 6) : identity;
  const placement = box && matrix && appearancePlacement(rectangle, box, matrix);
  if (!placement || stream.dict.lookup(name('Subtype')) !== name('Form')) throw new Error('annotation-appearance');
  return { stream, placement, ref: ref instanceof PDFRef ? ref : null };
}

export function scanAnnotationPlans(page, matrix = identity) {
  const entries = page.node.Annots()?.asArray() ?? [];
  if (entries.length > 12_000) throw new Error('annotation-limit');
  return entries.map((ref) => {
    const dict = page.doc.context.lookup(ref);
    if (!(dict instanceof PDFDict)) throw new Error('annotation-geometry');
    const subtype = dict.lookup(name('Subtype'))?.decodeText();
    if (subtype === 'Widget') throw new Error('fillable-fields');
    if (['Screen', 'Movie', 'RichMedia', '3D'].includes(subtype)) throw new Error('interactive-controls');
    const rectangle = pdfRectangle(dict.lookup(name('Rect')));
    if (!rectangle || annotationFlags(dict) & appearanceViewFlags) throw new Error('annotation-view');
    const next = affineBounds(matrix, rectangle);
    const { geometry, strokes } = projectAnnotationPoints(dict, matrix);
    if (subtype === 'Link' && !geometry.has('QuadPoints')) {
      const [x0, y0, x1, y1] = rectangle;
      geometry.set('QuadPoints', [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].flatMap((point) => affinePoint(matrix, point)));
    }
    const appearances = dict.lookup(name('AP'));
    const states = [];
    if (appearances) {
      if (!(appearances instanceof PDFDict)) throw new Error('annotation-appearance');
      for (const [key, value] of appearances.entries()) {
        const item = page.doc.context.lookup(value);
        if (item instanceof PDFStream) states.push({ key, ...appearancePlan(item, rectangle, value) });
        else if (item instanceof PDFDict) {
          for (const [state, child] of item.entries()) {
            const stream = page.doc.context.lookup(child);
            if (!(stream instanceof PDFStream)) throw new Error('annotation-appearance');
            states.push({ key, state, ...appearancePlan(stream, rectangle, child) });
          }
        } else throw new Error('annotation-appearance');
      }
    }
    if (!states.length && !nativeMarks.has(subtype)) {
      const recipe = rebuildReviewAppearance(dict, subtype);
      if (!recipe) throw new Error('annotation-appearance');
      states.push({ key: name('N'), recipe, placement: identity });
    }
    return { dict, originalRectangle: rectangle, rectangle: next, geometry, strokes, states };
  });
}

export function applyScanAnnotations(page, plans, matrix, crop) {
  const { context } = page.doc;
  const scale = Math.hypot(matrix[0], matrix[1]);
  for (const { dict, originalRectangle, rectangle, geometry, strokes, states } of plans) {
    const [x, y, right, top] = rectangle;
    writeAnnotationPoints(dict, { rectangle, geometry, strokes });
    if (states.length) {
      const adjusted = context.obj({});
      const origin = [1, 0, 0, 1, -x, -y];
      for (const { key, state, stream, recipe, placement, ref: originalRef } of states) {
        const ref = recipe ? materializeReviewAppearance(context, originalRectangle, recipe).ref : originalRef ?? context.register(stream);
        const target = name('OriginalMark');
        const form = context.formXObject([pushGraphicsState(), concatTransformationMatrix(...composeAffine(origin, matrix)),
          drawRectangle(crop.x, crop.y, crop.width, crop.height), clip(), endPath(), ...paintPageObject(target, placement), popGraphicsState()], {
          BBox: [0, 0, right - x, top - y], Resources: { XObject: { OriginalMark: ref } },
        });
        const wrapper = context.register(form);
        if (state) {
          let choices = adjusted.lookup(key);
          if (!(choices instanceof PDFDict)) { choices = context.obj({}); adjusted.set(key, choices); }
          choices.set(state, wrapper);
        } else adjusted.set(key, wrapper);
      }
      dict.set(name('AP'), adjusted);
    }
    scaleAnnotationBorder(dict, scale);
  }
}
