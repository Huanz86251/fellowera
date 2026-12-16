import { StandardFontEmbedder } from 'pdf-lib';
import { pdfRectangle } from '../page-objects.js';
import { isStandardPdfFont } from '../pdf-text-layout.js';
import { annotationEntries, tagValue } from '../tagged-page-objects.js';
import { nativeEditableTextObject, nativeTextStyle, withNativePage, withNativePdf, withNativeTextPage } from './native-text-edit.js';
import { replacementCharacterLimit } from './replacement.js';

// Reflow only a contiguous, uniformly spaced text object. It is safe to
// close a gap within it, never across a column, link or positioned label.
// All characters of the expanded run are verified again after saving.
function reflowRun(runtime, text, scratch, choices, annotations) {
  const first = choices[0], { charCount } = first;
  const object = nativeEditableTextObject(runtime, text, first.start);
  if (!object || first.lines.length !== 1 || choices.some((choice) => choice.charCount !== charCount ||
      choice.lines.length !== 1 || choice.count !== choice.old.length || !/^[\x20-\x7e]+$/u.test(choice.wording))) return;
  const { family, size } = nativeTextStyle(runtime, text, first.start, scratch);
  if (!isStandardPdfFont(family) || !runtime._FPDFPageObj_GetMatrix(object, scratch) ||
      ![1, 0, 0, 1].every((value, index) => runtime.HEAPF32[scratch / 4 + index] === value)) return;
  const font = StandardFontEmbedder.for(family);
  const width = (word) => [...word].reduce((total, char) => total + font.widthOfTextAtSize(char, size), 0);
  const belongs = (i) => i >= 0 && i < charCount && runtime._FPDFText_GetTextObject(text, i) === object;
  let start = first.start, end = start;
  while (belongs(start - 1) && end - start <= replacementCharacterLimit) start--;
  while (belongs(end) && end - start <= replacementCharacterLimit) end++;
  if (end - start > replacementCharacterLimit || !runtime._FPDFText_GetLooseCharBox(text, start, scratch) ||
      !runtime._FPDFText_GetLooseCharBox(text, end - 1, scratch + 16)) return;
  const [left, top, , bottom, , , right] = runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 8);
  if (!(right > left && top > bottom) || annotations.some((box) => !box ||
      box[0] < right && box[2] > left && box[1] < top && box[3] > bottom)) return;
  if (!runtime._FPDFText_GetCharOrigin(text, start, scratch, scratch + 8)) return;
  const [x, y] = runtime.HEAPF64.subarray(scratch / 8, scratch / 8 + 2);
  let old = '', offset = x;
  for (let i = start; i < end; i++) {
    const code = runtime._FPDFText_GetUnicode(text, i);
    if (code < 32 || code > 126 || runtime._FPDFText_IsGenerated(text, i) ||
        !runtime._FPDFText_GetCharOrigin(text, i, scratch, scratch + 8) ||
        Math.abs(runtime.HEAPF64[scratch / 8] - offset) > .03 || Math.abs(runtime.HEAPF64[scratch / 8 + 1] - y) > .01) return;
    old += String.fromCharCode(code);
    offset += width(old.at(-1));
  }
  if (old !== old.trim() || Math.abs(offset - right) > .05) return;
  let previous = start, wording = '';
  for (const choice of choices) {
    const { upperLeft, upperRight } = choice.lines[0].quad;
    if (choice.start < previous || choice.start + choice.count > end ||
        old.slice(choice.start - start, choice.start - start + choice.count) !== choice.old ||
        width(choice.wording) > width(choice.old) + .001 ||
        Math.abs(x + width(old.slice(0, choice.start - start)) - upperLeft.x) > .5 ||
        Math.abs(upperRight.y - top) > .5 || Math.abs(upperRight.x - upperLeft.x - width(choice.old)) > .5) return;
    wording += old.slice(previous - start, choice.start - start) + choice.wording;
    previous = choice.start + choice.count;
  }
  wording += old.slice(previous - start);
  if (width(wording) >= width(old) - .1 || choices.length === 1 && previous === end) return;
  const quad = { upperLeft: { x: left, y: top }, upperRight: { x: right, y: top },
    lowerLeft: { x: left, y: bottom }, lowerRight: { x: right, y: bottom } };
  return { ...first, start, count: end - start, old, wording, lines: [{ quad }] };
}

export function reflowBatchMatches(runtime, bytes, groups, pages) {
  return withNativePdf(runtime, bytes, (document) => groups.map(({ index, choices }) => {
    const annotations = annotationEntries(pages[index]).map(({ dict }) => pdfRectangle(tagValue(dict, 'Rect')));
    const runs = withNativePage(runtime, document, index, (page) => withNativeTextPage(runtime, page, (text, scratch) => {
      const objects = new Map();
      const charCount = runtime._FPDFText_CountChars(text);
      for (const choice of choices) {
        const key = choice.charCount === charCount && choice.start >= 0 && choice.start < charCount &&
          runtime._FPDFText_GetTextObject(text, choice.start);
        if (!objects.has(key)) objects.set(key, []);
        objects.get(key).push(choice);
      }
      return [...objects].flatMap(([object, selected]) => {
        if (!object) return selected;
        try {
          selected.sort((a, b) => a.start - b.start);
          return reflowRun(runtime, text, scratch, selected, annotations) ?? selected;
        } catch { return selected; }
      });
    }));
    return { index, choices: runs };
  }));
}
