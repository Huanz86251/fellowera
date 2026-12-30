import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv, env } from 'node:process';
import { chromium, firefox, webkit } from 'playwright';
import { createServer } from 'vite';
import { checkEmbeddedPhotos } from './compress.mjs';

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
  // Exercise the drawing and figure importers with the same untouched files.
  // Inspect the actual embedded SVG payload and the bytes produced for LaTeX.
  const input = await page.evaluateHandle(() => {
    const control = document.createElement('input');
    control.type = 'file';
    control.multiple = true;
    return control;
  });
  await input.setInputFiles(files.map((file) => join(folder, file)));
  const outputs = await input.evaluate(async (control) => {
    const { imageItem, prepareImage, assetDataUrl } = await import('/src/diagram/media.js');
    const { diagramDefaults } = await import('/src/diagram/model.js');
    const { drawingPagePreview } = await import('/src/diagram/export.js');
    const { convertImage } = await import('/src/app/image-conversion.js');
    const { figurePng } = await import('/src/latex/figureMedia.js');
    const { signal } = new AbortController();
    const results = [];
    for (const file of control.files) {
      const asset = await prepareImage(file, signal);
      const item = imageItem('photo', asset, [200, 200], diagramDefaults);
      const project = {
        pages: [{ id: 'page', name: 'Example', objects: [item] }],
        assets: new Map([[asset.id, asset]]),
      };
      const svg = await drawingPagePreview(project, 'page', signal);
      const xml = new DOMParser().parseFromString(await svg.text(), 'image/svg+xml');
      const drawing = xml.querySelector('image').getAttribute('href');
      const figure = file.name.endsWith('.webp') ? await assetDataUrl(await figurePng(file, signal)) : null;
      const { blob } = await convertImage(file, 'png', () => {}, { maxEdge: 88 });
      results.push({ drawing, figure, converted: await assetDataUrl(blob) });
    }
    return results;
  });
  assert.equal(outputs.length, files.length);
  for (const [index, { drawing, figure, converted }] of outputs.entries()) {
    assert.match(converted, /^data:image\/png;base64,/);
    await writeFile(join(folder, files[index] + '.png'), Buffer.from(converted.split(',')[1], 'base64'));
    for (const [kind, url] of [['drawing', drawing], ['figure', figure]]) {
      if (kind === 'figure' && !files[index].endsWith('.webp')) continue;
      assert.match(url, /^data:image\/(?:png|jpeg);base64,/);
      await writeFile(join(folder, kind + '-' + files[index]), Buffer.from(url.split(',')[1], 'base64'));
    }
  }
  await checkEmbeddedPhotos(page, folder);
  await page.goto(origin + '/jpg-to-pdf-en.html');
  await page.locator('input[type=file]').first().setInputFiles(['L', 'CMYK', 'RGB', 'profiled'].map(mode => join(folder, mode + '.tif')));
  await page.locator('.photo-pdf-row').nth(4).waitFor();
  await page.getByRole('button', { name: 'Create PDF', exact: true }).last().click();
  const prints = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PDF', exact: true }).last().click();
  await (await prints).saveAs(join(folder, 'prints.pdf'));
  assert.deepEqual(unexpected, []);
} finally {
  await browser?.close();
  await server.close();
}
