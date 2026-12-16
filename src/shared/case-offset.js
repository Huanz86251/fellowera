export function sourceLowercaseOffset(source, lowercase, offset, start) {
  if (source.length === lowercase.length) return offset;
  let original = 0;
  let lower = 0;
  for (const character of source) {
    if (lower === offset) return original;
    lower += character.toLowerCase().length;
    if (lower > offset) return original + (start ? 0 : character.length);
    original += character.length;
  }
  return original;
}

// Keep UTF-16 offsets and surrounding quotation marks intact.
export function wordApostrophes(text) {
  return text.includes('’') ? text.replace(/(?<=\p{L})’(?=\p{L})/gu, "'") : text;
}
