const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pngPhysicalSize = 0x70485973; // pHYs
const pngImageData = 0x49444154; // IDAT

function chunkChecksum(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function pngDensity(blob, dpi, signal) {
  const signature = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  if (signature.length !== 8 || !signature.every((byte, index) => byte === pngSignature[index])) {
    throw new Error('The browser did not produce a PNG image.');
  }
  const chunk = new Uint8Array(21);
  const fields = new DataView(chunk.buffer);
  const pixelsPerMetre = Math.round(dpi / 0.0254);
  fields.setUint32(0, 9);
  fields.setUint32(4, pngPhysicalSize);
  fields.setUint32(8, pixelsPerMetre);
  fields.setUint32(12, pixelsPerMetre);
  fields.setUint8(16, 1);
  fields.setUint32(17, chunkChecksum(chunk.subarray(4, 17)));
  for (let offset = 8; offset + 12 <= blob.size;) {
    signal.throwIfAborted();
    const header = new DataView(await blob.slice(offset, offset + 8).arrayBuffer());
    const end = offset + 12 + header.getUint32(0);
    const type = header.getUint32(4);
    if (end > blob.size) break;
    if (type === pngPhysicalSize || type === pngImageData) {
      return new Blob([blob.slice(0, offset), chunk, blob.slice(type === pngPhysicalSize ? end : offset)], { type: blob.type });
    }
    offset = end;
  }
  throw new Error('The PNG has no readable image data.');
}

async function jpegDensity(blob, dpi) {
  const header = new Uint8Array(await blob.slice(0, 20).arrayBuffer());
  if (header.length < 4 || header[0] !== 0xff || header[1] !== 0xd8) {
    throw new Error('The browser did not produce a JPEG image.');
  }
  const jfif = header.length === 20 && header[2] === 0xff && header[3] === 0xe0 &&
    new DataView(header.buffer).getUint16(4) >= 16 && String.fromCharCode(...header.subarray(6, 11)) === 'JFIF\0';
  const marker = jfif ? header.slice(2) :
    Uint8Array.of(0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 1, 0, 1, 0, 1, 0, 0);
  const fields = new DataView(marker.buffer);
  fields.setUint8(11, 1);
  fields.setUint16(12, dpi);
  fields.setUint16(14, dpi);
  return new Blob([blob.slice(0, 2), marker, blob.slice(jfif ? 20 : 2)], { type: blob.type });
}

export async function withPageImageDensity(blob, dpi, signal) {
  signal.throwIfAborted();
  if (!Number.isInteger(dpi) || dpi < 1 || dpi > 65535) throw new Error('The image resolution is invalid.');
  const image = await (blob.type === 'image/png' ? pngDensity(blob, dpi, signal) : jpegDensity(blob, dpi));
  signal.throwIfAborted();
  return image;
}
