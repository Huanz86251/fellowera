const start = String.raw`\[\s*\d{1,6}`;
const end = String.raw`\s*\]`;
export const singleNumberedCitationPattern = start + end;
export const groupedNumberedCitationPattern = start + String.raw`(?:\s*[,;–—-]\s*\d{1,6})+` + end;
export const numberedCitationPattern = '(?:' + singleNumberedCitationPattern + '|' + groupedNumberedCitationPattern + ')';
export const numberedCitationLimit = 24;

const wholeMarker = new RegExp('^' + numberedCitationPattern + '$', 'u');
const rangeSeparator = /^\s*[–—-]\s*$/u;

export function numberedCitationParts(quote) {
  if (!wholeMarker.test(quote)) return null;
  const tokens = [...quote.matchAll(/\d{1,6}/gu)].map(({ 0: number, index: from }) =>
    ({ number, from, to: from + number.length }));
  const implied = new Set();
  let previousRange = false;
  let incomplete = tokens.length > numberedCitationLimit;
  for (let index = 1; index < tokens.length; index++) {
    const first = tokens[index - 1];
    const last = tokens[index];
    const isRange = rangeSeparator.test(quote.slice(first.to, last.from));
    if (isRange) {
      const start = Number(first.number);
      const end = Number(last.number);
      const padded = first.number.startsWith('0') || last.number.startsWith('0');
      if (previousRange || end <= start || end - start - 1 + implied.size + tokens.length > numberedCitationLimit ||
          padded && first.number.length !== last.number.length) incomplete = true;
      else for (let value = start + 1; value < end; value++) {
        implied.add(padded ? String(value).padStart(first.number.length, '0') : String(value));
      }
    }
    previousRange = isRange;
  }
  const explicit = new Set(tokens.map(({ number }) => number));
  return { tokens, implied: [...implied].filter((number) => !explicit.has(number)), incomplete };
}
