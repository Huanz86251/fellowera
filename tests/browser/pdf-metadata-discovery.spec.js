import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { inspectPrivacy } from '../../src/pdf/privacy.js';
import { privacyPdf } from '../pdf-fixture.mjs';

const tool = 'remove-pdf-metadata';
const button = (scope, label) => scope.getByRole('button', { name: label, exact: true });
const payload = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const parse = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });

async function download(page, trigger, path) {
  const pending = page.waitForEvent('download');
  await trigger.click();
  const result = await pending;
  expect(await result.failure()).toBeNull();
  if (path) await result.saveAs(path);
  return { bytes: await readFile(await result.path()), filename: result.suggestedFilename() };
}

async function bytesForPreview(image) {
  await expect(image).toBeVisible();
  return image.evaluate(async (element) => {
    await element.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 140;
    canvas.height = 150;
    canvas.getContext('2d').drawImage(element, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  });
}

for (const locale of ['ar', 'fr', 'ta']) {
  test(`removes only PDF metadata from the ${locale} guide at 320 pixels`, async ({ browser, baseURL }, evidence) => {
    test.setTimeout(90_000);
    const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
    const { messages, tools } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
    const t = (label) => messages[label] ?? label;
    const fmt = new Intl.NumberFormat(locale).format;
    const origin = new URL(baseURL).origin;
    const outside = [];
    page.on('request', (event) => {
      const url = new URL(event.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || event.method() !== 'GET')) outside.push(url.href);
    });
    try {
      const original = await privacyPdf();
      await writeFile(evidence.outputPath(`${locale}-original.pdf`), original);
      const before = inspectPrivacy(await parse(original));
      const total = before.properties.count;
      expect(total).toBeGreaterThan(0);
      await page.goto(toolHref(tool, locale));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[tool][0]);
      await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles(payload('Privacy control.pdf', original));
      const dialog = page.getByRole('dialog', { name: t('Remove PDF metadata'), exact: true });
      await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      const check = dialog.getByRole('checkbox');
      await expect(check).toHaveCount(1);
      await expect(check).toBeChecked();
      await expect(dialog).toContainText(t('Document properties and XMP'));
      const prepare = button(dialog, t('Prepare reviewed copy'));
      const save = button(dialog, t('Download reviewed PDF'));
      const counts = dialog.locator('.privacy-count');
      await expect(counts).toHaveText(fmt(total));
      await expect(counts).toHaveAttribute('dir', 'ltr');
      await expect(save).toHaveCount(0);
      await check.uncheck();
      await expect(prepare).toBeDisabled();
      await check.check();
      expect((await prepare.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await prepare.tap();
      await expect(save).toBeFocused();
      await expect(dialog.getByText(t('Checked the rewritten copy. All selected counts are zero.'), { exact: true })).toBeVisible();
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await expect(counts).toHaveText(fmt(total) + ' → ' + fmt(0));
      const physical = await counts.evaluate((element) => {
        const content = element.firstChild, last = element.lastChild;
        const firstDigit = document.createRange(), lastDigit = document.createRange();
        firstDigit.setStart(content, 0);
        firstDigit.setEnd(content, 1);
        lastDigit.setStart(last, last.length - 1);
        lastDigit.setEnd(last, last.length);
        return firstDigit.getBoundingClientRect().x < lastDigit.getBoundingClientRect().x;
      });
      expect(physical).toBe(true);
      await expect(dialog.getByText(t('See examples'), { exact: true })).toHaveCount(0);
      const variant = dialog.getByRole('combobox', { name: t('Preview file') });
      const image = dialog.locator('.privacy-page-image img');
      const reviewed = await bytesForPreview(image);
      await variant.selectOption('source');
      await expect(image).toHaveAccessibleName(new RegExp('^' + t('Source PDF')));
      expect(await bytesForPreview(image)).toBe(reviewed);
      await expect(dialog.getByText(t('See examples'), { exact: true })).toBeVisible();
      await check.uncheck();
      await expect(save).toHaveCount(0);
      await check.check();
      await prepare.tap();
      await expect(save).toBeFocused();
      await page.screenshot({ path: evidence.outputPath(`${locale}-metadata-320.png`) });
      const { bytes, filename } = await download(page, save, evidence.outputPath(`${locale}-reviewed.pdf`));
      expect(filename).toBe('Privacy control.reviewed.pdf');
      const output = await parse(bytes);
      const after = inspectPrivacy(output);
      expect(after.properties.count).toBe(0);
      for (const key of Object.keys(after).filter((key) => key !== 'properties')) expect(after[key]).toEqual(before[key]);
      expect(output.getPageCount()).toBe(2);
      expect(output.getPage(1).getCropBox()).toEqual({ x: 15, y: 21, width: 480, height: 350 });
      expect(output.getPage(1).getRotation().angle).toBe(90);
      expect(output.getForm().getTextField('Case number').getText()).toBe('KEEP-081');

      await button(dialog, t('Check PDF privacy')).tap();
      const broad = page.getByRole('dialog', { name: t('Check PDF privacy'), exact: true });
      await expect(broad.getByRole('checkbox', { checked: true })).toHaveCount(2);
      await button(broad, t('Close')).tap();
      expect((await download(page, button(page, t('Download this PDF')))).bytes).toEqual(Buffer.from(original));
      const picker = page.waitForEvent('filechooser');
      await button(page, t('Open file')).tap();
      await (await picker).setFiles(payload(filename, bytes));
      await expect(dialog.getByText(t('No document metadata was found.'), { exact: true })).toBeVisible();
      await expect(prepare).toHaveCount(0);
      await expect(save).toHaveCount(0);
      await expect(button(dialog, t('Check PDF privacy'))).toBeVisible();
      await button(dialog, t('Close')).tap();
      await expect(button(page, t('Find PDF tools'))).toBeFocused();
      expect(outside).toEqual([]);
    } finally { await page.close(); }
  });
}

test('keeps the originals available when the metadata guide cannot rewrite them', async ({ page }) => {
  test.setTimeout(80_000);
  const dialog = page.getByRole('dialog', { name: 'Remove PDF metadata', exact: true });
  const choose = async (file, bytes) => {
    await page.goto(toolHref(tool, 'en'));
    await page.getByLabel('Choose PDF', { exact: true }).setInputFiles(payload(file, bytes));
  };
  const certified = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await choose('Certified.pdf', certified);
  await expect(dialog.getByText('You can review the findings. The digitally signed PDF is kept intact.')).toBeVisible();
  await expect(button(dialog, 'Prepare reviewed copy')).toHaveCount(0);
  await expect(button(dialog, 'Download reviewed PDF')).toHaveCount(0);
  await button(dialog, 'Close').click();
  expect((await download(page, button(page, 'Download this PDF'))).bytes).toEqual(certified);

  const protectedPdf = await readFile(new URL('../pdf-password-fixture.pdf', import.meta.url));
  await choose('Encrypted.pdf', protectedPdf);
  await page.getByLabel('PDF password', { exact: true }).fill('synthetic-fixture-reader');
  await button(page, 'Unlock').click();
  await expect(dialog.getByText('Open an unencrypted copy to check this password-protected PDF.')).toBeVisible();
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await expect(button(dialog, 'Prepare reviewed copy')).toHaveCount(0);
  await expect(button(dialog, 'Download reviewed PDF')).toHaveCount(0);
  await button(dialog, 'Close').click();
  expect((await download(page, button(page, 'Download this PDF'))).bytes).toEqual(protectedPdf);
});
