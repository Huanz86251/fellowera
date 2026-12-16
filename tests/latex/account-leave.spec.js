import { expect, test } from '@playwright/test';
import messages from '../../src/latex/project-leave-copy.json' with { type: 'json' };

const copy = messages.en;
const checkpointOwner = 'a'.repeat(43);
const first = 'b'.repeat(43);
const second = 'c'.repeat(43);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const paper = { id: 'joint-work', role: 'editor', title: 'Harbor study', revision: 1, format: 'yjs-v1',
  committedAt: '2026-12-01T10:30:00.000Z', leaveId: first };

test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Uses the account workbench.');
test.use({ serviceWorkers: 'block' });

test('a changed grant, blocked draft and missing reply cannot claim the project was left', async ({ page }) => {
  let member = paper;
  const attempts = [];
  const controls = [
    { ...paper, id: 'mine', title: 'Own manuscript', role: 'owner' },
    { ...paper, id: 'old', title: 'Older server', leaveId: undefined },
    { ...paper, id: 'link', title: 'Link access', sharedAccess: true },
    { ...paper, id: 'bad', title: 'Unconfirmed membership', leaveId: 'short' },
  ];
  await page.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/latex/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner } });
    if (pathname === '/api/latex/projects') return route.fulfill({ json: {
      projects: [...controls, ...(member ? [member] : [])].sort((a, b) => a.id < b.id ? -1 : 1),
      hasMore: false, nextCursor: null, deletionEnabled: true,
    } });
    expect(pathname).toBe('/api/latex/projects/joint-work/membership');
    expect(request.method()).toBe('POST');
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
    attempts.push(request.postDataJSON());
    if (attempts.length === 1) {
      member = { ...paper, leaveId: second };
      return route.fulfill({ status: 409, json: { error: 'membership-changed' } });
    }
    if (attempts.length === 2) return route.fulfill({ status: 503, json: { error: 'working-draft-busy' } });
    member = null;
    return route.abort('connectionreset');
  });
  await page.goto('latex/?lang=en&view=account');
  const catalog = page.locator('dialog.latex-account-project-dialog');
  const question = page.getByRole('dialog', { name: copy.confirm });
  const launch = catalog.getByRole('button', { name: /Leave project/ });
  for (const warning of [copy.changed, copy.draftBusy, copy.failed]) {
    await expect(launch).toHaveCount(1);
    await launch.click();
    await expect(question).toContainText(copy.offlineNote);
    await button(question, copy.action).click();
    await expect(question.getByRole('alert')).toHaveText(warning);
    await expect(button(question, copy.refresh)).toBeFocused();
    await expect(catalog.locator('.latex-leave-receipt')).toHaveCount(0);
    await button(question, copy.refresh).press('Enter');
    await expect(question).toHaveCount(0);
    await expect(catalog).toContainText('Own manuscript');
  }
  await expect(launch).toHaveCount(0);
  await expect(catalog).not.toContainText(paper.title);
  expect(attempts).toEqual([first, second, second].map(membershipId => ({ action: 'leave', membershipId })));
});

test('a named commenter can leave from an Arabic catalogue even when the draft cannot be opened', async ({ page }) => {
  const { ar } = messages;
  const commenter = { ...paper, role: 'commenter', revision: 0, format: null, committedAt: null };
  await page.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/latex/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner } });
    if (pathname === '/api/latex/projects') return route.fulfill({ json: { projects: [commenter], hasMore: false, nextCursor: null } });
    expect(request.postDataJSON()).toEqual({ action: 'leave', membershipId: first });
    return route.fulfill({ status: 204 });
  });
  await page.goto('latex/?lang=ar&view=account');
  await page.locator('.latex-leave-project').click();
  const question = page.getByRole('dialog', { name: ar.confirm });
  await expect(question).toContainText(ar.impact);
  await expect(question).not.toContainText(ar.offlineNote);
  await button(question, ar.action).click();
  await expect(page.locator('.latex-leave-receipt')).toHaveText(ar.done.replace('{project}', paper.title));
  await expect(page.locator('.latex-leave-receipt')).toBeFocused();
  await expect(page.locator('.latex-account-project')).toHaveCount(0);
});
