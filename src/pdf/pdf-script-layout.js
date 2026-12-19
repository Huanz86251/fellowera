import bidiFactory from 'bidi-js';
import * as hb from 'harfbuzzjs';
import { PDFHexString, PDFName, PDFOperator, PDFOperatorNames, beginText, degrees, drawText, endMarkedContent,
  endText, popGraphicsState, pushGraphicsState, rgb, setFillingColor, setFontAndSize, setTextMatrix } from 'pdf-lib';
import { embedPdfSubset } from './font.js';
import { graphemeSegments } from '../shared/text-segments.js';

const bidi = bidiFactory();
const invisible = /[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufe00-\ufe0f]/u;

// Resolve whole graphemes before shaping. Bidi reorders directional runs, while
// HarfBuzz positions the glyphs within each run, including Indic reordering.
function visualRuns(text, faces) {
  const levels = bidi.getEmbeddingLevels(text);
  const order = bidi.getReorderedIndices(text, levels);
  const index = new Map(order.map((logical, visual) => [logical, visual]));
  const runs = [];
  for (const { segment: cluster, index: offset } of graphemeSegments(text)) {
    const level = levels.levels[offset];
    const prior = runs.at(-1);
    const font = faces.find(({ face, covers }) => [...cluster].every((char) => {
      const point = char.codePointAt(0);
      return invisible.test(char) || (covers ? covers.some(({ start, count }) => point >= start && point < start + count) : face.hasGlyphForCodePoint(point));
    }));
    if (!font) throw new Error('The PDF font cannot draw “' + cluster + '”.');
    if (prior?.font === font && prior.level === level) prior.text += cluster;
    else runs.push({ level, font, text: cluster, index: index.get(offset) });
  }
  return runs.sort((a, b) => a.index - b.index);
}

function positionsFor({ level, text, font }) {
  const buffer = new hb.Buffer();
  buffer.addText(text);
  buffer.setDirection(level % 2 ? hb.Direction.RTL : hb.Direction.LTR);
  buffer.guessSegmentProperties();
  hb.shape(font.hb, buffer);
  return buffer.getGlyphInfosAndPositions();
}

function shape(run) {
  const { text, font } = run;
  const positions = positionsFor(run);
  const boundaries = [...new Set(positions.map(({ cluster }) => cluster))].sort((a, b) => a - b);
  const source = new Map(boundaries.map((start, i) => [start, text.slice(start, boundaries[i + 1])]));
  return positions.map(({ codepoint, cluster, xAdvance, xOffset, yOffset }, index) => {
    let original = source.get(cluster);
    const next = positions[index + 1];
    // A right-to-left mark can precede its base in visual order. Giving the
    // base an empty mapping would also erase every unmarked use of that glyph
    // from the subset's shared ToUnicode table.
    if (run.level % 2 && !xAdvance && next?.cluster === cluster && next.xAdvance &&
        /^\p{Letter}\p{Mark}$/u.test(original)) {
      const [base, mark] = [...original];
      source.set(cluster, base);
      original = mark;
    } else source.delete(cluster);
    if (!codepoint) throw new Error('The PDF font cannot draw “' + original + '”.');
    return { font, glyph: font.face.getGlyph(codepoint), original, xAdvance, xOffset, yOffset };
  });
}

function prepareFaces(faces) {
  for (const font of faces) {
    font.hb = new hb.Font(new hb.Face(new hb.Blob(font.bytes.buffer)));
    font.scale = 1 / font.face.unitsPerEm;
  }
}

// The editor needs only advances, not every glyph outline, when fitting a
// text box. Shape whole words for joining scripts, clusters and ligatures.
export function scriptAdvance(faces) {
  prepareFaces(faces);
  return (text) => {
    let width = 0;
    for (const run of visualRuns(text, faces)) {
      for (const glyph of positionsFor(run)) width += glyph.xAdvance * run.font.scale;
    }
    return width;
  };
}

export function scriptLayout(faces) {
  prepareFaces(faces);
  const cache = new Map();
  function layout(line) {
    if (cache.has(line)) return cache.get(line);
    let width = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const glyphs = visualRuns(line.normalize('NFC'), faces).flatMap(shape).map((item) => {
      const { font: { scale }, glyph, xAdvance, xOffset, yOffset } = item;
      const x = width + xOffset * scale, y = yOffset * scale;
      width += xAdvance * scale;
      const box = glyph.bbox;
      minX = Math.min(minX, x + box.minX * scale);
      maxX = Math.max(maxX, x + box.maxX * scale);
      minY = Math.min(minY, y + box.minY * scale);
      maxY = Math.max(maxY, y + box.maxY * scale);
      return { ...item, x, y, scale };
    });
    const result = { glyphs, width, bbox: { minX, minY, maxX, maxY } };
    if (cache.size >= 256) cache.delete(cache.keys().next().value);
    cache.set(line, result);
    return result;
  }

  async function embed(pdf, signal, { visualRtlLigatures = false } = {}) {
    const fonts = {};
    for (const font of faces) {
      // Route the already shaped glyph through pdf-lib's existing subset and
      // ToUnicode writer. Do not shape the source a second time in fontkit.
      let current;
      const subset = await embedPdfSubset(pdf, font.bytes, signal, undefined, () => ({ glyphs: [current] }));
      const key = 'ScriptFont' + subset.ref.objectNumber;
      fonts[key] = subset.ref;
      font.key = PDFName.of(key);
      font.encode = ({ glyph, original }) => {
        // The report draws glyphs in visual order. Readers applying bidi
        // reordering to ToUnicode must also reorder letters within a ligature.
        // Keep the full ActualText span and the underlying source logical.
        if (visualRtlLigatures && /^\p{Script=Arabic}{2}$/u.test(original) && /^\p{Letter}{2}$/u.test(original)) {
          original = [...original].reverse().join('');
        }
        current = Object.create(glyph, { codePoints: { value: Array.from(original || '\u200b', (char) => char.codePointAt(0)) } });
        return subset.encodeText(original ?? '');
      };
    }
    function operators(text, { x, y, size, angle = 0, color = rgb(0, 0, 0), preferGlyphText = false }) {
      const theta = angle * Math.PI / 180, cos = Math.cos(theta), sin = Math.sin(theta);
      // Prefer ToUnicode for simple one-to-one glyphs. A single ActualText
      // wrapper across faces can repeat the entire line in PDFium and
      // reverse Hebrew punctuation in other text readers.
      const { glyphs } = layout(text);
      const marked = !preferGlyphText || !glyphs.every(item => item.original && [...item.original].length === 1);
      const out = marked ? [PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [
        PDFName.of('Span'), pdf.context.obj({ ActualText: PDFHexString.fromText(text.normalize('NFC')) }),
      ])] : [];
      // When a shaped run fits a single baseline, write it as one text
      // object. Repeating the same ActualText span over many objects can
      // make PDFium repeat the word on each new object boundary.
      const first = glyphs[0];
      if (marked && preferGlyphText && first && glyphs.every(item => item.font === first.font && item.y === 0)) {
        const parts = [];
        let pen = first.x;
        for (const item of glyphs) {
          const adjust = (pen - item.x) * 1000;
          if (Math.abs(adjust) > .00001) parts.push(adjust);
          parts.push(item.font.encode(item));
          pen = item.x + item.glyph.advanceWidth * item.scale;
        }
        out.push(pushGraphicsState(), beginText(), setFillingColor(color), setFontAndSize(first.font.key, size),
          setTextMatrix(cos, sin, -sin, cos, x + first.x * size * cos, y + first.x * size * sin),
          PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [pdf.context.obj(parts)]),
          endText(), popGraphicsState(), endMarkedContent());
        return out;
      }
      for (const item of glyphs) {
        out.push(...drawText(item.font.encode(item), {
          x: x + size * (item.x * cos - item.y * sin), y: y + size * (item.x * sin + item.y * cos),
          font: item.font.key, size, color, rotate: degrees(angle), xSkew: degrees(0), ySkew: degrees(0),
        }));
      }
      return marked ? [...out, endMarkedContent()] : out;
    }
    return { fonts, operators, widthOfTextAtSize: (text, size) => layout(text).width * size,
      ascent: Math.max(...faces.map(({ face, scale }) => face.ascent * scale)),
      descent: Math.max(...faces.map(({ face, scale }) => -face.descent * scale)) };
  }
  return { layout, embed };
}
