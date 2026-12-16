import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { contentText, pageContentStreams } from '../../src/pdf/content-stream.js';
import { nativeScanControl } from '../pdf-scan-fixture.mjs';

const task = 'straighten-pdf';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const pdf = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

for (const [locale, dir, typed, invalid, range] of [
  ['fr', 'ltr', '-2,6', '-16,5', '1–2'],
  ['ar', 'rtl', '−٢٫٦', '−١٦٫٥', '١–٢'],
]) {
  test('opens the ' + locale + ' guide and straightens the page using a localized angle', async ({ browser, baseURL }, evidence) => {
    const { messages, tools } = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
    const number = new Intl.NumberFormat(locale).format;
    const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, hasTouch: true, isMobile: true });
    const external = [];
    try {
      page.on('request', (request) => {
        const address = new URL(request.url());
        if (/^https?:$/u.test(address.protocol) && (address.origin !== new URL(baseURL).origin || request.method() !== 'GET')) external.push(address.href);
      });
      await page.goto(toolHref('pdf-editor', locale));
      const entry = page.locator('.tool-related').getByRole('link', { name: tools[task][0], exact: true });
      await expect(entry).toHaveAttribute('href', toolHref(task, locale));
      await entry.tap();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);

      const original = await nativeScanControl();
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.tool-page-actions'), t('Choose PDF')).tap()]);
      expect(picker.isMultiple()).toBe(false);
      await picker.setFiles(pdf('Original scan.pdf', original));
      const dialog = page.getByRole('dialog', { name: t('Straighten scanned pages'), exact: true });
      await expect(dialog).toHaveAttribute('dir', dir);
      await dialog.getByRole('combobox', { name: t('Pages to straighten'), exact: true }).selectOption('range');
      const rangeInput = dialog.getByLabel(t('Page range'), { exact: true });
      await expect(rangeInput).toHaveAttribute('dir', 'ltr');
      await rangeInput.fill(range);
      const angle = dialog.getByLabel(t('Correction angle (°)'), { exact: true });
      await expect(angle).toBeEnabled();
      await angle.fill('');
      await angle.pressSequentially(typed);
      const slider = dialog.getByRole('slider', { name: t('Fine adjustment'), exact: true });
      const review = button(dialog, t('Review straightened copy'));
      await expect(slider).toHaveValue('-2.6');
      await angle.press('Enter');
      await angle.fill('');
      await angle.pressSequentially(invalid);
      await expect(angle).toHaveAttribute('aria-invalid', 'true');
      await expect(review).toBeDisabled();
      await angle.press('Tab');
      await expect(angle).toHaveValue(number(-2.6));
      await expect(slider).toHaveValue('-2.6');
      await expect(dialog.locator('.scan-correction-summary')).toHaveText(t('{changed} pages adjusted · {available} pages available', {
        changed: number(1), available: number(1),
      }));
      expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);

      const compare = dialog.getByRole('region', { name: t('Review the straightened PDF'), exact: true });
      await review.press('Enter');
      await expect(compare).toBeFocused();
      await button(dialog, t('Continue adjusting angles')).press('Enter');
      await expect(angle).toBeFocused();
      await expect(angle).toHaveValue(number(-2.6));
      await review.press('Enter');
      await page.screenshot({ path: evidence.outputPath(locale + '-deskew-320.png') });
      const save = button(dialog, t('Download straightened PDF'));
      await expect(save).toBeEnabled();
      const [download] = await Promise.all([page.waitForEvent('download'), save.tap()]);
      const path = evidence.outputPath(locale + '-deskew.pdf');
      await download.saveAs(path);
      const result = await PDFDocument.load(await readFile(path), { updateMetadata: false, throwOnInvalidObject: true });
      expect(result.getForm().getTextField('Tracking ID').getText()).toBe('KEEP-041');
      expect(result.getPage(0).getRotation().angle).toBe(90);
      const contents = pageContentStreams(result.getPage(0));
      const matrix = contentText(contents.slice(0, 1)).match(/^q\s+([\d.]+) ([\d.]+) [^\n]+ cm/u);
      expect(matrix).toBeTruthy();
      expect(Math.atan2(Number(matrix[2]), Number(matrix[1])) * 180 / Math.PI).toBeCloseTo(2.6, 5);
      expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
      await button(dialog, t('Close')).tap();
      const [replacement] = await Promise.all([page.waitForEvent('filechooser'), button(page, t('Open file')).tap()]);
      await replacement.setFiles(pdf('Replacement scan.pdf', original));
      await expect(dialog.locator('.delivery-filename')).toHaveText('Replacement scan.pdf');
      await expect(angle).toHaveValue(number(0));
      expect(external).toEqual([]);
    } finally { await page.close(); }
  });
}

test('keeps a digitally certified PDF out of the direct straightening tool', async ({ page }) => {
  const source = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(pdf('Certified original.pdf', source));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Straighten scanned pages', exact: true })).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download this PDF').click()]);
  expect(await readFile(await download.path())).toEqual(source);
});
