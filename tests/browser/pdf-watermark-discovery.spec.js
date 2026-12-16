import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { ownedPageObjects } from '../../src/pdf/page-objects.js';
import { reusableWatermarkImage } from '../../src/pdf/watermark-art.js';
import { inspectWatermarks } from '../../src/pdf/watermark-file.js';
import { repeatedInspectionPdf } from '../pdf-duplicate-pages-fixture.mjs';
import { watermarkImage } from '../pdf-watermark-fixture.mjs';

const task = 'add-watermark-to-pdf';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const payload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const localeCopy = async (locale) => JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));

test('keeps the watermark dialog steady during startup', async ({ page }, evidence) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  let releaseModule;
  const module = new Promise(resolve => { releaseModule = resolve; });
  await page.route(/\/WatermarkDialog(?:-[\w-]+)?\.(?:js|jsx)(?:\?.*)?$/u, async route => {
    await module;
    await route.continue();
  });
  await page.addInitScript(() => {
    const gate = window.watermarkStartup = {};
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url, options) {
        super(url, options);
        this.inspection = /watermark\.worker(?:[-.]|\?)/u.test(new URL(url, location.href).pathname);
      }
      postMessage(message, transfer) {
        if (!this.inspection || message.action !== 'inspect' || gate.inspection) return super.postMessage(message, transfer);
        gate.inspection = () => super.postMessage(message, transfer);
      }
    };
    const encode = HTMLCanvasElement.prototype.toBlob;
    let holding = false;
    HTMLCanvasElement.prototype.toBlob = function (callback, ...args) {
      if (holding || !document.querySelector('.watermark-dialog[open] .watermark-guide')) return encode.call(this, callback, ...args);
      holding = true;
      return encode.call(this, blob => { gate.preview = () => callback(blob); }, ...args);
    };
  });
  await page.goto(toolHref(task, 'en'));
  const landscape = await PDFDocument.load(await repeatedInspectionPdf(), { updateMetadata: false });
  landscape.getPage(0).setRotation(degrees(90));
  const picker = button(page.locator('.tool-page-actions'), 'Choose PDF');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), picker.press('Enter')]);
  await chooser.setFiles(payload('Inspection packet.pdf', await landscape.save({ updateFieldAppearances: false })));
  const dialog = page.getByRole('dialog', { name: 'Add or edit PDF watermarks', exact: true });
  const close = button(dialog, 'Close');
  const text = dialog.getByRole('textbox', { name: 'Watermark text', exact: true });
  const pin = dialog.getByRole('button', { name: /^Watermark position,/u });
  const placement = dialog.getByRole('combobox', { name: 'Placement preset', exact: true });
  const geometry = () => dialog.evaluate(element => [element, element.querySelector('.dialog-heading'),
    element.querySelector('.watermark-actions')].map(node => node?.getBoundingClientRect().toJSON()));
  await expect(dialog.getByText('Opening the watermark tool…', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(button(dialog, 'Close dialog')).toBeFocused();
  await close.focus();
  await dialog.evaluate(element => {
    window.watermarkStartup.dialog = element;
    window.watermarkStartup.focus = document.activeElement;
  });
  const start = await geometry();
  const compare = async () => {
    expect(await geometry()).toEqual(start);
    expect(await dialog.evaluate(element => element === window.watermarkStartup.dialog && document.activeElement === window.watermarkStartup.focus)).toBe(true);
  };
  releaseModule();
  await expect.poll(() => page.evaluate(() => Boolean(window.watermarkStartup.inspection)), { timeout: 15_000 }).toBe(true);
  await compare();
  await page.evaluate(() => window.watermarkStartup.inspection());
  await expect.poll(() => page.evaluate(() => Boolean(window.watermarkStartup.preview)), { timeout: 15_000 }).toBe(true);
  await compare();
  await expect(pin).toHaveCount(0);
  const presetBox = await placement.boundingBox();
  await page.evaluate(() => window.watermarkStartup.preview());
  await expect.poll(() => dialog.locator('.watermark-paper img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await compare();
  expect(await placement.boundingBox()).toEqual(presetBox);
  const paper = await dialog.locator('.watermark-paper').boundingBox();
  expect(paper.width / paper.height).toBeCloseTo(620 / 480, 2);
  await pin.press('ArrowRight');
  await expect(dialog.getByRole('spinbutton', { name: 'Horizontal position (%)', exact: true })).toHaveValue('51');

  await text.fill('Continuity record 614');
  await dialog.getByRole('combobox', { name: 'Page scope', exact: true }).selectOption('range');
  await dialog.getByRole('textbox', { name: 'Physical page numbers', exact: true }).fill('9');
  await placement.selectOption('8');
  await button(dialog, 'Preview watermark').press('Enter');
  await expect(dialog.getByRole('region', { name: 'Review the watermarked PDF', exact: true })).toBeFocused();
  const save = button(dialog, 'Download PDF');
  await expect(save).toBeEnabled();
  const [download] = await Promise.all([page.waitForEvent('download'), save.press('Enter')]);
  const path = evidence.outputPath('steady-watermark.pdf');
  await download.saveAs(path);
  const bytes = await readFile(path);
  const { groups } = await inspectWatermarks(bytes);
  expect(groups).toHaveLength(1);
  expect(groups[0].pages).toEqual([9]);
  expect(groups[0].settings).toMatchObject({ text: 'Continuity record 614', x: 100, y: 100 });
  const output = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  expect(output.getForm().getTextField('Register ID').getText()).toBe('003021');
});

test('opens the localized PDF watermark route directly for text and image', async ({ browser, baseURL }, evidence) => {
  test.setTimeout(100_000);
  const source = await repeatedInspectionPdf();
  const original = await PDFDocument.load(source);
  const cases = [
    { locale: 'ja', width: 1280, range: '8-10', pages: [8, 9, 10], text: '内部審査 DRAFT', language: 'ja' },
    { locale: 'ar', width: 390, range: '9', pages: [9], language: 'ar' },
  ];
  for (const { locale, width, range, pages, text, language } of cases) {
    const { messages, tools } = await localeCopy(locale);
    const number = new Intl.NumberFormat(language).format;
    const context = await browser.newContext({ baseURL, viewport: { width, height: 850 }, isMobile: width === 390, hasTouch: width === 390 });
    try {
      const page = await context.newPage();
      const route = toolHref(task, locale);
      await page.goto(route);
      await expect(page.getByRole('heading', { name: tools[task][0], exact: true })).toBeVisible();
      const picker = button(page.locator('.tool-page-actions'), messages['Choose PDF']);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), picker.click()]);
      expect(chooser.isMultiple()).toBe(false);
      await chooser.setFiles(payload('Inspection packet.pdf', source));
      const dialog = page.getByRole('dialog', { name: messages['Add or edit PDF watermarks'], exact: true });
      const settings = dialog.getByRole('heading', { name: messages['Watermark settings'], exact: true });
      await expect(settings).toBeVisible({ timeout: 45_000 });
      await expect(dialog).toHaveCSS('direction', locale === 'ar' ? 'rtl' : 'ltr');
      const bounds = await dialog.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await dialog.getByRole('combobox', { name: messages['Page scope'], exact: true }).selectOption('range');
      await dialog.getByRole('textbox', { name: messages['Physical page numbers'], exact: true }).fill(range);
      const count = messages['{count} of {total} pages selected']
        .replace('{count}', number(pages.length)).replace('{total}', number(original.getPageCount()));
      await expect(dialog.getByText(count, { exact: true })).toBeVisible();
      if (text) {
        await dialog.getByRole('textbox', { name: messages['Watermark text'], exact: true }).fill(text);
      } else {
        await button(dialog, messages.Image).click();
        await dialog.getByLabel(messages['Choose image'], { exact: true }).setInputFiles({
          name: 'Review logo.png', mimeType: 'image/png', buffer: Buffer.from(watermarkImage),
        });
        await expect(dialog.getByRole('img', { name: messages['Selected watermark image'], exact: true })).toBeVisible();
      }

      await button(dialog, messages['Preview watermark']).click();
      const comparison = dialog.getByRole('region', { name: messages['Review the watermarked PDF'], exact: true });
      await expect(comparison).toBeVisible();
      const download = button(dialog, messages['Download PDF']);
      await expect(download).toBeEnabled({ timeout: 30_000 });
      const pending = page.waitForEvent('download');
      await download.click();
      const path = evidence.outputPath(locale + '-watermarked.pdf');
      await (await pending).saveAs(path);
      const bytes = await readFile(path);
      const { groups } = await inspectWatermarks(bytes);
      expect(groups).toHaveLength(1);
      expect(groups[0].pages).toEqual(pages);
      expect(groups[0].settings.kind).toBe(text ? 'text' : 'image');
      if (text) expect(groups[0].settings.text).toBe(text);
      const written = await PDFDocument.load(bytes);
      expect(written.getPageCount()).toBe(original.getPageCount());
      for (const pageNumber of pages) expect(written.getPage(pageNumber - 1).getCropBox()).toEqual(original.getPage(pageNumber - 1).getCropBox());
      if (!text) {
        const marker = PDFName.of('StrataWatermark');
        const [entry] = ownedPageObjects(written.getPage(8), marker, 'StrataWatermark');
        const image = reusableWatermarkImage(entry.form);
        expect(written.context.lookup(image.ref).dict.has(PDFName.of('SMask'))).toBe(true);
      }

      if (text) {
        await button(dialog, messages['Close dialog']).click();
        const [replacement] = await Promise.all([page.waitForEvent('filechooser'), button(page, messages['Open file']).click()]);
        await replacement.setFiles(payload('Replacement inspection.pdf', source));
        await expect(page).toHaveURL(new URL(route, baseURL).href);
        await expect(dialog.locator('.delivery-filename')).toHaveText('Replacement inspection.pdf');
        await expect(settings).toBeVisible({ timeout: 45_000 });
      }
    } finally { await context.close(); }
  }
});
