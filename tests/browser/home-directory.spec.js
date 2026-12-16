import { expect, test } from '@playwright/test';
import { toolGroupHeadingId, toolPages } from '../../src/app/tool-pages.js';
import { toolHref } from '../../src/app/web-locales.js';

const featured = [
  'search-pdf', 'remove-pdf-metadata', 'batch-replace-pdf-text', 'flatten-pdf-form-fields',
  'add-pdf-table-of-contents', 'pdf-bates-numbering', 'csv-to-excel', 'csv-viewer', 'excel-to-csv',
  'excel-viewer', 'latex-zip-to-pdf', 'latex-templates', 'latex-citations', 'latex-word-import',
  'json-formatter', 'json-viewer', 'json-validator', 'json-diff', 'json-schema-generator',
];

for (const javaScriptEnabled of [false, true]) {
  test.describe(javaScriptEnabled ? 'interactive directory' : 'static directory', () => {
    test.use({ javaScriptEnabled });
    test('describes local processing and links directly to the English tools', async ({ page }) => {
      await page.goto('./');
      if (javaScriptEnabled) await expect(page.locator('button.home-open')).toBeVisible();
      const hero = page.locator('.home-hero');
      await expect(hero.locator('h1')).toHaveText(/PDF.*LaTeX.*JSON.*Excel.*browser/u);
      await expect(hero).toContainText('without creating an account or uploading your files');
      await expect(hero).toContainText('online project');
      await expect(hero.getByRole('link', { name: 'LaTeX editor', exact: true })).toHaveAttribute('href', './latex/');

      const directory = page.locator('.tool-directory');
      await expect(directory.locator('.home-featured-tools a')).toHaveCount(featured.length);
      for (const id of featured) {
        const group = directory.locator('section[aria-labelledby="' + toolGroupHeadingId(toolPages[id].group) + '"]');
        const link = group.locator('a[href="' + toolHref(id, 'en') + '"]');
        await expect(link).toHaveCount(1);
        await expect(link).toHaveAccessibleDescription(/\S+/u);
      }
      // Vite serves CSS via JavaScript during development and as a stylesheet in a build.
      const hasStyles = javaScriptEnabled || await page.locator('link[rel="stylesheet"]').count() > 0;
      if (hasStyles) for (const width of [320, 1280]) {
        await page.setViewportSize({ width, height: 720 });
        const overflow = await page.locator('.home-hero, .home-local-work, .home-featured-tools, .tool-conversion-note')
          .evaluateAll((nodes) => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className));
        expect(overflow).toEqual([]);
      }
      await page.goto(toolHref(null, 'zh'));
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
      await expect(page.locator('.home-local-work, .home-featured-tools')).toHaveCount(0);
      await expect(page.locator('.tool-directory a[href="' + toolHref('search-pdf', 'zh') + '"]')).toHaveCount(1);
    });
  });
}
