import { SaxesParser } from 'saxes';
import { drawingImageType, excalidrawMime } from './external-drawing.js';
import { decodeSourceBase64, decodeSourceXml, inflateSource, readSourceXml, sourceIssue } from './source-xml.js';

export const drawingSourceLimit = 20 * 1024 * 1024;
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
const ascii = new TextDecoder();
const utf8 = new TextDecoder('utf-8', { fatal: true });

function drawioXml(payload) {
  if (!payload?.trim()) return null;
  let text = payload.trim();
  if (text.startsWith('%')) text = decodeURIComponent(text);
  else if (!text.startsWith('<') && /^[a-z0-9+/=\s]+$/i.test(text)) text = utf8.decode(decodeSourceBase64(text));
  if (!text.trimStart().startsWith('<')) return null;
  const root = readSourceXml(text.trim(), { limit: drawingSourceLimit, headerOnly: true });
  return root && !root.namespace && ['mxfile', 'mxGraphModel'].includes(root.name) ? text : null;
}

export function byteString(bytes) {
  let text = '';
  // The PNG tEXt field stores bytes directly. TextDecoder's Latin-1 alias uses Windows-1252.
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 4096));
  }
  return text;
}

async function pngTextBytes(type, data, signal) {
  if (type === 'tEXt') return new Uint8Array(await data.arrayBuffer());
  if (type === 'iTXt') {
    const bytes = new Uint8Array(await data.arrayBuffer());
    signal.throwIfAborted();
    // Only the text after the language tag and translated keyword can be compressed.
    const languageEnd = bytes.indexOf(0, 2);
    const keywordEnd = bytes.indexOf(0, languageEnd + 1);
    if (bytes[0] > 1 || bytes[1] !== 0 || languageEnd < 0 || keywordEnd < 0 ||
        !/^[a-z0-9-]*$/i.test(utf8.decode(bytes.subarray(2, languageEnd)))) throw sourceIssue('archive');
    utf8.decode(bytes.subarray(languageEnd + 1, keywordEnd));
    if (bytes[0] === 0) return bytes.subarray(keywordEnd + 1);
    data = data.slice(keywordEnd + 1);
  } else {
    const [method] = new Uint8Array(await data.slice(0, 1).arrayBuffer());
    if (method !== 0) throw sourceIssue('archive');
    data = data.slice(1);
  }
  const bytes = await inflateSource(data, 'deflate', drawingSourceLimit, signal);
  if (!bytes) throw sourceIssue('size');
  return bytes;
}

function pngPayload(format, type, bytes) {
  // Legacy Excalidraw scene envelopes use one character per byte.
  // An image editor re-saving the same envelope as iTXt encodes it as UTF-8.
  if (format === 'excalidraw' && type !== 'iTXt') return byteString(bytes);
  if (bytes.includes(0)) throw sourceIssue('archive');
  // Some writers put unmarked UTF-8 in the Latin-1 tEXt and zTXt fields.
  try { return utf8.decode(bytes); }
  catch (error) {
    if (type === 'iTXt') throw error;
    return byteString(bytes);
  }
}

async function pngSource(file, signal) {
  const read = async (at, length) => new Uint8Array(await file.slice(at, at + length).arrayBuffer());
  const signature = await read(0, 8);
  if (signature.length !== 8 || signature.some((byte, index) => byte !== pngSignature[index])) return null;
  for (let offset = 8, chunks = 0; offset + 12 <= file.size && chunks < 4096; chunks++) {
    signal.throwIfAborted();
    const header = await read(offset, 8);
    const size = new DataView(header.buffer).getUint32(0);
    if (size > file.size - offset - 12) return null;
    const type = ascii.decode(header.subarray(4));
    if (type === 'IEND') break;
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const head = await read(offset + 8, Math.min(size, excalidrawMime.length + 1));
      const separator = head.indexOf(0);
      const key = separator > 0 && ascii.decode(head.subarray(0, separator));
      const format = key === excalidrawMime ? 'excalidraw' : key === 'mxfile' || key === 'mxGraphModel' ? 'drawio' : null;
      if (format) {
        try {
          if (size > drawingSourceLimit) throw sourceIssue('size');
          const start = offset + 9 + separator;
          const end = offset + 8 + size;
          const bytes = await pngTextBytes(type, file.slice(start, end), signal);
          const payload = pngPayload(format, type, bytes);
          const source = format === 'drawio' ? drawioXml(payload) : payload;
          if (!source) throw sourceIssue('imageData');
          return { format, source, ...(format === 'excalidraw' && { carrier: 'png' }) };
        } catch (error) {
          signal.throwIfAborted();
          return { format, issue: error.sourceIssue ?? { code: 'archive' } };
        }
      }
    }
    // Excalidraw writes scene data after IDAT. Skip its bytes and continue through the end marker.
    offset += size + 12;
  }
  return null;
}

// Read XML comments only inside the SVG root or its metadata. Literal examples
// in descriptions, scripts and CDATA are ordinary image content.
function svgDrawing(head, truncated) {
  const hasScene = head.includes('payload-type:' + excalidrawMime);
  if (!hasScene && !head.includes('content')) return null;
  const parser = new SaxesParser({ xmlns: true });
  const stop = {};
  let result = null;
  let depth = 0;
  let count = 0;
  let metadata = false;
  let marked = false;
  let carrier = 'legacySvg';
  let payload = null;
  parser.on('opentag', (tag) => {
    if (++depth > 64 || ++count > 50_000 || marked) throw stop;
    const svg = !tag.uri || tag.uri === 'http://www.w3.org/2000/svg';
    if (depth === 1) {
      if (!svg || tag.local !== 'svg') throw stop;
      try {
        const source = drawioXml(tag.attributes.content?.value);
        if (source) result = { format: 'drawio', source };
      } catch { /* Ordinary SVGs can have unrelated content attributes. */ }
      if (result || !hasScene) throw stop;
    } else if (depth === 2) metadata = svg && tag.local === 'metadata';
  });
  parser.on('closetag', () => {
    if (marked) throw stop;
    if (depth-- === 2) metadata = false;
  });
  parser.on('comment', (comment) => {
    if (depth !== 1 && !(depth === 2 && metadata)) return;
    const value = comment.trim();
    if (value === 'payload-type:' + excalidrawMime) marked = true;
    else if (!marked) return;
    else if (value === 'payload-version:2' && payload === null) carrier = 'svg';
    else if (value === 'payload-start' && payload === null) payload = '';
    else if (value === 'payload-end' && payload !== null) {
      result = { format: 'excalidraw', carrier, source: payload.trim() };
      throw stop;
    }
  });
  const append = (text) => { if (payload !== null) payload += text; };
  parser.on('text', append);
  parser.on('cdata', append);
  try { parser.write(head).close(); }
  catch (error) { if (error !== stop && !marked) return null; }
  if (!result && marked) return { format: 'excalidraw', issue: { code: truncated ? 'size' : 'imageData' } };
  return result;
}

async function svgSource(file, signal) {
  const bytes = new Uint8Array(await file.slice(0, drawingSourceLimit).arrayBuffer());
  signal.throwIfAborted();
  let head;
  try { head = decodeSourceXml(bytes); }
  catch { return null; }
  return svgDrawing(head, file.size > drawingSourceLimit);
}

export async function locateDrawingImage(file, signal, expected) {
  signal.throwIfAborted();
  const type = drawingImageType(file);
  if (!type) return null;
  const found = await (type === 'png' ? pngSource(file, signal) : svgSource(file, signal));
  signal.throwIfAborted();
  if (found) return { ...found, image: true };
  return expected && ['drawio', 'excalidraw'].includes(expected) ? { format: expected, issue: { code: 'imageData' }, image: true } : null;
}
