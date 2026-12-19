import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { optimizePdf } from '../src/pdf/compression.js';
import { compactRaster } from '../src/pdf/compression-palette.js';

function expand({ bytes, palette, bits }, width, height) {
  const samples = new Uint8Array(inflateSync(bytes));
  if (!palette) return samples;
  const stride = Math.ceil(width * bits / 8);
  assert.equal(samples.length, height * stride);
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const byte = samples[y * stride + Math.floor(x * bits / 8)];
      const index = bits === 1 ? (byte >> (7 - x % 8)) & 1 : byte;
      assert.ok(index * 3 < palette.length);
      rgb.set(palette.subarray(index * 3, index * 3 + 3), (y * width + x) * 3);
    }
  }
  return rgb;
}

test('saves an exact RGB palette in the PDF, including a single red mark in a black grid', async () => {
  const width = 577, height = 320;
  const pixels = new Uint8Array(width * height * 3).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x += 31) {
      const at = (y * width + x + (y * 13 + x * 71) % 11) * 3;
      pixels.fill(0, at, at + 3);
    }
  }
  pixels.set([255, 0, 0], pixels.length - 3);
  const pdf = await PDFDocument.create();
  const { context } = pdf;
  const page = pdf.addPage();
  page.node.newXObject('Grid', context.register(context.stream(pixels, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: 8, ColorSpace: 'DeviceRGB',
  })));
  const result = await optimizePdf(await pdf.save(), { edge: 1800, quality: 78 });
  assert.equal(result.status, 'smaller');
  assert.equal(result.detailRisk, undefined);
  const copy = await PDFDocument.load(result.bytes);
  const image = copy.context.enumerateIndirectObjects().map(([, obj]) => obj)
    .find(obj => obj instanceof PDFRawStream && obj.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image'));
  const get = key => image.dict.lookup(PDFName.of(key));
  const [indexed, base, max, colors] = get('ColorSpace').asArray();
  assert.deepEqual([indexed, base, max.asNumber()], [PDFName.of('Indexed'), PDFName.of('DeviceRGB'), 2]);
  assert.equal(get('Filter'), PDFName.of('FlateDecode'));
  assert.equal(get('DecodeParms'), undefined);
  assert.deepEqual(expand({ bytes: image.getContents(), bits: get('BitsPerComponent').asNumber(),
    palette: colors.asBytes() }, width, height), pixels);
});

test('two exact ink colors use high bits first and pad every odd-width row independently', async () => {
  const inks = [[255, 255, 255], [13, 22, 51]];
  const rows = ['010101011', '100000000', '111111111'];
  const pixels = Uint8Array.from([...rows.join('')].flatMap(value => inks[value]));
  const result = await compactRaster(pixels, 9, 3, 3);
  assert.equal(result.bits, 1);
  assert.deepEqual([...inflateSync(result.bytes)], [85, 128, 128, 0, 255, 128]);
  assert.deepEqual(expand(result, 9, 3), pixels);
});

test('an all-white RGB page keeps white as palette entry zero and leaves its input intact', async () => {
  const pixels = new Uint8Array(129 * 67 * 3).fill(255);
  const result = await compactRaster(pixels, 129, 67, 3);
  assert.equal(result.bits, 1);
  assert.deepEqual([...result.palette], [255, 255, 255]);
  assert.ok(pixels.every(value => value === 255));
  assert.deepEqual(expand(result, 129, 67), pixels);
});

test('the last of 256 colors fits, while a 257th distinct color falls back to exact RGB Flate', async () => {
  const pixels = Uint8Array.from({ length: 256 * 3 }, (_, i) => Math.floor(i / 3));
  const indexed = await compactRaster(pixels, 256, 1, 3);
  assert.equal(indexed.bits, 8);
  assert.deepEqual(indexed.palette, pixels);
  assert.deepEqual(expand(indexed, 256, 1), pixels);
  const marked = Uint8Array.of(...pixels, 255, 0, 0);
  const raw = await compactRaster(marked, 257, 1, 3);
  assert.equal(raw.palette, undefined);
  assert.equal(raw.bits, undefined);
  assert.deepEqual(expand(raw, 257, 1), marked);
});

test('a single red pixel in a light scan is retained even outside the sampled area', async () => {
  const pixels = new Uint8Array(255 * 127 * 3).fill(245);
  pixels.fill(10, 0, 255 * 3);
  pixels.set([255, 0, 0], pixels.length - 3);
  const result = await compactRaster(pixels, 255, 127, 3);
  assert.equal(result.bits, 8);
  assert.equal(result.palette.length, 9);
  assert.deepEqual(expand(result, 255, 127), pixels);
});

test('gray samples remain unindexed and malformed or noisy input skips the candidate', async () => {
  const gray = new Uint8Array(100 * 100).fill(221);
  gray.fill(0, 3, 85);
  const result = await compactRaster(gray, 100, 100, 1);
  assert.equal(result.palette, undefined);
  assert.deepEqual(expand(result, 100, 100), gray);
  assert.equal(await compactRaster(gray, 100, 100, 3), null);
  assert.equal(await compactRaster(gray, 100, 100, 2), null);
  assert.equal(await compactRaster(gray, 0, 100, 1), null);
  const noise = Uint8Array.from({ length: 101 * 120 * 3 }, (_, i) => i * 31);
  assert.equal(await compactRaster(noise, 101, 120, 3), null);
});
