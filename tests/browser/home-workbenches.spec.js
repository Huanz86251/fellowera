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

for (const javaScriptEnabled of [false, true]) {
  test.describe(javaScriptEnabled ? 'interactive task links' : 'static task links', () => {
    test.use({ javaScriptEnabled });
    test('shares PDF tasks across menus and leads More with everyday operations', async ({ page }) => {
      await page.goto('./');
      if (javaScriptEnabled) await expect(page.locator('button.home-open')).toBeVisible();
      const entries = async selector => page.locator(selector).evaluateAll(items => items.map(a => [a.textContent.trim(), a.getAttribute('href')]));
      const labels = ['PDF Editor', 'Merge PDFs', 'Split PDF', 'Compress PDF', 'PDF to Word',
        'Sign PDF', 'Fill form', 'PDF OCR', 'PDF → JPG', 'Organize pages'];
      const expected = popular.map((id, i) => [labels[i], toolHref(id, 'en')]);
      for (const selector of ['.discovery-wide-nav .discovery-pdf-options', '.discovery-compact-nav .discovery-pdf-options', '.home-popular-pdf']) {
        expect(await entries(selector + ' a:not(.workspace-group-link)')).toEqual(expected);
      }
      await page.locator('.home-more-pdf summary').press('Enter');
      const first = await entries('.home-more-pdf a');
      expect(first[0][0]).toBe('Photos to PDF');
      expect(first.slice(0, 11).map(([, route]) => route)).toEqual(['jpg-to-pdf', 'unlock-pdf', 'protect-pdf',
        'add-watermark-to-pdf', 'add-page-numbers-to-pdf', 'delete-pdf-pages', 'rotate-pdf', 'redact-pdf',
        'compare-pdf', 'pdf-to-excel', 'crop-pdf'].map(id => toolHref(id, 'en')));
      await expect(page.locator('.converter-pairs a[href="' + toolHref('jpg-to-pdf', 'en') + '"]')).toHaveText('Photos to PDF');
    });
    test('links to review, collaboration, Overleaf and the MCP guide in English and Arabic', async ({ page }) => {
      for (const language of ['en', 'ar']) {
        await page.goto(toolHref(null, language));
        if (javaScriptEnabled) await expect(page.locator('button.home-open')).toBeVisible();
        const shortcuts = page.locator('.home-latex-shortcuts');
        await expect(shortcuts).toContainText(/Claude.*ChatGPT/u);
        const routes = await shortcuts.getByRole('link').evaluateAll(links => links.map(link => link.href));
        const workbench = await page.locator('[data-workbench="latex"]').getAttribute('href');
        expect(routes.slice(0, 3)).toEqual(['review', 'collaboration', 'overleaf'].map(view => {
          const url = new URL(workbench, page.url());
          url.searchParams.set('view', view);
          return url.href;
        }));
        expect(new URL(routes[3]).pathname).toBe('/latex-mcp/');
        await expect(page.locator('[data-workbench="diagram"]')).toContainText('Visio · draw.io · XMind');
        if (language === 'ar') await expect(page.locator('.home-local-notice')).toContainText('الملفات المحلية');
      }
    });
  });
}

test('offers split, compress, sign and export in a narrow touch menu without clipping', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto('./ar.html');
    await expect(page.locator('button.home-open')).toBeVisible();
    const menu = page.locator('.discovery-compact-nav');
    await menu.locator('summary').tap();
    for (const id of ['split-pdf', 'compress-pdf', 'sign-pdf', 'pdf-to-word']) {
      const link = menu.locator('a[href="' + toolHref(id, 'ar') + '"]');
      await expect(link).toBeInViewport({ ratio: 1 });
      await link.tap({ trial: true });
    }
    await menu.locator('a[href="' + toolHref('sign-pdf', 'ar') + '"]').tap();
    await expect(page.locator('.tool-landing h1')).toBeVisible();
  } finally { await context.close(); }
});
