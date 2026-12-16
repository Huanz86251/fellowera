export const photoInputBytes = 30 * 1024 * 1024;
export const photoInputPixels = 75_000_000;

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

export async function openPhotoBitmap(file, decode = createImageBitmap) {
  if (file.size > photoInputBytes) throw new Error('Choose an image below 30 MiB.');
  const declared = await photoDeclaredSize(file);
  if (declared && declared.width * declared.height > photoInputPixels) throw new Error('Choose an image below 75 megapixels.');
  const bitmap = await decode(file, { imageOrientation: 'from-image' });
  if (bitmap.width * bitmap.height > photoInputPixels) {
    bitmap.close(); throw new Error('Choose an image below 75 megapixels.');
  }
  return bitmap;
}
