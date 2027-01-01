import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import * as Y from 'yjs';
import { webCopyWithMessages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { workspaceAccountMessages, workspaceAccountProjectMessages } from '../../src/app/workspace-account-copy.js';
import { snapshot } from '../../src/latex/project.js';

// The session and copy endpoints are supplied by page.route, including after reload.
test.use({ serviceWorkers: 'block' });

const capacityLabel = 'The cloud project limit has been reached.';
const checkpointOwner = 'R'.repeat(43);
const originalText = 'Original source before the copy attempt.';
const newerText = 'New local text written after the copy attempt.';
const title = 'Cloud copy capacity fixture';
const path = title + '.tex';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const localSave = (page) => page.locator('.latex-editor-footer [data-status-item=sync]');

async function labels(locale) {
  if (locale === 'en') return key => key;
  const json = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
  const { messages } = await webCopyWithMessages(locale, json);
  return key => messages[key] ?? key;
}

async function mockAccount(page, outcomes, session = { checkpointOwner }) {
  const copies = [];
  const project = {
    projectId: 'capacity-fixture-copy', role: 'owner', revision: 1, committedAt: '2026-12-08T01:00:00Z',
  };
  await page.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204 });
    if (pathname === '/api/latex/auth/session') {
      return route.fulfill({ json: { signedIn: true, checkpointOwner: session.checkpointOwner } });
    }
    if (pathname === '/api/latex/projects' && request.method() === 'GET') {
      return route.fulfill({ json: { projects: [], hasMore: false, creationEnabled: true } });
    }
    if (pathname === '/api/latex/projects/copy' && request.method() === 'POST') {
      const headers = request.headers();
      expect(headers['x-strata-checkpoint-owner']).toBe(session.checkpointOwner);
      expect(headers['idempotency-key']).toMatch(/^[a-f0-9]{48}$/u);
      expect(headers['content-type']).toBe('application/vnd.strata.yjs-update');
      const requestTitle = decodeURIComponent(headers['x-fellowera-project-title']);
      const body = request.postDataBuffer();
      expect(body).toBeTruthy();
      const draft = new Y.Doc();
      try {
        Y.applyUpdate(draft, body);
        const { title: copiedTitle, files } = snapshot(draft);
        expect(requestTitle).toBe(copiedTitle);
        copies.push({ operation: headers['idempotency-key'], body, source: files[path] });
      } finally { draft.destroy(); }
      const outcome = await outcomes[copies.length - 1];
      expect(outcome).toBeDefined();
      if (outcome === 'lost') return route.abort('connectionreset');
      if (outcome === 'deleted') return route.fulfill({ status: 410, json: { error: 'project-deleted' } });
      if (outcome === 'capacity') {
        return route.fulfill({ status: 507, json: { error: 'project-creation-limit' } });
      }
      return route.fulfill({ status: 201, json: { ...project, title: requestTitle } });
    }
    if (pathname.endsWith('/invitations')) return route.fulfill({ json: { invitations: [], emailDeliveryEnabled: false } });
    if (pathname.endsWith('/sharing')) return route.fulfill({ json: { members: [], links: [] } });
    return route.abort('blockedbyclient');
  });
  return copies;
}

function copyDialog(page, label) {
  return page.getByRole('dialog', { name: label('Share project'), exact: true });
}

async function openShare(page, label) {
  const dialog = copyDialog(page, label);
  await button(page, label('Share project')).click();
  await expect(button(dialog, label('Create cloud copy'))).toBeEnabled();
  return dialog;
}

async function importLocalDraft(page, baseURL, locale) {
  const label = await labels(locale);
  await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
  await page.goto(new URL(`latex/?lang=${locale}`, baseURL).href);
  await page.getByLabel(label('Choose LaTeX project'), { exact: true }).setInputFiles({
    name: path, mimeType: 'text/plain', buffer: Buffer.from('% ' + originalText + '\n'),
  });
  await expect(page.locator('.cm-content')).toContainText(originalText);
  await expect(localSave(page)).toHaveAttribute('data-save-state', 'saved');
  return label;
}

async function editLocalDraft(page) {
  const source = page.locator('.cm-content');
  await source.press('Control+Home');
  await page.keyboard.insertText('% ' + newerText + '\n');
  await expect(source).toContainText(newerText);
  await expect(localSave(page)).toHaveAttribute('data-save-state', 'saved');
}

async function acceptCopy(page, dialog, label) {
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/latex/projects/copy' && response.status() === 201),
    button(dialog, label('Create cloud copy')).click(),
  ]);
  await expect(button(copyDialog(page, label), label('Create cloud copy'))).toHaveCount(0);
  await page.keyboard.press('Escape');
}

test('cloud creation capacity and recovery copy are available in all workbench locales', () => {
  expect(webLocales).toHaveLength(30);
  for (const { id } of webLocales) {
    const limit = workspaceAccountProjectMessages(id)[capacityLabel];
    expect(limit, id).toEqual(expect.any(String));
    if (id !== 'en') expect(limit, id).not.toBe(capacityLabel);
    if (id !== 'en' && id !== 'zh') {
      const copy = workspaceAccountMessages(id);
      for (const label of ['Online projects', 'Continue cloud copy', 'Create a new cloud copy',
        'Could not resume the earlier cloud copy. You can create a new copy.',
        'This draft differs from the one you started uploading. Restore its files and settings to continue, or create a new cloud copy.']) {
        expect(copy[label], id).toEqual(expect.any(String));
        expect(copy[label], id).not.toBe(label);
      }
    }
  }
});

test('opens Online projects and copies the new local text after a confirmed first refusal', async ({ page, baseURL }) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Requires the account preview build.');
  const copies = await mockAccount(page, ['capacity', 'success']);
  const label = await importLocalDraft(page, baseURL, 'de');
  const id = await page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  expect(id).toMatch(/^[a-f0-9]{48}$/u);
  let dialog = await openShare(page, label);
  await button(dialog, label('Create cloud copy')).click();
  await expect(dialog.getByRole('alert')).toHaveText('Das Limit für Cloud-Projekte ist erreicht.');
  await button(dialog, label('Online projects')).press('Enter');
  const projects = page.getByRole('dialog', { name: label('Online projects'), exact: true });
  await expect(projects).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await button(projects, label('Close dialog')).press('Enter');
  await expect(projects).toHaveCount(0);
  await editLocalDraft(page);
  dialog = await openShare(page, label);
  await acceptCopy(page, dialog, label);
  expect(copies).toHaveLength(2);
  expect(copies[1].operation).not.toBe(copies[0].operation);
  expect(copies[0].source).toBe('% ' + originalText + '\n');
  expect(copies[1].source).toBe('% ' + newerText + '\n% ' + originalText + '\n');
  expect(await page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'))).toBe(id);
  await expect(page.locator('.cm-content')).toContainText(newerText);
});

test('an ambiguous copy preserves its operation and source through a later capacity refusal', async ({ page, baseURL }) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Requires the account preview build.');
  const retryNotice = 'Could not confirm the cloud copy. You can retry the same request.';
  const copies = await mockAccount(page, ['lost', 'capacity', 'success']);
  const label = await importLocalDraft(page, baseURL, 'en');
  let dialog = await openShare(page, label);
  await button(dialog, 'Create cloud copy').click();
  await expect(dialog.getByRole('alert')).toHaveText(retryNotice);
  await expect(dialog.getByText(retryNotice, { exact: true })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await editLocalDraft(page);
  dialog = await openShare(page, label);
  await expect(dialog.getByText(retryNotice, { exact: true })).toBeVisible();
  await button(dialog, 'Create cloud copy').click();
  await expect(dialog.getByRole('alert')).toHaveText(capacityLabel);
  await expect(dialog.getByText(retryNotice, { exact: true })).toHaveCount(1);
  await acceptCopy(page, dialog, label);
  expect(copies).toHaveLength(3);
  for (const copy of copies.slice(1)) expect(copy).toEqual(copies[0]);
  await expect(page.locator('.cm-content')).toContainText(newerText);
});

const resumeEntries = page => page.evaluate(() => Object.entries(sessionStorage)
  .filter(([key]) => key.startsWith('strata.latex.private-copy-resume.v1/')));

async function loseReceipt(page, baseURL) {
  const label = await importLocalDraft(page, baseURL, 'en');
  const dialog = await openShare(page, label);
  await button(dialog, 'Create cloud copy').click();
  await expect(dialog.getByRole('alert')).toHaveText('Could not confirm the cloud copy. You can retry the same request.');
  return dialog;
}

test('a lost cloud copy receipt survives reload and a later capacity refusal without duplicating the project', async ({ page, baseURL }) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Requires the account preview build.');
  const copies = await mockAccount(page, ['lost', 'capacity', 'success']);
  const dialog = await loseReceipt(page, baseURL);
  const entries = await resumeEntries(page);
  expect(entries).toHaveLength(1);
  expect(entries[0][0]).toMatch(/\/[a-f0-9]{64}$/u);
  expect(JSON.parse(entries[0][1])).toEqual({ operationId: copies[0].operation,
    updateDigest: createHash('sha256').update(copies[0].body).digest('hex'), clientId: expect.any(Number) });
  await page.reload();
  await expect(page.locator('.cm-content')).toContainText(originalText);
  await button(page, 'Share project').click();
  await button(dialog, 'Continue cloud copy').click();
  await expect(dialog.getByRole('alert')).toHaveText(capacityLabel);
  expect(copies[1].operation).toBe(copies[0].operation);
  expect(copies[1].body.equals(copies[0].body)).toBe(true);
  await button(dialog, 'Continue cloud copy').click();
  await expect.poll(() => resumeEntries(page)).toEqual([]);
  expect(copies[2]).toEqual(copies[0]);
});

test('a changed draft needs explicit consent to start over and cannot carry that choice to another account', async ({ page, baseURL }) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Requires the account preview build.');
  const session = { checkpointOwner };
  const copies = await mockAccount(page, ['lost', 'success'], session);
  const dialog = await loseReceipt(page, baseURL);
  await page.keyboard.press('Escape');
  await editLocalDraft(page);
  await page.reload();
  await expect(page.locator('.cm-content')).toContainText(newerText);
  await button(page, 'Share project').click();
  const check = async () => {
    await button(dialog, 'Continue cloud copy').click();
    await expect(dialog.getByRole('alert')).toContainText('This draft differs from the one you started uploading.');
    await expect(button(dialog, 'Create a new cloud copy')).toBeEnabled();
    expect(copies).toHaveLength(1);
  };
  await check();
  session.checkpointOwner = 'A'.repeat(43);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(button(dialog, 'Create cloud copy')).toBeEnabled();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  session.checkpointOwner = checkpointOwner;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await check();
  await button(dialog, 'Create a new cloud copy').click();
  await expect.poll(() => resumeEntries(page)).toEqual([]);
  expect(copies).toHaveLength(2);
  expect(copies[1].operation).not.toBe(copies[0].operation);
  expect(copies[1].source).toContain(newerText);
});

test('an unconfirmed ordinary copy can start over after the server confirms deletion', async ({ page, baseURL }) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Requires the account preview build.');
  const copies = await mockAccount(page, ['lost', 'deleted', 'success']);
  const dialog = await loseReceipt(page, baseURL);
  await button(dialog, 'Create cloud copy').click();
  await expect(dialog.getByRole('alert')).toHaveText('Could not resume the earlier cloud copy. You can create a new copy.');
  await expect(dialog.getByText('Could not confirm the cloud copy.', { exact: false })).toHaveCount(0);
  expect(copies[1]).toEqual(copies[0]);
  await button(dialog, 'Create a new cloud copy').click();
  await expect.poll(() => resumeEntries(page)).toEqual([]);
  expect(copies).toHaveLength(3);
  expect(copies[2].operation).not.toBe(copies[0].operation);
});

test('a late success cannot open sharing for another sign-in or discard the first owner’s retry', async ({ page, baseURL }) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Requires the account preview build.');
  const session = { checkpointOwner };
  const held = Promise.withResolvers();
  const copies = await mockAccount(page, [held.promise, 'success'], session);
  const label = await importLocalDraft(page, baseURL, 'en');
  const dialog = await openShare(page, label);
  try {
    await button(dialog, 'Create cloud copy').click();
    await expect.poll(() => copies.length).toBe(1);
    session.checkpointOwner = 'A'.repeat(43);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(dialog.getByRole('alert')).toHaveText('Your sign-in changed. Check your account and try again.');
    await expect(button(dialog, 'Create cloud copy')).toBeEnabled();
  } finally { held.resolve('success'); }
  await expect(button(dialog, 'Share cloud copy')).toHaveCount(0);
  expect(await resumeEntries(page)).toHaveLength(1);
  session.checkpointOwner = checkpointOwner;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await button(dialog, 'Continue cloud copy').click();
  await expect.poll(() => resumeEntries(page)).toEqual([]);
  expect(copies).toHaveLength(2);
  expect(copies[1]).toEqual(copies[0]);
});
