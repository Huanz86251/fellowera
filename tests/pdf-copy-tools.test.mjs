import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { webLocales } from '../src/app/web-locales.js';
import { pdfCopyMessages } from '../src/pdf/pdf-copy-messages.js';
import copy from '../src/pdf/pdf-copy-messages.json' with { type: 'json' };
import { repairPdf } from '../src/pdf/pdf-repair.js';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { tiffPages, tiffPixels } from '../src/pdf/tiff-pages.js';
import { numberedPdf, twoPageTiff } from './pdf-copy-fixture.mjs';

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
