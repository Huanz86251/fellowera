import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, env } from 'node:process';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { compressScan } from '../photo-checks/compress.mjs';

const folder = argv[2];
const source = await readFile(join(folder, 'original.pdf'));
const server = await createServer({
  cacheDir: join(folder, 'cache'),
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: env.STRATA_BROWSER });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const unexpected = [];
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.protocol === 'data:') return route.continue();
    unexpected.push(url.origin);
    return route.abort();
  });
  await page.goto(origin + '/?lang=en');
  for (const [edge, quality] of [[1800, 78], [1300, 65], [600, 40]]) {
    const { output, stats, risk } = await compressScan(page, source, { edge, quality, recodeScans: edge < 1800 });
    assert.equal(stats.resampled, 1);
    assert.ok(output.length < source.length);
    if (edge < 1800) assert.deepEqual(risk, { before: 2200, after: edge, quality, page: 1 });
    await writeFile(join(folder, edge + '.pdf'), Uint8Array.from(output));
    console.log({ edge, quality, stats, risk, size: output.length });
  }
  assert.deepEqual(unexpected, []);
} finally {
  await browser?.close();
  await server.close();
}
