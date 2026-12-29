import { graphemeSegments } from '../shared/text-segments.js';
import { pdfFontRanges } from './pdf-font-coverage.js';
import { cjkLanguage, preparePdfFont, readPdfFont } from './font.js';

const sans = 'NotoSans-Regular.ttf';
const serif = 'NotoSerif-Regular.ttf';
const cjk = 'NotoSansCJKsc-Regular.otf';
const emoji = 'NotoEmoji.ttf';
const common = [sans, serif, cjk, emoji];
const files = [sans, emoji, ...Object.keys(pdfFontRanges).filter((file) => !common.includes(file)), cjk];
const coverage = new Map();
const formatting = /[\n\r\t\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufe00-\ufe0f]/u;
const standard = /^[\x20-\x7e\xa0-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac]$/u;

function covers(file, char) {
  if (!coverage.has(file)) {
    const ranges = pdfFontRanges[file].replace(/[\da-f]+/gu, (hex) => '\\u{' + hex + '}').replaceAll(' ', '');
    coverage.set(file, new RegExp('[' + ranges + ']', 'u'));
  }
  return coverage.get(file).test(char);
}

export function pdfFontPlan(value, { embedded = false, preferSerif = false, includeSource = false } = {}) {
  const selected = new Set(), missing = [];
  const text = value.normalize('NFC');
  const required = new Set(text);
  // Prefer coverage for raw form values too. Some compatibility characters can
  // only be drawn in NFC, so keep the preflight errors tied to the appearance.
  const characters = includeSource && value !== text ? new Set(text + value) : required;
  const primary = preferSerif ? serif : sans;
  for (const char of characters) {
    if (formatting.test(char) || !embedded && standard.test(char)) continue;
    const file = files.find((file) => covers(file, char));
    if (file && !/\p{Cc}/u.test(char)) selected.add(file === sans ? primary : file);
    else if (required.has(char)) missing.push(char);
  }
  // A single CJK face can also paint many Latin, Greek and Cyrillic strings.
  if (selected.has(cjk) && selected.has(primary) && [...characters].every((char) => !covers(primary, char) || covers(cjk, char))) {
    selected.delete(primary);
  }
  return { files: [...selected], missing };
}

export function unsupportedPdfGlyphs(value) {
  return pdfFontPlan(value).missing;
}

export function pdfGraphemes(value) {
  return Array.from(graphemeSegments(value), ({ segment }) => segment);
}

export function requiresScriptLayout(values) {
  const plan = pdfFontPlan(values.join('\n'), { embedded: true });
  return plan.files.length > 1 || plan.files.some((file) => file !== sans && file !== cjk) ||
    values.some((value) => /\p{Mark}/u.test(value.normalize('NFC')));
}

export async function loadScriptFonts(values, signal, base, { serif: preferSerif = false } = {}) {
  const plan = pdfFontPlan(values.join('\n'), { embedded: true, preferSerif });
  const [fonts, kit, scripts] = await Promise.all([
    Promise.all(plan.files.map(async (file) => {
      const bytes = await readPdfFont(file, signal, base);
      if (file !== cjk) return { file, bytes };
      const text = values.join('');
      return { file, bytes: await preparePdfFont(bytes, text, cjkLanguage(text), signal) };
    })),
    import('fontkit'), import('./pdf-script-layout.js'),
  ]);
  signal.throwIfAborted();
  const faces = fonts.map((font) => ({ ...font, face: kit.create(font.bytes) }));
  return { ...scripts.scriptLayout(faces), missing: plan.missing };
}

export async function createScriptText(pdf, values, signal, base, options) {
  const fonts = await loadScriptFonts(values, signal, base, options);
  if (fonts.missing.length) throw new Error('The PDF font cannot draw “' + fonts.missing.slice(0, 8).join(' ') + '”.');
  return fonts.embed(pdf, signal);
}
