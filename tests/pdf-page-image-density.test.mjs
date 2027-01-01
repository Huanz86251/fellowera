import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { withPageImageDensity } from '../src/pdf/page-image-density.js';
import { pngPixelBase64 } from './fixtures/png-pixel.mjs';

const signal = new AbortController().signal;
const pngBytes = Buffer.from(pngPixelBase64, 'base64');

function chunks(bytes) {
  const result = [];
  for (let offset = 8; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + size + 12;
    result.push({ type: bytes.toString('ascii', offset + 4, offset + 8),
      data: bytes.subarray(offset + 8, end - 4), crc: bytes.readUInt32BE(end - 4),
      checked: crc32(bytes.subarray(offset + 4, end - 4)) });
    offset = end;
  }
  return result;
}

test('writes or replaces a CRC-valid PNG pHYs chunk while retaining the compressed image bytes', async () => {
  const original = new Blob([pngBytes], { type: 'image/png' });
  const medium = await withPageImageDensity(original, 150, signal);
  const high = await withPageImageDensity(medium, 300, signal);
  for (const [blob, dpi] of [[medium, 150], [high, 300]]) {
    const current = chunks(Buffer.from(await blob.arrayBuffer()));
    assert.deepEqual(current.map(({ type }) => type), ['IHDR', 'pHYs', 'IDAT', 'IEND']);
    const density = current[1];
    assert.equal(density.data.readUInt32BE(0), Math.round(dpi / 0.0254));
    assert.equal(density.data.readUInt32BE(4), Math.round(dpi / 0.0254));
    assert.equal(density.data[8], 1);
    for (const chunk of current) assert.equal(chunk.crc, chunk.checked, chunk.type);
    assert.deepEqual(current.filter(({ type }) => type !== 'pHYs'), chunks(pngBytes));
  }
});

test('sets JPEG density in inches and retains bytes after the encoder marker', async () => {
  const jpegPrefix = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
  for (const source of [jpegPrefix, Buffer.from([0xff, 0xd8, 0xff, 0xd9])]) {
    const output = await withPageImageDensity(new Blob([source], { type: 'image/jpeg' }), 300, signal);
    const bytes = Buffer.from(await output.arrayBuffer());
    assert.equal(bytes.subarray(6, 11).toString('ascii'), 'JFIF\0');
    assert.equal(bytes[13], 1);
    assert.deepEqual([bytes.readUInt16BE(14), bytes.readUInt16BE(16)], [300, 300]);
    assert.deepEqual(bytes.subarray(18), jpegPrefix.subarray(18));
  }
  await assert.rejects(() => withPageImageDensity(new Blob([jpegPrefix], { type: 'image/jpeg' }), 150, AbortSignal.abort()), { name: 'AbortError' });
});
