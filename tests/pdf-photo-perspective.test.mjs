import assert from 'node:assert/strict';
import test from 'node:test';
import { fullPhotoCorners, photoProjection, photoQuadIssue, projectPhotoPoint, rectifiedPhotoSize, rectifyPhoto } from '../src/pdf/edit/image-perspective.js';
import { findPaperCorners } from '../src/pdf/edit/paper-corners.js';
import { openPhotoBitmap, photoDeclaredSize } from '../src/pdf/edit/photo-input.js';
import { mirroredWebp, turnedPng, unturnedWebp } from './image-conversion-fixture.mjs';

const close = (a, b, tolerance = 1e-8) => assert.ok(Math.abs(a - b) <= tolerance, a + ' != ' + b);
const quad = [[.17, .08], [.82, .04], [.95, .92], [.06, .97]];

test('projective correction maps all four corners and retains exact full-frame pixels', () => {
  const matrix = photoProjection(quad);
  for (const [index, point] of fullPhotoCorners.entries()) projectPhotoPoint(matrix, ...point).forEach((value, axis) => close(value, quad[index][axis]));
  const midpoint = projectPhotoPoint(matrix, .5, .5);
  assert.ok(midpoint[0] > .45 && midpoint[0] < .6 && midpoint[1] > .35 && midpoint[1] < .6);
  const pixels = Uint8ClampedArray.from({ length: 13 * 17 * 4 }, (_, index) => index % 256);
  const result = rectifyPhoto(pixels, 13, 17, fullPhotoCorners);
  assert.deepEqual([result.width, result.height], [13, 17]);
  assert.deepEqual(result.data, pixels);
  assert.notEqual(result.data, pixels);
  assert.equal(photoQuadIssue(quad), null);
  for (const points of [[[0, 0], [1, 1], [1, 0], [0, 1]], [[0, 0], [0, 0], [1, 1], [0, 1]], [[-.1, 0], [1, 0], [1, 1], [0, 1]], [[NaN, 0], [1, 0], [1, 1], [0, 1]]]) {
    assert.ok(photoQuadIssue(points)); assert.throws(() => photoProjection(points));
  }
});

test('paper proportions retain orientation and output stays inside the pixel and side budgets', () => {
  const portrait = rectifiedPhotoSize(quad, 1680, 2100, 'letter');
  close(portrait.width / portrait.height, 8.5 / 11, .001);
  const landscape = rectifiedPhotoSize(fullPhotoCorners, 2100, 1680, 'a4');
  close(landscape.width / landscape.height, Math.SQRT2, .002);
  for (const pixels of [4, 120_000, 1_200_000, 10_000_000]) {
    const size = rectifiedPhotoSize(quad, 12_000, 9000, 'auto', pixels);
    assert.ok(size.width * size.height <= pixels);
    assert.ok(size.width <= 5200 && size.height <= 5200);
  }
  assert.throws(() => rectifiedPhotoSize(quad, 100, 100, 'unknown'));
  assert.throws(() => rectifiedPhotoSize(quad, 100, 100, 'auto', 10_000_001));
});

test('perspective interpolation uses premultiplied alpha and avoids a dark or blue transparent edge', () => {
  const pixels = new Uint8ClampedArray(4 * 4 * 4);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) pixels.set(x ? [0, 0, 255, 0] : [255, 0, 0, 255], (y * 4 + x) * 4);
  const result = rectifyPhoto(pixels, 4, 4, [[.125, 0], [.75, 0], [.75, 1], [.125, 1]]);
  assert.deepEqual([...result.data.slice(0, 4)], [255, 0, 0, 159]);
  assert.deepEqual([...result.data.slice(4, 8)], [0, 0, 0, 0]);
});

test('paper detection finds a bright quadrilateral with printed holes and declines ambiguous scenes', () => {
  const width = 160, height = 200;
  const corners = [[29, 18], [130, 8], [151, 183], [12, 193]];
  const image = (paper, background, circle = false) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let inside = circle ? ((x - 80) ** 2 + (y - 100) ** 2 < 65 ** 2) : false;
      if (!circle) for (let index = 0, last = 3; index < 4; last = index++) {
        const [a, b] = corners[index], [c, d] = corners[last];
        if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside;
      }
      const ink = inside && x > 45 && x < 100 && y % 25 > 7 && y % 25 < 10;
      const shade = ink ? 35 : inside ? paper : background;
      data.set([shade, shade, shade, 255], (y * width + x) * 4);
    }
    return data;
  };
  const found = findPaperCorners(image(245, 45), width, height).corners;
  assert.ok(found);
  found.forEach((point, index) => point.forEach((value, axis) => close(value * ([width, height][axis] - 1), corners[index][axis], 1.7)));
  assert.equal(findPaperCorners(image(220, 215), width, height).corners, null);
  assert.equal(findPaperCorners(image(245, 45, true), width, height).corners, null);
  const blank = new Uint8ClampedArray(width * height * 4).fill(255);
  assert.equal(findPaperCorners(blank, width, height).corners, null);
  assert.throws(() => findPaperCorners([], 2000, 1000));
});

test('photo intake rejects oversized PNG and JPEG headers before decoding and checks the actual oriented bitmap', async () => {
  const png = new Uint8Array(32); png.set([137, 80, 78, 71, 13, 10, 26, 10]); png.set([73, 72, 68, 82], 12);
  const view = new DataView(png.buffer); view.setUint32(16, 20_000); view.setUint32(20, 20_000);
  let calls = 0, closed = 0;
  const decode = async () => { calls++; return { width: 1000, height: 1280, close() { closed++; } }; };
  await assert.rejects(() => openPhotoBitmap(new Blob([png]), decode), /75 megapixels/);
  const jpeg = new Uint8Array(65_553); jpeg.set([255, 216, 255, 225, 255, 255]);
  jpeg.set([255, 194, 0, 17, 8, 78, 32, 78, 32], 65_539);
  await assert.rejects(() => openPhotoBitmap(new Blob([jpeg]), decode), /75 megapixels/);
  assert.equal(calls, 0);
  view.setUint32(16, 1280); view.setUint32(20, 1000);
  assert.deepEqual(await photoDeclaredSize(new Blob([png])), { width: 1280, height: 1000 });
  await openPhotoBitmap(new Blob([png]), decode);
  assert.equal(calls, 1); assert.equal(closed, 0);
  await assert.rejects(() => openPhotoBitmap(new Blob(['unrecognized format']), async () => ({ width: 20_000, height: 20_000, close() { closed++; } })), /75 megapixels/);
  assert.equal(closed, 1);
});

test('photo intake checks all three WebP size headers before decoding', async () => {
  function header(tag, width, height) {
    const length = tag === 'VP8L' ? 5 : 10;
    const buffer = Buffer.alloc(20 + length + (length % 2));
    buffer.write('RIFF');
    buffer.writeUInt32LE(buffer.length - 8, 4);
    buffer.write('WEBP' + tag, 8);
    buffer.writeUInt32LE(length, 16);
    if (tag === 'VP8X') {
      buffer.writeUIntLE(width - 1, 24, 3);
      buffer.writeUIntLE(height - 1, 27, 3);
    } else if (tag === 'VP8L') {
      buffer[20] = 0x2f;
      buffer.writeUInt32LE((width - 1) | ((height - 1) << 14), 21);
    } else {
      buffer.set([0x9d, 1, 0x2a], 23);
      buffer.writeUInt16LE(width, 26);
      buffer.writeUInt16LE(height, 28);
    }
    return new Blob([buffer], { type: 'image/webp' });
  }
  let decodes = 0;
  const decode = async () => { decodes++; return { width: 640, height: 480 }; };
  for (const tag of ['VP8 ', 'VP8L', 'VP8X']) {
    const small = header(tag, 640, 480);
    const large = header(tag, 10_000, 8_000);
    assert.deepEqual(await photoDeclaredSize(small), { width: 640, height: 480 });
    assert.equal(await photoDeclaredSize(small.slice(0, 22)), null);
    await assert.rejects(() => openPhotoBitmap(large, decode), /75 megapixels/);
    assert.deepEqual(await openPhotoBitmap(small, decode), { width: 640, height: 480 });
  }
  assert.equal(decodes, 3);
});

test('WebP orientation is neutralized before decoding, without changing the original photo', async () => {
  const stop = new Error('Stop before canvas rendering');
  const file = new File([mirroredWebp.buffer], 'mirror.webp', { type: 'image/webp' });
  await assert.rejects(openPhotoBitmap(file, async (input) => {
    assert.deepEqual(Buffer.from(await input.arrayBuffer()), unturnedWebp.buffer);
    throw stop;
  }), stop);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), mirroredWebp.buffer);
  const neutral = new Blob([unturnedWebp.buffer]);
  await openPhotoBitmap(neutral, async (input) => {
    assert.equal(input, neutral);
    return { width: 56, height: 32 };
  });
});

test('WebP orientation handles the little-endian Exif prefix and never edits incomplete metadata', async () => {
  const prefix = mirroredWebp.buffer.subarray(0, mirroredWebp.buffer.indexOf('EXIF') + 4);
  const exif = Buffer.from('45786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  function webp(data) {
    const bytes = Buffer.concat([prefix, Buffer.alloc(4), data]);
    bytes.writeUInt32LE(data.length, prefix.length);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    return new Blob([bytes], { type: 'image/webp' });
  }
  const file = webp(exif);
  const expected = Buffer.from(await file.arrayBuffer());
  expected.writeUInt16LE(1, prefix.length + 4 + 24);
  const stop = new Error('Stop before canvas rendering');
  await assert.rejects(openPhotoBitmap(file, async (input) => {
    assert.deepEqual(Buffer.from(await input.arrayBuffer()), expected);
    throw stop;
  }), stop);
  const truncated = webp(exif.subarray(0, 24));
  await openPhotoBitmap(truncated, async (input) => {
    assert.equal(input, truncated);
    return { width: 56, height: 32 };
  });
});

test('strips only the orientation-bearing PNG chunk before applying a mirror and turn once', async () => {
  const source = turnedPng.buffer;
  const start = source.indexOf('eXIf') - 4;
  const end = start + source.readUInt32BE(start) + 12;
  const chunk = source.subarray(start, end);
  const neutral = Buffer.concat([source.subarray(0, start), source.subarray(end)]);
  // The PNG eXIf chunk may come after the image data. The CRC belongs to the whole chunk.
  const late = Buffer.concat([neutral.subarray(0, -12), chunk, neutral.subarray(-12)]);
  const stop = new Error('Stop before canvas rendering');
  for (const data of [source, late]) {
    const file = new Blob([data]);
    await assert.rejects(openPhotoBitmap(file, async (input) => {
      assert.deepEqual(Buffer.from(await input.arrayBuffer()), neutral);
      throw stop;
    }), stop);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), data);
  }
});
