// EmbedPDF 3.2 rounds letter spacing to tenths when serializing FreeText.
// A copy to a double-unit page can turn 0.5 pt into 0.4 pt and reflow a
// paragraph. Restore only the writer's own numeric declarations, immediately
// after it creates /RC and before its normal appearance generation.
function preciseSpacing(input, read, write) {
  const body = input.body?.letterSpacing ?? 0;
  const runs = [];
  for (const paragraph of input.paragraphs) {
    for (const run of paragraph.runs) {
      const value = run.style?.letterSpacing;
      if (value !== undefined && value !== body) runs.push(value);
    }
  }
  const needsPrecision = value => Number.isFinite(value) && Math.round(value * 10) / 10 !== value;
  if (!needsPrecision(body) && !runs.some(needsPrecision)) return;
  const xml = read();
  if (!xml) return;
  let index = 0, matched = true;
  // Ignore character data, including escaped markup. If the writer merged
  // runs or emitted an unfamiliar style, leave its complete output alone.
  const corrected = xml.replace(/<(body|span) [^<>]*>/gu, (tag, kind) =>
    tag.replace(/([;"])letter-spacing:(-?\d+\.\d)pt(?=[;"])/gu, (property, prefix, number) => {
      const value = kind === 'body' ? body : runs[index++];
      if (!Number.isFinite(value) || Math.abs(Number(number) - value) > .050001) matched = false;
      return needsPrecision(value) ? prefix + 'letter-spacing:' + Number(value.toFixed(6)) + 'pt' : property;
    }));
  if (matched && index === runs.length && corrected !== xml) write(corrected);
}

export function preserveTextSpacing(source) {
  const signature = 'writeRichText(fn, annotPtr, ';
  const end = '\n}\nfunction setVerticalAlign(fn, annotPtr, align) {';
  if (source.split(signature).length !== 4 || source.split(end).length !== 2) {
    throw new Error('Recheck the EmbedPDF FreeText spacing writer.');
  }
  return source.replaceAll(signature, 'writeRichText(fn, mem, annotPtr, ')
    .replace(end, () => `
  (${preciseSpacing})(input,
    () => readAnnotString(fn, mem, annotPtr, "RC"),
    value => writeAnnotString(fn, mem, annotPtr, "RC", value));${end}`);
}
