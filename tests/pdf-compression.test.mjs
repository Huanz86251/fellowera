import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { PDFDocument, PDFHexString, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { inflateBounded, pdfJpegSource, readRaster, recodeImage } from '../src/pdf/compression-images.js';
import { optimizePdf } from '../src/pdf/compression.js';
import { compressionLimitFromLocation, compressionTarget } from '../src/pdf/compression-target.js';
import { pdfBatchEntries, writePdfBatchZip } from '../src/pdf/compression-archive.js';
import { checkStoredHeaders } from './stored-zip.mjs';
import { ascii85, transparencyGroupCompressionPdf } from './pdf-compression-fixture.mjs';
import { editablePdf } from './pdf-fixture.mjs';

// 9×7 RGB gradient encoded as JPEG.
const tinyJpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7' +
  'Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7' +
  'Ozs7Ozs7Ozv/wAARCAAHAAkDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUF' +
  'BAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVW' +
  'V1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi' +
  '4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAEC' +
  'AxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVm' +
  'Z2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq' +
  '8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDUt5OlXPMooreUVcWGS5D/2Q==',
  'base64');

test('omits JPEG APP1 from temporary PDF decodes without changing original DCT bytes, colour markers or scan data', async () => {
  const exif = Buffer.from('ffe100224578696600004d4d002a00000008000101120003000000010003000000000000', 'hex');
  // The APP2 payload contains marker-like bytes. Its declared length must win.
  const icc = Buffer.from('ffe2000800ffe10000ff', 'hex');
  const source = Buffer.concat([tinyJpeg.subarray(0, 2), exif, icc, exif, tinyJpeg.subarray(2)]);
  const expected = Buffer.concat([tinyJpeg.subarray(0, 2), icc, tinyJpeg.subarray(2)]);
  const original = Buffer.from(source);
  const blob = pdfJpegSource(source, 3, 9, 7);
  assert.equal(blob.type, 'image/jpeg');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), expected);
  assert.deepEqual(source, original);
  assert.deepEqual(Buffer.from(await pdfJpegSource(tinyJpeg, 3, 9, 7).arrayBuffer()), tinyJpeg);
  assert.equal(pdfJpegSource(source, 3, 7, 9), null);
  assert.equal(pdfJpegSource(source.subarray(0, 20), 3, 9, 7), null);

  const pdf = await PDFDocument.create();
  const ref = pdf.context.register(pdf.context.stream(' '.repeat(300) + ascii85(source), {
    Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB', Width: 9, Height: 7, BitsPerComponent: 8,
    Filter: ['ASCII85Decode', 'DCTDecode'],
  }));
  pdf.addPage().node.newXObject('Camera', ref);
  const result = await optimizePdf(await pdf.save(), { quality: 0 });
  assert.equal(result.status, 'smaller');
  const copy = await PDFDocument.load(result.bytes);
  assert.deepEqual(Buffer.from(copy.context.lookup(ref).getContents()), original);
});

test('rejects truncated JPEG markers after a valid frame and accepts fill bytes before a complete marker', async () => {
  const frame = Buffer.from('ffd8ffc0000b080007000901011100', 'hex');
  for (const suffix of ['ffffe100', 'ffffffff', 'ffe10002', 'ffffda00', 'ffda0008010100003f00ffd9']) {
    const partial = Buffer.concat([frame, Buffer.from(suffix, 'hex')]);
    assert.equal(pdfJpegSource(partial, 1, 9, 7), null, suffix);
  }
  const withFill = Buffer.concat([tinyJpeg.subarray(0, 2), Buffer.from('ffffffe10004abcd', 'hex'), tinyJpeg.subarray(2)]);
  assert.deepEqual(Buffer.from(await pdfJpegSource(withFill, 3, 9, 7).arrayBuffer()), tinyJpeg);
});

test('unwraps ordinary ASCII-encoded JPEGs without changing DCT bytes or rewriting an invalid stream', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const { context } = pdf;
  const append = (filter, ascii) => pdf.getPage(0).node.newXObject('Picture', context.register(PDFRawStream.of(context.obj({
    Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB', Width: 9, Height: 7, BitsPerComponent: 8,
    Filter: [filter, 'DCTDecode'],
  }), new TextEncoder().encode(' '.repeat(300) + ascii))));
  append('ASCII85Decode', ascii85(tinyJpeg));
  append('ASCIIHexDecode', tinyJpeg.toString('hex') + '>');
  append('ASCII85Decode', ascii85(tinyJpeg) + 'X');
  const result = await optimizePdf(await pdf.save(), { quality: 0 });
  assert.equal(result.status, 'smaller');
  assert.deepEqual(result.stats, { compressed: 2, resampled: 0, unsupported: 1, sharedPrograms: 1 });
  const copy = await PDFDocument.load(result.bytes);
  const images = copy.getPage(0).node.Resources().lookup(PDFName.of('XObject')).values().map((ref) => copy.context.lookup(ref));
  assert.equal(images[0], images[1]);
  for (const image of images.slice(0, 2)) {
    assert.equal(image.dict.lookup(PDFName.of('Filter')), PDFName.of('DCTDecode'));
    assert.deepEqual(Buffer.from(image.getContents()), tinyJpeg);
  }
  assert.equal(String(images[2].dict.lookup(PDFName.of('Filter'))), '[ /ASCII85Decode /DCTDecode ]');
});

test('compresses color samples without resampling or changing a matching soft mask', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const { context } = pdf;
  const fields = { Type: 'XObject', Subtype: 'Image', Width: 64, Height: 64, BitsPerComponent: 8 };
  const mask = context.flateStream(Uint8Array.from({ length: 4096 }, (_, index) => index % 255),
    { ...fields, ColorSpace: 'DeviceGray', Decode: [0, 1] });
  const colors = Uint8Array.from({ length: 12_288 }, (_, index) => 76 + index % 97);
  const ref = context.register(PDFRawStream.of(context.obj({ ...fields, ColorSpace: 'DeviceRGB', SMask: context.register(mask) }), colors));
  page.node.newXObject('Transparent', ref);
  const result = await optimizePdf(await pdf.save(), { quality: 65, edge: 32, recodeScans: true });
  assert.equal(result.status, 'smaller');
  assert.equal(result.stats.compressed, 1);
  assert.equal(result.stats.resampled, 0);
  const copy = await PDFDocument.load(result.bytes);
  const image = copy.context.lookup(ref);
  assert.equal(image.dict.lookup(PDFName.of('Width')).asNumber(), 64);
  assert.deepEqual(image.dict.lookup(PDFName.of('SMask')).getContents(), mask.getContents());
  assert.equal(String(image.dict.lookup(PDFName.of('SMask')).dict.lookup(PDFName.of('Decode'))), '[ 0 1 ]');
  assert.deepEqual(await readRaster(image.getContents(), 64, 64, 3, 15, true), colors);
});

const maskKey = PDFName.of;
const smallerImages = { quality: 65, edge: 1300, recodeScans: true };
const preserveImages = { quality: 0, edge: 0, recodeScans: false };


test('keeps classic cross-references when compressing a declared PDF/A-1 copy', async () => {
  const key = PDFName.of;
  const related = '<rdf:Description rdf:about="#figure" arch:part="2" arch:conformance="B"/>';
  for (const [part, level, resource = ''] of [[1, 'A'], [1, 'B'], [2, 'B'], [1, 'B', related]]) {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const { context } = pdf;
    const xmp = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"' +
      ' xmlns:arch="http://www.aiim.org/pdfa/ns/id/">' + resource +
      '<rdf:Description arch:part="' + part + '" arch:conformance="' + level + '"/></rdf:RDF>';
    pdf.catalog.set(key('Metadata'), context.register(context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));
    const image = context.register(context.stream(' '.repeat(2048) + ascii85(tinyJpeg), {
      Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB', Width: 9, Height: 7, BitsPerComponent: 8,
      Filter: ['ASCII85Decode', 'DCTDecode'],
    }));
    page.node.newXObject('Photo', image);
    const input = await pdf.save({ useObjectStreams: false });
    const result = await optimizePdf(input, preserveImages);
    assert.equal(result.status, 'smaller');
    const content = Buffer.from(result.bytes).toString('latin1');
    const end = /startxref\s+(\d+)\s+%%EOF\s*$/u.exec(content);
    assert(end);
    assert.equal(content.startsWith('xref', Number(end[1])), part === 1);
    const reopened = await PDFDocument.load(result.bytes, { updateMetadata: false });
    assert.equal(Buffer.from(reopened.catalog.lookup(key('Metadata')).getContents()).toString(), xmp);
    assert.deepEqual(Buffer.from(reopened.context.lookup(image).getContents()), tinyJpeg);
  }
});

function transparencyGroupRaster(pdf) {
  const resources = pdf.getPage(0).node.Resources();
  const group = resources.lookup(maskKey('ExtGState')).lookup(maskKey('Overlay')).lookup(maskKey('SMask')).lookup(maskKey('G'));
  const inner = group.dict.lookup(maskKey('Resources')).lookup(maskKey('XObject')).lookup(maskKey('Inner'));
  const images = (inner.dict.lookup(maskKey('Resources')) ?? resources).lookup(maskKey('XObject'));
  return { ref: images.get(maskKey('Grid')), stream: images.lookup(maskKey('Grid')) };
}

test('packs raw local and page-inherited soft-mask rasters without changing samples or visual preview scope', async () => {
  for (const inherited of [false, true]) {
    const bytes = await transparencyGroupCompressionPdf({ inherited });
    const source = await PDFDocument.load(bytes, { updateMetadata: false });
    const original = transparencyGroupRaster(source).stream;
    const { context } = source;
    for (const settings of [smallerImages, preserveImages]) {
      const recodedWidths = [];
      const result = await optimizePdf(bytes, settings, undefined, (image, options) => {
        recodedWidths.push(image.width);
        return recodeImage(image, options);
      });
      assert.equal(result.status, 'smaller');
      assert.deepEqual(recodedWidths, settings.quality ? [64] : []);
      assert.deepEqual(result.stats, { compressed: settings.quality ? 2 : 1, resampled: 0, unsupported: 0 });
      assert.equal(result.firstPage, settings.quality ? 2 : undefined);
      const copy = await PDFDocument.load(result.bytes, { updateMetadata: false });
      assert.equal(copy.getForm().getTextField('Case code').getText(), 'P-0024');
      const { stream } = transparencyGroupRaster(copy);
      const expected = original.dict.clone(context);
      expected.set(maskKey('Filter'), maskKey('FlateDecode'));
      expected.delete(maskKey('Length'));
      const actual = stream.dict.clone(copy.context);
      actual.delete(maskKey('Length'));
      assert.equal(actual.toString(), expected.toString());
      assert(stream.getContents().length + 72 < original.getContents().length);
      assert.deepEqual(await inflateBounded(stream.getContents(), 45_824), original.getContents());
      const ordinary = copy.getPage(1).node.Resources().lookup(maskKey('XObject')).lookup(maskKey('Gray'));
      assert.equal(ordinary.dict.lookup(maskKey('Filter')), settings.quality ? maskKey('FlateDecode') : undefined);
      assert.deepEqual(await readRaster(ordinary.getContents(), 64, 32, 1, settings.quality ? 15 : 1, !!settings.quality),
        source.getPage(1).node.Resources().lookup(maskKey('XObject')).lookup(maskKey('Gray')).getContents());
    }
  }
});

test('keeps previously stored, unsupported and shared appearance mask streams intact', async () => {
  const key = maskKey;
  const bytes = await transparencyGroupCompressionPdf();
  const variants = {
    'already stored Flate': ({ context }, { ref, stream }) => {
      stream.dict.set(key('Filter'), key('FlateDecode'));
      context.assign(ref, PDFRawStream.of(stream.dict, Uint8Array.from(deflateSync(stream.getContents()))));
    },
    'explicit decode': ({ context }, { stream }) => stream.dict.set(key('Decode'), context.obj([1, 0])),
    'no stream savings': ({ context }, { ref, stream }) => {
      let state = 33;
      const noise = Uint8Array.from(stream.getContents(), () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return state >>> 24;
      });
      context.assign(ref, PDFRawStream.of(stream.dict, noise));
    },
    'annotation appearance': (pdf, { ref }) => {
      const { context } = pdf;
      const appearance = context.register(context.flateStream('q 50 0 0 12 0 0 cm /Grid Do Q', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 12], Resources: { XObject: { Grid: ref } },
      }));
      const page = pdf.getPage(0);
      page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [50, 30, 100, 42],
        AP: { N: appearance }, P: page.ref })));
    },
    'image soft mask': (pdf, { ref, stream }) => {
      const { context } = pdf;
      const image = context.register(context.flateStream(new Uint8Array(stream.getContents().length).fill(220), {
        Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceGray', Width: 1432, Height: 32, BitsPerComponent: 8, SMask: ref,
      }));
      pdf.getPage(1).node.newXObject('SharingMask', image);
    },
  };
  for (const [label, alter] of Object.entries(variants)) {
    const source = await PDFDocument.load(bytes, { updateMetadata: false });
    alter(source, transparencyGroupRaster(source));
    const original = await source.save({ useObjectStreams: false, updateFieldAppearances: false });
    const result = await optimizePdf(original, smallerImages);
    assert.equal(result.status, 'smaller', label);
    const copy = await PDFDocument.load(result.bytes, { updateMetadata: false });
    const saved = transparencyGroupRaster(copy).stream;
    const before = transparencyGroupRaster(source).stream;
    assert.equal(saved.dict.toString(), before.dict.toString(), label);
    assert.deepEqual(saved.getContents(), before.getContents(), label);
  }
});

test('decodes PDF image predictors at an exact byte budget', async () => {
  const gray = await readRaster(deflateSync(Uint8Array.of(1, 10, 10, 10, 2, 20, 20, 20)), 3, 2, 1, 15, true);
  assert.deepEqual([...gray], [10, 20, 30, 30, 40, 50]);
  const rgb = await readRaster(deflateSync(Uint8Array.of(20, 30, 40, 10, 20, 30)), 2, 1, 3, 2, true);
  assert.deepEqual([...rgb], [20, 30, 40, 30, 50, 70]);
  await assert.rejects(inflateBounded(deflateSync(new Uint8Array(100_000)), 4), /exceeds its decoded size/);
  await assert.rejects(inflateBounded(deflateSync(Uint8Array.of(1, 2)), 4), /does not match/);
});

test('packs PDF objects while retaining page layout, field values and an embedded file', async () => {
  const source = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  await source.attach(new Uint8Array([5, 9, 8]), 'control.dat');
  const original = await source.save({ useObjectStreams: false, updateFieldAppearances: false });
  const result = await optimizePdf(original, { quality: 0 });
  assert.equal(result.status, 'smaller');
  assert.equal(result.pages, 2);
  assert.equal(result.stats.compressed, 0);
  const copy = await PDFDocument.load(result.bytes, { updateMetadata: false });
  assert.equal(copy.getForm().getTextField('Project name').getText(), 'Old value');
  assert.deepEqual(copy.getPages().map((page) => page.getSize()), source.getPages().map((page) => page.getSize()));
  const originalFiles = source.catalog.lookup(PDFName.of('Names')).lookup(PDFName.of('EmbeddedFiles'));
  const copiedFiles = copy.catalog.lookup(PDFName.of('Names')).lookup(PDFName.of('EmbeddedFiles'));
  assert.equal(copiedFiles.toString(), originalFiles.toString());
  assert.equal((await optimizePdf(result.bytes, { quality: 0 })).status, 'same');
});

test('parses a positive whole-byte limit or a localized decimal KB or MB amount', () => {
  assert.equal(compressionTarget(''), undefined);
  assert.equal(compressionTarget('140000'), 140_000);
  assert.equal(compressionTarget('140', 'KB'), 140_000);
  assert.equal(compressionTarget('0,140', 'MB', 'fr-FR'), 140_000);
  assert.equal(compressionTarget('١٫٢٥', 'MB', 'ar-EG'), 1_250_000);
  assert.equal(compressionTarget('١٫٢٥', 'MB', 'ar-u-nu-latn'), 1_250_000);
  assert.ok(Number.isNaN(compressionTarget('١٫٢.٥', 'MB', 'ar-u-nu-latn')));
  assert.equal(compressionTarget('.001', 'KB'), 1);
  for (const [input, unit] of [['0', 'B'], ['.1', 'B'], ['-1', 'MB'], ['1.0002', 'KB'], ['2','GiB'], ['9999999999', 'MB']]) {
    assert.ok(Number.isNaN(compressionTarget(input, unit)), `${input} ${unit}`);
  }
});

test('refines an inexact measured fit and retains the smallest copy when no trial fits', async () => {
  const pdf = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  const width = 64, height = 64, stride = width * 3;
  const raw = new Uint8Array(stride * height).fill(211);
  const stream = PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Image', BitsPerComponent: 8,
    ColorSpace: 'DeviceRGB', Width: width, Height: height }), raw);
  pdf.getPage(0).node.newXObject('Picture', pdf.context.register(stream));
  const original = await pdf.save();
  const settings = { quality: 91, edge: 2800, recodeScans: false };
  const variant = (quality) => {
    const noisyRows = { 91: 24, 65: 32, 60: 21, 56: 9, 48: 5, 40: 9 }[quality];
    const filtered = new Uint8Array((stride + 1) * height);
    let seed = 273;
    for (let row = 0; row < noisyRows; row++) {
      for (let column = 1; column <= stride; column++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        filtered[row * (stride + 1) + column] = seed >>> 24;
      }
    }
    return { bytes: deflateSync(filtered), width, height, filter: 'flate', resized: false, lossy: false };
  };
  const expected = await optimizePdf(original, { ...settings, quality: 48 }, undefined, () => variant(48));
  const recodes = [];
  const recode = (image, trial) => {
    assert.deepEqual(image.bytes, raw);
    assert.equal(trial.recodeScans, false);
    recodes.push([trial.quality, trial.edge]);
    return variant(trial.quality);
  };
  const attempts = [];
  const progress = (step) => { if (step.phase === 'read') attempts.push([step.attempt, step.attempts]); };
  const exact = await optimizePdf(original, { ...settings, targetBytes: expected.bytes.byteLength }, progress, recode);
  assert.deepEqual(exact.bytes, expected.bytes);
  assert.deepEqual(recodes.splice(0), [[91, 2800], [65, 1300], [48, 900]]);
  assert.deepEqual(attempts.splice(0), [[1, 4], [2, 4], [3, 4]]);
  const gentler = await optimizePdf(original, { ...settings, quality: 56 }, undefined, () => variant(56));
  const limit = gentler.bytes.byteLength + 100;
  const refined = await optimizePdf(original, { ...settings, targetBytes: limit }, progress, recode);
  assert.deepEqual(refined.bytes, gentler.bytes);
  assert.ok(expected.bytes.byteLength < refined.bytes.byteLength && refined.bytes.byteLength < limit);
  assert.deepEqual(recodes.splice(0), [[91, 2800], [65, 1300], [48, 900], [56, 1100], [60, 1200]]);
  assert.deepEqual(attempts.splice(0), [[1, 4], [2, 4], [3, 4], [4, 5], [5, 5]]);
  const missed = await optimizePdf(original, { ...settings, targetBytes: 1 }, progress, recode);
  assert.deepEqual(missed.bytes, expected.bytes);
  assert.deepEqual(recodes, [[91, 2800], [65, 1300], [48, 900], [40, 600]]);
  assert.deepEqual(attempts, [[1, 4], [2, 4], [3, 4], [4, 4]]);
  assert.equal((await PDFDocument.load(missed.bytes)).getForm().getTextField('Project name').getText(), 'Old value');
});

test('size targets skip an already-fitting original and respect a lossless or protected source', async () => {
  const raw = await editablePdf();
  const fail = () => assert.fail('Image recoding must not run.');
  assert.deepEqual(await optimizePdf(raw, { quality: 78, targetBytes: raw.byteLength }, fail, fail), { status: 'already-within-limit' });
  for (const targetBytes of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(optimizePdf(raw, { quality: 78, targetBytes }), /Invalid compression size limit/);
  }
  const attempts = [];
  const progress = (step) => { if (step.phase === 'read') attempts.push(step.attempt); };
  const plain = await PDFDocument.load(raw, { updateMetadata: false });
  const uncompressed = await plain.save({ useObjectStreams: false });
  const once = await optimizePdf(uncompressed, { quality: 0, edge: 0, targetBytes: 1 }, progress, fail);
  assert.equal(once.status, 'smaller');
  assert.deepEqual(attempts.splice(0), [1]);
  const same = await optimizePdf(once.bytes, { quality: 0, edge: 0, targetBytes: 1 }, progress, fail);
  assert.equal(same.status, 'same');
  assert.deepEqual(attempts.splice(0), [1]);
  plain.context.register(plain.context.obj({ Type: 'Sig', ByteRange: [0, 100, 120, 90], Contents: PDFHexString.of('00') }));
  assert.deepEqual(await optimizePdf(await plain.save(), { quality: 78, edge: 1800, targetBytes: 1 }, progress, fail), { status: 'signed' });
  assert.deepEqual(attempts.splice(0), [1]);
  plain.context.trailerInfo.Encrypt = plain.context.register(plain.context.obj({ Filter: 'Standard' }));
  assert.deepEqual(await optimizePdf(await plain.save(), { quality: 78, edge: 1800, targetBytes: 1 }, progress, fail), { status: 'encrypted' });
  assert.deepEqual(attempts, [1]);
});

test('leaves digitally signed and encrypted byte streams with their original files', async () => {
  const signed = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  signed.context.register(signed.context.obj({ Type: 'Sig', ByteRange: [0, 100, 120, 90], Contents: PDFHexString.of('00') }));
  assert.equal((await optimizePdf(await signed.save(), { quality: 0 })).status, 'signed');
  const encrypted = await PDFDocument.load(await editablePdf(), { updateMetadata: false });
  encrypted.context.trailerInfo.Encrypt = encrypted.context.register(encrypted.context.obj({ Filter: 'Standard' }));
  assert.equal((await optimizePdf(await encrypted.save(), { quality: 78 })).status, 'encrypted');
});

test('keeps distinct ZIP entries when Unicode filenames coincide under case folding', () => {
  const rows = ['Straße.pdf', 'STRASSE.PDF', 'Σ.pdf', 'ς.pdf', 'σ.pdf', 'ı.pdf', 'i.pdf']
    .map(name => ({ file: new File([], name), outcome: { status: 'same' } }));
  assert.deepEqual(pdfBatchEntries(rows, true).map(row => row.name),
    ['Straße.pdf', 'STRASSE (2).pdf', 'Σ.pdf', 'ς (2).pdf', 'σ (3).pdf', 'ı.pdf', 'i.pdf']);
});

test('packages only completed PDF results with unique portable entry names', async () => {
  const compressed = new Blob([Uint8Array.of(8, 9)]);
  const row = (name, bytes, outcome) => ({ file: new File([Uint8Array.from(bytes)], name), outcome });
  const rows = [
    row('Résumé.pdf', [1, 2, 3], { status: 'smaller', compressed }),
    row('Re\u0301sume\u0301.PDF', [4, 5, 6], { status: 'smaller', compressed }),
    row('CON.review.pdf', [7, 8], { status: 'signed' }),
    row('../受保护.pdf', [10, 11], { status: 'encrypted' }),
    row('Invalid.pdf', [12, 13], null),
  ];
  assert.deepEqual(pdfBatchEntries(rows, false).map(({ name }) => name), ['Résumé.compressed.pdf', 'Résumé.compressed (2).pdf']);
  const entries = pdfBatchEntries(rows, true);
  const signal = new AbortController().signal;
  const packed = [];
  const zip = await writePdfBatchZip(entries, signal, (count) => packed.push(count));
  assert.deepEqual(packed, [1, 2, 3, 4]);
  const reader = new ZipReader(new BlobReader(zip), { useWebWorkers: false });
  try {
    const files = await reader.getEntries();
    assert.deepEqual(await checkStoredHeaders(zip), entries.map(({ name }) => name).sort());
    assert.deepEqual(files.map(({ filename }) => filename),
      ['Résumé.compressed.pdf', 'Résumé.compressed (2).pdf', '_CON.review.pdf', '_受保护.pdf']);
    const contents = await Promise.all(files.map((file) => file.getData(new Uint8ArrayWriter())));
    assert.deepEqual(contents.map(bytes => [...bytes]), [[8, 9], [8, 9], [7, 8], [10, 11]]);
  } finally { await reader.close(); }
  await assert.rejects(writePdfBatchZip(entries, AbortSignal.abort()), { name: 'AbortError' });
});

test('keeps graphemes whole when shortening and deduplicating PDF archive names', async () => {
  const compressed = new Blob([await editablePdf()]);
  const prefix = 'a'.repeat(185);
  const exact = 'b'.repeat(181) + '👩‍🔬';
  const rows = [prefix + '👩‍🔬', prefix + '🇨🇦', exact].map(stem => ({
    file: new File([compressed], stem + '.pdf'), outcome: { status: 'smaller', compressed },
  }));
  const zip = await writePdfBatchZip(pdfBatchEntries(rows, false), new AbortController().signal);
  assert.deepEqual(await checkStoredHeaders(zip),
    [prefix + '.compressed.pdf', prefix + '.compressed (2).pdf', exact + '.compressed.pdf'].sort());
});

test('reads bounded PDF compression hints only on single-file landing pages', () => {
  const read = (hash, page = 'compress-pdf-en', locale = 'en-GB') =>
    compressionLimitFromLocation({ pathname: '/' + page + '.html', hash }, locale);
  assert.deepEqual(read('#max=500KB'), { input: '500', unit: 'KB', bytes: 500000 });
  assert.deepEqual(read('#max=1.5MB', 'compress-pdf-uk', 'uk-UA'), { input: '1,5', unit: 'MB', bytes: 1500000 });
  assert.deepEqual(read('#max=1B', 'compress-pdf'), { input: '1', unit: 'B', bytes: 1 });
  assert.equal(read('#max=1.5MB', 'compress-pdf-pt-pt', 'pt-PT').bytes, 1500000);
  for (const page of ['batch-compress-pdf', 'pdf-viewer', 'edit-pdf-text', 'other-compress-pdf']) {
    assert.equal(read('#max=500KB', page), undefined);
  }
  for (const hash of ['', '#max=0KB', '#max=10KiB', '#max=0.0001MB', '#max=500KB&file=abc', '#max=9007199254740992B']) {
    assert.equal(read(hash), undefined, hash);
  }
});

test('routes large wrapped JPEGs through bounded downsampling without opening an oversized raster', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  for (const edge of [9000, 16000]) {
    // A valid comment segment leaves room for the smaller transcoded stream.
    const jpeg = Buffer.concat([tinyJpeg.subarray(0, 2), Buffer.from([255, 254, 1, 2]), Buffer.alloc(256), tinyJpeg.subarray(2)]);
    const sof = jpeg.indexOf(Buffer.from([255, 192]));
    assert.ok(sof > 0);
    jpeg.writeUInt16BE(edge, sof + 5);
    jpeg.writeUInt16BE(edge, sof + 7);
    const image = pdf.context.register(pdf.context.stream(' '.repeat(2048) + ascii85(jpeg), {
      Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB', Width: edge, Height: edge,
      BitsPerComponent: 8, Filter: ['ASCII85Decode', 'DCTDecode'],
    }));
    page.node.newXObject('Image' + edge, image);
  }
  const calls = [];
  const result = await optimizePdf(await pdf.save(), smallerImages, undefined, (image, options) => {
    calls.push([image.filter, image.width, options.edge]);
    return { bytes: tinyJpeg, filter: 'jpeg', width: 9, height: 7, resized: true, lossy: true };
  });
  assert.deepEqual(calls, [['jpeg', 9000, 1300]]);
  assert.equal(result.stats.resampled, 1);
  assert.equal(result.stats.unsupported, 1);
});

test('packs vector drawings without changing any operators or retrying image presets', async () => {
  const document = await PDFDocument.create();
  const { context } = document;
  const name = PDFName.of;
  const drawing = Buffer.from(Array.from({ length: 9000 }, (_, index) =>
    (index % 145) + ' 180 m 201 ' + (index % 356) + ' l S\n').join(''));
  const raw = context.register(context.stream(drawing));
  const deflated = context.register(context.stream(deflateSync(drawing, { level: 0 }), { Filter: 'FlateDecode' }));
  for (const ref of [raw, deflated]) document.addPage().node.set(name('Contents'), context.obj([ref]));
  const input = await document.save({ useObjectStreams: false });
  const attempts = [];
  const result = await optimizePdf(input, { quality: 78, edge: 1500, targetBytes: 512 },
    ({ phase }) => { if (phase === 'read') attempts.push(phase); }, () => assert.fail('No images in the document.'));
  assert.equal(result.status, 'smaller');
  assert.equal(result.imageFree, true);
  assert.equal(result.stats.packedStreams, 2);
  assert.equal(result.stats.compressed, 0);
  assert.deepEqual(attempts, ['read']);
  assert.ok(result.bytes.length < input.length / 2);
  const reopened = await PDFDocument.load(result.bytes);
  for (const page of reopened.getPages()) {
    const stream = page.node.Contents().lookup(0);
    assert.equal(stream.dict.lookup(name('Filter')), name('FlateDecode'));
    assert.deepEqual(Buffer.from(decodePDFRawStream(stream).decode()), drawing);
  }
  assert.equal((await optimizePdf(result.bytes, { quality: 78 })).status, 'same');
});

test('shares byte-identical embedded font programs only when their dictionaries agree', async () => {
  const document = await PDFDocument.create();
  const { context } = document;
  document.addPage();
  const bytes = Uint8Array.from({ length: 18000 }, (_, i) => (i * 7 + (i >> 8)) % 255);
  const descriptors = [0, 0, 1].map((offset) => {
    const stream = context.register(context.stream(bytes, { Length1: bytes.length - offset }));
    return context.register(context.obj({ Type: 'FontDescriptor', FontFile2: stream }));
  });
  document.catalog.set(PDFName.of('Descriptors'), context.obj(descriptors));
  const result = await optimizePdf(await document.save(), { quality: 0 });
  assert.equal(result.status, 'smaller');
  assert.equal(result.stats.sharedPrograms, 1);
  const copy = await PDFDocument.load(result.bytes);
  const array = copy.catalog.lookup(PDFName.of('Descriptors'));
  const [a, b, c] = [0, 1, 2].map((i) => array.lookup(i).lookup(PDFName.of('FontFile2')));
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.deepEqual(Buffer.from(decodePDFRawStream(a).decode()), Buffer.from(bytes));
});
