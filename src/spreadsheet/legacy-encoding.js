// Labels are also the manual choices in the UTF-8 copy dialog. Keep the
// decoder names in WHATWG form so streams and complete reads use one codec.
export const worksheetSourceEncodings = Object.freeze({
  'windows-1252': 'Windows-1252',
  'windows-1250': 'Windows-1250',
  'windows-1251': 'Windows-1251',
  'windows-1253': 'Windows-1253',
  'windows-1254': 'Windows-1254',
  'windows-1255': 'Windows-1255',
  'windows-1256': 'Windows-1256',
  'windows-1257': 'Windows-1257',
  'windows-1258': 'Windows-1258',
  'windows-874': 'Windows-874',
  shift_jis: 'Shift_JIS (CP932)',
  'euc-jp': 'EUC-JP',
  'euc-kr': 'EUC-KR (CP949)',
  big5: 'Big5 (CP950)',
  gb18030: 'GB18030 (GBK)',
  'koi8-r': 'KOI8-R',
});

export const isLegacyWorksheetEncoding = (value) => typeof value === 'string' && Object.hasOwn(worksheetSourceEncodings, value);

function localeEncoding(tag) {
  const language = tag.toLowerCase().split('-')[0];
  if (language === 'zh') return /^zh-(?:hant|tw|hk|mo)\b/iu.test(tag) ? 'big5' : 'gb18030';
  if (language === 'ja') return 'shift_jis';
  if (language === 'ko') return 'euc-kr';
  if (language === 'th') return 'windows-874';
  if (['cs', 'hu', 'pl', 'ro', 'sk', 'sl', 'hr'].includes(language)) return 'windows-1250';
  if (['ru', 'uk', 'be', 'bg', 'mk'].includes(language)) return 'windows-1251';
  if (language === 'el') return 'windows-1253';
  if (['tr', 'az'].includes(language)) return 'windows-1254';
  if (['he', 'iw'].includes(language)) return 'windows-1255';
  if (['ar', 'fa', 'ur'].includes(language)) return 'windows-1256';
  if (['lt', 'lv', 'et'].includes(language)) return 'windows-1257';
  if (language === 'vi') return 'windows-1258';
  return 'windows-1252';
}

const scripts = {
  shift_jis: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  'euc-kr': /[\p{Script=Hangul}\p{Script=Han}]/u,
  big5: /\p{Script=Han}/u,
  gb18030: /\p{Script=Han}/u,
  'windows-874': /\p{Script=Thai}/u,
  'windows-1251': /\p{Script=Cyrillic}/u,
  'windows-1253': /\p{Script=Greek}/u,
  'windows-1255': /\p{Script=Hebrew}/u,
  'windows-1256': /\p{Script=Arabic}/u,
};

// Avoid a preview containing only the ASCII header or a truncated lead byte.
// This also works when the first accented name is many rows into the file.
export function encodingSample(bytes) {
  const first = bytes.findIndex(byte => byte > 127);
  return first < 0 ? bytes.subarray(0, 0) : bytes.subarray(Math.max(0, first - 64), first + 4096);
}

function score(bytes, stream, encoding) {
  let text;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream }); }
  catch { return -1; }
  const expected = scripts[encoding] ?? /\p{Script=Latin}/u;
  const eastAsian = ['shift_jis', 'gb18030', 'big5', 'euc-kr'].includes(encoding);
  let letters = 0;
  let total = 0;
  for (const c of text) {
    if (c.codePointAt(0) <= 127) continue;
    // Full-width punctuation, currency and digits are common in East Asian
    // labels. Ignoring them avoids rewarding a competing all-Han misread.
    if (expected.test(c)) letters++;
    else if (eastAsian && /[\u3000-\u303f\u30fb\u30fc\uff01-\uff65\uff70\uffe0-\uffe6]/u.test(c)) continue;
    total++;
  }
  return total ? letters / total : 0;
}

export function legacyWorksheetEncodings(bytes, size, languages = []) {
  // Many code pages can decode the same bytes. Prefer page and browser
  // languages on ties. Only sample bounded candidate data, then let the
  // caller strictly decode the entire file in the selected order.
  const preferred = languages.slice(0, 4).map(localeEncoding);
  const candidates = [...new Set([...preferred, 'gb18030', 'windows-1252'])];
  if (!preferred.length) return candidates;
  const sample = encodingSample(bytes.subarray(0, 65_536));
  if (!sample.length) return candidates;
  const stream = sample.byteOffset - bytes.byteOffset + sample.length < size;
  const ranked = candidates.map((encoding, i) => ({
    encoding,
    rank: score(sample, stream, encoding) + (i === 0 ? 0.25 : 0),
  }));
  return ranked.sort((a, b) => b.rank - a.rank).map(item => item.encoding);
}
