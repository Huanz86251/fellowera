import { test } from 'node:test';
import assert from 'node:assert/strict';
import { srgbProfile } from '../src/pdf/archive/srgb.js';
import { photoTransform } from '../src/shared/image-exif.js';
import { mirroredWebp, profiledWebp } from './image-conversion-fixture.mjs';

function profiled(profile, options) {
  const file = profiledWebp(profile, options);
  return new File([file.buffer], file.name, { type: file.mimeType });
}

test('uses a local WebP profile once alongside EXIF and leaves the original untouched', async () => {
  const input = profiled(srgbProfile());
  const before = Buffer.from(await input.arrayBuffer());
  const result = await photoTransform(input);
  assert.equal(result.orientation, 2);
  const clean = Buffer.from(await result.source.arrayBuffer());
  assert.equal(clean[20], 8);
  assert.equal(clean.readUInt32LE(4), clean.length - 8);
  assert.equal(clean.length, mirroredWebp.buffer.length);
  assert.equal(clean.readUInt16BE(clean.length - 8), 1);
  assert.deepEqual(Buffer.from(await input.arrayBuffer()), before);

  const width = 1024, height = 143;
  let rows = 0;
  result.correct({
    getImageData(x, y, w, h) {
      assert.deepEqual([x, y, w], [0, rows, width]);
      assert.ok(w * h <= 65536);
      const data = new Uint8ClampedArray(w * h * 4);
      data.set([220, 144, 73, 127]);
      data.set([44, 60, 160, 255], data.length - 4);
      return { height: h, data };
    },
    putImageData(image, x, y) {
      assert.deepEqual([x, y], [0, rows]);
      const colors = [...image.data.slice(0, 4), ...image.data.slice(-4)];
      assert.deepEqual([colors[3], colors[7]], [127, 255]);
      [220, 144, 73, 127, 44, 60, 160, 255].forEach((c, i) => assert.ok(Math.abs(colors[i] - c) <= 2));
      rows += image.height;
    },
  }, width, height);
  assert.equal(rows, height);
  assert.throws(() => result.correct({}, width, height), /already applied/);
});

test('leaves incompatible or ambiguous WebP profiles to the native decoder and respects cancellation', async () => {
  const bad = srgbProfile();
  bad.fill(0, 36, 40);
  for (const file of [profiled(bad), profiled(new Uint8Array(13)), profiled(srgbProfile(), { repeat: true }),
    profiled(srgbProfile(), { flags: 0 }), profiled(new Uint8Array(1_048_577))]) {
    const result = await photoTransform(file);
    assert.equal(result.orientation, 2);
    assert.equal(result.correct, undefined);
    assert.equal(result.source.size, file.size);
  }
  await assert.rejects(photoTransform(profiled(srgbProfile()), AbortSignal.abort()), { name: 'AbortError' });
});
