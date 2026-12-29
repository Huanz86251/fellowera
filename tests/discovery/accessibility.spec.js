import { expect, test } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { toolHref, webLocales } from '../../src/app/web-locales.js';

async function scan(page, rules) {
  await page.evaluate(() => document.fonts.ready);
  const builder = new AxeBuilder({ page });
  if (rules) builder.withRules(rules);
  else builder.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
  const result = await builder.analyze();
  expect(result.passes.length, 'axe must inspect the rendered application').toBeGreaterThan(0);
  const failures = result.violations.map(({ id, help, helpUrl, nodes }) => ({
    id, help, helpUrl, count: nodes.length,
    examples: nodes.slice(0, 3).map(({ target, failureSummary }) => ({ target, failureSummary })),
  }));
  expect(failures).toEqual([]);
}

async function visit(page, tool, language) {
  await page.goto(toolHref(tool, language));
  // Wait for the interactive shell, not the static directory that precedes it.
  await expect(page.locator('.public-discovery:not(.static-tool-shell) h1').first()).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

for (const [language, width] of [['en', 1280], ['ar', 360]]) {
  test('home links and format descriptions in ' + language, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await visit(page, null, language);
    await expect(page.locator('[data-workbench="diagram"]')).toHaveAccessibleDescription('Visio · draw.io · XMind');
    await expect(page.locator('.home-conversion-shortcuts a').first()).toHaveAccessibleName('Word → PDF');
    await scan(page);
  });
}

test('keyboard search results for a file conversion', async ({ page }) => {
  await visit(page, null, 'en');
  const search = page.locator('.home-search-row input[type="search"]');
  await search.fill('CSV to Excel');
  const first = page.locator('.home-search-row .home-tool-results a').first();
  await expect(first).toHaveAttribute('href', toolHref('csv-to-excel', 'en'));
  await search.press('ArrowDown');
  await expect(first).toBeFocused();
  await scan(page);
});

for (const [tool, language = 'en', width = 1280] of [
  ['pdf-editor'], ['compress-pdf'], ['office-to-pdf'], ['csv-to-excel'], ['yaml-json'],
  ['json-viewer'], ['excel-viewer'], ['diagram-editor'], ['pdf-editor', 'ja', 375], ['pdf-to-word', 'fr', 375],
]) {
  test(tool + ' in ' + language, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await visit(page, tool, language);
    await expect(page.locator('.tool-landing')).toBeVisible();
    if (tool === 'json-viewer' || tool === 'excel-viewer') {
      const links = page.locator('.tool-related a');
      await expect(links.first()).toBeVisible();
      for (const link of await links.all()) {
        await expect(link).toHaveAccessibleDescription(await link.locator('small').innerText());
      }
    }
    await scan(page);
  });
}

test('LaTeX project chooser', async ({ page }) => {
  await page.goto('./latex/?lang=en');
  await expect(page.locator('main.latex-landing button').first()).toBeVisible();
  await scan(page);
});

for (const [language, create] of [['en', 'New drawing'], ['de', 'Neue Zeichnung']]) {
  test('new drawing toolbar in ' + language, async ({ page }) => {
    if (language === 'de') await page.setViewportSize({ width: 320, height: 568 });
    await visit(page, null, language);
    await page.locator('[data-workbench="diagram"]').click();
    await page.getByRole('button', { name: create, exact: true }).click();
    await expect(page.locator('.diagram-canvas')).toBeVisible();
    await expect(page.locator('.diagram-tool-grid').first()).toBeVisible();
    if (language === 'en') await expect(page.locator('.diagram-tile-star').first()).toBeVisible();
    await scan(page);
  });
}

if (process.env.DISCOVERY_ALL_LOCALES === '1') {
  for (const { id, tag } of webLocales) {
    test('compact drawing controls in ' + tag, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto(toolHref('diagram-editor', id) + '?tool=diagram&view=projects');
      await page.locator('.diagram-home-actions .button.primary').click();
      await expect(page.locator('.diagram-canvas')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', tag);
      await expect(page.locator('.diagram-tool-grid').first()).toBeVisible();
      await scan(page, ['label-content-name-mismatch', 'target-size']);
      // The toolbar scrolls horizontally inside the viewport. The page must not.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    });
  }
}
