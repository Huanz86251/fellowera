import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { toolHref } from '../../src/app/web-locales.js';
import { readEmbeddedRgbaPng } from '../embedded-png-readback.mjs';
import { embeddedMaskedJpegFixture } from '../pdf-embedded-masked-jpeg-fixture.mjs';

const decoderRoot = new URL('../../node_modules/pdfjs-dist/', import.meta.url);
const reference = '/__embedded-pdf-reference/';
const action = (section, name) => section.getByRole('button', { name, exact: true });

async function referencePixels(page, { bytes, pageNumber, rect }, png) {
  await page.route('**' + reference + '**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(reference.length);
    if (!/^(?:pdf(?:\.worker)?\.mjs|standard_fonts\/[A-Za-z0-9._-]+)$/u.test(path)) return route.abort();
    const file = path.endsWith('.mjs') ? 'build/' + path : path;
    await route.fulfill({
      path: fileURLToPath(new URL(file, decoderRoot)),
      contentType: path.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream',
    });
  });
  try {
    return await page.evaluate(async ({ bytes, pageNumber, rect, png, reference }) => {
      const { getDocument, GlobalWorkerOptions, OPS } = await import(reference + 'pdf.mjs');
      GlobalWorkerOptions.workerSrc = reference + 'pdf.worker.mjs';
      const options = {
        disableFontFace: true, useSystemFonts: false, useWasm: false,
        standardFontDataUrl: location.origin + reference + 'standard_fonts/',
      };
      async function readDocument(params, inspect) {
        const task = getDocument({ ...options, ...params, data: Uint8Array.from(bytes) });
        try { return await inspect(await (await task.promise).getPage(pageNumber)); }
        finally { await task.destroy(); }
      }

      const rgba = await readDocument({ isOffscreenCanvasSupported: false, isImageDecoderSupported: false }, async (pdfPage) => {
        const { fnArray, argsArray } = await pdfPage.getOperatorList();
        for (const [index, paint] of fnArray.entries()) {
          if (paint !== OPS.paintImageXObject) continue;
          const id = argsArray[index][0];
          const table = id.startsWith('g_') ? pdfPage.commonObjs : pdfPage.objs;
          const bitmap = await new Promise((resolve) => table.get(id, resolve));
          if (bitmap.width === rect.width && bitmap.height === rect.height && bitmap.data?.length === rect.width * rect.height * 4) {
            return Array.from(bitmap.data);
          }
        }
        throw new Error('No matching PDF image samples in the CPU display list.');
      });

      const displayed = await readDocument({}, async (pdfPage) => {
        const viewport = pdfPage.getViewport({ scale: 1 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        await pdfPage.render({ canvas, canvasContext: context, viewport, background: '#fff' }).promise;
        return context.getImageData(rect.x, viewport.height - rect.y - rect.height, rect.width, rect.height).data;
      });
      const image = await createImageBitmap(new Blob([Uint8Array.from(png)], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = rect.width;
      canvas.height = rect.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0);
      image.close();
      const saved = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let changed = 0, maximum = 0;
      for (let channel = 0; channel < displayed.length; channel++) {
        const difference = Math.abs(displayed[channel] - saved[channel]);
        changed += Number(difference > 0);
        maximum = Math.max(maximum, difference);
      }
      return { rgba, painted: { samples: displayed.length, changed, maximum } };
    }, { bytes: [...bytes], pageNumber, rect, png: [...png], reference });
  } finally { await page.unroute('**' + reference + '**'); }
}

async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(await file.failure()).toBeNull();
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

for (const { locale, variant, viewport } of [
  { locale: 'en', variant: 'jfif', viewport: { width: 1440, height: 1000 } },
  { locale: 'ar', variant: 'adobe-rgb', viewport: { width: 1920, height: 1080 } },
]) {
  test(`reconstructs a masked JPEG in the ${locale} desktop reader`, async ({ page, baseURL }, proof) => {
    test.setTimeout(80_000);
    const messages = locale === 'en' ? {} : JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url))).messages;
    const t = (label) => messages[label] ?? label;
    const input = await embeddedMaskedJpegFixture({ variant });
    const origin = new URL(baseURL).origin;
    const other = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) other.push(url.href);
    });
    await page.setViewportSize(viewport);
    await page.goto(toolHref('extract-images-from-pdf', locale));
    await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles({
      name: 'Masked field photograph.pdf', mimeType: 'application/pdf', buffer: Buffer.from(input.bytes),
    });
    const dialog = page.locator('dialog.embedded-image-dialog[open]');
    await expect(dialog).toHaveAccessibleName(t('Extract embedded images'));
    await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const list = dialog.getByRole('region', { name: t('Images on this page'), exact: true });
    await list.getByText(t('PNG with transparency'), { exact: true }).click();
    await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', input.width);
    await expect(dialog.locator('.page-image-paper')).toHaveAttribute('data-transparency', 'true');
    const png = await download(page, action(dialog, t('Download PNG')));
    expect(png.name).toMatch(/\.png$/u);
    const pixels = readEmbeddedRgbaPng(png.bytes);
    expect([pixels.width, pixels.height]).toEqual([input.width, input.height]);
    expect(pixels.rgba.filter((_, index) => index % 4 === 3)).toEqual(Buffer.from(input.alpha));
    const expected = await referencePixels(page, input, png.bytes);
    expect(pixels.rgba).toEqual(Buffer.from(expected.rgba));
    expect(expected.painted.maximum).toBeLessThanOrEqual(2);
    expect(other).toEqual([]);
    await writeFile(proof.outputPath(`masked-jpeg-${locale}.png`), png.bytes);
    await writeFile(proof.outputPath(`masked-jpeg-${locale}-source.pdf`), input.bytes);
    await writeFile(proof.outputPath(`masked-jpeg-${locale}-appearance.json`), JSON.stringify(expected.painted, null, 2));
    await page.screenshot({ path: proof.outputPath(`masked-jpeg-${locale}-dialog.png`) });

    await list.getByText(t('Stored JPEG'), { exact: true }).first().click();
    expect((await download(page, action(dialog, t('Download JPEG')))).bytes).toEqual(Buffer.from(input.opaqueJpegs[0]));
  });
}
