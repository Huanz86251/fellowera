import { fitsCanvas } from './compression-images.js';
import { embeddedPngPlaneByteLimit } from './embedded-image-png.js';

const encodedByteLimit = 16 * 1024 * 1024;
const coefficientByteLimit = 32 * 1024 * 1024;
const jfifId = [74, 70, 73, 70, 0];
const adobeId = [65, 100, 111, 98, 101];

function readQuantization(payload, tables) {
  if (!payload.length || payload.length % 65) return false;
  for (let offset = 0; offset < payload.length; offset += 65) {
    const id = payload[offset];
    if (id > 3 || tables.has(id) || payload.subarray(offset + 1, offset + 65).includes(0)) return false;
    tables.add(id);
  }
  return true;
}

function readHuffman(payload, tables) {
  let offset = 0;
  while (offset < payload.length) {
    if (offset + 17 > payload.length) return false;
    const id = payload[offset++];
    const ac = id >>> 4;
    if (ac > 1 || (id & 15) > 3 || tables.has(id)) return false;
    const levels = [];
    let code = 0, count = 0;
    for (let length = 1; length <= 16; length++) {
      const entries = payload[offset++];
      const end = code + entries;
      // Canonical JPEG tables reserve the all-ones code for padding.
      if (end >= 2 ** length) return false;
      levels.push({ first: code, end, index: count });
      count += entries;
      code = end * 2;
    }
    if (!count || count > 256 || offset + count > payload.length) return false;
    const values = payload.subarray(offset, offset + count);
    if (values.some((value) => ac ? (value & 15) > 10 || !(value & 15) && value !== 0 && value !== 240 : value > 11)) return false;
    tables.set(id, { levels, values });
    offset += count;
  }
  return offset > 0;
}

function baselineFrame(payload, width, height) {
  if (payload.length !== 15 || payload[0] !== 8 || payload[1] * 256 + payload[2] !== height ||
      payload[3] * 256 + payload[4] !== width || payload[5] !== 3) return null;
  const components = [];
  for (let offset = 6; offset < payload.length; offset += 3) {
    const id = payload[offset];
    const h = payload[offset + 1] >>> 4;
    const v = payload[offset + 1] & 15;
    const table = payload[offset + 2];
    if (h < 1 || h > 2 || v < 1 || v > 2 || table > 3) return null;
    components.push({ id, h, v, table });
  }
  return components;
}

function scanPlan(components, payload, width, height, jfif, adobe, quantization, huffman) {
  if (!components || payload.length !== 10 || payload[0] !== 3 || payload[7] !== 0 ||
      payload[8] !== 63 || payload[9] !== 0) return null;
  const ids = components.map(({ id }) => id).join(',');
  const ycbcr = ids === '1,2,3' && (adobe === 1 || adobe === null && jfif);
  const rgb = ids === '82,71,66' && !jfif && adobe === 0;
  if ((!ycbcr && !rgb) || components.slice(rgb ? 0 : 1).some(({ h, v }) => h !== 1 || v !== 1)) return null;

  const [luma] = components;
  const columns = Math.ceil(width / (8 * luma.h));
  const rows = Math.ceil(height / (8 * luma.v));
  // Match the pinned JPEG decoder's padded Int16 coefficient blocks.
  const coefficientBytes = components.reduce((total, { h, v }) => total + 128 * rows * v * (columns * h + 1), 0);
  if (coefficientBytes > coefficientByteLimit) return null;
  const blocks = [];
  for (const [index, { id, h, v, table }] of components.entries()) {
    const selector = payload[2 + index * 2];
    const dc = huffman.get(selector >>> 4);
    const ac = huffman.get(16 | (selector & 15));
    if (payload[1 + index * 2] !== id || !quantization.has(table) || !dc || !ac) return null;
    for (let block = 0; block < h * v; block++) blocks.push({ dc, ac });
  }
  return { blocks, units: rows * columns };
}

function dctPlan(bytes, width, height) {
  if (!fitsCanvas(width, height) || width * height * 4 > embeddedPngPlaneByteLimit || bytes.length > encodedByteLimit ||
      bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return null;
  const quantization = new Set();
  const huffman = new Map();
  let components, jfif = false, adobe = null;
  const end = bytes.length - 2;
  for (let offset = 2; offset + 4 <= end;) {
    if (bytes[offset] !== 255) return null;
    const marker = bytes[offset + 1];
    const length = bytes[offset + 2] * 256 + bytes[offset + 3];
    const next = offset + 2 + length;
    if (length < 2 || next > end) return null;
    const payload = bytes.subarray(offset + 4, next);
    switch (marker) {
      case 192: // SOF0
        if (components) return null;
        components = baselineFrame(payload, width, height);
        if (!components) return null;
        break;
      case 196: // DHT
        if (!readHuffman(payload, huffman)) return null;
        break;
      case 219: // DQT
        if (!readQuantization(payload, quantization)) return null;
        break;
      case 224: // APP0, JFIF
        if (jfif || !jfifId.every((byte, index) => byte === payload[index]) || payload.length < 14 ||
            payload.length !== 14 + 3 * payload[12] * payload[13]) return null;
        jfif = true;
        break;
      case 238: // APP14, Adobe
        if (adobe !== null || !adobeId.every((byte, index) => byte === payload[index]) ||
            payload.length !== 12 || payload[11] > 1) return null;
        adobe = payload[11];
        break;
      case 254: // COM
        break;
      case 218: { // SOS
        const plan = scanPlan(components, payload, width, height, jfif, adobe, quantization, huffman);
        return plan && next < end ? { start: next, end, ...plan } : null;
      }
      default: return null;
    }
    offset = next;
  }
  return null;
}

function consumeScan(bytes, { start, end, blocks, units }) {
  let offset = start, byte = 0, bits = 0;
  function refill() {
    if (offset >= end) throw new Error('Incomplete JPEG scan.');
    byte = bytes[offset++];
    if (byte === 255 && (offset >= end || bytes[offset++] !== 0)) throw new Error('Unexpected JPEG scan marker.');
    bits = 8;
  }
  function symbol({ levels, values }) {
    let code = 0;
    for (const { first, end, index } of levels) {
      if (!bits) refill();
      code = code * 2 + (byte >> --bits & 1);
      if (code >= first && code < end) return values[index + code - first];
    }
    throw new Error('Invalid JPEG Huffman code.');
  }
  function skip(length) {
    while (length > bits) {
      length -= bits;
      refill();
    }
    bits -= length;
  }
  // Walk the symbols without decoding coefficient values. The JPEG decoder's
  // recovery can otherwise replace missing blocks after a premature EOI.
  for (let unit = 0; unit < units; unit++) {
    for (const { dc, ac } of blocks) {
      skip(symbol(dc));
      for (let coefficient = 1; coefficient < 64;) {
        const code = symbol(ac);
        if (code === 0) break;
        const magnitude = code & 15;
        coefficient += (code >>> 4) + 1;
        if (coefficient > 64) throw new Error('Out-of-bounds JPEG coefficient run.');
        skip(magnitude);
      }
    }
  }
  const padding = (1 << bits) - 1;
  if (offset !== end || (byte & padding) !== padding) throw new Error('Unexpected JPEG scan remainder.');
}

export function hasBoundedDctFrame(bytes, width, height) {
  return Boolean(dctPlan(bytes, width, height));
}

export async function decodeBoundedDct(bytes, width, height, signal) {
  signal?.throwIfAborted();
  const plan = dctPlan(bytes, width, height);
  if (!plan) throw new Error('Unsupported masked JPEG frame.');
  consumeScan(bytes, plan);
  const { JpegImage } = await import('pdfjs-dist/image_decoders/pdf.image_decoders.mjs');
  signal?.throwIfAborted();
  const decoder = new JpegImage();
  decoder.parse(bytes);
  if (decoder.width !== width || decoder.height !== height || decoder.numComponents !== 3) throw new Error('Unexpected JPEG dimensions.');
  const samples = decoder.getData({ width, height, forceRGB: true, isSourcePDF: true });
  if (samples.length !== width * height * 3) throw new Error('Unexpected JPEG sample count.');
  signal?.throwIfAborted();
  return samples;
}
