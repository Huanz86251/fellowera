import { createTransfer } from '../shared/download-progress.js';
import { reportAsset } from '../shared/asset-activity.js';

const largeFonts = new Map([
  ['NotoSansCJKsc-Regular.otf', 16437364],
  ['NotoSerifCJKsc-Regular.otf', 24543080],
  ['FellowEraTemplateSong-Regular.otf', 4890812],
  ['NotoEmoji.ttf', 1982596],
]);

async function fontBytes(url, signal, message) {
  const name = url.pathname.split('/').pop();
  const bytes = largeFonts.get(name);
  const request = {};
  const transfer = bytes && createTransfer([{ name, bytes }], progress => reportAsset(request, progress));
  try {
    transfer?.start(name);
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(message);
    const body = transfer && response.body ? new Response(transfer.stream(name, response)) : response;
    return new Uint8Array(await body.arrayBuffer());
  } finally {
    if (transfer) reportAsset(request, null);
  }
}

// The shared sans face also covers uncommon CJK characters outside the Song subset.
export async function readCjkFont(signal, base = document.baseURI) {
  const url = new URL('engines/pdf-edit/NotoSansCJKsc-Regular.otf', base);
  return fontBytes(url, signal, 'The local Chinese font could not be loaded.');
}

// PDF-lib 1.17 reads a stream of byte chunks. Fontkit 3 returns the encoded subset as one byte array.
function subsetEvents(subset) {
  const listeners = {};
  const stream = { on(event, listener) { listeners[event] = listener; return stream; } };
  queueMicrotask(() => {
    try { listeners.data(subset.encode()); }
    catch (error) { listeners.error(error); return; }
    listeners.end();
  });
  return stream;
}

export async function embedPdfSubset(pdf, fontBytes, signal, weight, layout) {
  const [fontkit, bytes] = await Promise.all([import('fontkit'), fontBytes]);
  signal.throwIfAborted();
  pdf.registerFontkit({ create(data) {
    const original = fontkit.create(data);
    const font = weight ? original.getVariation({ wght: weight }) : original;
    if (layout) font.layout = layout;
    const makeSubset = font.createSubset.bind(font);
    font.createSubset = () => {
      const subset = makeSubset();
      subset.encodeStream = () => subsetEvents(subset);
      return subset;
    };
    return font;
  } });
  return pdf.embedFont(bytes, { subset: true });
}

// Use the bundled Song subset only when it covers the entire replacement.
// Probe before embedding so a fallback does not leave an unused subset in the PDF.
export async function replacementSongFont(pdf, text, signal, base = document.baseURI, language = 'zh-Hans') {
  let bytes;
  try {
    const extended = language !== 'zh-Hans';
    const url = new URL(extended ? 'engines/latex/fonts/noto-cjk-sc-v2/NotoSerifCJKsc-Regular.otf' :
      'engines/latex/fonts/chinese-template-subset-v1/FellowEraTemplateSong-Regular.otf', base);
    bytes = await fontBytes(url, signal, 'The local Song font could not be loaded.');
    signal.throwIfAborted();
    const fontkit = await import('fontkit');
    if (extended) bytes = await preparePdfFont(bytes, text, language, signal);
    const face = fontkit.create(bytes);
    if (face.postscriptName !== (extended ? 'NotoSerifCJKsc-Regular' : 'FellowEraTemplateSong-Regular')) return null;
    for (const char of text) if (char !== '\n' && !face.hasGlyphForCodePoint(char.codePointAt(0))) return null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
  return embedPdfSubset(pdf, bytes, signal);
}

export async function embedCjkFont(pdf, signal, base, text, language) {
  const bytes = await readCjkFont(signal, base);
  return embedPdfSubset(pdf, text ? preparePdfFont(bytes, text, language ?? cjkLanguage(text), signal) : bytes, signal);
}

export async function readContentsFont(signal, base = document.baseURI) {
  const url = new URL('engines/pdf-edit/NotoSans-Regular.ttf', base);
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('The local contents font could not be loaded.');
  return new Uint8Array(await response.arrayBuffer());
}

export function embedContentsFont(pdf, signal, base) {
  return embedPdfSubset(pdf, readContentsFont(signal, base), signal);
}

export async function readPdfFont(file, signal, base = document.baseURI) {
  if (file === 'NotoSans-Regular.ttf') return readContentsFont(signal, base);
  if (file === 'NotoSansCJKsc-Regular.otf') return readCjkFont(signal, base);
  return fontBytes(new URL('engines/pdf-edit/' + file, base), signal, 'The local contents font could not be loaded.');
}

export function readSerifFont(signal, base) {
  return readPdfFont('NotoSerif-Regular.ttf', signal, base);
}

// A document's known typeface wins over application language. Kana and
// Hangul are strong evidence even in an English UI. For ambiguous Han text
// defer to the UI unless a Traditional form disambiguates it.
export function cjkLanguage(text, family = '', locale = globalThis.document?.documentElement?.lang ?? '') {
  if (/(?:CJK|Serif|Sans)[-_ ]?(?:TC|HK)|MingLiU|MSung|CNS1|細明體/iu.test(family)) return 'zh-Hant';
  if (/(?:CJK|Serif|Sans)[-_ ]?(?:KR|Korean)|Batang|Korea1|Myeongjo|바탕/iu.test(family)) return 'ko';
  if (/(?:CJK|Serif|Sans)[-_ ]?JP|Mincho|Gothic|Japan1|明朝/iu.test(family)) return 'ja';
  if (/(?:CJK|Serif|Sans)[-_ ]?SC|SimSun|STSong|GB1/iu.test(family)) return 'zh-Hans';
  if (/\p{Script=Hangul}/u.test(text)) return 'ko';
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (/^(?:ja|ko)\b/iu.test(locale)) return locale.slice(0, 2).toLowerCase();
  if (/^zh-(?:Hant|TW|HK|MO)\b/iu.test(locale) || /[體繁華臺灣報週廣國變學務業門龍風開雙長圖檔說讀]/u.test(text)) return 'zh-Hant';
  return 'zh-Hans';
}

export async function preparePdfFont(bytes, text, language, signal) {
  try {
    const { compactPdfFont } = await import('./compact-font.js');
    signal.throwIfAborted();
    return await compactPdfFont(bytes, text, language);
  } catch {
    // A previously cached editor may have the original font but no subset
    // module yet. It can still write the document using that full face.
    signal.throwIfAborted();
    return bytes;
  }
}
