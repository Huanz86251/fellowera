import { strict as assert } from 'node:assert';
import { crc32, inflateSync } from 'node:zlib';

function readEmbeddedPng(png, channels) {
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert.deepEqual([...png.subarray(24, 29)], [8, channels === 4 ? 6 : 2, 0, 0, 0]);
  const idat = [];
  let ended = false;
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    const name = png.toString('ascii', offset + 4, offset + 8);
    const end = offset + 8 + size;
    assert(end + 4 <= png.length);
    assert.equal(crc32(png.subarray(offset + 4, end)), png.readUInt32BE(end));
    if (name === 'IDAT') idat.push(png.subarray(offset + 8, end));
    offset = end + 4;
    if (name === 'IEND') { ended = true; assert.equal(offset, png.length); break; }
  }
  assert(ended && idat.length > 0);
  const stride = width * channels;
  const rows = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height });
  assert.equal(rows.length, (stride + 1) * height);
  const samples = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row++) {
    const start = row * (stride + 1);
    const filter = rows[start];
    assert(filter === 0 || filter === 2);
    for (let column = 0; column < stride; column++) {
      const prior = filter === 2 && row > 0 ? samples[(row - 1) * stride + column] : 0;
      samples[row * stride + column] = rows[start + 1 + column] + prior;
    }
  }
  return { width, height, samples };
}

export function readEmbeddedRgbaPng(png) {
  const { width, height, samples: rgba } = readEmbeddedPng(png, 4);
  return { width, height, rgba };
}

export function readEmbeddedRgbPng(png) {
  const { width, height, samples: rgb } = readEmbeddedPng(png, 3);
  return { width, height, rgb };
}
