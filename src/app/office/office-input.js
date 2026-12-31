import { openDocumentLists } from './odt-numbering.js';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { SaxesParser } from 'saxes';
import { attribute, officeLanguage, openDocumentLanguages } from './office-language.js';
import { powerPointLanguages } from './powerpoint-language.js';
import { slidePriority } from './formats.js';
import { checkWordNumbering } from './word-numbering.js';

export { officeLanguage };

const documentParts = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };
const openDocument = { odt: 'text', ods: 'spreadsheet', odp: 'presentation' };
const MiB = 1024 * 1024;
const failure = (code) => Object.assign(new Error('Office conversion failed'), { code });

// Read XML in bounded chunks. No DOM copy of a large workbook and no entity
// declarations, linked data or active content in an OpenDocument package.
async function inspectXml(entry, signal, inspect, close) {
  const xml = new SaxesParser({ xmlns: true });
  const parents = []; // References to open tags only, bounded by the XML depth limit.
  let bytes = 0;
  // Saxes accumulates complete text nodes when a listener is installed.
  // Subscribe only inside relevant elements, skipping embedded binary data.
  const readers = [];
  const read = text => readers.at(-1)(text, parents);
  function listen(active) {
    if (active) {
      xml.on('text', read);
      xml.on('cdata', read);
    } else {
      xml.off('text');
      xml.off('cdata');
    }
  }
  xml.on('doctype', () => { throw failure('unsupported'); });
  xml.on('opentag', tag => {
    if (parents.length >= 512) throw failure('large');
    const reader = inspect(tag, parents);
    if (!!reader !== !!readers.at(-1)) listen(reader);
    readers.push(reader);
    parents.push(tag);
  });
  xml.on('closetag', () => {
    close?.(parents.at(-1));
    parents.pop();
    const reader = readers.pop();
    if (!!reader !== !!readers.at(-1)) listen(readers.at(-1));
  });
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
}

async function declaredLanguage(entry, signal) {
  if (!entry || entry.uncompressedSize > 2 * MiB) return;
  let value;
  let language;
  await inspectXml(entry, signal, tag => {
    if (tag.local !== 'language' || tag.uri !== 'http://purl.org/dc/elements/1.1/') return;
    language ??= officeLanguage(value);
    if (language) return;
    value = '';
    return text => { if (value.length <= 50) value += text.slice(0, 51); };
  });
  language ??= officeLanguage(value);
  return language;
}

async function wordLanguage(entry, signal) {
  if (!entry || entry.uncompressedSize > 2 * MiB) return;
  let language;
  let normal;
  await inspectXml(entry, signal, (tag, parents) => {
    if (tag.local !== 'lang') return;
    const style = parents[1];
    if (style?.local === 'docDefaults') language ??= officeLanguage(attribute(tag, 'val'));
    if (style?.local === 'style' && attribute(style, 'type') === 'paragraph' &&
        ['1', 'true', 'on'].includes(attribute(style, 'default'))) normal ??= officeLanguage(attribute(tag, 'val'));
  });
  return language ?? normal;
}

async function inspectOpenDocument(entries, ext, signal, priority, singlePageSheets) {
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
  const languages = openDocumentLanguages(kind, singlePageSheets);
  const lists = kind === 'text' ? openDocumentLists(failure) : null;
  let body;
  const office = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
  const inspect = (tag, parents) => {
    if (['script', 'event-listener', 'object-ole', 'dde-connection', 'applet', 'plugin'].includes(tag.local)) {
      throw failure('unsupported');
    }
    languages.inspect(tag, parents);
    lists?.(tag, parents, body);
  };
  const styles = entries.get('styles.xml');
  if (styles) await inspectXml(styles, signal, inspect);
  await inspectXml(content, signal, (tag, parents) => {
    if (tag.local === kind && tag.uri === office &&
        (!parents.length || (parents.at(-1).local === 'body' && parents.at(-1).uri === office))) {
      matches = true;
      body = tag;
    }
    if (kind === 'presentation' && body && parents.at(-1) === body && tag.local === 'page' &&
        tag.uri === 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0') {
      slides++;
      languages.startSlide(tag, priority(slides));
    }
    inspect(tag, parents);
    if (body && (parents[2] === body || parents[0] === body)) return languages.visibleText(tag, parents);
  }, languages.close);
  if (!matches) throw failure('unsupported');
  return { slides, language: languages.result() };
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
      // A pair of backslashes prints a literal backslash. Only an unpaired
      // one starts a control word, even in a document explaining RTF syntax.
      const lcid = /[^\\](?:\\\\)*\\deflang(\d{1,5})\b/iu.exec(text)?.[1];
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
  1025: 'ar-SA', 1028: 'zh-TW', 1031: 'de-DE', 1033: 'en-US', 1034: 'es-ES', 1036: 'fr-FR',
  1037: 'he-IL', 1040: 'it-IT', 1041: 'ja-JP', 1042: 'ko-KR', 1043: 'nl-NL', 1045: 'pl-PL',
  1046: 'pt-BR', 1049: 'ru-RU', 1054: 'th-TH', 1055: 'tr-TR', 1056: 'ur-PK', 1057: 'id-ID',
  1058: 'uk-UA', 1065: 'fa-IR', 1066: 'vi-VN', 1081: 'hi-IN', 1086: 'ms-MY', 1089: 'sw-KE',
  1093: 'bn-IN', 1097: 'ta-IN', 1124: 'fil-PH', 2049: 'ar-IQ', 2052: 'zh-CN', 2055: 'de-CH',
  2057: 'en-GB', 2058: 'es-MX', 2060: 'fr-BE', 2064: 'it-CH', 2067: 'nl-BE', 2070: 'pt-PT',
  2080: 'ur-IN', 2110: 'ms-BN', 2117: 'bn-BD', 2121: 'ta-LK', 3073: 'ar-EG', 3076: 'zh-HK',
  3079: 'de-AT', 3081: 'en-AU', 3082: 'es-ES', 3084: 'fr-CA', 4097: 'ar-LY', 4100: 'zh-SG',
  4103: 'de-LU', 4105: 'en-CA', 4106: 'es-GT', 4108: 'fr-CH', 5121: 'ar-DZ', 5124: 'zh-MO',
  5127: 'de-LI', 5129: 'en-NZ', 5130: 'es-CR', 5132: 'fr-LU', 6145: 'ar-MA', 6153: 'en-IE',
  6154: 'es-PA', 6156: 'fr-MC', 7169: 'ar-TN', 7177: 'en-ZA', 7178: 'es-DO', 8193: 'ar-OM',
  8202: 'es-VE', 9217: 'ar-YE', 9226: 'es-CO', 10241: 'ar-SY', 10249: 'en-BZ', 10250: 'es-PE',
  11265: 'ar-JO', 11273: 'en-TT', 11274: 'es-AR', 12289: 'ar-LB', 12297: 'en-ZW', 12298: 'es-EC',
  13313: 'ar-KW', 13321: 'en-PH', 13322: 'es-CL', 14337: 'ar-AE', 15361: 'ar-BH', 15370: 'es-PY',
  16385: 'ar-QA', 16393: 'en-IN', 16394: 'es-BO', 17417: 'en-MY', 17418: 'es-SV', 18442: 'es-HN',
  19466: 'es-NI', 20490: 'es-PR', 21514: 'es-US',
};

// Check the package before downloading LibreOffice. The worker only gets
// a file extension and bytes. It never needs the original filename.
export async function inspectOffice(file, signal, pageRange = '', singlePageSheets = false) {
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
    const priority = slidePriority(pageRange);
    const deck = ext === 'pptx' && powerPointLanguages(priority);
    if (odf) {
      ({ slides, language: fallback } = await inspectOpenDocument(entries, ext, signal, priority, singlePageSheets));
    } else {
      if (!entries.has('[content_types].xml') || !entries.has(documentParts[ext])) throw failure('unsupported');
      if (ext === 'docx') await checkWordNumbering(entries, signal, inspectXml, failure);
      if (ext === 'pptx') await inspectXml(entries.get(documentParts[ext]), signal, (tag, parents) => {
        // PowerPoint sections repeat slide IDs in extension lists. Count
        // only the main list, regardless of namespace prefix or OOXML edition.
        if (tag.local !== 'sldId') return;
        const list = parents.at(-1);
        if (list?.local !== 'sldIdLst' || list.uri !== tag.uri) return;
        const root = parents[0];
        const mainList = parents.length === 2 && root.local === 'presentation' && root.uri === list.uri;
        if (mainList || (parents.length === 1 && !list.uri)) {
          slides++;
          deck.add(tag, slides);
        }
      });
    }

    // Lead with the document's declared language. If absent, consider the
    // default Word text style or exported slides, then use the interface locale.
    let language = await declaredLanguage(entries.get(odf ? 'meta.xml' : 'docprops/core.xml'), signal);
    if (ext === 'docx') language ??= await wordLanguage(entries.get('word/styles.xml'), signal);
    if (deck) language ??= await deck.read(entries, signal, inspectXml);
    return { ext, language: language ?? fallback, slides };
  } catch (error) {
    signal?.throwIfAborted();
    if (['protected', 'unsupported', 'large', 'list-start', 'odt-list-start'].includes(error.code)) throw error;
    throw failure('unsupported');
  } finally { await zip.close(); }
}

export async function officeFormat(file, signal) {
  return (await inspectOffice(file, signal)).ext;
}
