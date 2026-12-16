import { PDFName } from 'pdf-lib';
import { affineBounds, affinePoint, composeAffine, effectivePageCrop } from '../affine.js';
import { contentOperations, contentText, pageContentStreams, rewrittenContent } from '../content-stream.js';

const identity = [1, 0, 0, 1, 0, 0];
const pathOperators = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);
const pathEnd = new Set(['n', 'S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*']);
const textPaint = new Set(['Tj', 'TJ', "'", '"']);
const possibleClip = /(?:^|[\x00\t\n\f\r ()<>\[\]{}%])(?:W\*?|Tr)(?=$|[\x00\t\n\f\r /()<>\[\]{}%])/u;
const translate = (left, bottom) => [1, 0, 0, 1, left, bottom];
const sameBox = (a, b) => a && b && a.every((value, index) => Math.abs(value - b[index]) < .001);
const overlaps = (a, b) => !a || !b || !(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]);
const key = (matrix) => matrix.map((number) => Math.round(number * 1000)).join(',');

function numbers(operands, count) {
  const values = operands.map(({ value }) => value ? Number(value) : NaN);
  if (values.length !== count || !values.every(Number.isFinite)) throw new Error('Invalid PDF drawing operands.');
  return values;
}

function intersectClip(previous, next) {
  if (!previous) return next;
  const a = previous.box, b = next.box;
  const box = a && b ? [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])] : a ?? b;
  return { box, rectangle: previous.rectangle && next.rectangle };
}

function pathPart(value, operands, matrix) {
  if (value === 're') {
    const [x, y, width, height] = numbers(operands, 4);
    const [a, b, c, d] = matrix;
    return { box: affineBounds(matrix, [x, y, x + width, y + height]),
      rectangle: Boolean(width && height && (a && d && !b && !c || b && c && !a && !d)) };
  }
  const values = numbers(operands, value === 'h' ? 0 : value === 'c' ? 6 : value === 'v' || value === 'y' ? 4 : 2);
  let box;
  for (let at = 0; at < values.length; at += 2) {
    const [x, y] = affinePoint(matrix, values.slice(at, at + 2));
    box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y];
  }
  return { box, rectangle: false };
}

function appendPath(path, part) {
  if (!path) return part;
  const a = path.box, b = part.box;
  return { box: a && b ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : a ?? b,
    rectangle: false };
}

function localClip(scope, crop) {
  const box = scope?.box;
  if (scope?.rectangle && box && box[0] <= crop.x && box[1] <= crop.y && box[2] >= crop.x + crop.width && box[3] >= crop.y + crop.height) return;
  return scope;
}

function collectTextClips(page, positioned) {
  const content = contentText(pageContentStreams(page));
  if (!positioned && !possibleClip.test(content)) return (_, __, native) => native;
  const crop = effectivePageCrop(page), graphics = [], slots = new Map(), unpositioned = new Set(), used = new Set();
  let state = { matrix: identity, leading: 0, mode: 0, clip: undefined };
  let line, text, textClip = false, path, clipping = false;
  let shared = true;
  const nextLine = (x, y) => { if (line) text = line = composeAffine(line, translate(x, y)); };
  for (const { value, operands } of contentOperations(content)) {
    if (value === 'q') {
      if (graphics.length >= 256) throw new Error('The PDF graphics stack is too deep.');
      graphics.push(state);
      state = { ...state };
    } else if (value === 'Q') {
      state = graphics.pop();
      if (!state) throw new Error('The PDF graphics stack is incomplete.');
    } else if (value === 'cm') state.matrix = composeAffine(state.matrix, numbers(operands, 6));
    else if (pathOperators.has(value)) path = appendPath(path, pathPart(value, operands, state.matrix));
    else if (value === 'W' || value === 'W*') clipping = true;
    else if (pathEnd.has(value)) {
      if (clipping) state.clip = intersectClip(state.clip, path ?? {});
      path = undefined;
      clipping = false;
    } else if (value === 'BT') {
      line = text = identity;
      textClip = false;
    } else if (value === 'ET') {
      if (textClip) state.clip = intersectClip(state.clip, {});
      line = text = undefined;
    } else if (value === 'Tf') {
      state.font = operands[0]?.value;
      state.size = Number(operands[1]?.value);
    } else if (value === 'Tm') line = text = numbers(operands, 6);
    else if (value === 'Td' || value === 'TD') {
      const [x, y] = numbers(operands, 2);
      if (value === 'TD') state.leading = -y;
      nextLine(x, y);
    } else if (value === 'TL') [state.leading] = numbers(operands, 1);
    else if (value === 'Tr') [state.mode] = numbers(operands, 1);
    else if (value === 'T*') nextLine(0, -state.leading);
    else if (textPaint.has(value)) {
      if (value === "'" || value === '"') nextLine(0, -state.leading);
      const scope = localClip(state.clip, crop);
      if (scope) used.add(scope);
      else shared = false;
      if (text) {
        const transform = composeAffine(state.matrix, text);
        if (positioned && value === 'Tj' && operands.length === 1) {
          positioned.push({ transform, font: state.font, size: state.size, token: operands[0] });
        }
        const matrix = key(transform);
        if (slots.size >= 80_000 || used.size >= 4096) throw new Error('The PDF clip inventory is too large.');
        const previous = slots.get(matrix);
        slots.set(matrix, !previous || previous.scope === scope || previous.scope?.rectangle && scope?.rectangle && sameBox(previous.scope.box, scope.box) ?
          { scope } : { scope: {}, ambiguous: true });
      } else if (scope) unpositioned.add(scope);
      text = undefined;
      textClip ||= state.mode >= 4;
    }
  }
  if (graphics.length || clipping) throw new Error('The PDF graphics stack is incomplete.');
  if (!used.size) return (_, __, native) => native;
  // Print engines often position individual glyphs with Td. Float32
  // accumulation and implicit text advances make exact positions unreliable
  // on later pages. No disambiguation is needed if every paint operation on
  // the page uses one and the same rectangular clip.
  if (shared && used.size === 1) {
    const [scope] = used;
    if (scope.rectangle) {
      const [x, y, right, top] = scope.box;
      const rectangle = [x, y, right - x, top - y];
      return (_, __, native) => right > x && top > y && (!native || sameBox(rectangle, native)) ? rectangle : null;
    }
  }
  return (matrix, bounds, native) => {
    const exact = matrix && slots.get(key(matrix));
    if (exact?.ambiguous || [...unpositioned].some(({ box }) => overlaps(box, bounds))) return null;
    if (exact) {
      const scope = exact.scope;
      if (!scope) return native;
      if (!scope.rectangle) return null;
      const [x, y, right, top] = scope.box;
      const rectangle = [x, y, right - x, top - y];
      if (!(rectangle[2] > 0 && rectangle[3] > 0) || native && !sameBox(rectangle, native)) return null;
      return rectangle;
    }
    return [...used].some(({ box }) => overlaps(box, bounds)) ? null : native;
  };
}

export function sourceClipResolver(page) {
  try { return collectTextClips(page); }
  catch { return () => null; }
}

// Regenerating a whole browser-printed page can separate /ActualText
// clusters from their baselines in other readers. If the print engine
// positioned each glyph explicitly, change only its encoded operand. The
// native edit still checks visibility, style, reading tags and survivors.
export function replacePositionedGlyphs(page, glyphs, font, text) {
  if (!font?.stride || !glyphs?.length || glyphs.length !== text.length || glyphs.length > 256) return false;
  const positions = [];
  collectTextClips(page, positions);
  const content = contentText(pageContentStreams(page));
  const edits = [];
  let budget = 2_000_000;
  for (const [index, { x, y, code }] of glyphs.entries()) {
    const original = String.fromCodePoint(code), next = text[index];
    if (original === next) continue;
    if (font.widthOfTextAtSize(original, 1000) !== font.widthOfTextAtSize(next, 1000)) return false;
    const before = font.encodeText(original).asString().toLowerCase();
    const hits = [];
    for (const { transform, font: id, size, token } of positions) {
      if (--budget < 0) return false;
      if (id !== String(font.sourceKey) || transform[1] || transform[2] ||
          transform[4] > x + .01 || Math.abs(transform[5] - y) >= .01) continue;
      const raw = content.slice(token.at, token.end).toLowerCase();
      if (raw.length > 8194 || !/^<[\da-f]+>$/u.test(raw)) continue;
      for (let start = 1; start < raw.length - 1; start += 2 * font.stride) {
        if (!raw.startsWith(before, start)) continue;
        budget -= start;
        if (budget < 0) return false;
        const width = start === 1 ? 0 : font.encodedWidth('<' + raw.slice(1, start) + '>');
        if (Math.abs(transform[4] + width * transform[0] * size / 1000 - x) < .01) hits.push(token.at + start);
      }
    }
    if (hits.length !== 1 || edits.length && hits[0] < edits.at(-1)[1]) return false;
    edits.push([hits[0], hits[0] + before.length, font.encodeText(next).asString()]);
  }
  if (!edits.length) return false;
  const { context } = page.node;
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(rewrittenContent(content, edits))));
  return true;
}
