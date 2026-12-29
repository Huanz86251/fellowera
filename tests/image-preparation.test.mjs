import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareRasterImage } from '../src/shared/image-preparation.js';
import { imageDeclaredSize } from '../src/shared/image-dimensions.js';

test('oversized art is rejected before handing a single byte to the browser decoder', async t => {
  const url = t.mock.method(URL, 'createObjectURL', () => { throw new Error('Unexpected decode'); });
  const png = Buffer.alloc(24);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  png.write('IHDR', 12);
  png.writeUInt32BE(20000, 16);
  png.writeUInt32BE(20000, 20);
  const jpeg = Buffer.from([255, 216, 255, 192, 0, 17, 8, 78, 32, 78, 32]);
  const bmp = Buffer.alloc(26);
  bmp.write('BM');
  bmp.writeInt32LE(20000, 18);
  bmp.writeInt32LE(-20000, 22);
  const gif = Buffer.from('GIF89aN NN');
  const svg = '<svg width="20000px" height="20000"></svg>';
  const tiff = Buffer.from('49492a000800000002000001040001000000204e00000101040001000000204e0000', 'hex');
  const avif = Buffer.from('0000000c6674797061766966000000306d6574610000000000000024697072700000001c6970636f00000014697370650000000000004e2000004e20', 'hex');
  for (const [ext, bytes] of Object.entries({ png, jpeg, gif, bmp, svg, tiff, avif })) {
    const file = new File([bytes], 'large.' + ext);
    await assert.rejects(prepareRasterImage(file, AbortSignal.timeout(5000)), { code: 'image-size' }, ext);
  }
  assert.equal(url.mock.callCount(), 0);
});

test('a large SVG coordinate system alone does not imply a large bitmap', async () => {
  const file = new Blob(['<svg width="200" viewBox="0 0 90000 45000"/>']);
  assert.deepEqual(await imageDeclaredSize(file, true), { width: 200, height: 100 });
});

test('inline SVG sizes take precedence before raster decoding', async (t) => {
  const create = t.mock.method(URL, 'createObjectURL', () => { throw new Error('Unexpected decode'); });
  const svg = new File(['<svg width="60" height="10" style="width: 20000px !important; WIDTH: 60px; height: 12000pt"></svg>'], 'label.svg');
  await assert.rejects(prepareRasterImage(svg, AbortSignal.timeout(5000)), { code: 'image-size' });
  assert.equal(create.mock.callCount(), 0);
  const icon = new Blob(['<svg width="40000" height="40000" style="width:1in; height: /* icon */ 48px;"></svg>']);
  assert.deepEqual(await imageDeclaredSize(icon, true), { width: 96, height: 48 });
});

test('reports oriented source and output sizes when reducing a sideways WebP', async (t) => {
  // Synthetic 4097 × 300 lossless WebP with EXIF orientation 6. Simulate a decoder that ignores the tag.
  const bytes = Buffer.from('UklGRowAAABXRUJQVlA4WAoAAAAIAAAAABAAKwEAVlA4TEsAAAAvANBKAAfQ//73v/8BAUnS//9kRP8z/vOf//znP//5z3/+85///Oc/' +
    '//nPf/7zn//85z//+c9//vOf//znP//5z3/+85///Of/TwEARVhJRhoAAABNTQAqAAAACAABARIAAwAAAAEABgAAAAAAAA==', 'base64');
  const file = new File([bytes], 'portrait.webp', { type: 'image/webp' });
  const previousImage = globalThis.Image, previousDocument = globalThis.document;
  t.after(() => {
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  const controller = new AbortController();
  let cancel = false;
  globalThis.Image = class {
    naturalWidth = 4097;
    naturalHeight = 300;
    async decode() { if (cancel) controller.abort(); }
  };
  const encoded = [];
  globalThis.document = { createElement: () => ({
    getContext: () => ({ setTransform() {}, drawImage() {} }),
    toBlob(resolve, type) {
      encoded.push([this.width, this.height]);
      resolve(new Blob([], { type }));
    },
  }) };
  const image = await prepareRasterImage(file, controller.signal);
  assert.deepEqual(image.sourceSize, { width: 300, height: 4097 });
  assert.deepEqual([image.width, image.height], [300, 4096]);
  cancel = true;
  await assert.rejects(prepareRasterImage(file, controller.signal), { name: 'AbortError' });
  assert.deepEqual(encoded, [[300, 4096]]);
});
