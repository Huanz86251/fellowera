import { pageTextLimit } from '../pdf/layout.js';
import { pdfTopLeftPoint } from '../pdf/viewport.js';

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

function normalizedPrintedText(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"')
    .replace(/—/gu, '---').replace(/–/gu, '--').replace(/\u00ad/gu, '');
}

export function printedTextKey(text) {
  return normalizedPrintedText(text).replace(/\s/gu, '');
}

function numericPrintedText(text) {
  return text.replaceAll('−', '-').replaceAll(',', '.');
}

export function printedTextRuns(items, title, { joinHyphens = false, wholeItems = false, number = false, numberBoundaries, withOffsets = false } = {}) {
  if (!title) return [];
  if (number) title = numericPrintedText(title);
  const runs = [];
  // The search key joins text fragments. Numeric punctuation still respects printed separators.
  const breaks = number ? new Set() : null;
  let units = 0;
  const pieces = [];
  for (const item of items) {
    if (breaks && numberBoundaries?.has(item)) breaks.add(units);
    if (item.str) {
      const printed = normalizedPrintedText(item.str);
      const raw = number ? numericPrintedText(printed) : printed;
      let text = raw.replace(/\s/gu, '');
      if (joinHyphens && item.hasEOL) text = text.replace(/(?<=\p{L})-$/u, '');
      if (text && (units + text.length > pageTextLimit || runs.length >= 18_000)) return null;
      if (breaks) {
        let spaces = 0;
        for (const gap of raw.matchAll(/\s+/gu)) {
          breaks.add(units + gap.index - spaces);
          spaces += gap[0].length;
        }
      }
      if (text) {
        runs.push({ start: units, end: units + text.length, item });
        units += text.length;
        pieces.push(text);
      }
    }
    if (item.hasEOL) breaks?.add(units);
  }
  const text = pieces.join('');
  const matches = [];
  let first = 0;
  for (let at = text.indexOf(title); at >= 0; at = text.indexOf(title, at + 1)) {
    if (matches.length >= 80) return null;
    if (breaks) {
      const end = at + title.length;
      const from = breaks.has(at) ? at : breaks.has(at - 1) ? at - 1 : Math.max(0, at - 2);
      const to = breaks.has(end) ? end : breaks.has(end + 1) ? end + 1 : end + 2;
      const before = text.slice(from, at);
      const after = text.slice(end, to);
      if (/\d[.,]?$/.test(before) || /^[.,]?\d/.test(after) || /^\d/.test(title) && /(?:^|[^-])[-+−]$/u.test(before)) continue;
    }
    while (runs[first].end <= at) first++;
    let last = first + 1;
    while (runs[last - 1].end < at + title.length) last++;
    if (!wholeItems || runs[first].start === at && runs[last - 1].end === at + title.length) {
      const parts = runs.slice(first, last).map(({ item }) => item);
      matches.push(withOffsets ? { parts, from: at, to: at + title.length,
        start: { item: parts[0], offset: at - runs[first].start },
        end: { item: parts.at(-1), offset: at + title.length - runs[last - 1].start } } : parts);
    }
  }
  return matches;
}

function originalBoundary({ item, offset }, end) {
  if (!graphemes) return null;
  let key = '';
  let boundary = null;
  for (const { segment, index } of graphemes.segment(item.str)) {
    const part = printedTextKey(segment);
    if (!part) continue;
    if (end ? key.length + part.length === offset : key.length === offset) {
      boundary = index + (end ? segment.length : 0);
    }
    key += part;
  }
  return key === printedTextKey(item.str) ? boundary : null;
}

export function printedTextSlices(items, start, end) {
  const first = items.indexOf(start.item);
  const last = items.indexOf(end.item);
  if (first < 0 || last < first) return null;
  const from = originalBoundary(start, false);
  const to = originalBoundary(end, true);
  if (from === null || to === null || (first === last && from >= to)) return null;
  return items.slice(first, last + 1).map(({ str }, offset) => ({
    index: first + offset, text: str, from: offset ? 0 : from, to: first + offset === last ? to : str.length,
  })).filter((slice) => slice.from < slice.to);
}

export function printedTextBox(item, view, style) {
  const [a, b, c, d, x, y] = item.transform;
  const scale = Math.hypot(a, b);
  if (item.dir === 'ttb' || scale <= 0 || item.width <= 0) return null;
  const advance = item.width / scale;
  const ascent = style?.ascent ?? 0.82, descent = style?.descent ?? -0.18;
  const bounds = [[0, descent], [0, ascent], [advance, descent], [advance, ascent]].map(([along, height]) =>
    pdfTopLeftPoint(view, x + along * a + height * c, y + along * b + height * d));
  if (!bounds.every((point) => Number.isFinite(point.x + point.y))) return null;
  return { left: Math.min(...bounds.map((point) => point.x)), top: Math.min(...bounds.map((point) => point.y)),
    right: Math.max(...bounds.map((point) => point.x)), bottom: Math.max(...bounds.map((point) => point.y)) };
}
