import { expect, test } from '@playwright/test';
import { toolHref } from '../../src/app/web-locales.js';

test('search from a tool page offers a useful fallback and keeps focus on close', async ({page}) => {
  await page.setViewportSize({ width: 1350, height: 795 });
  await page.goto('./compress-pdf-en.html');
  const opener = page.locator('.discovery-wide-nav .discover-search-trigger');
  await opener.click();
  const popup = page.getByRole('dialog', { name: 'Search tools' });
  const input = popup.getByRole('searchbox');
  await expect(input).toBeFocused();
  await input.fill('unlisted json operation');
  await expect(popup.getByRole('status')).toContainText('No matching tools');
  await expect(popup.locator('a[href="./json-viewer-en.html"]')).toBeVisible();
  await expect(popup.getByRole('link', {name: /All tools/})).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue('unlisted json operation');
  await input.fill('jpg en pdf');
  await input.press('ArrowDown');
  const first = popup.locator('.home-tool-results a').first();
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('href', './jpg-to-pdf-en.html');
  await first.press('Escape');
  await expect(input).toHaveValue('');
  await input.press('Escape');
  await expect(opener).toBeFocused();
  await page.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  await input.fill('watermark pdf');
  await input.press('Enter');
  await expect(page).toHaveURL(/\/add-watermark-to-pdf-en\.html$/);
});

test('compact navigation searches from a localized tool and the home page', async ({page}) => {
  await page.setViewportSize({ width: 360, height: 700 });
  for (const tool of ['pdf-to-word', null]) {
    await page.goto(toolHref(tool, 'ar'));
    const nav = page.locator('.discovery-compact-nav');
    await nav.locator('summary').first().click();
    await nav.locator('.discover-search-trigger').click();
    const field = page.locator('.home-tool-search input[type=search]');
    await expect(field).toBeFocused();
    await field.fill('pdf去密码');
    await expect(page.locator('.home-tool-results a').first()).toHaveAttribute('href', './unlock-pdf-ar.html');
    await expect(nav).not.toHaveAttribute('open', '');
    expect(await page.locator('.home-tool-results').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
});

test('a PDF without protection needs no password or permission error', async ({page}) => {
  await page.goto('./unlock-pdf-en.html');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Choose PDF', exact: true }).click()]);
  await picker.setFiles('public/latex/sample.pdf');
  const status = page.getByText('This PDF has no password. You can use it as it is.');
  await expect(status).toBeVisible();
  await expect(status.locator('..').getByRole('link')).toHaveAttribute('href', './protect-pdf-en.html');
  await expect(page.locator('.pdf-protection-dialog')).toHaveCount(0);
});

for (const language of ['en', 'de', 'ar']) {
  test('reader export actions stay inside the reading pane · ' + language, async ({page}) => {
    await page.goto(toolHref('json-viewer', language));
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.tool-page-actions button.primary').first().click()]);
    await picker.setFiles({name: 'records.json', mimeType: 'application/json', buffer: Buffer.from('[{"name":"Poplar","count":4}]')});
    const exportButton = page.locator('.reader-workflow-controls > button').first();
    await expect(exportButton).toBeVisible();
    for (const width of [768, 900, 1024, 1060, 1095, 1100, 1280]) {
      await page.setViewportSize({width, height:768});
      const paste = await page.locator('.paste-new-document').boundingBox();
      const output = await exportButton.boundingBox();
      expect(output.x + output.width <= paste.x + 1 || paste.x + paste.width <= output.x + 1).toBe(true);
      expect(await page.locator('.reader-workflows').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
    await exportButton.click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });
}
