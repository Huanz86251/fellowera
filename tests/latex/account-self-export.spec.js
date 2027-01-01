import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { BlobReader, BlobWriter, ZipReader } from '@zip.js/zip.js';
import * as Y from 'yjs';
import { roomSnapshotMediaType } from '../../src/latex/accountSave.js';
import { putProject } from '../../src/latex/project.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const owner = 'b'.repeat(43);
const account = { signedIn: true, checkpointOwner: owner, account: { displayName: 'Alex', verifiedEmail: 'alex@example.test' } };
const paper = { id: 'paper', title: 'Notes', revision: 1, committedAt: '2026-12-10T05:00:00Z', format: 'yjs-v1', role: 'owner' };
const projects = [paper, { ...paper, id: 'team', title: 'Their notes', role: 'editor' }];

async function open(page, api) {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Notes', main: 'main.tex', files: { 'main.tex': 'Cloud manuscript' } });
  const bytes = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  const headDigest = createHash('sha256').update(bytes).digest('hex');
  const proof = { projectId: 'paper', revision: 1, headDigest, snapshotId: 'physical-head',
    retainedDownloads: false, draftDigest: null };
  await page.route('**/api/latex/**', async route => {
    const { pathname, search } = new URL(route.request().url());
    const headers = { 'Access-Control-Allow-Origin': new URL(page.url()).origin, 'Access-Control-Allow-Credentials': 'true' };
    if (pathname === '/api/latex/auth/session') return route.fulfill({ headers, json: await api.session?.(search) ?? account });
    if (pathname === '/api/latex/projects') {
      const rows = await api.catalog?.(route.request().headers()['x-strata-checkpoint-owner']) ?? projects;
      return route.fulfill({ headers, json: { projects: rows, hasMore: false, nextCursor: null } });
    }
    if (pathname === '/api/latex/projects/paper' && search === '?exportDraft=manifest') {
      const current = await api.manifest(proof);
      return route.fulfill({ headers, json: current });
    }
    if (pathname === '/api/latex/projects/paper/snapshot') return route.fulfill({ contentType: roomSnapshotMediaType, body: bytes,
      headers: { ...headers, 'X-Strata-Project-Revision': '1', 'Access-Control-Expose-Headers': 'X-Strata-Project-Revision' } });
    if (pathname.startsWith('/api/latex/projects/team')) api.sharedReads++;
    return route.fulfill({ headers, status: 404, json: {} });
  });
  await page.goto('latex/?lang=en');
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'local.tex', mimeType: 'text/plain', buffer: Buffer.from('Private unsent local notes'),
  });
  await expect(page.locator('.latex-source .cm-content')).toContainText('Private unsent local notes');
  await button(page, 'Account: Alex').click();
  await button(page, 'Settings').click();
  await button(page, 'Export account data').click();
  const panel = page.getByRole('dialog', { name: 'Export account data' });
  await expect(button(panel, 'Download ZIP')).toBeVisible();
  return panel;
}

async function extract(blob, name) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const entry = (await reader.getEntries()).find(item => item.filename === name);
    return await entry.getData(new BlobWriter(), { checkSignature: true });
  } finally {
    await reader.close();
  }
}

test('settings exports the owned cloud paper, never the open local draft or a shared source', async ({ page }) => {
  const api = { manifest: proof => proof, sharedReads: 0 };
  const panel = await open(page, api);
  await expect(panel.getByRole('definition')).toHaveText(['1', '1']);
  await expect(panel.getByRole('checkbox', { name: 'Include review discussions' })).not.toBeChecked();
  await panel.getByRole('checkbox', { name: 'Include available version history' }).check();
  const download = page.waitForEvent('download');
  await button(panel, 'Download ZIP').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^FellowEra-\d{4}-\d{2}-\d{2}\.zip$/u);
  const archive = new Blob([await readFile(await file.path())]);
  const index = JSON.parse(await (await extract(archive, 'index.json')).text());
  expect(index.sharedWithYou).toEqual([{ title: 'Their notes', role: 'editor' }]);
  expect(index.projects).toHaveLength(1);
  const saved = await extract(archive, index.projects[0].saved);
  expect(await (await extract(saved, 'main.tex')).text()).toBe('Cloud manuscript');
  await expect(panel.getByRole('status')).toContainText('Some version histories are unavailable');
  await button(panel, 'Back to settings').click();
  await expect(button(page, 'Export account data')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.latex-source .cm-content')).toContainText('Private unsent local notes');
  expect(api.sharedReads).toBe(0);
});

test('cancel, changed draft and retry cannot surface an earlier backup', async ({ page }) => {
  const waiting = Promise.withResolvers();
  const release = Promise.withResolvers();
  let reads = 0;
  const downloads = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  const api = { sharedReads: 0, async manifest(proof) {
    if (++reads === 1) {
      waiting.resolve();
      await release.promise;
    }
    return reads === 3 ? { ...proof, draftDigest: '7'.repeat(64) } : proof;
  } };
  const panel = await open(page, api);
  await button(panel, 'Download ZIP').click();
  await waiting.promise;
  await expect(panel.getByRole('status')).toContainText('Preparing project 1 of 1');
  await expect(button(panel, 'Cancel')).toBeFocused();
  await button(panel, 'Cancel').click();
  await expect(button(panel, 'Download ZIP')).toBeFocused();
  release.resolve();
  await button(panel, 'Download ZIP').click();
  await expect(panel.getByRole('alert')).toContainText('A project or your account changed');
  await button(panel, 'Retry').click();
  await expect(button(panel, 'Download ZIP')).toBeVisible();
  expect(downloads).toEqual([]);
  expect(reads).toBe(3);
  expect(api.sharedReads).toBe(0);
});

test('an account change stops the final backup check before the new profile arrives',
  async ({ page }) => switchDuringBackup(page, false));

test('returning to a different session blocks a backup even before the new profile arrives',
  async ({ page }) => switchDuringBackup(page, true));

async function switchDuringBackup(page, missedNotice) {
  const next = { signedIn: true, checkpointOwner: 'r'.repeat(43), account: { displayName: 'Robin', verifiedEmail: 'robin@example.test' } };
  const catalog = Promise.withResolvers();
  const profile = Promise.withResolvers();
  const downloads = [];
  page.on('download', file => downloads.push(file));
  let changing = false;
  let manifests = 0;
  let checking = false;
  const panel = await open(page, {
    sharedReads: 0,
    session(search) {
      if (!changing) return account;
      if (search === '?include=checkpoint-owner') return { signedIn: true, checkpointOwner: next.checkpointOwner };
      return profile.promise;
    },
    manifest(proof) { manifests++; return proof; },
    async catalog(checkpointOwner) {
      if (checkpointOwner === next.checkpointOwner) return [];
      expect(checkpointOwner).toBe(owner);
      if (manifests === 2) {
        checking = true;
        await catalog.promise;
      }
      return projects;
    },
  });
  try {
    await panel.getByRole('checkbox', { name: 'Include available version history' }).check();
    await button(panel, 'Download ZIP').click();
    await expect.poll(() => checking).toBe(true);
    await expect(panel.getByRole('status')).toContainText('Checking your backup');
    changing = true;
    await page.evaluate(missed => {
      if (missed) {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      } else window.dispatchEvent(new Event('fellowera-account-session'));
    }, missedNotice);
    catalog.resolve();
    await expect(panel.getByRole('alert')).toContainText('A project or your account changed');
    await expect(panel.getByRole('definition')).toHaveCount(0);
    await expect(button(panel, 'Download ZIP')).toHaveCount(0);
    await expect(button(panel, 'Retry')).toBeFocused();
  } finally {
    catalog.resolve();
    profile.resolve(next);
  }
  await expect(panel).toContainText(next.account.verifiedEmail);
  await expect(panel.getByRole('definition')).toHaveText(['0', '0']);
  expect(downloads).toHaveLength(0);
  const download = page.waitForEvent('download');
  await button(panel, 'Download ZIP').click();
  const file = await download;
  const archive = new Blob([await readFile(await file.path())]);
  const index = JSON.parse(await (await extract(archive, 'index.json')).text());
  expect(index.account).toEqual(next.account);
  expect(index.projects).toEqual([]);
  expect(index.sharedWithYou).toEqual([]);
  expect(index.included).toEqual({ history: false, reviews: false });
  expect(downloads).toHaveLength(1);
}

test('the export link opens a preview only, with no room, automatic download or editor', async ({ page }) => {
  const downloads = [];
  const reads = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.route('**/api/latex/**', route => {
    const { pathname } = new URL(route.request().url());
    reads.push(pathname);
    const headers = { 'Access-Control-Allow-Origin': new URL(page.url()).origin, 'Access-Control-Allow-Credentials': 'true' };
    return route.fulfill({ headers, json: pathname === '/api/latex/auth/session' ? account :
      { projects, hasMore: false, nextCursor: null } });
  });
  await page.goto('latex/?view=export&lang=en');
  const panel = page.getByRole('dialog', { name: 'Export account data' });
  await expect(button(panel, 'Download ZIP')).toBeVisible();
  expect(new URL(page.url()).searchParams.has('view')).toBe(false);
  await expect(page.locator('.latex-source .cm-content')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  expect(reads.filter(path => path.startsWith('/api/latex/projects/'))).toEqual([]);
  expect(downloads).toEqual([]);
});
