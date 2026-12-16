import { fitsCanvas } from './compression-images.js';

export const embeddedPngPlaneByteLimit = 16 * 1024 * 1024;
const encodedByteLimit = 20 * 1024 * 1024;

const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const headerType = Uint8Array.of(73, 72, 68, 82);
const dataType = Uint8Array.of(73, 68, 65, 84);
const endType = Uint8Array.of(73, 69, 78, 68);
const chunkOverhead = 12;
const crcTable = Uint32Array.from({ length: 256 }, (_, entry) => {
  let crc = entry;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  return crc;
});

function writeChunk(output, view, offset, type, data) {
  const first = offset + 4;
  const end = offset + 8 + data.length;
  view.setUint32(offset, data.length);
  output.set(type, first);
  output.set(data, first + 4);
  let crc = 0xffffffff;
  for (let index = first; index < end; index++) crc = crcTable[(crc ^ output[index]) & 255] ^ (crc >>> 8);
  view.setUint32(end, crc ^ 0xffffffff);
  return end + 4;
}

export async function encodeEmbeddedPng(rgb, alpha, width, height, signal) {
  signal?.throwIfAborted();
  if (!fitsCanvas(width, height)) throw new RangeError('Invalid PNG image dimensions.');
  const count = width * height;
  const hasAlpha = alpha !== null;
  const channels = hasAlpha ? 4 : 3;
  if (count * 4 > embeddedPngPlaneByteLimit || rgb.length !== count * 3 || (hasAlpha && alpha.length !== count)) {
    throw new RangeError('PNG samples do not match the allowed dimensions.');
  }
  let row = 0;
  const scanlines = new ReadableStream({
    pull(controller) {
      signal?.throwIfAborted();
      if (row === height) { controller.close(); return; }
      const line = new Uint8Array(1 + channels * width);
      const up = row > 0;
      line[0] = up ? 2 : 0;
      for (let column = 0; column < width; column++) {
        const pixel = row * width + column;
        const color = pixel * 3;
        const output = 1 + column * channels;
        for (let channel = 0; channel < 3; channel++) {
          line[output + channel] = rgb[color + channel] - (up ? rgb[color - width * 3 + channel] : 0);
        }
        if (hasAlpha) line[output + 3] = alpha[pixel] - (up ? alpha[pixel - width] : 0);
      }
      row++;
      controller.enqueue(line);
    },
  });
  const reader = scanlines.pipeThrough(new CompressionStream('deflate')).getReader();
  const chunks = [];
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, hasAlpha ? 6 : 2], 8);
  let size = signature.length + header.length + 2 * chunkOverhead;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.length + chunkOverhead;
      if (size > encodedByteLimit) throw new RangeError('Encoded PNG exceeds its size limit.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  signal?.throwIfAborted();
  const output = new Uint8Array(size);
  const view = new DataView(output.buffer);
  output.set(signature);
  let offset = writeChunk(output, view, signature.length, headerType, header);
  for (const bytes of chunks) offset = writeChunk(output, view, offset, dataType, bytes);
  writeChunk(output, view, offset, endType, new Uint8Array());
  return output;
}
