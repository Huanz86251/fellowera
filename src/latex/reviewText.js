import { createElement } from 'react';

// An exponent attached to a variable or a closing bracket is not a bold
// opener. Keep emphasis next to words in text written without spaces.
const boundary = /(?<![\p{L}\p{N}_)\]}])|(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])/u;
const bold = /\*\*(?!\s)([^*\n\r`]+)(?<!\s)\*\*(?!\*)/u;
const code = /`([^`\n\r]+)`(?!`)/u;
const unescaped = /(?<![\\*`])/u;
const inline = new RegExp(unescaped.source + '(?:(?:' + boundary.source + ')' + bold.source + '|' + code.source + ')', 'gu');

// Render a small inline subset in discussion prose only. Quotes, source
// excerpts, drafts, copy actions and the stored message retain the raw text.
export function reviewText(value) {
  if (typeof value !== 'string' || !/\*\*|`/u.test(value)) return value;
  const pieces = [];
  let start = 0;
  // No HTML parsing, URLs, nested markup or formatting across lines.
  for (const match of value.matchAll(inline)) {
    const token = match[1] ?? match[2];
    if (!token.trim() || token !== token.trim()) continue;
    if (match.index > start) pieces.push(value.slice(start, match.index));
    pieces.push(createElement(match[1] ? 'strong' : 'code', { key: match.index }, token));
    start = match.index + match[0].length;
  }
  if (!start) return value;
  if (start < value.length) pieces.push(value.slice(start));
  return pieces;
}
