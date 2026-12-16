import { SaxesParser } from 'saxes';
import { byteLength } from '../data/json.js';

export const xfdfNamespace = 'http://ns.adobe.com/xfdf/';
export const xfdfMime = 'application/vnd.adobe.xfdf';
export const xfdfDeclaration = '<?xml version="1.0" encoding="UTF-8"?>\n';

export function createXfdfParser() {
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => { throw new Error('XFDF files must omit XML document type declarations.'); });
  return parser;
}

export function boundedXmlText(text, limit, message) {
  if (text.length > limit || byteLength(text) > limit) throw new Error(message);
  return text.replace(/^\uFEFF/u, '');
}

function utf16XmlEncoding(bytes) {
  const encoding = bytes[0] === 0x3c && bytes[1] === 0 ? 'utf-16le' :
    bytes[0] === 0 && bytes[1] === 0x3c ? 'utf-16be' : undefined;
  if (!encoding) return undefined;
  const prologue = new TextDecoder(encoding).decode(bytes.subarray(0, 12));
  return /^<\?xml[ \t\r\n]/u.test(prologue) ? encoding : undefined;
}

export async function readXfdfText(file, limit, message) {
  if (file.size > limit) throw new Error(message);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : utf16XmlEncoding(bytes) ?? 'utf-8';
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  '\t': '&#9;', '\n': '&#10;', '\r': '&#13;' };

export function escapeXfdf(value, message) {
  if (/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(value)) throw new Error(message);
  return value.replace(/[&<>"'\t\n\r]/gu, (char) => escapes[char]);
}
