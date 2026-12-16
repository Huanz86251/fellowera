import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { editPageImages } from '../../src/pdf/edit/page-images.js';
import { pageImageFixture, replacementPng } from '../pdf-image-edit-fixture.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const canvas = (page) => page.locator('.edit-sheet');
const objects = (page) => page.getByRole('group', { name: 'Editable images on this page' });
const option = (page, number) => objects(page).getByRole('button', { name: new RegExp('^Image ' + number + ' ') });
const evidence = process.env.STRATA_IMAGE_EVIDENCE;

async function open(page, bytes) {
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'Field report.pdf', mimeType: 'application/pdf', buffer: bytes,
  });
  await button(page, 'Edit PDF').click();
  await expect(canvas(page).locator('img')).toBeVisible({ timeout: 15_000 });
}

async function download(page, name) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const bytes = await readFile(await file.path());
  if (evidence) await writeFile(join(evidence, name), bytes);
  return bytes;
}

const savedImages = (bytes, index = 0) => editPageImages({ file: new Blob([bytes]), pageIndex: index });

test('replaces an original image from the Arabic public route and preserves its other uses', async ({ browser, baseURL }, run) => {
  test.setTimeout(60_000);
  const task = 'replace-image-in-pdf';
  const { messages, tools } = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url)));
  const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (_, name) => values[name]);
  const number = new Intl.NumberFormat('ar');
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const outside = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) outside.push(url.href);
    });
    await page.goto(toolHref('pdf-editor', 'ar'));
    const related = page.locator('.tool-related').getByRole('link', { name: tools[task][0], exact: true });
    await expect(related).toHaveAttribute('href', toolHref(task, 'ar'));
    await related.tap();
    const source = await pageImageFixture();
    await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles({ name: 'Field report.pdf', mimeType: 'application/pdf', buffer: source });
    const panel = page.getByRole('region', { name: t('Page images'), exact: true });
    const list = panel.getByRole('group', { name: t('Editable images on this page'), exact: true });
    await expect(list.getByRole('button')).toHaveCount(2, { timeout: 25_000 });
    await expect(panel).toHaveAttribute('dir', 'rtl');
    await expect(button(canvas(page), t('Image {order}', { order: number.format(1) }))).toBeVisible();
    await list.getByRole('button').first().tap();
    const replace = button(panel, t('Replace in place'));
    const dialog = page.getByRole('dialog', { name: t('Replace a page image'), exact: true });
    const input = dialog.getByLabel(t('Choose an image'), { exact: true });
    await replace.tap();
    await expect(dialog).toHaveAttribute('dir', 'rtl');
    await expect(button(dialog, t('Choose an image'))).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(replace).toBeFocused();
    await replace.tap();
    await input.setInputFiles({ name: 'Revised chart.png', mimeType: 'image/png', buffer: replacementPng });
    await expect(dialog.getByAltText(t('Adjusted image preview'))).toBeVisible({ timeout: 20_000 });
    expect(await dialog.evaluate((item) => item.scrollWidth - item.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: run.outputPath('ar-replacement-320.png') });
    await button(dialog, t('Apply replacement')).tap();
    await expect(dialog).toHaveCount(0);
    await expect(list.getByRole('button').first()).toContainText(`${number.format(6)} × ${number.format(6)} px`, { timeout: 20_000 });
    const [result] = await Promise.all([page.waitForEvent('download'), button(page, t('Download PDF')).tap()]);
    const output = run.outputPath('ar-image-replacement.pdf');
    await result.saveAs(output);
    await writeFile(run.outputPath('ar-image-source.pdf'), source);
    const written = await readFile(output);
    const original = await savedImages(source);
    const updated = await savedImages(written);
    expect(updated.images[0].pixels).toEqual([6, 6]);
    expect(updated.images[1]).toEqual(original.images[1]);
    expect(await savedImages(written, 1)).toEqual(await savedImages(source, 1));
    expect(outside).toEqual([]);
  } finally { await context.close(); }
});

test('retries a failed original image scan and opens the same task on replacement intake', async ({ page, baseURL }) => {
  test.setTimeout(65_000);
  const route = toolHref('replace-image-in-pdf', 'en');
  const source = await pageImageFixture();
  let refused = 0;
  await page.route(/\/assets\/page-images\.worker-[^/]+\.js$/u, (request) => {
    if (refused) return request.continue();
    refused++;
    return request.abort('failed');
  });
  await page.goto(route);
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({ name: 'First report.pdf', mimeType: 'application/pdf', buffer: source });
  const panel = page.getByRole('region', { name: 'Page images', exact: true });
  await expect(panel.getByRole('alert')).toContainText('The page images could not be read. Try the scan again.', { timeout: 25_000 });
  await expect(button(panel, 'Insert a new image')).toHaveCount(0);
  await button(panel, 'Retry image scan').click();
  await expect(objects(page).getByRole('button')).toHaveCount(2, { timeout: 25_000 });
  expect(refused).toBe(1);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page, 'Open file').click()]);
  await picker.setFiles({ name: 'Second report.pdf', mimeType: 'application/pdf', buffer: source });
  await expect(page).toHaveURL(new URL(route, baseURL).href);
  await expect(page.getByRole('heading', { name: 'Second report', exact: true })).toBeVisible();
  await expect(objects(page).getByRole('button')).toHaveCount(2, { timeout: 25_000 });
  await page.goto(route);
  const signed = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-review.pdf', import.meta.url));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({ name: 'Certified report.pdf', mimeType: 'application/pdf', buffer: signed });
  await expect(page.getByRole('alert')).toContainText(/signature|signed PDF|signer/i, { timeout: 25_000 });
  await expect(panel).toHaveCount(0);
});

test('edits a reused original image in place and undoes consecutive changes before saving a real PDF', async ({ page }) => {
  test.setTimeout(65_000);
  const bytes = await pageImageFixture();
  if (evidence) await writeFile(join(evidence, 'source.pdf'), bytes);
  const requests = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) requests.push([request.url(), request.method()]);
  });
  await open(page, bytes);
  await (await editorPdfTool(page, 'Edit page images')).click();
  await expect(objects(page).getByRole('button')).toHaveCount(2);
  const first = button(canvas(page), 'Image 1');
  await first.click();
  const before = await first.boundingBox();
  await first.press('Shift+ArrowRight');
  await expect.poll(async () => (await first.boundingBox())?.x ?? 0).toBeCloseTo(before.x + before.width * 10 / 224, 0);
  const corners = canvas(page).getByRole('button', { name: /^Resize image from/ });
  await expect(corners).toHaveCount(4);
  const upper = button(canvas(page), 'Resize image from top left');
  await upper.press('Shift+ArrowLeft');
  await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeCloseTo(before.width * 234 / 224, 0);
  await expect(upper).toBeFocused();
  const widened = await first.boundingBox();
  await button(page, 'Rotate right').click();
  await expect.poll(async () => (await first.boundingBox())?.height ?? 0).toBeGreaterThan(widened.width - 2);

  await button(page, 'Replace in place').click();
  const replacement = page.getByRole('dialog', { name: 'Replace a page image' });
  await replacement.getByLabel('Choose an image').setInputFiles({ name: 'Revised chart.png', mimeType: 'image/png', buffer: replacementPng });
  await expect(replacement.getByAltText('Adjusted image preview')).toBeVisible();
  await button(replacement, 'Apply replacement').click();
  await expect(replacement).toHaveCount(0);
  await expect(option(page, 1)).toContainText('6 × 6 px');
  if (evidence) await page.screenshot({ path: join(evidence, 'image-tools.png'), animations: 'disabled' });
  for (let index = 0; index < 4; index++) {
    await button(page, 'Undo PDF edit').click();
    await expect(option(page, 1)).toBeEnabled();
    await expect(option(page, 1)).toContainText('8 × 4 px');
  }
  await expect(button(page, 'Undo PDF edit')).toBeDisabled();
  const restored = await first.boundingBox();
  expect(restored.x).toBeCloseTo(before.x, 1);
  expect(restored.width).toBeCloseTo(before.width, 1);
  for (let index = 0; index < 4; index++) {
    await button(page, 'Redo PDF edit').click();
    await expect(option(page, 1)).toBeEnabled();
  }
  await expect(option(page, 1)).toContainText('6 × 6 px');
  const final = await download(page, 'image-replaced.pdf');
  const output = await savedImages(final);
  const input = await savedImages(bytes);
  expect(output.images[0].pixels).toEqual([6, 6]);
  expect(output.images[1]).toEqual(input.images[1]);
  expect(output.images[0].matrix[1]).toBeLessThan(0);
  expect(await savedImages(final, 1)).toEqual(await savedImages(bytes, 1));
  await first.click();
  await button(page, 'Remove from page').click();
  await expect(objects(page).getByRole('button')).toHaveCount(1);
  const dropped = await download(page, 'image-removed.pdf');
  expect((await savedImages(dropped)).images[0].matrix).toEqual(input.images[1].matrix);

  const origin = new URL(page.url()).origin;
  expect(requests.every(([url, method]) => new URL(url).origin === origin && method === 'GET')).toBe(true);
  await button(page, 'Close file').click();
  const discard = page.getByRole('dialog', { name: 'Discard unsaved changes?', exact: true });
  await button(discard, 'Discard changes').click();
  await expect.poll(() => page.workers().length).toBe(0);
});

test('moves and turns the actual image on a cropped rotated page at a touch viewport', async ({ browser }) => {
  test.setTimeout(45_000);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
  });
  try {
    const page = await context.newPage();
    const bytes = await pageImageFixture();
    await open(page, bytes);
    await button(page, 'Open page list').click();
    await button(page, 'Page 2').click();
    await (await editorPdfTool(page, 'Edit page images')).click();
    const first = button(canvas(page), 'Image 1');
    await expect(first).toBeVisible();
    const before = await first.boundingBox();
    const x = before.x + before.width * .5;
    const y = before.y + before.height * .5;
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 19, y: y - 17 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await first.boundingBox())?.x ?? 0).toBeGreaterThan(before.x + 10);
    await button(page, 'Rotate left').click();
    await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeGreaterThan(before.height - 2);
    for (const width of [441, 480, 721, 768, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const toolbar = await page.locator('.edit-header').boundingBox();
      const save = await button(page, 'Download PDF').boundingBox();
      expect(save.x + save.width).toBeLessThanOrEqual(toolbar.x + toolbar.width);
    }
    if (evidence) await page.screenshot({ path: join(evidence, 'touch-tools.png'), animations: 'disabled' });
    const updated = await download(page, 'image-crop-rotated.pdf');
    const [original] = (await savedImages(bytes, 1)).images;
    const [changed] = (await savedImages(updated, 1)).images;
    expect(changed.rect.height).toBeCloseTo(original.rect.width, 1);
    expect(changed.matrix).not.toEqual(original.matrix);
    expect(await savedImages(updated)).toEqual(await savedImages(bytes));
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390);
  } finally { await context.close(); }
});
