import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PDFDocument, PDFHexString } from 'pdf-lib';
import { optimizePdf } from '../src/pdf/compression.js';
import { measureDetailLoss, sampleDetails } from '../src/pdf/compression-detail.js';
import { jpegError } from '../src/pdf/compression-jpeg.js';

async function fixture(draw, signed = false) {
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const add = (page, width, height, gray = false, pixels, nested = false) => {
    const image = context.register(context.stream(pixels ?? new Uint8Array(width * height * (gray ? 1 : 3)), {
      Type: 'XObject', Subtype: 'Image', ColorSpace: gray ? 'DeviceGray' : 'DeviceRGB',
      Width: width, Height: height, BitsPerComponent: 8,
    }));
    const ref = nested ? context.register(context.stream('/Detail Do', {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: { XObject: { Detail: image } },
    })) : image;
    page?.node.newXObject('Scan', ref);
    return ref;
  };
  draw(pdf, add);
  if (signed) context.register(context.obj({ Type: 'Sig', ByteRange: [0, 1, 4, 10], Contents: PDFHexString.of('00') }));
  return pdf.save({ useObjectStreams: false });
}

function candidate(width, height, length = 50, fields = {}) {
  return { bytes: new Uint8Array(length), width, height, filter: 'jpeg', resized: true, lossy: true, ...fields };
}

test('compares color and both edge directions without counting seams between JPEG sample tiles', () => {
  const original = new Uint8ClampedArray(256 * 256 * 4);
  const decoded = original.slice();
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) decoded[(y * 256 + x) * 4 + 2] = 10;
  assert.deepEqual(jpegError(original, decoded), { color: 102400, edges: 0 });
  decoded[(10 * 256 + 10) * 4 + 2] = 8;
  assert.deepEqual(jpegError(original, decoded), { color: 102364, edges: 16 });
});

test('tries gentler ink contrast before reducing a faint form below its requested resolution', async () => {
  const input = await fixture((pdf, add) => add(pdf.addPage(), 2000, 1200));
  const tries = [];
  const result = await optimizePdf(input, { quality: 78, edge: 1800, targetBytes: 6000 }, undefined,
    (_, { edge, quality, skipInkBoost }) => {
      tries.push([edge, quality]);
      return candidate(edge, 1080, skipInkBoost ? 4500 : 9000, { sharpened: true, inkBoost: !skipInkBoost });
    });
  assert.deepEqual(tries, [[1800, 78], [1800, 78]]);
  assert.ok(result.bytes.length <= 6000);
});

test('measures lighter ink at the same resolution and respects the whole PDF limit', async () => {
  const input = await fixture((pdf, add) => add(pdf.addPage(), 2000, 1200));
  const options = { quality: 78, edge: 1800, targetBytes: 8000 };
  for (const fits of [true, false]) {
    const attempts = [];
    const result = await optimizePdf(input, options,
      step => { if (step.phase === 'read') attempts.push(step.attempt); },
      (_, { edge, quality, skipInkBoost, lightInkBoost }) => {
        assert.equal(edge, 1800);
        assert.equal(quality, 78);
        // A 7999-byte image alone fits, but its PDF does not.
        const size = skipInkBoost ? 5100 : lightInkBoost ? (fits ? 6400 : 7999) : 8200;
        return candidate(edge, 1080, size, {
          sharpened: true, inkBoost: !skipInkBoost, inkRecovery: !skipInkBoost && !lightInkBoost,
        });
      });
    assert.deepEqual(attempts, fits ? [1, 2] : [1, 2, 3]);
    assert.equal(result.status, 'smaller');
    assert.ok(result.bytes.length <= options.targetBytes);
    assert.equal(!!result.stats.inkBoost, fits);
  }
});

test('uses the sharper kernel only on bright pages with fine marks', () => {
  const canvas = createCanvas(1200, 1800);
  const context = canvas.getContext('2d');
  const fill = color => {
    context.fillStyle = color;
    context.fillRect(0, 0, canvas.width, canvas.height);
  };
  const lines = () => {
    context.fillStyle = '#222';
    for (let x = 20; x < canvas.width; x += 23) context.fillRect(x, 0, 1, canvas.height);
  };
  fill('#fafafa');
  assert.equal(sampleDetails(canvas, createCanvas).scan, false);
  lines();
  assert.equal(sampleDetails(canvas, createCanvas).scan, true);
  const ramp = context.createLinearGradient(0, 0, canvas.width, 0);
  ramp.addColorStop(0, '#99765b');
  ramp.addColorStop(1, '#eee3cf');
  fill(ramp);
  lines();
  assert.equal(sampleDetails(canvas, createCanvas).scan, false);
  assert.equal(sampleDetails(canvas, () => { throw new Error('No readback'); }), null);
});

test('keeps the resolution on a near miss and can still fit a tight cap with native scaling', async () => {
  const input = await fixture((pdf, add) => add(pdf.addPage(), 2000, 1200));
  const settings = { edge: 1300, quality: 65 };
  const recode = (_, { edge, quality, nativeScale }) =>
    candidate(edge, Math.round(.6 * edge), nativeScale ? 3000 : quality * 100, { sharpened: !nativeScale, detailLoss: .4 });
  const near = await optimizePdf(input, { ...settings, targetBytes: 6900 }, undefined, recode);
  assert.equal(near.detailRisk.after, 1300);
  assert.equal(near.detailRisk.quality, 59);
  assert.ok(near.bytes.length <= 6900);
  const tight = await optimizePdf(input, { ...settings, targetBytes: 3900 }, undefined, recode);
  assert.equal(tight.detailRisk.after, 600);
  assert.equal(tight.detailRisk.quality, 40);
  assert.equal(tight.stats.sharpened, undefined);
  assert.ok(tight.bytes.length <= 3900);
});

test('focuses the strongest accepted sample through nested form resources, once on its first page', async () => {
  const input = await fixture((pdf, add) => {
    add(pdf.addPage(), 160, 100);
    add(pdf.addPage(), 180, 100);
    const form = add(pdf.addPage(), 200, 100, true, undefined, true);
    pdf.addPage().node.newXObject('Same form', form);
    add(pdf.addPage(), 220, 100);
    add(null, 240, 100);
  });
  const result = await optimizePdf(input, { quality: 78 }, undefined, image => {
    if (image.width === 160) return candidate(160, 100, 512, { resized: false, lossy: false, filter: 'flate' });
    if (image.width === 180) return candidate(144, 80, 512, { detailLoss: .4 });
    if (image.width === 200) return candidate(140, 70, 512, { filter: 'flate', detailLoss: .65 });
    if (image.width === 220) return candidate(44, 20, image.bytes.length - 80, { detailLoss: .95 });
    return candidate(24, 10, 512, { detailLoss: .9 });
  });
  assert.equal(result.stats.compressed, 4);
  assert.equal(result.firstPage, 3);
  assert.deepEqual(result.detailRisk, { page: 3, before: 200, after: 140, quality: null });
});

test('reports only the returned target-size trial, including a gentler refinement', async () => {
  const input = await fixture((pdf, add) => add(pdf.addPage(), 2000, 20));
  const preset = { quality: 91, edge: 2800 };
  const trials = [];
  const recode = (image, { quality, edge }) => {
    trials.push(quality);
    const width = Math.min(image.width, edge);
    return candidate(width, Math.round(width / 100), quality * 100, { resized: width < image.width });
  };
  const fit = await optimizePdf(input, { ...preset, quality: 56, edge: 1100 }, undefined, recode);
  trials.length = 0;
  const result = await optimizePdf(input, { ...preset, targetBytes: fit.bytes.length + 30 }, undefined, recode);
  assert.deepEqual(trials, [91, 65, 48, 56, 60]);
  assert.deepEqual(result.detailRisk, { page: 1, before: 2000, after: 1100, quality: 56 });
  assert.equal(result.bytes.length, fit.bytes.length);

  const miss = await optimizePdf(input, { ...preset, targetBytes: 1 }, undefined, (image, options) => {
    const variant = recode(image, options);
    if (options.quality === 40) variant.bytes = new Uint8Array(8000);
    return variant;
  });
  assert.deepEqual(miss.detailRisk, { page: 1, before: 2000, after: 900, quality: 48 });
  const gentle = await optimizePdf(input, { ...preset, targetBytes: 10_500 }, undefined, recode);
  assert.equal(gentle.status, 'smaller');
  assert.equal('detailRisk' in gentle, false);
});

test('uses conservative fallbacks for severe resampling and JPEG-only loss, without inventing a page', async () => {
  const input = await fixture((pdf, add) => { pdf.addPage(); add(null, 80, 240); });
  const sameSize = await optimizePdf(input, { quality: 45 }, undefined, () => candidate(80, 240, 500, { resized: false }));
  assert.equal(sameSize.firstPage, undefined);
  assert.deepEqual(sameSize.detailRisk, { page: undefined, before: 240, after: 240, quality: 45 });
  const gray = await fixture((pdf, add) => add(pdf.addPage(), 80, 240, true));
  const resized = await optimizePdf(gray, { quality: 91 }, undefined, () => candidate(32, 96, 500, { filter: 'flate' }));
  assert.deepEqual(resized.detailRisk, { page: 1, before: 240, after: 96, quality: null });
});

test('omits detail risk for kept streams, lossless rewrites, signed sources and unchanged copies', async () => {
  const populate = (pdf, add) => add(pdf.addPage(), 64, 32);
  const input = await fixture(populate);
  const lossy = { quality: 40, edge: 600 };
  const reject = () => assert.fail('Unexpected recode');
  assert.deepEqual(await optimizePdf(await fixture(populate, true), lossy, undefined, reject), { status: 'signed' });
  const packed = await optimizePdf(input, { quality: 0 }, undefined, reject);
  assert.equal('detailRisk' in packed, false);
  const kept = await optimizePdf(packed.bytes, lossy, undefined, image => candidate(16, 8, image.bytes.length - 8, { detailLoss: .8 }));
  assert.equal(kept.status, 'same');
  assert.equal('detailRisk' in kept, false);
  const lossless = await optimizePdf(input, lossy, undefined,
    () => candidate(64, 32, 80, { resized: false, lossy: false, filter: 'flate' }));
  assert.equal(lossless.firstPage, 1);
  assert.equal('detailRisk' in lossless, false);
});

test('samples bounded regions and distinguishes faded lines from intact strokes, speckles and broad edges', async () => {
  const marks = (color, draw) => {
    const canvas = createCanvas(1600, 1000);
    const context = canvas.getContext('2d');
    context.fillStyle = '#111';
    context.fillRect(0, 0, 1600, 1000);
    context.fillStyle = color;
    draw(context);
    return canvas;
  };
  const scratch = (w, h) => { assert.ok(w <= 320 && h <= 320); return createCanvas(w, h); };
  const line = ctx => ctx.fillRect(800, 300, 1, 400);
  const before = marks('#eee', line);
  const rules = canvas => {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    for (let y = 0; y < 400; y += 6) ctx.fillRect(0, y, canvas.width, 1);
    return canvas;
  };
  assert.ok(await measureDetailLoss(rules(marks('#eee', line)), rules(marks('#555', line)), null, scratch) > .6);
  assert.ok(await measureDetailLoss(before, marks('#555', line), null, scratch) > .6);
  assert.equal(await measureDetailLoss(before, marks('#ddd', line), null, scratch), 0);
  const speckles = marks('#fff', ctx => {
    ctx.fillRect(0, 0, 500, 1000);
    for (let i = 0; i < 1000; i += 8) ctx.fillRect(800, i, 1, 1);
  });
  assert.equal(await measureDetailLoss(speckles, marks('#111', line), null, scratch), 0);
  assert.equal(await measureDetailLoss(before, before, null, () => { throw new Error('No canvas readback'); }), 0);
});

test('measures actual grayscale resize and same-size JPEG fading without changing the encoded file', async t => {
  const prior = { canvas: globalThis.OffscreenCanvas, bitmap: globalThis.createImageBitmap };
  t.after(() => {
    if (prior.canvas) globalThis.OffscreenCanvas = prior.canvas;
    else delete globalThis.OffscreenCanvas;
    if (prior.bitmap) globalThis.createImageBitmap = prior.bitmap;
    else delete globalThis.createImageBitmap;
  });
  globalThis.OffscreenCanvas = class {
    constructor(w, h) {
      const canvas = createCanvas(w, h);
      canvas.convertToBlob = async ({ type, quality }) => new Blob([canvas.toBuffer(type, Math.round(quality * 100))], { type });
      return canvas;
    }
  };
  let closed = 0;
  globalThis.createImageBitmap = async blob => Object.assign(await loadImage(Buffer.from(await blob.arrayBuffer())), {
    close() { closed++; },
  });
  const scan = await fixture((pdf, add) => add(pdf.addPage(), 512, 320, true,
    Uint8Array.from({ length: 512 * 320 }, (_, i) => i % 512 % 11 === 7 ? 80 : 245)));
  const downsampled = await optimizePdf(scan, { quality: 78, edge: 400 });
  assert.deepEqual(downsampled.detailRisk, { page: 1, before: 512, after: 400, quality: null });
  // Vary the paper slightly, like scanner noise. Perfectly flat artwork
  // can now take the smaller lossless palette path instead of JPEG.
  const diagonal = await fixture((pdf, add) => add(pdf.addPage(), 256, 220, false,
    Uint8Array.from({ length: 256 * 220 * 3 }, (_, i) =>
      (Math.floor(i / 3) % 256 + Math.floor(i / 3 / 256 * .97)) % 10 === 7 ? 195 : 245 + Math.floor(i / 3) % 2)));
  const low = { quality: 65, edge: 0, recodeScans: true };
  const encoded = await optimizePdf(diagonal, low);
  assert.deepEqual(encoded.detailRisk, { page: 1, before: 256, after: 256, quality: 65 });
  const high = await optimizePdf(diagonal, { ...low, quality: 91 });
  assert.equal(high.status, 'smaller');
  assert.equal('detailRisk' in high, false);
  assert.equal(closed, 2);
  globalThis.createImageBitmap = async () => { throw new Error('No JPEG decoder'); };
  const withoutReadback = await optimizePdf(diagonal, low);
  assert.equal('detailRisk' in withoutReadback, false);
  assert.deepEqual(withoutReadback.bytes, encoded.bytes);
});
