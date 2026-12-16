import { intersectArea } from './viewport.js';
import { readingProjection, textOccurrence } from './layout.js';

export function searchTextProjection(view, items) {
  const indexes = new Map();
  let index = 0;
  for (const item of items) if (typeof item.str === 'string') indexes.set(item, index++);
  return (item) => {
    const source = item.str;
    const text = source.trim();
    return { ...readingProjection(view, item), parts: [{
      text, source, item: indexes.get(item), offset: source.length - source.trimStart().length,
    }] };
  };
}

export function findPageOccurrence(content, term, occurrence, options) {
  const hit = textOccurrence(content.text, term, occurrence, { ...options, searchBreaks: content.searchBreaks, columnBreaks: content.columnBreaks });
  if (!hit) return null;
  const reading = [];
  const ranges = [];
  let complete = true;
  let offset = 0;
  for (const [index, block] of content.blocks.entries()) {
    if (!block.text) continue;
    const length = block.text.length;
    const start = Math.max(0, hit.start - offset);
    const end = Math.min(length, hit.end - offset);
    offset += length + 2;
    if (start >= end) continue;
    reading.push({ index, start, end });
    if (!block.parts || block.parts.map(({ text }) => text).join('') !== block.text) {
      complete = false;
      continue;
    }
    let cursor = 0;
    for (const part of block.parts) {
      const from = Math.max(0, start - cursor);
      const to = Math.min(part.text.length, end - cursor);
      cursor += part.text.length;
      if (from >= to || !part.text.slice(from, to).trim()) continue;
      if (part.item == null) complete = false;
      else ranges.push({ item: part.item, source: part.source, start: part.offset + from, end: part.offset + to });
    }
  }
  return { ranges: complete ? ranges : [], reading };
}

export function matchRectangles(paper, textDivs, match) {
  const bounds = paper.getBoundingClientRect();
  const clip = { x: 0, y: 0, width: bounds.width, height: bounds.height };
  const range = paper.ownerDocument.createRange();
  const rectangles = [];
  for (const { item, source, start, end } of match) {
    const span = textDivs[item];
    const node = span?.firstChild;
    if (!span?.isConnected || !paper.contains(span) || node?.nodeType !== Node.TEXT_NODE || node.data !== source || end > source.length) return [];
    range.setStart(node, start);
    range.setEnd(node, end);
    const visible = Array.from(range.getClientRects(), (rect) => intersectArea(clip, {
      x: rect.left - bounds.left, y: rect.top - bounds.top, width: rect.width, height: rect.height,
    })).filter(Boolean);
    if (!visible.length) return [];
    rectangles.push(...visible);
  }
  return rectangles;
}
