import { expect, test } from '@playwright/test';
import { srgbProfile } from '../../src/pdf/archive/srgb.js';
import { readFile } from 'node:fs/promises';
import { alphaPng, apng, mirroredWebp, profiledWebp, turnedPng, webpWithOrientation } from '../image-conversion-fixture.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const directory = (page) => page.locator('section[aria-labelledby="tool-group-converters"]');
const tool = (page) => page.getByRole('dialog', { name: 'Image Converter', exact: true });
const format = (page) => tool(page).getByLabel('Output format');
const edge = (page) => tool(page).getByLabel('Maximum image edge in pixels');
const quality = (page) => tool(page).getByLabel('Image quality (%)');

async function choose(page, trigger, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()]);
  await chooser.setFiles(file);
}

async function open(page, file = alphaPng) {
  await page.goto('./image-converter-en.html');
  await choose(page, button(page, 'Choose image'), file);
  await expect(format(page)).toBeFocused();
}

async function download(page, output, artifact, testInfo, dimensions = '32 × 16 px') {
  await format(page).selectOption(output);
  await button(tool(page), 'Convert image').click();
  await expect(tool(page).getByRole('status')).toContainText(dimensions);
  const [file] = await Promise.all([page.waitForEvent('download'), button(tool(page), 'Download image').click()]);
  if (process.env.STRATA_SAVE_EVIDENCE) await file.saveAs(testInfo.outputPath(artifact));
  return { name: file.suggestedFilename(), buffer: await readFile(await file.path()) };
}

async function pixels(page, buffer, mimeType) {
  return page.evaluate(async ({ bytes, type }) => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type }));
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      return [1, 3, 5, 7].map((part) => [...context.getImageData(
        Math.floor(bitmap.width * part / 8), Math.floor(bitmap.height / 2), 1, 1,
      ).data]);
    } finally { bitmap.close(); }
  }, { bytes: [...buffer], type: mimeType });
}

test('opens the registered image tool from the navigation and converts, downloads and reopens image bytes', async ({ page }, testInfo) => {
  await page.goto('./en.html');
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('link', { name: 'All tools', exact: true }).click();
  await page.locator('.tool-directory-index').getByRole('link', { name: 'Converters', exact: true }).click();
  await expect(page).toHaveURL(/\/en\.html#tool-group-converters$/);
  await expect(directory(page).getByRole('heading', { name: 'Converters', exact: true })).toBeInViewport();
  await directory(page).getByRole('link', { name: 'Image Converter', exact: true }).click();
  await expect(page).toHaveURL(/\/image-converter-en\.html$/);
  await choose(page, button(page, 'Choose image'), alphaPng);
  const webp = await download(page, 'webp', 'converted.webp', testInfo);
  expect(webp.name).toBe('opacity-converted.webp');
  expect(webp.buffer.toString('ascii', 0, 4)).toBe('RIFF');
  expect(webp.buffer.toString('ascii', 8, 12)).toBe('WEBP');
  expect((await pixels(page, webp.buffer, 'image/webp')).map((pixel) => pixel[3])).toEqual([0, 64, 128, 255]);

  const longStem = '港' + '𐐷'.repeat(61);
  await choose(page, button(tool(page), 'Choose another image'), { ...webp, name: longStem + '.webp', mimeType: 'image/webp' });
  await expect(button(tool(page), 'Download image')).toBeDisabled();
  const png = await download(page, 'png', 'reopened.png', testInfo);
  expect(png.name).toBe('港' + '𐐷'.repeat(55) + '-converted.png');
  expect(png.buffer.readUInt32BE(16)).toBe(32);
  expect(png.buffer.readUInt32BE(20)).toBe(16);
  expect((await pixels(page, png.buffer, 'image/png')).map((pixel) => pixel[3])).toEqual([0, 64, 128, 255]);
  const jpeg = await download(page, 'jpeg', 'white.jpg', testInfo);
  expect(jpeg.buffer.subarray(0, 3)).toEqual(Buffer.from([255, 216, 255]));
  const channels = await pixels(page, jpeg.buffer, 'image/jpeg');
  expect(channels.map((pixel) => pixel[3])).toEqual([255, 255, 255, 255]);
  expect(Math.min(...channels[0].slice(0, 3))).toBeGreaterThan(245);
  await button(tool(page), 'Close dialog').click();
  await expect(button(page, 'Open file')).toHaveCount(0);
  await choose(page, button(page, 'Choose image'), alphaPng);
  await expect(tool(page)).toContainText('opacity.png');
});

test('validates optional image settings and reopens a resized copy from the real worker', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page);
  const convert = button(tool(page), 'Convert image');
  const downloadImage = button(tool(page), 'Download image');
  await expect(edge(page)).toHaveAttribute('placeholder', 'Blank keeps size');
  await expect(quality(page)).toHaveCount(0);
  await edge(page).fill('4097');
  await expect(edge(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(edge(page)).toHaveAccessibleDescription('Enter a whole number from 1 to 4,096, or leave it blank.');
  await expect(convert).toBeDisabled();

  await edge(page).fill('１６');
  const png = await download(page, 'png', 'resized.png', testInfo, '16 × 8 px');
  expect(png.buffer.readUInt32BE(16)).toBe(16);
  expect(png.buffer.readUInt32BE(20)).toBe(8);
  expect((await pixels(page, png.buffer, 'image/png')).map((pixel) => pixel[3])).toEqual([0, 64, 128, 255]);

  await format(page).selectOption('jpeg');
  await expect(downloadImage).toBeDisabled();
  await expect(quality(page)).toHaveAttribute('placeholder', '86');
  await quality(page).fill('0');
  await expect(quality(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(convert).toBeDisabled();
  await quality(page).fill('70');
  const jpeg = await download(page, 'jpeg', 'resized-quality-70.jpg', testInfo, '16 × 8 px');
  expect(jpeg.buffer.subarray(0, 3)).toEqual(Buffer.from([255, 216, 255]));
  const channels = await pixels(page, jpeg.buffer, 'image/jpeg');
  expect(channels.map((pixel) => pixel[3])).toEqual([255, 255, 255, 255]);
  expect(Math.min(...channels[0].slice(0, 3))).toBeGreaterThan(245);

  await edge(page).fill('48');
  await expect(downloadImage).toBeDisabled();
  await quality(page).fill('');
  await convert.click();
  await expect(tool(page).getByRole('status')).toContainText('32 × 16 px');
});

test('reports the requested image download inside the converter when the browser declines it', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, acceptDownloads: false });
  try {
    const page = await context.newPage();
    await open(page, { ...alphaPng, name: 'Quay Q3 - سجل.png' });
    await format(page).selectOption('webp');
    await button(tool(page), 'Convert image').press('Enter');
    const status = tool(page).getByRole('status');
    await expect(status).toContainText('32 × 16 px');
    const action = button(tool(page), 'Download image');
    const [file] = await Promise.all([page.waitForEvent('download'), action.press('Enter')]);
    const name = 'Quay Q3 - سجل-converted.webp';
    expect(file.suggestedFilename()).toBe(name);
    expect(await file.failure()).not.toBeNull();
    const notice = status.locator('.image-download-notice');
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText(`Download requested for ${name}. Check your browser downloads.`);
    await expect(notice.locator('bdi')).toHaveText(name);
    await expect(action).toBeFocused();
    await expect(action).toBeEnabled();
    await edge(page).fill('16');
    await expect(action).toBeDisabled();
    await expect(notice).toHaveCount(0);
  } finally { await context.close(); }
});

test('bakes PNG and WebP orientation into resized downloads once on a narrow screen', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await open(page, turnedPng);
  await edge(page).fill('28');
  const first = await download(page, 'png', 'rotated.png', testInfo, '16 × 28 px');
  const rotated = await pixels(page, first.buffer, 'image/png');
  expect(rotated[0]).toEqual([25, 25, 232, 255]);
  expect(rotated[3]).toEqual([235, 25, 25, 255]);

  await choose(page, button(tool(page), 'Choose another image'), mirroredWebp);
  await expect(button(tool(page), 'Download image')).toBeDisabled();
  await edge(page).fill('28');
  const second = await download(page, 'png', 'mirrored.png', testInfo, '28 × 16 px');
  const mirrored = await pixels(page, second.buffer, 'image/png');
  expect(mirrored[0]).toEqual([231, 231, 25, 255]);
  expect(mirrored[3]).toEqual([25, 25, 232, 255]);
});

test('loads the local WebP color reader on demand and preserves the mirror if it is unavailable', async ({ page, baseURL }, testInfo) => {
  const requests = [];
  await page.route(/qcms_bg(?:-[\w-]+)?\.wasm(?:\?|$)/u, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('import')) return route.continue();
    requests.push(url.origin);
    if (requests.length === 1) return route.fulfill({ status: 503, body: '' });
    return route.continue();
  });
  await open(page);
  await download(page, 'png', 'plain.png', testInfo);
  expect(requests).toEqual([]);
  for (const name of ['native', 'managed']) {
    await choose(page, button(tool(page), 'Choose another image'), profiledWebp(srgbProfile()));
    const result = await download(page, 'png', name + '.png', testInfo, '56 × 32 px');
    const colors = await pixels(page, result.buffer, 'image/png');
    expect(colors[0][0]).toBeGreaterThan(220);
    expect(colors[0][2]).toBeLessThan(35);
    expect(colors[3][2]).toBeGreaterThan(220);
  }
  const { origin } = new URL(baseURL);
  expect(requests).toEqual([origin, origin]);
});

test('requires static inputs on a phone and keeps the converted output tied to the current file', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('./en.html');
  const navigation = page.getByRole('navigation', { name: 'Workspaces' });
  await navigation.locator('summary').filter({ hasText: /^Tools$/u }).click();
  await navigation.getByRole('link', { name: 'All tools', exact: true }).click();
  await page.locator('.tool-directory-index').getByRole('link', { name: 'Converters', exact: true }).click();
  await expect(page).toHaveURL(/\/en\.html#tool-group-converters$/);
  await directory(page).getByRole('link', { name: 'Image Converter', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Image Converter', exact: true })).toBeVisible();
  await choose(page, button(page, 'Choose image'), apng);
  const convert = button(tool(page), 'Convert image');
  await convert.press('Enter');
  await expect(tool(page).getByRole('alert')).toContainText('Animated images are unsupported.');
  await expect(convert).toBeFocused();
  await expect(button(tool(page), 'Download image')).toBeDisabled();
  await choose(page, button(tool(page), 'Choose another image'), webpWithOrientation(9));
  await edge(page).press('Enter');
  await expect(tool(page).getByRole('alert')).toContainText('unsupported rotation or mirror setting');
  await expect(edge(page)).toBeFocused();
  await expect(button(tool(page), 'Download image')).toBeDisabled();
  const bounds = await tool(page).boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320);
});

test('stops the native image worker on a setting change or Stop and ignores late results during retry', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    const jobs = window.converterJobs = { created: 0, terminated: 0, deliver: {} };
    window.Worker = class extends NativeWorker {
      constructor(source, options) {
        super(source, options);
        this.converter = new URL(source, location.href).pathname.split('/').at(-1).startsWith('image-conversion.worker');
        if (!this.converter) return;
        const id = ++jobs.created;
        this.addEventListener('message', (event) => {
          if (!event.data?.value || jobs.deliver[id]) return;
          event.stopImmediatePropagation();
          jobs.deliver[id] = () => this.dispatchEvent(new MessageEvent('message', { data: event.data }));
        });
      }
      terminate() {
        if (this.converter) jobs.terminated++;
        return super.terminate();
      }
    };
  });
  await open(page);
  const convert = button(tool(page), 'Convert image');
  const downloadImage = button(tool(page), 'Download image');
  const status = tool(page).getByRole('status');
  async function start(job) {
    await convert.click();
    await page.waitForFunction((id) => Boolean(window.converterJobs.deliver[id]), job);
  }
  const deliver = (job) => page.evaluate((id) => window.converterJobs.deliver[id](), job);

  await format(page).selectOption('webp');
  await start(1);
  await deliver(1);
  await expect(status).toContainText('32 × 16 px');
  const [first] = await Promise.all([page.waitForEvent('download'), downloadImage.click()]);
  if (process.env.STRATA_SAVE_EVIDENCE) await first.saveAs(testInfo.outputPath('before.webp'));

  await edge(page).fill('16');
  await quality(page).fill('70');
  await expect(status).toBeEmpty();
  await expect(downloadImage).toBeDisabled();
  await start(2);
  await edge(page).fill('8');
  await expect(status).toHaveText('Conversion stopped.');
  await expect(edge(page)).toBeFocused();
  await edge(page).fill('');
  await edge(page).fill('8');
  await expect(status).toHaveText('Conversion stopped.');
  await expect(downloadImage).toBeDisabled();

  await start(3);
  await format(page).focus();
  await format(page).selectOption('png');
  await expect(status).toHaveText('Conversion stopped.');
  await expect(format(page)).toBeFocused();
  await format(page).selectOption('webp');
  await expect(status).toHaveText('Conversion stopped.');

  await start(4);
  await button(tool(page), 'Stop').click();
  await expect(status).toHaveText('Conversion stopped.');
  await expect(convert).toBeFocused();
  await expect(downloadImage).toBeDisabled();
  await expect(format(page)).toHaveValue('webp');
  await expect(edge(page)).toHaveValue('8');
  await expect(quality(page)).toHaveValue('70');
  expect(await page.evaluate(() => window.converterJobs.terminated)).toBeGreaterThanOrEqual(4);

  await start(5);
  for (const job of [2, 3, 4]) await deliver(job);
  await expect(status).toHaveText('Converting image…');
  await expect(downloadImage).toBeDisabled();
  await deliver(5);
  await expect(status).toContainText('8 × 4 px');
  const [download] = await Promise.all([page.waitForEvent('download'), downloadImage.click()]);
  expect(download.suggestedFilename()).toBe('opacity-converted.webp');
  if (process.env.STRATA_SAVE_EVIDENCE) await download.saveAs(testInfo.outputPath('retry.webp'));
  expect(await page.evaluate(() => window.converterJobs.created)).toBe(5);
});

test('keeps the image conversion stopped until a fresh Enter after keyboard Stop', async ({ page }) => {
  let firstRequest;
  let workerRequests = 0;
  await page.context().route(/\/image-conversion\.worker[.-]/u, (route) => {
    if (++workerRequests === 1) { firstRequest = route; return; }
    return route.continue();
  });
  await open(page);
  const convert = button(tool(page), 'Convert image');
  const stop = button(tool(page), 'Stop');
  const downloadImage = button(tool(page), 'Download image');
  const status = tool(page).getByRole('status');

  await convert.press('Space');
  await expect.poll(() => workerRequests).toBe(1);
  await edge(page).focus();
  await page.keyboard.press('Tab');
  await expect(stop).toBeFocused();
  await page.keyboard.down('Enter');
  try {
    await expect(status).toHaveText('Conversion stopped.');
    await expect(convert).toBeFocused();
    await firstRequest.abort().catch(() => {});
    await page.keyboard.down('Enter');
  } finally {
    await page.keyboard.up('Enter');
  }

  await expect(status).toHaveText('Conversion stopped.');
  await expect(convert).toBeFocused();
  await expect(downloadImage).toBeDisabled();
  expect(workerRequests).toBe(1);
  await page.keyboard.press('Enter');
  await expect(status).toContainText('32 × 16 px');
  await expect(downloadImage).toBeEnabled();
  expect(workerRequests).toBe(2);
});
