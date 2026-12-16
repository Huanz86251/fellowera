// Type 1 TeX fonts can print a spacing accent first, then move the pen
// backwards to print its base. PDF.js often groups the accent with the
// preceding word fragment. Reconstruct the selectable line, never the PDF.
const marks = new Map([
  ['´', '\u0301'], ['`', '\u0300'], ['¨', '\u0308'], ['¸', '\u0327'],
  ['ˆ', '\u0302'], ['^', '\u0302'], ['˜', '\u0303'], ['~', '\u0303'],
  ['˚', '\u030a'], ['ˇ', '\u030c'], ['˘', '\u0306'], ['˙', '\u0307'],
  ['¯', '\u0304'], ['˝', '\u030b'],
]);

function trailingMark(item) {
  return item?.dir === 'ltr' && !item.hasEOL && marks.get(item.str?.at(-1));
}

function joinOverprint(left, right) {
  const mark = trailingMark(left);
  if (!mark || right.dir !== 'ltr' || !left.fontName || left.fontName !== right.fontName ||
      !right.str || !/^[A-Za-zıȷ]/u.test(right.str) || !(left.width > 0 && right.width > 0)) return null;
  const [a, b, c, d, x, y] = left.transform;
  const [e, f, g, h, u, v] = right.transform;
  if (a !== e || b !== f || c !== g || d !== h) return null;
  // Measure in the writing direction, including rotated text. A normal
  // apostrophe, literal caret, adjacent line or superscript must stay separate.
  const em = Math.hypot(a, b);
  const advance = ((u - x) * a + (v - y) * b) / em;
  const lift = ((u - x) * b - (v - y) * a) / em;
  const overlap = (left.width - advance) / em;
  const standalone = left.str.length === 1;
  if (!(overlap >= 0.2 && overlap <= 0.95 && Math.abs(lift) <= em * (standalone ? 0.32 : 0.04) &&
      (standalone ? Math.abs(advance) <= em * 0.35 : advance > 0))) return null;
  const base = right.str[0] === 'ı' ? 'i' : right.str[0] === 'ȷ' ? 'j' : right.str[0];
  const letter = (base + mark).normalize('NFC');
  if (letter.length !== 1) return null;
  const str = left.str.slice(0, -1) + letter + right.str.slice(1);
  return standalone ? { ...right, str } : { ...left, str, width: advance + right.width, hasEOL: right.hasEOL };
}

function compose(items) {
  let output;
  for (let i = 1; i < items.length; i++) {
    const combined = joinOverprint(output ? output.at(-1) : items[i - 1], items[i]);
    if (combined) {
      output ??= items.slice(0, i);
      output[output.length - 1] = combined;
    } else output?.push(items[i]);
  }
  return output ?? items;
}

export async function readPrintedPage(page) {
  const content = await page.getTextContent();
  const items = compose(content.items);
  return items === content.items ? content : { ...content, items };
}

// The same span boundaries must reach both the search index and the DOM.
// Keep only an unfinished accent run across PDF.js chunks, forwarding styles
// immediately even when a chunk contains no visible text.
export function printedTextStream(stream, prepare) {
  let pending;
  return stream.pipeThrough(new TransformStream({
    transform(chunk, queue) {
      let items = compose(pending ? [pending, ...chunk.items] : chunk.items);
      pending = trailingMark(items.at(-1)) ? items.at(-1) : null;
      if (pending) items = items.slice(0, -1);
      queue.enqueue(prepare(items === chunk.items ? chunk : { ...chunk, items }));
    },
    flush(queue) {
      if (pending) queue.enqueue(prepare({ items: [pending], styles: {} }));
    },
  }));
}
