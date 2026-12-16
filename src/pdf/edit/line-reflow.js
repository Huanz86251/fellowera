import { affineBounds, displayedPageFrame } from '../affine.js';
import { inNativeDocument, nativeCharBounds, nativeGlyphs, withNativeTextPage } from './native-text-edit.js';
import { assertTextPlacementSpace } from './paragraph-reflow.js';
import { replacementCharacterLimit } from './replacement.js';

// Shaped RTL words can be split between several PDF text objects. Their
// neighbours in the file are often unrelated to the next item on the page.
// Carry a terminal stop with the word and reserve a gap before prior ink.
function extendRtlLine(runtime, bytes, choice, anchor) {
  const { quad } = choice.lines[0];
  const left = quad.upperLeft.x, right = quad.upperRight.x;
  const { y, size } = anchor;
  const ranges = choice.ranges ?? [{ start: choice.start, count: choice.count }];
  let stop, preceding = Infinity;
  inNativeDocument(runtime, bytes, choice.index, (_, page) => {
    nativeGlyphs(runtime, page, (point, text, scratch) => {
      if (Math.abs(y - point.y) > size || point.x < left - size || point.x > right + size ||
          ranges.some(range => point.index >= range.start && point.index < range.start + range.count)) return;
      const bounds = nativeCharBounds(runtime, text, point.index, scratch);
      if (!bounds || bounds[3] < y - size * .25 || bounds[1] > y + size * .85) return;
      if (bounds[0] > right) preceding = Math.min(preceding, bounds[0]);
      if (Math.abs(y - point.y) < .15 && bounds[2] <= left && left - bounds[2] < size * .4 &&
          /^[.۔!?؟]$/u.test(String.fromCodePoint(point.code)) && (!stop || point.x > stop.x)) stop = point;
    });
  });
  const suffix = stop ? String.fromCodePoint(stop.code) : '';
  const extra = Number.isFinite(preceding) ? Math.max(0, Math.min(size * .25, preceding - right - size * .11)) : 0;
  const extended = stop ? { ...quad, upperLeft: { ...quad.upperLeft, x: stop.x }, lowerLeft: { ...quad.lowerLeft, x: stop.x } } : quad;
  return { choice: { ...choice, expanded: true, extra, keepStyle: true, old: choice.old + suffix,
    ranges: stop ? [...ranges, { start: stop.index, count: 1 }] : ranges, lines: [{ quad: extended, rtl: true }] }, suffix };
}

// Khmer normally has no separator between words. Reconstruct a complete
// suffix only when its original glyphs stay on one line. PDFium can repeat
// the same ActualText mark for each overprinted component. Compare every
// component against the first before emitting that cluster exactly once.
function extendClusterLine(runtime, text, scratch, choice, anchor) {
  const { quad } = choice.lines[0];
  let end = choice.start + choice.count, edge = quad.upperRight.x;
  const marks = new Map();
  let raw = '', suffix = '';
  while (end < choice.charCount && end - choice.start < replacementCharacterLimit) {
    const code = runtime._FPDFText_GetUnicode(text, end);
    if (code === 10 || code === 13) break;
    if (!code || code > 0x10ffff) return;
    const char = String.fromCodePoint(code);
    if (!/[\p{Script=Khmer} 0-9.,%]/u.test(char)) return;
    if (runtime._FPDFText_IsGenerated(text, end) !== 0) {
      if (char !== ' ') return;
      end++;
      continue;
    }
    const object = runtime._FPDFText_GetTextObject(text, end);
    if (!object || !runtime._FPDFText_GetCharOrigin(text, end, scratch, scratch + 8)) return;
    const [x, y] = runtime.HEAPF64.subarray(scratch / 8, scratch / 8 + 2);
    if (Math.abs(y - anchor.y) > .38 * anchor.size || Math.abs(x - edge) > 1.4 * anchor.size) return;
    const bounds = nativeCharBounds(runtime, text, end, scratch);
    if (!bounds || bounds[0] < quad.upperLeft.x || bounds[2] - edge > anchor.size * 1.5) return;
    edge = Math.max(edge, bounds[2]);
    raw += char;
    const mark = runtime._FPDFPageObj_GetMark(object, 0);
    if (mark) {
      if (!marks.has(mark)) marks.set(mark, new Map());
      const components = marks.get(mark);
      components.set(object, (components.get(object) ?? '') + char);
      if (components.size === 1) suffix += char;
    } else suffix += char;
    end++;
  }
  if (!suffix || end - choice.start >= replacementCharacterLimit) return;
  for (const components of marks.values()) if (new Set(components.values()).size !== 1) return;
  const extended = { ...quad, upperRight: { ...quad.upperRight, x: edge }, lowerRight: { ...quad.lowerRight, x: edge } };
  return { choice: { ...choice, expanded: true, keepStyle: true, verifyQuote: true, old: choice.old + raw,
    count: end - choice.start, lines: [{ quad: extended }] }, suffix };
}

// A word can grow into unused space at the end of its line. Include the
// suffix in the verified rewrite only while it is on the same baseline,
// in reading order and unambiguously part of the same line. A tab, a
// second column, a style change or another writing direction ends the run.
export function extendTextLine(runtime, bytes, choice, anchor) {
  const { start, count, charCount } = choice;
  const { quad, rtl } = choice.lines[0];
  if (!choice.old || anchor.tag || Math.abs(anchor.angle) > .001) return;
  if (rtl && /\p{Script=Arabic}/u.test(choice.old)) return extendRtlLine(runtime, bytes, choice, anchor);
  if (choice.ranges) return;
  return inNativeDocument(runtime, bytes, choice.index, (_, page) => withNativeTextPage(runtime, page, (text, scratch) => {
    if (/\p{Script=Khmer}/u.test(choice.old)) return extendClusterLine(runtime, text, scratch, choice, anchor);
    let suffix = '', end = start + count, edge = rtl ? quad.upperLeft.x : quad.upperRight.x;
    while (end < charCount && end - start < replacementCharacterLimit) {
      const code = runtime._FPDFText_GetUnicode(text, end);
      if (!code || code > 0x10ffff) return;
      const char = String.fromCodePoint(code);
      if (/^\s$/u.test(char) && char !== ' ') break;
      if (!suffix && /[\p{L}\p{N}\p{M}]/u.test(char)) return;
      if (runtime._FPDFText_IsGenerated(text, end) !== 0) {
        if (char !== ' ') return;
      } else {
        if (!runtime._FPDFText_GetCharOrigin(text, end, scratch, scratch + 8) ||
            Math.abs(runtime.HEAPF64[scratch / 8 + 1] - anchor.y) > .15 ||
            !runtime._FPDFText_GetLooseCharBox(text, end, scratch)) return;
        const [left, , right] = runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 3);
        // Several Unicode code points may describe one glyph.
        const sameGlyph = rtl ? right > edge && left === edge : left < edge && right === edge;
        const gap = sameGlyph ? 0 : rtl ? edge - right : left - edge;
        if (!Number.isFinite(gap) || gap < -.33 * anchor.size || gap > anchor.size || !(right > left)) return;
        edge = rtl ? left : right;
      }
      suffix += char;
      end++;
    }
    if (end - start >= replacementCharacterLimit || / {3}/u.test(suffix)) return;
    const extended = Object.fromEntries(Object.entries(quad).map(([key, point]) =>
      [key, key.endsWith(rtl ? 'Left' : 'Right') ? { ...point, x: edge } : point]));
    return { choice: { ...choice, expanded: true, keepStyle: true, verifyQuote: true, old: choice.old + suffix,
      count: end - start, lines: [{ quad: extended, rtl }] }, suffix };
  }));
}

export function openLineWidth(page, anchor) {
  const { bounds: [left, , right] } = displayedPageFrame(page);
  const clip = anchor.sourceClip;
  const start = clip ? Math.max(left, clip[0]) : left;
  const end = clip ? Math.min(right, clip[0] + clip[2]) : right;
  return (anchor.rtl ? anchor.x + anchor.width - start : end - anchor.x) - .75;
}

export function verifyExpandedLine(runtime, cleared, pdf, index, placement) {
  const page = pdf.getPage(index), frame = displayedPageFrame(page);
  const { size, advance, x, y } = placement;
  const box = affineBounds(frame.transform, [x, y - size * .25, x + advance, y + size * .85]);
  const [left, bottom, right, top] = box;
  const occupied = 'The new text does not fit these lines. Shorten it or select more of this paragraph.';
  if (left < 0 || right > frame.width || bottom < 0 || top > frame.height) throw new Error(occupied);
  assertTextPlacementSpace(runtime, cleared, pdf, index, frame, [box], { annotations: occupied, content: occupied });
  return { x: Math.max(0, left - 36), y: Math.max(0, frame.height - top - 24),
    width: right - left + 72, height: Math.max(70, top - bottom + 48) };
}
