import { readBlobBytes } from '../shared/io.js';
import { StructuredIssue } from './diagnostics.js';
import { parseDocumentJson } from './json.js';

export const structuredTextEncodings = Object.freeze(['utf-8', 'utf-16le', 'utf-16be', 'iso-8859-1', 'gbk']);
const prefixBytes = 65536;
const jsonWhitespace = /^[\t\r\n ]*/u;

export function jsonTextEncoding(bytes, encoding = 'auto') {
  if (encoding !== 'auto') return encoding;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}

export function jsonTextDecoder(encoding) {
  if (!structuredTextEncodings.includes(encoding)) throw new Error('Unknown text encoding.');
  if (encoding !== 'iso-8859-1') return new TextDecoder(encoding, { fatal: true });
  // The WHATWG Latin-1 label maps to Windows-1252. Decode the selected ISO encoding exactly.
  return { decode(bytes = new Uint8Array()) {
    const blocks = [];
    for (let start = 0; start < bytes.length; start += 8192) {
      blocks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
    }
    return blocks.join('');
  } };
}

export async function readStructuredText(file, { encoding = 'auto', onProgress, signal } = {}) {
  const bytes = new Uint8Array(await readBlobBytes(file, onProgress, signal));
  const selected = jsonTextEncoding(bytes, encoding);
  try { return { text: jsonTextDecoder(selected).decode(bytes), encoding: selected }; }
  catch { throw new StructuredIssue('json-intake-encoding', 'This file cannot be read with the selected text encoding.', { encoding: selected }); }
}

async function textPrefix(file, encoding) {
  const bytes = new Uint8Array(await file.slice(0, prefixBytes).arrayBuffer());
  try { return jsonTextDecoder(jsonTextEncoding(bytes, encoding)).decode(bytes, { stream: bytes.length < file.size }); }
  catch { return ''; }
}

export async function looksLikeJsonArray(file, encoding = 'auto') {
  const text = await textPrefix(file, encoding);
  return text[jsonWhitespace.exec(text)[0].length] === '[';
}

export async function looksLikeMultilineJson(file, encoding = 'auto') {
  const text = await textPrefix(file, encoding);
  const start = jsonWhitespace.exec(text)[0].length;
  if (text[start] !== '[' && text[start] !== '{') return false;
  // Match the JSONL byte index. A bare CR is legal whitespace between tokens.
  const end = text.indexOf('\n', start);
  if (end < 0) return false;
  try { parseDocumentJson(text.slice(start, end)); return false; }
  catch { return true; }
}
