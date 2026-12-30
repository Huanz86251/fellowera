import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { baseToolCopy } from '../../src/app/tool-copy.js';
import { toolHref } from '../../src/app/web-locales.js';
import {
  embeddedImageCcittPngFixture, embeddedImageFixture, embeddedImageGrayJpegFixture, embeddedImageOpaqueGrayPngFixture, embeddedImageOpaquePngFixture,
  embeddedImagePackedGrayPngFixture, embeddedImagePngFixture,
} from '../pdf-embedded-images-fixture.mjs';
import { readEmbeddedRgbPng, readEmbeddedRgbaPng } from '../embedded-png-readback.mjs';

const task = 'extract-images-from-pdf';
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const input = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const title = 'Extract embedded images';
const physical = 'Physical page to check';

async function download(page, trigger) {
  // WebKit on Linux substitutes underscores for spaces. Check the exact name
  // the app requested as well as the browser's resulting suggestion.
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  if (webkit) await page.evaluate(() => {
    window.requestedImageDownload = undefined;
    document.addEventListener('click', function readName(event) {
      if (!(event.target instanceof HTMLAnchorElement) || !event.target.download) return;
      window.requestedImageDownload = event.target.download;
      document.removeEventListener('click', readName, true);
    }, true);
  });
  const [file] = await Promise.all([page.waitForEvent('download'), trigger.click()]);
  expect(await file.failure()).toBeNull();
  const name = webkit ? await page.evaluate(() => window.requestedImageDownload) : file.suggestedFilename();
  if (webkit) {
    expect(name).toBeTruthy();
    expect([name, name.replaceAll(' ', '_')]).toContain(file.suggestedFilename());
  }
  return { bytes: await readFile(await file.path()), name };
}

function preview(dialog) {
  return expect(dialog.getByRole('img')).toHaveJSProperty('complete', true);
}

for (const [locale, width, height, pageTwo] of [['en', 1440, 1000, '2'], ['ar', 1920, 1080, '٢']]) {
  test(`extracts a stored JPEG from the ${locale} desktop guide`, async ({ page, baseURL }, evidence) => {
    test.setTimeout(80_000);
    const messages = locale === 'en' ? {} : JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url))).messages;
    const t = (label) => messages[label] ?? label;
    const { bytes, jpegs } = await embeddedImageFixture();
    const original = input('Field photographs.pdf', bytes);
    const origin = new URL(baseURL).origin;
    const otherRequests = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) otherRequests.push(url.href);
    });
    await page.setViewportSize({ width, height });
    await page.goto(toolHref(task, locale));
    await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(original);
    const dialog = page.locator('dialog.embedded-image-dialog[open]');
    await expect(dialog).toHaveAccessibleName(t(title));
    await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const pageField = dialog.getByRole('textbox', { name: t(physical), exact: true });
    await expect(pageField).toBeFocused();
    await preview(dialog);
    const image = dialog.getByRole('img');
    await expect(image).toHaveJSProperty('naturalWidth', 96);
    const choices = dialog.getByRole('region', { name: t('Images on this page'), exact: true });
    await expect(choices.getByRole('button')).toHaveCount(2);
    await choices.getByRole('button').nth(1).press('Enter');
    await expect(image).toHaveJSProperty('naturalWidth', 16);
    const display = await image.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height, fit: getComputedStyle(node).objectFit };
    });
    expect(display.width).toBeGreaterThan(300);
    expect(display.height).toBeGreaterThan(180);
    expect(display.fit).toBe('contain');
    const save = button(dialog, t('Download JPEG'));
    const selected = await download(page, save);
    expect(selected.name).toBe('Field photographs - page 1 - image 2.jpg');
    expect(selected.bytes).toEqual(Buffer.from(jpegs[1]));
    await writeFile(evidence.outputPath(`embedded-jpeg-${locale}.jpg`), selected.bytes);
    await page.screenshot({ path: evidence.outputPath(`embedded-jpeg-${locale}.png`) });

    await pageField.fill(pageTwo);
    await pageField.press('Enter');
    await expect(choices.getByRole('button')).toHaveCount(1);
    await expect(image).toHaveJSProperty('naturalWidth', 96);
    const shared = await download(page, save);
    expect(shared.name).toBe('Field photographs - page 2 - image 1.jpg');
    expect(shared.bytes).toEqual(Buffer.from(jpegs[0]));
    if (locale === 'en') {
      await button(dialog, 'Next preview page').click();
      await expect(button(dialog, 'Download image')).toBeDisabled();
      await expect(dialog.getByText('This page could not be checked for embedded images.', { exact: true })).toBeVisible();
      await button(dialog, 'Next preview page').click();
      await expect(dialog.getByText('This page has no supported images to extract.', { exact: true })).toBeVisible();
      await expect(button(dialog, 'Download image')).toBeDisabled();
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(button(page, t('Find PDF tools'))).toBeFocused();
    if (locale === 'en') {
      await page.getByLabel('Choose a local file', { exact: true }).setInputFiles(input('Other photographs.pdf', bytes));
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('Other photographs.pdf', { exact: true })).toBeVisible();
      await expect(pageField).toBeFocused();
      await expect(image).toHaveJSProperty('naturalWidth', 96);
      await page.keyboard.press('Escape');
      expect((await download(page, button(page, 'Download this PDF'))).bytes).toEqual(original.buffer);
    }
    expect(otherRequests).toEqual([]);
  });
}

test('exports a stored grayscale JPEG with unchanged bytes on desktop', async ({ page }) => {
  const { bytes, jpeg, width, height } = await embeddedImageGrayJpegFixture({ withPredictorParameters: true });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Grayscale scan.pdf', bytes));
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog.getByText('Stored JPEG', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', width);
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalHeight', height);
  const save = button(dialog, 'Download JPEG');
  await expect(save).toBeInViewport({ ratio: 1 });
  const saved = await download(page, save);
  expect(saved.name).toBe('Grayscale scan - page 1 - image 1.jpg');
  expect(saved.bytes).toEqual(Buffer.from(jpeg));
});

for (const [locale, viewportWidth, samples, fixture] of [
  ['ar', 1920, 'RGB', embeddedImageOpaquePngFixture],
  ['en', 1440, 'referenced RGB', () => embeddedImageOpaquePngFixture({ predictor: 15, indirect: true })],
  ['en', 1440, 'grayscale', embeddedImageOpaqueGrayPngFixture],
  ['en', 1440, 'packed grayscale', embeddedImagePackedGrayPngFixture],
]) test('exports stored ' + samples + ' scan pixels as an opaque PNG in the ' + locale + ' desktop reader',
  { tag: samples === 'referenced RGB' ? '@file-compat' : [] }, async ({ page }) => {
  const messages = locale === 'en' ? {} : JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url))).messages;
  const t = (label) => messages[label] ?? label;
  const { bytes, rgb, gray, width, height } = await fixture();
  const expectedRgb = Buffer.from(rgb ?? [...gray].flatMap((value) => [value, value, value]));
  await page.setViewportSize({ width: viewportWidth, height: 960 });
  await page.goto(toolHref(task, locale));
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(input('Opaque scan.pdf', bytes));
  const dialog = page.getByRole('dialog', { name: t(title), exact: true });
  await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
  const choices = dialog.getByRole('region', { name: t('Images on this page'), exact: true });
  await expect(choices.getByText('PNG', { exact: true })).toBeVisible();
  await expect(choices.getByText(t('PNG with transparency'), { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', width);
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalHeight', height);
  await expect(dialog.locator('.page-image-paper')).not.toHaveAttribute('data-transparency', 'true');
  const save = button(dialog, t('Download PNG'));
  await expect(save).toBeInViewport({ ratio: 1 });
  const saved = await download(page, save);
  expect(saved.name).toBe('Opaque scan - page 1 - image 1.png');
  expect(readEmbeddedRgbPng(saved.bytes)).toEqual({ width, height, rgb: expectedRgb });
  await page.keyboard.press('Escape');
  await expect(button(page, t('Find PDF tools'))).toBeFocused();
  expect((await download(page, button(page, t('Download this PDF')))).bytes).toEqual(Buffer.from(bytes));
});

for (const [locale, query, width] of [
  ['en', 'save one embedded image from a PDF', 1440],
  ['fr', 'extraire les images intégrées d’un PDF', 1920],
  ['de', 'eingebettete Bilder aus PDF extrahieren', 1440],
  ['ja', 'PDF内の画像を個別に保存', 1920],
  ['zh', '单独保存 PDF 中的一张内嵌图片', 1440],
  ['pt-br', 'extrair imagens incorporadas de um PDF', 1920],
  ['es-es', 'extraer imágenes incrustadas de un PDF', 1440],
  ['es-ar', 'guardar por separado una imagen incrustada en un PDF', 1920],
  ['it', 'estrarre immagini incorporate da un PDF', 1440],
  ['ko', 'PDF에 포함된 이미지 추출', 1920],
  ['nl', 'ingesloten afbeeldingen uit een PDF halen', 1440],
  ['ar', 'استخراج الصور المضمنة من PDF', 1920],
  ['zh-hant', '從 PDF 擷取內嵌圖片', 1440],
  ['pt-pt', 'extrair imagens incorporadas de um ficheiro PDF', 1920],
  ['pl', 'wyodrębnianie osadzonych obrazów z PDF', 1440],
  ['ru', 'извлечь встроенные изображения из PDF', 1920],
  ['tr', 'PDF’den gömülü görselleri çıkarma', 1440],
  ['vi', 'trích xuất ảnh nhúng từ PDF', 1920],
  ['id', 'ekstrak gambar tertanam dari PDF', 1440],
  ['ms-my', 'ekstrak imej terbenam daripada PDF', 1920],
  ['fil-ph', 'i-extract ang mga naka-embed na larawan mula sa PDF', 1440],
  ['th', 'แยกรูปที่ฝังอยู่ในไฟล์ PDF', 1920],
  ['uk', 'витягти вбудовані зображення з PDF', 1440],
  ['he', 'חילוץ תמונות מוטמעות מקובץ PDF', 1920],
  ['bn', 'PDF থেকে এম্বেড করা ছবি বের করুন', 1440],
  ['fa', 'استخراج تصاویر جاسازی‌شده از PDF', 1920],
  ['hi', 'PDF से एम्बेड की गई तस्वीरें निकालें', 1440],
  ['sw', 'toa picha zilizopachikwa kutoka kwenye PDF', 1920],
  ['ta', 'PDF-இல் உட்பொதிக்கப்பட்ட படங்களைப் பிரித்தெடுக்கவும்', 1440],
  ['ur', 'PDF سے ایمبیڈ کی گئی تصاویر نکالیں', 1920],
]) test('finds image-object extraction from a local desktop query in ' + locale, async ({ page, baseURL }, proof) => {
  test.setTimeout(70_000);
  const copy = locale === 'en' || locale === 'zh' ? baseToolCopy(locale) :
    JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url)));
  const t = (key, chinese) => copy.messages?.[key] ?? (locale === 'zh' ? chinese : key);
  const route = toolHref(task, locale);
  const { bytes, rgb, width: pixelsWide, height } = await embeddedImageOpaquePngFixture();
  await page.setViewportSize({ width, height: 960 });
  await page.goto(toolHref(null, locale));
  const home = page.getByRole('searchbox', { name: t('Search tools', '搜索工具'), exact: true });
  await home.fill(query);
  const hit = page.locator('.home-tool-results').getByRole('link').first();
  await expect(hit).toHaveAttribute('href', route, { timeout: 7000 });
  await home.press('Enter');
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  const landing = page.locator('.tool-landing');
  await expect(landing.getByRole('heading', { level: 1 })).toHaveText(copy.tools[task][0]);
  expect(await landing.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  if (process.env.STRATA_SAVE_EVIDENCE && ['de', 'zh'].includes(locale)) {
    await landing.screenshot({ path: proof.outputPath(locale + '-embedded-image-guide.png'), animations: 'disabled' });
  }
  await page.getByLabel(t('Choose PDF', '选择 PDF'), { exact: true }).setInputFiles(input('Embedded scan.pdf', bytes));
  const dialog = page.getByRole('dialog', { name: t(title, '提取内嵌图片'), exact: true });
  await preview(dialog);
  await page.keyboard.press('Escape');
  const launch = button(page, t('Find PDF tools', '查找 PDF 工具'));
  await expect(launch).toBeFocused();
  await launch.click();
  const finder = page.getByRole('dialog', { name: t('Find a PDF tool', '查找 PDF 工具'), exact: true });
  const search = finder.getByRole('combobox', { name: t('Search PDF tools', '搜索 PDF 工具'), exact: true });
  await search.fill(query);
  await expect(finder.getByRole('option').first()).toHaveAttribute('id', /-embedded-images$/u);
  await search.press('Enter');
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', pixelsWide);
  const save = button(dialog, t('Download PNG', '下载 PNG'));
  await expect(save).toBeInViewport({ ratio: 1 });
  const saved = await download(page, save);
  expect(readEmbeddedRgbPng(saved.bytes)).toEqual({ width: pixelsWide, height, rgb: Buffer.from(rgb) });
  await expect(page).toHaveURL(new URL(route, baseURL).href);
});

test('keeps the embedded JPEG action in the PDF Reader tool finder', async ({ page }) => {
  const { bytes } = await embeddedImageFixture();
  await page.goto(toolHref('pdf-viewer', 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Different photographs.pdf', bytes));
  const tool = button(page, 'Find PDF tools');
  await tool.click();
  const search = page.getByRole('combobox', { name: 'Search PDF tools' });
  await search.fill('extract embedded JPEG');
  await expect(page.getByRole('option', { name: title })).toBeVisible();
  await search.press('Enter');
  const dialog = page.locator('dialog.embedded-image-dialog[open]');
  await expect(dialog).toHaveAccessibleName(title);
  await preview(dialog);
  await page.keyboard.press('Escape');
  await expect(tool).toBeFocused();
});

test('keeps a certified original available from the embedded JPEG route', async ({ page }) => {
  const bytes = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Certified photographs.pdf', bytes));
  await expect(page.getByText('Embedded image extraction is unavailable for signed PDFs.', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: title })).toHaveCount(0);
  expect((await download(page, button(page, 'Download this PDF'))).bytes).toEqual(bytes);
});

test('recovers the selected JPEG after the embedded image worker stops', async ({ page }) => {
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    let failed = false;
    window.Worker = class extends BrowserWorker {
      constructor(url, options) {
        super(url, options);
        this.imageWorker = String(url).includes('embedded-images.worker');
      }
      postMessage(message, ...rest) {
        if (this.imageWorker && !failed && message.action === 'scan' && message.payload.page === 2) {
          failed = true;
          this.dispatchEvent(new ErrorEvent('error'));
          return;
        }
        super.postMessage(message, ...rest);
      }
    };
  });
  const { bytes, jpegs } = await embeddedImageFixture();
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Photographs to check.pdf', bytes));
  const dialog = page.locator('dialog.embedded-image-dialog[open]');
  const field = dialog.getByRole('textbox', { name: physical });
  await preview(dialog);
  await field.fill('2');
  await field.press('Enter');
  await expect(dialog.getByText('This page could not be checked for embedded images.', { exact: true })).toBeVisible();
  await field.fill('1');
  await field.press('Enter');
  await expect(button(dialog, 'Retry')).toBeVisible();
  await button(dialog, 'Retry').click();
  await expect(field).toBeFocused();
  await preview(dialog);
  expect((await download(page, button(dialog, 'Download JPEG'))).bytes).toEqual(Buffer.from(jpegs[0]));
});

test('keeps a JPEG that Chromium cannot preview out of the download action', async ({ page }) => {
  await page.addInitScript(() => {
    const create = URL.createObjectURL.bind(URL);
    let first = true;
    URL.createObjectURL = (value) => {
      if (value.type === 'image/jpeg' && first) {
        first = false;
        return create(new Blob(['unreadable picture'], { type: 'image/jpeg' }));
      }
      return create(value);
    };
  });
  const { bytes, jpegs } = await embeddedImageFixture();
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Photographs to check.pdf', bytes));
  const dialog = page.locator('dialog.embedded-image-dialog[open]');
  const save = button(dialog, 'Download JPEG');
  await expect(dialog.getByText('The selected image could not be opened.', { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await dialog.getByRole('region', { name: 'Images on this page' }).getByRole('button').nth(1).click();
  await preview(dialog);
  expect((await download(page, save)).bytes).toEqual(Buffer.from(jpegs[1]));
});

for (const { locale, viewport, predictor } of [
  { locale: 'en', viewport: { width: 1440, height: 1000 }, predictor: 1 },
  { locale: 'ar', viewport: { width: 1920, height: 1080 }, predictor: 12 },
]) {
  test(`rebuilds a transparent PNG in the ${locale} desktop reader`, { tag: locale === 'en' ? '@file-compat' : [] }, async ({ page, baseURL }, evidence) => {
    const messages = locale === 'en' ? {} : JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url))).messages;
    const t = (label) => messages[label] ?? label;
    const { bytes, jpegs, rgba, width, height } = await embeddedImagePngFixture({ predictor });
    const outside = [];
    const origin = new URL(baseURL).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await page.setViewportSize(viewport);
    await page.goto(toolHref(task, locale));
    await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(input('Field images.pdf', bytes));
    const dialog = page.locator('dialog.embedded-image-dialog[open]');
    await expect(dialog).toHaveAccessibleName(t(title));
    await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const choices = dialog.getByRole('region', { name: t('Images on this page'), exact: true });
    const rows = choices.getByRole('button');
    await expect(rows).toHaveCount(3);
    await expect(rows.first().getByText(t('Stored JPEG'), { exact: true })).toBeVisible();
    await expect(rows.nth(2).getByText(t('PNG with transparency'), { exact: true })).toBeVisible();
    await rows.nth(2).press('Enter');
    await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', width);
    await expect(dialog.locator('.page-image-paper')).toHaveAttribute('data-transparency', 'true');
    const delivery = button(dialog, t('Download PNG'));
    await expect(delivery).toBeEnabled();
    const png = await download(page, delivery);
    expect(png.name).toBe('Field images - page 1 - image 3.png');
    expect(readEmbeddedRgbaPng(png.bytes)).toEqual({ width, height, rgba: Buffer.from(rgba) });
    await writeFile(evidence.outputPath(`embedded-transparent-${locale}.png`), png.bytes);
    await page.screenshot({ path: evidence.outputPath(`embedded-transparent-${locale}-dialog.png`) });

    await rows.nth(1).press('Enter');
    await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', 16);
    await expect(dialog.locator('.page-image-paper')).not.toHaveAttribute('data-transparency', 'true');
    expect((await download(page, button(dialog, t('Download JPEG')))).bytes).toEqual(Buffer.from(jpegs[1]));
    await page.keyboard.press('Escape');
    await expect(button(page, t('Find PDF tools'))).toBeFocused();
    expect(outside).toEqual([]);
  });
}

test('keeps a newer JPEG selected when a transparent PNG reply arrives late', async ({ page }) => {
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    window.Worker = class extends BrowserWorker {
      constructor(url, options) {
        super(url, options);
        this.imageWorker = String(url).includes('embedded-images.worker');
        this.deliveries = 0;
      }
      postMessage(payload, ...options) {
        if (this.imageWorker && payload.action === 'load' && ++this.deliveries === 2) {
          this.addEventListener('message', (event) => {
            if (event.data.id === payload.id && !event.data.progress) window.releasedImageFormat = event.data.value?.format;
          });
          window.releaseImageLoad = () => super.postMessage(payload, ...options);
          return;
        }
        super.postMessage(payload, ...options);
      }
    };
  });
  const { bytes, jpegs } = await embeddedImagePngFixture();
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Field images.pdf', bytes));
  const dialog = page.locator('dialog.embedded-image-dialog[open]');
  const choices = dialog.getByRole('region', { name: 'Images on this page' }).getByRole('button');
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', 96);
  await choices.nth(2).click();
  await page.waitForFunction(() => typeof window.releaseImageLoad === 'function');
  await choices.nth(1).click();
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', 16);
  await page.evaluate(() => window.releaseImageLoad());
  await page.waitForFunction(() => window.releasedImageFormat === 'png');
  const saved = await download(page, button(dialog, 'Download JPEG'));
  expect(saved.name).toMatch(/image 2\.jpg$/u);
  expect(saved.bytes).toEqual(Buffer.from(jpegs[1]));
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', 16);
});

test('stops a superseded Group 4 decode on desktop', async ({ page }, evidence) => {
  test.setTimeout(65_000);
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    window.Worker = class extends BrowserWorker {
      constructor(url, options) {
        super(url, options);
        this.imageWorker = String(url).includes('embedded-images.worker');
      }

      postMessage(payload, ...options) {
        super.postMessage(payload, ...options);
        if (!this.imageWorker || payload.action !== 'load' || this.firstLoad) return;
        this.firstLoad = payload.id;
        this.addEventListener('message', ({ data }) => {
          if (data.id !== this.firstLoad || data.progress) return;
          window.group4FirstReply = { error: data.error?.name, format: data.value?.format ?? null };
        });
        queueMicrotask(() => {
          document.querySelector('dialog.embedded-image-dialog[open] [aria-label="Next preview page"]').click();
        });
      }
    };
  });
  const { bytes, gray, width, height, jpeg } = await embeddedImageCcittPngFixture({ large: true });
  await page.setViewportSize({ width: 1920, height: 960 });
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Archive scan.pdf', bytes));
  const dialog = page.locator('dialog.embedded-image-dialog[open]');
  await expect(dialog.getByRole('textbox', { name: physical, exact: true })).toHaveValue('2');
  await page.waitForFunction(() => window.group4FirstReply);
  expect(await page.evaluate(() => window.group4FirstReply)).toEqual({ error: 'AbortError', format: null });
  const selected = await download(page, button(dialog, 'Download JPEG'));
  expect(selected.bytes).toEqual(Buffer.from(jpeg));

  await button(dialog, 'Previous preview page').click();
  await expect(dialog.getByRole('img')).toHaveJSProperty('naturalWidth', width);
  const pngButton = button(dialog, 'Download PNG');
  await expect(pngButton).toBeInViewport({ ratio: 1 });
  if (process.env.STRATA_SAVE_EVIDENCE) {
    await dialog.screenshot({ path: evidence.outputPath('retry-group4-switch.png'), animations: 'disabled' });
  }
  const saved = await download(page, pngButton);
  expect(saved.name).toBe('Archive scan - page 1 - image 1.png');
  const restored = readEmbeddedRgbPng(saved.bytes);
  expect([restored.width, restored.height]).toEqual([width, height]);
  for (let channel = 0; channel < 3; channel++) {
    expect(restored.rgb.filter((_, index) => index % 3 === channel)).toEqual(Buffer.from(gray));
  }
  await page.keyboard.press('Escape');
  await expect(button(page, 'Find PDF tools')).toBeFocused();
});

test('keeps the original available when a Group 4 image is incomplete', async ({ page }) => {
  const { bytes, jpeg } = await embeddedImageCcittPngFixture();
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const objects = document.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const [ref] = objects.values();
  const image = document.context.lookup(ref);
  const truncated = image.getContents().subarray(0, Math.floor(image.getContents().length / 2));
  document.context.assign(ref, PDFRawStream.of(image.dict.clone(), truncated));
  const original = Buffer.from(await document.save());
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Incomplete scan.pdf', original));
  const dialog = page.locator('dialog.embedded-image-dialog[open]');
  await expect(dialog.getByText('The selected image could not be opened.', { exact: true })).toBeVisible();
  await expect(button(dialog, 'Download PNG')).toBeDisabled();
  await expect(dialog.getByRole('img')).toHaveCount(0);
  await button(dialog, 'Next preview page').click();
  expect((await download(page, button(dialog, 'Download JPEG'))).bytes).toEqual(Buffer.from(jpeg));
  await page.keyboard.press('Escape');
  expect((await download(page, button(page, 'Download this PDF'))).bytes).toEqual(original);
});

test('downloads the same transparent PNG after compressing and reopening the PDF', async ({ page }, evidence) => {
  const { bytes, rgba, width, height } = await embeddedImagePngFixture();
  await page.goto(toolHref('compress-pdf', 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input('Field images.pdf', bytes));
  const compression = page.getByRole('dialog', { name: 'Compress PDF', exact: true });
  await expect(compression.getByRole('radio', { name: 'Balanced', exact: true })).toBeChecked();
  await button(compression, 'Prepare preview').click();
  const result = await download(page, button(compression, 'Download compressed PDF'));
  expect(result.bytes.byteLength).toBeLessThan(bytes.byteLength);
  await writeFile(evidence.outputPath('transparent-compressed.pdf'), result.bytes);
  const copy = await PDFDocument.load(result.bytes, { updateMetadata: false, throwOnInvalidObject: true });
  const key = PDFName.of;
  const resources = copy.getPage(0).node.Resources().lookup(key('XObject'));
  const masked = resources.values().map((ref) => copy.context.lookup(ref)).find((image) => image.dict?.has(key('SMask')));
  expect(masked.dict.lookup(key('DecodeParms')).lookup(key('Predictor')).asNumber()).toBe(15);

  await page.goto(toolHref(task, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(input(result.name, result.bytes));
  const dialog = page.locator('dialog.embedded-image-dialog[open]');
  const images = dialog.getByRole('region', { name: 'Images on this page' }).getByRole('button');
  await expect(images).toHaveCount(3);
  await images.nth(2).getByText('PNG with transparency', { exact: true }).click();
  const png = await download(page, button(dialog, 'Download PNG'));
  expect(readEmbeddedRgbaPng(png.bytes)).toEqual({ width, height, rgba: Buffer.from(rgba) });
  await writeFile(evidence.outputPath('png-after-pdf-compression.png'), png.bytes);
});
