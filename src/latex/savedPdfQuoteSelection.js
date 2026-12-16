import { citationStreamText } from '../pdf/citation-passages.js';
import { isSavedPdfExcerptQuote } from './savedPdfEvidence.js';

const maxTextItems = 4_096;
const maxTextUnits = 64 * 1024;

export function savedPdfQuoteText(items) {
  if (items.length > maxTextItems || items.some(item => typeof item.str !== 'string')) return null;
  const text = citationStreamText(items);
  if (text.length > maxTextUnits || !text.trim()) return null;
  let offset = 0;
  const starts = items.map(({ str, hasEOL }) => {
    const start = offset;
    offset += str.length + (hasEOL ? 1 : 0);
    return start;
  });
  return { text, items, starts };
}

export function exactSavedPdfSelection(text, from, to) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || to > text.length) return null;
  const raw = text.slice(from, to);
  const quote = raw.trim();
  const start = from + raw.length - raw.trimStart().length;
  if (!isSavedPdfExcerptQuote(quote) || text.indexOf(quote) !== start || text.indexOf(quote, start + 1) !== -1) return null;
  return quote;
}

export function exactSavedPdfRange(projection, layer, spans, range) {
  function offsetAt(node, offset, start) {
    if (node === layer) {
      const children = layer.childNodes;
      for (let index = start ? offset : offset - 1; index >= 0 && index < children.length; index += start ? 1 : -1) {
        const child = children[index];
        const position = offsetAt(child, start ? 0 : child.childNodes.length, start);
        if (position !== null) return position;
      }
      return null;
    }
    const textNode = node.nodeType === 3 ? node : node.firstChild;
    const index = spans.indexOf(textNode?.parentElement);
    const item = projection.items[index];
    if (!item || textNode?.nodeType !== 3 || textNode.data !== item.str) return null;
    const local = node === textNode ? offset : offset === 0 ? 0 : offset === 1 ? item.str.length : -1;
    return local >= 0 && local <= item.str.length ? projection.starts[index] + local : null;
  }

  return exactSavedPdfSelection(projection.text,
    offsetAt(range.startContainer, range.startOffset, true), offsetAt(range.endContainer, range.endOffset, false));
}
