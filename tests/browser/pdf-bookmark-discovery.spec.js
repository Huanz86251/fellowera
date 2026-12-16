import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { baseToolCopy } from '../../src/app/tool-copy.js';
import { toolHref } from '../../src/app/web-locales.js';
import { fillableWorkOrderPdf } from '../pdf-fixture.mjs';

const route = 'add-pdf-bookmarks';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

for (const setup of [
  { locale: 'en', width: 1440, height: 1000, invalid: '8', target: '3', title: 'Final inspection · 检查' },
  { locale: 'ar', width: 1920, height: 1080, invalid: '٨', target: '٣', title: 'المراجعة النهائية · 检查' },
]) {
  const { locale, width, height, invalid, target, title } = setup;
  test(`creates a native PDF bookmark from the ${locale} desktop guide`, async ({ page }, proof) => {
    test.setTimeout(60_000);
    const { messages, tools } = locale === 'en' ? baseToolCopy('en') :
      JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url), 'utf8'));
    const t = (key, values = {}) => (messages[key] ?? key).replace(/\{([a-z]+)\}/gu, (token, name) => values[name] ?? token);
    await page.setViewportSize({ width, height });
    await page.goto(toolHref(route, locale));
    await expect(page.getByRole('heading', { level: 1 })).toContainText(tools[route][0]);
    const source = Buffer.from(await fillableWorkOrderPdf());
    await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles({ name: 'Inspection report.pdf', mimeType: 'application/pdf', buffer: source });
    const panel = page.locator('.pdf-bookmark-panel');
    const add = button(panel, t('Add bookmark'));
    await expect(add).toBeEnabled();
    await add.click();
    const dialog = page.getByRole('dialog', { name: t('Add bookmark'), exact: true });
    await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const name = dialog.getByLabel(t('Bookmark title'), { exact: true });
    await expect(name).toBeFocused();
    await page.keyboard.insertText(title);
    const destination = dialog.getByRole('combobox', { name: t('Destination'), exact: true });
    await expect(destination).toHaveValue('page');
    const [first, total] = await page.evaluate(() => {
      const format = new Intl.NumberFormat(document.documentElement.lang, { useGrouping: false }).format;
      return document.documentElement.dir === 'rtl' ? ['\u2066' + format(1), format(3) + '\u2069'] : [format(1), format(3)];
    });
    const pageNumber = dialog.getByLabel(t('Page number ({first}–{total})', { first, total }), { exact: true });
    if (locale === 'ar') expect(await pageNumber.evaluate((input) => {
      const rangeText = [...input.parentElement.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.includes('\u2066'));
      if (!rangeText) return false;
      const start = rangeText.textContent.indexOf('\u2066') + 1;
      const end = rangeText.textContent.indexOf('\u2069') - 1;
      const measure = (index) => {
        const range = document.createRange();
        range.setStart(rangeText, index);
        range.setEnd(rangeText, index + 1);
        return range.getBoundingClientRect().left;
      };
      return start < end && measure(start) < measure(end);
    })).toBe(true);
    const commit = button(dialog, t('Add bookmark'));
    await pageNumber.fill(invalid);
    await expect(pageNumber).toHaveAttribute('aria-invalid', 'true');
    await expect(commit).toBeDisabled();
    await pageNumber.fill(target);
    await expect(pageNumber).toHaveAttribute('aria-invalid', 'false');
    await expect(commit).toBeEnabled();
    await page.screenshot({ path: proof.outputPath(`desktop-bookmark-${locale}.png`) });
    await commit.click();
    await expect(button(panel, title)).toBeVisible();
    const [file] = await Promise.all([page.waitForEvent('download'), button(page, t('Download PDF')).click()]);
    expect(await file.failure()).toBeNull();
    const output = await readFile(await file.path());
    const data = await PDFDocument.load(output, { updateMetadata: false, throwOnInvalidObject: true });
    expect(data.getPageCount()).toBe(3);
    expect(data.getForm().getFields()).toHaveLength(8);
    const task = getDocument({ data: new Uint8Array(output), verbosity: 0 });
    try {
      const document = await task.promise;
      const [bookmark] = await document.getOutline();
      expect(bookmark.title).toBe(title);
      expect(await document.getPageIndex(bookmark.dest[0])).toBe(2);
    } finally { await task.destroy(); }
  });
}
