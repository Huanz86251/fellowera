import { expect, test } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFName } from 'pdf-lib';
import { editPageImages } from '../../src/pdf/edit/page-images.js';
import { pageImageFixture } from '../pdf-image-edit-fixture.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { cameraPhoto, orientedCameraJpeg } from './photo-fixture.js';
import { editorPdfTool } from './pdf-reader-tool.js';

const button = (root, name) => root.getByRole('button', { name, exact: true });
const evidence = process.env.STRATA_PHOTO_EVIDENCE;
const photoWorkers = (page) => page.workers().filter((worker) => new URL(worker.url()).pathname.split('/').at(-1).startsWith('image.worker'));
const input = (buffer, name = 'Camera photo.png') => ({ name, mimeType: 'image/png', buffer });
const images = (buffer, pageIndex = 0) => editPageImages({ file: new Blob([buffer]), pageIndex });

async function open(page) {
  await page.goto('./?lang=en');
  const original = await pageImageFixture();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'Camera report.pdf', mimeType: 'application/pdf', buffer: original });
  await button(page, 'Edit PDF').click(); await expect(page.locator('.edit-sheet img')).toBeVisible();
  return original;
}

async function picture(page, bytes, replacement = false) {
  if (replacement) {
    await (await editorPdfTool(page, 'Edit page images')).click(); await button(page.locator('.edit-sheet'), 'Image 1').click();
    await button(page, 'Replace in place').click();
  } else {
    await button(page, 'Find PDF tools').click();
    const finder = page.getByRole('dialog', { name: 'Find a PDF tool', exact: true });
    await finder.getByRole('combobox').fill('perspective correction');
    await finder.getByRole('option', { name: 'Correct a document photo', exact: true }).click();
  }
  const panel = page.getByRole('dialog', { name: replacement ? 'Replace a page image' : 'Correct a document photo', exact: true });
  await panel.getByLabel('Choose an image').setInputFiles(input(bytes));
  await expect(panel.getByAltText('Adjusted image preview')).toBeVisible();
  await panel.getByRole('checkbox', { name: 'Correct perspective', exact: true }).check();
  return panel;
}

async function localizedReplacement(page, locale) {
  const { messages } = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url)));
  const t = (key) => messages[key] ?? key;
  await page.goto(toolHref('replace-image-in-pdf', locale));
  const original = await pageImageFixture();
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles({ name: 'Camera report.pdf', mimeType: 'application/pdf', buffer: original });
  const list = page.getByRole('group', { name: t('Editable images on this page'), exact: true });
  await expect(list.getByRole('button')).toHaveCount(2, { timeout: 25_000 });
  await list.getByRole('button').first().tap();
  await button(page, t('Replace in place')).tap();
  const dialog = page.getByRole('dialog', { name: t('Replace a page image'), exact: true });
  await dialog.getByLabel(t('Choose an image')).setInputFiles(input(await cameraPhoto(page)));
  const toggle = dialog.getByRole('checkbox', { name: t('Correct perspective'), exact: true });
  await toggle.check();
  return { dialog, original, t, toggle };
}

async function save(page, name) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Download PDF').click()]);
  const bytes = await readFile(await file.path());
  if (evidence) { await mkdir(evidence, { recursive: true }); await writeFile(join(evidence, name), bytes); }
  return bytes;
}

async function close(page) {
  await button(page, 'Close file').click();
  const discard = button(page, 'Discard changes'); if (await discard.count()) await discard.click();
  await expect.poll(() => page.workers().length).toBe(0);
}

test('edits Arabic perspective coordinates and retains the first physical touch at 320 pixels', async ({ browser, baseURL }, run) => {
  test.setTimeout(75_000);
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const { dialog, original, t } = await localizedReplacement(page, 'ar');
    await button(dialog, t('Find page edges')).tap();
    await expect(dialog.getByText(t('Suggested boundary found. Check all four corners against the photo.'), { exact: true })).toBeVisible();
    const outline = dialog.locator('.photo-corner-outline polygon');
    const readPoints = async () => (await outline.getAttribute('points')).split(' ').map((item) => item.split(',').map(Number));
    const left = dialog.getByRole('spinbutton', { name: t('From left (%)'), exact: true });
    const top = dialog.getByRole('spinbutton', { name: t('From top (%)'), exact: true });
    const initial = await readPoints();
    const apply = button(dialog, t('Apply replacement'));
    await expect(apply).toBeEnabled();
    await left.focus();
    await left.press('Tab');
    await expect(top).toBeFocused();
    expect(await readPoints()).toEqual(initial);
    await expect(apply).toBeEnabled();

    await left.fill('');
    await left.pressSequentially('١٢٫٥');
    await left.press('Enter');
    await expect(left).toBeFocused();
    await expect(left).toHaveAttribute('aria-valuenow', '12.5');
    const accepted = await readPoints();
    expect(accepted[0][0]).toBeCloseTo(.125, 8);
    await top.fill('١٢٠');
    await expect(top).toHaveAttribute('aria-invalid', 'true');
    await top.press('Enter');
    expect(await readPoints()).toEqual(accepted);

    const leftCorner = button(dialog, t('Top left corner'));
    const rightCorner = button(dialog, t('Top right corner'));
    await leftCorner.press('Shift+ArrowRight');
    const fromKeys = await readPoints();
    expect(fromKeys[0][0]).toBeCloseTo(.135, 8);
    expect(fromKeys[1]).toEqual(initial[1]);
    await leftCorner.scrollIntoViewIfNeeded();
    await expect(leftCorner).toBeInViewport();
    await expect(rightCorner).toBeInViewport();
    const box = await leftCorner.boundingBox();
    const other = await rightCorner.boundingBox();
    const paper = await dialog.locator('.photo-corner-paper').boundingBox();
    const first = { x: box.x + box.width / 2 + 12, y: box.y + box.height / 2, id: 1 };
    const second = { x: other.x + other.width / 2, y: other.y + other.height / 2, id: 2 };
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first, second] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...first, x: first.x + 7 }, second] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await readPoints())[0][0]).toBeCloseTo(fromKeys[0][0] + 7 / paper.width, 2);
    expect((await readPoints()).slice(1)).toEqual(fromKeys.slice(1));
    await expect(leftCorner).toHaveAttribute('aria-pressed', 'true');
    await expect(rightCorner).toHaveAttribute('aria-pressed', 'false');
    expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    await dialog.getByLabel(t('Paper proportions'), { exact: true }).selectOption('a4');
    await expect(apply).toBeEnabled();
    await page.screenshot({ path: run.outputPath('arabic-perspective-320.png') });
    await apply.tap();
    await expect(dialog).toHaveCount(0);
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, t('Download PDF')).tap()]);
    const saved = run.outputPath('arabic-perspective.pdf');
    await download.saveAs(saved);
    const bytes = await readFile(saved);
    const [transformed, untouched] = (await images(bytes)).images;
    expect(transformed.pixels[0] / transformed.pixels[1]).toBeCloseTo(210 / 297, 2);
    expect(untouched).toEqual((await images(original)).images[1]);
    expect(await images(bytes, 1)).toEqual(await images(original, 1));
  } finally { await context.close(); }
});

test('keeps both Swahili crop zoom controls within a 320-pixel dialog', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const { dialog, t } = await localizedReplacement(page, 'sw');

    const zoom = button(dialog, t('Zoom crop view'));
    const fit = button(dialog, t('Fit crop view'));
    for (const control of [zoom, fit]) {
      await expect(control).toBeEnabled();
      const bounds = await control.evaluate((node) => {
        const parent = node.parentElement;
        return { button: node.getBoundingClientRect().width, parent: parent.clientWidth,
          contentOverflow: node.scrollWidth - node.clientWidth, height: node.offsetHeight };
      });
      expect(bounds.button).toBeLessThanOrEqual(bounds.parent + 1);
      expect(bounds.contentOverflow).toBeLessThanOrEqual(1);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
      expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      await control.tap();
    }
    await expect(zoom).toHaveAttribute('aria-pressed', 'false');
  } finally { await context.close(); }
});

test('pans only the zoomed crop and reveals the retained corner after reopening', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 560 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const { dialog, t, toggle } = await localizedReplacement(page, 'ar');
    await expect(button(dialog, t('Apply replacement'))).toBeEnabled();
    await button(dialog, t('Zoom crop view')).tap();
    const fit = button(dialog, t('Fit crop view'));
    await expect(fit).toHaveAttribute('aria-pressed', 'true');
    const selectors = dialog.getByRole('group', { name: t('Corner to fine-tune'), exact: true }).getByRole('button');
    const closest = selectors.nth(0), farthest = selectors.nth(2);
    const selectedFits = () => dialog.evaluate((node) => {
      const crop = node.querySelector('.photo-corner-scroll');
      const selected = crop?.querySelector('button[aria-pressed="true"]');
      if (!selected) return false;
      const bounds = crop.getBoundingClientRect();
      const handle = selected.getBoundingClientRect();
      const left = bounds.left + crop.clientLeft, top = bounds.top + crop.clientTop;
      return handle.left >= left - 1 && handle.right <= left + crop.clientWidth + 1 &&
        handle.top >= top - 1 && handle.bottom <= top + crop.clientHeight + 1;
    });

    await farthest.press('Space');
    await expect.poll(selectedFits).toBe(true);
    await closest.focus();
    const oldScroll = await dialog.evaluate((node) => node.scrollTop);
    await closest.press('Space');
    await expect(closest).toBeFocused();
    await expect.poll(selectedFits).toBe(true);
    expect(Math.abs(await dialog.evaluate((node) => node.scrollTop) - oldScroll)).toBeLessThanOrEqual(1);

    await farthest.press('Space');
    await expect(farthest).toHaveAttribute('aria-pressed', 'true');
    await toggle.uncheck();
    await expect(fit).toHaveCount(0);
    await toggle.check();
    await expect(fit).toHaveAttribute('aria-pressed', 'true');
    await expect(farthest).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(selectedFits).toBe(true);
  } finally { await context.close(); }
});

test('corrects a photographed document with detected and manually adjusted corners and retains the other PDF images', async ({ page }) => {
  const original = await open(page), camera = await cameraPhoto(page);
  const panel = await picture(page, camera, true);
  await button(panel, 'Find page edges').click();
  await expect(panel.getByText('Suggested boundary found. Check all four corners against the photo.', { exact: true })).toBeVisible();
  for (const [label, x, y] of [['Top left corner', 17, 100 / 1280 * 100], ['Top right corner', 82, 65 / 1280 * 100],
    ['Bottom right corner', 93, 1160 / 1280 * 100], ['Bottom left corner', 7, 1220 / 1280 * 100]]) {
    await button(panel, label).click();
    expect(Number(await panel.getByLabel('From left (%)').inputValue())).toBeCloseTo(x, 0);
    expect(Number(await panel.getByLabel('From top (%)').inputValue())).toBeCloseTo(y, 0);
  }
  await button(panel, 'Top left corner').click();
  const corner = button(panel, 'Top left corner'), before = await corner.boundingBox();
  const x = Number(await panel.getByLabel('From left (%)').inputValue());
  const paper = await panel.locator('.photo-corner-paper').boundingBox();
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2); await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 9, before.y + before.height / 2 + 4, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => Number(await panel.getByLabel('From left (%)').inputValue())).toBeCloseTo(x + 9 / paper.width * 100, 1);
  const priorKey = Number(await panel.getByLabel('From left (%)').inputValue());
  await corner.press('Shift+ArrowRight');
  await expect.poll(async () => Number(await panel.getByLabel('From left (%)').inputValue())).toBeCloseTo(priorKey + 1, 2);
  const retained = await panel.getByLabel('From left (%)').inputValue();
  await button(panel, 'Auto-enhance').click();
  await expect(panel.getByLabel('From left (%)')).toHaveValue(retained);
  for (const name of ['White balance', 'Whiten paper', 'Sharpen']) await panel.getByRole('slider', { name, exact: true }).press('Home');
  await panel.getByLabel('Paper proportions', { exact: true }).selectOption('letter');
  await expect(button(panel, 'Apply replacement')).toBeEnabled();
  await button(panel, 'Zoom adjusted preview').click();
  await expect(button(panel, 'Fit adjusted preview')).toHaveAttribute('aria-pressed', 'true');
  await button(panel, 'Fit adjusted preview').click();
  if (evidence) { await mkdir(evidence, { recursive: true }); await writeFile(join(evidence, 'camera-source.png'), camera);
    await writeFile(join(evidence, 'source.pdf'), original); await page.screenshot({ path: join(evidence, 'photo-corners.png') }); }
  await button(panel, 'Apply replacement').click(); await expect(panel).toHaveCount(0);
  await expect.poll(() => photoWorkers(page).length).toBe(0);
  const output = await save(page, 'photo-replaced.pdf');
  const beforeImages = await images(original), afterImages = await images(output);
  expect(afterImages.images).toHaveLength(2);
  expect(afterImages.images[0].pixels[0] / afterImages.images[0].pixels[1]).toBeCloseTo(8.5 / 11, 2);
  expect(afterImages.images[0].pixels[0] * afterImages.images[0].pixels[1]).toBeLessThanOrEqual(10_000_000);
  expect(afterImages.images[1]).toEqual(beforeImages.images[1]);
  expect(await images(output, 1)).toEqual(await images(original, 1));
  const pdf = await PDFDocument.load(output);
  expect(pdf.getTitle()).toBe('Field report');
  expect(pdf.catalog.lookup(PDFName.of('Names')).lookup(PDFName.of('EmbeddedFiles'))).toBeTruthy();
  await button(page, 'Undo PDF edit').click();
  const restored = await save(page, 'photo-undo.pdf');
  expect((await images(restored)).images).toEqual(beforeImages.images);
  await close(page);
});

test('retries a failed photo correction on a narrow display while retaining the selected corner and paper proportions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const BrowserWorker = window.Worker;
    window.Worker = class extends BrowserWorker {
      postMessage(message, transfer) {
        if (window.holdFullPhoto && message.action === 'process' && message.payload.preview === false && message.payload.settings?.crop?.enabled) return;
        if (window.failPhotoPreview && message.action === 'process' && message.payload.preview && !message.payload.file && message.payload.settings?.crop?.enabled) {
          window.failPhotoPreview = false; throw new Error('Synthetic photo preview failure');
        }
        return super.postMessage(message, transfer);
      }
    };
  });
  await open(page); const panel = await picture(page, await cameraPhoto(page));
  await panel.getByLabel('Paper proportions', { exact: true }).selectOption('letter');
  await expect(button(panel, 'Place on the page')).toBeEnabled();
  await page.evaluate(() => { window.failPhotoPreview = true; });
  const corner = button(panel, 'Bottom right corner'); await corner.press('Shift+ArrowLeft');
  await expect(panel.getByRole('alert')).toContainText('Synthetic photo preview failure');
  const retained = await panel.getByLabel('From left (%)').inputValue();
  await button(panel, 'Retry image preview').click();
  await expect(button(panel, 'Place on the page')).toBeEnabled();
  await expect(corner).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByLabel('From left (%)')).toHaveValue(retained);
  await expect(panel.getByLabel('Paper proportions', { exact: true })).toHaveValue('letter');
  await button(panel, 'Zoom crop view').click(); await expect(button(panel, 'Fit crop view')).toHaveAttribute('aria-pressed', 'true');
  await expect(corner).toBeInViewport();
  await expect.poll(() => panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(await corner.evaluate((node) => ({ width: node.offsetWidth, height: node.offsetHeight }))).toEqual({ width: 44, height: 44 });
  if (evidence) { await mkdir(evidence, { recursive: true }); await page.screenshot({ path: join(evidence, 'photo-mobile.png') }); }
  await button(panel, 'Place on the page').click(); await button(page, 'Place in the middle').click();
  await expect(button(page.locator('.edit-sheet'), 'Inserted image')).toBeVisible();
  await save(page, 'photo-inserted.pdf');
  const pending = await picture(page, await cameraPhoto(page));
  await expect(button(pending, 'Place on the page')).toBeEnabled();
  await expect.poll(() => photoWorkers(page).length).toBe(1);
  await page.evaluate(() => { window.holdFullPhoto = true; });
  await button(pending, 'Place on the page').click();
  await expect(pending.getByRole('button', { name: /Preparing.*image/ })).toBeDisabled();
  await button(pending, 'Cancel').click();
  await expect.poll(() => photoWorkers(page).length).toBe(0);
  const afterCancel = await PDFDocument.load(await save(page, 'photo-canceled.pdf'));
  const stamps = (afterCancel.getPage(0).node.Annots()?.asArray() ?? []).filter((ref) => afterCancel.context.lookup(ref).lookup(PDFName.of('Subtype')) === PDFName.of('Stamp'));
  expect(stamps).toHaveLength(1);
  await close(page);
});

test('keeps manual boundaries after an uncertain detection and clears them for a different source photo', async ({ page }) => {
  const requests = [];
  page.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push([request.url(), request.method()]); });
  await open(page); const panel = await picture(page, await cameraPhoto(page, true));
  await panel.getByLabel('Paper proportions', { exact: true }).selectOption('letter');
  await panel.getByLabel('From left (%)').fill('6'); await panel.getByLabel('From left (%)').press('Enter');
  await button(panel, 'Find page edges').click();
  await expect(panel.getByText('No clear paper boundary was found. Drag the four corners manually.', { exact: true })).toBeVisible();
  await expect(panel.getByLabel('From left (%)')).toHaveValue('6');
  await panel.getByRole('checkbox', { name: 'Correct perspective', exact: true }).uncheck();
  await panel.getByRole('checkbox', { name: 'Correct perspective', exact: true }).check();
  await expect(panel.getByLabel('From left (%)')).toHaveValue('6');
  const oversized = new Uint8Array(32); oversized.set([137, 80, 78, 71, 13, 10, 26, 10]); oversized.set([73, 72, 68, 82], 12);
  const header = new DataView(oversized.buffer); header.setUint32(16, 20_000); header.setUint32(20, 20_000);
  await panel.getByLabel('Choose an image').setInputFiles(input(Buffer.from(oversized), 'Oversized header.png'));
  await expect(panel.getByRole('alert')).toContainText('75 megapixels');
  await panel.getByLabel('Choose an image').setInputFiles(input(Buffer.from('This is not an image.'), 'Unreadable.png'));
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(button(panel, 'Retry image preview')).toBeVisible();
  const next = await orientedCameraJpeg(page);
  await panel.getByLabel('Choose an image').setInputFiles({ name: 'Different photo.jpg', mimeType: 'image/jpeg', buffer: next });
  await expect(panel.getByRole('checkbox', { name: 'Correct perspective', exact: true })).toBeChecked();
  await expect(panel.getByLabel('From left (%)')).toHaveValue('0');
  await expect(panel.getByLabel('Paper proportions', { exact: true })).toHaveValue('letter');
  await expect(panel.locator('.photo-current-file')).toContainText('Different photo.jpg');
  await expect(panel.locator('.photo-current-file')).toContainText('1280 × 1000 px');
  await expect.poll(() => photoWorkers(page).length).toBe(1);
  await button(panel, 'Cancel').click(); await expect.poll(() => photoWorkers(page).length).toBe(0);
  await close(page);
  const origin = new URL(page.url()).origin;
  expect(requests.every(([url, method]) => new URL(url).origin === origin && method === 'GET')).toBe(true);
});
