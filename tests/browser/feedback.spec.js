import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });
test.setTimeout(60_000);

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = page => page.getByRole('dialog', { name: 'How would you rate FellowEra overall?' });

const receipt = '8ae6d3cd-2f22-43d2-9b24-c878ce5b3b34';

async function expectManualForm(card) {
  await expect(card.getByRole('textbox')).toBeVisible();
  await expect(card.locator('details, .feedback-notice, input[type="checkbox"], textarea[placeholder], [id$="-hint"]')).toHaveCount(0);
  await expect(card).not.toContainText(/include my stars|public average|overall average|نتائج البحث/iu);
}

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
      const status = statuses.shift() || 503;
      const headers = status === 201 && request.postDataJSON().quick ? { 'X-Feedback-Receipt': receipt } : {};
      if (status === 428) headers['X-Feedback-Site-Key'] = 'example-site';
      if (status === 429 && statuses[0] === 'busy') headers['X-Feedback-Limit'] = statuses.shift();
      return route.fulfill({ status, headers, json: {} });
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

// Simulate the privacy-preserving completion signal where the page itself
// has no converter. The YAML test below exercises a real worker end to end.
async function completeTask(page) {
  await page.evaluate(() => {
    sessionStorage.setItem('fellowera.feedback.completed', '1');
    document.dispatchEvent(new Event('fellowera:tool-completed'));
  });
}

test('waiting on a landing page or a failed conversion never asks for a rating', async ({ page, baseURL }) => {
  await page.clock.install();
  const requests = await open(page, baseURL, '/yaml-json-en.html', []);
  await page.bringToFront();
  const invite = page.locator('.feedback-invite');
  const form = page.locator('.yaml-converter');
  const input = form.locator('textarea').first();
  await page.clock.runFor(30_000);
  await expect(invite).toBeHidden();
  await input.fill('list: [');
  await form.locator('[type="submit"]').click();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await page.clock.runFor(10_000);
  await expect(invite).toBeHidden();
  await input.fill('list: [true]');
  await form.locator('[type="submit"]').click();
  await expect(form.locator('textarea').last()).toHaveValue(/true/);
  await page.clock.runFor(3000);
  await expect(invite).toBeVisible();
  await input.click();
  await expect(invite).toBeHidden();
  const until = await page.evaluate(() => Number(localStorage.getItem('fellowera.feedback.quietUntil')) - Date.now());
  expect(until).toBeGreaterThan(29 * 86400000);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator('.feedback-trigger')).toBeVisible();
  await completeTask(page);
  await page.clock.runFor(30_000);
  await expect(invite).toBeHidden();
  expect(requests).toEqual([]);
});

test('waits 20 seconds before offering a rating, leaves focus alone and remembers dismissal', async ({ page, baseURL }) => {
  await page.clock.install();
  const requests = await open(page, baseURL, '/?lang=en', []);
  await page.bringToFront();
  const invite = page.locator('.feedback-box > .feedback-invite');
  const trigger = button(page, 'Give feedback');
  const shortcut = button(page, 'Shortcuts');
  await completeTask(page);
  await shortcut.focus();
  await expect(trigger).toBeEnabled();
  await page.clock.runFor(18_000);
  await expect(invite).toBeHidden();
  await page.clock.runFor(3_000);
  await expect(invite).toBeVisible();
  await expect(invite.getByRole('heading')).toHaveText('How would you rate FellowEra overall?');
  await expect(invite.locator('button.feedback-pick')).toHaveCount(5);
  await expect(invite.getByRole('button')).toHaveCount(5);
  await expect(invite.locator('.feedback-close, .feedback-send, .feedback-notice, textarea, input')).toHaveCount(0);
  await expect(shortcut).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(invite).toBeHidden();
  await page.clock.runFor(25_000);
  await expect(invite).toBeHidden();
  await page.reload();
  await expect(trigger).toBeVisible({ timeout: 25_000 });
  await page.clock.runFor(25_000);
  await expect(invite).toBeHidden();
  await trigger.click();
  await expectManualForm(dialog(page));
  expect(requests).toEqual([]);
});

test('defers the invitation while typing or in a dialog and dismisses it on an outside click', async ({ page, baseURL }) => {
  await page.clock.install();
  const requests = await open(page, baseURL, '/?lang=en', []);
  await page.bringToFront();
  const invite = page.locator('.feedback-box > .feedback-invite');
  const search = page.locator('.home-tool-search input').first();
  await completeTask(page);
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
  await search.click();
  await expect(search).toBeFocused();
  await expect(invite).toBeHidden();
  await page.clock.runFor(25_000);
  await expect(invite).toBeHidden();
  expect(requests).toEqual([]);
});

async function offerRating(page, baseURL, statuses) {
  await page.clock.install();
  const requests = await open(page, baseURL, '/?lang=en', statuses);
  await page.bringToFront();
  await completeTask(page);
  await page.clock.runFor(21_000);
  const invite = page.locator('.feedback-invite');
  await expect(invite).toBeVisible();
  expect(requests).toEqual([]);
  return { invite, requests };
}

test('Undo cancels the queued rating and a correction replaces it before sending', async ({ page, baseURL }) => {
  const { invite, requests } = await offerRating(page, baseURL, [201]);
  const stars = invite.locator('.feedback-pick');
  await stars.last().click();
  await page.clock.runFor(3800);
  await button(invite, 'Undo').click();
  await page.clock.runFor(6000);
  expect(requests).toEqual([]);
  await stars.last().click();
  await page.clock.runFor(3000);
  await stars.first().click();
  await page.clock.runFor(3000);
  expect(requests).toEqual([]);
  await page.clock.runFor(2100);
  await expect(invite.getByRole('status')).toContainText(/thank/iu);
  expect(requests.map(row => row.body.rating)).toEqual([1]);
  const until = await page.evaluate(() => Number(localStorage.getItem('fellowera.feedback.quietUntil')) - Date.now());
  expect(until).toBeGreaterThan(89 * 86400000);
});

test('changing layout keeps a quick rating reversible without submitting it', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 900, height: 480 });
  const { invite, requests } = await offerRating(page, baseURL, []);
  await invite.locator('.feedback-pick').nth(2).click();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.clock.runFor(3000);
  await button(invite, 'Undo').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.discovery-scroll > .feedback-box')).toBeVisible();
  await page.clock.runFor(6000);
  expect(requests).toEqual([]);
});

test('a feedback draft survives moving the trigger between the page and the status bar', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const requests = await open(page, baseURL, '/?lang=en', [201]);
  await button(page, 'Give feedback').click();
  const card = dialog(page);
  await card.getByRole('radio').nth(1).check();
  await card.getByRole('textbox').fill('Keep my draft.');
  await page.setViewportSize({ width: 900, height: 480 });
  await expect(card.getByRole('textbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.statusbar > .feedback-box')).toBeVisible();
  await expect(button(page, 'Give feedback')).toBeFocused();
  await button(page, 'Give feedback').click();
  await expect(card.getByRole('textbox')).toHaveValue('Keep my draft.');
  await expect(card.getByRole('radio').nth(1)).toBeChecked();
  expect(requests).toEqual([]);
  await button(card, 'Send feedback').click();
  await expect(button(page, 'Done')).toBeVisible();
  expect(requests.map(({ body }) => [body.rating, body.message])).toEqual([[2, 'Keep my draft.']]);
});

test('a double click sends a single quick rating and later feedback adds only the comment', async ({ page, baseURL }) => {
  const { invite, requests } = await offerRating(page, baseURL, [201, 201]);
  await invite.locator('.feedback-pick').nth(2).dblclick();
  await page.clock.runFor(5100);
  const thanks = invite.getByRole('status');
  await expect(thanks).toContainText(/thank/iu);
  await expect(dialog(page)).toHaveCount(0);
  const vote = { rating: 3, message: '', locale: 'en', tool: 'home', shareRating: true, quick: true };
  expect(requests.map(request => request.body)).toEqual([vote]);
  expect(requests[0].method).toBe('POST');
  expect(requests[0].headers.cookie).toBeUndefined();
  expect(requests[0].headers.referer).toBeUndefined();
  await page.clock.runFor(1000);
  await expect(thanks).toBeVisible();
  await page.clock.runFor(1300);
  await expect(invite).toBeHidden();
  await page.locator('.feedback-trigger').click();
  const card = page.locator('.feedback-card[role="dialog"]');
  await expectManualForm(card);
  await expect(card.getByRole('radio')).toHaveCount(0);
  await card.getByRole('textbox').fill('My comment.');
  expect(requests).toHaveLength(1);
  await card.locator('.feedback-send').click();
  await expect(card.getByRole('textbox')).toHaveCount(0);
  expect(requests.map(request => request.body)).toEqual([vote, { receipt, message: 'My comment.' }]);
});

for (const [key, rating] of [['Space', 1], ['Enter', 5]]) {
  test('quick rating with ' + key + ' sends only one vote', async ({ page, baseURL }) => {
    const { invite, requests } = await offerRating(page, baseURL, [201]);
    const star = invite.locator('.feedback-pick').nth(rating - 1);
    await star.focus();
    expect(requests).toEqual([]);
    await star.press(key);
    await page.clock.runFor(5100);
    await expect(invite.getByRole('status')).toBeVisible();
    await page.clock.runFor(25_000);
    await expect(invite).toBeHidden();
    expect(requests.map(request => request.body)).toEqual([
      { rating, message: '', locale: 'en', tool: 'home', shareRating: true, quick: true },
    ]);
  });
}

for (const status of [503, 429]) {
  test('reports a quick rating error without retrying automatically · ' + status, async ({ page, baseURL }) => {
    const { invite, requests } = await offerRating(page, baseURL, [status]);
    await invite.locator('.feedback-pick').first().click();
    await page.clock.runFor(5100);
    await expect(invite.getByRole('alert')).toBeVisible();
    await expect(invite.getByRole('status')).toHaveCount(0);
    await page.clock.fastForward(70_000);
    expect(requests.map(request => request.body)).toEqual([
      { rating: 1, message: '', locale: 'en', tool: 'home', shareRating: true, quick: true },
    ]);
  });
}

test('keeps feedback optional, keyboard accessible and separate from the active document', async ({ page, baseURL }) => {
  const requests = await open(page, baseURL, '/?lang=en', [201]);
  const trigger = button(page, 'Give feedback');
  const card = dialog(page);
  await expect(card).toHaveCount(0);
  await trigger.press('Enter');
  await expect(card.getByRole('radio')).toHaveCount(5);
  await expectManualForm(card);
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
  await expectManualForm(card);
  await button(card, 'Send feedback').click();
  await expect(page.getByRole('dialog', { name: 'Thank you for your feedback!' })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].method).toBe('POST');
  expect(requests[0].body).toEqual({ rating: 2, message: '', locale: 'en', tool: 'home', shareRating: true });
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

test('the compression page counts one and five stars equally only after submission', async ({ page, baseURL }) => {
  const requests = await open(page, baseURL, '/compress-pdf-en.html', [201, 201]);
  const trigger = button(page, 'Give feedback');
  const card = dialog(page);
  const send = button(card, 'Send feedback');
  for (const [index, rating] of [5, 1].entries()) {
    if (index) await page.reload();
    await trigger.click({ timeout: 25_000 });
    await expect(card.getByRole('radio')).toHaveCount(5);
    await expect(card.locator('input:checked')).toHaveCount(0);
    const star = card.getByRole('radio', { name: rating + ' out of 5' });
    await star.check();
    await expectManualForm(card);
    await card.getByRole('textbox').fill('A private comment.');
    await page.keyboard.press('Escape');
    await trigger.click();
    await expect(star).toBeChecked();
    await expect(card.getByRole('textbox')).toHaveValue('A private comment.');
    expect(requests).toHaveLength(index);
    await send.click();
    await expect(button(page, 'Done')).toBeVisible();
    expect(requests).toHaveLength(index + 1);
    expect(requests[index].body).toEqual({
      rating, message: 'A private comment.', locale: 'en', tool: 'compress-pdf', shareRating: true,
    });
  }
});

test('offers the same optional rating on YAML and retains a Unicode comment for an explicit retry', async ({ page, baseURL }) => {
  const requests = await open(page, baseURL, '/yaml-json-en.html', [503, 400, 201]);
  await button(page, 'Give feedback').click();
  const card = dialog(page);
  await expectManualForm(card);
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
  expect(requests[0].body).toEqual({ rating: 1, message, locale: 'en', tool: 'yaml-json', shareRating: true });
  await send.click();
  await expect(card.getByRole('alert')).toContainText('500 characters');
  expect(requests[1].body).toEqual(requests[0].body);
  await field.fill('Check the small print.');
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
    await expect(page.locator('.discovery-scroll > .feedback-box .feedback-trigger')).toHaveCount(1);
    await trigger.tap();
    const card = page.getByRole('dialog', { name: 'كيف تقيّم تطبيق FellowEra بشكل عام؟' });
    await expect(card).toHaveCSS('direction', 'rtl');
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const stars = card.getByRole('radio');
    expect((await stars.first().boundingBox()).x).toBeGreaterThan((await stars.last().boundingBox()).x);
    await stars.last().tap();
    await expectManualForm(card);
    expect(requests).toEqual([]);
    const send = button(card, 'إرسال رأيك');
    await send.tap();
    await expect(card.getByRole('alert')).toContainText('24 ساعة');
    await expect(send).toBeDisabled();
    expect(requests.map(({ body }) => body)).toEqual([{ rating: 5, message: '', locale: 'ar', tool: 'compress-pdf', shareRating: true }]);
  });
});

test('verification starts only on submission and preserves the exact rating and private comment', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    window.checks = [];
    window.turnstile = {
      render(host, options) {
        window.checks.push([options.sitekey, options.action, options.appearance]);
        setTimeout(() => options.callback('example-proof'), 50);
        return 'fixture';
      },
      remove() {},
    };
  });
  const requests = await open(page, baseURL, '/?lang=en', [428, 201]);
  await button(page, 'Give feedback').click();
  const form = dialog(page);
  await form.getByRole('radio').first().press('Space');
  await form.getByRole('textbox').fill('Only a synthetic comment.');
  expect(await page.evaluate(() => window.checks)).toEqual([]);
  await button(form, 'Send feedback').click();
  await expect(button(page, 'Done')).toBeVisible();
  expect(await page.evaluate(() => window.checks)).toEqual([['example-site', 'feedback', 'interaction-only']]);
  expect(requests).toHaveLength(2);
  expect(requests[1].body).toEqual(requests[0].body);
  expect(requests[1].headers['x-feedback-verification']).toBe('example-proof');
  expect(requests[0].headers['x-feedback-verification']).toBeUndefined();
});

test('temporary edge pressure is not described as a duplicate rating', async ({ page, baseURL }) => {
  await open(page, baseURL, '/?lang=en', [429, 'busy']);
  await button(page, 'Give feedback').click();
  const form = dialog(page);
  await form.getByRole('radio').first().press('Space');
  await button(form, 'Send feedback').click();
  await expect(form.getByRole('alert')).toContainText('receiving a lot of feedback');
  await expect(form.getByRole('alert')).not.toContainText('24 hours');
});
