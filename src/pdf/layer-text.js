import { PDFArray, PDFDict, PDFName, PDFNumber, PDFString, StandardFontEmbedder, StandardFonts } from 'pdf-lib';
import { pdfHexString } from './pdf-object-graph.js';

const name = PDFName.of;
const baseFonts = new Set(Object.values(StandardFonts));
const widthsByFont = new WeakMap();

function number(value) {
  return value instanceof PDFNumber ? value.asNumber() : undefined;
}

function baseWidth(font) {
  const base = font.lookup(name('BaseFont'));
  const family = base instanceof PDFName && base.decodeText();
  if (!baseFonts.has(family)) return undefined;
  const encoder = StandardFontEmbedder.for(family);
  const encoding = font.lookup(name('Encoding'));
  const baseEncoding = encoding instanceof PDFDict ? encoding.lookup(name('BaseEncoding')) : encoding;
  const winAnsi = baseEncoding === name('WinAnsiEncoding');
  if (baseEncoding && !winAnsi && baseEncoding !== name('StandardEncoding')) return undefined;
  const glyphs = new Map(Object.values(encoder.encoding.unicodeMappings));
  if (!winAnsi && encoder.encoding.name === 'WinAnsi') {
    for (const code of glyphs.keys()) if (code < 32 || code > 126) glyphs.delete(code);
    glyphs.set(39, 'quoteright');
    glyphs.set(96, 'quoteleft');
  }
  const differences = encoding instanceof PDFDict && encoding.lookup(name('Differences'));
  if (differences instanceof PDFArray) {
    let code;
    for (const entry of differences.asArray()) {
      if (entry instanceof PDFNumber) code = entry.asNumber();
      else if (entry instanceof PDFName && Number.isInteger(code)) glyphs.set(code++, entry.decodeText());
      else return undefined;
    }
  }
  return (code) => encoder.font.getWidthOfGlyph(glyphs.get(code));
}

function horizontalCidWidths(font) {
  if (font.lookup(name('Encoding')) !== name('Identity-H')) return undefined;
  const descendants = font.lookup(name('DescendantFonts'));
  const cid = descendants instanceof PDFArray && descendants.lookup(0);
  if (!(cid instanceof PDFDict)) return undefined;
  const regular = number(cid.lookup(name('DW'))) ?? 1000;
  const explicit = cid.lookup(name('W'));
  if (!explicit) return () => regular;
  if (!(explicit instanceof PDFArray)) return undefined;
  const spans = [];
  for (let index = 0; index < explicit.size();) {
    const start = number(explicit.lookup(index++));
    const next = explicit.lookup(index++);
    if (!Number.isInteger(start) || start < 0) return undefined;
    if (next instanceof PDFArray) {
      spans.push({ start, end: start + next.size() - 1, widths: next });
    } else {
      const end = number(next);
      const width = number(explicit.lookup(index++));
      if (!Number.isInteger(end) || end < start || !Number.isFinite(width)) return undefined;
      spans.push({ start, end, width });
    }
  }
  spans.sort((a, b) => a.start - b.start);
  if (spans.some(({ start }, index) => index && start <= spans[index - 1].end)) return undefined;
  return (code) => {
    let low = 0;
    let high = spans.length - 1;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const { start, end, widths, width } = spans[middle];
      if (code < start) high = middle - 1;
      else if (code > end) low = middle + 1;
      else return widths ? number(widths.lookup(code - start)) : width;
    }
    return regular;
  };
}

// UniGB-UCS2-H codes are two bytes, but they are not CIDs. Only a uniform
// descendant advance can be used without resolving the character map.
function uniformUcs2Width(font) {
  if (font.lookup(name('Encoding')) !== name('UniGB-UCS2-H')) return undefined;
  const descendants = font.lookup(name('DescendantFonts'));
  if (!(descendants instanceof PDFArray) || descendants.size() !== 1) return undefined;
  const cid = descendants.lookup(0);
  if (!(cid instanceof PDFDict) || cid.has(name('W')) ||
      ![name('CIDFontType0'), name('CIDFontType2')].includes(cid.lookup(name('Subtype')))) return undefined;
  const regular = cid.has(name('DW')) ? number(cid.lookup(name('DW'))) : 1000;
  if (!Number.isFinite(regular) || regular <= 0) return undefined;
  return (code) => code >= 0xd800 && code <= 0xdfff ? undefined : regular;
}

function fontWidths(font) {
  const subtype = font.lookup(name('Subtype'));
  if (subtype === name('Type0')) return { width: horizontalCidWidths(font), stride: 2 };
  if (![name('Type1'), name('MMType1'), name('TrueType')].includes(subtype)) return { stride: 1 };
  const values = font.lookup(name('Widths'));
  if (!(values instanceof PDFArray)) return { width: baseWidth(font), stride: 1 };
  const first = number(font.lookup(name('FirstChar')));
  const descriptor = font.lookup(name('FontDescriptor'));
  const missing = descriptor instanceof PDFDict ? number(descriptor.lookup(name('MissingWidth'))) ?? 0 : 0;
  const width = (code) => code >= first && code - first < values.size() ? number(values.lookup(code - first)) : missing;
  return { width, stride: 1 };
}

function stringBytes(raw) {
  if (raw[0] === '(') return PDFString.of(raw.slice(1, -1)).asBytes();
  if (raw[0] === '<') return pdfHexString(raw.slice(1, -1)).asBytes();
  return null;
}

export function pdfTextAdvance(content, operands, { font, size, charSpace, wordSpace, allowUniformUcs2 = false, integerCidWidths = false }) {
  if (!(font instanceof PDFDict) || !size || ![size, charSpace, wordSpace].every(Number.isFinite)) return undefined;
  if (!widthsByFont.has(font)) widthsByFont.set(font, fontWidths(font));
  const { width: measured, stride } = widthsByFont.get(font);
  const width = measured ?? (allowUniformUcs2 && stride === 2 ? uniformUcs2Width(font) : undefined);
  if (!width) return undefined;
  let advance = 0;
  for (const token of operands) {
    if (token.value === '[' || token.value === ']') continue;
    if (token.value && Number.isFinite(Number(token.value))) {
      advance -= Number(token.value);
      continue;
    }
    const bytes = stringBytes(content.slice(token.at, token.end));
    if (!bytes || bytes.length % stride) return undefined;
    for (let offset = 0; offset < bytes.length; offset += stride) {
      const code = stride === 1 ? bytes[offset] : bytes[offset] * 256 + bytes[offset + 1];
      const units = width(code);
      if (!Number.isFinite(units)) return undefined;
      const space = stride === 1 && code === 32 ? wordSpace : 0;
      // PDFium reads CID /W entries as integers. Match its advance when
      // reopening a split run, including fractional widths from Chrome.
      advance += (integerCidWidths && stride === 2 ? Math.trunc(units) : units) + (charSpace + space) * 1000 / size;
    }
  }
  return Number.isFinite(advance) && Math.abs(advance) < 1e12 ? advance : undefined;
}
