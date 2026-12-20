import { expect, test } from '@playwright/test';
import { toolPages } from '../../src/app/tool-pages.js';
import { toolHref } from '../../src/app/web-locales.js';

const popular = [
  'pdf-editor', 'merge-pdf', 'split-pdf', 'compress-pdf', 'pdf-to-word',
  'sign-pdf', 'fill-pdf', 'ocr-pdf', 'pdf-to-jpg', 'organize-pdf',
];

test('keeps the five workbenches in the first view ahead of conversions', async ({ page }) => {
  test.setTimeout(60_000);
  for (const [locale, width, height] of [
    ['en', 1024, 768], ['en', 320, 568], ['ja', 375, 812], ['ar', 375, 812], ['xx', 375, 812],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(locale === 'xx' ? './?lang=xx' : toolHref(null, locale));
    await expect(page.locator('button.home-open')).toBeVisible();
    const cards = page.locator('.home-task-actions');
    const links = cards.getByRole('link');
    expect(await links.evaluateAll(items => items.map(link => link.dataset.workbench)))
      .toEqual(['pdf', 'latex', 'json', 'excel', 'diagram']);
    await expect(cards).toBeInViewport({ ratio: 1 });
    const region = await cards.boundingBox();
    const shortcuts = await page.locator('.home-conversion-shortcuts').boundingBox();
    expect(region.y + region.height).toBeLessThan(shortcuts.y);
    const language = locale === 'xx' ? 'en' : locale;
    await expect(links.first()).toHaveAttribute('href', toolHref('pdf-editor', language));
    if (language === 'en') await expect(links.nth(2)).toHaveAccessibleName('JSON Viewer');
    expect(await links.evaluateAll(items => items.every(link => link.scrollWidth <= link.clientWidth + 1))).toBe(true);
  }
});

test('opens the corresponding viewer from each desktop preview and launches Diagram Studio', async ({ page, baseURL }) => {
  for (const [selector, id] of [['.home-preview-data', 'jsonl-viewer'], ['.home-preview-pdf', 'pdf-viewer']]) {
    await page.goto('./de.html');
    await expect(page.locator('button.home-open')).toBeVisible();
    await page.locator(selector).click();
    await expect(page).toHaveURL(new URL(toolHref(id, 'de'), baseURL).href);
    await expect(page.locator('.tool-landing h1')).toBeVisible();
  }
  await page.goto('./');
  await expect(page.locator('button.home-open')).toBeVisible();
  await page.locator('[data-workbench="diagram"]').press('Enter');
  await expect(page.getByRole('button', { name: 'New drawing', exact: true })).toBeVisible();
});

for (const javaScriptEnabled of [false, true]) {
  test.describe(javaScriptEnabled ? 'live PDF directory' : 'static PDF directory', () => {
    test.use({ javaScriptEnabled });
    test('leads with ten common tasks and keeps every other PDF link in the disclosure', async ({ page }) => {
      await page.goto('./');
      if (javaScriptEnabled) await expect(page.locator('button.home-open')).toBeVisible();
      const pdf = page.locator('[aria-labelledby="tool-group-pdf"]');
      const routes = () => pdf.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')));
      expect(await routes()).toEqual(popular.map(id => toolHref(id, 'en')));
      const summary = pdf.locator('summary');
      await expect(summary).toContainText('More PDF tools');
      await summary.press('Enter');
      const expected = Object.keys(toolPages).filter(id => toolPages[id].group === 'pdf');
      expect((await routes()).sort()).toEqual(expected.map(id => toolHref(id, 'en')).sort());
      await summary.press('Enter');
      expect(await routes()).toHaveLength(popular.length);
    });
  });
}

test('retains the expanded PDF directory and focused link when the locale finishes loading', async ({ page }) => {
  const locale = /\/pt-br(?:-[\w-]+\.js|\.json)(?:\?|$)/u;
  const gate = Promise.withResolvers();
  await page.route(locale, async route => { await gate.promise; await route.continue(); });
  const requested = page.waitForRequest(locale);
  const more = page.locator('.home-more-pdf');
  const link = more.locator('a[href="' + toolHref('search-pdf', 'pt-br') + '"]');
  try {
    await page.goto('./pt-br.html', { waitUntil: 'commit' });
    await requested;
    await more.locator('summary').press('Enter');
    await link.focus();
  } finally { gate.resolve(); }
  await expect(page.locator('button.home-open')).toBeVisible();
  await expect(link).toBeFocused();
  await expect(link).toBeVisible();
});
