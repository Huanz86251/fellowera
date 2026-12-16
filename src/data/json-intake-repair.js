import { StructuredIssue } from './diagnostics.js';
import { limits } from './json.js';

const quotes = new Map([['"', '"'], ["'", "'"], ['`', '`'], ['“', '”'], ['‘', '’'], ['„', '”'], ['‚', '’']]);
const whitespace = /[\t\r\n ]/u;

function skipTrivia(text, index) {
  while (index < text.length) {
    if (whitespace.test(text[index])) index++;
    else if (text.startsWith('//', index)) {
      index += 2;
      while (index < text.length && text[index] !== '\r' && text[index] !== '\n') index++;
    } else if (text.startsWith('/*', index)) {
      const end = text.indexOf('*/', index + 2);
      index = end === -1 ? text.length : end + 2;
    } else break;
  }
  return index;
}

function skipQuoted(text, index, quote) {
  while (++index < text.length) {
    if (text[index] === quote) return index + 1;
    if (text[index] === '\\') index++;
  }
  return text.length;
}

function nextProperty(text, index, quote) {
  return quote && text[skipTrivia(text, skipQuoted(text, index, quote))] === ':';
}

export function nonFiniteLiterals(text) {
  if (text.length > limits.editChars || (!text.includes('NaN') && !text.includes('Infinity'))) return [];
  const literals = [];
  const word = /(?:[+-]?Infinity|NaN)(?=[\t\r\n ,:\/}\]]|$)/uy;
  let previous = '';
  let depth = 0;
  let newLine = false;
  let index = skipTrivia(text, 0);
  while (index < text.length) {
    const character = text[index];
    const quote = quotes.get(character);
    if (quote) {
      index = skipQuoted(text, index, quote);
      previous = quote;
    } else {
      word.lastIndex = index;
      const beginsValue = !previous || previous === '[' || previous === ',' || previous === ':' || depth === 0 && newLine;
      const match = beginsValue && word.exec(text);
      const nextIndex = match ? skipTrivia(text, word.lastIndex) : index;
      const next = text[nextIndex];
      const nextRecord = match && depth === 0 && /[\r\n]/u.test(text.slice(word.lastIndex, nextIndex)) && next !== ':';
      if (match && (next === undefined || next === ',' || next === ']' || next === '}' || nextRecord || nextProperty(text, nextIndex, quotes.get(next)))) {
        literals.push({ offset: index, token: match[0] });
        index = word.lastIndex;
      } else index++;
      if (character === '[' || character === '{') depth++;
      else if (character === ']' || character === '}') depth--;
      previous = character;
    }
    const following = skipTrivia(text, index);
    newLine = following > index && /[\r\n]/u.test(text.slice(index, following));
    index = following;
  }
  return literals;
}

export async function repairIntakeJson({ text, nonFinite }) {
  const { repairJson } = await import('./operations.js');
  if (!text || text.length > limits.editChars) return repairJson({ text });
  const literals = nonFiniteLiterals(text);
  if (!literals.length) return repairJson({ text });
  if (nonFinite !== 'null' && nonFinite !== 'string') {
    throw new StructuredIssue('repair-non-finite', 'Choose how to replace non-finite numbers before repairing.', { count: literals.length });
  }
  const parts = [];
  let start = 0;
  for (const { offset, token } of literals) {
    parts.push(text.slice(start, offset), nonFinite === 'null' ? 'null' : JSON.stringify(token));
    start = offset + token.length;
  }
  parts.push(text.slice(start));
  return repairJson({ text: parts.join('') });
}
