import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { workspaceAccountChangeKey } from '../../src/app/workspaceAccount.js';
import { putProject } from '../../src/latex/project.js';

test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1' && process.env.FELLOWERA_PUBLIC_ACCOUNT !== '1',
  'Requires the account-enabled workbench.');
test.use({ serviceWorkers: 'block' });

const project = { id: 'tidal-study', role: 'editor', format: 'yjs-v1', revision: 1, committedAt: null };
const path = '/api/latex/projects/' + project.id;
const link = 'latex/?lang=en&view=shared&project=' + project.id;
const owner = 'A'.repeat(43);
const line = 'The tide turned at noon.';
const optional = ['compilation-success', 'direct-edits', 'review-inbox'];

async function roomEntry(page) {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Tidal study', main: 'main.tex', files: { 'main.tex': '% ' + line + '\n' } });
  const savedDigest = createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest('hex');
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  sync.writeSyncStep2(encoder, doc);
  doc.destroy();

  const moduleLoaded = Promise.withResolvers();
  const scope = Promise.withResolvers();
  const background = Promise.withResolvers();
  const reads = [];
  const feeds = [];
  let room;
  await page.addInitScript(() => {
    localStorage.setItem('strata.latex.editor-tour.v1', 'complete');
    Object.defineProperty(navigator, 'onLine', { get: () => true });
  });
  // Hold the lazy dialog in either a development or production build.
  await page.route(url => /\/AccountProjects(?:\.jsx|-[\w-]+\.js)$/u.test(url.pathname), async route => {
    await moduleLoaded.promise;
    await route.continue();
  });
  await page.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    expect(request.method()).toBe('GET');
    if (pathname === path) {
      reads.push('project');
      return route.fulfill({ json: project });
    }
    if (pathname === '/api/latex/auth/session') {
      if (searchParams.has('draft-scope')) {
        reads.push('scope');
        return route.fulfill({ json: { signedIn: true, checkpointOwner: await scope.promise } });
      }
      return route.fulfill({ json: { signedIn: true, checkpointOwner: owner, completed: true } });
    }
    if (optional.some(name => pathname === path + '/' + name)) {
      expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
      feeds.push(pathname.split('/').at(-1));
      await background.promise;
    }
    return route.fulfill({ status: 404, json: { error: 'not-found' } });
  });
  await page.routeWebSocket('**/api/latex/rooms/' + project.id, socket => {
    reads.push('room');
    room = socket;
    socket.onMessage(message => {
      if (message.toString() !== 'Strata/checkpoint-v1') return;
      socket.send(JSON.stringify({ type: 'checkpoint-ready', version: 1, roomEpoch: 'tides', revision: 1,
        checkpointOwner: owner, savedDigest, compilationSuccess: true, directEdits: true }));
    });
  });
  return {
    reads, feeds, moduleLoaded, scope, background,
    sync() {
      room.send(Buffer.from(encoding.toUint8Array(encoder)));
    },
    release() {
      moduleLoaded.resolve();
      scope.resolve(owner);
      background.resolve();
    },
  };
}

test('opens a member link while optional room reads remain pending', async ({ page }) => {
  const fixture = await roomEntry(page);
  const source = page.locator('.latex-source .cm-content');
  try {
    await page.goto(link, { waitUntil: 'commit' });
    await expect.poll(() => fixture.reads).toEqual(['project']);
    fixture.moduleLoaded.resolve();
    // Neither the signed check nor the socket waits for the other to finish.
    await expect.poll(() => fixture.reads.slice().sort()).toEqual(['project', 'room', 'scope']);
    fixture.sync();
    await expect(source).toHaveCount(0);
    expect(fixture.feeds).toEqual([]);
    fixture.scope.resolve(owner);
    await expect(source).toContainText(line);
    await expect.poll(() => fixture.feeds.slice().sort()).toEqual(optional);
    await source.press('Control+End');
    await page.keyboard.insertText('% New observation');
    await expect(source).toContainText('New observation');
    expect(fixture.reads).toHaveLength(3);
  } finally { fixture.release(); }
});

test('rejects a different account even when the room finishes opening last', async ({ page }) => {
  const fixture = await roomEntry(page);
  try {
    fixture.moduleLoaded.resolve();
    fixture.scope.resolve('B'.repeat(43));
    await page.goto(link);
    await expect.poll(() => fixture.reads.slice().sort()).toEqual(['project', 'room', 'scope']);
    fixture.sync();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.locator('.latex-source .cm-content')).toHaveCount(0);
    expect(fixture.feeds).toEqual([]);
  } finally { fixture.release(); }
});

test('discards the initial member lookup if the account changes while loading', async ({ page }) => {
  const fixture = await roomEntry(page);
  try {
    await page.goto(link, { waitUntil: 'commit' });
    await expect.poll(() => fixture.reads).toEqual(['project']);
    await page.evaluate(key => localStorage.setItem(key, 'signed-out'), workspaceAccountChangeKey);
    await page.route('**' + path, route => route.fulfill({ status: 401, json: { error: 'sign-in-required' } }));
    fixture.moduleLoaded.resolve();
    await expect(page.getByRole('textbox', { name: 'Share link or access code' })).toBeVisible();
    expect(fixture.reads).toEqual(['project']);
    expect(fixture.feeds).toEqual([]);
  } finally { fixture.release(); }
});

test('cancelling a join aborts its pending account check', async ({ page }) => {
  const fixture = await roomEntry(page);
  try {
    fixture.moduleLoaded.resolve();
    await page.goto(link);
    await expect.poll(() => fixture.reads.slice().sort()).toEqual(['project', 'room', 'scope']);
    const cancelled = page.waitForEvent('requestfailed', request => request.url().includes('draft-scope'));
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await cancelled;
    expect(new URL(page.url()).searchParams.has('project')).toBe(false);
    await expect(page.locator('.latex-source .cm-content')).toHaveCount(0);
    expect(fixture.feeds).toEqual([]);
  } finally { fixture.release(); }
});
