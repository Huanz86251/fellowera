import { boundaryTextOffset, charRangeForTextOffsets, sliceText } from '@embedpdf/engine-core';

// PDFium can insert a word gap between separate glyphs used to paint one
// syllable. A real space has a cell, even when its ink box is empty.
const scripts = /[\u0900-\u0eff\u1000-\u109f\u1780-\u17ff]/u;
export const usesScriptSpacing = (text) => scripts.test(text);

function generatedSpace(snapshot, layout, offset) {
  const { start } = charRangeForTextOffsets(snapshot, { start: offset, count: 1 });
  const runs = layout.runs;
  let low = 0, high = runs.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (runs[mid].start > start) high = mid;
    else low = mid + 1;
  }
  const run = runs[low - 1];
  const glyph = run?.glyphs[start - run.start];
  return glyph?.empty && !glyph.space;
}

// An /ActualText cluster may be returned twice, once for the base glyph
// and again for its overprinted mark, with the following letter in between.
// Accept only identical clusters that overlap on the same visual line.
const clusterCache = new WeakMap();

export function overprintedClusters(snapshot, layout) {
  if (clusterCache.has(snapshot)) return clusterCache.get(snapshot);
  const { text } = snapshot;
  if (!scripts.test(text)) return [];
  const repeats = [];
  for (const hit of text.matchAll(/\p{L}\u17d2\p{L}\p{M}*|\p{L}\p{M}+/gu)) {
    const word = hit[0];
    if (!scripts.test(word)) continue;
    const at = hit.index;
    const begin = Math.max(0, at - word.length - 6);
    const previous = text.slice(begin, at).lastIndexOf(word);
    if (previous < 0) continue;
    const prior = begin + previous;
    const range = (start, count = word.length) => charRangeForTextOffsets(snapshot, { start, count });
    const first = range(prior), second = range(at);
    const a = layout.segments(first)[0]?.rect;
    const b = layout.segments(second)[0]?.rect;
    if (!a || !b) continue;
    // A Myanmar subscript can be painted below and just to the right
    // of its base, after the following space in the content stream.
    // Require that the duplicated mark is actually *before* that space.
    if (/\u1031/u.test(word) && at === prior + word.length + 1 && text[at - 1] === ' ' &&
        b.y > a.y + a.height * .75 && b.y < a.y + a.height * 1.25 &&
        b.x > a.x && b.x - a.x - a.width < a.height * .5) {
      const gap = layout.segments(range(at - 1, 1))[0]?.rect;
      if (gap && gap.x >= b.x + b.width && gap.x - b.x - b.width < a.height) {
        repeats.push({ first, second, detached: true });
        continue;
      }
    }
    if (Math.abs(a.y - b.y) > Math.max(a.height, b.height)) continue;
    const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    // A Khmer coeng can put a pre-base glyph just before its base,
    // with the preceding word's accent painted between them. Keep the
    // base as the anchor so the other word stays outside this selection.
    if (word.includes('\u17d2') && overlap > Math.min(a.width, b.width) * .12 &&
        a.x < b.x && Math.abs(a.height - b.height) > Math.max(a.height, b.height) * .1) {
      repeats.push({ first: second, second: first, detached: true });
      continue;
    }
    if (overlap < Math.min(a.width, b.width) * .3 && !(overlap >= -.1 && b.width < .6 * a.width && at - prior > word.length)) continue;
    repeats.push({ first, second });
  }
  clusterCache.set(snapshot, repeats);
  return repeats;
}

export function cleanScriptSpacing(snapshot, layout, selection = { start: 0, count: snapshot.charCount }, offsets) {
  const text = sliceText(snapshot, selection);
  if (!layout || !scripts.test(text)) return text;
  const from = boundaryTextOffset(snapshot, selection.start);
  const skip = new Set();
  for (const { first, second } of overprintedClusters(snapshot, layout)) {
    if (Math.min(first.start, second.start) < selection.start ||
        Math.max(first.start + first.count, second.start + second.count) > selection.start + selection.count) continue;
    const at = boundaryTextOffset(snapshot, second.start) - from;
    for (let index = 0; index < second.count; index++) skip.add(at + index);
  }
  let clean = '';
  for (let at = 0; at < text.length; at++) {
    if (skip.has(at)) continue;
    if (text[at] === ' ' && at && at + 1 < text.length && scripts.test(text[at - 1]) &&
        scripts.test(text[at + 1]) && generatedSpace(snapshot, layout, from + at)) continue;
    offsets?.push(at + from);
    clean += text[at];
  }
  return clean;
}

// Both dotted and dotless I fold to i in loose, case-insensitive searches.
// Keep the length unchanged so offsets still refer to the original text.
export function foldSearchI(text, matchCase) {
  return matchCase ? text : text.replace(/[İı]/gu, 'i');
}

// NFKD leaves these stroked letters intact. Keep the substitutions one
// UTF-16 unit each so a folded hit can still select the exact source text.
const strokes = { Đ: 'D', đ: 'd', Ł: 'L', ł: 'l', Ø: 'O', ø: 'o', Ħ: 'H', ħ: 'h' };
export function foldSearchLetters(text, matchCase, ignoreAccents) {
  text = foldSearchI(text, matchCase);
  if (!matchCase) text = text.replaceAll('ẞ', 'ß');
  if (ignoreAccents) text = text.replace(/[ĐđŁłØøĦħ]/gu, (letter) => strokes[letter]);
  // The Arabic and Persian keyboards commonly produce different letters
  // for the same search term. Keep original spellings in displayed text.
  return text.replace(/ی/gu, 'ي').replace(/ک/gu, 'ك');
}
