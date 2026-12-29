import assert from 'node:assert/strict';
import { join } from 'node:path';
import { argv, env } from 'node:process';
import { chromium, firefox, webkit } from 'playwright';
import { createServer } from 'vite';

const [, , folder, engine] = argv;
const server = await createServer({
  cacheDir: join(folder, 'cache'),
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
let browser;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await ({ chromium, firefox, webkit })[engine].launch({ executablePath: env.STRATA_BROWSER || undefined });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(60_000);
  const unexpected = [];
  await page.context().route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.protocol === 'data:' || url.origin === origin && request.method() === 'GET') return route.continue();
    unexpected.push(url.origin);
    return route.abort();
  });
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.goto(origin + '/?lang=en&tool=diagram');
  await click('New drawing');
  await page.locator('.diagram-canvas').waitFor();
  const hint = page.getByRole('button', { name: 'Dismiss gesture hint' });
  if (await hint.isVisible()) await hint.click();
  await page.getByLabel('Choose files to import').setInputFiles(join(folder, 'scores.xlsx'));
  await click('Turn into slides');
  const dialog = page.getByRole('dialog', { name: 'Worksheet to slides' });
  await dialog.getByText('Page break settings', { exact: true }).click();
  await dialog.getByLabel('Start a new page at rows').fill('5');
  await click('Preview slides');
  const keep = dialog.getByRole('checkbox', { name: 'Keep Excel formatting' });
  const header = dialog.getByRole('columnheader', { name: 'Shade', exact: true });
  const lineCount = await header.evaluate(async cell => {
    await document.fonts.ready;
    const range = document.createRange();
    range.selectNodeContents(cell);
    return new Set([...range.getClientRects()].map(rect => rect.top)).size;
  });
  assert.equal(lineCount, 1, 'A short column heading wrapped inside a word');
  for (const styled of [true, false]) {
    await keep.setChecked(styled);
    const download = page.waitForEvent('download');
    await click('Download PowerPoint');
    await (await download).saveAs(join(folder, styled ? 'styled.pptx' : 'plain.pptx'));
  }
  assert.deepEqual(unexpected, []);
} finally {
  await browser?.close();
  await server.close();
}
