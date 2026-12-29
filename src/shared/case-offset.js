// For comparison only. Lowercase first to expand ẞ as well as ß on the
// uppercase pass. Keep dotless i distinct and unify the two Greek sigmas.
export function caseFold(value) {
  const lower = value.toLowerCase();
  if (!/[^\x00-\x7f]/u.test(lower)) return lower;
  return lower.replace(/[^\u0131]+/gu, run => run.toUpperCase().toLowerCase()).replaceAll('ς', 'σ');
}

export function sourceLowercaseOffset(source, lowercase, offset, start, fold) {
  if (source.length === lowercase.length) return offset;
  let original = 0;
  let lower = 0;
  for (const character of source) {
    if (lower === offset) return original;
    lower += (fold ? fold(character) : character.toLowerCase()).length;
    if (lower > offset) return original + (start ? 0 : character.length);
    original += character.length;
  }
  return original;
}

// Keep UTF-16 offsets and surrounding quotation marks intact.
export function wordApostrophes(text) {
  return text.includes('’') ? text.replace(/(?<=\p{L})’(?=\p{L})/gu, "'") : text;
}
