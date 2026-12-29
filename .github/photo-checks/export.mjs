import assert from 'node:assert/strict';
import { join } from 'node:path';
import { argv, env } from 'node:process';
import { chromium, firefox, webkit } from 'playwright';
import { createServer } from 'vite';

const [, , folder, ...files] = argv;
const engines = { chromium, firefox, webkit };
const engine = env.STRATA_PHOTO_ENGINE || 'chromium';
assert.ok(Object.hasOwn(engines, engine), 'Unknown photo test browser: ' + engine);
const server = await createServer({
  cacheDir: join(folder, 'cache'),
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await engines[engine].launch({ executablePath: env.STRATA_BROWSER || undefined });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const unexpected = [];
  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.protocol === 'data:') return route.continue();
    unexpected.push(url.origin);
    return route.abort();
  });
  await page.goto(origin + '/?lang=en');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(files.map((file) => join(folder, file)));
  const dialog = page.getByRole('dialog', { name: 'Photos to PDF', exact: true });
  await dialog.getByLabel('Paper size', { exact: true }).selectOption('image');
  await dialog.getByLabel('Size basis (DPI)', { exact: true }).selectOption('72');
  await dialog.getByLabel('Margin (mm)', { exact: true }).fill('0');
  await dialog.getByRole('button', { name: 'Create PDF', exact: true }).click();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download PDF', exact: true }).click();
  await (await download).saveAs(join(folder, 'photos.pdf'));
  assert.deepEqual(unexpected, []);
} finally {
  await browser?.close();
  await server.close();
}
