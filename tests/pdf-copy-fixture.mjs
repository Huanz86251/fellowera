import { PDFDocument, rgb } from 'pdf-lib';
import { deflateSync } from 'node:zlib';

// Two grayscale strips in separate image directories. No image encoder
// dependency in the fixture, so a decoder cannot round-trip its own mistakes.
export function twoPageTiff({ deflate = false, packed = false, cycle = false, oversized = false } = {}) {
  const width = packed ? 3 : 64, height = packed ? 2 : 48;
  const strips = [80, 210].map(tone => {
    // Three 4-bit pixels per row. The low nibble of every second byte is padding.
    const data = packed ? Buffer.from([0x08, 0xfe, 0xf7, 0x0b]) : Buffer.alloc(width * height, tone);
    return deflate ? deflateSync(data) : data;
  });
  const directorySize = 2 + 10 * 12 + 4;
  let position = 8 + 2 * directorySize;
  const bytes = Buffer.alloc(position + strips[0].length + strips[1].length);
  bytes.write('II');
  bytes.writeUInt16LE(42, 2);
  bytes.writeUInt32LE(8, 4);
  for (const [index, strip] of strips.entries()) {
    const entries = [
      [256, oversized ? 65535 : width], [257, height], [258, packed ? 4 : 8], [259, deflate ? 8 : 1], [262, packed ? 1 - index : 1],
      [273, position], [274, index ? 6 : 1], [277, 1], [278, height], [279, strip.length],
    ];
    let offset = 8 + index * directorySize;
    bytes.writeUInt16LE(entries.length, offset);
    offset += 2;
    for (const [tag, value] of entries) {
      bytes.writeUInt16LE(tag, offset);
      bytes.writeUInt16LE([273, 279].includes(tag) ? 4 : 3, offset + 2);
      bytes.writeUInt32LE(1, offset + 4);
      bytes.writeUInt32LE(value, offset + 8);
      offset += 12;
    }
    bytes.writeUInt32LE(index ? (cycle ? 8 : 0) : 8 + directorySize, offset);
    strip.copy(bytes, position);
    position += strip.length;
  }
  return bytes;
}

// Identical 4-channel storage can mean printing inks, RGBA or RGB plus padding.
// Use a single uncompressed strip without a browser or a TIFF writer.
export function fourSampleTiff({ extra, depth = 8, samples = [255, 0, 0, 51], profiles = [] } = {}) {
  const width = 48, height = 32;
  const strip = Buffer.alloc(width * height * 4 * (depth / 8));
  for (let offset = 0; offset < strip.length; offset += depth / 8) {
    const value = samples[offset * 8 / depth % 4];
    if (depth === 16) strip.writeUInt16LE(value, offset);
    else strip[offset] = value;
  }
  const entries = [
    [256, width], [257, height], [258, 8, 4], [259, 1], [262, extra === undefined ? 5 : 2],
    [273, 0], [277, 4], [278, height], [279, strip.length],
  ];
  if (extra !== undefined) entries.push([338, extra]);
  const start = 16 + 2 + 12 * (entries.length + profiles.length) + 4;
  let position = start + strip.length;
  for (const { bytes, type = 7, offset = position } of profiles) {
    entries.push([34675, offset, bytes.length, type]);
    position += bytes.length;
  }
  const bytes = Buffer.alloc(start);
  bytes.write('II');
  bytes.writeUInt16LE(42, 2);
  bytes.writeUInt32LE(16, 4);
  for (let pos = 8; pos < 16; pos += 2) bytes.writeUInt16LE(depth, pos);
  bytes.writeUInt16LE(entries.length, 16);
  entries.forEach(([tag, value, count = 1, type = tag === 273 ? 4 : 3], i) => {
    const offset = 18 + 12 * i;
    bytes.writeUInt16LE(tag, offset);
    bytes.writeUInt16LE(type, offset + 2);
    bytes.writeUInt32LE(count, offset + 4);
    bytes.writeUInt32LE(tag === 273 ? start : value, offset + 8);
  });
  return Buffer.concat([bytes, strip, ...profiles.map(profile => profile.bytes)]);
}

export async function numberedPdf({ damaged = false, signed = false } = {}) {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= 4; n++) {
    const page = doc.addPage([260 + n * 4, 310 + n * 5]);
    page.drawText('Page ' + n, { x: 8, y: 92, size: 31, color: rgb(1, 0, 0) });
  }
  if (signed) doc.context.register(doc.context.obj({ Type: 'Sig', ByteRange: [0, 50, 100, 50] }));
  const bytes = Buffer.from(await doc.save({ useObjectStreams: false }));
  return damaged ? Buffer.from(bytes.toString('latin1').replace(/startxref\s+\d+/, 'startxref\n14'), 'latin1') : bytes;
}
