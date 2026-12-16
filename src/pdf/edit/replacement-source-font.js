import { PDFArray, PDFDict, PDFHexString, PDFName, PDFObjectCopier, PDFRawStream, PDFRef } from 'pdf-lib';
import { contentText } from '../content-stream.js';
import { pdfTextAdvance } from '../layer-text.js';

const key = PDFName.of;
const mappings = new WeakMap();
const copies = new WeakMap();
const sourceFamily = (family) => family.replace(/^[A-Z]{6}\+/u, '');

// Invert only simple scalar mappings. A ligature, CMap inheritance or a
// custom glyph sequence requires shaping and cannot be encoded this way.
function unicodeCodes(stream, stride) {
  const body = contentText([stream], 1024 * 1024).replace(/%[^\r\n]*/gu, '');
  if (body.includes('usecmap') || stream.dict.has(key('UseCMap'))) return;
  const codes = new Map();
  let budget = 65536;
  for (const block of body.matchAll(/beginbf(char|range)\b([\s\S]*?)endbf\1\b/gu)) {
    const range = block[1] === 'range';
    const entries = range ? /<([\da-f]+)>\s*<([\da-f]+)>\s*<([\da-f]+)>/giu : /<([\da-f]+)>\s*<([\da-f]+)>/giu;
    if (block[2].replace(entries, '').trim()) return;
    for (const entry of block[2].matchAll(entries)) {
      if (entry[1].length !== stride * 2 || range && entry[2].length !== stride * 2) return;
      const first = Number.parseInt(entry[1], 16), last = range ? Number.parseInt(entry[2], 16) : first;
      budget -= last - first + 1;
      if (last < first || budget < 0) return;
      if (entry.at(-1).length !== 4) continue;
      const unicode = Number.parseInt(entry.at(-1), 16);
      for (let code = first; code <= last; code++) {
        const point = unicode + code - first;
        if (!code || !point || point >= 0xd800 && point <= 0xdfff || point > 0xffff) continue;
        const char = String.fromCharCode(point);
        codes.set(char, codes.has(char) ? null : code.toString(16).padStart(stride * 2, '0'));
      }
    }
  }
  return codes;
}

function sourceEncoding(font, text) {
  const type = font.lookup(key('Subtype'));
  const encoding = font.lookup(key('Encoding'))?.decodeText?.();
  const descendants = font.lookup(key('DescendantFonts'));
  const cid = descendants instanceof PDFArray && descendants.size() === 1 && descendants.lookup(0);
  const cmap = font.lookup(key('ToUnicode'));
  const descriptor = (cid || font).lookup(key('FontDescriptor'));
  // Retain Adobe's regional UCS-2 resources for native full-width runs.
  // Avoid guessing CIDs or applying Chinese glyph forms to a Japanese page.
  if (type === key('Type0') && cid instanceof PDFDict && !cmap && cid.lookup(key('DW'))?.asNumber?.() === 1000 &&
      !descriptor?.has(key('FontFile')) && !descriptor?.has(key('FontFile2')) && !descriptor?.has(key('FontFile3'))) {
    const system = cid.lookup(key('CIDSystemInfo'));
    const ordering = system?.lookup(key('Ordering'))?.decodeText?.();
    const expected = { Japan1: 'UniJIS-UCS2-H', Korea1: 'UniKS-UCS2-H', CNS1: 'UniCNS-UCS2-H' };
    if (system?.lookup(key('Registry'))?.decodeText?.() === 'Adobe' && Object.hasOwn(expected, ordering) &&
        encoding === expected[ordering] && /^[\u3001-\u303f\u3041-\u30ff\u4e00-\u9fa5\uac00-\ud7a3\uff01-\uff5e]+$/u.test(text)) {
      return { encodeText: (value) => PDFHexString.of(Array.from(value, (char) => char.charCodeAt(0).toString(16)).join('')),
        widthOfTextAtSize: (value, size) => value.length * size };
    }
  }
  if (!(cmap instanceof PDFRawStream) || !(descriptor instanceof PDFDict) || !descriptor.has(key('FontFile2'))) return;
  const stride = type === key('TrueType') ? 1 : type === key('Type0') && encoding === 'Identity-H' ? 2 : 0;
  if (!stride || !/^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{P}\p{N}\p{Sc} +−=]+$/u.test(text)) return;
  if (!mappings.has(font)) mappings.set(font, unicodeCodes(cmap, stride));
  const codes = mappings.get(font);
  const widths = new Map();
  for (const char of new Set(text)) {
    const code = codes?.get(char);
    if (!code) return;
    const raw = '<' + code + '>';
    const width = pdfTextAdvance(raw, [{ at: 0, end: raw.length }], { font, size: 1, charSpace: 0, wordSpace: 0 });
    if (!(width > 0 && width < 10000)) return;
    widths.set(char, width);
  }
  return { stride,
    encodedWidth: (value) => pdfTextAdvance(value, [{ at: 0, end: value.length }], { font, size: 1, charSpace: 0, wordSpace: 0 }),
    encodeText: (value) => PDFHexString.of(Array.from(value, (char) => codes.get(char)).join('')),
    widthOfTextAtSize: (value, size) => Array.from(value).reduce((total, char) => total + widths.get(char), 0) * size / 1000 };
}

function originalResource(page, family) {
  const resources = page.node.Resources()?.lookup(key('Font'));
  if (!(resources instanceof PDFDict)) return;
  const candidates = resources.keys().filter((id) => {
    const font = resources.lookup(id);
    const name = font instanceof PDFDict && font.lookup(key('BaseFont'))?.decodeText?.();
    return name && (name === family || sourceFamily(name) === family);
  });
  if (candidates.length !== 1) return;
  const id = candidates[0];
  return { id, font: resources.lookup(id), raw: resources.get(id) };
}

export function replacementTypefaceChanges(changes, page, placements) {
  for (const { family, font, retainsSourceFont } of placements) {
    if (!family || retainsSourceFont || font.sourceKey) continue;
    const original = sourceFamily(family);
    if (original !== font.name) changes.set(original, font.name);
    else {
      // An embedded subset and its local full-family substitute can carry
      // the same PostScript name. Show the actual subset in the comparison.
      const embedded = originalResource(page, family)?.font.lookup(key('BaseFont'))?.decodeText?.();
      if (embedded && embedded !== font.name) changes.set(embedded, font.name);
    }
  }
}

export function replacementSourceFont(page, pdf, family, text) {
  const resource = originalResource(page, family);
  if (!resource) return;
  const { id, font, raw } = resource;
  let encoding;
  try { encoding = sourceEncoding(font, text); }
  catch { return; }
  if (!encoding) return;
  if (!copies.has(pdf)) copies.set(pdf, new WeakMap());
  const cache = copies.get(pdf);
  return { ...encoding, sourceKey: id, name: sourceFamily(family),
    get ref() {
      // The native eraser may remove the last use of a face on this page.
      if (!cache.has(font)) {
        const retained = raw instanceof PDFRef && pdf.context.lookup(raw);
        const same = retained instanceof PDFDict && retained.toString() === font.toString();
        cache.set(font, same ? raw : PDFObjectCopier.for(page.node.context, pdf.context).copy(raw));
      }
      return cache.get(font);
    } };
}
