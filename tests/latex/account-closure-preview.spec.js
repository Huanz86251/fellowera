import { expect, test } from '@playwright/test';
import { accountProjectCatalogAccept } from '../../src/latex/accountEndpoint.js';

test.use({ serviceWorkers: 'block' });

const owner = 'a'.repeat(43);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const title = 'Before closing your account';
const empty = { version: 1, ownedProjects: [], joinedProjects: [], pendingTransfers: [], blockers: [] };
const paper = { id: 'thesis', title: 'Graduation paper', revision: 8, format: 'yjs-v1', role: 'owner', committedAt: '2026-12-01T10:00:00Z' };
const current = {
  version: 1, ownedProjects: [{ id: paper.id, title: paper.title, revision: 8, hasWorkingDraft: true,
    collaborators: [{ role: 'editor', displayName: 'Quinn' }, { role: 'commenter' }] }],
  joinedProjects: [{ id: 'chapter', title: 'Colleague notes', role: 'viewer', revision: 0, hasWorkingDraft: null },
    { id: 'handbook', title: 'Studio book', role: 'editor', revision: 2, hasWorkingDraft: false }],
  pendingTransfers: [{ projectId: paper.id, direction: 'outgoing', expiresAt: Date.now() + 3600000 },
    { projectId: 'handbook', direction: 'incoming', expiresAt: Date.now() + 7200000 }],
  blockers: ['owned-projects'],
};

async function open(page, api) {
  api.paths = [];
  await page.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    api.paths.push(pathname);
    if (pathname === '/api/latex/auth/closure' && api.submit) return api.submit(route);
    expect(request.method()).toBe('GET');
    if (pathname === '/api/latex/auth/session') {
      return route.fulfill({ json: api.session?.() ?? { signedIn: true, checkpointOwner: api.owner ?? owner, account: { displayName: 'Alex' } } });
    }
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(api.owner ?? owner);
    if (pathname === '/api/latex/auth/closure-preview') return route.fulfill(await api.preview());
    if (pathname === '/api/latex/projects') {
      const projects = Array.from({ length: 100 }, (_, i) => ({ ...paper, title: 'Notes ' + i, id: 'note-' + String(i).padStart(3, '0') }));
      return route.fulfill({ json: { projects, hasMore: true, nextCursor: projects.at(-1).id } });
    }
    if (pathname === '/api/latex/projects/thesis') {
      expect(request.headers().accept).toBe(accountProjectCatalogAccept);
      return route.fulfill({ json: { ...paper, transfer: 'offered' } });
    }
    throw new Error('Unexpected account read ' + pathname);
  });
  await page.goto('latex/?lang=en');
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'notes.tex', mimeType: 'text/plain', buffer: Buffer.from('Private local text'),
  });
  await expect(page.locator('.latex-source .cm-content')).toContainText('Private local text');
  await button(page, 'Account: Alex').click();
  await button(page.getByRole('dialog', { name: 'Account', exact: true }), 'Settings').click();
  await button(page, title).click();
  return page.getByRole('dialog', { name: title });
}

test('closure review distinguishes ownership, drafts and transfers and reveals a later catalogue row without opening it', async ({ page }) => {
  const api = { preview: () => ({ json: current }) };
  const dialog = await open(page, api);
  await expect(button(dialog, 'Back to settings')).toBeFocused();
  const list = dialog.locator('section');
  await expect(list).toHaveCount(2);
  await expect(list.first()).toContainText('Pending transfers still count until accepted.');
  await expect(list.first()).toContainText('Cloud working draft');
  await expect(list.first()).toContainText('Transfer sent');
  await expect(list.first().getByText('Quinn')).not.toBeVisible();
  await list.first().locator('summary').click();
  await expect(list.first().getByText('Quinn')).toBeVisible();
  await expect(list.first()).toContainText('A collaborator');
  await expect(list.last()).toContainText('Transfer offered to you');
  await expect(list.last()).not.toContainText('Cloud working draft');
  await expect(list.last().locator('details')).toHaveCount(0);
  await expect(list.last().locator('li').first()).toContainText('Viewer');
  expect(api.paths.every(path => path.startsWith('/api/latex/auth/'))).toBeTruthy();
  await button(dialog, 'Manage project · Graduation paper').click();
  const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
  const rows = catalog.locator('.latex-account-project');
  await expect(rows).toHaveCount(101);
  await expect(rows.first().locator('.latex-account-project-name strong')).toBeFocused();
  await expect(rows.first()).toContainText('Graduation paper');
  await expect(button(rows.first(), 'Awaiting acceptance')).toBeVisible();
  await expect(catalog).not.toContainText('You joined');
  expect(api.paths.filter(path => path.endsWith('/thesis'))).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.latex-source .cm-content')).toContainText('Private local text');
});

test('closure review rejects incomplete inventories, retries and restores settings focus', async ({ page }) => {
  const api = { preview: () => ({ status: 404, json: {} }) };
  const dialog = await open(page, api);
  for (const invalid of [{ ...empty, blockers: ['owned-projects'] }, { ...current, pendingTransfers: [{ ...current.pendingTransfers[0], direction: 'incoming' }] }]) {
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog).not.toContainText('No cloud projects to review.');
    api.preview = () => ({ json: invalid });
    await button(dialog, 'Retry').click();
  }
  await expect(dialog.getByRole('alert')).toBeVisible();
  api.preview = () => ({ json: empty });
  await button(dialog, 'Retry').click();
  await expect(dialog).toContainText('No cloud projects to review.');
  await button(dialog, 'Back to settings').click();
  await expect(button(page, title)).toBeFocused();
});

test('a changed session hides previous projects and rechecks the profile before retrying', async ({ page }) => {
  const api = { preview: () => ({ json: current }) };
  const dialog = await open(page, api);
  await expect(dialog).toContainText(paper.title);
  api.preview = () => ({ status: 409, json: { error: 'review-session-changed' } });
  await button(dialog, 'Refresh').click();
  await expect(dialog.getByRole('alert')).toContainText('The account session changed.');
  await expect(dialog).not.toContainText(paper.title);
  api.owner = 'b'.repeat(43);
  api.preview = () => ({ json: empty });
  await button(dialog, 'Retry').click();
  await expect(dialog).toContainText('No cloud projects to review.');
  await expect(dialog).not.toContainText(paper.title);
  expect(api.paths.slice(-2)).toEqual(['/api/latex/auth/session', '/api/latex/auth/closure-preview']);
});

test('management never uses a project selected under a different signed-in account', async ({ page }) => {
  const api = { preview: () => ({ json: current }) };
  const dialog = await open(page, api);
  const manage = button(dialog, 'Manage project · Graduation paper');
  await expect(manage).toBeVisible();
  api.owner = 'c'.repeat(43);
  await manage.click();
  const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
  await expect(catalog.getByRole('alert')).toContainText('The account session changed.');
  await expect(catalog.locator('.latex-account-project')).toHaveCount(0);
  expect(api.paths).not.toContain('/api/latex/projects/thesis');
});

const receipt = {
  requestId: '8750b940-e9af-42e9-94d6-aef1353928e6',
  requestedAt: '2026-12-12T20:00:00.000Z', withdrawUntil: '2026-12-19T20:00:00.000Z',
};

test('a closure requires explicit confirmation and a current project check, and keeps the local draft', async ({ page }) => {
  let pending = false;
  const requests = [];
  const api = {
    preview: () => ({ json: { ...empty, canRequestClosure: true } }),
    session: () => pending ? { signedIn: false } : {
      signedIn: true, checkpointOwner: owner, account: { displayName: 'Alex', recentAuthentication: true },
    },
    async submit(route) {
      const request = route.request();
      expect(request.method()).toBe('POST');
      expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
      requests.push(request.postDataJSON());
      if (requests.length === 1) return route.fulfill({ status: 409, json: { error: 'owned-projects' } });
      pending = true;
      return route.fulfill({ json: receipt });
    },
  };
  const panel = await open(page, api);
  const submit = button(panel, 'Request account closure');
  await expect(submit).toBeDisabled();
  await panel.getByRole('checkbox').check();
  await submit.click();
  await expect(panel.getByRole('alert')).toContainText('You still own projects');
  await expect(submit).toBeDisabled();
  await button(panel, 'Refresh').click();
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await panel.getByRole('checkbox').check();
  await submit.click();
  const done = page.getByRole('dialog', { name: 'Account closure requested' });
  await expect(done.locator('time')).toHaveAttribute('datetime', receipt.withdrawUntil);
  await expect(done).not.toContainText(receipt.requestId);
  await button(done, 'Close').click();
  await expect(page.locator('.latex-source .cm-content')).toContainText('Private local text');
  await expect(button(page, 'Sign in')).toBeVisible();
  expect(requests).toHaveLength(2);
  for (const value of requests) expect(value).toEqual({ confirm: true, operationId: expect.stringMatching(/^[a-f\d-]{36}$/u) });
  expect(requests[0].operationId).not.toBe(requests[1].operationId);
});

test('no closure action is available to owners, old sessions or a preview-only deployment', async ({ page }) => {
  let inventory = { ...current, canRequestClosure: true };
  const panel = await open(page, { preview: () => ({ json: inventory }) });
  await expect(panel).toContainText(paper.title);
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  inventory = { ...empty, canRequestClosure: true };
  await button(panel, 'Refresh').click();
  await expect(panel).toContainText('Sign in again before requesting');
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  inventory = empty;
  await button(panel, 'Refresh').click();
  await expect(panel).toContainText('This review does not close');
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
});

test('a lost request receipt never says closure succeeded or sends a second submission', async ({ page }) => {
  let count = 0;
  const panel = await open(page, {
    preview: () => ({ json: { ...empty, canRequestClosure: true } }),
    session: () => ({ signedIn: true, checkpointOwner: owner, account: { displayName: 'Alex', recentAuthentication: true } }),
    submit: route => { count++; return route.abort(); },
  });
  await panel.getByRole('checkbox').check();
  await button(panel, 'Request account closure').click();
  await expect(panel.getByRole('alert')).toContainText('We could not confirm the request');
  await expect(button(panel, 'Request account closure')).toBeDisabled();
  await button(panel, 'Refresh').click();
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  expect(count).toBe(1);
});

test('provider return presents a choice before any project opens and a failed withdrawal stays signed out', async ({ page }) => {
  const decisions = [];
  await page.route('**/api/latex/**', route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname.endsWith('/session')) return route.fulfill({ json: { signedIn: false } });
    if (pathname.endsWith('/closure')) return route.fulfill({ json: { ...receipt, verifiedEmail: 'local@example.invalid' } });
    expect(pathname).toBe('/api/latex/auth/closure/decision');
    decisions.push(request.postDataJSON());
    return route.fulfill({ status: 409, json: { error: 'account-closure-proof' } });
  });
  await page.goto('latex/?view=account-closure&lang=en&account-status=account-closure-review');
  const dialog = page.getByRole('dialog', { name: 'Sign in', exact: true });
  await expect(dialog).toContainText('local@example.invalid');
  await expect(dialog.locator('time')).toHaveAttribute('datetime', receipt.withdrawUntil);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Create project', exact: true })).toHaveCount(0);
  expect(decisions).toEqual([]);
  await button(dialog, 'Withdraw request and sign in').click();
  await expect(dialog.getByRole('alert')).toContainText('Sign in again to check this request');
  expect(decisions).toEqual([{ requestId: receipt.requestId, withdraw: true }]);
  await button(dialog, 'Back to sign-in').click();
  await expect(dialog.getByRole('link', { name: 'Sign in with Google' })).toBeVisible();
});
