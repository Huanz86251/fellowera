import { readOcrCrop } from './ocr-crop.js';
import { matchesBodyIndent } from './pdf-word-list-layout.js';
import { wordListMarkerOptions } from './pdf-word-lists.js';
import { scanBodyInset } from './pdf-word-scan-layout.js';
import { runInTableArea } from './table-grid.js';

const han = /\p{Script=Han}/u;
const certain = 75;
const whitelist = '0123456789、.．';

export function scanQuoteFragment({ text }, source) {
  if (!/^[”’]\p{Script=Han}/u.test(text)) return false;
  const [quote, letter] = source.symbols ?? [];
  if (quote?.text !== text[0] || !letter?.bbox || !quote.bbox || !han.test(letter.text)) return false;
  const { x0, x1, y0, y1 } = quote.bbox;
  const next = letter.bbox;
  const height = next.y1 - next.y0;
  // A phantom quote can be a narrow slice of the adjacent Han character's box.
  return height > 0 && x1 > x0 && x1 - x0 <= height * .45 && Math.abs(x1 - next.x0) <= height * .1 &&
    Math.abs(y0 - next.y0) <= height * .15 && Math.abs(y1 - next.y1) <= height * .15;
}

function markerRows(words, reserved) {
  const lines = new Map();
  for (const word of words) {
    if (!lines.has(word.line)) lines.set(word.line, []);
    lines.get(word.line).push(word);
  }
  const rows = [];
  for (const [marker, ...body] of lines.values()) {
    const first = body[0];
    if (!first || !body.some(({ text }) => han.test(text))) continue;
    const ordinal = wordListMarkerOptions(marker.text).find(({ format, prefix, suffix }) =>
      format === 'decimal' && !prefix && ['.', '．', '、'].includes(suffix));
    const size = marker.lineHeight ?? marker.height;
    if (!ordinal || first.x - marker.x - marker.width < size * .13 ||
        reserved.some((area) => runInTableArea(marker, area) || runInTableArea(first, area))) continue;
    rows.push({ marker, body, first, number: ordinal.number, size,
      textX: first.x, textInset: scanBodyInset(first.text, size) });
  }
  return rows.filter((row, i) => consecutive(rows[i - 1], row) || consecutive(row, rows[i + 1]));
}

function consecutive(previous, next) {
  if (!previous || !next || next.number !== previous.number + 1) return false;
  const size = Math.min(previous.size, next.size);
  const step = next.marker.baseline - previous.marker.baseline;
  return step > size * .45 && step <= size * 3.4 && matchesBodyIndent(previous, next, size * .5);
}

function markerBox({ marker, first, size }) {
  return { left: marker.x - size * .28, top: marker.y - size * .3,
    right: Math.min(first.x - size * .055, marker.x + marker.width + size * 1.05),
    bottom: Math.max(marker.y + marker.height, marker.baseline) + size * .32 };
}

function bodyBox(row, box) {
  const { body, first, size } = row;
  return { left: Math.max(box.right, first.x - size * .12),
    top: Math.min(box.top, ...body.map(({ y }) => y - size * .16)),
    right: Math.max(...body.map(({ x, width }) => x + width)) + size * .55,
    bottom: Math.max(box.bottom, ...body.map(({ y, height }) => y + height + size * .16)) };
}

const compact = (text) => text?.replace(/\s+/gu, '');

async function readMarker(engine, source, canvas, row, box, scale, signal, expected) {
  const result = await readOcrCrop(engine, source, canvas, box, scale, signal, { whitelist, sample: 2, border: 24 });
  if (!result || result.confidence >= certain) return result;
  // Enlarging a small numeral can obscure the diagonal mark beside it. Keep its original sampling for a second look.
  const { marker, first, size } = row;
  const wider = { left: box.left, right: first.x - size * .03,
    top: marker.baseline - size * 1.14, bottom: marker.baseline + size * .33 };
  const retry = await readOcrCrop(engine, source, canvas, wider, scale, signal, { whitelist, border: 16 });
  return retry?.text?.trim() === expected ? retry : result;
}

export async function reviewScanMarkers(engine, { blob, scale }, words, quoteFragments, reserved, signal) {
  const rows = markerRows(words, reserved).filter(({ marker, first }) => !marker.text.endsWith('、') || quoteFragments.has(first));
  if (!rows.length) return [];
  const canvas = document.createElement('canvas');
  const reviews = [];
  let source;
  try {
    source = await createImageBitmap(blob);
    for (const row of rows) {
      signal.throwIfAborted();
      const { marker, first, number, body } = row;
      const box = markerBox(row);
      const review = { marker, first };
      reviews.push(review);
      const expected = number + '、';
      if (marker.text !== expected) {
        const reread = await readMarker(engine, source, canvas, row, box, scale, signal, expected);
        if (reread?.confidence >= certain && reread.text?.trim() === expected) {
          review.label = expected;
          review.confidence = reread.confidence;
        }
      }
      if (quoteFragments.has(first)) {
        const reread = await readOcrCrop(engine, source, canvas, bodyBox(row, box), scale, signal);
        const original = compact(body.map(({ text }) => text).join(''));
        if (reread?.confidence >= certain && compact(reread.text) === original.slice(1)) review.removeQuote = true;
      }
    }
  } catch {
    signal.throwIfAborted();
  } finally {
    source?.close();
    canvas.width = canvas.height = 0;
  }
  return reviews.filter(({ label, removeQuote }) => label || removeQuote);
}

export function applyScanMarkerReviews(words, reviews) {
  if (!reviews?.length) return words;
  const available = new Set(words);
  const replacements = new Map();
  for (const { marker, first, label, confidence, removeQuote } of reviews) {
    if (!available.has(marker) || !available.has(first)) continue;
    if (label) replacements.set(marker, { ...marker, text: label, confidence });
    if (removeQuote) replacements.set(first, { ...first, text: first.text.slice(1) });
  }
  return words.map((word) => replacements.get(word) ?? word);
}
