// Chromium emits positioned marks and reordered glyphs as short /ActualText
// spans. PDF.js flushes at BDC and EMC but discards the replacement string.
// Preserve the existing text layer geometry and marked-content boundaries.
// Coalesce only bounded, single-line spans. Never replace across lines, nested marks,
// XObjects or a large span with a single synthetic selection rectangle.
function adaptWorker(source) {
  function replace(anchor, replacement) {
    if (source.split(anchor).length !== 2) throw new Error('Recheck the pinned PDF.js ActualText adapter.');
    source = source.replace(anchor, () => replacement);
  }
  // A zero-advance space can carry an authored join control in a
  // Persian word. It must survive the normal whitespace elision.
  replace('        if (!keepWhiteSpace && category.isWhitespace) {', String.raw`
        const joining = replacement && /^[\u200c\u200d]$/u.test(replacement.str);
        if (joining) scaledDim = 0;
        if (!joining && !keepWhiteSpace && category.isWhitespace) {`);
  // In a ReversedChars paragraph the numeric parts of an identifier
  // may be separate text objects on either side of a dash. Avoid
  // joining them in visual order before the reader can position them.
  const begin = '          case OPS.beginText:\n            textState.textMatrix = IDENTITY_MATRIX.slice();';
  replace(begin, String.raw`          case OPS.beginText:
            if (reversedText && textContentItem.initialized && /^[\p{Nd}%٪–—-]/u.test(textContentItem.str[0])) flushTextContentItem();
            textState.textMatrix = IDENTITY_MATRIX.slice();`);
  replace('        dir: bidiResult.dir,', String.raw`        dir: reversedText && /^[%٪–—]$/u.test(text) ? "rtl" : bidiResult.dir,`);
  // Tesseract's invisible text runs use a mirrored text matrix to
  // advance from the right edge. Their strings are already logical.
  // Restore the left edge for selection and avoid a second bidi pass.
  const bidi = '      const bidiResult = bidi(text, -1, textChunk.vertical);';
  replace(bidi, bidi + String.raw`
      const [a, b, c, d, x, y] = textChunk.transform;
      if (bidiResult.dir === "rtl" && a * d < b * c && currentTextState?.font?.name === "GlyphLessFont") {
        const advance = Math.abs(textChunk.totalWidth) / Math.hypot(a, b);
        return { str: text, dir: "rtl", width: Math.abs(textChunk.totalWidth), height: Math.abs(textChunk.totalHeight),
          transform: [-a, -b, c, d, x + advance * a, y + advance * b], fontName: textChunk.fontName, hasEOL: textChunk.hasEOL };
      }`);
  const push = '      textContent.items.push(runBidiTransform(textContentItem));';
  replace(push, '      emitTextItem(runBidiTransform(textContentItem));');
  const anchor = '    function runBidiTransform(textChunk) {';
  replace(anchor, String.raw`
    let replacement;
    let reversedText = false;
    function emitTextItem(item) {
      if (replacement && replacement.items.length >= 256) finishReplacement(false);
      if (replacement) replacement.items.push(item);
      else textContent.items.push(item);
    }
    function finishReplacement(complete) {
      if (!replacement) return;
      const { str, items } = replacement;
      replacement = null;
      if (!items.length) return;
      const main = items.reduce((a, b) => b.width > a.width ? b : a);
      const [a, b, , , , y] = main.transform;
      const em = Math.hypot(a, b);
      if (!complete || Math.abs(b) > em * .1 || items.some(item =>
          item.dir === "ttb" || Math.abs(item.transform[5] - y) > em * .85)) {
        textContent.items.push(...items);
        return;
      }
      const transform = main.transform.slice();
      const x = Math.min(...items.map(item => item.transform[4]));
      const right = Math.max(...items.map(item => item.transform[4] + item.width));
      transform[4] = x;
      const dir = /^[\u200c\u200d]$/u.test(str) || /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(str) && /\p{L}/u.test(str) ? "rtl" : "ltr";
      // LibreOffice can put a decomposed vowel sign in a separate show
      // operator that is absent from the span's extracted boxes. Use the
      // physical pen position only within the same short, horizontal cluster.
      let edge = right;
      if (dir === "ltr" && textState.font && /[\u0900-\u0dff]\p{M}$/u.test(str)) {
        const [, , , , penX, penY] = getCurrentTextTransform();
        if (Math.abs(penY - y) < em * .1 && penX > right && penX - right < em * .8) edge = penX;
      }
      textContent.items.push({ ...main, transform, width: edge - x, str, dir });
    }
` + anchor);
  for (const kind of ['beginMarkedContent', 'beginMarkedContentProps', 'endMarkedContent']) {
    const start = '          case OPS.' + kind + ':\n            flushTextContentItem();';
    replace(start, start + '\n            finishReplacement(' + (kind === 'endMarkedContent') + ');' +
      (kind === 'beginMarkedContent' ? '\n            if (isName(args[0], "ReversedChars")) reversedText = true;' : '') +
      (kind !== 'beginMarkedContentProps' ? '' : String.raw`
            if (!intersector && args[1] instanceof Dict) {
              const raw = args[1].get("ActualText");
              if (typeof raw === "string" && raw.length <= 2050) {
                const alt = reversedText && args[1].get("Alt");
                const str = typeof alt === "string" && alt.length === raw.length &&
                  [...stringToPDFString(alt)].reverse().join("") === stringToPDFString(raw) ?
                  stringToPDFString(alt) : stringToPDFString(raw);
                if (str.trim() && !/[\r\n\0]/u.test(str)) replacement = { str, items: [] };
              }
            }`));
  }
  // Preserve ordering across early chunk sends and retain original text
  // if the marked-content sequence never closes.
  const send = '    function enqueueChunk(batch = false) {';
  replace(send, send + '\n      if (!batch) finishReplacement(false);');
  return source;
}

// Keep the same direct OCG identifier used by the renderer on marked
// text spans. Malformed optional content must not interrupt extraction.
function adaptLayers(source) {
  const anchor = '                type: "beginMarkedContentProps",';
  if (source.split(anchor).length !== 2) throw new Error('Recheck the pinned PDF.js optional-content adapter.');
  return source.replace(anchor, anchor + `
                layerId: isName(args[0], "OC") ? (() => {
                  try {
                    const group = parseMarkedContentProps(self.xref, args[1], resources);
                    return group?.type === "OCG" ? group.id : null;
                  } catch { return null; }
                })() : null,`);
}

export function exposePdfActualText() {
  return {
    name: 'pdfjs-actual-text',
    enforce: 'pre',
    transform(source, id) {
      if (id.includes('?worker&url')) return;
      const file = id.replaceAll('\\', '/').split('?')[0];
      if (/\/pdfjs-dist\/(?:legacy\/)?build\/pdf\.worker\.mjs$/u.test(file)) return adaptLayers(adaptWorker(source));
    },
  };
}
