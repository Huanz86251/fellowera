import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { clearNativeTextQuads, nativeGlyphKeys, nativeGlyphs, pageObjects, saveNativePdf, withNativePage, withNativePdf } from './edit/native-text-edit.js';
import { spreadBoundary } from './spread-plan.js';

const formObject = 5;
const fingerprint = (points) => bytesToHex(sha256(utf8ToBytes(nativeGlyphKeys(points))));
const replacementTextKey = new TextEncoder().encode('ActualText\0');
const unreadableMarks = 'The marked content could not be verified. Keep this page together.';

function formParents(runtime, objects) {
  const parents = new Map(), pending = objects.map((object) => [object, 0]);
  while (pending.length) {
    const [object, parent] = pending.pop();
    if (parents.size >= 60_000 || parents.has(object)) throw new Error('The spread contains too many nested drawing objects.');
    parents.set(object, parent);
    if (runtime._FPDFPageObj_GetType(object) !== formObject) continue;
    const count = runtime._FPDFFormObj_CountObjects(object);
    if (count < 0 || pending.length + count > 60_000) throw new Error('The spread contains too many nested drawing objects.');
    for (let index = 0; index < count; index++) pending.push([runtime._FPDFFormObj_GetObject(object, index), object]);
  }
  return parents;
}

function markedText(runtime, object, parents) {
  for (let current = object; current; current = parents.get(current)) {
    if (runtime._FPDFPageObj_CountMarks(current)) return true;
  }
  return false;
}

function hasReplacementText(runtime, page, key) {
  const seen = new Set();
  for (const object of formParents(runtime, pageObjects(runtime, page)).keys()) {
    const count = runtime._FPDFPageObj_CountMarks(object);
    if (count < 0) throw new Error(unreadableMarks);
    for (let index = 0; index < count; index++) {
      const mark = runtime._FPDFPageObj_GetMark(object, index);
      if (!mark) throw new Error(unreadableMarks);
      if (seen.has(mark)) continue;
      seen.add(mark);
      const parameters = runtime._FPDFPageObjMark_CountParams(mark);
      if (parameters < 0) throw new Error(unreadableMarks);
      // Zero is UNKNOWN. A valid mark with no matching property also returns zero.
      if (parameters && runtime._FPDFPageObjMark_GetParamValueType(mark, key) !== 0) return true;
    }
  }
  return false;
}

function visitSpreadGlyphs(runtime, page, { axis, point, forward }, visit) {
  nativeGlyphs(runtime, page, (glyph, text, scratch) => {
    if (!runtime._FPDFText_GetCharBox(text, glyph.index, scratch, scratch + 8, scratch + 16, scratch + 24)) {
      throw new Error('A text position could not be read.');
    }
    const start = scratch / 8 + axis * 2;
    const [low, high] = runtime.HEAPF64.subarray(start, start + 2);
    if (!Number.isFinite(low) || !Number.isFinite(high)) throw new Error('A text position could not be read.');
    if (low < point - .35 && high > point + .35) throw new Error('The cut crosses a character. Move the line into the space between pages.');
    const side = ((low + high) / 2 < point) === forward ? 0 : 1;
    visit(side, glyph, text, low, high);
  });
}

function readSpreadText(runtime, page, boxes) {
  const halves = [[], []];
  visitSpreadGlyphs(runtime, page, spreadBoundary(boxes), (side, glyph) => halves[side].push(glyph));
  return halves.map(fingerprint);
}

function clearHalf(runtime, page, boxes, half) {
  const { axis, point, forward } = spreadBoundary(boxes);
  const removed = new Set(), retained = new Set();
  let minimum = Math.min(boxes[0][axis], boxes[1][axis]);
  let maximum = Math.max(boxes[0][axis + 2], boxes[1][axis + 2]);
  visitSpreadGlyphs(runtime, page, { axis, point, forward }, (side, glyph, text, low, high) => {
    const object = runtime._FPDFText_GetTextObject(text, glyph.index);
    if (!object) throw new Error('The page text could not be matched to its drawing.');
    if (side === half) retained.add(object);
    else { removed.add(object); minimum = Math.min(minimum, low); maximum = Math.max(maximum, high); }
  });
  if (!removed.size) return false;
  const objects = pageObjects(runtime, page), parents = formParents(runtime, objects);
  const mixed = new Set();
  for (const object of removed) {
    const parent = parents.get(object);
    if (parent === undefined || markedText(runtime, object, parents)) throw new Error('The spread contains structured text that cannot be separated safely.');
    if (retained.has(object)) {
      if (parent) throw new Error('One drawing contains text on both sides of the cut. Adjust the cut or keep this spread together.');
      mixed.add(object);
      continue;
    }
    const ok = parent ? runtime._FPDFFormObj_RemoveObject(parent, object) : runtime._FPDFPage_RemoveObject(page, object);
    if (!ok) throw new Error('A text object could not be separated.');
    runtime._FPDFPageObj_Destroy(object);
  }
  if (mixed.size) {
    const i = 1 - axis;
    const across = Math.max(...boxes.map((box) => Math.abs(box[i])), ...boxes.map((box) => Math.abs(box[i + 2]))) + 20_000;
    const box = [-across, -across, across, across];
    if (forward === (half === 0)) { box[axis] = point; box[axis + 2] = maximum + 1; }
    else { box[axis] = minimum - 1; box[axis + 2] = point; }
    const [left, bottom, right, top] = box;
    clearNativeTextQuads(runtime, page, pageObjects(runtime, page), mixed, [[left, top, right, top, left, bottom, right, bottom]]);
  } else if (!runtime._FPDFPage_GenerateContent(page)) throw new Error('The separated text could not be saved.');
  return true;
}

export function isolateSpreadText(runtime, bytes, copies) {
  const expected = new Map();
  const rewritten = withNativePdf(runtime, bytes, (document) => {
    // Collect both halves from the untouched document before editing any page.
    const key = runtime._malloc(replacementTextKey.length);
    if (!key) throw new Error(unreadableMarks);
    try {
      runtime.HEAPU8.set(replacementTextKey, key);
      for (const { index, boxes, source } of copies) {
        if (expected.has(source)) continue;
        let halves;
        try {
          // An ActualText mark can carry logical text even if PDFium exposes no glyphs.
          halves = withNativePage(runtime, document, index, (page) =>
            hasReplacementText(runtime, page, key) ? null : readSpreadText(runtime, page, boxes));
        } catch (issue) { throw new Error('Page ' + source + ': ' + issue.message); }
        if (!halves) throw new DOMException('Page ' + source +
          ': The spread contains replacement text that cannot be split safely. Keep this page together.', 'SpreadReplacementTextError');
        expected.set(source, halves);
      }
    } finally { runtime._free(key); }
    let changed = false;
    for (const { index, boxes, half, source } of copies) {
      try {
        if (withNativePage(runtime, document, index, (page) => clearHalf(runtime, page, boxes, half))) changed = true;
      } catch (issue) { throw new Error('Page ' + source + ': ' + issue.message); }
    }
    return changed ? saveNativePdf(runtime, document) : bytes;
  });
  if (rewritten === bytes) return bytes;
  withNativePdf(runtime, rewritten, (document) => {
    for (const { index, half, source } of copies) {
      const retained = withNativePage(runtime, document, index, (page) => fingerprint(nativeGlyphs(runtime, page).position));
      const matches = retained === expected.get(source)[half];
      if (!matches) throw new Error('Page ' + source + ': the resulting text could not be verified. Adjust the cut or keep the page together.');
    }
  });
  return rewritten;
}
