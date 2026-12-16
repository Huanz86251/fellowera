import { PDFArray, PDFDict, PDFName, PDFNumber, clip, concatTransformationMatrix, degrees, drawText, endPath,
  popGraphicsState, pushGraphicsState, rectangle, rgb } from 'pdf-lib';
import { affinePoint, composeAffine, inverseAffine } from '../affine.js';
import { contentOperations, contentText, contentTokens, pageContentStreams, rewrittenContent } from '../content-stream.js';
import { pdfTextAdvance } from '../layer-text.js';
import { contentReferences } from '../page-objects.js';
import { ReplacementOrderUnavailable } from './native-text-edit.js';
import { readingTagsError } from './tagged-text.js';

const name = PDFName.of;
const identity = [1, 0, 0, 1, 0, 0];

export async function withReplacementOrder(write, signal) {
  try {
    return await write(true);
  } catch (error) {
    if (!(error instanceof ReplacementOrderUnavailable)) throw error;
    signal.throwIfAborted();
    return write(false);
  }
}

function matrixBefore(tokens, index) {
  const matrix = tokens.slice(index - 6, index).map(({ value }) => value ? Number(value) : NaN);
  return matrix.length === 6 && matrix.every(Number.isFinite) ? matrix : null;
}

// UniGB-UCS2-H maps printable ASCII to CIDs 1–95. None of the basic
// ideographs U+4E00–U+9FA5 map there. Validate both PDF width syntaxes
// before using DW for a Han-only run. Never treat a UCS-2 code as a CID.
function onlyAsciiWidths(widths) {
  if (!(widths instanceof PDFArray) || !widths.size() || widths.size() > 3 * 95) return false;
  const valid = (width) => width instanceof PDFNumber && Number.isFinite(width.asNumber()) && width.asNumber() > 0;
  let last = 0;
  for (let i = 0; i < widths.size();) {
    const start = widths.lookup(i++), next = widths.lookup(i++);
    if (!(start instanceof PDFNumber) || !Number.isInteger(start.asNumber()) || start.asNumber() <= last) return false;
    if (next instanceof PDFArray) {
      last = start.asNumber() + next.size() - 1;
      if (!next.size() || last > 95) return false;
      for (let j = 0; j < next.size(); ++j) if (!valid(next.lookup(j))) return false;
    } else {
      if (!(next instanceof PDFNumber) || !Number.isInteger(next.asNumber()) || !valid(widths.lookup(i++))) return false;
      last = next.asNumber();
      if (last < start.asNumber() || last > 95) return false;
    }
  }
  return true;
}

function hanAdvance(body, { at, end, value }) {
  if (value) return /^-?\d+$/u.test(value) && Number.isSafeInteger(Number(value)) ? -Number(value) : undefined;
  const raw = body.slice(at, end);
  if (!/^<(?:[a-f\d]{4})+>$/iu.test(raw)) return undefined;
  for (let i = 1; i < raw.length - 1; i += 4) {
    const code = Number.parseInt(raw.slice(i, i + 4), 16);
    if (code < 0x4e00 || code > 0x9fa5) return undefined;
  }
  return (raw.length - 2) / 4 * 1000;
}

function readMarkedText(body, fonts) {
  const tokens = [...contentTokens(body)];
  const start = tokens.findIndex(({ value }) => value === 'BT');
  const fontAt = tokens.findIndex(({ value }, index) => index > start && value === 'Tf');
  const paint = tokens.length - 3;
  if (tokens[0]?.value !== 'q' || start < 1 || fontAt < start + 3 ||
      tokens.at(-2)?.value !== 'ET' || tokens.at(-1)?.value !== 'Q') return null;
  if (tokens.slice(1, start).some(({ value }) => value === 'W' || value === 'W*')) return null;
  const kind = tokens[paint].value;
  const from = kind === 'Tj' ? paint - 1 : kind === 'TJ' ? tokens.findIndex(({ value }, index) => index > fontAt && value === '[') : -1;
  if (from <= fontAt || kind === 'TJ' && tokens[paint - 1].value !== ']') return null;
  const fontKey = tokens[fontAt - 2].value, size = Number(tokens[fontAt - 1].value);
  if (!fontKey.startsWith('/') || !(size > 0)) return null;
  const font = fonts?.lookup(name(fontKey.slice(1)));
  if (!(font instanceof PDFDict)) return null;
  let graphics = identity, text = identity;
  for (let index = 1; index < from; index += 1) {
    const operator = tokens[index].value;
    if (operator !== 'cm' && operator !== 'Tm') continue;
    const matrix = matrixBefore(tokens, index);
    if (!matrix) return null;
    if (operator === 'cm') graphics = composeAffine(graphics, matrix);
    else text = matrix;
  }
  const inverse = inverseAffine(composeAffine(graphics, text));
  const inverseGraphics = inverseAffine(graphics);
  if (!inverse || !inverseGraphics) return null;
  const operands = kind === 'TJ' ? tokens.slice(from + 1, paint - 1) : [tokens[from]];
  const ucs2 = font.lookup(name('Encoding')) === name('UniGB-UCS2-H');
  const header = body.slice(tokens[start].at, tokens[from].at);
  const descendants = ucs2 && font.lookup(name('DescendantFonts'));
  const cid = descendants instanceof PDFArray && descendants.size() === 1 && descendants.lookup(0);
  const hanOnly = cid instanceof PDFDict && cid.has(name('W'));
  if (hanOnly) {
    const dw = cid.lookup(name('DW'));
    if (!isUniformSong({ font, ucs2, header }) || !(dw instanceof PDFNumber) || dw.asNumber() !== 1000 ||
        !onlyAsciiWidths(cid.lookup(name('W')))) return null;
  }
  const advances = [0];
  for (const operand of operands) {
    const width = hanOnly ? hanAdvance(body, operand) : pdfTextAdvance(body, [operand], {
      font, size, charSpace: 0, wordSpace: 0, allowUniformUcs2: true, integerCidWidths: true,
    });
    if (width === undefined) return null;
    advances.push(advances.at(-1) + width);
  }
  return { operands, advances, inverse, inverseGraphics, size, font, ucs2, hanOnly, header,
    before: body.slice(0, tokens[start].at), after: body.slice(tokens.at(-2).end) };
}

function insertionIndex(text, { x, y }) {
  const { advances, operands, inverse, size } = text;
  const [position, baseline] = affinePoint(inverse, [x, y]);
  if (Math.abs(baseline) > .35) return null;
  const offset = position * 1000 / size, tolerance = .23 * 1000 / size;
  // The redactor can move a surviving suffix to its original first-glyph position.
  if (offset <= tolerance) return 0;
  for (let index = 0; index < operands.length; index += 1) {
    const from = advances[index], to = advances[index + 1];
    if (Number(operands[index].value) < 0 && from - tolerance <= offset && offset <= to + tolerance) return index + 1;
  }
  return offset >= advances.at(-1) - tolerance ? operands.length : null;
}

// Only accept a previous relative edit when the original text operator proves
// that the extra distance came from a TJ number, not a lost space or glyph.
function previousAdjustment(page, text, body, word, adjustment) {
  if (!page || !(adjustment > 0)) return false;
  try {
    const content = contentText(pageContentStreams(page));
    const fonts = page.node.Resources()?.lookup(name('Font'));
    const operand = ({ at, end }) => body.slice(at, end);
    const expected = [operand(text.operands[0]), word, String(-adjustment), operand(text.operands[2])];
    let start, matched = false, found = false;
    for (const { value, operands, start: at, end } of contentOperations(content)) {
      if (value === 'q') {
        start = at;
        matched = false;
      } else if (value === 'TJ') {
        matched = operands.length === 6 &&
          expected.every((raw, i) => content.slice(operands[i + 1].at, operands[i + 1].end) === raw);
      } else if (value === 'Q') {
        // Match the previous isolated run, including its baseline and original font.
        if (matched && start !== undefined) {
          const run = readMarkedText(content.slice(start, end), fonts);
          if (run && run.size === text.size && run.operands.length === 4 &&
              run.inverse.every((n, i) => Math.abs(n - text.inverse[i]) <= .001) &&
              run.font.lookup(name('BaseFont')) === text.font.lookup(name('BaseFont'))) {
            if (!text.ucs2) return true;
            if (found || !isUniformSong(run) || run.advances[1] !== text.advances[1] ||
                run.advances[3] !== text.advances[2] || run.advances[4] !== text.advances[3]) return false;
            found = true;
          }
        }
        start = undefined;
      }
    }
    return found;
  } catch { return false; }
}

// Some readers assign different widths to @ in unembedded Helvetica-Oblique.
// Keep prefix, replacement and suffix on the same text matrix so each reader
// advances through the original prefix. Never synthesize a document-wide width.
function relativeReplacement(body, text, placement, sourcePage) {
  const { relativeWord, font, line, x, y, size, spaceBefore, spaceAfter } = placement;
  const { operands, inverse, font: source } = text;
  if (!relativeWord || spaceBefore || Boolean(spaceAfter) !== relativeWord.inferred || !/^[a-zA-Z0-9]+$/u.test(line) ||
      size !== text.size || font.name !== placement.family || operands.length !== 3 ||
      operands[0].value || operands[2].value || !(Number(operands[1].value) < 0) ||
      inverse.slice(0, 4).some((value, i) => value !== identity[i])) return null;
  if (/\b(?:Tc|Tw|Tz|Td|TD|Ts)\b/u.test(text.header)) return null;
  if (source.lookup(name('Subtype')) !== name('Type1') || source.lookup(name('BaseFont')) !== name(font.name) ||
      ['Widths', 'FontDescriptor', 'ToUnicode'].some((key) => source.has(name(key))) ||
      ![undefined, name('WinAnsiEncoding'), name('StandardEncoding')].includes(source.lookup(name('Encoding')))) return null;
  const [offset, baseline] = affinePoint(inverse, [x, y]);
  if (Math.abs(baseline) > .001 || Math.abs(offset - text.advances[1] * size / 1000) <= .001) return null;
  const gap = -Number(operands[1].value);
  // TJ has no implicit kerning. Sum the encoded glyphs, including for pairs like AV.
  const encode = (word) => String(font.encodeText(word));
  const advance = (run) => pdfTextAdvance(run, [{ at: 0, end: run.length }], { font: source, size, charSpace: 0, wordSpace: 0 });
  const replacement = encode(line), width = advance(replacement);
  const original = encode(relativeWord.word), originalWidth = advance(original);
  if (Math.abs(gap * size / 1000 - relativeWord.advance) > .001 || !(width > 0 && width <= originalWidth)) return null;
  if (relativeWord.inferred) {
    if (!previousAdjustment(sourcePage, text, body, original, gap - originalWidth)) return null;
  } else if (originalWidth !== gap) return null;
  const { at, end } = operands[1];
  return body.slice(0, at) + replacement + ' ' + PDFNumber.of(width - gap) + body.slice(end);
}

function isUniformSong(text) {
  const { font: source } = text;
  if (!text.ucs2 || /\b(?:Tc|Tw|Tz|Td|TD|Ts)\b/u.test(text.header)) return false;
  if (source.lookup(name('Subtype')) !== name('Type0') || source.lookup(name('BaseFont')) !== name('STSong-Light') || source.has(name('ToUnicode'))) return false;
  const cid = source.lookup(name('DescendantFonts')).lookup(0);
  const descriptor = cid.lookup(name('FontDescriptor')), system = cid.lookup(name('CIDSystemInfo'));
  if (cid.lookup(name('Subtype')) !== name('CIDFontType0') || cid.lookup(name('BaseFont')) !== name('STSong-Light') ||
      !(system instanceof PDFDict) || system.lookup(name('Registry'))?.decodeText?.() !== 'Adobe' ||
      system.lookup(name('Ordering'))?.decodeText?.() !== 'GB1' || !(descriptor instanceof PDFDict) ||
      ['FontFile', 'FontFile2', 'FontFile3'].some((key) => descriptor.has(name(key)))) return false;
  return true;
}

// A single glyph in an unembedded STSong object may have no measurable
// outline. PDFium then omits the object altogether. Keep the original run
// intact when both the character encoding and the advance are known.
function sourceSongRun(body, text, placement, sourcePage) {
  const { family, font, line, size, x, y, spaceBefore, spaceAfter, sourceClip, tag, relativeWord } = placement;
  const { font: source, operands, inverse, advances } = text;
  if (family !== 'STSong-Light' || !isUniformSong(text) || font.name !== 'FellowEraTemplateSong-Regular' ||
      !/^[\u4e00-\u9fa5]+$/u.test(line) || size !== text.size || tag || sourceClip || spaceBefore ||
      operands.length !== 3 || operands[0].value || operands[2].value || !(Number(operands[1].value) < 0) ||
      inverse.slice(0, 4).some((value, i) => value !== identity[i])) return null;
  const single = ({ at, end }) => /^<[\da-f]{4}>$/iu.test(body.slice(at, end));
  if (!single(operands[0]) && !single(operands[2])) return null;
  const [offset, baseline] = affinePoint(inverse, [x, y]);
  if (Math.abs(baseline) > .001 || Math.abs(offset - advances[1] * size / 1000) > .001) return null;
  const encode = (word) => '<' + Array.from(word, (char) => char.charCodeAt(0).toString(16)).join('') + '>';
  const raw = encode(line);
  const width = text.hanOnly ? hanAdvance(raw, { at: 0, end: raw.length }) : pdfTextAdvance(raw, [{ at: 0, end: raw.length }], {
    font: source, size, charSpace: 0, wordSpace: 0, allowUniformUcs2: true,
  });
  const { at, end, value } = operands[1];
  const gap = -Number(value);
  if (width !== line.length * 1000 || gap < width || gap % 1000 !== 0) return null;
  // A shortened word can be followed by a synthetic space. Only reuse that
  // distance if the original TJ and the measured suffix agree on every unit.
  if (spaceAfter) {
    if (!relativeWord?.inferred || line.length > relativeWord.word.length ||
        Math.abs(gap * size / 1000 - relativeWord.advance) > .001 ||
        !previousAdjustment(sourcePage, text, body, encode(relativeWord.word), gap - relativeWord.word.length * 1000)) return null;
  }
  return body.slice(0, at) + raw + (width === gap ? '' : ' ' + PDFNumber.of(width - gap)) + body.slice(end);
}

function replaceDrawOrder(body, fonts, placements, draw, sourcePage) {
  const text = readMarkedText(body, fonts);
  if (!text) return null;
  if (placements.length === 1) {
    const intact = sourceSongRun(body, text, placements[0], sourcePage);
    if (intact) {
      placements[0].retainsSourceFont = true;
      return intact;
    }
    const relative = relativeReplacement(body, text, placements[0], sourcePage);
    if (relative) return relative;
  }
  // Explicit widths are supported solely by the verified, intact Song run.
  if (text.hanOnly) return null;
  const cuts = new Map();
  for (const placement of placements) {
    const index = insertionIndex(text, placement.order);
    if (index === null) return null;
    if (!cuts.has(index)) cuts.set(index, []);
    cuts.get(index).push(placement);
  }
  const { operands, advances, header, before, after, inverseGraphics } = text;
  function span(start, end) {
    // The next span already accounts for the removed glyphs in advances.
    // A trailing TJ displacement before ET can look like a word space to extractors.
    if (text.ucs2 && cuts.has(end) && end > start && Number(operands[end - 1].value) < 0) end -= 1;
    const tokens = operands.slice(start, end);
    if (!tokens.some(({ value }) => value === '')) return '';
    const original = tokens.map(({ at, end: finish }) => body.slice(at, finish)).join(' ');
    return header + '[' + PDFNumber.of(-advances[start]) + ' ' + original + '] TJ ET';
  }
  const output = [before];
  let start = 0;
  for (const [index, lines] of [...cuts].sort(([a], [b]) => a - b)) {
    output.push(span(start, index), 'q', String(concatTransformationMatrix(...inverseGraphics)), ...lines.map(draw), 'Q');
    start = index;
  }
  output.push(span(start, operands.length), after);
  return output.join('\n');
}

const beginTextClip = (bounds) => [pushGraphicsState(), rectangle(...bounds), clip(), endPath()];

function appendText(page, placements) {
  for (const { font, line, x, y, angle, size, color, sourceClip } of placements) {
    if (sourceClip) page.pushOperators(...beginTextClip(sourceClip));
    if (font.operators) {
      for (const [id, ref] of Object.entries(font.fonts)) page.node.setFontDictionary(name(id), ref);
      page.pushOperators(...font.operators(line, { x, y, angle, size, color: rgb(...color), preferGlyphText: true }));
    } else if (font.sourceKey) {
      const key = page.node.newFontDictionary('EditFont', font.ref);
      page.pushOperators(...drawText(font.encodeText(line), { font: key, x, y, size, color: rgb(...color),
        rotate: degrees(angle), xSkew: degrees(0), ySkew: degrees(0) }));
    } else page.drawText(line, { font, x, y, rotate: degrees(angle), size, color: rgb(...color) });
    if (sourceClip) page.pushOperators(popGraphicsState());
  }
}

export function placeReplacementText(page, order, placements, sourcePage) {
  if (!order) {
    appendText(page, placements);
    return false;
  }
  const { node } = page, { context } = node;
  const streams = pageContentStreams(page);
  if (!streams) throw new ReplacementOrderUnavailable();
  const resources = node.Resources()?.clone(context) ?? context.obj({});
  const originalFonts = resources.lookup(name('Font'));
  const fonts = originalFonts instanceof PDFDict ? originalFonts.clone(context) : context.obj({});
  const fontNames = new Map();
  const draw = ({ font, line, x, y, angle, size, color, spaceBefore, spaceAfter, sourceClip }) => {
    if (!fontNames.has(font)) {
      if (font.operators) {
        for (const [id, ref] of Object.entries(font.fonts)) {
          if (fonts.has(name(id)) && fonts.get(name(id)) !== ref) throw new ReplacementOrderUnavailable();
          fonts.set(name(id), ref);
        }
        fontNames.set(font, true);
      } else {
        const key = fonts.uniqueKey('EditFont');
        fonts.set(key, font.ref);
        fontNames.set(font, key);
      }
    }
    // A space can disappear from extracted marked text when its source run is split.
    const wording = (spaceBefore ? ' ' : '') + line + (spaceAfter ? ' ' : '');
    if (spaceBefore) {
      const advance = font.widthOfTextAtSize(' ', size), direction = angle * Math.PI / 180;
      x -= Math.cos(direction) * advance;
      y -= Math.sin(direction) * advance;
    }
    const operations = font.operators ? font.operators(wording, { x, y, angle, size, color: rgb(...color), preferGlyphText: true }) :
      drawText(font.encodeText(wording), { font: fontNames.get(font), x, y, size, color: rgb(...color),
        rotate: degrees(angle), xSkew: degrees(0), ySkew: degrees(0) });
    return (sourceClip ? [...beginTextClip(sourceClip), ...operations, popGraphicsState()] : operations).join('\n');
  };
  const atMarker = new Map();
  for (const placement of placements) {
    const key = placement.order.marker;
    if (!atMarker.has(key)) atMarker.set(key, []);
    atMarker.get(key).push(placement);
  }
  const remaining = new Map(order.slots);
  const fallback = [];
  const edits = new Map();
  let limit = 16 * 1024 * 1024;
  for (const [index, stream] of streams.entries()) {
    let before;
    try { before = contentText([stream], limit); }
    catch (error) { throw new ReplacementOrderUnavailable(undefined, { cause: error }); }
    limit -= before.length;
    const ranges = [];
    for (const match of before.matchAll(new RegExp('/(' + order.prefix + '[0-9]+) BMC\\n', 'gu'))) {
      const marker = match[1], start = match.index + match[0].length;
      const end = before.indexOf('\nEMC\n', start);
      if (end < 0 || !remaining.has(marker)) throw new ReplacementOrderUnavailable();
      const lines = atMarker.get(marker)?.sort((a, b) => a.order.index - b.order.index) ?? [];
      const { retained, tagged } = remaining.get(marker);
      const body = before.slice(start, end);
      let result = body;
      if (!retained && (lines.length || !tagged)) result = lines.map(draw).join('\n');
      else if (lines.length) result = replaceDrawOrder(body, originalFonts, lines, draw, sourcePage);
      if (result === null) {
        if (tagged) throw new Error(readingTagsError);
        fallback.push(...lines);
      }
      ranges.push([match.index, end + 5, result ?? body]);
      remaining.delete(marker);
    }
    if (ranges.length) edits.set(index, rewrittenContent(before, ranges));
  }
  if (remaining.size) throw new ReplacementOrderUnavailable();
  const refs = contentReferences(page).map((ref, index) => edits.has(index) ?
    context.register(context.flateStream(edits.get(index))) : ref);
  node.set(name('Contents'), context.obj(refs));
  if (fontNames.size) {
    resources.set(name('Font'), fonts);
    node.set(name('Resources'), resources);
  }
  appendText(page, fallback);
  return !fallback.length;
}
