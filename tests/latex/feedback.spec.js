import { expect, test } from '@playwright/test';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

for (const { locale, width, share } of [
  { locale: 'en', width: 1280, share: false },
  { locale: 'ar', width: 320, share: true },
]) test('rates FellowEra from LaTeX Help without sending draft contents · ' + locale, async ({ page, baseURL }, info) => {
  const base = new URL(baseURL);
  const html = await (await page.request.get(new URL('/latex/', base).href)).text();
  // A built release uses a hostname gate. Serve its assets entirely from the local fixture.
  const origin = html.includes('/@vite/client') ? base.origin : 'https://fellowera.com';
  const submissions = [];
  await page.route(/^https?:/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/feedback') {
      submissions.push({ body: request.postDataJSON(), headers: await request.allHeaders() });
      return route.fulfill({ status: 201, json: {} });
    }
    if (url.origin !== origin || request.method() !== 'GET' || url.pathname.startsWith('/api/')) {
      return route.fulfill({ status: 401 });
    }
    if (origin === base.origin) return route.continue();
    const response = await route.fetch({ url: new URL(url.pathname + url.search, base).href, maxRedirects: 0 });
    return route.fulfill({ response });
  });

  await page.setViewportSize({ width, height: 720 });
  await page.emulateMedia({ colorScheme: locale === 'ar' ? 'dark' : 'light' });
  await openWithExample(page, origin + '/latex/?lang=' + locale);
  const launcher = page.locator('.latex-topbar .latex-help-trigger');
  await expect(page.locator('.feedback-trigger')).toHaveCount(0);
  await launcher.press('Enter');
  const help = page.locator('dialog.latex-help-drawer');
  const search = help.getByRole('combobox');
  const trigger = help.locator('.feedback-trigger');
  await expect(search).toBeFocused();
  await expect(trigger).toHaveAccessibleName(locale === 'en' ? 'Give feedback' : 'إبداء الرأي');
  await search.fill('main.tex');
  await expect(trigger).toHaveCount(0);
  await search.clear();
  await trigger.press('Enter');
  const card = help.locator('.feedback-card');
  await expect(card.getByRole('heading')).toContainText('FellowEra');
  await expect(card.getByRole('radio').first()).toBeFocused();
  await expect(card.getByRole('checkbox')).not.toBeChecked();
  await card.getByRole('radio').last().press('Enter');
  await card.getByRole('checkbox').check();
  const comment = card.getByRole('textbox');
  await comment.fill('Clear preview');
  await comment.press('Control+K');
  await expect(comment).toBeFocused();
  await comment.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await expect(comment).toHaveValue('Clear preview');
  await expect(card.getByRole('checkbox')).not.toBeChecked();
  if (share) await card.getByRole('checkbox').check();
  await expect(card.locator('.feedback-send')).toBeInViewport();
  expect(await help.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('feedback-' + locale + '.png') });
  expect(submissions).toEqual([]);
  await card.locator('.feedback-send').click();
  await expect(card.getByRole('textbox')).toHaveCount(0);
  expect(submissions).toHaveLength(1);
  expect(submissions[0].body).toEqual({ locale, tool: 'latex-editor', rating: 5, message: 'Clear preview',
    ...(share ? { shareRating: true } : {}) });
  expect(submissions[0].headers.referer).toBeUndefined();
  await card.locator('.feedback-send').press('Enter');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(launcher).toBeFocused();
});
