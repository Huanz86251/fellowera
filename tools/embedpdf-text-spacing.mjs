// EmbedPDF 3.2 rounds point measurements to tenths in FreeText rich content.
// A 14 pt label on a triple-unit page can become 14.1 pt and reflow a line.
// Restore the writer's own declarations before its normal appearance pass.
function preciseSpacing(input, read, write) {
  const needsPrecision = value => Number.isFinite(value) && Math.round(value * 10) / 10 !== value;
  const dimensions = (style = {}) => ({
    'font-size': style.size, 'letter-spacing': style.letterSpacing,
    'line-height': style.lineHeight, 'text-indent': style.textIndent,
    'margin-top': style.margins?.top, 'margin-right': style.margins?.right,
    'margin-bottom': style.margins?.bottom, 'margin-left': style.margins?.left,
  });
  const needsCorrection = style => Object.values(style).some(needsPrecision);
  const body = dimensions(input.body);
  let needed = needsCorrection(body);
  const paragraphs = input.paragraphs.map(paragraph => {
    const style = dimensions(paragraph);
    needed ||= needsCorrection(style);
    const spans = [];
    for (const { style: run } of paragraph.runs) {
      // Explicit values create declarations even if they equal the body.
      if (run?.size === undefined && run?.letterSpacing === undefined) continue;
      spans.push(run);
      needed ||= needsPrecision(run.size) || needsPrecision(run.letterSpacing);
    }
    return { style, spans };
  });
  if (!needed) return;
  const xml = read();
  if (!xml) return;
  let index = -1, span = 0, matched = true, bodies = 0;
  const complete = () => index < 0 || paragraphs[index]?.spans.length === span;
  // Only edit point values in the writer's style attributes. A missing run
  // or an unexpected value leaves the entire native output untouched.
  const corrected = xml.replace(/<(body|p|span) [^<>]*>/gu, (tag, kind) => {
    if (kind === 'body') bodies++;
    if (kind === 'p') {
      matched &&= complete();
      index++;
      span = 0;
    }
    return tag.replace(/ style="([^"]*)"/u, (attribute, css) => {
      let style = kind === 'body' ? body : paragraphs[index]?.style;
      if (kind === 'span') {
        const hasSize = /(?:^|;)font-size:/u.test(css);
        const hasSpacing = /(?:^|;)letter-spacing:/u.test(css);
        if (!hasSize && !hasSpacing) return attribute;
        const run = paragraphs[index]?.spans[span++];
        if (hasSize !== (run?.size !== undefined) || hasSpacing !== (run?.letterSpacing !== undefined)) matched = false;
        style = dimensions(run);
      }
      const result = css.replace(/(^|;)(font-size|letter-spacing|line-height|text-indent|margin-(?:top|right|bottom|left)):([^;]*)/gu,
        (property, prefix, key, number) => {
          const value = style?.[key];
          if (!/^-?\d+\.\dpt$/u.test(number) || !Number.isFinite(value) || Math.abs(parseFloat(number) - value) > .050001) matched = false;
          return needsPrecision(value) ? prefix + key + ':' + Number(value.toFixed(6)) + 'pt' : property;
        });
      return ' style="' + result + '"';
    });
  });
  if (matched && bodies === 1 && index + 1 === paragraphs.length && complete() && corrected !== xml) write(corrected);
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
