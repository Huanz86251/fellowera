import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFString } from 'pdf-lib';
import { optimizePdf } from '../src/pdf/compression.js';
import { hasBoundedDctFrame } from '../src/pdf/embedded-image-dct.js';
import { decodeStrictGroup4 } from '../src/pdf/embedded-image-group4.js';
import { encodeEmbeddedPng } from '../src/pdf/embedded-image-png.js';
import { openEmbeddedImages } from '../src/pdf/embedded-images.js';
import { embeddedImagePdfLimit } from '../src/pdf/engine-limits.js';
import { readEmbeddedRgbPng, readEmbeddedRgbaPng } from './embedded-png-readback.mjs';
import { ascii85 } from './pdf-compression-fixture.mjs';
import { embeddedImageCcittPngFixture, embeddedImageFixture, embeddedImageGrayJpegFixture, embeddedImageOpaqueGrayPngFixture, embeddedImageOpaquePngFixture,
  embeddedImagePackedGrayPngFixture, embeddedImagePngFixture } from './pdf-embedded-images-fixture.mjs';
import { embeddedMaskedJpegFixture } from './pdf-embedded-masked-jpeg-fixture.mjs';

const name = PDFName.of;
const open = (bytes, progress) => openEmbeddedImages({ file: new Blob([bytes]), allowCopy: true }, progress);
const encoding = { status: 'unsupported', reason: 'encoding', images: [] };
const layout = { status: 'unsupported', reason: 'layout', images: [] };

async function withFixtureEdit(change, fixture = embeddedImageFixture()) {
  const { bytes, jpegs } = await fixture;
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = pdf.getPage(0);
  const objects = page.node.Resources().lookup(name('XObject'), PDFDict);
  const [key, ref] = objects.entries()[0];
  const image = pdf.context.lookup(ref, PDFRawStream);
  change({ pdf, page, key: key.asString(), image, ref, jpeg: jpegs?.[0] });
  return pdf.save({ updateFieldAppearances: false });
}

async function withPngEdit(change, options) {
  return withMaskedImageEdit(await embeddedImagePngFixture(options), change);
}

async function withMaskedImageEdit({ bytes }, change) {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = pdf.getPage(0);
  const colorRef = softMaskedImageRef(page);
  const color = pdf.context.lookup(colorRef, PDFRawStream);
  const maskRef = color.dict.get(name('SMask'));
  const mask = pdf.context.lookup(maskRef, PDFRawStream);
  change({ pdf, page, colorRef, color, maskRef, mask });
  return pdf.save({ updateFieldAppearances: false });
}

function softMaskedImageRef(page) {
  const objects = page.node.Resources().lookup(name('XObject'), PDFDict);
  return objects.values().find((ref) => page.node.context.lookup(ref, PDFRawStream).dict.has(name('SMask')));
}

test('extracts byte-exact painted JPEGs on demand and deduplicates a shared object across page scans', async () => {
  const { bytes, jpegs } = await embeddedImageFixture();
  const progress = [];
  const source = await open(bytes, (event) => progress.push(event));
  assert.equal(source.status, 'ready');
  assert.equal(source.pages, 4);
  assert.deepEqual(progress[0], { read: 0, total: bytes.length });
  assert.deepEqual(progress.at(-1), { read: bytes.length, total: bytes.length });

  const first = source.scan(1);
  assert.equal(first.status, 'ready');
  assert.deepEqual(first.images.map(({ width, height }) => [width, height]), [[96, 64], [16, 11]]);
  assert(first.images.every(({ format }) => format === 'jpeg'));
  assert(first.images.every((image) => !Object.hasOwn(image, 'bytes')));
  assert.deepEqual(source.scan(2), { status: 'ready', images: [first.images[0]] });
  assert.deepEqual(source.scan(3), layout);
  assert.deepEqual(source.scan(4), { status: 'empty', images: [] });
  assert.deepEqual(source.scan(0), { status: 'unsupported', reason: 'selection', images: [] });
  assert.deepEqual(source.scan(1.5), { status: 'unsupported', reason: 'selection', images: [] });

  const [one, two] = first.images;
  const firstCopy = source.load(one.id);
  const delivered = structuredClone(firstCopy, { transfer: [firstCopy.bytes.buffer] });
  assert.equal(firstCopy.bytes.byteLength, 0);
  assert.deepEqual(delivered, { status: 'ready', width: 96, height: 64, format: 'jpeg', bytes: jpegs[0] });
  assert.deepEqual(source.load(one.id).bytes, jpegs[0]);
  assert.deepEqual(source.load(two.id).bytes, jpegs[1]);
  assert.deepEqual(source.scan(1), first);

  const unscanned = await open(bytes);
  assert.deepEqual(unscanned.scan(3), layout);
  assert.deepEqual(unscanned.scan(4), { status: 'empty', images: [] });
  assert.deepEqual(unscanned.load(one.id), { status: 'unsupported', reason: 'selection' });
  assert.deepEqual(unscanned.load(two.id), { status: 'unsupported', reason: 'selection' });
});

test('extracts the original JPEG from supported image filter arrays', async (context) => {
  const fixture = await embeddedImageFixture();
  const [jpeg, neighbor] = fixture.jpegs;
  for (const [filters, parameters, supported] of [
    [['DCTDecode'], undefined, true],
    [['DCTDecode'], [null], true],
    [['ASCII85Decode', 'DCTDecode'], undefined, true],
    [['ASCII85Decode', 'DCTDecode'], [null, null], true],
    [['ASCII85Decode', 'DCTDecode'], [null, { ColorTransform: 0 }], false],
    [['ASCII85Decode', 'DCTDecode'], [null], false],
  ]) {
    await context.test(JSON.stringify({ filters, parameters }), async () => {
      const wrapped = filters.length === 2;
      const file = await withFixtureEdit(({ pdf, image, ref }) => {
        const dict = image.dict;
        dict.set(name('Filter'), pdf.context.obj(filters));
        if (parameters) dict.set(name('DecodeParms'), pdf.context.obj(parameters));
        if (wrapped) pdf.context.assign(ref, PDFRawStream.of(dict, Buffer.from(ascii85(jpeg), 'ascii')));
      }, fixture);
      const source = await open(file);
      const first = source.scan(1);
      if (!supported) {
        assert.equal(first.status, 'partial');
        assert.equal(first.reason, 'encoding');
        assert.equal(first.images.length, 1);
        assert.deepEqual(source.load(first.images[0].id).bytes, neighbor);
        return;
      }
      assert.equal(first.status, 'ready');
      assert.equal(first.images.length, 2);
      const result = source.load(first.images[0].id);
      const transferred = structuredClone(result, { transfer: [result.bytes.buffer] });
      assert.deepEqual(transferred, { status: 'ready', width: 96, height: 64, format: 'jpeg', bytes: jpeg });
      assert.deepEqual(source.load(first.images[0].id), transferred);
      assert.deepEqual(source.load(first.images[1].id).bytes, neighbor);
    });
  }
});

test('extracts exact RGB samples when a single Flate filter has array parameters', async () => {
  const fixture = await embeddedImageOpaquePngFixture();
  const { rgb, width, height } = fixture;
  const file = await withFixtureEdit(({ pdf, image }) => {
    image.dict.set(name('Filter'), pdf.context.obj(['FlateDecode']));
    image.dict.set(name('DecodeParms'), pdf.context.obj([image.dict.get(name('DecodeParms'))]));
  }, fixture);
  const source = await open(file);
  const first = source.scan(1);
  assert.equal(first.status, 'ready');
  assert.equal(first.images.length, 1);
  const output = await source.load(first.images[0].id);
  assert.equal(output.status, 'ready');
  assert.equal(output.hasAlpha, false);
  assert.deepEqual(readEmbeddedRgbPng(Buffer.from(output.bytes)), { width, height, rgb: Buffer.from(rgb) });
});

test('resolves indirect Flate parameters for 8-bit PNG images', async () => {
  const fixture = await embeddedImageOpaquePngFixture({ predictor: 13 });
  const { rgb, width, height } = fixture;
  for (const layout of ['dictionary', 'array', 'element', 'both']) {
    const file = await withFixtureEdit(({ pdf: { context }, image }) => {
      const key = name('DecodeParms');
      const parameters = image.dict.get(key);
      const field = layout === 'array' ? parameters : context.register(parameters);
      if (layout === 'dictionary') image.dict.set(key, field);
      else {
        image.dict.set(name('Filter'), context.obj(['FlateDecode']));
        const array = context.obj([field]);
        image.dict.set(key, layout === 'element' ? array : context.register(array));
      }
    }, fixture);
    const source = await open(file);
    const scan = source.scan(1);
    assert.equal(scan.status, 'ready', layout);
    const output = await source.load(scan.images[0].id);
    assert.equal(output.status, 'ready', layout);
    assert.deepEqual(readEmbeddedRgbPng(Buffer.from(output.bytes)), { width, height, rgb: Buffer.from(rgb) }, layout);
  }
});

test('reopens referenced gray components, filter names and numeric fields without guessing a layout', async () => {
  const fixture = await embeddedImageOpaqueGrayPngFixture();
  for (const layout of ['single', 'array']) {
    const file = await withFixtureEdit(({ pdf: { context }, image }) => {
      const ref = context.register(name('FlateDecode'));
      image.dict.set(name('Filter'), layout === 'array' ? context.register(context.obj([ref])) : ref);
      image.dict.set(name('ColorSpace'), context.register(name('DeviceGray')));
      const parameters = image.dict.get(name('DecodeParms'));
      for (const key of parameters.keys()) parameters.set(key, context.register(parameters.get(key)));
      if (layout === 'array') image.dict.set(name('DecodeParms'), context.obj([context.register(parameters)]));
    }, fixture);
    const source = await open(file);
    const scan = source.scan(1);
    assert.equal(scan.status, 'ready', layout);
    const output = await source.load(scan.images[0].id);
    assert.equal(output.status, 'ready');
    assert.deepEqual(readEmbeddedRgbPng(Buffer.from(output.bytes)).rgb, Buffer.from([...fixture.gray].flatMap(v => [v, v, v])));
  }
});

test('does not treat broken Flate parameter references as defaults or widen other layouts', async () => {
  const fixture = await embeddedImageOpaqueGrayPngFixture();
  for (const [label, wrapped, value] of [
    ['dangling', false, context => context.nextRef()],
    ['wrong type', false, context => context.register(context.obj(11))],
    ['dangling predictor', false, context => context.register(context.obj({ Predictor: context.nextRef() }))],
    ['unsupported predictor', false, context => context.register(context.obj({ Predictor: 9, Columns: 17 }))],
    ['unpaired array', false, (context, params) => context.register(context.obj([params]))],
    ['empty array', true, context => context.register(context.obj([]))],
    ['missing item', true, context => context.obj([context.nextRef()])],
    ['dangling inside array', true, context => context.register(context.obj([context.nextRef()]))],
    ['non-dictionary item', true, context => context.register(context.obj([false]))],
    ['extra item', true, (context, params) => context.register(context.obj([params, params]))],
    ['nested array', true, (context, params) => context.obj([context.register(context.obj([params]))])],
  ]) {
    const file = await withFixtureEdit(({ pdf: { context }, image }) => {
      if (wrapped) image.dict.set(name('Filter'), context.obj(['FlateDecode']));
      image.dict.set(name('DecodeParms'), value(context, image.dict.get(name('DecodeParms'))));
    }, fixture);
    assert.deepEqual((await open(file)).scan(1), encoding, label);
  }
  for (const key of ['Filter', 'ColorSpace', 'Predictor', 'Columns', 'BitsPerComponent', 'Colors']) {
    const file = await withFixtureEdit(({ pdf: { context }, image }) => {
      const target = ['Filter', 'ColorSpace'].includes(key) ? image.dict : image.dict.lookup(name('DecodeParms'));
      target.set(name(key), context.nextRef());
    }, fixture);
    assert.deepEqual((await open(file)).scan(1), encoding, key);
  }
  for (const other of [await embeddedImagePackedGrayPngFixture(),
    await embeddedImageGrayJpegFixture({ withPredictorParameters: true })]) {
    const file = await withFixtureEdit(({ pdf: { context }, image }) =>
      image.dict.set(name('DecodeParms'), context.register(image.dict.get(name('DecodeParms')))), other);
    assert.deepEqual((await open(file)).scan(1), encoding);
  }
});

test('resolves default Decode endpoints for 8-bit Flate images', async () => {
  const fixture = await embeddedImageOpaquePngFixture({ predictor: 13 });
  for (const layout of ['array', 'mixed', 'both']) {
    const file = await withFixtureEdit(({ pdf: { context }, image }) => {
      const upper = layout === 'array' ? 1 : context.register(context.obj(1));
      const values = context.obj([0, upper, 0, 1, 0, upper]);
      image.dict.set(name('Decode'), layout === 'mixed' ? values : context.register(values));
    }, fixture);
    const source = await open(file);
    const scan = source.scan(1);
    assert.equal(scan.status, 'ready', layout);
    const output = await source.load(scan.images[0].id);
    assert.equal(output.status, 'ready', layout);
    assert.deepEqual(readEmbeddedRgbPng(Buffer.from(output.bytes)).rgb, Buffer.from(fixture.rgb), layout);
  }
});

test('rejects unresolved, non-numeric and non-default Decode endpoints', async () => {
  const fixture = await embeddedImageOpaqueGrayPngFixture();
  for (const [label, range] of [
    ['dangling array', () => undefined],
    ['dangling endpoint', context => [0, context.nextRef()]],
    ['wrong type', context => [0, context.register(context.obj(true))]],
    ['nested endpoint', context => [0, context.register(context.obj([1]))]],
    ['wrong length', context => [0, context.register(context.obj(1)), 0]],
    ['rescaled', context => [0, context.register(context.obj(0.5))]],
    ['inverted', context => [context.register(context.obj(1)), 0]],
  ]) {
    const file = await withFixtureEdit(({ pdf: { context }, image }) => {
      const values = range(context);
      image.dict.set(name('Decode'), values ? context.register(context.obj(values)) : context.nextRef());
    }, fixture);
    assert.deepEqual((await open(file)).scan(1), encoding, label);
  }
  for (const other of [await embeddedImagePackedGrayPngFixture(), await embeddedImageGrayJpegFixture()]) {
    const file = await withFixtureEdit(({ pdf: { context }, image }) =>
      image.dict.set(name('Decode'), context.obj([0, context.register(context.obj(1))])), other);
    assert.deepEqual((await open(file)).scan(1), encoding);
  }
});

test('exports a grayscale JPEG byte for byte with absent or verified neutral predictor metadata', async () => {
  for (const withPredictorParameters of [false, true]) {
    const fixture = await embeddedImageGrayJpegFixture({ withPredictorParameters });
    const { jpeg, width, height } = fixture;
    const pdfBytes = withPredictorParameters ? await withFixtureEdit(({ pdf, image }) =>
      image.dict.set(name('Decode'), pdf.context.obj([0, 1])), fixture) : fixture.bytes;
    const source = await open(pdfBytes);
    const scan = source.scan(1);
    assert.equal(scan.status, 'ready');
    assert.equal(scan.images.length, 1);
    const [{ id, ...row }] = scan.images;
    assert.deepEqual(row, { width, height, format: 'jpeg' });
    const result = source.load(id);
    assert.deepEqual(result, { status: 'ready', width, height, format: 'jpeg', bytes: jpeg });
    const transferred = structuredClone(result, { transfer: [result.bytes.buffer] });
    assert.equal(result.bytes.byteLength, 0);
    assert.deepEqual(source.load(id), transferred);
  }
});

test('keeps a shared grayscale JPEG excluded where DefaultGray overrides the color space', async () => {
  const { bytes, jpeg, neighborJpeg } = await embeddedImageGrayJpegFixture();
  const source = await open(bytes);
  const mapped = source.scan(2);
  assert.equal(mapped.status, 'partial');
  assert.equal(mapped.reason, 'encoding');
  assert.equal(mapped.images.length, 1);
  assert.deepEqual(source.load(mapped.images[0].id).bytes, neighborJpeg);
  const plain = source.scan(1);
  assert.equal(plain.status, 'ready');
  assert.deepEqual(source.load(plain.images[0].id).bytes, jpeg);
  assert.deepEqual(source.scan(2), mapped);
  assert.deepEqual(source.scan(1), plain);
});

test('rejects grayscale JPEGs with uncertain PDF decoding, masks or a mismatched JPEG frame', async () => {
  const fixture = await embeddedImageGrayJpegFixture({ withPredictorParameters: true });
  const set = (key, value) => ({ pdf, image }) => image.dict.set(name(key), pdf.context.obj(value));
  const parameter = (key, value) => ({ pdf, image }) =>
    image.dict.lookup(name('DecodeParms'), PDFDict).set(name(key), pdf.context.obj(value));
  for (const [label, change] of [
    ['inverted Decode', set('Decode', [1, 0])],
    ['hard mask', set('Mask', [0, 0])],
    ['soft mask', ({ pdf, image }) => {
      const alpha = pdf.context.flateStream(new Uint8Array(fixture.width * fixture.height).fill(128), {
        Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', BitsPerComponent: 8,
        Width: fixture.width, Height: fixture.height,
      });
      image.dict.set(name('SMask'), pdf.context.register(alpha));
    }],
    ['packed gray', set('BitsPerComponent', 1)],
    ['CCITT', set('Filter', 'CCITTFaxDecode')],
    ['ICC color space', set('ColorSpace', ['ICCBased', 'Profile'])],
    ['unsupported filter chain', set('Filter', ['DCTDecode', 'FlateDecode'])],
    ['explicit DCT transform', parameter('ColorTransform', 0)],
    ['unexpected predictor', parameter('Predictor', 2)],
    ['unexpected width', parameter('Columns', 18)],
    ['unexpected color count', parameter('Colors', 3)],
    ['unexpected component size', parameter('BitsPerComponent', 1)],
    ['incomplete redundant metadata', ({ image }) => image.dict.lookup(name('DecodeParms'), PDFDict).delete(name('Predictor'))],
    ['wrong intrinsic width', set('Width', 16)],
    ['three-component JPEG', ({ pdf, image, ref }) => {
      image.dict.set(name('Width'), pdf.context.obj(16));
      image.dict.lookup(name('DecodeParms'), PDFDict).set(name('Columns'), pdf.context.obj(16));
      pdf.context.assign(ref, PDFRawStream.of(image.dict, fixture.neighborJpeg));
    }],
  ]) {
    const source = await open(await withFixtureEdit(change, fixture));
    assert.deepEqual(source.scan(1), encoding, label);
  }
});

test('reconstructs exact straight RGBA from plain Flate and Predictor 12 without changing neighboring JPEGs', async () => {
  for (const predictor of [1, 12]) {
    const { bytes, jpegs, rgba, width, height } = await embeddedImagePngFixture({ predictor });
    const source = await open(bytes);
    const first = source.scan(1);
    assert.equal(first.status, 'ready');
    assert.deepEqual(first.images.map(({ format }) => format), ['jpeg', 'jpeg', 'png']);
    assert(first.images.every((image) => !Object.hasOwn(image, 'bytes')));
    assert.deepEqual(source.scan(2).images, [first.images[0]]);
    assert.deepEqual(source.scan(3), layout);
    assert.deepEqual(source.scan(4), { status: 'empty', images: [] });
    const image = first.images[2];
    assert.deepEqual(image, { id: image.id, width, height, format: 'png', hasAlpha: true });
    const result = await source.load(image.id);
    assert.equal(result.status, 'ready');
    assert.equal(result.format, 'png');
    assert.equal(result.hasAlpha, true);
    const delivered = structuredClone(result, { transfer: [result.bytes.buffer] });
    assert.equal(result.bytes.byteLength, 0);
    assert.deepEqual(readEmbeddedRgbaPng(Buffer.from(delivered.bytes)), { width, height, rgba: Buffer.from(rgba) });
    assert.deepEqual([...rgba.subarray(0, 4)], [180, 14, 230, 0]);
    assert.deepEqual((await source.load(image.id)).bytes, delivered.bytes);
    assert.deepEqual(source.load(first.images[1].id).bytes, jpegs[1]);
  }
});

test('exports plain opaque Flate and mixed Predictor 14 scans as exact RGB PNGs', async () => {
  for (const predictor of [14, 1, 12, 15, 10, 11, 13]) {
    const { bytes, rgb, width, height } = await embeddedImageOpaquePngFixture({ predictor });
    const source = await open(bytes);
    const first = source.scan(1);
    assert.equal(first.status, 'ready');
    assert.equal(first.images.length, 1);
    const [image] = first.images;
    assert.deepEqual(image, { id: image.id, width, height, format: 'png', hasAlpha: false });
    const output = await source.load(image.id);
    assert.equal(output.status, 'ready');
    assert.equal(output.hasAlpha, false);
    assert.deepEqual(readEmbeddedRgbPng(Buffer.from(output.bytes)), { width, height, rgb: Buffer.from(rgb) });
    assert.deepEqual((await source.load(image.id)).bytes, output.bytes);
  }
});

test('exports opaque DeviceGray Flate scans as RGB PNGs with every gray sample intact', async () => {
  for (const predictor of [15, 1, 12, 14, 10, 11, 13]) {
    const fixture = await embeddedImageOpaqueGrayPngFixture({ predictor });
    const { bytes, gray, width, height } = fixture;
    const file = predictor === 12 ? await withFixtureEdit(({ pdf, image }) =>
      image.dict.set(name('Decode'), pdf.context.obj([0, 1])), fixture) : bytes;
    const source = await open(file);
    const scan = source.scan(1);
    assert.equal(scan.status, 'ready', 'Predictor ' + predictor);
    assert.equal(scan.images.length, 1);
    const [image] = scan.images;
    assert.deepEqual(image, { id: image.id, width, height, format: 'png', hasAlpha: false });
    const { bytes: png, ...delivery } = await source.load(image.id);
    assert.deepEqual(delivery, { status: 'ready', format: 'png', width, height, hasAlpha: false });
    const rgb = Buffer.from(Array.from(gray).flatMap((sample) => [sample, sample, sample]));
    assert.deepEqual(readEmbeddedRgbPng(Buffer.from(png)), { width, height, rgb });
  }
});

test('exports packed DeviceGray Flate without adding pixels at the end of each row', async () => {
  for (const predictor of [15, 1]) {
    const fixture = await embeddedImagePackedGrayPngFixture({ predictor });
    const { bytes, gray, width, height } = fixture;
    const file = predictor === 1 ? await withFixtureEdit(({ pdf, image }) =>
      image.dict.set(name('Decode'), pdf.context.obj([0, 1])), fixture) : bytes;
    const source = await open(file);
    const scan = source.scan(1);
    assert.equal(scan.status, 'ready', 'Predictor ' + predictor);
    assert.equal(scan.images.length, 1);
    const [image] = scan.images;
    assert.deepEqual(image, { id: image.id, width, height, format: 'png', hasAlpha: false });
    const { bytes: png, ...delivery } = await source.load(image.id);
    assert.deepEqual(delivery, { status: 'ready', format: 'png', width, height, hasAlpha: false });
    const rgb = Buffer.from(Array.from(gray).flatMap((sample) => [sample, sample, sample]));
    assert.deepEqual(readEmbeddedRgbPng(Buffer.from(png)), { width, height, rgb });
  }
});

const group4Forms = [{ container: 'fax' }, { container: 'pillow' },
  { container: 'fax', stripOnly: true }, { container: 'pillow', stripOnly: true }];

test('exports verified Group 4 strips and TIFF-directory streams as exact opaque PNGs', async () => {
  for (const options of group4Forms) {
    const { bytes, gray, width, height, jpeg } = await embeddedImageCcittPngFixture(options);
    const source = await open(bytes);
    const scan = source.scan(1);
    assert.equal(scan.status, 'ready', JSON.stringify(options));
    const [asset] = scan.images;
    assert.deepEqual(scan.images, [{ id: asset.id, width, height, format: 'png', hasAlpha: false }]);
    const { bytes: png, ...result } = await source.load(asset.id);
    assert.deepEqual(result, { status: 'ready', width, height, format: 'png', hasAlpha: false });
    const rgb = Buffer.from(Array.from(gray).flatMap((sample) => [sample, sample, sample]));
    assert.deepEqual(readEmbeddedRgbPng(Buffer.from(png)), { width, height, rgb });
    assert.deepEqual(source.load(source.scan(2).images[0].id).bytes, jpeg);
  }
});

test('refuses alternate Group 4 filter settings, color overrides, masks and oversized images', async () => {
  const fax = await embeddedImageCcittPngFixture();
  const pillow = await embeddedImageCcittPngFixture({ container: 'pillow' });
  const directStrip = await embeddedImageCcittPngFixture({ stripOnly: true });
  const wrappedStrip = await embeddedImageCcittPngFixture({ container: 'pillow', stripOnly: true });
  const set = (key, value) => ({ pdf, image }) => image.dict.set(name(key), pdf.context.obj(value));
  const parameter = (key, value) => ({ pdf, image }) => {
    const entry = image.dict.get(name('DecodeParms'));
    const parameters = entry instanceof PDFArray ? entry.get(0) : entry;
    parameters.set(name(key), pdf.context.obj(value));
  };
  for (const [label, change, fixture = fax] of [
    ['Group 3', parameter('K', 0)],
    ['mismatched Columns', parameter('Columns', 12)],
    ['mismatched Rows', parameter('Rows', 10), pillow],
    ['unverified polarity', parameter('BlackIs1', false), pillow],
    ['reversed wrapped strip polarity', parameter('BlackIs1', false), wrappedStrip],
    ['reversed direct strip polarity', parameter('BlackIs1', true), directStrip],
    ['extra direct strip parameter', parameter('Rows', directStrip.height), directStrip],
    ['byte-aligned rows', parameter('EncodedByteAlign', true)],
    ['damaged-row tolerance', parameter('DamagedRowsBeforeError', 1)],
    ['optional end marker', parameter('EndOfBlock', false)],
    ['multiple filters', set('Filter', ['ASCII85Decode', 'CCITTFaxDecode'])],
    ['inverted Decode', set('Decode', [1, 0])],
    ['ICC color', set('ColorSpace', ['ICCBased', 'Profile'])],
    ['hard mask', set('Mask', [0, 0])],
    ['soft mask', ({ pdf, image }) => {
      const mask = pdf.context.flateStream(new Uint8Array(fax.width * fax.height).fill(128), {
        Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', BitsPerComponent: 8,
        Width: fax.width, Height: fax.height,
      });
      image.dict.set(name('SMask'), pdf.context.register(mask));
    }],
    ['DefaultGray', ({ pdf, page }) => page.node.Resources().set(name('ColorSpace'), pdf.context.obj({
      DefaultGray: ['CalGray', { WhitePoint: [0.9505, 1, 1.089], Gamma: 2.2 }],
    }))],
    ['pixel ceiling', (entry) => {
      set('Width', 2048)(entry);
      set('Height', 2049)(entry);
      parameter('Columns', 2048)(entry);
    }],
  ]) {
    const source = await open(await withFixtureEdit(change, fixture));
    assert.deepEqual(source.scan(1), encoding, label);
    assert.equal(source.scan(2).images[0].format, 'jpeg');
  }
});

test('does not deliver Group 4 images with incomplete rows, missing EOFB or an invalid TIFF suffix', async () => {
  for (const options of group4Forms) {
    const { container, stripOnly } = options;
    const fixture = await embeddedImageCcittPngFixture(options);
    const { width, height } = fixture;
    const pdf = await PDFDocument.load(fixture.bytes, { updateMetadata: false });
    const [ref] = pdf.getPage(0).node.Resources().lookup(name('XObject'), PDFDict).values();
    const raw = pdf.context.lookup(ref, PDFRawStream).getContents();
    const report = await decodeStrictGroup4(raw, { width, height, blackIs1: container === 'pillow',
      container: stripOnly && container === 'fax' ? 'strip' : container });
    assert.equal(report.completedRows, height);
    assert.equal(report.stride, Math.ceil(width / 8));
    assert.equal(report.endOfBlockBit - report.rowEndBit, 24);
    const variants = [raw.subarray(0, Math.floor(report.rowEndBit / 16)), raw.subarray(0, Math.ceil(report.rowEndBit / 8))];
    if (report.directoryOffset !== null) {
      const wrongTag = Uint8Array.from(raw);
      wrongTag[report.directoryOffset + 3] = 0;
      variants.push(raw.subarray(0, raw.length - 1), raw.subarray(0, report.stripBytes + 1), wrongTag);
    }
    if (stripOnly) variants.push(Buffer.concat([raw, Uint8Array.of(0)]));
    for (const bytes of variants) {
      const source = await open(await withFixtureEdit(({ pdf, image, ref }) =>
        pdf.context.assign(ref, PDFRawStream.of(image.dict, bytes)), fixture));
      const [asset] = source.scan(1).images;
      assert.deepEqual(await source.load(asset.id), { status: 'unsupported', reason: 'encoding' });
    }
  }
});

test('admits only bounded, unmasked DeviceGray Flate with verified packed row parameters', async () => {
  const fixture = await embeddedImagePackedGrayPngFixture();
  const set = (key, value) => ({ pdf, image }) => image.dict.set(name(key), pdf.context.obj(value));
  const parameter = (key, value) => ({ pdf, image }) =>
    image.dict.lookup(name('DecodeParms'), PDFDict).set(name(key), pdf.context.obj(value));
  for (const [label, change, expected = encoding] of [
    ['inverted Decode', set('Decode', [1, 0])],
    ['hard mask', set('Mask', [0, 0])],
    ['soft mask', ({ pdf, image }) => {
      const alpha = pdf.context.flateStream(new Uint8Array(fixture.width * fixture.height).fill(128), {
        Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', BitsPerComponent: 8,
        Width: fixture.width, Height: fixture.height,
      });
      image.dict.set(name('SMask'), pdf.context.register(alpha));
    }],
    ['image stencil', set('ImageMask', true), layout],
    ['CCITT', set('Filter', 'CCITTFaxDecode')],
    ['JBIG2', set('Filter', 'JBIG2Decode')],
    ['DCT', set('Filter', 'DCTDecode')],
    ['ICC color space', set('ColorSpace', ['ICCBased', 'Profile'])],
    ['unsupported filter chain', set('Filter', ['FlateDecode', 'FlateDecode'])],
    ['TIFF predictor', parameter('Predictor', 2)],
    ['wrong column count', parameter('Columns', 2)],
    ['wrong color count', parameter('Colors', 3)],
    ['wrong component size', parameter('BitsPerComponent', 8)],
    ['missing packed component size', ({ image }) =>
      image.dict.lookup(name('DecodeParms'), PDFDict).delete(name('BitsPerComponent'))],
    ['pixel budget exceeded', (input) => {
      set('Width', 2048)(input);
      set('Height', 2049)(input);
      parameter('Columns', 2048)(input);
    }],
    ['default color override', ({ pdf, page }) =>
      page.node.Resources().set(name('ColorSpace'), pdf.context.obj({
        DefaultGray: ['CalGray', { WhitePoint: [0.9505, 1, 1.089], Gamma: 2.2 }],
      }))],
  ]) {
    const source = await open(await withFixtureEdit(change, fixture));
    assert.deepEqual(source.scan(1), expected, label);
  }
});

test('refuses truncated, extended or invalid decoded packed rows before producing a PNG', async () => {
  const fixture = await embeddedImagePackedGrayPngFixture();
  const size = (Math.ceil(fixture.width / 8) + 1) * fixture.height;
  for (const [length, tag] of [[size, 5], [size - 1, 0], [size + 1, 0]]) {
    const source = await open(await withFixtureEdit(({ pdf, image, ref }) => {
      const rows = new Uint8Array(length);
      rows[0] = tag;
      pdf.context.assign(ref, PDFRawStream.of(image.dict, deflateSync(rows)));
    }, fixture));
    const [asset] = source.scan(1).images;
    assert.equal(asset.hasAlpha, false);
    assert.deepEqual(await source.load(asset.id), { status: 'unsupported', reason: 'encoding' });
  }
});

test('keeps opaque Flate extraction within verified geometry, color, decoding and mask limits', async () => {
  const fixture = embeddedImageOpaquePngFixture();
  const control = ({ pdf, image }, width, height) => {
    image.dict.set(name('Width'), pdf.context.obj(width));
    image.dict.set(name('Height'), pdf.context.obj(height));
    image.dict.lookup(name('DecodeParms'), PDFDict).set(name('Columns'), pdf.context.obj(width));
  };
  for (const change of [
    ({ pdf, image }) => image.dict.set(name('Decode'), pdf.context.obj([1, 0, 0, 1, 0, 1])),
    ({ pdf, image }) => image.dict.set(name('Mask'), pdf.context.obj([0, 0, 0, 0, 0, 0])),
    ({ image }) => image.dict.set(name('SMask'), name('None')),
    ({ image }) => image.dict.set(name('ColorSpace'), name('DeviceGray')),
    ({ pdf, image }) => image.dict.set(name('BitsPerComponent'), pdf.context.obj(16)),
    ({ pdf, image }) => image.dict.lookup(name('DecodeParms'), PDFDict).set(name('Columns'), pdf.context.obj(18)),
    ({ pdf, image }) => image.dict.lookup(name('DecodeParms'), PDFDict).set(name('Colors'), pdf.context.obj(1)),
    (input) => control(input, 2048, 2049),
  ]) {
    const source = await open(await withFixtureEdit(change, fixture));
    assert.deepEqual(source.scan(1), encoding);
  }
  const atLimit = await open(await withFixtureEdit((input) => control(input, 2048, 2048), fixture));
  assert.equal(atLimit.scan(1).images[0].width, 2048);
  const defaults = await open(await withFixtureEdit(({ pdf, image }) =>
    image.dict.set(name('Decode'), pdf.context.obj([0, 1, 0, 1, 0, 1])), fixture));
  assert.equal(defaults.scan(1).images[0].hasAlpha, false);
});

test('keeps opaque DeviceGray extraction within the existing encoding and layout limits', async () => {
  const fixture = await embeddedImageOpaqueGrayPngFixture();
  const set = (key, value) => ({ pdf, image }) => image.dict.set(name(key), pdf.context.obj(value));
  const parameter = (key, value) => ({ pdf, image }) =>
    image.dict.lookup(name('DecodeParms'), PDFDict).set(name(key), pdf.context.obj(value));
  for (const [label, change] of [
    ['inverted samples', set('Decode', [1, 0])],
    ['hard mask', set('Mask', [0, 0])],
    ['soft mask', ({ pdf, image }) => {
      const mask = PDFRawStream.of(image.dict.clone(), image.getContents());
      image.dict.set(name('SMask'), pdf.context.register(mask));
    }],
    ['packed gray', set('BitsPerComponent', 1)],
    ['grayscale JPEG', set('Filter', 'DCTDecode')],
    ['CCITT', set('Filter', 'CCITTFaxDecode')],
    ['ICC color space', set('ColorSpace', ['ICCBased', 'Profile'])],
    ['unsupported filter chain', set('Filter', ['FlateDecode', 'FlateDecode'])],
    ['unverified predictor', parameter('Predictor', 2)],
    ['wrong columns', parameter('Columns', 18)],
    ['wrong color count', parameter('Colors', 3)],
    ['unknown parameters', parameter('Other', 1)],
    ['pixel budget exceeded', (input) => {
      set('Width', 2048)(input);
      set('Height', 2049)(input);
      parameter('Columns', 2048)(input);
    }],
    ['default color override', ({ pdf, page }) =>
      page.node.Resources().set(name('ColorSpace'), pdf.context.obj({ DefaultGray: 'DeviceGray' }))],
  ]) {
    const source = await open(await withFixtureEdit(change, fixture));
    assert.deepEqual(source.scan(1), encoding, label);
  }
});

test('refuses sized opaque Flate data when a row tag or decoded byte count is invalid', async () => {
  for (const fixture of [await embeddedImageOpaquePngFixture(), await embeddedImageOpaqueGrayPngFixture()]) {
    const size = ((fixture.gray ? 1 : 3) * fixture.width + 1) * fixture.height;
    for (const [length, filter] of [[size, 5], [size - 1, 0], [size + 1, 0]]) {
      const source = await open(await withFixtureEdit(({ pdf, image, ref }) => {
        const rows = new Uint8Array(length);
        rows[0] = filter;
        pdf.context.assign(ref, PDFRawStream.of(image.dict, deflateSync(rows)));
      }, fixture));
      const [asset] = source.scan(1).images;
      assert.equal(asset.hasAlpha, false);
      assert.deepEqual(await source.load(asset.id), { status: 'unsupported', reason: 'encoding' });
    }
  }
});

test('retains the transparent image after FellowEra compresses its color plane with Predictor 15', async () => {
  const { bytes, rgba, width, height } = await embeddedImagePngFixture();
  const result = await optimizePdf(bytes, { quality: 90, edge: 2400, recodeScans: true });
  assert.equal(result.status, 'smaller');
  const pdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
  const image = pdf.context.lookup(softMaskedImageRef(pdf.getPage(0)), PDFRawStream);
  const parameters = image.dict.lookup(name('DecodeParms'), PDFDict);
  assert.equal(parameters.lookup(name('Predictor'), PDFNumber).asNumber(), 15);

  const source = await open(result.bytes);
  const first = source.scan(1);
  assert.deepEqual(first.images.map(({ format }) => format), ['jpeg', 'jpeg', 'png']);
  const extracted = await source.load(first.images[2].id);
  assert.equal(extracted.format, 'png');
  assert.deepEqual(readEmbeddedRgbaPng(Buffer.from(extracted.bytes)), { width, height, rgba: Buffer.from(rgba) });
});

test('reconstructs baseline JFIF and Adobe RGB JPEGs with exact stored soft-mask samples', async () => {
  const expected = [
    ['jfif', 'd082b05aa8e84a3ea1bddd470e220a48b42095f9c1c6ea6bcd3f792a6a6e4b46'],
    ['adobe-rgb', 'd7dcf05804882203ab79f3082512208267aa659273517c2d7c6467d4d31d3c6b'],
  ];
  for (const [variant, rgbaSha256] of expected) {
    const { bytes, width, height, alpha, opaqueJpegs } = await embeddedMaskedJpegFixture({ variant });
    const source = await open(bytes);
    const first = source.scan(1);
    assert.equal(first.status, 'ready');
    assert.deepEqual(first.images.map(({ format }) => format), ['jpeg', 'png']);
    const [jpeg, png] = first.images;
    assert.deepEqual(source.scan(2), { status: 'ready', images: [png] });
    assert.deepEqual(source.load(jpeg.id).bytes, opaqueJpegs[0]);
    const result = await source.load(png.id);
    assert.equal(result.format, 'png');
    const decoded = readEmbeddedRgbaPng(Buffer.from(result.bytes));
    assert.deepEqual([decoded.width, decoded.height], [width, height]);
    assert.equal(createHash('sha256').update(decoded.rgba).digest('hex'), rgbaSha256);
    assert.deepEqual(decoded.rgba.filter((_, index) => index % 4 === 3), Buffer.from(alpha));
  }
});

test('keeps ambiguous masked JPEG color and geometry outside transparency extraction', async () => {
  const fixture = await embeddedMaskedJpegFixture();
  const changes = [
    ({ color, pdf }) => color.dict.set(name('DecodeParms'), pdf.context.obj({ ColorTransform: 0 })),
    ({ color, pdf }) => color.dict.set(name('Decode'), pdf.context.obj([1, 0, 0, 1, 0, 1])),
    ({ mask, pdf }) => mask.dict.set(name('Matte'), pdf.context.obj([1, 1, 1])),
    ({ mask, pdf }) => mask.dict.set(name('Decode'), pdf.context.obj([1, 0])),
    ({ color, mask, pdf }) => {
      color.dict.set(name('Height'), pdf.context.obj(63));
      mask.dict.set(name('Height'), pdf.context.obj(63));
    },
    ({ color, colorRef, pdf }) => {
      // Removing the optional JFIF marker leaves a decodable unmarked JPEG outside this narrow subset.
      const jpeg = color.getContents();
      const length = jpeg[4] * 256 + jpeg[5];
      const unmarked = Buffer.concat([jpeg.subarray(0, 2), jpeg.subarray(4 + length)]);
      pdf.context.assign(colorRef, PDFRawStream.of(color.dict, unmarked));
    },
  ];
  for (const change of changes) {
    const source = await open(await withMaskedImageEdit(fixture, change));
    const first = source.scan(1);
    assert.equal(first.status, 'partial');
    assert.deepEqual(first.images.map(({ format }) => format), ['jpeg']);
    assert.deepEqual(source.scan(2), encoding);
    assert.deepEqual(source.load(first.images[0].id).bytes, fixture.opaqueJpegs[0]);
  }
});

test('requires a complete interleaved JPEG scan before exporting its PNG', async () => {
  const fixture = await embeddedMaskedJpegFixture();
  for (const rewrite of [
    (jpeg) => Buffer.concat([jpeg.subarray(0, jpeg.length - 200), jpeg.subarray(-2)]),
    (jpeg) => Buffer.concat([jpeg.subarray(0, -2), Buffer.from([0]), jpeg.subarray(-2)]),
  ]) {
    const bytes = await withMaskedImageEdit(fixture, ({ pdf, color, colorRef }) => {
      pdf.context.assign(colorRef, PDFRawStream.of(color.dict, rewrite(color.getContents())));
    });
    const source = await open(bytes);
    const [jpeg, png] = source.scan(1).images;
    assert.equal(png.format, 'png');
    assert.deepEqual(await source.load(png.id), { status: 'unsupported', reason: 'encoding' });
    assert.deepEqual(source.load(jpeg.id).bytes, fixture.opaqueJpegs[0]);
  }
});

test('bounds masked JPEG compressed bytes and straight sample dimensions before inspecting data', () => {
  const tooManyBytes = { length: 16 * 1024 * 1024 + 1, get at() { assert.fail('Read an oversized JPEG'); } };
  assert.equal(hasBoundedDctFrame(tooManyBytes, 96, 64), false);
  const tooManyPixels = { get length() { assert.fail('Read a JPEG outside its decoded dimensions'); } };
  assert.equal(hasBoundedDctFrame(tooManyPixels, 2048, 2049), false);
});

test('requires an ordinary 8-bit soft mask with matching size, default decoding and supported predictor parameters', async () => {
  const alternatives = [
    ({ color }) => color.dict.set(name('SMask'), name('None')),
    ({ color, pdf }) => color.dict.set(name('Decode'), pdf.context.obj([1, 0, 0, 1, 0, 1])),
    ({ color, pdf }) => color.dict.set(name('Mask'), pdf.context.obj([0, 0, 0, 0, 0, 0])),
    ({ color, pdf }) => color.dict.set(name('Filter'), pdf.context.obj(['FlateDecode', 'FlateDecode'])),
    ({ mask }) => mask.dict.set(name('ColorSpace'), name('DeviceRGB')),
    ({ mask, pdf }) => mask.dict.set(name('Width'), pdf.context.obj(30)),
    ({ mask, pdf }) => mask.dict.set(name('Decode'), pdf.context.obj([1, 0])),
    ({ mask, pdf }) => mask.dict.set(name('Matte'), pdf.context.obj([0, 0, 0])),
    ({ mask, pdf }) => mask.dict.set(name('DecodeParms'), pdf.context.obj({ Predictor: 12, Columns: 30 })),
    ({ mask, pdf }) => mask.dict.set(name('DecodeParms'), pdf.context.obj({ Predictor: 9, Columns: 31 })),
    ({ mask, pdf }) => mask.dict.set(name('DecodeParms'), pdf.context.obj({ Predictor: 15, Columns: 31, Colors: 3 })),
    ({ color, mask, pdf }) => {
      for (const plane of [color, mask]) {
        plane.dict.set(name('Width'), pdf.context.obj(2048));
        plane.dict.set(name('Height'), pdf.context.obj(2049));
      }
    },
    ({ page, pdf }) => page.node.Resources().set(name('ColorSpace'), pdf.context.obj({ DefaultGray: 'DeviceGray' })),
  ];
  for (const change of alternatives) {
    const source = await open(await withPngEdit(change));
    const first = source.scan(1);
    assert.equal(first.status, 'partial');
    assert.equal(first.reason, 'encoding');
    assert.deepEqual(first.images.map(({ format }) => format), ['jpeg', 'jpeg']);
    assert.deepEqual(source.scan(2).images, [first.images[0]]);
  }
  const defaults = await open(await withPngEdit(({ color, mask, pdf }) => {
    color.dict.set(name('Decode'), pdf.context.obj([0, 1, 0, 1, 0, 1]));
    mask.dict.set(name('Decode'), pdf.context.obj([0, 1]));
  }, { predictor: 12 }));
  assert.equal(defaults.scan(1).images.at(-1).format, 'png');
});

test('refuses a selected stream with damaged sample counts and keeps the JPEG available', async () => {
  for (const [plane, byteCount] of [['mask', 31 * 19 + 1], ['color', 31 * 19 * 3 - 1]]) {
    const source = await open(await withPngEdit(({ pdf, colorRef, color, maskRef, mask }) => {
      const [ref, stream] = plane === 'color' ? [colorRef, color] : [maskRef, mask];
      pdf.context.assign(ref, PDFRawStream.of(stream.dict, deflateSync(new Uint8Array(byteCount))));
    }));
    const first = source.scan(1);
    assert.equal(first.images.at(-1).format, 'png');
    assert.deepEqual(await source.load(first.images.at(-1).id), { status: 'unsupported', reason: 'encoding' });
    assert.equal(source.load(first.images[0].id).format, 'jpeg');
  }
});

test('refuses an invalid Predictor 15 row even when its decoded length matches', async () => {
  const source = await open(await withPngEdit(({ pdf, maskRef, mask }) => {
    const rows = new Uint8Array(32 * 19);
    rows[0] = 5;
    mask.dict.set(name('DecodeParms'), pdf.context.obj({ Predictor: 15, Columns: 31 }));
    pdf.context.assign(maskRef, PDFRawStream.of(mask.dict, deflateSync(rows)));
  }));
  const first = source.scan(1);
  assert.equal(first.images.at(-1).format, 'png');
  assert.deepEqual(await source.load(first.images.at(-1).id), { status: 'unsupported', reason: 'encoding' });
  assert.equal(source.load(first.images[1].id).format, 'jpeg');
});

test('uses only compatible PNG dimensions and leaves JPEG extraction available without native stream codecs', async () => {
  const noSamples = new Uint8Array();
  for (const [width, height] of [[0, 1], [-1, -1], [1, 0], [1.5, 1], [1, NaN]]) {
    await assert.rejects(encodeEmbeddedPng(noSamples, noSamples, width, height), /Invalid PNG image dimensions/);
  }
  const { bytes, jpegs } = await embeddedImagePngFixture();
  const gray = await embeddedImageGrayJpegFixture();
  for (const name of ['CompressionStream', 'DecompressionStream']) {
    const previous = globalThis[name];
    try {
      globalThis[name] = undefined;
      const source = await open(bytes);
      const first = source.scan(1);
      assert.equal(first.status, 'partial');
      assert.deepEqual(first.images.map(({ format }) => format), ['jpeg', 'jpeg']);
      assert.deepEqual(source.load(first.images[1].id).bytes, jpegs[1]);
      const graySource = await open(gray.bytes);
      assert.deepEqual(graySource.load(graySource.scan(1).images[0].id).bytes, gray.jpeg);
    } finally { globalThis[name] = previous; }
  }
});

test('omits masked and specially encoded images while keeping other confirmed page uses', async () => {
  const alternatives = [
    ({ pdf, image }) => {
      const alpha = pdf.context.flateStream(new Uint8Array(95 * 64).fill(128), {
        Type: 'XObject', Subtype: 'Image', Width: 95, Height: 64, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
      });
      image.dict.set(name('SMask'), pdf.context.register(alpha));
    },
    ({ pdf, image }) => image.dict.set(name('Mask'), pdf.context.obj([0, 128, 0, 128, 0, 128])),
    ({ pdf, image }) => image.dict.set(name('Decode'), pdf.context.obj([1, 0, 0, 1, 0, 1])),
    ({ pdf, image }) => image.dict.set(name('DecodeParms'), pdf.context.obj({ ColorTransform: 0 })),
    ({ pdf, image }) => image.dict.set(name('Filter'), pdf.context.obj(['ASCII85Decode', 'DCTDecode'])),
    ({ image }) => image.dict.set(name('ColorSpace'), name('DeviceCMYK')),
    ({ image }) => image.dict.set(name('F'), PDFString.of('external.jpg')),
  ];
  for (const change of alternatives) {
    const source = await open(await withFixtureEdit(change));
    const first = source.scan(1);
    assert.equal(first.status, 'partial');
    assert.equal(first.reason, 'encoding');
    assert.deepEqual(first.images.map(({ width, height }) => [width, height]), [[16, 11]]);
    assert.deepEqual(source.scan(2), encoding);
  }
  const explicitlyUnmasked = await open(await withFixtureEdit(({ image }) => image.dict.set(name('ImageMask'), PDFBool.False)));
  assert.equal(explicitlyUnmasked.scan(1).images.length, 2);
});

test('requires matching JPEG markers, quantization, scan and intrinsic dimensions before returning assets', async () => {
  const changes = [
    (jpeg) => Uint8Array.from(jpeg, (byte, index) => index === 0 ? 0 : byte),
    (jpeg) => Uint8Array.from(jpeg, (byte, index) => index === jpeg.length - 1 ? 0 : byte),
    (jpeg) => {
      const start = Buffer.from(jpeg).indexOf(Buffer.from([255, 218]));
      assert(start > 0);
      return new Uint8Array([...jpeg.subarray(0, start), 255, 217]);
    },
    (jpeg) => {
      const kept = [jpeg.subarray(0, 2)];
      for (let offset = 2; offset < jpeg.length;) {
        assert.equal(jpeg[offset], 255);
        const marker = jpeg[offset + 1];
        if (marker === 218) return Buffer.concat([...kept, jpeg.subarray(offset)]);
        const length = jpeg[offset + 2] * 256 + jpeg[offset + 3];
        const end = offset + 2 + length;
        if (marker !== 219) kept.push(jpeg.subarray(offset, end));
        offset = end;
      }
      assert.fail('Expected a JPEG scan after the quantization tables');
    },
  ];
  for (const corrupt of changes) {
    const source = await open(await withFixtureEdit(({ pdf, ref, image, jpeg }) => {
      pdf.context.assign(ref, PDFRawStream.of(image.dict, corrupt(jpeg)));
    }));
    assert.deepEqual(source.scan(2), encoding);
    assert.equal(source.scan(1).images.length, 1);
  }
  const wrongWidth = await open(await withFixtureEdit(({ pdf, image }) => image.dict.set(name('Width'), pdf.context.obj(95))));
  assert.deepEqual(wrongWidth.scan(2), encoding);
});

test('reports complex page layout and respects exact token boundaries between content streams', async () => {
  const alternatives = [
    ({ pdf, page, key }) => {
      const stream = pdf.context.flateStream('q 100 0 0 50 20 20 cm ' + key + ' Do Q ' +
        'q 10 0 0 10 40 40 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID rgb EI Q');
      page.node.set(name('Contents'), pdf.context.register(stream));
    },
    ({ pdf, page }) => {
      page.node.Resources().set(name('ColorSpace'), pdf.context.obj({ DefaultRGB: 'DeviceRGB' }));
    },
    ({ pdf, page }) => {
      page.node.addAnnot(pdf.context.register(pdf.context.obj({
        Type: 'Annot', Subtype: 'Redact', Rect: [20, 20, 70, 70],
      })));
    },
  ];
  for (const change of alternatives) {
    const source = await open(await withFixtureEdit(change));
    assert.deepEqual(source.scan(1), layout);
    assert.equal(source.scan(2).status, 'ready');
  }
  const split = (one, two) => withFixtureEdit(({ pdf, page, key }) => {
    const refs = ['q 100 0 0 50 20 20 cm ' + key + ' ' + one, two].map((text) => pdf.context.register(pdf.context.flateStream(text)));
    page.node.set(name('Contents'), pdf.context.obj(refs));
  });
  const realInvocation = await open(await split('D', 'o Q'));
  assert.equal(realInvocation.scan(1).images.length, 1);
  const notAnInvocation = await open(await split('Do', 'Something Q'));
  assert.deepEqual(notAnInvocation.scan(1), { status: 'empty', images: [] });
});

test('refuses unavailable permission before reading and excludes oversized, signed or encrypted input', async () => {
  const bytes = { get size() { assert.fail('Read after failed permission gate'); } };
  assert.deepEqual(await openEmbeddedImages({ file: bytes, allowCopy: false }), { status: 'unsupported', reason: 'permission' });
  const large = { size: embeddedImagePdfLimit + 1, arrayBuffer() { assert.fail('Read past size limit'); } };
  assert.deepEqual(await openEmbeddedImages({ file: large, allowCopy: true }), { status: 'unsupported', reason: 'size' });
  const signed = await readFile(new URL('./fixtures/pdf-certificate-signatures/approved.pdf', import.meta.url));
  const locked = await readFile(new URL('./pdf-password-fixture.pdf', import.meta.url));
  assert.deepEqual(await open(signed), { status: 'unsupported', reason: 'signed' });
  assert.deepEqual(await open(locked), { status: 'unsupported', reason: 'encrypted' });
  assert.deepEqual(await open(new Uint8Array([1, 2, 3])), { status: 'unsupported', reason: 'unreadable' });
});

test('uses one worker source and waits for a stale PNG decode before transferring the current image', { timeout: 3000 }, async (context) => {
  const previousSelf = globalThis.self;
  const NativeDecompressionStream = globalThis.DecompressionStream;
  context.after(() => {
    if (previousSelf === undefined) delete globalThis.self;
    else globalThis.self = previousSelf;
    globalThis.DecompressionStream = NativeDecompressionStream;
  });
  const messages = [];
  globalThis.self = { postMessage(message, transfer) { messages.push(structuredClone(message, { transfer })); } };
  await import('../src/pdf/embedded-images.worker.js');
  const { bytes, jpegs, rgba, width, height } = await embeddedImagePngFixture();
  const ask = async (id, action, payload) => {
    await globalThis.self.onmessage({ data: { id, action, payload } });
    return messages.findLast((message) => message.id === id).value;
  };
  assert.deepEqual(await ask(1, 'open', { file: new Blob([bytes]), allowCopy: true }), { status: 'ready', pages: 4 });
  assert.deepEqual(messages[0], { id: 1, progress: { read: 0, total: bytes.length } });
  const result = await ask(2, 'scan', { page: 1 });
  const reload = { size: 1, arrayBuffer() { assert.fail('Opened a second document in one worker'); } };
  assert.deepEqual(await ask(3, 'open', { file: reload, allowCopy: true }), { status: 'unsupported', reason: 'selection' });
  for (const id of [4, 5]) {
    assert.deepEqual(await ask(id, 'load', { id: result.images[0].id }),
      { status: 'ready', width: 96, height: 64, format: 'jpeg', bytes: jpegs[0] });
  }
  const pngId = result.images[2].id;
  const started = Promise.withResolvers();
  let canceled = false;
  globalThis.DecompressionStream = class HeldDecompression {
    constructor() {
      this.readable = new ReadableStream({ cancel() { canceled = true; } });
      this.writable = new WritableStream();
      started.resolve();
    }
  };
  const stale = ask(6, 'load', { id: pngId });
  await started.promise;
  const latest = await ask(7, 'load', { id: result.images[1].id });
  await stale;
  assert.equal(canceled, true);
  assert.equal(messages.findLast(({ id }) => id === 6).error.name, 'AbortError');
  assert.deepEqual(latest, { status: 'ready', width: 16, height: 11, format: 'jpeg', bytes: jpegs[1] });
  globalThis.DecompressionStream = NativeDecompressionStream;
  const png = await ask(8, 'load', { id: pngId });
  assert.equal(png.format, 'png');
  assert.deepEqual(readEmbeddedRgbaPng(Buffer.from(png.bytes)), { width, height, rgba: Buffer.from(rgba) });
});

test('cancels a pending Group 4 row batch and retries in the same PDF image worker', { timeout: 8000 }, async (context) => {
  const workerUrl = new URL('../src/pdf/embedded-images.worker.js', import.meta.url);
  const bridge = new URL('data:text/javascript,' + encodeURIComponent(`
    import { parentPort, workerData } from 'node:worker_threads';
    globalThis.self = { postMessage: (message, transfer) => parentPort.postMessage(message, transfer) };
    await import(workerData);
    let hold = false;
    let resume;
    globalThis.MessageChannel = class extends MessageChannel {
      constructor() {
        super();
        if (!hold) return;
        const send = this.port2.postMessage.bind(this.port2);
        this.port2.postMessage = (value) => {
          if (!hold) return send(value);
          hold = false;
          resume = () => send(value);
          parentPort.postMessage({ betweenRows: true });
        };
      }
    };
    parentPort.on('message', (data) => {
      if (data.control === 'hold') hold = true;
      else if (data.control === 'resume') resume();
      else self.onmessage({ data });
    });
  `));
  const worker = new Worker(bridge, { workerData: workerUrl.href, execArgv: [] });
  context.after(() => worker.terminate());
  function receive(matches) {
    return new Promise((resolve, reject) => {
      const reply = (message) => {
        if (!matches(message)) return;
        worker.off('message', reply);
        worker.off('error', reject);
        resolve(message);
      };
      worker.on('message', reply);
      worker.once('error', reject);
    });
  }
  let nextId = 0;
  function ask(action, payload) {
    const id = ++nextId;
    const response = receive((message) => message.id === id && !Object.hasOwn(message, 'progress'));
    worker.postMessage({ id, action, payload });
    return response;
  }
  const { bytes, gray, width, height, jpeg } = await embeddedImageCcittPngFixture({ large: true });
  const opening = await ask('open', { file: new Blob([bytes]), allowCopy: true });
  assert.deepEqual(opening.value, { status: 'ready', pages: 2 });
  const first = await ask('scan', { page: 1 });
  const ccitt = first.value.images[0].id;
  const boundary = receive((message) => message.betweenRows);
  worker.postMessage({ control: 'hold' });
  const stale = ask('load', { id: ccitt });
  await boundary;
  const second = await ask('scan', { page: 2 });
  const latest = ask('load', { id: second.value.images[0].id });
  worker.postMessage({ control: 'resume' });
  const canceled = await stale;
  assert.equal(canceled.error.name, 'AbortError');
  assert.equal(canceled.value, undefined);
  assert.deepEqual((await latest).value, { status: 'ready', width: 16, height: 11, format: 'jpeg', bytes: jpeg });
  assert.deepEqual((await ask('open', { file: new Blob([bytes]), allowCopy: true })).value,
    { status: 'unsupported', reason: 'selection' });
  assert.deepEqual((await ask('scan', { page: 1 })).value, first.value);
  const { bytes: png, ...result } = (await ask('load', { id: ccitt })).value;
  assert.deepEqual(result, { status: 'ready', width, height, format: 'png', hasAlpha: false });
  const output = readEmbeddedRgbPng(Buffer.from(png));
  assert.deepEqual([output.width, output.height, output.rgb.length], [width, height, gray.length * 3]);
  assert(output.rgb.every((sample, index) => sample === gray[Math.floor(index / 3)]));
});
