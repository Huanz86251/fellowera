import { expect, test } from '@playwright/test';
import { openWithExample } from './start-project.mjs';

test.use({ serviceWorkers: 'block' });

const receipt = '8ae6d3cd-2f22-43d2-9b24-c878ce5b3b34';

async function expectManualForm(card) {
  await expect(card.getByRole('textbox')).toBeVisible();
  await expect(card.locator('details, .feedback-notice, input[type="checkbox"], textarea[placeholder], [id$="-hint"]')).toHaveCount(0);
  await expect(card).not.toContainText(/include my stars|public average|overall average|نتائج البحث/iu);
}

async function openEditor(page, baseURL, locale, width) {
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
      const headers = request.postDataJSON().quick ? { 'X-Feedback-Receipt': receipt } : {};
      return route.fulfill({ status: 201, headers, json: {} });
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
  return submissions;
}

for (const { locale, width, rating } of [
  { locale: 'en', width: 1280, rating: 5 },
  { locale: 'ar', width: 320, rating: 1 },
]) test('rates FellowEra from LaTeX Help without sending draft contents · ' + locale, async ({ page, baseURL }, info) => {
  const submissions = await openEditor(page, baseURL, locale, width);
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
  await expectManualForm(card);
  const star = card.getByRole('radio').nth(rating - 1);
  await star.press('Enter');
  await expect(star).toBeChecked();
  const comment = card.getByRole('textbox');
  await comment.fill('Clear preview');
  await comment.press('Control+K');
  await expect(comment).toBeFocused();
  await comment.press('Escape');
  await expect(card).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await expect(comment).toHaveValue('Clear preview');
  await expect(star).toBeChecked();
  await expect(card.locator('.feedback-send')).toBeInViewport();
  expect(await help.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('feedback-' + locale + '.png') });
  expect(submissions).toEqual([]);
  await card.locator('.feedback-send').click();
  await expect(card.getByRole('textbox')).toHaveCount(0);
  expect(submissions).toHaveLength(1);
  expect(submissions[0].body).toEqual({
    locale, tool: 'latex-editor', rating, message: 'Clear preview', shareRating: true,
  });
  expect(submissions[0].headers.referer).toBeUndefined();
  await card.locator('.feedback-send').press('Enter');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(launcher).toBeFocused();
});

test('quick rating leaves LaTeX unchanged and accepts a later comment through Help', async ({ page, baseURL }) => {
  const submissions = await openEditor(page, baseURL, 'en', 1024);
  const launcher = page.locator('.latex-topbar .latex-help-trigger');
  const source = page.locator('.latex-source .cm-content');
  await expect(source).toBeVisible();
  const before = await source.textContent();
  await page.evaluate(() => {
    sessionStorage.setItem('fellowera.feedback.completed', '1');
    document.dispatchEvent(new Event('fellowera:tool-completed'));
  });
  await launcher.focus();
  const invitation = page.locator('.feedback-invite');
  await expect(invitation).toHaveCount(0);
  await expect(invitation).toBeVisible({ timeout: 35_000 });
  await expect(launcher).toBeFocused();
  await expect(page.locator('.feedback-trigger')).toHaveCount(0);
  await expect(invitation.getByRole('button')).toHaveCount(5);
  await expect(invitation.locator('.feedback-close, .feedback-send, textarea, input')).toHaveCount(0);
  expect(submissions).toEqual([]);
  await invitation.locator('.feedback-pick').nth(3).click();
  await expect(invitation.getByRole('status')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const vote = { locale: 'en', tool: 'latex-editor', rating: 4, message: '', shareRating: true, quick: true };
  expect(submissions.map(request => request.body)).toEqual([vote]);
  await expect(invitation).toBeHidden({ timeout: 5_000 });
  await launcher.click();
  const help = page.locator('dialog.latex-help-drawer');
  await help.locator('.feedback-trigger').click();
  const card = help.locator('.feedback-card');
  await expectManualForm(card);
  await expect(card.getByRole('radio')).toHaveCount(0);
  const comment = card.getByRole('textbox');
  await comment.fill('Useful preview');
  await comment.press('Control+K');
  await expect(comment).toBeFocused();
  expect(submissions).toHaveLength(1);
  await card.locator('.feedback-send').click();
  await expect(card.getByRole('textbox')).toHaveCount(0);
  expect(submissions.map(request => request.body)).toEqual([vote, { receipt, message: 'Useful preview' }]);
  expect(await source.textContent()).toBe(before);
});
