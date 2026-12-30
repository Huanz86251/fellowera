import UTIF from 'utif2';
import { isRgbProfile, validRgbProfileSize } from '../shared/rgb-color.js';
import { jpegGeometry } from './jpeg-geometry.js';

// Only read the TIFF fields used for raster decoding. Do not follow camera
// metadata, embedded thumbnails or recursive sub-IFDs. Limits apply before
// the decoder allocates pixels, and one page is converted at a time.
const imageTags = new Set([254, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 292, 317, 320, 322, 338, 339, 347]);
const sizes = { 1: 1, 3: 2, 4: 4, 7: 1 };
const reject = () => { throw new Error('Unsupported or incomplete TIFF page.'); };

function checkFrame(frame, length) {
  const width = frame.t256?.[0], height = frame.t257?.[0];
  const depth = frame.t258?.[0] ?? 1;
  const samples = frame.t277?.[0] ?? frame.t258?.length ?? 1;
  const color = frame.t262?.[0] ?? 0;
  const compression = frame.t259?.[0] ?? 1;
  const rows = frame.t278?.[0] ?? height;
  if (!width || !height || width > 16384 || height > 16384 || width * height > 24_000_000 ||
      !rows || frame.t322 || ![1, 2].includes(frame.t266?.[0] ?? 1) || ![1, 2, 3, 4, 5, 7, 8, 32946, 32773].includes(compression) ||
      (frame.t284?.[0] ?? 1) !== 1 || frame.t339?.some(n => n !== 1) ||
      ![1, 2].includes(frame.t317?.[0] ?? 1) || ![1, 4, 8, 16].includes(depth) || frame.t258?.some(n => n !== depth) ||
      (frame.t258?.length ?? 1) !== samples || ![0, 1, 2, 3, 5, 6].includes(color) ||
      (color <= 1 && samples !== 1) || (color === 2 && (![3, 4].includes(samples) || depth < 8)) ||
      (color === 3 && (samples !== 1 || ![1, 4, 8].includes(depth) || frame.t320?.length !== 3 * 2 ** depth)) ||
      (color === 5 && (depth !== 8 || samples !== 4)) ||
      (color === 6 && (compression !== 7 || depth !== 8 || samples !== 3)) ||
      ([2, 3, 4].includes(compression) && (depth !== 1 || color > 1))) reject();
  const strips = Math.ceil(height / rows);
  if (frame.t273?.length !== strips || frame.t279?.length !== strips) reject();
  const rowBytes = Math.ceil(width * samples * depth / 8);
  for (let i = 0; i < strips; i++) {
    const bytes = frame.t279[i];
    if (!bytes || frame.t273[i] + bytes > length ||
        compression === 1 && bytes !== Math.min(rows, height - i * rows) * rowBytes) reject();
  }
  frame.t262 ??= [0];
  frame.t278 ??= [rows];
  return { frame, width, height, rowBytes, compression };
}

export function tiffPages(buffer, limit) {
  const view = new DataView(buffer);
  const order = view.getUint16(0);
  const little = order === 0x4949;
  const short = index => view.getUint16(index, little);
  const long = index => view.getUint32(index, little);
  if ((!little && order !== 0x4d4d) || short(2) !== 42) reject();
  const pages = [];
  const seen = new Set();
  let budget = 1_000_000;
  for (let offset = long(4); offset;) {
    if (seen.has(offset) || seen.size >= 256) reject();
    seen.add(offset);
    const count = short(offset);
    if (!count || count > 1024) reject();
    const frame = {};
    let profile;
    for (let n = 0; n < count; n++) {
      const entry = offset + 2 + n * 12;
      const id = short(entry);
      if (id === 34675) {
        // An ICC profile is optional UNDEFINED data in the current directory.
        // Ignore ambiguous or invalid metadata without rejecting the scan.
        const length = long(entry + 4), start = long(entry + 8);
        profile = profile === undefined && short(entry + 2) === 7 && validRgbProfileSize(length) && start + length <= buffer.byteLength
          ? new Uint8Array(buffer, start, length) : null;
        continue;
      }
      if (!imageTags.has(id)) continue;
      const key = 't' + id;
      const size = sizes[short(entry + 2)];
      const items = long(entry + 4);
      if (!size || !items || frame[key] || items > 131072 || (budget -= items) < 0) reject();
      const start = items * size > 4 ? long(entry + 8) : entry + 8;
      if (start + size * items > buffer.byteLength) reject();
      frame[key] = size === 1 ? new Uint8Array(buffer, start, items)
        : Array.from({ length: items }, (_, i) => (size === 2 ? short : long)(start + i * size));
    }
    if (!(frame.t254?.[0] & 1)) {
      if (pages.length >= limit) throw new Error('Too many TIFF pages.');
      const page = checkFrame(frame, buffer.byteLength);
      if (frame.t262[0] === 2 && profile && isRgbProfile(profile)) page.profile = profile;
      pages.push(page);
    }
    offset = long(offset + 2 + count * 12);
  }
  if (!pages.length) reject();
  return pages;
}

async function inflateStrips(buffer, { frame, height, rowBytes }) {
  const bytes = new Uint8Array(2 + height * rowBytes);
  bytes.set(new Uint8Array(buffer, 0, 2));
  const rows = frame.t278[0];
  for (let i = 0; i < frame.t273.length; i++) {
    const input = new Uint8Array(buffer, frame.t273[i], frame.t279[i]);
    const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream('deflate'));
    let offset = 2 + i * rows * rowBytes;
    const end = offset + Math.min(rows, height - i * rows) * rowBytes;
    for await (const chunk of stream) {
      if (offset + chunk.length > end) reject();
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (offset !== end) reject();
  }
  Object.assign(frame, { t259: [1], t273: [2], t279: [bytes.length - 2], t278: [height] });
  return bytes.buffer;
}

// FillOrder applies to the encoded strip bytes, including compression codes.
// UTIF already handles it inside the three fax decoders. Keep the input intact
// because other pages may reference the same strip and imports can be retried.
function orderedStrips(buffer, frame, compression) {
  if (frame.t266?.[0] !== 2 || [2, 3, 4].includes(compression)) return buffer;
  const source = new Uint8Array(buffer);
  // libtiff writes JPEG strips in native byte order even with FillOrder=2.
  // Keep the existing reversal path for streams with a reversed SOI marker.
  const first = frame.t273[0];
  if (compression === 7 && source[first] === 0xff && source[first + 1] === 0xd8) return buffer;
  const bytes = source.slice();
  let remaining = source.length;
  for (let i = 0; i < frame.t273.length; i++) {
    const start = frame.t273[i], count = frame.t279[i];
    if ((remaining -= count) < 0) reject();
    for (let j = start; j < start + count; j++) {
      let n = source[j];
      n = ((n & 0x55) << 1) | ((n & 0xaa) >> 1);
      n = ((n & 0x33) << 2) | ((n & 0xcc) >> 2);
      bytes[j] = (n << 4) | (n >> 4);
    }
  }
  frame.t266 = [1];
  return bytes.buffer;
}

// Abbreviated JPEG strips store their quantization and Huffman tables in
// tag 347. Drop only the outer EOI/SOI pair when joining the two streams.
function jpegStrip(strip, tables) {
  if (!tables?.length) return strip;
  if (tables[0] !== 255 || tables[1] !== 216 || tables.at(-2) !== 255 || tables.at(-1) !== 217 ||
      strip[0] !== 255 || strip[1] !== 216) reject();
  const bytes = new Uint8Array(tables.length + strip.length - 4);
  bytes.set(tables.subarray(0, -2));
  bytes.set(strip.subarray(2), tables.length - 2);
  return bytes;
}

// UTIF's TIFF wrapper expands JPEG to RGB before writing into a strip
// allocated for the original sample count. Keep grayscale and inks in their
// native channels until the page is assembled, including a short final strip.
function decodeJpegStrips(source, frame, { width, height, rowBytes }) {
  const channels = frame.t277?.[0] ?? 1;
  const rows = frame.t278[0];
  if (frame.t258?.[0] !== 8 || ![1, 3, 4].includes(channels) || rowBytes !== width * channels) reject();
  const data = new Uint8Array(rowBytes * height);
  for (let i = 0; i < frame.t273.length; i++) {
    const strip = new Uint8Array(source, frame.t273[i], frame.t279[i]);
    const bytes = jpegStrip(strip, frame.t347);
    const lines = Math.min(rows, height - i * rows);
    if (!jpegGeometry(bytes, channels, width, lines, true)) reject();
    const decoder = new UTIF.JpegDecoder();
    decoder.parse(bytes);
    if (decoder.width !== width || decoder.height !== lines) reject();
    // The decoder's PDF option leaves non-inverted TIFF CMYK samples alone.
    const pixels = decoder.getData({ width, height: lines, forceRGB: false, isSourcePDF: true });
    if (pixels.length !== rowBytes * lines) reject();
    data.set(pixels, i * rows * rowBytes);
  }
  if (frame.t262[0] === 6) frame.t262 = [2]; // The decoder already converted YCbCr.
  Object.assign(frame, { data, width, height });
}

// UTIF's separated-color branch looks up window.UDOC, which does not exist
// in a worker. Use the standard device CMYK approximation for unprofiled ink.
function inkPixels(data) {
  const pixels = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const light = (255 - data[i + 3]) / 255;
    for (let c = i; c < i + 3; c++) pixels[c] = (255 - data[c]) * light;
    pixels[i + 3] = 255;
  }
  return pixels;
}

// ImageData expects straight color. Recover it at the original precision so
// a faint 16-bit mark does not become black when its channels are reduced.
function rgbExtras(frame) {
  const step = frame.t258[0] / 8;
  const samples = new DataView(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength);
  const read = offset => step === 2 ? samples.getUint16(offset, true) : samples.getUint8(offset);
  const pixels = new Uint8ClampedArray(samples.byteLength / step);
  const associated = frame.t338[0] === 1;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = read((i + 3) * step);
    for (let c = i; c < i + 3; c++) {
      const channel = read(c * step);
      pixels[c] = associated ? (alpha ? 255 * channel / alpha : 0) : channel >> (8 * (step - 1));
    }
    pixels[i + 3] = associated ? alpha >> (8 * (step - 1)) : 255;
  }
  return pixels;
}

export async function tiffPixels(buffer, page) {
  // Inflating strips changes their offsets. Keep that temporary directory
  // separate so a retry can still read the original compressed bytes.
  const frame = { ...page.frame };
  const ordered = orderedStrips(buffer, frame, page.compression);
  const source = [8, 32946].includes(page.compression) ? await inflateStrips(ordered, { ...page, frame }) : ordered;
  if (page.compression === 7) decodeJpegStrips(source, frame, page);
  else UTIF.decodeImage(source, frame, [frame]);
  if (!frame.data?.length) reject();
  // UTIF2 only implements 4-bit grayscale expansion for WhiteIsZero. Convert
  // BlackIsZero on the decoded pixel buffer, retaining row padding.
  if (frame.t258?.[0] === 4 && frame.t262[0] === 1) {
    for (let i = 0; i < frame.data.length; i++) frame.data[i] ^= 0xff;
    frame.t262 = [0];
  }
  if (frame.t262[0] === 5) return inkPixels(frame.data);
  if (frame.t262[0] === 2 && frame.t258?.length === 4 && [0, 1].includes(frame.t338?.[0])) {
    return rgbExtras(frame);
  }
  return new Uint8ClampedArray(UTIF.toRGBA8(frame).buffer);
}
