import { groupedNumberedCitationPattern, numberedCitationParts, numberedCitationPattern, singleNumberedCitationPattern } from './citation-marker.js';

const numericCitation = new RegExp('\\s*' + numberedCitationPattern + '$', 'u');

export function withoutNumericCitation(quote) {
  return quote.trim().replace(numericCitation, '').trimEnd();
}

export function citationPassagePattern(quote, { allowRenumbering = false } = {}) {
  const text = quote.trim();
  const body = allowRenumbering ? withoutNumericCitation(text) : text;
  const literal = body.split(/\s+/u).map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s+');
  if (body === text) return literal;
  const parts = numberedCitationParts(text.slice(body.length).trimStart());
  return (body ? literal + '\\s*' : '') + (parts.tokens.length > 1 ? groupedNumberedCitationPattern : singleNumberedCitationPattern);
}

export function citationStreamText(items) {
  return items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('');
}
