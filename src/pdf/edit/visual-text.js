import { boundaryTextOffset, buildSnippet, matchPageText, sliceText } from '@embedpdf/engine-core';
import { foldSearchLetters } from '../script-spacing.js';

const rtl = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
const number = /\p{Nd}/u;
export const usesRtlText = (text) => rtl.test(text);

// PDFium sometimes emits Arabic in painting order. The separately painted
// dots can split a word across multiple runs and even apparent newlines.
// Keep each positioned character's original index for verified redactions.
function positionedRows(snapshot, layout) {
  const cells = [];
  for (const run of layout.runs) {
    for (const [index, glyph] of run.glyphs.entries()) {
      if (glyph.empty || !glyph.loose) continue;
      const start = run.start + index;
      const text = sliceText(snapshot, { start, count: 1 });
      if (!text) continue;
      const { x, y, width, height } = glyph.loose;
      cells.push({ start, text, size: run.fontSize, box: glyph.tight ?? glyph.loose,
        x: x + width / 2, y: y + height / 2 });
    }
  }
  const rows = [];
  for (const cell of cells.sort((a, b) => a.y - b.y)) {
    let row = rows.at(-1);
    if (!row || cell.y - row.y > cell.size * .76) {
      row = { y: cell.y, cells: [] };
      rows.push(row);
    }
    row.cells.push(cell);
    row.y += (cell.y - row.y) / row.cells.length;
  }
  return rows;
}

// LTR words and decimal numbers still advance left-to-right within a
// right-to-left paragraph. Keep trailing sentence punctuation outside.
function logicalCells(cells) {
  const ordered = cells.sort((a, b) => b.x - a.x || a.start - b.start);
  for (let i = 0; i < ordered.length; i++) {
    const first = ordered[i].text;
    const percentage = /^[%٪]$/u.test(first) && number.test(ordered[i + 1]?.text ?? '');
    if (!percentage && !number.test(first) && !/\p{Script=Latin}/u.test(first)) continue;
    let end = i + 1;
    while (end < ordered.length) {
      const char = ordered[end].text;
      if (!/[\p{Script=Latin}\p{Nd}]/u.test(char) &&
          !(/^[.,٫٬]$/u.test(char) && number.test(ordered[end + 1]?.text ?? ''))) break;
      end++;
    }
    for (let a = i, b = end - 1; a < b; a++, b--) [ordered[a], ordered[b]] = [ordered[b], ordered[a]];
    i = end - 1;
  }
  return ordered;
}

function visualSegment(cells, row) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { box } of cells) {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  // Arabic dots and vowel marks can have no Unicode text of their own.
  // Include the marks, but clip at the neighbouring word's actual ink.
  if (cells.some(({ text }) => /\p{Script=Arabic}/u.test(text))) {
    const inset = cells[0].size * .3;
    top -= inset;
    bottom += inset;
    const low = cells.reduce((n, cell) => Math.min(n, cell.x), Infinity);
    const high = cells.reduce((n, cell) => Math.max(n, cell.x), -Infinity);
    for (const cell of row) {
      if (!cell.text.trim()) continue;
      if (cell.x < low) left = Math.max(left, cell.box.x + cell.box.width + .1);
      if (cell.x > high) right = Math.min(right, cell.box.x - .1);
    }
  }
  return horizontalSegment(left, top, right, bottom, -1);
}

function horizontalSegment(left, top, right, bottom, advance) {
  const rect = { x: left, y: top, width: right - left, height: bottom - top };
  const quad = { upperLeft: { x: left, y: top }, upperRight: { x: right, y: top },
    lowerLeft: { x: left, y: bottom }, lowerRight: { x: right, y: bottom } };
  return { advance, rect, quad };
}

function sourceRanges(cells) {
  const result = [];
  for (const { start } of cells.sort((a, b) => a.start - b.start)) {
    const previous = result.at(-1);
    if (previous && start === previous.start + previous.count) previous.count++;
    else result.push({ start, count: 1 });
  }
  return result;
}

export function visualMatches(snapshot, layout, query) {
  const hits = [];
  const fold = (text) => foldSearchLetters(text, query.matchCase, !query.matchDiacritics);
  const term = { ...query, text: fold(query.text) };
  for (const row of positionedRows(snapshot, layout)) {
    if (!row.cells.some((cell) => rtl.test(cell.text))) continue;
    const map = [];
    let text = '';
    for (const cell of logicalCells(row.cells)) {
      text += cell.text;
      for (let n = 0; n < cell.text.length; n++) map.push(cell);
    }
    for (const range of matchPageText(fold(text), term)) {
      const selected = [...new Set(map.slice(range.start, range.start + range.count))];
      if (selected.some((cell, i) => i && Math.abs(cell.x - selected[i - 1].x) > cell.size * 3)) continue;
      const segments = [visualSegment(selected, row.cells)];
      if (segments[0].rect.width <= 0 || segments[0].rect.height <= 0) continue;
      const ranges = sourceRanges(selected);
      hits.push({ ...ranges[0], ...(ranges.length > 1 && { ranges }), segments,
        ...(query.snippets && { snippet: buildSnippet(text, range) }) });
    }
  }
  return hits;
}

// After a bidi edit, PDFium can return the untouched numbers and
// punctuation in a different sequence. Compare the exact multiset of
// characters *and their positions*. Missing or extra ink must still fail.
export function retainedGlyphsEqual(before, beforeLayout, ranges, after, afterLayout, inkChecks) {
  const removed = new Uint8Array(before.charCount);
  for (const { start, count } of ranges) removed.fill(1, start, start + count);
  const counts = new Map();
  const marks = [];
  function visit(snapshot, layout, original) {
    let seen = 0;
    for (const run of layout.runs) for (const [index, glyph] of run.glyphs.entries()) {
      const start = run.start + index;
      if (start !== seen++) return false;
      if (original && removed[start]) continue;
      let text = sliceText(snapshot, { start, count: 1 }).replace(/\s/gu, '');
      // PDFium mirrors a bracket when removing a Latin run immediately
      // before RTL text changes its direction. Normalise that specific
      // transition only, still checking the same ink box and multiplicity.
      if (/^[()]$/u.test(text)) {
        const at = boundaryTextOffset(snapshot, start);
        if (!/[\p{Script=Latin}\p{N}]$/u.test(snapshot.text.slice(Math.max(0, at - 1), at)) &&
            /^[ \t]*[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(snapshot.text.slice(at + 1, at + 16))) {
          text = text === ')' ? '(' : ')';
        }
      }
      if (!text) continue;
      const box = glyph.tight;
      if (!box && !/^\p{Cf}+$/u.test(text)) return false;
      const key = JSON.stringify([text, ...(box ? [box.x, box.y, box.width, box.height].map((v) => v.toFixed(4)) : [])]);
      const quantity = counts.get(key) ?? 0;
      const small = inkChecks && box && /\p{Script=Arabic}/u.test(text) &&
        box.width < run.fontSize * .3 && box.height < run.fontSize * .6;
      if (original) {
        counts.set(key, quantity + 1);
        if (small) marks.push({ text, box });
      } else if (!quantity) {
        if (!small || !marks.some((other) => other.text === text &&
            Math.max(box.x, other.box.x) < Math.min(box.x + box.width, other.box.x + other.box.width) &&
            Math.abs(box.y - other.box.y) < run.fontSize * .6 &&
            Math.abs(box.height - other.box.height) > run.fontSize * .12)) return false;
        inkChecks.push(box);
      }
      else if (quantity === 1) counts.delete(key);
      else counts.set(key, quantity - 1);
    }
    return seen === snapshot.charCount;
  }
  return visit(before, beforeLayout, true) && visit(after, afterLayout, false) && !counts.size;
}

// A Thai/Lao SARA AM can be exposed by /ActualText as a single cell
// beside a small gap that actually contains its two printed components.
// Cover that gap only inside the same horizontal selection and baseline.
export function joinClusterSegments(segments) {
  const joined = [];
  for (const segment of segments) {
    const previous = joined.at(-1);
    const a = previous?.rect, b = segment.rect;
    const horizontal = (s) => s.advance === 1 && s.quad.upperLeft.y === s.quad.upperRight.y;
    if (a && horizontal(previous) && horizontal(segment) &&
        Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < Math.max(a.height, b.height) * .4 &&
        b.x >= a.x && b.x - a.x - a.width < Math.max(a.height, b.height) * .55) {
      joined[joined.length - 1] = horizontalSegment(a.x, Math.min(a.y, b.y),
        Math.max(a.x + a.width, b.x + b.width), Math.max(a.y + a.height, b.y + b.height), 1);
    } else joined.push(segment);
  }
  return joined;
}

// Some Indic pre-base vowels expose the entire cluster as /ActualText,
// with a box covering only the vowel. Bound the hidden base by the next
// occupied cell (including punctuation) on the same line.
export function finishPrebaseCluster(layout, chars, segments) {
  const last = segments.at(-1);
  if (last?.advance !== 1 || last.quad.upperLeft.y !== last.quad.upperRight.y) return segments;
  const index = chars.start + chars.count - 1;
  const run = layout.runs.find((item) => item.start <= index && item.start + item.glyphs.length > index);
  if (!run || run.rect.height > run.fontSize * .6 || run.glyphs.length < 2) return segments;
  const { x, y, width, height } = last.rect;
  let right = x + width + run.fontSize * .7;
  for (const candidate of layout.runs) {
    if (candidate === run || candidate.rect.x < x + width ||
        Math.abs(candidate.rect.y + candidate.rect.height / 2 - y - height / 2) > height * .65) continue;
    right = Math.min(right, candidate.rect.x - .1);
  }
  if (right <= x + width) return segments;
  return [...segments.slice(0, -1), horizontalSegment(x, y, right, y + height, 1)];
}
