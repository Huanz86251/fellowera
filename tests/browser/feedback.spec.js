import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });
test.setTimeout(60_000);

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = page => page.getByRole('dialog', { name: 'How would you rate FellowEra overall?' });
const consent = card => card.getByRole('checkbox', { name: /FellowEra’s public average.*search results.*comment stays private/iu });

// The hosted build enables the prompt on its own hostname only. Serve every
// asset from the test server and intercept feedback before it leaves the page.
async function open(page, baseURL, path, statuses) {
  const local = new URL(baseURL);
  const html = await (await page.request.get(baseURL)).text();
  const site = html.includes('/@vite/client') ? local.origin : 'https://fellowera.com';
  const requests = [];
  await page.route(/^https?:/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/feedback') {
      requests.push({ method: request.method(), headers: await request.allHeaders(), body: request.postDataJSON() });
      return route.fulfill({ status: statuses.shift() || 503, json: {} });
    }
    if (request.method() !== 'GET' || url.origin !== site || url.pathname.startsWith('/api/')) return route.fulfill({ status: 401 });
    if (site === local.origin) return route.continue();
    const response = await route.fetch({ url: new URL(url.pathname + url.search, local).href, maxRedirects: 0 });
    return route.fulfill({ response });
  });
  await page.context().addCookies([{ name: 'feedback-test', value: 'omit', url: site }]);
  await page.goto(site + path, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.feedback-trigger')).toBeVisible({ timeout: 25_000 });
  return requests;
}

test('waits 20 seconds before offering a rating, leaves focus alone and remembers dismissal', async ({ page, baseURL }) => {
  await page.clock.install();
  const requests = await open(page, baseURL, '/?lang=en', []);
  await page.bringToFront();
  const invite = page.locator('.feedback-box > .feedback-invite');
  const trigger = button(page, 'Give feedback');
  const shortcut = button(page, 'Shortcuts');
  await shortcut.focus();
  await expect(trigger).toBeEnabled();
  await page.clock.runFor(18_000);
  await expect(invite).toBeHidden();
  await page.clock.runFor(3_000);
  await expect(invite).toBeVisible();
  await expect(invite.locator('button.feedback-pick')).toHaveCount(5);
  await expect(shortcut).toBeFocused();
  await invite.locator('button.feedback-close').click();
  await expect(invite).toBeHidden();
  await page.clock.runFor(25_000);
  await expect(invite).toBeHidden();
  await page.reload();
  await expect(trigger).toBeVisible({ timeout: 25_000 });
  await page.clock.runFor(25_000);
  await expect(invite).toBeHidden();
  await trigger.click();
  await expect(consent(dialog(page))).not.toBeChecked();
  expect(requests).toEqual([]);
});

test('defers the invitation while typing or in a dialog and only previews a picked star', async ({ page, baseURL }) => {
  await page.clock.install();
  const requests = await open(page, baseURL, '/?lang=en', []);
  await page.bringToFront();
  const invite = page.locator('.feedback-box > .feedback-invite');
  const search = page.locator('.home-tool-search input').first();
  await search.fill('PDF');
  await page.clock.runFor(22_000);
  await expect(search).toBeFocused();
  await expect(invite).toBeHidden();
  await search.clear();
  await button(page, 'Shortcuts').click();
  await page.clock.runFor(22_000);
  await expect(invite).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(button(page, 'Give feedback')).toBeVisible();
  await page.clock.runFor(22_000);
  await expect(invite).toBeVisible();
  await invite.locator('button.feedback-pick').nth(2).click();
  const card = dialog(page);
  await expect(card.getByRole('radio', { name: '3 out of 5' })).toBeChecked();
  await expect(consent(card)).not.toBeChecked();
  await expect(button(card, 'Send feedback')).toBeEnabled();
  await consent(card).check();
  await button(card, 'Close').click();
  await page.clock.runFor(25_000);
  await expect(invite).toBeHidden();
  await button(page, 'Give feedback').click();
  await expect(consent(card)).not.toBeChecked();
  expect(requests).toEqual([]);
});

test('keeps feedback optional, keyboard accessible and separate from the active document', async ({ page, baseURL }) => {
  const requests = await open(page, baseURL, '/?lang=en', [201]);
  const trigger = button(page, 'Give feedback');
  const card = dialog(page);
  await expect(card).toHaveCount(0);
  await trigger.press('Enter');
  await expect(card.getByRole('radio')).toHaveCount(5);
  await expect(consent(card)).not.toBeChecked();
  await expect(card.getByRole('radio').first()).toBeFocused();
  await expect(button(card, 'Send feedback')).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(card.getByRole('radio').first()).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(card.getByRole('radio', { name: '2 out of 5' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(card).toHaveCount(0);
  await button(page, 'Shortcuts').click();
  await expect(trigger).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(requests).toEqual([]);
  await trigger.click();
  await button(card, 'Send feedback').click();
  await expect(page.getByRole('dialog', { name: 'Thank you for your feedback!' })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].method).toBe('POST');
  expect(requests[0].body).toEqual({ rating: 2, message: '', locale: 'en', tool: 'home' });
  expect(requests[0].headers.origin).toBe(new URL(page.url()).origin);
  expect(requests[0].headers.cookie).toBeUndefined();
  expect(requests[0].headers.referer).toBeUndefined();
  await button(page, 'Done').click();
  await expect(trigger).toBeFocused();
  await page.locator('input[type=file]').first().setInputFiles({
    name: 'local-only.json', mimeType: 'application/json', buffer: Buffer.from('{"note":"local"}'),
  });
  await expect(page.locator('.reader-shell[data-document]')).toBeVisible({ timeout: 15_000 });
  await expect(trigger).toBeHidden();
  expect(requests).toHaveLength(1);
});

test('the compression page asks about FellowEra overall and shares only with explicit consent', async ({ page, baseURL }) => {
  const requests = await open(page, baseURL, '/compress-pdf-en.html', [201, 201]);
  const trigger = button(page, 'Give feedback');
  const card = dialog(page);
  const share = consent(card);
  const send = button(card, 'Send feedback');
  await trigger.click();
  await expect(card.getByRole('radio')).toHaveCount(5);
  await card.getByRole('radio', { name: '5 out of 5' }).check();
  await expect(share).not.toBeChecked();
  await card.getByRole('textbox').fill('A private comment.');
  await send.click();
  await expect(button(page, 'Done')).toBeVisible();
  expect(requests[0].body).toEqual({ rating: 5, message: 'A private comment.', locale: 'en', tool: 'compress-pdf' });

  await page.reload();
  await trigger.click({ timeout: 25_000 });
  await card.getByRole('radio', { name: '1 out of 5' }).check();
  await share.press('Enter');
  await expect(share).toBeChecked();
  expect(requests).toHaveLength(1);
  await share.press('Escape');
  await trigger.click();
  await expect(share).not.toBeChecked();
  await card.getByRole('textbox').fill('Still private.');
  await share.press('Space');
  await expect(share).toBeChecked();
  await send.click();
  await expect(button(page, 'Done')).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1].body).toEqual({ rating: 1, message: 'Still private.', locale: 'en', tool: 'compress-pdf', shareRating: true });
});

test('offers the same optional rating on YAML and retains a Unicode comment for an explicit retry', async ({ page, baseURL }) => {
  const requests = await open(page, baseURL, '/yaml-json-en.html', [503, 400, 201]);
  await button(page, 'Give feedback').click();
  const card = dialog(page);
  await expect(consent(card)).not.toBeChecked();
  await card.getByRole('radio', { name: '1 out of 5' }).check();
  const field = card.getByRole('textbox', { name: 'Comment (optional)' });
  const send = button(card, 'Send feedback');
  const message = '🌿'.repeat(500);
  await field.fill(message + '!');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(send).toBeDisabled();
  await field.fill(message);
  await send.click();
  await expect(card.getByRole('alert')).toContainText('Please try again');
  await expect(field).toHaveValue(message);
  expect(requests).toHaveLength(1);
  expect(requests[0].body).toEqual({ rating: 1, message, locale: 'en', tool: 'yaml-json' });
  await send.click();
  await expect(card.getByRole('alert')).toContainText('500 characters');
  await field.fill('Check the small print.');
  await consent(card).check();
  await send.click();
  await expect(button(page, 'Done')).toBeVisible();
  expect(requests).toHaveLength(3);
  expect(requests[2].body).toEqual({ rating: 1, message: 'Check the small print.', locale: 'en', tool: 'yaml-json', shareRating: true });
});

test.describe('phone layout', () => {
  test.use({ viewport: { width: 320, height: 600 }, hasTouch: true, isMobile: true });
  test('keeps the RTL tool controls clear and explains the daily limit', async ({ page, baseURL }) => {
    const requests = await open(page, baseURL, '/compress-pdf-ar.html', [429]);
    const trigger = button(page, 'إبداء الرأي');
    const scroll = await page.locator('.discovery-scroll').boundingBox();
    expect((await trigger.boundingBox()).y).toBeGreaterThanOrEqual(scroll.y + scroll.height - 1);
    await trigger.tap();
    const card = page.getByRole('dialog', { name: 'كيف تقيّم تطبيق FellowEra بشكل عام؟' });
    await expect(card).toHaveCSS('direction', 'rtl');
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const stars = card.getByRole('radio');
    expect((await stars.first().boundingBox()).x).toBeGreaterThan((await stars.last().boundingBox()).x);
    await stars.last().tap();
    const share = card.getByRole('checkbox', { name: /نتائج البحث/u });
    await expect(share).not.toBeChecked();
    await share.tap();
    await expect(share).toBeChecked();
    const send = button(card, 'إرسال رأيك');
    await send.tap();
    await expect(card.getByRole('alert')).toContainText('24 ساعة');
    await expect(send).toBeDisabled();
    expect(requests.map(({ body }) => body)).toEqual([{ rating: 5, message: '', locale: 'ar', tool: 'compress-pdf', shareRating: true }]);
  });
});
