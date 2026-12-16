import { sliceText } from '@embedpdf/engine-core';
import { lineJoin } from '../layout.js';
import { paragraphCharacterLimit, paragraphLineLimit, replacementLines } from './replacement.js';

function columnSpans(layout, range) {
  const segments = layout.segments(range);
  if (segments.length < 2) return segments.map((segment) => ({ range, segment }));
  const columns = segments.map((segment) => ({ start: null, end: null, segment }));
  for (let index = range.start; index < range.start + range.count; index += 1) {
    const quad = layout.charQuad(index);
    if (!quad) continue;
    const x = (quad.upperLeft.x + quad.lowerRight.x) / 2;
    const y = (quad.upperLeft.y + quad.lowerRight.y) / 2;
    const column = columns.find(({ segment: { rect } }) =>
      x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height);
    if (!column) continue;
    column.start ??= index;
    column.end = index + 1;
  }
  const present = columns.filter(({ start }) => start != null).sort((a, b) => a.start - b.start);
  if (present.some(({ end }, index) => index + 1 < present.length && end > present[index + 1].start)) return [];
  return present.map(({ start, end, segment }) => ({ range: { start, count: end - start }, segment }));
}

export function paragraphLines(page, layout) {
  if (!layout?.charCount || layout.charCount > 80_000) return [];
  const lines = [];
  let visited = 0;
  for (const { start, glyphs } of layout.runs) {
    let index = Math.max(start, visited);
    while (index < start + glyphs.length) {
      const range = layout.lineAt(index);
      if (!range?.count || range.start > index || range.start + range.count <= index) { index += 1; continue; }
      visited = index = range.start + range.count;
      for (const { range: span, segment } of columnSpans(layout, range)) {
        const [line] = replacementLines(page, { ...span, segments: [segment] }, { paragraph: true, visibleOnly: true }) ?? [];
        if (line) lines.push({ ...line, range: span, segment });
      }
    }
  }
  return lines.sort((a, b) => a.screen.y - b.screen.y || a.screen.x - b.screen.x);
}

function sameColumn(a, b) {
  const height = Math.min(a.height, b.height);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const left = Math.max(a.x, b.x);
  return Math.max(a.height, b.height) <= height * 1.18 && right - left > Math.min(a.width, b.width) * .62 &&
    Math.min(Math.abs(a.x - b.x), Math.abs(a.x + a.width - b.x - b.width),
      Math.abs(a.x + a.width / 2 - b.x - b.width / 2)) <= height * .4;
}

export function selectParagraph(lines, selection) {
  if (!selection?.count) return null;
  const endpoints = selection.paragraphEnds;
  const touched = endpoints ? endpoints.map((index) => lines.find(({ range }) => index != null &&
    range.start <= index && index < range.start + range.count)) : lines.filter(({ range }) =>
    range.start < selection.start + selection.count && selection.start < range.start + range.count);
  if (!touched.length || touched.some((line) => !line)) return null;
  const first = touched[0];
  const column = lines.filter(({ screen }) => sameColumn(first.screen, screen));
  const center = column.indexOf(first);
  if (center < 0) return null;
  let leading = 0;
  function grows(previous, next) {
    const gap = next.y - previous.y;
    const height = Math.max(previous.height, next.height);
    if (gap < height * .69 || gap > height * 1.78 || leading && Math.abs(gap - leading) > height * .29) return false;
    leading ||= gap;
    return true;
  }
  let low = center, high = center;
  const other = endpoints ? column.indexOf(touched[1]) : null;
  if (other === -1) return null;
  while (low > (other === null ? 0 : Math.min(center, other)) && grows(column[low - 1].screen, column[low].screen)) low -= 1;
  while (high < (other === null ? column.length - 1 : Math.max(center, other)) && grows(column[high].screen, column[high + 1].screen)) high += 1;
  const group = column.slice(low, high + 1);
  if (group.length > paragraphLineLimit || touched.some((line) => !group.includes(line)) ||
      group.reduce((sum, { range }) => sum + range.count, 0) > paragraphCharacterLimit) return null;
  return {
    lines: group.map(({ segment, ...line }) => line),
    segments: group.map(({ segment }) => segment),
  };
}

export function paragraphWording(snapshot, layout, lines) {
  const text = lines.map(({ range }) => sliceText(snapshot, range).trim());
  const draft = text.reduce((shown, next, index) => {
    if (!index) return next;
    const previous = lines[index - 1].range;
    const tail = previous.start + previous.count - 1;
    // The engine omits the discretionary glyph without inserting virtual line separators.
    const wrapsWord = tail + 1 === lines[index].range.start && layout.charQuad(tail) &&
      !sliceText(snapshot, { start: tail, count: 1 }) && /\p{L}$/u.test(shown) && /^\p{L}/u.test(next);
    return shown + (wrapsWord ? '' : lineJoin(shown, next)) + next;
  }, '');
  return { old: text.join('\n'), draft };
}
