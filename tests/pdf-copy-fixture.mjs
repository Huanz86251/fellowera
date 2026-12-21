import { PDFDocument, rgb } from 'pdf-lib';
import { deflateSync } from 'node:zlib';

// Two 8-bit grayscale strips in separate image directories. No image encoder
// dependency in the fixture, so a decoder cannot round-trip its own mistakes.
export function twoPageTiff({ deflate = false, cycle = false, oversized = false } = {}) {
  const width = 64, height = 48;
  const strips = [80, 210].map(tone => {
    const data = Buffer.alloc(width * height, tone);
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
      [256, oversized ? 65535 : width], [257, height], [258, 8], [259, deflate ? 8 : 1], [262, 1],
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
