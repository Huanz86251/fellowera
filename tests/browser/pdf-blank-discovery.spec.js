import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { toolHref } from '../../src/app/web-locales.js';
import { duplexBlankPdf } from '../pdf-blank-pages-fixture.mjs';
import { unexpectedPdfRequests } from './pdf-reader-tool.js';

const task = 'remove-blank-pdf-pages';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const file = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function chooseFile(page, control, name, bytes) {
  const pickerEvent = page.waitForEvent('filechooser');
  await control.tap();
  const picker = await pickerEvent;
  await picker.setFiles(file(name, bytes));
}

async function savePdf(page, t, path) {
  const pending = page.waitForEvent('download');
  await button(page.getByRole('region', { name: t('PDF editor'), exact: true }), t('Download PDF')).tap();
  await (await pending).saveAs(path);
  const bytes = await readFile(path);
  return PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
}

for (const locale of ['ar', 'fr']) {
  test(`reviews protected and ambiguous scan backs from the ${locale} guide at 320 pixels`, async ({ browser, baseURL }, evidence) => {
    test.setTimeout(90_000);
    const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
    try {
      const { messages, tools } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
      const number = new Intl.NumberFormat(locale).format;
      const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, id) => values[id] ?? token);
      const count = (key, value) => t(key, { count: number(value) });
      const original = await duplexBlankPdf();
      const transfers = unexpectedPdfRequests(page, baseURL);
      await page.goto(toolHref(task, locale));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[task][0]);
      await chooseFile(page, button(page.locator('.tool-page-actions'), t('Choose PDF')), 'Duplex scan.pdf', original);
      const dialog = page.getByRole('dialog', { name: t('Find blank PDF pages'), exact: true });
      await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      const complete = t('Checked {done} of {total} pages', { done: number(14), total: number(14) });
      await expect(dialog).toContainText(complete);
      const checkbox = (page) => dialog.getByRole('checkbox', { name: t('Remove page {page}', { page: number(page) }), exact: true });
      for (const index of [2, 9, 11]) await expect(checkbox(index)).toBeChecked();
      await expect(checkbox(6)).not.toBeChecked();
      await expect(checkbox(8)).toHaveCount(0);
      await button(dialog, t('Preview page {page}', { page: number(6) })).tap();
      await expect(dialog.getByRole('img', { name: t('Original page {page}', { page: number(6) }) })).toBeVisible();
      await expect(dialog.getByText(t('Check edges or paper tone')).first()).toBeVisible();
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: evidence.outputPath(`${locale}-blank-review-320.png`) });
      await button(dialog, count('Remove {count} pages', 3)).press('Enter');
      const overview = page.getByRole('dialog', { name: t('Page overview'), exact: true });
      await expect(overview).toContainText(count('Removed {count} pages. You can undo this edit.', 3));
      await expect(button(overview, t('Find blank pages'))).toBeFocused();
      await button(overview, t('Undo page operation')).press('Enter');
      await expect(overview).toContainText(t('{count} of {total} pages selected', { count: number(1), total: number(14) }));
      await button(overview, t('Redo page operation')).press('Enter');
      await expect(overview).toContainText(t('{count} of {total} pages selected', { count: number(1), total: number(11) }));
      await button(overview, t('Return to editing')).tap();
      const saved = await savePdf(page, t, evidence.outputPath(`${locale}-blank-kept.pdf`));
      const before = await PDFDocument.load(original, { updateMetadata: false, throwOnInvalidObject: true });
      const refs = (pdf) => pdf.getPages().map((item) => item.ref.objectNumber);
      expect(refs(saved)).toEqual(refs(before).filter((_, index) => ![1, 8, 10].includes(index)));
      expect(saved.getForm().getTextField('Register ID').getText()).toBe('003021');
      expect(saved.catalog.get(PDFName.of('StructTreeRoot'))).toBeDefined();
      await chooseFile(page, button(page, t('Open file')), 'Replacement duplex.pdf', original);
      const discard = page.getByRole('dialog', { name: t('Discard unsaved changes?'), exact: true });
      await expect(discard).toBeVisible();
      await button(discard, t('Discard changes')).tap();
      await expect(dialog).toContainText(complete);
      await expect(checkbox(6)).not.toBeChecked();
      expect(transfers).toEqual([]);
    } finally { await page.close(); }
  });
}

test('keeps the certified original readable and downloadable from the blank-page guide', async ({ page }) => {
  const bytes = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(task, 'en'));
  await page.locator('input[type=file]').first().setInputFiles(file('Certified original.pdf', bytes));
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Find blank PDF pages', exact: true })).toHaveCount(0);
  const pending = page.waitForEvent('download');
  await button(page, 'Download this PDF').click();
  expect(await readFile(await (await pending).path())).toEqual(bytes);
});
