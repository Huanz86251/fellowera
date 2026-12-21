import { expect, test } from '@playwright/test';
import { fixtureSiteKey, mockHumanCheck } from './account-human-check.mjs';

const api = '/api/latex';
const project = { id: 'invitation-mail-study', title: 'Invitation mail study', role: 'owner', revision: 1,
  format: 'yjs-v1', committedAt: null };
const projectPath = api + '/projects/' + project.id;
const invitationPath = projectPath + '/invitations';
const owner = 'o'.repeat(43);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Uses the private account workbench.');
test.use({ serviceWorkers: 'block' });

function invitation(id, email, role) {
  return { id, email, role, expiresAt: Date.now() + 7 * 86_400_000, token: 'fe_invite_' + 'A'.repeat(43) };
}

async function inviteForm(page, { existing = [], afterCreate, afterSend, revocationReadbackFailures = 0, turnstileSiteKey = fixtureSiteKey,
  labels = { lang: 'en', catalog: 'Online projects', share: 'Share project', email: 'Invite by email' } } = {}) {
  const expectCheckedRequest = await mockHumanCheck(page);
  const live = [...existing];
  let readbackFailuresRemaining = 0;
  const operations = new Map();
  const calls = [];
  await page.route('**' + api + '/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
    if (pathname === api + '/projects') return route.fulfill({ json: { projects: [project], hasMore: false } });
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    if (pathname === projectPath + '/sharing' && request.method() === 'GET') {
      return route.fulfill({ json: { links: [], members: [] } });
    }
    if (pathname === invitationPath && request.method() === 'GET') {
      calls.push({ action: 'list' });
      if (readbackFailuresRemaining > 0) {
        readbackFailuresRemaining -= 1;
        return route.fulfill({ status: 503 });
      }
      return route.fulfill({ json: { invitations: live, emailDeliveryEnabled: true, turnstileSiteKey } });
    }
    if (pathname === invitationPath && request.method() === 'POST') {
      const key = request.headers()['idempotency-key'];
      const body = request.postDataJSON();
      calls.push({ action: 'create', key, body });
      expect(key).toBeTruthy();
      const prior = operations.get(key);
      if (prior) {
        expect(body).toEqual({ email: prior.email, role: prior.role });
        return route.fulfill({ status: 201, json: { invitation: prior } });
      }
      if (live.some((row) => row.email === body.email)) {
        return route.fulfill({ status: 409, json: { error: 'invite-already-pending' } });
      }
      const created = invitation('invitation-' + (operations.size + 1), body.email, body.role);
      operations.set(key, created);
      live.push(created);
      const handled = await afterCreate?.({ route, created, live });
      if (handled) return;
      return route.fulfill({ status: 201, json: { invitation: created } });
    }
    const revoked = live.findIndex(({ id }) => pathname === invitationPath + '/' + id + '/revoke');
    if (revoked >= 0) {
      expect(request.method()).toBe('POST');
      expect(request.postData()).toBeNull();
      calls.push({ action: 'revoke' });
      live.splice(revoked, 1);
      readbackFailuresRemaining = revocationReadbackFailures;
      return route.fulfill({ status: 204 });
    }
    const row = live.find(({ id }) => pathname === invitationPath + '/' + id + '/email');
    expect(row).toBeDefined();
    expect(request.method()).toBe('POST');
    const body = request.postDataJSON();
    expectCheckedRequest(request, { locale: labels.lang }, 'invite-email');
    calls.push({ action: 'email', id: row.id, body });
    const handled = await afterSend?.(route);
    if (handled) return;
    row.emailSentAt ??= Date.now();
    return route.fulfill({ json: { sentAt: row.emailSentAt } });
  });
  const opener = button(page.getByRole('dialog', { name: labels.catalog, exact: true }), labels.share);
  const dialog = page.getByRole('dialog', { name: labels.share, exact: true });
  const form = dialog.locator('.latex-invitation-form');
  async function open() {
    await page.goto('latex/?view=account&lang=' + labels.lang);
    await opener.click();
  }
  await open();
  return { calls, dialog, form, open, input: form.getByLabel(labels.email), send: button(form, 'Send email'),
    check: button(dialog, 'Complete fixture verification') };
}

for (const labels of [
  { lang: 'en', catalog: 'Online projects', share: 'Share project', email: 'Invite by email', actions: 'Invitation actions',
    revoke: 'Revoke invitation', confirm: 'Confirm revocation', cancel: 'Cancel', refresh: 'Refresh invitations',
    receipt: 'Invitation request confirmed. Its link is no longer pending.' },
  { lang: 'ar', catalog: 'المشاريع عبر الإنترنت', share: 'مشاركة المشروع', email: 'بريد المدعو الإلكتروني', actions: 'إجراءات الدعوة',
    revoke: 'إلغاء الدعوة', confirm: 'تأكيد الإلغاء', cancel: 'إلغاء', refresh: 'تحديث الدعوات',
    receipt: 'تم تأكيد طلب الدعوة. لم يعد الرابط ضمن الدعوات المعلّقة.' },
]) {
  test(`confirms invitation revocation and retries only the readback in ${labels.lang}`, async ({ page }) => {
    const pending = invitation('waiting-invitation', 'viewer@example.test', 'viewer');
    // Exhaust the automatic retry for a temporary read failure before exercising manual refresh.
    const ui = await inviteForm(page, { existing: [pending], labels, revocationReadbackFailures: 2 });
    const row = ui.dialog.getByRole('listitem').filter({ hasText: pending.email });
    const actions = row.locator('summary');
    const confirmation = row.getByRole('group', { name: labels.revoke, exact: true });
    const confirm = button(confirmation, labels.confirm);
    const cancel = button(confirmation, labels.cancel);
    await expect(actions).toHaveAccessibleName(labels.actions);
    await actions.press('Enter');
    await button(row, labels.revoke).press('Enter');
    await expect(cancel).toBeFocused();
    await confirm.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(actions).toBeFocused();
    expect(ui.calls.map(({ action }) => action)).toEqual(['list']);

    await actions.press('Enter');
    await button(row, labels.revoke).press('Enter');
    await confirm.press('Enter');
    const refresh = button(confirmation, labels.refresh);
    await expect(ui.dialog.getByRole('alert')).toBeVisible();
    await expect(refresh).toBeFocused();
    await expect(ui.dialog.getByText(labels.receipt, { exact: true })).toHaveCount(0);
    expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'revoke', 'list', 'list']);
    await refresh.press('Enter');
    await expect(ui.dialog.getByText(labels.receipt, { exact: true })).toBeVisible();
    await expect(row).toHaveCount(0);
    expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'revoke', 'list', 'list', 'list']);
  });
}

test('rechecks human verification for each invitation email and leaves link creation available', async ({ page }) => {
  const pending = invitation('original-invite', 'pending@example.test', 'viewer');
  let attempts = 0;
  const ui = await inviteForm(page, { existing: [pending],
    async afterSend(route) {
      if (++attempts !== 1) return false;
      await route.fulfill({ status: 403, json: { error: 'account-challenge-required' } });
      return true;
    },
  });
  const original = ui.dialog.getByRole('listitem').filter({ hasText: pending.email });
  const rowSend = button(original, 'Send email');
  await expect(rowSend).toBeDisabled();
  await ui.input.fill('link-only@example.test');
  await expect(ui.send).toBeDisabled();
  await button(ui.form, 'Create invite link').click();
  await expect(ui.dialog.getByText('Invitation link created.', { exact: true })).toBeVisible();
  expect(attempts).toBe(0);

  await ui.check.click();
  await rowSend.click();
  await expect(ui.dialog.getByRole('alert')).toHaveText('Complete the human verification and try again.');
  await expect(button(original, 'Copy invitation link')).toBeVisible();
  await expect(rowSend).toBeDisabled();
  await ui.check.click();
  await expect(ui.dialog.getByRole('alert')).toHaveCount(0);
  await rowSend.click();
  await expect(original.getByText('Email submitted', { exact: true })).toBeVisible();

  const address = 'direct-email@example.test';
  await ui.input.fill(address);
  await expect(ui.send).toBeDisabled();
  await ui.check.click();
  await ui.send.click();
  await expect(ui.dialog.getByRole('listitem').filter({ hasText: address }).getByText('Email submitted', { exact: true })).toBeVisible();
  expect(ui.calls.filter(({ action }) => action === 'email').map(({ body }) => body.challengeToken))
    .toEqual(['invite-email-fixture-1', 'invite-email-fixture-2', 'invite-email-fixture-3']);
});

test('allows only invitation links when the service advertises mail without a verification key', async ({ page }) => {
  const pending = invitation('waiting-invitation', 'pending@example.test', 'viewer');
  const ui = await inviteForm(page, { existing: [pending], turnstileSiteKey: null });
  await ui.input.fill('link-only@example.test');
  await expect(button(ui.dialog, 'Send email')).toHaveCount(0);
  await button(ui.form, 'Create invite link').click();
  await expect(ui.dialog.getByText('Invitation link created.', { exact: true })).toBeVisible();
  await expect(button(ui.dialog, 'Copy invitation link')).toHaveCount(2);
  expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'create']);
});

test('requires a new check if verification expires during invitation creation', async ({ page }) => {
  const created = Promise.withResolvers();
  const release = Promise.withResolvers();
  const ui = await inviteForm(page, { async afterCreate() { created.resolve(); await release.promise; } });
  const email = 'expired-check@example.test';
  try {
    await ui.input.fill(email);
    await ui.check.click();
    await ui.send.click();
    await created.promise;
    await ui.check.dispatchEvent('expire');
  } finally { release.resolve(); }
  await expect(ui.dialog.getByRole('alert')).toHaveText('Complete the human verification and try again.');
  expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'create', 'list']);
  const row = ui.dialog.getByRole('listitem').filter({ hasText: email });
  const send = button(row, 'Send email');
  await expect(send).toBeDisabled();
  await ui.check.click();
  await send.click();
  await expect(row.getByText('Email submitted', { exact: true })).toBeVisible();
  expect(ui.calls.at(-1).body.challengeToken).toBe('invite-email-fixture-2');
});

test('sends invitation email from one explicit owner action and keeps the same reservation for recovery', async ({ page, context }) => {
  const start = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let attempts = 0;
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const ui = await inviteForm(page, {
    async afterCreate() { start.resolve(); await finish.promise; },
    async afterSend(route) {
      if (++attempts !== 1) return false;
      await route.fulfill({ status: 503, json: { error: 'invite-email-unconfirmed' } });
      return true;
    },
  });
  const email = 'reviewer@example.test';
  const row = ui.dialog.getByRole('listitem').filter({ hasText: email });
  try {
    await ui.input.fill(email);
    await ui.form.getByRole('combobox', { name: 'Role' }).selectOption('editor');
    await ui.check.click();
    await ui.send.dblclick();
    await start.promise;
    await expect(ui.input).toBeDisabled();
    await expect(button(ui.form, 'Retry invitation request')).toBeDisabled();
    expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'create']);
    expect(ui.calls[1].body).toEqual({ email, role: 'editor' });
    finish.resolve();
    await expect(ui.dialog.getByRole('alert')).toContainText('You can still copy the invitation link.');
    expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'create', 'list', 'email']);
    await button(row, 'Copy invitation link').click();
    await expect(ui.dialog.getByText('Invitation link copied.', { exact: true })).toBeVisible();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(link).hash).toBe('#project-invite=fe_invite_' + 'A'.repeat(43));
    await expect(button(row, 'Send email')).toBeDisabled();
    await ui.check.click();
    await expect(button(row, 'Send email')).toBeEnabled();
    await button(row, 'Send email').press('Enter');
    await expect(row.getByText('Email submitted', { exact: true })).toBeVisible();
    await expect(button(row, 'Send email')).toHaveCount(0);
    expect(ui.calls.slice(-2)).toEqual([1, 2].map(index => ({ action: 'email', id: 'invitation-1',
      body: { locale: 'en', challengeToken: 'invite-email-fixture-' + index } })));
    expect(attempts).toBe(2);
  } finally { finish.resolve(); }
});

test('keeps native validation and keyboard submission separate from an explicit email choice', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const ui = await inviteForm(page);
  await ui.input.fill('invalid-address');
  await ui.check.click();
  await ui.send.click();
  expect(await ui.input.evaluate((element) => element.validity.typeMismatch)).toBe(true);
  expect(ui.calls).toEqual([{ action: 'list' }]);
  await ui.input.fill('link-only@example.test');
  await ui.input.press('Enter');
  await expect(ui.dialog.getByText('Invitation link created.', { exact: true })).toBeVisible();
  expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'create']);
  await ui.input.fill('explicit-mail@example.test');
  await ui.send.press('Enter');
  const mailed = ui.dialog.getByRole('listitem').filter({ hasText: 'explicit-mail@example.test' });
  await expect(mailed.getByText('Email submitted', { exact: true })).toBeVisible();
  expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'create', 'create', 'list', 'email']);
  expect(ui.calls[4].id).toBe('invitation-2');
});

test('reconciles an unconfirmed create across reload without replaying the email action', async ({ page }) => {
  const ui = await inviteForm(page, { async afterCreate({ route }) { await route.abort('failed'); return true; } });
  await ui.input.fill('recover@example.test');
  await ui.check.click();
  await ui.send.click();
  await expect(ui.dialog.getByRole('alert')).toContainText('Could not confirm the invitation operation');
  await expect(ui.send).toHaveCount(0);
  await ui.open();
  await expect(ui.input).toHaveValue('recover@example.test');
  await button(ui.form, 'Retry invitation request').click();
  await expect(ui.dialog.getByText('Invitation link created.', { exact: true })).toBeVisible();
  const creates = ui.calls.filter(({ action }) => action === 'create');
  expect(creates).toHaveLength(2);
  expect(creates[1]).toEqual(creates[0]);
  expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'create', 'list', 'create', 'list']);
  const recovered = ui.dialog.getByRole('listitem').filter({ hasText: 'recover@example.test' });
  await expect(button(recovered, 'Copy invitation link')).toBeEnabled();
  await expect(button(recovered, 'Send email')).toBeDisabled();
  await ui.check.click();
  await expect(button(recovered, 'Send email')).toBeEnabled();
});

test('does not email an old invitation with a different role or a fresh invitation that left the pending list', async ({ page }) => {
  const existing = invitation('old-viewer', 'existing@example.test', 'viewer');
  const ui = await inviteForm(page, { existing: [existing], afterCreate({ live }) { live.pop(); } });
  await ui.input.fill(existing.email);
  await ui.form.getByRole('combobox', { name: 'Role' }).selectOption('editor');
  await ui.check.click();
  await ui.send.click();
  await expect(ui.dialog.getByRole('alert')).toContainText('already has a pending invitation');
  expect(ui.calls[1].body).toEqual({ email: existing.email, role: 'editor' });
  const old = ui.dialog.getByRole('listitem').filter({ hasText: existing.email });
  await expect(old).toContainText('Viewer');
  await ui.input.fill('withdrawn@example.test');
  await ui.send.click();
  await expect(ui.dialog.getByText('Invitation request confirmed. Its link is no longer pending.', { exact: true })).toBeVisible();
  expect(ui.calls.map(({ action }) => action)).toEqual(['list', 'create', 'list', 'create', 'list']);
  await expect(ui.dialog.getByText('withdrawn@example.test', { exact: true })).toHaveCount(0);
  await expect(button(old, 'Copy invitation link')).toBeEnabled();
});

test('shows recipient limits, keeps the link usable and retries only with a fresh check', async ({ page }) => {
  await page.clock.install();
  let attempts = 0;
  const ui = await inviteForm(page, {
    async afterSend(route) {
      if (++attempts === 1) {
        await route.fulfill({ status: 429, json: { error: 'mail-email-hour', retryAfterSeconds: 12 } });
      } else {
        await route.fulfill({ json: { sentAt: Date.now(), mailCooldownSeconds: 8 } });
      }
      return true;
    },
  });
  const address = 'invitee@example.test';
  await ui.input.fill(address);
  await ui.check.click();
  await ui.send.click();
  const pending = ui.dialog.getByRole('listitem').filter({ hasText: address });
  const send = button(pending, 'Send email');
  const alert = pending.getByRole('alert');
  await expect(alert).toContainText('This address has reached its hourly email limit.');
  await expect(button(pending, 'Copy invitation link')).toBeEnabled();
  const initial = await alert.textContent();
  const timer = pending.getByRole('timer');
  await expect(timer).toHaveAttribute('aria-live', 'off');
  const initialTime = await timer.textContent();
  await ui.input.fill('another@example.test');
  await ui.check.click();
  await expect(ui.send).toBeEnabled();
  await expect(send).toBeDisabled();
  await page.clock.fastForward(3000);
  await expect(alert).toHaveText(initial);
  await expect(timer).not.toHaveText(initialTime);
  await page.clock.fastForward(9500);
  await expect(alert).toHaveCount(0);
  await expect(send).toBeEnabled();
  expect(attempts).toBe(1);
  await send.click();
  await expect(ui.dialog.getByRole('status').filter({ hasText: address })).toContainText('The mail service accepted the invitation email.');
  await expect(send).toHaveCount(0);
  await ui.input.fill(address.toUpperCase());
  await ui.check.click();
  await expect(ui.form.getByRole('alert')).toContainText('An email was just requested for this address.');
  await expect(ui.send).toBeDisabled();
  await expect(button(ui.form, 'Create invite link')).toBeEnabled();
  await page.clock.fastForward(8500);
  await expect(ui.form.getByRole('alert')).toHaveCount(0);
  await expect(ui.send).toBeEnabled();
  expect(attempts).toBe(2);
});

test('a network quota pauses email for all recipients without blocking invite links', async ({ page }) => {
  await page.clock.install();
  const original = invitation('original-mail', 'pending@example.test', 'viewer');
  const ui = await inviteForm(page, { existing: [original], async afterSend(route) {
    await route.fulfill({ status: 429, headers: { 'Retry-After': '10', 'Access-Control-Expose-Headers': 'Retry-After' },
      json: { error: 'mail-ip-hour' } });
    return true;
  } });
  const row = ui.dialog.getByRole('listitem').filter({ hasText: original.email });
  await ui.check.click();
  await button(row, 'Send email').click();
  await expect(ui.form.getByRole('alert')).toContainText('This network has reached its hourly email limit.');
  await ui.input.fill('different@example.test');
  await ui.check.click();
  await expect(ui.send).toBeDisabled();
  await expect(button(row, 'Send email')).toBeDisabled();
  await button(ui.form, 'Create invite link').click();
  await expect(ui.dialog.getByText('Invitation link created.', { exact: true })).toBeVisible();
  await expect(button(ui.dialog, 'Copy invitation link')).toHaveCount(2);
  await expect(button(row, 'Send email')).toBeDisabled();
  await page.clock.fastForward(10_500);
  await expect(ui.form.getByRole('alert')).toHaveCount(0);
  await expect(button(row, 'Send email')).toBeEnabled();
  expect(ui.calls.filter(entry => entry.action === 'email')).toHaveLength(1);
});
