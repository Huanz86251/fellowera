import { expect, test } from '@playwright/test';
import { notFoundPage } from '../../tools/not-found-page.mjs';
import { toolPages } from '../../src/app/tool-pages.js';
import { toolHref } from '../../src/app/web-locales.js';

async function openMissingPage(page) {
  await page.route('**/nested/deleted/address', route => route.fulfill({
    status: 404, contentType: 'text/html; charset=utf-8', body: notFoundPage(),
    headers: { 'Content-Security-Policy': "frame-ancestors 'none'" },
  }));
  const response = await page.goto('/nested/deleted/address');
  expect(response.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
}

test('a nested 404 supports local search and keyboard navigation on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openMissingPage(page);
  const input = page.getByRole('searchbox', { name: 'Find a tool' });
  const links = page.locator('li:visible a');
  await expect(links).toHaveCount(6);
  await expect(page.getByRole('link', { name: 'LaTeX editor' })).toHaveAttribute('href', '/latex/');
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  for (const query of ['拆分', '分割', 'تقسيم', 'ＳＰＬＩＴ ＰＤＦ']) {
    await input.fill(query);
    await expect(page.locator('li:visible a[href="/split-pdf-en.html"]')).toBeVisible();
  }
  await input.fill('split-PDF');
  await expect(links.first()).toHaveAttribute('href', '/split-pdf-en.html');
  await input.press('Enter');
  await expect(links.first()).toBeFocused();
  await input.fill('<img src="not-a-tool">');
  await expect(links).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('No matching tools');
  await input.press('Escape');
  await expect(links).toHaveCount(6);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(requests).toEqual([]);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('a nested 404 lists every tool and still offers a way home', async ({ page }) => {
    await openMissingPage(page);
    await expect(page.getByRole('searchbox')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'All tools' })).toHaveAttribute('href', '/');
    const links = await page.locator('li:visible a').evaluateAll(items => items.map(item => item.pathname));
    const expected = ['/latex/', ...Object.keys(toolPages).map(id => toolHref(id, 'en').slice(1))];
    expect(links.sort()).toEqual(expected.sort());
  });
});
