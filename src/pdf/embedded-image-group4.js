// Group 4 row rules and tables adapted from golang.org/x/image/ccitt v0.28.0.
// Copyright 2019 The Go Authors for the adapted row rules. BSD-3-Clause. See /licenses/ccitt-group4.txt.
import { fitsCanvas } from './compression-images.js';
import { blackCodes, modeCodes, whiteCodes } from './embedded-image-group4-codebooks.js';
import { embeddedPngPlaneByteLimit } from './embedded-image-png.js';
import { embeddedImagePdfLimit } from './engine-limits.js';

const verticalDelta = [0, 1, 2, 3, -1, -2, -3];
const pixelsPerDecodeTurn = 65_536;
const formatError = (detail) => new RangeError(detail);

class BitReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.position = 0;
  }
  next() {
    const position = this.position;
    if (position >= this.bytes.length * 8) throw formatError('Incomplete Group 4 code.');
    this.position++;
    return (this.bytes[position >>> 3] >>> (7 - (position & 7))) & 1;
  }
  take(count) {
    let value = 0;
    for (let n = 0; n < count; n++) value = value * 2 + this.next();
    return value;
  }
  symbol(table) {
    let state = 1;
    do {
      state = table[state * 2 + this.next()];
      if (state < 0) return ~state;
    } while (state > 0);
    throw formatError('Invalid Group 4 code.');
  }
}

function readRun(reader, color, remaining) {
  let run = 0;
  let symbol;
  do {
    symbol = reader.symbol(color === 255 ? whiteCodes : blackCodes);
    run += symbol;
    if (run > remaining) throw formatError('Group 4 run exceeds the row width.');
  } while (symbol > 63);
  return run;
}

function nextReferenceChange(previous, start, color, atStart, pass) {
  let position = start;
  const opposite = color ^ 255;
  if (!atStart) {
    while (previous[position] === opposite) position++;
  }
  while (previous[position] === color) position++;
  if (pass) {
    while (previous[position] === opposite) position++;
  }
  return position;
}

function decodeRow(reader, previous, current) {
  let position = 0;
  let color = 255;
  for (let atStart = true; position < current.length; atStart = false) {
    const mode = reader.symbol(modeCodes);
    if (mode === 1) {
      const first = readRun(reader, color, current.length - position);
      if (!first && !atStart) throw formatError('Zero Group 4 run inside the row.');
      const middle = position + first;
      const second = readRun(reader, color ^ 255, current.length - middle);
      if (!second && middle !== current.length) throw formatError('Zero Group 4 run inside the row.');
      current.fill(color, position, middle);
      position = middle + second;
      current.fill(color ^ 255, middle, position);
      continue;
    }
    if (mode > 8) throw formatError('Unsupported Group 4 extension.');
    const pass = mode === 0;
    const reference = nextReferenceChange(previous, position, color, atStart, pass);
    const next = pass ? reference : reference + verticalDelta[mode - 2];
    if (next < position || next > current.length || (next === position && (!atStart || pass))) {
      throw formatError('Invalid Group 4 transition.');
    }
    current.fill(color, position, next);
    position = next;
    if (!pass) color ^= 255;
  }
}

function verifyPillowDirectory(bytes, stripBytes, width, height) {
  const directory = stripBytes + (stripBytes & 1);
  if (directory !== stripBytes && bytes[stripBytes] !== 0) throw formatError('Nonzero TIFF strip padding.');
  const count = 11;
  const directoryEnd = directory + 2 + count * 12 + 4;
  if (bytes.length !== directoryEnd + 16) throw formatError('Unexpected TIFF directory length.');
  const read = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (read.getUint16(directory, true) !== count || read.getUint32(directoryEnd - 4, true) !== 0) {
    throw formatError('Unsupported TIFF directory structure.');
  }
  // TIFF offsets in the following directory retain the eight bytes stripped by Pillow's PDF producer.
  const fields = [
    [256, 3, width], [257, 3, height], [258, 3, 1], [259, 3, 4], [262, 3, 1],
    [273, 4, 8], [278, 3, height], [279, 4, stripBytes],
    [282, 5, directoryEnd + 8], [283, 5, directoryEnd + 16], [284, 3, 1],
  ];
  for (const [index, [tag, type, value]] of fields.entries()) {
    const at = directory + 2 + 12 * index;
    if (read.getUint16(at, true) !== tag || read.getUint16(at + 2, true) !== type ||
        read.getUint32(at + 4, true) !== 1 || read.getUint32(at + 8, true) !== value) {
      throw formatError('Unexpected TIFF directory entry.');
    }
  }
  for (const offset of [directoryEnd, directoryEnd + 8]) {
    if (!read.getUint32(offset, true) || !read.getUint32(offset + 4, true)) throw formatError('Invalid TIFF resolution.');
  }
  return directory;
}

export async function decodeStrictGroup4(bytes, { width, height, blackIs1, container }, signal) {
  signal?.throwIfAborted();
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > embeddedImagePdfLimit ||
      !fitsCanvas(width, height) || width * height * 4 > embeddedPngPlaneByteLimit || typeof blackIs1 !== 'boolean' ||
      (container !== 'fax' && container !== 'pillow' && container !== 'strip')) throw formatError('Unsupported Group 4 parameters.');

  const reader = new BitReader(bytes);
  const stride = Math.ceil(width / 8);
  const packed = new Uint8Array(stride * height);
  let previous = new Uint8Array(width).fill(255);
  let current = new Uint8Array(width);
  let completedRows = 0;
  const rowsPerTurn = Math.floor(pixelsPerDecodeTurn / width);
  const channel = signal && height > rowsPerTurn ? new MessageChannel() : null;
  try {
    while (completedRows < height) {
      decodeRow(reader, previous, current);
      const offset = completedRows * stride;
      for (let column = 0; column < width; column++) {
        if ((current[column] === 255) !== blackIs1) packed[offset + (column >>> 3)] |= 128 >>> (column & 7);
      }
      completedRows++;
      const last = previous;
      previous = current;
      current = last;
      if (channel && completedRows < height && completedRows % rowsPerTurn === 0) {
        // Let the worker receive new selection messages between complete rows.
        await new Promise((resume) => {
          channel.port1.onmessage = channel.port1.onmessageerror = resume;
          channel.port2.postMessage(null);
        });
        signal.throwIfAborted();
      }
    }
  } finally {
    channel?.port1.close();
    channel?.port2.close();
  }

  const rowEndBit = reader.position;
  if (reader.take(12) !== 1 || reader.take(12) !== 1) throw formatError('Missing Group 4 end of block.');
  const endOfBlockBit = reader.position;
  const stripBytes = Math.ceil(endOfBlockBit / 8);
  if (reader.take(stripBytes * 8 - endOfBlockBit) !== 0) throw formatError('Nonzero Group 4 padding.');
  let directoryOffset = null;
  if (bytes.length !== stripBytes) {
    if (container === 'pillow') {
      // img2pdf stops at the exact strip boundary. Pillow includes its little-endian TIFF directory.
      directoryOffset = verifyPillowDirectory(bytes, stripBytes, width, height);
    } else if (container !== 'fax' || bytes.length !== stripBytes + 1 || bytes[stripBytes] !== 0) {
      // Only the previously verified Tesseract form can add one full zero byte to a complete stream.
      throw formatError('Unexpected data after the Group 4 end marker.');
    }
  }
  return { completedRows, stride, rowEndBit, endOfBlockBit, stripBytes, directoryOffset, packed };
}
