import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { SaxesParser } from 'saxes';

const documentParts = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };
const openDocument = { odt: 'text', ods: 'spreadsheet', odp: 'presentation' };
const MiB = 1024 * 1024;
const failure = (code) => Object.assign(new Error('Office conversion failed'), { code });

export function officeLanguage(value) {
  if (!value || value.length > 50) return;
  try {
    const tag = new Intl.Locale(value.trim().replaceAll('_', '-'));
    if (tag.language && !['zxx', 'mul', 'und'].includes(tag.language)) return tag.baseName;
  } catch { /* A metadata field may contain a language name rather than a tag. */ }
}

// Read XML in bounded chunks. No DOM copy of a large workbook and no entity
// declarations, linked data or active content in an OpenDocument package.
async function inspectXml(entry, signal, inspect) {
  const xml = new SaxesParser({ xmlns: true });
  const parents = []; // References to open tags only, bounded by the XML depth limit.
  let bytes = 0;
  let language;
  let inLanguage = false;
  let value = '';
  xml.on('doctype', () => { throw failure('unsupported'); });
  xml.on('opentag', tag => {
    if (parents.length >= 512) throw failure('large');
    inLanguage = tag.local === 'language' && tag.uri === 'http://purl.org/dc/elements/1.1/';
    inspect?.(tag, parents);
    parents.push(tag);
    if (tag.local === 'lang') language ??= officeLanguage(attribute(tag, 'val'));
    if (tag.local === 'rPr') language ??= officeLanguage(attribute(tag, 'lang'));
  });
  xml.on('text', text => { if (inLanguage && value.length < 50) value += text; });
  xml.on('closetag', () => { parents.pop(); inLanguage = false; });
  let decoder;
  let parseError;
  await entry.getData(new WritableStream({ write(chunk) {
    signal?.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > entry.uncompressedSize) throw failure('large');
    decoder ??= new TextDecoder(chunk[0] === 255 && chunk[1] === 254 ? 'utf-16le' :
      chunk[0] === 254 && chunk[1] === 255 ? 'utf-16be' : 'utf-8', { fatal: true });
    try { xml.write(decoder.decode(chunk, { stream: true })); }
    catch (error) {
      // A failed ZIP stream may replace the parser error with a closed
      // stream error. Preserve the reason, especially password protection.
      parseError = error;
      throw error;
    }
  } }), { signal, checkCrc32: true }).catch(error => { throw parseError ?? error; });
  if (parseError) throw parseError;
  if (decoder) xml.write(decoder.decode());
  xml.close();
  return officeLanguage(value) ?? language;
}

const attribute = (tag, name) => Object.values(tag.attributes).find(a => a.local === name)?.value;

async function inspectOpenDocument(entries, ext, signal) {
  const mime = entries.get('mimetype');
  const manifest = entries.get('meta-inf/manifest.xml');
  const content = entries.get('content.xml');
  const kind = openDocument[ext];
  const expected = 'application/vnd.oasis.opendocument.' + kind;
  if (!manifest || !content || !mime || mime.uncompressedSize > 128 ||
      (await mime.getData(new TextWriter(), { signal })).trim() !== expected) throw failure('unsupported');
  await inspectXml(manifest, signal, tag => {
    if (tag.local === 'encryption-data') throw failure('protected');
    if (attribute(tag, 'full-path') === '/' && attribute(tag, 'media-type') !== expected) throw failure('unsupported');
  });
  let matches = false;
  let slides = 0;
  const inspect = tag => {
    if (tag.local === 'page' && tag.uri.endsWith(':drawing:1.0')) slides++;
    if (tag.local === kind && tag.uri === 'urn:oasis:names:tc:opendocument:xmlns:office:1.0') matches = true;
    if (['script', 'event-listener', 'object-ole', 'dde-connection', 'applet', 'plugin'].includes(tag.local)) {
      throw failure('unsupported');
    }
  };
  await inspectXml(content, signal, inspect);
  if (!matches) throw failure('unsupported');
  const styles = entries.get('styles.xml');
  let language;
  if (styles) await inspectXml(styles, signal, tag => {
    inspect(tag);
    if (tag.local === 'text-properties') {
      const code = attribute(tag, 'language');
      const country = attribute(tag, 'country');
      if (code && code !== 'none') language ??= officeLanguage(country && country !== 'none' ? code + '-' + country : code);
    }
  });
  return { slides, language };
}

async function inspectRtf(file, signal) {
  const chunkSize = MiB;
  let tail = '';
  let language;
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    signal?.throwIfAborted();
    const text = tail + new TextDecoder('windows-1252').decode(await file.slice(offset, offset + chunkSize).arrayBuffer());
    if (!offset && !/^\{\\rtf1(?!\d)/.test(text)) throw failure('format');
    if (!offset) {
      const lcid = /\\deflang(\d{1,5})\b/i.exec(text)?.[1];
      language = rtfLanguages[lcid];
    }
    if (/\\(?:object|objdata|objlink|objautlink|template|macro)\b|\\fldinst\b[\s{}]*(?:DDEAUTO|DDE|INCLUDETEXT|INCLUDEPICTURE)\b/i.test(text)) {
      throw failure('unsupported');
    }
    tail = text.slice(-64);
  }
  return language;
}

// Common RTF default-language LCIDs. Unrecognized values fall back to
// the selected language rather than guessing from the user's document.
const rtfLanguages = {
  1025: 'ar-SA', 1028: 'zh-TW', 1031: 'de-DE', 1033: 'en-US', 1036: 'fr-FR', 1037: 'he-IL',
  1040: 'it-IT', 1041: 'ja-JP', 1042: 'ko-KR', 1043: 'nl-NL', 1045: 'pl-PL', 1046: 'pt-BR',
  1049: 'ru-RU', 1054: 'th-TH', 1055: 'tr-TR', 1056: 'ur-PK', 1057: 'id-ID', 1058: 'uk-UA',
  1065: 'fa-IR', 1066: 'vi-VN', 1081: 'hi-IN', 1086: 'ms-MY', 1089: 'sw-KE', 1093: 'bn-IN',
  1097: 'ta-IN', 1124: 'fil-PH', 2052: 'zh-CN', 2057: 'en-GB', 2070: 'pt-PT', 3082: 'es-ES',
  11274: 'es-AR',
};

// Check the package before downloading LibreOffice. The worker only gets
// a file extension and bytes. It never needs the original filename.
export async function inspectOffice(file, signal) {
  signal?.throwIfAborted();
  const ext = file.name.split('.').pop().toLowerCase();
  if (['doc', 'xls', 'ppt'].includes(ext)) throw failure('legacy');
  const odf = Object.hasOwn(openDocument, ext);
  if (!odf && !Object.hasOwn(documentParts, ext) && ext !== 'rtf') throw failure('format');
  if (file.size > 96 * MiB) throw failure('large');
  if (!file.size) throw failure('format');
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (signature.join() === '208,207,17,224') throw failure('protected');
  if (ext === 'rtf') {
    return { ext, language: await inspectRtf(file, signal) };
  }
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const entries = new Map();
    let bytes = 0;
    for await (const entry of zip.getEntriesGenerator({ signal })) {
      if (entry.directory) continue;
      if (entry.encrypted) throw failure('protected');
      bytes += entry.uncompressedSize;
      if (!Number.isSafeInteger(bytes) || bytes > 384 * MiB || entries.size >= 15000) throw failure('large');
      const name = entry.filename.toLowerCase();
      if (entries.has(name) || /(?:^|\/)(?:vbaproject\.bin$|basic\/|scripts\/)/.test(name)) throw failure('unsupported');
      entries.set(name, entry);
    }
    let slides = 0;
    let fallback;
    if (odf) {
      ({ slides, language: fallback } = await inspectOpenDocument(entries, ext, signal));
    } else {
      if (!entries.has('[content_types].xml') || !entries.has(documentParts[ext])) throw failure('unsupported');
      if (ext === 'pptx') await inspectXml(entries.get(documentParts[ext]), signal, (tag, parents) => {
        // PowerPoint sections repeat slide IDs in extension lists. Count
        // only the main list, regardless of namespace prefix or OOXML edition.
        if (tag.local !== 'sldId') return;
        const list = parents.at(-1);
        if (list?.local !== 'sldIdLst' || list.uri !== tag.uri) return;
        const root = parents[0];
        const mainList = parents.length === 2 && root.local === 'presentation' && root.uri === list.uri;
        if (mainList || (parents.length === 1 && !list.uri)) slides++;
      });
    }

    // Lead with the document's declared language. If absent, consider the
    // default Word text style or first slide, then use the interface locale.
    const candidates = odf ? ['meta.xml'] : ['docprops/core.xml'];
    if (ext === 'docx') candidates.push('word/styles.xml');
    if (ext === 'pptx') candidates.push('ppt/slides/slide1.xml');
    for (const name of candidates) {
      const entry = entries.get(name);
      if (!entry || entry.uncompressedSize > 2 * MiB) continue;
      const language = await inspectXml(entry, signal);
      if (language) return { ext, language, slides };
    }
    return { ext, language: fallback, slides };
  } catch (error) {
    signal?.throwIfAborted();
    if (['protected', 'unsupported', 'large'].includes(error.code)) throw error;
    throw failure('unsupported');
  } finally { await zip.close(); }
}

export async function officeFormat(file, signal) {
  return (await inspectOffice(file, signal)).ext;
}
