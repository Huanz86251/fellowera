const textFill = 0;
const fullRewrite = 2;
const unsupportedText = 'This selection contains styled, hidden or tagged content that cannot be changed safely.';
const retainedOriginTolerance = .001;
const retainedOriginOffsets = [-retainedOriginTolerance, retainedOriginTolerance];

export class ReplacementOrderUnavailable extends Error {}

export function withNativeTextPage(runtime, page, action) {
  const text = runtime._FPDFText_LoadPage(page);
  if (!text) throw new Error('The current page text could not be read.');
  const scratch = runtime._malloc(32);
  try { return action(text, scratch); }
  finally { runtime._free(scratch); runtime._FPDFText_ClosePage(text); }
}

export function nativeGlyphs(runtime, page, visit, { spacesOnly = false } = {}) {
  return withNativeTextPage(runtime, page, (text, scratch) => {
    const count = runtime._FPDFText_CountChars(text);
    if (count < 0 || count > 80_000) throw new Error('This page exceeds the local text editing limit.');
    const position = [];
    for (let index = 0; index < count; index += 1) {
      const code = runtime._FPDFText_GetUnicode(text, index);
      const matches = spacesOnly ? code === 32 : code && code <= 0x10FFFF && !/\s/u.test(String.fromCodePoint(code));
      if (!matches || runtime._FPDFText_IsGenerated(text, index) !== 0) continue;
      const [x, y] = nativeOrigin(runtime, text, index, scratch);
      const discretionary = code === 2 && runtime._FPDFText_IsHyphen(text, index) === 1;
      const character = { code, index, x, y, discretionary, key: glyphKey(discretionary ? 45 : code, x, y) };
      position.push(character);
      visit?.(character, text, scratch);
    }
    return { count, position };
  });
}

function nativeOrigin(runtime, text, index, scratch) {
  if (!runtime._FPDFText_GetCharOrigin(text, index, scratch, scratch + 8)) throw new Error('The position of a source character could not be read.');
  const position = runtime.HEAPF64.subarray(scratch / 8, scratch / 8 + 2);
  if (!position.every(Number.isFinite)) throw new Error('The source contains an invalid text position.');
  return position;
}

const glyphKey = (code, x, y) => `${code}:${Math.round(x * 100)}:${Math.round(y * 100)}`;

function sourceSpace(runtime, text, index, count, object, scratch, literal) {
  if (index < 0 || index >= count || runtime._FPDFText_GetUnicode(text, index) !== 32 ||
      runtime._FPDFText_GetTextObject(text, index) !== object) return false;
  if (runtime._FPDFText_IsGenerated(text, index) === 1) return true;
  return literal && glyphKey(32, ...nativeOrigin(runtime, text, index, scratch));
}

function restoreTagSpaces(runtime, page, anchors) {
  if (!anchors.some(({ spaceBefore, spaceAfter }) => typeof spaceBefore === 'string' || typeof spaceAfter === 'string')) return;
  const { position } = nativeGlyphs(runtime, page, undefined, { spacesOnly: true });
  const retained = new Set(position.map(({ key }) => key));
  const restore = (key) => {
    if (typeof key !== 'string') return key;
    if (retained.has(key)) return false;
    retained.add(key);
    return true;
  };
  for (const anchor of anchors) {
    anchor.spaceBefore = restore(anchor.spaceBefore);
    anchor.spaceAfter = restore(anchor.spaceAfter);
  }
}

export function openNativePdf(runtime, bytes, password) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const buffer = runtime._malloc(data.length);
  if (!buffer) throw new Error('The native PDF reader is out of memory.');
  const secret = password ? new TextEncoder().encode(password + '\0') : null;
  let credential = 0;
  let document;
  try {
    runtime.HEAPU8.set(data, buffer);
    if (secret) {
      credential = runtime._malloc(secret.length);
      if (!credential) throw new Error('The native PDF reader is out of memory.');
      runtime.HEAPU8.set(secret, credential);
    }
    document = runtime._FPDF_LoadMemDocument64(buffer, data.length, credential);
    if (!document) throw new Error('The PDF could not be opened for a text edit.');
    return { document, close() { runtime._FPDF_CloseDocument(document); runtime._free(buffer); } };
  } catch (issue) {
    runtime._free(buffer);
    throw issue;
  } finally {
    if (credential) {
      runtime.HEAPU8.fill(0, credential, credential + secret.length);
      runtime._free(credential);
    }
    secret?.fill(0);
  }
}

export function withNativePdf(runtime, bytes, action) {
  const source = openNativePdf(runtime, bytes);
  try { return action(source.document); }
  finally { source.close(); }
}

export function withNativePage(runtime, document, index, action) {
  const page = runtime._FPDF_LoadPage(document, index);
  if (!page) throw new Error('The current PDF page could not be opened.');
  try { return action(page); }
  finally { runtime._FPDF_ClosePage(page); }
}

export function inNativeDocument(runtime, bytes, index, action) {
  return withNativePdf(runtime, bytes, (document) => withNativePage(runtime, document, index, (page) => action(document, page)));
}

function describeLine({ quad }) {
  const { upperLeft: start, upperRight: end, lowerLeft, lowerRight } = quad;
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  const height = Math.hypot(lowerLeft.x - start.x, lowerLeft.y - start.y);
  const along = { x: (end.x - start.x) / length, y: (end.y - start.y) / length };
  const down = { x: (lowerLeft.x - start.x) / height, y: (lowerLeft.y - start.y) / height };
  const coordinate = (point, axis) => (point.x - start.x) * axis.x + (point.y - start.y) * axis.y;
  const includes = (point, tolerance = 0) => {
    const x = coordinate(point, along);
    const y = coordinate(point, down);
    return x >= -.3 - tolerance && x <= length + .3 + tolerance && y >= -.8 - tolerance && y <= height + .8 + tolerance;
  };
  // The eraser counts edge intersections, including overhangs from neighboring punctuation.
  // Inset both ends along the baseline, retaining at least half of even a single narrow glyph.
  const shift = (point, amount) => [point.x + along.x * amount, point.y + along.y * amount];
  const inset = Math.min(height * .05, length / 4);
  // Project the nearest edge of each neighboring ink box onto the baseline.
  // Italic punctuation can extend well inside the loose selection bounds.
  const inkEdge = ([x1, y1, x2, y2], extreme) =>
    extreme((x1 - start.x) * along.x, (x2 - start.x) * along.x) +
    extreme((y1 - start.y) * along.y, (y2 - start.y) * along.y);
  const eraseQuad = (bounds, previous, following) => {
    // A font without measurable ink can leave only the origin available for erasure.
    const measurable = bounds && Math.min(bounds[2] - bounds[0], bounds[3] - bounds[1]) >= inset;
    const left = measurable ? inset : -.23;
    const right = measurable ? inset : Math.min(.23, length / 4);
    const from = measurable && previous ? Math.max(left, inkEdge(previous, Math.max) + .01) : left;
    const to = measurable && following ? Math.max(right, length - inkEdge(following, Math.min) + .01) : right;
    // Overlapping neighbors can leave no gap. Keep the original cut and let glyph verification decide.
    const quad = (a, b) => [...shift(start, a), ...shift(end, -b), ...shift(lowerLeft, a), ...shift(lowerRight, -b)];
    return from + to < length ? quad(from, to) : quad(left, right);
  };
  return { eraseQuad,
    length, angle: Math.atan2(along.y, along.x) * 180 / Math.PI, includes,
    offset: (point) => coordinate(point, along), below: (point) => coordinate(point, down) };
}

export function nativeTextStyle(runtime, text, index, scratch) {
  const size = runtime._FPDFText_GetFontSize(text, index);
  if (!Number.isFinite(size) || size <= 0 || size > 180 ||
    !runtime._FPDFText_GetFillColor(text, index, scratch, scratch + 4, scratch + 8, scratch + 12)) {
    throw new Error('The selected text style could not be read.');
  }
  const [red, green, blue, alpha] = runtime.HEAPU32.subarray(scratch / 4, scratch / 4 + 4);
  if (alpha !== 255) throw new Error('This text uses transparency. Select opaque page text to edit it.');
  const nameBuffer = runtime._malloc(256);
  try {
    const length = runtime._FPDFText_GetFontInfo(text, index, nameBuffer, 256, scratch);
    const family = length > 0 && length <= 256 ? new TextDecoder().decode(runtime.HEAPU8.subarray(nameBuffer, nameBuffer + length - 1)) : '';
    return { size, color: [red / 255, green / 255, blue / 255], family };
  } finally { runtime._free(nameBuffer); }
}

export function nativeCharBounds(runtime, text, index, scratch) {
  if (!runtime._FPDFText_GetCharBox(text, index, scratch, scratch + 8, scratch + 16, scratch + 24)) return null;
  const [left, right, bottom, top] = runtime.HEAPF64.subarray(scratch / 8, scratch / 8 + 4);
  return [left, bottom, right, top];
}

export function readNativeGlyphBoxes(runtime, page) {
  const boxes = [];
  nativeGlyphs(runtime, page, ({ code, index, x, y, discretionary }, text, scratch) => {
    const bounds = nativeCharBounds(runtime, text, index, scratch);
    if (bounds?.every(Number.isFinite)) boxes.push({ value: String.fromCodePoint(discretionary ? 45 : code), origin: [x, y], bounds });
  });
  return boxes;
}

export function nativeEditableTextObject(runtime, text, index, allowMarked = false) {
  const object = runtime._FPDFText_GetTextObject(text, index);
  return object && runtime._FPDFTextObj_GetTextRenderMode(object) === textFill &&
    (allowMarked || runtime._FPDFPageObj_CountMarks(object) === 0) ? object : null;
}

function sourceTextClip(runtime, object, scratch) {
  const clip = runtime._FPDFPageObj_GetClipPath(object);
  if (!clip) return null;
  const paths = runtime._FPDFClipPath_CountPaths(clip);
  // The parser may remove a redundant vector clip. Zero paths can also mean a text clipping mask.
  if (paths === -1) return undefined;
  if (paths !== 1) return null;
  const count = runtime._FPDFClipPath_CountPathSegments(clip, 0);
  if (count !== 4 && count !== 5) return null;
  const points = [];
  for (let index = 0; index < count; index++) {
    const segment = runtime._FPDFClipPath_GetPathSegment(clip, 0, index);
    if (!segment || runtime._FPDFPathSegment_GetType(segment) !== (index ? 0 : 2) ||
        Boolean(runtime._FPDFPathSegment_GetClose(segment)) !== (index === count - 1) ||
        !runtime._FPDFPathSegment_GetPoint(segment, scratch, scratch + 4)) return null;
    points.push([...runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 2)]);
  }
  if (count === 5 && points.pop().some((value, index) => value !== points[0][index])) return null;
  const x = [...new Set(points.map(([left]) => left))].sort((a, b) => a - b);
  const y = [...new Set(points.map(([, bottom]) => bottom))].sort((a, b) => a - b);
  if (x.length !== 2 || y.length !== 2 || ![...x, ...y].every(Number.isFinite) ||
      new Set(points.map((point) => point.join(','))).size !== 4 || points.some(([left, bottom], index) => {
        const [nextLeft, nextBottom] = points[(index + 1) % 4];
        return left !== nextLeft && bottom !== nextBottom;
      })) return null;
  return [x[0], y[0], x[1] - x[0], y[1] - y[0]];
}

const sameTextClip = (left, right) => left === right || left && right && left.every((value, index) => value === right[index]);

function resolvedTextClip(runtime, object, scratch, inspectSource) {
  const native = sourceTextClip(runtime, object, scratch);
  if (native === null) return null;
  const matrix = runtime._FPDFPageObj_GetMatrix(object, scratch) && [...runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 6)];
  const bounds = runtime._FPDFPageObj_GetBounds(object, scratch, scratch + 4, scratch + 8, scratch + 12) &&
    [...runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 4)];
  return inspectSource(matrix, bounds, native);
}

export function saveNativePdf(runtime, document) {
  const scratch = runtime._malloc(4);
  let buffer;
  try {
    runtime.HEAPU32[scratch / 4] = 0;
    buffer = runtime._EPDF_SaveDocumentToOwnedBuffer(document, fullRewrite, scratch);
    const length = runtime.HEAPU32[scratch / 4];
    if (!buffer || !length) throw new Error('The rewritten PDF could not be saved.');
    return runtime.HEAPU8.slice(buffer, buffer + length);
  } finally {
    if (buffer) runtime._EPDF_FreeBuffer(buffer);
    runtime._free(scratch);
  }
}

export const nativeGlyphKeys = (points) => points.map(({ key }) => key).sort().join(';');

export function pageObjects(runtime, page) {
  const count = runtime._FPDFPage_CountObjects(page);
  if (count < 0 || count > 60_000) throw new Error('This page exceeds the local object editing limit.');
  return Array.from({ length: count }, (_, index) => runtime._FPDFPage_GetObject(page, index));
}

export function clearNativeTextQuads(runtime, page, objects, selected, quads, prepare) {
  const restored = [];
  const scratch = runtime._malloc(quads.length * 32);
  try {
    // Preserve neighboring objects when the native text rewrite intersects their artwork.
    for (const object of objects) {
      if (!selected.size || selected.has(object)) continue;
      if (!runtime._FPDFPageObj_GetIsActive(object, scratch)) throw new Error('The page object state could not be read.');
      if (!runtime.HEAP32[scratch / 4]) continue;
      if (!runtime._FPDFPageObj_SetIsActive(object, 0)) throw new Error('A neighboring page object could not be protected.');
      restored.push(object);
    }
    runtime.HEAPF32.set(quads.flat(), scratch / 4);
    if (selected.size && !runtime._EPDFText_RedactInQuads(page, scratch, quads.length, 0, 0)) throw new Error('The source text could not be cleared.');
    if (restored.some((object) => !runtime._FPDFPageObj_SetIsActive(object, 1))) {
      throw new Error('The original page graphics could not be restored.');
    }
    prepare?.();
    if (!runtime._FPDFPage_GenerateContent(page)) {
      throw new Error('The original page graphics could not be restored.');
    }
  } finally { runtime._free(scratch); }
}

function selectionError(choice, message) {
  const error = new Error(message);
  error.match = choice.id;
  throw error;
}

function emptyTextPosition(runtime, object) {
  const path = runtime._FPDFPageObj_CreateNewRect(0, 0, 1, 1);
  if (!path) throw new ReplacementOrderUnavailable();
  try {
    // Keep empty tagged positions addressable when a later edit reopens the page.
    if (!runtime._FPDFPath_SetDrawMode(path, object ? 1 : 0, 0) ||
        object && !runtime._FPDFPageObj_SetFillColor(path, 0, 0, 0, 0)) throw new ReplacementOrderUnavailable();
    if (object) {
      const count = runtime._FPDFPageObj_CountMarks(object);
      for (let index = 0; index < count; index += 1) {
        const mark = runtime._FPDFPageObj_GetMark(object, index);
        if (!mark || !runtime._FPDFPageObj_AddExistingMark(path, mark)) throw new ReplacementOrderUnavailable();
      }
    }
    return path;
  } catch (error) {
    runtime._FPDFPageObj_Destroy(path);
    throw error;
  }
}

function markReplacementOrder(runtime, page, before, after, anchors, taggedPositions) {
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16).padStart(8, '0')).join('');
  const prefix = 'StrataTextPosition' + id + '_';
  const objects = new Map();
  for (const object of [...anchors.map((anchor) => anchor.object), ...taggedPositions.keys()]) {
    if (!objects.has(object)) objects.set(object, prefix + objects.size);
  }
  const live = new Map(after.map((object, index) => [object, index]));
  const room = prefix.length + 12;
  const offset = Math.ceil(room / 4) * 4;
  const buffer = runtime._malloc(offset + 4);
  const state = buffer + offset;
  const slots = new Map();
  let next = after.length;
  try {
    for (let index = before.length - 1; index >= 0; index -= 1) {
      const object = before[index], position = live.get(object);
      if (position !== undefined) next = position;
      const marker = objects.get(object);
      if (!marker) continue;
      runtime.stringToUTF8(marker, buffer, room);
      if (position !== undefined && !runtime._FPDFPageObj_GetIsActive(object, state)) {
        throw new ReplacementOrderUnavailable();
      }
      const retained = position !== undefined && runtime.HEAP32[state / 4] !== 0;
      const tagged = taggedPositions.has(object);
      if (retained) {
        if (!runtime._FPDFPageObj_AddMark(object, buffer)) throw new ReplacementOrderUnavailable();
      } else {
        // A fully erased object still has a position relative to surrounding graphics.
        const path = taggedPositions.get(object) ?? emptyTextPosition(runtime);
        if (!runtime._FPDFPageObj_AddMark(path, buffer) || !runtime._FPDFPage_InsertObjectAtIndex(page, path, next)) {
          if (!tagged) runtime._FPDFPageObj_Destroy(path);
          throw new ReplacementOrderUnavailable();
        }
        taggedPositions.delete(object);
      }
      slots.set(marker, { retained, tagged });
    }
    for (const anchor of anchors) {
      anchor.order = { marker: objects.get(anchor.object), x: anchor.x, y: anchor.y, index: anchor.sourceIndex };
    }
    return { prefix, slots };
  } finally { runtime._free(buffer); }
}

function formattingRange(runtime, page, choice, region) {
  const { count: charCount, position } = nativeGlyphs(runtime, page);
  const glyphs = position.filter((point) => region.includes(point));
  if (!glyphs.length || glyphText(glyphs) !== choice.old.replace(/\s/gu, '')) {
    selectionError(choice, 'The text selection changed. Select it again.');
  }
  // The search reader and the raw glyph order can count generated line breaks differently on rotated pages.
  const start = glyphs[0].index;
  return { ...choice, start, count: glyphs.at(-1).index - start + 1, charCount };
}

// Only a contiguous word with a real suffix in the same object can reuse the
// redactor's relative TJ displacement. Keep its measured advance for verification.
function relativeWord(runtime, text, object, range, anchor, scratch) {
  const end = range.start + range.count;
  const song = anchor.family === 'STSong-Light';
  if ((!song && anchor.family !== 'Helvetica-Oblique') || anchor.sourceIndex !== range.start || end >= range.edit.choice.charCount) return;
  const inferred = runtime._FPDFText_IsGenerated(text, end) === 1;
  if (song && !inferred) return;
  let word = '';
  const sameObject = (index) => runtime._FPDFText_GetTextObject(text, index) === object;
  for (let i = range.start; i < end; i++) {
    if (runtime._FPDFText_IsGenerated(text, i) !== 0 || !sameObject(i)) return;
    const code = runtime._FPDFText_GetUnicode(text, i);
    const valid = song ? code >= 0x4e00 && code <= 0x9fa5 : code <= 127 && /[a-zA-Z0-9]/u.test(String.fromCharCode(code));
    if (!valid) return;
    word += String.fromCharCode(code);
  }
  // A previous shortening can leave a generated space exactly on the suffix.
  // Its original TJ adjustment must also be verified before writing in place.
  const suffix = inferred ? end + 1 : end;
  if (suffix >= range.edit.choice.charCount || !sameObject(suffix) ||
      runtime._FPDFText_IsGenerated(text, suffix) !== 0) return;
  const [x, y] = nativeOrigin(runtime, text, suffix, scratch);
  if (inferred) {
    if (!sameObject(end) || runtime._FPDFText_GetUnicode(text, end) !== 32 || runtime._FPDFText_GetUnicode(text, suffix) === 32) return;
    const [left, bottom] = nativeOrigin(runtime, text, end, scratch);
    if (Math.hypot(x - left, y - bottom) > .001) return;
  }
  if (Math.abs(y - anchor.y) <= .001 && x > anchor.x) return { word, advance: x - anchor.x, inferred };
}

// A printed line can contain /ActualText around a single ligature or
// grapheme. Leave untouched spans intact, including their alternate reading.
// Rebind the changed portion only after checking all visible source glyphs.
export function isolateMarkedLineEdit(runtime, bytes, choice, replacement) {
  const { old, lines, start, count, index } = choice;
  if (!old || lines.length !== 1 || choice.expanded || choice.ranges || shapedScript.test(old) || choice.paragraph || choice.formatStyle || !replacement ||
      /[\r\n]/u.test(old + replacement) || old === replacement) return;
  const region = describeLine(lines[0]);
  if (Math.abs(region.angle) > .001) return;
  const original = Array.from(old), next = Array.from(replacement);
  let prefix = 0, suffix = 0;
  while (prefix < original.length && original[prefix] === next[prefix]) prefix++;
  while (prefix + suffix < Math.min(original.length, next.length) && original.at(-1 - suffix) === next.at(-1 - suffix)) suffix++;
  if (!prefix && !suffix) return;
  // Keep numbers and words together. In particular, a length change must
  // not insert or remove a single character in a fixed-width hole.
  const part = (char) => char && /[\p{L}\p{M}\p{N}.,]/u.test(char);
  while (prefix && part(original[prefix - 1]) && (part(original[prefix]) || part(next[prefix]))) prefix--;
  while (suffix && part(original.at(-suffix)) && (part(original.at(-1 - suffix)) || part(next.at(-1 - suffix)))) suffix--;
  const text = next.slice(prefix, next.length - suffix).join('');
  const nonSpace = (chars) => chars.filter((value) => !/\s/u.test(value)).length;
  const from = nonSpace(original.slice(0, prefix));
  const until = nonSpace(original.slice(0, original.length - suffix));
  if (!text || text !== text.trim() || from === until || !from && until === nonSpace(original)) return;
  return inNativeDocument(runtime, bytes, index, (_, page) => {
    const glyphs = [];
    let marked = false;
    const { count: charCount } = nativeGlyphs(runtime, page, (point, pageText, scratch) => {
      if (point.index < start || point.index >= start + count) return;
      const object = runtime._FPDFText_GetTextObject(pageText, point.index);
      const standaloneMark = object && runtime._FPDFPageObj_CountMarks(object) > 0 && runtime._FPDFPageObj_GetMarkedContentID(object) < 0;
      if (standaloneMark) marked = true;
      const bounds = runtime._FPDFText_GetLooseCharBox(pageText, point.index, scratch) &&
        [...runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 4)];
      glyphs.push({ ...point, bounds, standaloneMark });
    });
    if (!marked || charCount !== choice.charCount || glyphText(glyphs) !== (choice.rawOld ?? old).replace(/\s/gu, '') ||
        !glyphs.every((point) => region.includes(point))) return;
    let changed = glyphs.slice(from, until);
    const selected = original.slice(prefix, original.length - suffix).join('').replace(/\s/gu, '');
    if (choice.rawOld && glyphText(changed) !== selected) {
      // A duplicate overprinted cluster may precede the edited word.
      const full = glyphText(glyphs);
      const at = full.indexOf(selected);
      if (at < 0 || at !== full.lastIndexOf(selected)) return;
      const offset = Array.from(full.slice(0, at)).length;
      changed = glyphs.slice(offset, offset + Array.from(selected).length);
    }
    if (changed.some(({ standaloneMark }) => standaloneMark)) {
      selectionError(choice, 'This reading tag has shared or alternate text. Select another section.');
    }
    if (changed.some(({ bounds }) => !bounds || !bounds.every(Number.isFinite))) return;
    const [left, top, , bottom] = changed[0].bounds;
    const right = changed.at(-1).bounds[2];
    if (!(right > left && top > bottom)) return;
    const quad = { upperLeft: { x: left, y: top }, upperRight: { x: right, y: top },
      lowerLeft: { x: left, y: bottom }, lowerRight: { x: right, y: bottom } };
    return { text, glyphs: changed, choice: { ...choice, old: original.slice(prefix, original.length - suffix).join(''),
      start: changed[0].index, count: changed.at(-1).index - changed[0].index + 1,
      verifyQuote: true, keepStyle: true, lines: [{ ...lines[0], quad }] } };
  });
}

// Chrome and LibreOffice emit /Span with ActualText for one shaped
// cluster (including Latin ligatures), and /ReversedChars for RTL text.
// These are not structural tags. An edit must include the complete cluster,
// never only the visible base letter of an overprinted mark.
const shapedScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u0590-\u08ff\u0900-\u0eff\u1000-\u109f\u1780-\u17ff]/u;
function inlineMark(runtime, object, scratch, choice, clusters) {
  const marks = runtime._FPDFPageObj_CountMarks(object);
  if (marks > 2) return false;
  for (let i = 0; i < marks; i++) {
    const mark = runtime._FPDFPageObj_GetMark(object, i);
    if (!mark || !runtime._FPDFPageObjMark_GetName(mark, scratch, 28, scratch + 28)) return false;
    const length = runtime.HEAPU32[scratch / 4 + 7];
    if (length < 2 || length > 28) return false;
    const name = new TextDecoder('utf-16le').decode(runtime.HEAPU8.subarray(scratch, scratch + length - 2));
    const count = runtime._FPDFPageObjMark_CountParams(mark);
    if (i === 0 && name === 'ReversedChars' && count === 0 && choice.lines[0].rtl) continue;
    if (i !== marks - 1 || name !== 'Span' || count !== 1 || !(choice.paragraph || shapedScript.test(choice.old))) return false;
    runtime.stringToUTF8('ActualText', scratch, 12);
    if (runtime._FPDFPageObjMark_GetParamValueType(mark, scratch) !== 3) return false;
    clusters.add(mark);
  }
  return true;
}

function clearPageText(runtime, page, choices, keepOrder, readTags, readSourceClips, colorOnly) {
  const edits = choices.map((choice) => {
    const regions = choice.lines.map(describeLine);
    return {
      choice: choice.formatStyle ? formattingRange(runtime, page, choice, regions[0]) : choice,
      regions, quotes: choice.lines.map(() => []), anchors: new Array(choice.lines.length),
      ends: new Array(choice.lines.length), objects: new Set(), tags: [],
    };
  });
  const ranges = edits.flatMap((edit) => {
    const { start, count, paragraph, lines } = edit.choice;
    if (edit.choice.ranges && !paragraph) return edit.choice.ranges.map((range) => ({ ...range, edit }));
    return paragraph ? lines.map(({ range }, row) => ({ ...range, edit, row })) : [{ start, count, edit }];
  }).sort((a, b) => a.start - b.start);
  for (const [index, range] of ranges.entries()) {
    const { start, count, edit } = range;
    const previous = ranges[index - 1];
    if (!Number.isInteger(start) || !Number.isInteger(count) || start < 0 || count < 1 ||
        start + count > edit.choice.charCount || (previous && start < previous.start + previous.count)) {
      selectionError(edit.choice, 'The text selection changed. Select it again.');
    }
  }
  const objects = pageObjects(runtime, page);
  const topLevel = new Set(objects);
  const expected = [];
  const selected = new Set();
  const objectTags = new Map();
  const clusters = new Set();
  const objectClips = new Map();
  let inspectSourceClips;
  let tags;
  let active = 0;
  const before = nativeGlyphs(runtime, page, (point, text, scratch) => {
    while (ranges[active] && point.index >= ranges[active].start + ranges[active].count) active += 1;
    const range = ranges[active];
    if (!range || point.index < range.start) { expected.push(point); return; }
    const { choice, regions, anchors, ends, quotes } = range.edit;
    const tolerance = choice.lines[0].rtl ? 9 : choice.old && shapedScript.test(choice.old) ? 2.5 : 0;
    const row = range.row ?? regions.findIndex((region) => region.includes(point, tolerance));
    if (row < 0 || !regions[row].includes(point, tolerance)) selectionError(choice, 'Choose text within one paragraph or column.');
    if (choice.verifyQuote || choice.paragraph) {
      if (!point.discretionary) quotes[choice.paragraph ? row : 0].push(String.fromCodePoint(point.code));
    }
    const object = nativeEditableTextObject(runtime, text, point.index, true);
    if (!object) selectionError(choice, unsupportedText);
    if (!topLevel.has(object)) selectionError(choice, 'The text is inside a shared PDF object.');
    if (!objectTags.has(object)) {
      let tag = null;
      if (runtime._FPDFPageObj_CountMarks(object) > 0 && runtime._FPDFPageObj_GetMarkedContentID(object) < 0) {
        if (!inlineMark(runtime, object, scratch, choice, clusters)) selectionError(choice, unsupportedText);
      } else if (runtime._FPDFPageObj_CountMarks(object) > 0) {
        if (!readTags) selectionError(choice, unsupportedText);
        try { tags ??= readTags(); }
        catch (error) { selectionError(choice, error.message); }
        tag = tags.get(runtime._FPDFPageObj_GetMarkedContentID(object));
        if (!tag?.editable) selectionError(choice, 'This reading tag has shared or alternate text. Select another section.');
      }
      objectTags.set(object, tag);
      if (readSourceClips) {
        inspectSourceClips ??= readSourceClips();
        const clip = resolvedTextClip(runtime, object, scratch, inspectSourceClips);
        if (clip === null) selectionError(choice, unsupportedText);
        objectClips.set(object, clip);
      }
    }
    const tag = objectTags.get(object);
    const sourceClip = objectClips.get(object);
    if (anchors[row] && !sameTextClip(anchors[row].sourceClip, sourceClip)) {
      selectionError(choice, unsupportedText);
    }
    if (range.edit.tags.at(-1) !== tag) range.edit.tags.push(tag);
    let style;
    if ((choice.paragraph || choice.keepStyle) && !range.edit.objects.has(object)) {
      try { style = nativeTextStyle(runtime, text, point.index, scratch); }
      catch (error) { selectionError(choice, error.message); }
      const family = style.family.replace(/^[A-Z]{6}\+/u, '');
      const original = range.edit.style ??= { ...style, family };
      if (family !== original.family || Math.abs(style.size - original.size) > .05 ||
          style.color.some((color, component) => color !== original.color[component])) {
        selectionError(choice, choice.paragraph ? 'This paragraph uses several text styles. Use Text selection to edit one part.' :
          'This match uses several text styles. Edit it separately.');
      }
      range.edit.objects.add(object);
    }
    selected.add(object);
    if (!anchors[row]) {
      const neighborBounds = (index) => {
        if (regions.length !== 1 || index < 0 || index >= choice.charCount ||
            runtime._FPDFText_GetTextObject(text, index) !== object || runtime._FPDFText_IsGenerated(text, index) !== 0 ||
            runtime._FPDFText_GetUnicode(text, index) === 32) return null;
        return nativeCharBounds(runtime, text, index, scratch);
      };
      regions[row].quad = regions[row].eraseQuad(nativeCharBounds(runtime, text, point.index, scratch),
        neighborBounds(point.index - 1), neighborBounds(range.start + range.count));
      anchors[row] = { ...(style ?? nativeTextStyle(runtime, text, point.index, scratch)), x: point.x, y: point.y,
        angle: regions[row].angle, width: regions[row].length - regions[row].offset(point) + .35,
        object, sourceIndex: point.index, tag, sourceClip };
      // The text size reported by PDFium is in text space. Browser print
      // output typically scales the text matrix from CSS pixels to points.
      if (!choice.formatStyle && runtime._FPDFPageObj_GetMatrix(object, scratch)) {
        const [a, b, c, d] = runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 4);
        const scale = Math.hypot(a, b);
        if (scale > 0 && Math.abs(scale - Math.hypot(c, d)) < .001 && Math.abs(a * c + b * d) < .001) {
          anchors[row].size *= scale;
        }
      }
      if (choice.lines[row].rtl) {
        anchors[row].x = choice.lines[row].quad.upperLeft.x;
        anchors[row].width = regions[row].length;
        anchors[row].rtl = true;
      }
      if (keepOrder && !tag && !choice.paragraph && !choice.formatStyle && regions.length === 1 && !sourceClip) {
        anchors[row].relativeWord = relativeWord(runtime, text, object, range, anchors[row], scratch);
      }
      if (keepOrder && tag && !choice.paragraph) {
        anchors[row].spaceBefore = sourceSpace(runtime, text, point.index - 1, choice.charCount, object, scratch, true);
      }
    }
    if (anchors[row].rtl) {
      // A dot may have been painted before its base glyph in an Arabic
      // word. Anchor the reshaped word to the prevailing baseline.
      const baselines = range.edit.baselines ??= new Map();
      const y = Math.round(point.y * 100) / 100;
      baselines.set(y, (baselines.get(y) ?? 0) + 1);
      if (baselines.get(y) > (range.edit.frequency ?? 0)) {
        range.edit.frequency = baselines.get(y);
        anchors[row].y = point.y;
      }
    }
    if (point.index + 1 === range.start + range.count && point.index + 1 < choice.charCount && !anchors[row].rtl &&
        runtime._FPDFText_GetUnicode(text, point.index + 1) === 32 &&
        runtime._FPDFText_GetTextObject(text, point.index + 1) === object &&
        runtime._FPDFText_GetLooseCharBox(text, point.index + 1, scratch)) {
      const [left, , right] = runtime.HEAPF32.subarray(scratch / 4, scratch / 4 + 3);
      if (Math.abs(left - choice.lines[row].quad.upperRight.x) < .3 && right - left > 0 && right - left < anchors[row].size * .5) {
        anchors[row].trailingSpace = right - left;
      }
    }
    if (choice.formatStyle && Math.abs(regions[row].below(point) - regions[row].below(anchors[row])) > .08) {
      selectionError(choice, 'Select text on one baseline to format it.');
    }
    if (ends[row] && regions[row].offset(point) - regions[row].offset(ends[row]) > anchors[row].size * 3.2) {
      selectionError(choice, 'Choose text within one paragraph or column.');
    }
    anchors[row].spaceAfter = keepOrder && !choice.paragraph &&
      sourceSpace(runtime, text, point.index + 1, choice.charCount, object, scratch, Boolean(tag));
    ends[row] = point;
  });
  for (const { choice, quotes, anchors, regions, tags: sequence } of edits) {
    const sourceQuote = quotes.map((row) => row.join('')).join('');
    if (before.count !== choice.charCount || anchors.filter(Boolean).length !== regions.length ||
        (choice.verifyQuote || choice.paragraph) && sourceQuote !== choice.old.replace(/\s/gu, '')) {
      selectionError(choice, 'The text selection changed. Select it again.');
    }
    // A spacing accent may be painted later in a separate text object.
    // Preserving that glyph would put it on top of the replacement word.
    if (choice.protectDetachedAccents && expected.some((point) =>
      /\p{Diacritic}/u.test(String.fromCodePoint(point.code)) &&
      regions.some((region) => region.includes(point) && region.offset(point) < region.length - .3))) {
      selectionError(choice, 'The surrounding text would change. Narrow the selection and try again.');
    }
    if (sequence.some(Boolean)) {
      const first = sequence[0];
      if (sequence.some((tag, index) => !tag || tag.owner !== first?.owner || tag.slot !== first.slot + index)) {
        selectionError(choice, 'The selection crosses reading tags. Select one reading section at a time.');
      }
    }
  }
  // For whole text objects, a fill change can retain the actual embedded glyphs,
  // including the original kerning and script shaping. A word in a larger object
  // must use the normal split/insert path so its neighbours keep their colour.
  if (colorOnly && !clusters.size && !withNativeTextPage(runtime, page, (text) =>
    expected.some(({ index }) => selected.has(runtime._FPDFText_GetTextObject(text, index))))) {
    for (const object of selected) {
      if (!runtime._FPDFPageObj_SetFillColor(object, ...colorOnly, 255)) throw new Error(unsupportedText);
    }
    if (!runtime._FPDFPage_GenerateContent(page)) throw new Error('The original page graphics could not be restored.');
    return { expected, anchors: [edits[0].anchors], tagged: [...objectTags.values()].some(Boolean), recolored: before.position };
  }
  if (clusters.size) {
    for (const object of objects) {
      const marks = runtime._FPDFPageObj_CountMarks(object);
      if (!marks || !clusters.has(runtime._FPDFPageObj_GetMark(object, marks - 1))) continue;
      if (runtime._FPDFPageObj_GetType(object) !== 1 ||
          runtime._FPDFTextObj_GetTextRenderMode(object) !== textFill || !runtime._FPDFPageObj_SetIsActive(object, 0)) {
        throw new Error(unsupportedText);
      }
      selected.delete(object);
    }
  }
  const anchors = edits.map((edit) => edit.anchors);
  const tagged = [...objectTags.values()].some(Boolean);
  let order;
  const taggedPositions = new Map();
  try {
    for (const [object, tag] of objectTags) {
      if (tag) taggedPositions.set(object, emptyTextPosition(runtime, object));
    }
    const prepare = keepOrder || tagged ? () => {
      const positions = anchors.flat();
      if (tagged) restoreTagSpaces(runtime, page, positions);
      order = markReplacementOrder(runtime, page, objects, pageObjects(runtime, page), positions, taggedPositions);
    } : undefined;
    clearNativeTextQuads(runtime, page, objects, selected, edits.flatMap(({ regions }) => regions.map(({ quad }) => quad)), prepare);
    return { expected, anchors, order, tagged };
  } finally {
    for (const path of taggedPositions.values()) runtime._FPDFPageObj_Destroy(path);
  }
}

// Removing an RTL run temporarily reverses the reading direction of
// neighbouring brackets in PDFium. Only permit that transient change at
// their original positions. The final check must see the original brackets.
function withNeutralBrackets(glyphs) {
  return glyphs.map(glyph => glyph.code === 41 ? { ...glyph, code: 40, key: glyphKey(40, glyph.x, glyph.y) } : glyph);
}

function checkedSurvivors(runtime, page, expected, restoringRtl = false) {
  const survivors = nativeGlyphs(runtime, page).position;
  if (unmatchedGlyphs(survivors, expected)?.length === 0) return survivors;
  if (restoringRtl && unmatchedGlyphs(withNeutralBrackets(survivors), withNeutralBrackets(expected))?.length === 0) return expected;
  throw new Error('The surrounding text would change. Narrow the selection and try again.');
}

export function removeNativeText(runtime, bytes, choice, keepOrder, readTags, readSourceClips, colorOnly) {
  const { index } = choice;
  let edit;
  const cleared = inNativeDocument(runtime, bytes, index, (document, page) => {
    edit = clearPageText(runtime, page, [choice], keepOrder, readTags && (() => readTags(index)), readSourceClips && (() => readSourceClips(index)), colorOnly);
    return saveNativePdf(runtime, document);
  });
  const restoringRtl = keepOrder && choice.lines.some(line => line.rtl);
  const survivors = inNativeDocument(runtime, cleared, index, (_, page) => checkedSurvivors(runtime, page, edit.recolored ?? edit.expected, restoringRtl));
  if (edit.recolored) return { bytes: cleared, anchors: edit.anchors[0], survivors: edit.expected, tagged: edit.tagged, recolored: true };
  return { bytes: cleared, anchors: edit.anchors[0], survivors, order: edit.order, tagged: edit.tagged };
}

export function removeNativeTextBatch(runtime, bytes, groups, keepOrder, readTags, readSourceClips) {
  const problems = [];
  const pages = new Map();
  const cleared = withNativePdf(runtime, bytes, (document) => {
    for (const { index, choices } of groups) {
      try {
        const inspect = readTags && (() => readTags(index));
        pages.set(index, withNativePage(runtime, document, index, (page) => clearPageText(runtime, page, choices, keepOrder, inspect,
          readSourceClips && (() => readSourceClips(index)))));
      } catch (error) {
        if (error instanceof ReplacementOrderUnavailable) throw error;
        problems.push({ index, id: error.match, message: error.message });
      }
    }
    return !problems.length && saveNativePdf(runtime, document);
  });
  if (!cleared) return { problems };
  withNativePdf(runtime, cleared, (document) => {
    for (const [index, edit] of pages) {
      try {
        edit.survivors = withNativePage(runtime, document, index, (page) => checkedSurvivors(runtime, page, edit.expected));
        delete edit.expected;
      } catch (error) { problems.push({ index, message: error.message }); }
    }
  });
  return problems.length ? { problems } : { bytes: cleared, pages };
}

function takeRetainedGlyph(retained, glyph, key = glyph.key, tolerance = 0) {
  const origins = retained.get(key);
  if (!origins) return false;
  const match = origins.findIndex(({ x, y }) => Math.hypot(x - glyph.x, y - glyph.y) <= tolerance);
  if (match < 0) return false;
  origins[match] = origins.at(-1);
  origins.pop();
  if (!origins.length) retained.delete(key);
  return true;
}

function takeNearbyGlyph(retained, glyph) {
  const code = glyph.discretionary ? 45 : glyph.code;
  // The corners cover every rounded coordinate bucket within the smaller origin tolerance.
  for (const dx of retainedOriginOffsets) {
    for (const dy of retainedOriginOffsets) {
      const key = glyphKey(code, glyph.x + dx, glyph.y + dy);
      if (takeRetainedGlyph(retained, glyph, key, retainedOriginTolerance)) return true;
    }
  }
  return false;
}

function unmatchedGlyphs(position, survivors) {
  const retained = new Map();
  for (const glyph of survivors) {
    if (!retained.has(glyph.key)) retained.set(glyph.key, []);
    retained.get(glyph.key).push(glyph);
  }
  // Splitting a text operator can change its floating-point accumulation at a rounding boundary.
  // Consume exact origins first, then verify any remaining glyphs one for one in PDF user space.
  const pending = position.filter((glyph) => !takeRetainedGlyph(retained, glyph));
  const added = pending.filter((glyph) => !retained.size || !takeNearbyGlyph(retained, glyph));
  return retained.size ? null : added;
}

function newPageGlyphs(runtime, page, survivors, measure = false) {
  const added = unmatchedGlyphs(nativeGlyphs(runtime, page).position, survivors);
  if (!added) throw new Error('The surrounding text changed after saving.');
  if (!measure || !added.length) return added;
  return withNativeTextPage(runtime, page, (text, scratch) => added.map((glyph) => ({ ...glyph,
    bounds: nativeCharBounds(runtime, text, glyph.index, scratch), style: nativeTextStyle(runtime, text, glyph.index, scratch),
  })));
}

export function addedNativeGlyphs(runtime, bytes, index, survivors) {
  return inNativeDocument(runtime, bytes, index, (_, page) => newPageGlyphs(runtime, page, survivors));
}

const glyphText = (glyphs) => glyphs.map(({ code, discretionary }) => String.fromCodePoint(discretionary ? 45 : code)).join('');

export function verifyReplacement(runtime, bytes, index, survivors, written, { measure = false } = {}) {
  return inNativeDocument(runtime, bytes, index, (_, page) => {
    const added = newPageGlyphs(runtime, page, survivors, measure);
    if (glyphText(added) !== written.replace(/\s/gu, '')) throw new Error('The new text could not be verified after saving.');
    return added;
  });
}

export function verifyReplacementBatch(runtime, bytes, pages) {
  const problems = [];
  withNativePdf(runtime, bytes, (document) => {
    for (const [index, { survivors, placements }] of pages) {
      try {
        withNativePage(runtime, document, index, (page) => {
          const remaining = new Set(newPageGlyphs(runtime, page, survivors));
          for (const { x, y, angle, advance, line, id } of placements) {
            const radians = angle * Math.PI / 180;
            const across = Math.cos(radians), up = Math.sin(radians);
            const glyphs = [];
            for (const point of remaining) {
              const offset = (point.x - x) * across + (point.y - y) * up;
              const baseline = (point.y - y) * across - (point.x - x) * up;
              if (offset < -.06 || offset >= advance || Math.abs(baseline) > .06) continue;
              glyphs.push({ ...point, offset });
              remaining.delete(point);
            }
            glyphs.sort((a, b) => a.offset - b.offset || a.index - b.index);
            if (glyphText(glyphs) !== line.replace(/\s/gu, '')) {
              selectionError({ id }, 'The new text could not be verified after saving.');
            }
          }
          if (remaining.size) throw new Error('The new text could not be verified after saving.');
        });
      } catch (error) { problems.push({ index, id: error.match, message: error.message }); }
    }
  });
  return problems;
}
