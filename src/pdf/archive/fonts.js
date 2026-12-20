import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';

const key = PDFName.of;
const numeric = value => value instanceof PDFNumber && Number.isFinite(value.asNumber());
export const only = (dict, keys) => dict instanceof PDFDict && dict.keys().every(k => keys.includes(k.decodeText()));
const safeName = value => value instanceof PDFName && value.asString().length <= 127;

function numbers(value, count) {
  return value instanceof PDFArray && value.size() === count && value.asArray().every(numeric);
}

export function simpleStream(stream) {
  if (!(stream instanceof PDFRawStream) || !only(stream.dict, ['Length', 'Length1', 'Length2', 'Length3', 'Filter'])) return false;
  return stream.dict.entries().every(([k, v]) => k === key('Filter') ? v === key('FlateDecode') :
    numeric(v) || v instanceof PDFRef && numeric(stream.dict.lookup(k)));
}

// A simple font can remap character codes to glyph names. A Differences
// array alternates a starting byte with a run of names for successive bytes.
function simpleEncoding(encoding, type) {
  const named = name => name === key('WinAnsiEncoding') || name === key('MacRomanEncoding');
  if (named(encoding)) return true;
  // Restrict custom mappings to Type 1. TrueType's permitted encodings
  // depend on the embedded cmap and the symbolic bit in its descriptor.
  if (type !== key('Type1') || !only(encoding, ['Type', 'BaseEncoding', 'Differences']) ||
    encoding.has(key('Type')) && encoding.get(key('Type')) !== key('Encoding') ||
    encoding.has(key('BaseEncoding')) && !named(encoding.get(key('BaseEncoding')))) return false;
  const differences = encoding.lookup(key('Differences'));
  if (!(differences instanceof PDFArray) || !differences.size() || differences.size() > 512) return false;
  let next = -1, needsName = false;
  for (const token of differences.asArray()) {
    if (numeric(token)) {
      const start = token.asNumber();
      if (needsName || !Number.isInteger(start) || start < 0 || start < next || start > 255) return false;
      next = start;
      needsName = true;
    } else {
      if (!safeName(token) || next < 0 || next > 255) return false;
      needsName = false;
      next++;
    }
  }
  return !needsName;
}

// Copy only the referenced embedded font, never any page dictionaries or
// document actions. More complex encodings and resources use the image path.
export function supportedFont(font) {
  if (font instanceof PDFDict && font.get(key('Subtype')) === key('Type0')) return identityFont(font);
  if (!only(font, ['Type', 'Subtype', 'BaseFont', 'FirstChar', 'LastChar', 'Widths', 'FontDescriptor', 'ToUnicode', 'Encoding']) ||
    font.get(key('Type')) !== key('Font') || !safeName(font.get(key('BaseFont'))) ||
    !simpleStream(font.lookup(key('ToUnicode')))) return false;
  const type = font.get(key('Subtype'));
  const program = type === key('TrueType') ? 'FontFile2' : type === key('Type1') ? 'FontFile' : null;
  if (font.has(key('Encoding')) && !simpleEncoding(font.lookup(key('Encoding')), type)) return false;
  if (!program || !numeric(font.get(key('FirstChar'))) || !numeric(font.get(key('LastChar')))) return false;
  const first = font.get(key('FirstChar')).asNumber();
  const last = font.get(key('LastChar')).asNumber();
  if (first < 0 || last > 255 || !numbers(font.lookup(key('Widths')), last - first + 1)) return false;
  const descriptor = font.lookup(key('FontDescriptor'));
  if (type === key('TrueType') && font.has(key('Encoding')) && (descriptor.get(key('Flags')).asNumber() & 4)) return false;
  return embeddedProgram(font, descriptor, program);
}

function embeddedProgram(font, descriptor, program, cid = false) {
  if (!only(descriptor, ['Type', 'FontName', 'Flags', 'FontBBox', 'ItalicAngle', 'Ascent', 'Descent',
    'CapHeight', 'XHeight', 'StemV', 'CharSet', 'AvgWidth', 'FontWeight', 'FontFamily', program,
    ...(cid ? ['CIDSet', 'Style'] : [])]) ||
    descriptor.get(key('Type')) !== key('FontDescriptor') || descriptor.get(key('FontName')) !== font.get(key('BaseFont')) ||
    !numbers(descriptor.get(key('FontBBox')), 4) || !simpleStream(descriptor.lookup(key(program)))) return false;
  return descriptor.entries().every(([k, value]) => {
    if (k === key('CIDSet')) return simpleStream(descriptor.lookup(k));
    if (k === key('Style')) return only(value, ['Panose']) && value.get(key('Panose')) instanceof PDFHexString;
    if (k === key('CharSet') || k === key('FontFamily')) return value instanceof PDFString || value instanceof PDFHexString;
    return k === key('Type') || k === key('FontName') || k === key('FontBBox') || k === key(program) || numeric(value);
  });
}

// Horizontal CID widths are either a start code and a list of widths,
// or an inclusive interval and one width. No indirect objects inside a run.
function cidWidths(widths) {
  if (!(widths instanceof PDFArray) || widths.size() > 3 * 65536) return false;
  const code = item => numeric(item) && Number.isInteger(item.asNumber()) && item.asNumber() <= 65535;
  let next = 0;
  for (let i = 0; i < widths.size();) {
    const first = widths.get(i++), run = widths.get(i++);
    if (!code(first) || first.asNumber() < next) return false;
    if (run instanceof PDFArray) {
      next = first.asNumber() + run.size();
      if (!run.size() || next > 65536 || !run.asArray().every(numeric)) return false;
    } else {
      if (!code(run) || run.asNumber() < first.asNumber() || !numeric(widths.get(i++))) return false;
      next = run.asNumber() + 1;
    }
  }
  return true;
}

// Some word processors, XeLaTeX and browser print drivers use a Type 0
// wrapper around one embedded TrueType font. Accept only identity mappings,
// never an external CMap, substitute font or application-defined glyph map.
function identityFont(font) {
  const base = font.get(key('BaseFont'));
  if (!only(font, ['Type', 'Subtype', 'BaseFont', 'Encoding', 'DescendantFonts', 'ToUnicode']) ||
    font.get(key('Type')) !== key('Font') || !safeName(base) || font.get(key('Encoding')) !== key('Identity-H') ||
    !simpleStream(font.lookup(key('ToUnicode')))) return false;
  const descendants = font.lookup(key('DescendantFonts'));
  if (!(descendants instanceof PDFArray) || descendants.size() !== 1) return false;
  const cid = descendants.lookup(0);
  if (!only(cid, ['Type', 'Subtype', 'BaseFont', 'CIDSystemInfo', 'CIDToGIDMap', 'FontDescriptor', 'DW', 'W']) ||
    cid.get(key('Type')) !== key('Font') || cid.get(key('Subtype')) !== key('CIDFontType2') ||
    cid.get(key('BaseFont')) !== base || cid.get(key('CIDToGIDMap')) !== key('Identity') ||
    cid.has(key('DW')) && !numeric(cid.get(key('DW'))) ||
    cid.has(key('W')) && !cidWidths(cid.lookup(key('W')))) return false;
  const system = cid.lookup(key('CIDSystemInfo'));
  const literal = (value, text) => value instanceof PDFString && value.asString() === text;
  return only(system, ['Registry', 'Ordering', 'Supplement']) &&
    literal(system.get(key('Registry')), 'Adobe') && literal(system.get(key('Ordering')), 'Identity') &&
    numeric(system.get(key('Supplement'))) && system.get(key('Supplement')).asNumber() === 0 &&
    embeddedProgram(cid, cid.lookup(key('FontDescriptor')), 'FontFile2', true);
}
