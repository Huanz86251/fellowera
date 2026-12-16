import { affineBounds, affinePoint, displayedPageFrame, inverseAffine } from '../affine.js';
import { annotationInventory } from '../annotation-appearance.js';
import { pageUserUnit } from '../page-objects.js';
import { wrapPdfText } from '../pdf-text-layout.js';
import { inNativeDocument, nativeCharBounds, nativeGlyphs } from './native-text-edit.js';
import { paragraphLineLimit } from './replacement.js';

const overflow = 'The paragraph needs more room. Shorten the wording or increase its width.';
const occupied = 'The new lines would overlap other page content. Shorten the paragraph or change its width.';
const overlaps = ([x, y, right, top], [a, b, c, d]) => x < c && right > a && y < d && top > b;

function paragraphAlignment(rows) {
  const left = rows.map(({ x }) => x), right = rows.map(({ x, width }) => x + width);
  const variation = (edges) => Math.max(...edges) - Math.min(...edges);
  const leftRange = variation(left), rightRange = variation(right);
  const indent = left[0] - Math.min(...left);
  if (rows.length > 2 && indent > 2 && indent < rows[0].size * 3 && variation(left.slice(1)) < 1.5) return { alignment: 'left', indent };
  if (leftRange < 2) return { alignment: 'left', indent: 0 };
  if (rightRange < 2 && rightRange < leftRange * .4) return { alignment: 'right', indent: 0 };
  const alignment = variation(rows.map(({ x, width }) => x + width / 2)) < 1.5 ? 'center' : 'left';
  return { alignment, indent: 0 };
}

function flatBackground(runtime, page, frame, [left, bottom, right, top]) {
  const scale = Math.min(3, 24_000 / Math.max(frame.width, frame.height));
  const fullWidth = Math.round(frame.width * scale);
  const fullHeight = Math.round(frame.height * scale);
  const x = Math.floor(left / frame.width * fullWidth);
  const y = Math.floor((1 - top / frame.height) * fullHeight);
  const width = Math.ceil(right / frame.width * fullWidth) - x;
  const height = Math.ceil((1 - bottom / frame.height) * fullHeight) - y;
  if (scale < 1 || width < 1 || height < 1 || width * height > 2_000_000) return false;
  const bitmap = runtime._FPDFBitmap_Create(width, height, 1);
  if (!bitmap) return false;
  try {
    runtime._FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
    // PDFium applies the page's own CropBox and Rotate. The bitmap holds only this line's band.
    runtime._FPDF_RenderPageBitmap(bitmap, page, -x, -y, fullWidth, fullHeight, 0, 0);
    const offset = runtime._FPDFBitmap_GetBuffer(bitmap), stride = runtime._FPDFBitmap_GetStride(bitmap);
    const pixels = runtime.HEAPU8;
    if (!offset || stride < width * 4) return false;
    const [blue, green, red] = pixels.subarray(offset, offset + 3);
    for (let row = 0; row < height; row += 1) {
      const start = offset + row * stride;
      for (let at = start; at < start + width * 4; at += 4) {
        if (Math.abs(pixels[at] - blue) > 4 || Math.abs(pixels[at + 1] - green) > 4 || Math.abs(pixels[at + 2] - red) > 4) return false;
      }
    }
    return true;
  } finally { runtime._FPDFBitmap_Destroy(bitmap); }
}

export function assertTextPlacementSpace(runtime, bytes, pdf, index, frame, bounds, issues, allowsMark) {
  const entries = annotationInventory(pdf, () => false).pages[index].entries;
  const annotationOverlap = entries.some((entry) => entry.rectangle && !allowsMark?.(entry) &&
    bounds.some((box) => overlaps(box, affineBounds(frame.transform, entry.rectangle))));
  if (annotationOverlap) throw new Error(issues.annotations);
  inNativeDocument(runtime, bytes, index, (_, page) => {
    nativeGlyphs(runtime, page, ({ x, y, index }, text, scratch) => {
      const native = nativeCharBounds(runtime, text, index, scratch) ?? [x - .2, y - .2, x + .2, y + .2];
      const box = affineBounds(frame.transform, native);
      if (bounds.some((line) => overlaps(line, box))) throw new Error(issues.content);
    });
    if (!bounds.every((line) => flatBackground(runtime, page, frame, line))) throw new Error(issues.content);
  });
}

export function reflowParagraph(runtime, bytes, pdf, index, anchors, text, font, settings) {
  const page = pdf.getPage(index), frame = displayedPageFrame(page), inverse = inverseAffine(frame.transform);
  const rows = anchors.map((row) => {
    const [x, y] = affinePoint(frame.transform, [row.x, row.y]);
    return { ...row, x, y };
  });
  const style = rows[0];
  const left = Math.min(...rows.map(({ x }) => x));
  const right = Math.max(...rows.map(({ x, width }) => x + width));
  const width = (right - left) * settings.width / 100;
  const { alignment, indent } = settings.alignment === 'source' ? paragraphAlignment(rows) : { alignment: settings.alignment, indent: 0 };
  const origin = alignment === 'right' ? right - width : alignment === 'center' ? (left + right - width) / 2 : left;
  const measure = (line) => font.widthOfTextAtSize(line, style.size);
  const lineWidth = (row) => width - (row ? 0 : indent);
  const lines = wrapPdfText(text, lineWidth, measure, { keepClosingPunctuation: true, trimWrapStart: true });
  if (lines.length > paragraphLineLimit || lines.some((line, row) => measure(line) > lineWidth(row) + .01)) throw new Error(overflow);
  const ascender = font.heightAtSize(style.size, { descender: false });
  const height = font.heightAtSize(style.size);
  const descent = height - ascender;
  const originalLeading = rows.length > 1 ? (style.y - rows.at(-1).y) / (rows.length - 1) : style.size * 1.26;
  const leading = Math.max(height + .15, originalLeading);
  const placements = lines.flatMap((line, row) => {
    if (!line.trim()) return [];
    const ink = measure(line);
    const x = origin + (row ? 0 : indent) + (alignment === 'right' ? width - ink : alignment === 'center' ? (width - ink) / 2 : 0);
    const y = style.y - row * leading;
    const [nativeX, nativeY] = affinePoint(inverse, [x, y]);
    return [{ line, x: nativeX, y: nativeY, angle: style.angle, size: style.size, color: style.color, font,
      box: [x - .65, y - descent - .55, x + ink + .65, y + ascender + .55] }];
  });
  const bounds = placements.map(({ box }) => box);
  if (bounds.some(([left, bottom, right, top]) => left < 0 || bottom < 0 || right > frame.width || top > frame.height)) throw new Error(overflow);
  // Rows must share their rectangular clip so reflow keeps the same
  // visible area. A half-point preview margin is not part of the ink.
  const clip = style.sourceClip;
  if (rows.some(row => Boolean(row.sourceClip) !== Boolean(clip) ||
      clip?.some((value, i) => value !== row.sourceClip[i]))) throw new Error(overflow);
  if (clip) {
    const [x, y, w, h] = clip;
    const [left, bottom, right, top] = affineBounds(frame.transform, [x, y, x + w, y + h]);
    if (bounds.some(([a, b, c, d]) => a + .66 < left || b + .56 < bottom || c - .66 > right || d - .56 > top)) throw new Error(overflow);
    for (const placement of placements) placement.sourceClip = clip;
  }
  for (const source of new Set(anchors.flatMap(({ tag }) => tag?.boxes ?? []))) {
    const [left, bottom, right, top] = affineBounds(frame.transform, source);
    if (bounds.some(([x, y, farX, farY]) => x < left || y < bottom || farX > right || farY > top)) {
      throw new Error('The new paragraph would leave its reading area. Shorten it or adjust its width.');
    }
  }
  assertTextPlacementSpace(runtime, bytes, pdf, index, frame, bounds, {
    annotations: 'The new lines would cover a link, note or form field. Try a shorter paragraph or use Text selection.',
    content: occupied,
  });
  const unit = pageUserUnit(page);
  const top = Math.max(...bounds.map((box) => box[3]));
  const bottom = Math.min(...bounds.map((box) => box[1]));
  const region = { x: Math.max(0, left * unit - 24), y: Math.max(0, (frame.height - top) * unit - 24),
    width: (right - left) * unit + 55, height: (top - bottom) * unit + 54 };
  return { placements, lines, region };
}
