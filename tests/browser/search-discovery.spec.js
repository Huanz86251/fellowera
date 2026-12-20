import { expect, test } from '@playwright/test';
import { toolHref } from '../../src/app/web-locales.js';

test('search covers supported conversions and offers clear alternatives on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 770 });
  await page.goto('./');
  const input = page.locator('.home-tool-search input[type="search"]');
  const results = page.locator('.home-tool-results');
  const first = results.getByRole('link').first();
  for (const [query, target, detail] of [
    ['doc to pdf', 'word-to-pdf', 'Save the DOC file as DOCX'],
    ['docx', 'word-to-pdf', 'Import a Word Manuscript'],
    ['JSON to CSV', 'json-viewer', 'Download another format and choose CSV'],
    ['Excel to JSON', 'excel-viewer', 'Export table and choose JSON'],
    ['remove password', 'protect-pdf', 'current permissions password'],
    ['HEIC to PDF', 'jpg-to-pdf', 'not supported'],
    ['translate PDF', 'pdf-to-text', 'translation is unavailable'],
  ]) {
    await input.fill(query);
    await expect(first).toHaveAttribute('href', toolHref(target, 'en'));
    await expect(results).toContainText(detail);
    await expect(results).toBeVisible();
    expect(await results.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
  // Never silently send unsupported searches to a neighbouring task.
  await input.press('Enter');
  await expect(input).toHaveValue('translate PDF');
  await input.press('ArrowDown');
  await expect(first).toBeFocused();
  await first.press('Escape');
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await input.fill('JSON ↔ CSV');
  await expect(results.getByRole('link')).toHaveCount(2);
  await expect(results).toContainText('choose CSV');
  await expect(results).toContainText('choose JSON');
  await input.press('Enter');
  await expect(first).toBeFocused();
  await first.press('Escape');
  await input.fill('Import Overleaf');
  await expect(first).toContainText('Open LaTeX workbench');
  await expect(results).toContainText('Open ZIP');
});

test('search keeps Japanese, German and RTL results in the chosen language', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const input = page.locator('.home-tool-search input[type="search"]');
  const results = page.locator('.home-tool-results');
  for (const [locale, signature, edit, translation, note] of [
    ['de', 'PDF unterschreiben', 'PDF bearbeiten', 'PDF übersetzen', 'übersetzen'],
    ['ja', 'PDF 署名', 'PDF 編集', 'PDF翻訳', '翻訳'],
    ['ar', 'توقيع PDF', 'تحرير PDF', 'ترجمة PDF', 'ترجمة'],
  ]) {
    await page.goto(toolHref(null, locale));
    for (const [query, target] of [[signature, 'sign-pdf'], [edit, 'pdf-editor'], [translation, 'pdf-to-text']]) {
      await input.fill(query);
      await expect(results.getByRole('link').first()).toHaveAttribute('href', toolHref(target, locale));
      await expect(results).toBeVisible();
    }
    await expect(results).toContainText(note);
    expect(await results.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
});
