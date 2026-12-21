const short = (bytes, offset) => bytes[offset] * 256 + bytes[offset + 1];
const tag = (bytes, offset) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
const little24 = (bytes, offset) => bytes[offset] + 256 * bytes[offset + 1] + 65_536 * bytes[offset + 2];

function webpDeclaredSize(header, size) {
  if (header.length < 20 || tag(header, 0) !== 'RIFF' || tag(header, 8) !== 'WEBP') return null;
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const length = view.getUint32(16, true);
  const end = 20 + length + (length % 2);
  if (end > size || end > 8 + view.getUint32(4, true)) return null;
  return webpChunkSize(tag(header, 12), header.subarray(20), length);
}

export function webpChunkSize(type, bytes, length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (type) {
    case 'VP8X':
      if (length !== 10 || bytes.length < 10) return null;
      return { width: 1 + little24(bytes, 4), height: 1 + little24(bytes, 7) };
    case 'VP8L': {
      if (length < 5 || bytes.length < 5 || bytes[0] !== 0x2f) return null;
      const packed = view.getUint32(1, true);
      if (packed >>> 29) return null;
      return { width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff) };
    }
    case 'VP8 ':
      if (length < 10 || bytes.length < 10 || (bytes[0] & 1) || bytes[3] !== 0x9d || bytes[4] !== 1 || bytes[5] !== 0x2a) return null;
      return { width: view.getUint16(6, true) & 0x3fff, height: view.getUint16(8, true) & 0x3fff };
    default: return null;
  }
}

export async function photoDeclaredSize(file) {
  const header = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  if (header.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => header[index] === value) &&
    tag(header, 12) === 'IHDR') {
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (header[0] !== 255 || header[1] !== 216) return webpDeclaredSize(header, file.size);
  // Skip encoded JPEG metadata by declared segment length. A large EXIF or
  // ICC block does not need to be read or decoded to reach the frame header.
  let position = 2;
  for (let count = 0; count < 512 && position < file.size; count++) {
    const bytes = new Uint8Array(await file.slice(position, position + 20).arrayBuffer());
    if (bytes[0] !== 255) return null;
    let marker = 1;
    while (bytes[marker] === 255) marker++;
    const code = bytes[marker], lengthAt = marker + 1;
    if (code === 217 || code === 218 || code === undefined) return null;
    if (code === 1 || code >= 208 && code <= 215) { position += marker + 1; continue; }
    const length = short(bytes, lengthAt);
    if (!(length >= 2)) return null;
    if (code >= 192 && code <= 207 && ![196, 200, 204].includes(code)) {
      if (bytes.length < lengthAt + 7) return null;
      return { width: short(bytes, lengthAt + 5), height: short(bytes, lengthAt + 3) };
    }
    position += marker + 1 + length;
  }
  return null;
}

// Inspect only headers. Never instantiate a decoder or insert untrusted SVG into a document.
async function tiffSize(file, little, offset) {
  const bytes = await file.slice(offset, offset + 2 + 512 * 12).arrayBuffer();
  const view = new DataView(bytes);
  if (bytes.byteLength < 2) return null;
  const count = Math.min(512, view.getUint16(0, little));
  let width, height;
  for (let i = 0, p = 2; i < count && p + 12 <= bytes.byteLength; i++, p += 12) {
    const field = view.getUint16(p, little);
    const type = view.getUint16(p + 2, little);
    if ((field !== 256 && field !== 257) || (type !== 3 && type !== 4) || view.getUint32(p + 4, little) !== 1) continue;
    const value = type === 3 ? view.getUint16(p + 8, little) : view.getUint32(p + 8, little);
    if (field === 256) width = value;
    else height = value;
    if (width && height) return { width, height };
  }
  return null;
}

// AVIF image dimensions live in the ispe property under meta/iprp/ipco.
// Bound work even on files with many decorative metadata boxes or thumbnails.
function avifSize(bytes) {
  const view = new DataView(bytes.buffer);
  const path = ['meta', 'iprp', 'ipco', 'ispe'];
  let largest = null, remaining = 1024;
  function boxes(start, end, level) {
    for (let i = start; i + 8 <= end && remaining-- > 0;) {
      const size = view.getUint32(i);
      if (size < 8) break;
      if (tag(bytes, i + 4) === path[level]) {
        const limit = Math.min(end, i + size);
        if (level < 3) boxes(i + (level === 0 ? 12 : 8), limit, level + 1);
        else if (i + 20 <= limit) {
          const width = view.getUint32(i + 12), height = view.getUint32(i + 16);
          if (!largest || width * height > largest.width * largest.height) largest = { width, height };
        }
      }
      i += size;
    }
  }
  boxes(0, bytes.length, 0);
  return largest;
}

function svgSize(text) {
  const root = /<svg\b[^>]*>/iu.exec(text.replace(/<!--[\s\S]*?-->/gu, ''))?.[0];
  if (!root) return null;
  const attrs = new Map(Array.from(root.matchAll(/\s(width|height|viewBox|style)\s*=\s*(["'])([^"']*)\2/gu), m => [m[1], m[3]]));
  // Inline CSS overrides SVG presentation attributes. Read physical sizes
  // only, leaving relative units and expressions to the post-decode check.
  const styles = new Map();
  const important = new Set();
  for (const part of (attrs.get('style') ?? '').replace(/\/\*[\s\S]*?\*\//gu, '').split(';')) {
    const rule = /^\s*(width|height)\s*:\s*(.*?)\s*(!\s*important)?\s*$/iu.exec(part);
    if (!rule) continue;
    const key = rule[1].toLowerCase();
    if (important.has(key) && !rule[3]) continue;
    styles.set(key, rule[2]);
    if (rule[3]) important.add(key);
  }
  function pixels(key) {
    const match = /^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*(px|in|cm|mm|pt|pc)?\s*$/iu.exec(styles.get(key) ?? attrs.get(key));
    return match && Number(match[1]) * ({ px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16 }[match[2]?.toLowerCase() ?? 'px']);
  }
  let width = pixels('width'), height = pixels('height');
  // A viewBox is a coordinate system, not a pixel allocation. Use its ratio
  // only if one physical dimension is known.
  const box = attrs.get('viewBox')?.trim().split(/[\s,]+/u).map(Number);
  if (box?.length === 4 && box[2] > 0 && box[3] > 0) {
    if (width && !height) height = width * box[3] / box[2];
    if (height && !width) width = height * box[2] / box[3];
  }
  return width && height ? { width, height } : null;
}

export async function imageDeclaredSize(file, svg) {
  const bytes = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const view = new DataView(bytes.buffer);
  if (bytes.length >= 10 && tag(bytes, 0) === 'GIF8') {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (bytes.length >= 26 && bytes[0] === 66 && bytes[1] === 77) {
    return view.getUint32(14, true) === 12 ?
      { width: view.getUint16(18, true), height: view.getUint16(20, true) } :
      { width: view.getInt32(18, true), height: Math.abs(view.getInt32(22, true)) };
  }
  if (bytes.length >= 8) {
    const little = view.getUint16(0) === 0x4949;
    if ((little || view.getUint16(0) === 0x4d4d) && view.getUint16(2, little) === 42) {
      return tiffSize(file, little, view.getUint32(4, little));
    }
    if (tag(bytes, 4) === 'ftyp') return avifSize(new Uint8Array(await file.slice(0, 262144).arrayBuffer()));
  }
  return await photoDeclaredSize(file) ?? (svg ? svgSize(await file.slice(0, 65536).text()) : null);
}
