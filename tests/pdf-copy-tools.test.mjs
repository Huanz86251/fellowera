import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { webLocales } from '../src/app/web-locales.js';
import { pdfCopyMessages } from '../src/pdf/pdf-copy-messages.js';
import copy from '../src/pdf/pdf-copy-messages.json' with { type: 'json' };
import { repairPdf } from '../src/pdf/pdf-repair.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { srgbProfile } from '../src/pdf/archive/srgb.js';
import { tiffPages, tiffPixels } from '../src/pdf/tiff-pages.js';
import { fourSampleTiff, numberedPdf, twoPageTiff } from './pdf-copy-fixture.mjs';

const engine = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
const array = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

test('recovers a broken cross-reference offset, retaining page sizes and producing a clean index', async () => {
  const qpdf = await openQpdf(engine);
  const input = await numberedPdf({ damaged: true });
  const { bytes, pages } = await repairPdf(qpdf, input);
  assert.equal(pages, 4);
  const doc = await PDFDocument.load(bytes);
  assert.deepEqual(doc.getPages().map(page => page.getWidth()), [264, 268, 272, 276]);
  qpdf.FS.writeFile('/download.pdf', bytes);
  assert.equal(qpdf.withDiagnostics(['/download.pdf', '--suppress-recovery', '--check']).status, 0);
});

test('refuses to rewrite signed, encrypted or irrecoverable documents', async () => {
  const qpdf = await openQpdf(engine);
  await assert.rejects(repairPdf(qpdf, await numberedPdf({ signed: true })), /unsigned/);
  await assert.rejects(repairPdf(qpdf, Buffer.from('broken')));
  qpdf.FS.writeFile('/src.pdf', await numberedPdf());
  assert.equal(qpdf.withDiagnostics(['--encrypt', 'read', 'owner', '256', '--', '/src.pdf', '/sealed.pdf']).status, 0);
  await assert.rejects(repairPdf(qpdf, qpdf.FS.readFile('/sealed.pdf')), /without password/);
});

test('decodes all TIFF pages in order with their own orientation and bounded deflate strips', async () => {
  for (const deflate of [false, true]) {
    const buffer = array(twoPageTiff({ deflate }));
    const pages = tiffPages(buffer, 2);
    assert.deepEqual(pages.map(page => page.frame.t274[0]), [1, 6]);
    for (const [index, page] of pages.entries()) {
      const pixels = await tiffPixels(buffer, page);
      assert.equal(pixels.length, 64 * 48 * 4);
      const gray = index ? 210 : 80;
      assert.deepEqual([...pixels.slice(0, 4)], [gray, gray, gray, 255]);
    }
  }
});

test('4-bit scans stay opaque across odd-width rows with either grayscale polarity', async () => {
  for (const deflate of [false, true]) {
    const buffer = array(twoPageTiff({ packed: true, deflate }));
    for (const [index, page] of tiffPages(buffer, 2).entries()) {
      const levels = [0, 136, 255, 255, 119, 0].map(level => index ? 255 - level : level);
      const rgba = levels.flatMap(gray => [gray, gray, gray, 255]);
      assert.deepEqual([...await tiffPixels(buffer, page)], rgba);
      assert.deepEqual([...await tiffPixels(buffer, page)], rgba);
    }
  }
});

test('CMYK TIFF pages decode in a worker without a window and stay opaque to the last pixel', async () => {
  const buffer = array(fourSampleTiff());
  const [page] = tiffPages(buffer, 1);
  const pixels = await tiffPixels(buffer, page);
  assert.deepEqual([...pixels.slice(0, 4)], [0, 204, 204, 255]);
  assert.deepEqual([...pixels.slice(-4)], [0, 204, 204, 255]);
});

test('TIFF extra samples distinguish padding, associated alpha and straight alpha', async () => {
  for (const depth of [8, 16]) {
    for (const [extra, expected] of [[0, [51, 34, 17, 255]], [1, [153, 102, 51, 85]], [2, [51, 34, 17, 85]]]) {
      const samples = [51, 34, 17, 85].map(x => depth === 8 ? x : x * 257);
      const buffer = array(fourSampleTiff({ extra, depth, samples }));
      const [page] = tiffPages(buffer, 1);
      assert.deepEqual([...(await tiffPixels(buffer, page)).slice(-4)], expected);
    }
  }
  // Recover color before reducing low-opacity 16-bit data to 8 bits.
  const buffer = array(fourSampleTiff({ extra: 1, depth: 16, samples: [128, 64, 0, 256] }));
  assert.deepEqual([...(await tiffPixels(buffer, tiffPages(buffer, 1)[0])).slice(0, 4)], [128, 64, 0, 1]);
});

test('reads only one bounded RGB TIFF profile and preserves the original samples', async () => {
  const bytes = srgbProfile();
  const buffer = array(fourSampleTiff({ extra: 2, profiles: [{ bytes }] }));
  const [page] = tiffPages(buffer, 1);
  assert.deepEqual(page.profile, bytes);
  assert.equal(page.profile.buffer, buffer);
  assert.deepEqual([...(await tiffPixels(buffer, page)).slice(0, 4)], [255, 0, 0, 51]);

  const gray = bytes.slice();
  gray.set([71, 82, 65, 89], 16);
  const badSize = bytes.slice();
  badSize[3] ^= 1;
  const oversized = new Uint8Array(1_048_577);
  oversized.set(bytes);
  new DataView(oversized.buffer).setUint32(0, oversized.length);
  const profiles = [[], [{ bytes: gray }], [{ bytes: badSize }], [{ bytes, type: 3 }], [{ bytes, offset: 0xffffffff }],
    [{ bytes }, { bytes }], [{ bytes: new Uint8Array(21) }], [{ bytes: oversized }]];
  for (const entries of profiles) {
    const input = array(fourSampleTiff({ extra: 2, profiles: entries }));
    const [fallback] = tiffPages(input, 1);
    assert.equal(fallback.profile, undefined);
    assert.deepEqual([...(await tiffPixels(input, fallback)).slice(0, 4)], [255, 0, 0, 51]);
  }
  const ink = array(fourSampleTiff({ profiles: [{ bytes }] }));
  assert.equal(tiffPages(ink, 1)[0].profile, undefined);
});

test('TIFF import rejects unknown bit order without trying to interpret pixels', () => {
  const bytes = twoPageTiff();
  // Replace the first orientation tag with an invalid FillOrder.
  const offset = 8 + 2 + 6 * 12;
  assert.equal(bytes.readUInt16LE(offset), 274);
  bytes.writeUInt16LE(266, offset);
  bytes.writeUInt16LE(3, offset + 8);
  assert.throws(() => tiffPages(array(bytes), 2), /Unsupported/);
});

test('refuses partial, oversized, recursive and excess TIFF pages before decoding', () => {
  const bytes = twoPageTiff();
  assert.throws(() => tiffPages(array(bytes.subarray(0, bytes.length - 1)), 2));
  assert.throws(() => tiffPages(array(twoPageTiff({ oversized: true })), 2));
  assert.throws(() => tiffPages(array(twoPageTiff({ cycle: true })), 100));
  assert.throws(() => tiffPages(array(bytes), 1), /Too many/);
});

test('all site locales have an explicit copy warning, action label and recovery message', () => {
  for (const { id, tag } of webLocales) {
    assert.equal(pdfCopyMessages(tag), copy[id], tag);
    for (const key of Object.keys(copy.en)) assert.ok(copy[id][key]?.trim(), id + ' ' + key);
  }
});
