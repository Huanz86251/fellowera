// Check the physical size and content a print application reads from the
// delivered image, including the rotated crop and a grayscale conversion.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodeEmbeddedPng } from '../../src/pdf/embedded-image-png.js';
import { imageExportPdf } from '../../tests/pdf-page-image-fixture.mjs';

function read(bytes, format, ...args) {
  return execFileSync('magick', ['-limit', 'thread', '1', format + ':-', ...args],
    { input: bytes, timeout: 15000, maxBuffer: 12 * 1024 * 1024 });
}

function check(bytes, { page, format, dpi, gray }) {
  const [w, h, x, y, unit] = read(bytes, format, '-format', '%w|%h|%x|%y|%U', 'info:').toString().trim().split('|');
  const scale = dpi / 72;
  const points = page === 3 ? [310, 500] : [360, 550];
  assert.deepEqual([Number(w), Number(h)], points.map(v => Math.floor(v * scale)), 'Page dimensions');
  const inches = { PixelsPerInch: 1, PixelsPerCentimeter: 2.54 }[unit];
  assert.ok([x, y].every(v => Math.abs(Number(v) * inches - dpi) < 0.02), 'Print density');

  const rgb = read(bytes, format, '-depth', '8', 'rgb:-');
  assert.equal(rgb.length, Number(w) * Number(h) * 3);
  function sample(left, top, expected) {
    const start = 3 * (Math.floor(top * scale) * Number(w) + Math.floor(left * scale));
    assert.ok(expected.every((v, i) => Math.abs(rgb[start + i] - v) <= 5), 'Page colour');
  }
  if (page === 3) {
    sample(81, 107, gray ? [72, 72, 72] : [20, 87, 79]);
    sample(237, 37, gray ? [173, 173, 173] : [235, 168, 26]);
  } else sample(147, 435, [189, 41, 28]);
  if (gray) {
    for (let i = 0; i < rgb.length; i += 3) {
      if (rgb[i] !== rgb[i + 1] || rgb[i] !== rgb[i + 2]) assert.fail('Unexpected colour in a grayscale page');
    }
  }
}

const cacheDir = await mkdtemp(join(tmpdir(), 'page-images-'));
let browser;
let server;
try {
  server = await createServer({ cacheDir, server: { host: '127.0.0.1', port: 0, hmr: false } });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: env.STRATA_BROWSER });
  const tab = await browser.newPage({ serviceWorkers: 'block' });
  const unexpected = [];
  await tab.context().route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.protocol === 'data:') return route.continue();
    unexpected.push(url.origin);
    return route.abort();
  });
  await tab.goto(origin + '/?lang=en');
  const cases = [
    { page: 1, format: 'png', dpi: 72, gray: false },
    { page: 3, format: 'png', dpi: 150, gray: false },
    { page: 3, format: 'jpg', dpi: 72, gray: false },
    { page: 3, format: 'jpg', dpi: 300, gray: true },
  ];
  const images = await tab.evaluate(async ({ source, settings }) => {
    const { startPdf } = await import('/src/pdf/engine.js');
    const { renderPageImage } = await import('/src/pdf/page-image-export.js');
    const signal = AbortSignal.timeout(30000);
    const reader = startPdf(new File([Uint8Array.from(source)], 'plates.pdf', { type: 'application/pdf' }), signal);
    const results = [];
    try {
      await reader.info;
      for (const options of settings) {
        const file = await renderPageImage(reader, options.page, { ...options, quality: 90 }, signal);
        results.push(Array.from(new Uint8Array(await file.arrayBuffer())));
      }
    } finally { reader.close(); }
    return results;
  }, { source: Array.from(await imageExportPdf()), settings: cases });
  assert.deepEqual(unexpected, []);
  const bytes = images.map(data => Buffer.from(data));
  for (const [i, spec] of cases.entries()) check(bytes[i], spec);
  assert.throws(() => check(bytes[3], { ...cases[3], gray: false }), /Page colour/u);
  const wrongDensity = Buffer.from(bytes[2]);
  wrongDensity.writeUInt16BE(150, 14);
  assert.throws(() => check(wrongDensity, cases[2]), /Print density/u);

  // Exercise the app's own PNG writer as well as the browser's encoder.
  // Transparent pixels must retain their straight colour samples.
  const count = 257 * 33;
  const rgb = Uint8Array.from({ length: count * 3 }, (_, i) => i * 47);
  const alpha = Uint8Array.from({ length: count }, (_, i) => i);
  const png = await encodeEmbeddedPng(rgb, alpha, 257, 33);
  const rgba = read(png, 'png', '-depth', '8', 'rgba:-');
  const expected = Buffer.from(Array.from(alpha, (a, i) => [...rgb.subarray(i * 3, i * 3 + 3), a]).flat());
  assert.deepEqual(rgba, expected);
  console.log('ImageMagick verified four page exports at 72, 150 and 300 DPI and all 8,481 straight RGBA samples.');
} finally {
  await browser?.close();
  await server?.close();
  await rm(cacheDir, { recursive: true, force: true });
}
