import { StandardFonts } from 'pdf-lib';
import { graphemeBoundaryTest } from '../shared/text-segments.js';
import { embedCjkFont, embedContentsFont, embedPdfSubset, readSerifFont } from './font.js';
import { pdfFontPlan, pdfGraphemes } from './pdf-script-fonts.js';

export const normalizePdfText = (value) => value.replace(/\t/g, '    ').replace(/\r\n?/g, '\n').normalize('NFC');

const faces = {
  sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  mono: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

export function isStandardPdfFont(name) {
  return Object.values(faces).some((family) => family.includes(name));
}

export function standardPdfFont(original, { family, weight, shape } = {}) {
  const bold = weight ? weight === 'bold' : /bold|black|heavy|demi/i.test(original);
  const italic = shape ? shape === 'italic' : /italic|oblique/i.test(original);
  const style = Number(bold) + 2 * Number(italic);
  if (family) return faces[family][style];
  if (/courier|mono/i.test(original)) return faces.mono[style];
  if (/times|serif|garamond|nimbus\s*rom/i.test(original) && !/sans/i.test(original)) return faces.serif[style];
  return faces.sans[style];
}

export function pdfTextWithFallback(value, unavailable) {
  return Array.from(normalizePdfText(value), (char) => unavailable.has(char) ?
    '[U+' + char.codePointAt(0).toString(16).toUpperCase() + ']' : char).join('');
}

export function wrapPdfText(text, maxWidth, measure, { keepClosingPunctuation = false, trimWrapStart = false, wholeWords = false } = {}) {
  const output = [];
  const room = () => typeof maxWidth === 'function' ? maxWidth(output.length) : maxWidth;
  const width = (value) => measure(value, output.length);
  const pieces = wholeWords ? /\s+|[\x21-\x7e\p{Script=Armenian}\p{Script=Georgian}\p{Script=Ethiopic}\p{Script=Greek}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Arabic}\p{Mark}\u200c\u200d]+|[^\s]/gu :
    keepClosingPunctuation ? /\s+|(?:[\x21-\x7e]+|[^\s\x21-\x7e])[、。，．：；！？）》】」』]*/gu :
    /\s+|[\x21-\x7e]+|[^\s\x21-\x7e]/gu;
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '';
    const boundary = graphemeBoundaryTest();
    let start = 0;
    for (const match of paragraph.matchAll(pieces)) {
      const end = match.index + match[0].length;
      if (!boundary(paragraph, end)) continue;
      const piece = paragraph.slice(start, end);
      start = end;
      if (line && width(line + piece) > room()) {
        output.push(line.trimEnd());
        line = '';
        if (trimWrapStart && !piece.trim()) continue;
      }
      if (width(piece) <= room()) line += piece;
      else for (const char of pdfGraphemes(piece)) {
        if (line && width(line + char) > room()) { output.push(line); line = ''; }
        line += char;
      }
    }
    output.push(line.trimEnd());
  }
  return output;
}

export async function selectPdfTextFont(pdf, values, signal, base, standardFont = StandardFonts.Helvetica, embedded = false) {
  const characters = new Set();
  for (const value of values) for (const char of value) if (char !== '\n') characters.add(char);
  const has = (coverage, char) => coverage.has(char.codePointAt(0));
  const charactersInUse = [...characters];
  if (!embedded) {
    const font = await pdf.embedFont(standardFont);
    const standard = new Set(font.getCharacterSet());
    if (charactersInUse.every((char) => has(standard, char))) {
      signal.throwIfAborted();
      return { font, missing: [] };
    }
  }
  const { files } = pdfFontPlan(charactersInUse.join(''), { embedded: true });
  const latin = files.length === 1 && files[0] === 'NotoSans-Regular.ttf' && (!embedded || charactersInUse.some((char) => char.codePointAt(0) > 255));
  const font = !latin ? await embedCjkFont(pdf, signal, base, charactersInUse.join('')) :
    standardFont === StandardFonts.TimesRoman ? await embedPdfSubset(pdf, readSerifFont(signal, base), signal) :
      await embedContentsFont(pdf, signal, base);
  const coverage = new Set(font.getCharacterSet());
  signal.throwIfAborted();
  return { font, missing: charactersInUse.filter((char) => !has(coverage, char)) };
}

export async function pdfFontForText(pdf, values, signal, base, subject, standardFont, embedded) {
  const { font, missing } = await selectPdfTextFont(pdf, values, signal, base, standardFont, embedded);
  if (missing.length) throw new Error(`The PDF font could not draw these ${subject} characters: ${missing.slice(0, 8).join(' ')}`);
  return font;
}

// These letters are absent from both Helvetica and the bundled CJK face.
const extendedFontLetters = /[ĞğİıŞşĄąĆćĘęŁłŚśŹźŻżҐґЄєІіЇїʼ]/u;

function coversPdfText(coverage, value) {
  for (const char of value) if (char !== '\n' && !coverage.has(char.codePointAt(0))) return false;
  return true;
}

async function worksheetExtendedFont(pdf, signal, base) {
  try { return await embedContentsFont(pdf, signal, base); }
  catch (error) {
    signal.throwIfAborted();
    throw new Error('The local worksheet font could not be loaded.', { cause: error });
  }
}

export async function selectWorksheetTextFonts(pdf, values, signal, base) {
  const cells = [...new Set(values)];
  let extended, extendedCoverage;
  if (cells.some((value) => extendedFontLetters.test(value))) {
    extended = await worksheetExtendedFont(pdf, signal, base);
    extendedCoverage = new Set(extended.getCharacterSet());
    if (cells.every((value) => coversPdfText(extendedCoverage, value))) return () => extended;
  }
  const { font, missing } = await selectPdfTextFont(pdf, cells, signal, base);
  if (!missing.length) return () => font;
  if (!extended) {
    extended = await worksheetExtendedFont(pdf, signal, base);
    extendedCoverage = new Set(extended.getCharacterSet());
    if (cells.every((value) => coversPdfText(extendedCoverage, value))) return () => extended;
  }
  const coverage = new Set(font.getCharacterSet());
  const faces = new Map(), unsupported = new Set();
  for (const value of cells) {
    if (coversPdfText(coverage, value)) faces.set(value, font);
    else if (coversPdfText(extendedCoverage, value)) faces.set(value, extended);
    else {
      for (const char of value) {
        if (char !== '\n' && !coverage.has(char.codePointAt(0)) && !extendedCoverage.has(char.codePointAt(0))) unsupported.add(char);
      }
    }
  }
  if (unsupported.size) throw new Error(`The PDF font could not draw these table characters: ${[...unsupported].slice(0, 8).join(' ')}`);
  if (faces.size !== cells.length) throw new Error('A table cell needs more than one font.');
  return (value) => faces.get(value);
}

const contentsMissingGlyphs = (missing) => 'The PDF font could not draw these contents characters: ' + [...missing].slice(0, 8).join(' ');
const contentsMixedFonts = 'A contents title or page label needs more than one font.';

export class ContentsFontError extends Error {
  constructor(message, diagnostics) {
    super(message);
    this.diagnostics = diagnostics;
  }
}

export async function selectContentsTextFonts(pdf, values, signal, base) {
  if (!values.some((value) => extendedFontLetters.test(value))) {
    const { font, missing } = await selectPdfTextFont(pdf, values, signal, base);
    if (missing.length) {
      const unavailable = new Set(missing);
      const diagnostics = new Map();
      for (const value of new Set(values)) {
        const gaps = new Set([...value].filter((char) => unavailable.has(char)));
        if (gaps.size) diagnostics.set(value, contentsMissingGlyphs(gaps));
      }
      throw new ContentsFontError(contentsMissingGlyphs(missing), diagnostics);
    }
    return () => font;
  }
  const extended = await embedContentsFont(pdf, signal, base);
  const extendedCoverage = new Set(extended.getCharacterSet());
  if (values.every((value) => coversPdfText(extendedCoverage, value))) return () => extended;

  const cjk = await embedCjkFont(pdf, signal, base);
  const cjkCoverage = new Set(cjk.getCharacterSet());
  const fonts = new Map(), unsupported = new Set(), diagnostics = new Map();
  // Match each full string to one face so wrapping, drawing and link geometry agree.
  for (const value of new Set(values)) {
    if (coversPdfText(cjkCoverage, value)) fonts.set(value, cjk);
    else if (coversPdfText(extendedCoverage, value)) fonts.set(value, extended);
    else {
      const missing = [...value].filter((char) => !coversPdfText(cjkCoverage, char) && !coversPdfText(extendedCoverage, char));
      diagnostics.set(value, missing.length ? contentsMissingGlyphs(new Set(missing)) : contentsMixedFonts);
      for (const char of missing) unsupported.add(char);
    }
  }
  if (diagnostics.size) throw new ContentsFontError(unsupported.size ? contentsMissingGlyphs(unsupported) : contentsMixedFonts, diagnostics);
  return (value) => fonts.get(value);
}
