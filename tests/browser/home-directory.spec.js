import { expect, test } from '@playwright/test';
import { officeHref, officePages } from '../../src/app/office-pages.js';
import { toolGroupHeadingId, toolPages } from '../../src/app/tool-pages.js';
import { latexWorkbenchHref, toolHref } from '../../src/app/web-locales.js';

const apex = process.env.STRATA_PUBLIC_RELEASE === '1' &&
  process.env.STRATA_SITE_URL?.trim().replace(/\/?$/u, '/') === 'https://fellowera.com/';
const workbench = latexWorkbenchHref('en', undefined, apex ? 'https://fellowera.com/latex/' : './latex/');

async function expectCompleteDirectory(page, language) {
  await page.locator('.home-more-pdf > summary').press('Enter');
  const links = page.locator('.tool-directory .tool-group').getByRole('link');
  const routes = await links.evaluateAll(anchors => anchors.map(link => link.getAttribute('href'))
    .filter(href => !href.startsWith('#')));
  const expected = Object.keys(toolPages).map(id => toolHref(id, language));
  expect(expected).toHaveLength(76);
  for (const id of ['office-to-pdf', 'pdf-to-pdfa', 'yaml-json']) {
    expect(routes).toContain(toolHref(id, language));
  }
  expect(new Set(routes)).toEqual(new Set(expected));
}

test('closes the phone tools menu so the drawing action can be tapped', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./?lang=en');
    const menu = page.locator('.discovery-compact-nav');
    await menu.locator('summary').tap();
    await menu.getByRole('button', { name: 'Diagram Studio', exact: true }).tap();
    await expect(menu).toHaveJSProperty('open', false);
    await page.getByRole('button', { name: 'New drawing', exact: true }).tap({ trial: true });
  } finally {
    await context.close();
  }
});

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

      await expectCompleteDirectory(page, 'en');
      const quick = page.locator('.home-task-actions').getByRole('link');
      const routes = await quick.evaluateAll(links => links.map(link => link.getAttribute('href')));
      expect(routes).toEqual([toolHref('pdf-editor', 'en'), workbench, toolHref('json-viewer', 'en'),
        toolHref('excel-viewer', 'en'), toolHref('diagram-editor', 'en') + '?tool=diagram&view=projects']);
      await expect(hero.getByRole('link', { name: 'Convert files', exact: true }))
        .toHaveAttribute('href', '#tool-group-converters');
      for (const id of Object.keys(officePages)) {
        const shortcut = hero.locator('a[href="' + officeHref(id, 'en') + '"]');
        await expect(shortcut).toBeVisible();
        await expect(shortcut).toHaveAccessibleName(await shortcut.innerText());
        await expect(shortcut).toHaveAccessibleDescription(officePages[id][0]);
      }
      for (const id of ['pdf-to-word', 'csv-to-excel', 'pdf-to-pdfa', 'yaml-json']) {
        const shortcut = hero.locator('a[href="' + toolHref(id, 'en') + '"]');
        await expect(shortcut).toBeVisible();
        await expect(shortcut).toHaveAccessibleName(await shortcut.innerText());
        await expect(shortcut).toHaveAccessibleDescription(toolPages[id].title[1]);
      }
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
        const overflow = await page.locator('.home-hero, .home-local-work, .home-featured-tools, .tool-conversion-note, .home-conversion-shortcuts, .home-task-actions')
          .evaluateAll((nodes) => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className));
        expect(overflow).toEqual([]);
      }
      await page.goto(toolHref(null, 'zh'));
      await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
      if (javaScriptEnabled) await expect(page.locator('button.home-open')).toBeVisible();
      await expectCompleteDirectory(page, 'zh');
      await expect(page.locator('.home-local-work, .home-featured-tools')).toHaveCount(0);
      await expect(page.locator('.tool-directory a[href="' + toolHref('search-pdf', 'zh') + '"]')).toHaveCount(1);
    });

    test('reaches converters from the header and returns from a conversion', async ({ page, baseURL }) => {
      const target = '#tool-group-converters';
      for (const width of [1280, 320]) {
        await page.setViewportSize({ width, height: 720 });
        await page.goto('./');
        if (javaScriptEnabled) await expect(page.locator('button.home-open')).toBeVisible();
        // Development pages without JavaScript have no CSS to switch the header layout.
        const compact = width === 320 && (javaScriptEnabled || await page.locator('link[rel="stylesheet"]').count() > 0);
        const nav = page.locator(compact ? '.discovery-compact-nav' : '.discovery-wide-nav');
        if (compact) await nav.locator('summary').press('Enter');
        const jump = nav.locator('.discovery-converters-link');
        await expect(jump).toHaveAccessibleName('Converters');
        await expect(jump).toHaveAttribute('href', target);
        await jump.press('Enter');
        await expect(page.locator(target)).toBeInViewport();
        const path = toolHref('pdf-to-word', 'en');
        await page.locator('.tool-converter > a[href="' + path + '"]').press('Enter');
        await expect(page).toHaveURL(new URL(path, baseURL).href);
        if (javaScriptEnabled) await expect(page.locator('.static-tool-shell')).toHaveCount(0);
        const back = page.locator('.tool-converters-back');
        await expect(back).toHaveAccessibleName('Converters');
        await back.press('Enter');
        await expect(page).toHaveURL(new URL('./' + target, baseURL).href);
        await expect(page.locator(target)).toBeInViewport();
      }
    });
  });
}

test('keeps the conversion shortcuts readable and in the selected language on small screens', async ({ page }) => {
  for (const [id, width] of [['ar', 320], ['ja', 768]]) {
    await page.setViewportSize({ width, height: 830 });
    await page.goto(toolHref(null, id));
    await expect(page.locator('button.home-open')).toBeVisible();
    const shortcuts = page.locator('.home-conversion-shortcuts');
    await expect(shortcuts.getByRole('link')).toHaveCount(8);
    await expect(shortcuts.locator('a[href="' + toolHref('office-to-pdf', id) + '"]')).toHaveCount(3);
    for (const tool of ['pdf-to-word', 'csv-to-excel', 'pdf-to-pdfa', 'yaml-json']) {
      await expect(shortcuts.locator('a[href="' + toolHref(tool, id) + '"]')).toBeVisible();
    }
    const labels = shortcuts.locator('bdi[dir="ltr"]');
    await expect(labels).toHaveText(['Word → PDF', 'Excel → PDF', 'PowerPoint → PDF', 'PDF → PDF/A', 'PDF → Word', 'CSV → Excel', 'YAML ↔ JSON']);
    await expect(shortcuts.locator('a').first()).toHaveAccessibleName('Word → PDF');
    await expect(shortcuts.locator('a').first()).toHaveAccessibleDescription(id === 'ar' ? /Word إلى PDF/u : /Word ファイルを PDF に変換/u);
    expect(await shortcuts.evaluate(root => [root, ...root.children].every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    await shortcuts.locator('a').first().click();
    await expect(page.locator('.office-converter')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', id);
  }
});
