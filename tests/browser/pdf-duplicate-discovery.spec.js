import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { repeatedInspectionPdf } from '../pdf-duplicate-pages-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const task = 'remove-duplicate-pdf-pages';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
const refs = (pdf) => pdf.getPages().map(({ ref }) => ref.objectNumber);

async function choose(page, control, name, bytes) {
  const pending = page.waitForEvent('filechooser');
  await control.tap();
  await (await pending).setFiles(file(name, bytes));
}

async function save(page, label, path) {
  const pending = page.waitForEvent('download');
  await button(page, label).tap();
  await (await pending).saveAs(path);
  return readFile(path);
}

for (const locale of ['ar', 'fr']) {
  test(`reviews repeated PDF pages from the ${locale} guide at 320 pixels`, async ({ browser, baseURL }, evidence) => {
    test.setTimeout(80_000);
    const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
    try {
      const { messages, tools } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
      const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
      const number = new Intl.NumberFormat(locale).format;
      const count = (key, value) => t(key, { count: number(value) });
      const bytes = await repeatedInspectionPdf();
      const transfers = unexpectedPdfRequests(page, baseURL);
      await page.goto(toolHref(task, locale));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
      await choose(page, button(page.locator('.tool-page-actions'), t('Choose PDF')), 'Inspection copies.pdf', bytes);
      const dialog = page.getByRole('dialog', { name: t('Find repeated PDF pages'), exact: true });
      await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      const scan = button(dialog, t('Find repeated pages'));
      await dialog.getByRole('combobox', { name: t('Pages to check'), exact: true }).selectOption('range');
      const range = dialog.getByRole('textbox', { name: t('Physical page numbers'), exact: true });
      await expect(range).toHaveAttribute('dir', 'ltr');
      await range.fill(locale === 'ar' ? '١–١٣' : '1–13');
      await expect(scan).toBeEnabled();
      await scan.press('Enter');
      await expect(button(dialog, count('Matching {count}', 2))).toBeVisible();
      await expect(dialog.locator('.duplicate-group').first()).toBeFocused();
      const find = dialog.getByRole('searchbox', { name: t('Find a page or label'), exact: true });
      await find.fill(locale === 'ar' ? '٩' : '9');
      const isolated = dialog.locator('.duplicate-group bdo');
      await expect(isolated).toHaveCount(1);
      await expect(isolated).toHaveAttribute('dir', 'ltr');
      await expect(isolated).toHaveText([9, 10].map(number).join(', '));
      await find.clear();
      await button(dialog, t('Prefer page {page}', { page: number(1) })).tap();
      await button(dialog, count('Similar scans {count}', 1)).tap();
      const checkbox = (page) => dialog.getByRole('checkbox', { name: t('Remove page {page}', { page: number(page) }), exact: true });
      await expect(checkbox(7)).not.toBeChecked();
      await expect(checkbox(8)).not.toBeChecked();
      await expect(dialog.getByText(t('Mark changed areas'), { exact: true })).toBeVisible();
      await button(dialog, t('Slider')).tap();
      const slider = dialog.getByRole('slider', { name: t('Copy comparison divider'), exact: true });
      await expect(slider.locator('..')).toHaveAttribute('dir', 'ltr');
      await slider.press('ArrowRight');
      await expect(slider).toHaveValue('51');
      await checkbox(8).check();
      await expect(checkbox(7)).toBeDisabled();
      await checkbox(8).uncheck();
      const remove = button(dialog, count('Remove {count} pages', 2));
      await expect(remove).toBeEnabled();
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: evidence.outputPath(`${locale}-duplicates-320.png`) });
      await remove.press('Enter');
      const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
      await expect(overview).toContainText(count('Removed {count} pages. You can undo this edit.', 2));
      await expect(button(overview, t('Find repeated pages'))).toBeFocused();
      await button(overview, t('Return to editing')).tap();
      const path = evidence.outputPath(`${locale}-duplicates-kept.pdf`);
      const before = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
      const kept = await PDFDocument.load(await save(page, t('Download PDF'), path), { updateMetadata: false, throwOnInvalidObject: true });
      expect(refs(kept)).toEqual(refs(before).filter((_, index) => ![1, 9].includes(index)));
      expect(kept.getForm().getTextField('Register ID').getText()).toBe('003021');
      await button(page, t('Undo PDF edit')).tap();
      expect(await save(page, t('Download PDF'), evidence.outputPath(`${locale}-duplicates-undo.pdf`))).toEqual(Buffer.from(bytes));
      await choose(page, button(page, t('Open file')), 'Replacement copies.pdf', bytes);
      const discard = page.getByRole('dialog', { name: t('Discard unsaved changes?'), exact: true });
      await expect(discard.or(scan)).toBeVisible();
      if (await discard.isVisible()) await button(discard, t('Discard changes')).tap();
      await expect(scan).toBeEnabled();
      expect(transfers).toEqual([]);
    } finally { await page.close(); }
  });
}

test('keeps a certified original readable and downloadable from repeated-page intake', async ({ page }) => {
  const bytes = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(file('Certified original.pdf', bytes));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Find repeated PDF pages', exact: true })).toHaveCount(0);
  const pending = page.waitForEvent('download');
  await button(page, 'Download this PDF').click();
  expect(await readFile(await (await pending).path())).toEqual(bytes);
});
