import { PDFName } from 'pdf-lib';
import { loadScriptFonts, requiresScriptLayout } from './pdf-script-fonts.js';
import { pdfTextWithFallback, selectPdfTextFont } from './pdf-text-layout.js';

// Names, source excerpts and the interface can use different scripts on one
// line. Measure and paint with the same shaped runs as the text editor.
export async function reportText(pdf, values, signal, base) {
  const sample = [...values, 'FellowEra 0123456789 · / [U+ABCDEF] …'];
  let font, missing;
  if (requiresScriptLayout(sample)) {
    const layout = await loadScriptFonts(sample, signal, base);
    missing = layout.missing;
    font = await layout.embed(pdf, signal, { visualRtlLigatures: true });
  } else {
    ({ font, missing } = await selectPdfTextFont(pdf, sample, signal, base));
  }
  const unavailable = new Set(missing);
  const clean = text => pdfTextWithFallback(text, unavailable);
  // Keep ascending numeric ranges together inside an RTL paragraph.
  const isolate = text => font.operators && /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(text) ?
    text.replace(/\d+(?:-\d+)+(?:, \d+(?:-\d+)*)*/gu, '\u2066$&\u2069') : text;
  const measure = (text, size) => font.widthOfTextAtSize(isolate(text), size);
  const prepared = new WeakSet();
  function draw(page, text, x, y, size, color, available) {
    if (!text) return;
    const line = clean(text);
    if (available) {
      const width = measure(line, size);
      if (width > available) size *= available / width;
    }
    if (!font.operators) {
      page.drawText(line, { x, y, size, color, font });
      return;
    }
    if (!prepared.has(page)) {
      for (const [name, ref] of Object.entries(font.fonts)) page.node.setFontDictionary(PDFName.of(name), ref);
      prepared.add(page);
    }
    page.pushOperators(...font.operators(isolate(line), { x, y, size, color, preferGlyphText: true }));
  }
  return { clean, measure, draw, missing };
}
