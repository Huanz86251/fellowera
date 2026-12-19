import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { quickStartTitle } from './start-project.mjs';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const draft = page => page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
const saved = page => expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
const source = page => page.locator('.latex-source .cm-content');
const room = page => page.locator('.latex-account-room-status');
const marker = page => page.evaluate(() => history.state?.strataLatexLiveDraft ?? null);
const locked = 'Sign in to the original account to open its local collaboration draft.';
const projectId = 'field-records';
const title = 'Private project name';
const original = 'This line belongs to the original account.';
const localEdit = 'Keep this local edit until I rejoin.';
const entry = 'latex/?lang=en';

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 120_000 });

// Use the real account service on loopback, including draft scope, signed room admission and logout.
async function withRoom(context, info, check) {
  const directory = info.outputPath('room');
  await mkdir(directory, { recursive: true });
  const databasePath = directory + '/accounts.sqlite';
  const siteOrigin = 'https://workbench.example.test';
  const accounts = openLatexAccountSessions(databasePath, Date.now);
  const store = openLatexCloudStore(databasePath);
  function enroll(subject) {
    const login = accounts.createLogin();
    expect(accounts.claimLogin(login.token, login.state)).toBeTruthy();
    return accounts.completeLogin(login.token, { issuer: 'https://accounts.google.com', subject,
      verifiedEmail: subject + '@example.test' });
  }
  const owner = enroll('first');
  const other = enroll('second');
  const state = { current: owner, signBackIn: () => enroll('first'), other, connections: 0, reads: 0, writes: [], refuse: false };
  const server = createLatexAccountServer({ siteOrigin, apiOrigin: 'https://account.example.test', databasePath,
    identity: { authorizationUrl() { throw Error('No external identity expected.'); },
      exchangeCode() { throw Error('No external identity expected.'); } } });
  try {
    const principal = accounts.principal(owner);
    const db = new DatabaseSync(databasePath);
    try { db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run(projectId, principal.accountId); }
    finally { db.close(); }
    const doc = new Y.Doc();
    putProject(doc, { title, main: 'main.tex', files: { 'main.tex': '% ' + original + '\n' } });
    store.commitSnapshot(principal, { projectId, operationId: 'seed', expectedRevision: 0,
      payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1' });
    doc.destroy();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const host = '127.0.0.1:' + server.address().port;
    const cors = { 'Access-Control-Allow-Origin': new URL(info.project.use.baseURL).origin, 'Access-Control-Allow-Credentials': 'true' };
    const headers = () => ({ Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + state.current });
    async function readRoom() {
      const current = new Y.Doc();
      const provider = new WebsocketProvider('ws://' + host + '/api/latex/rooms', projectId, current, {
        connect: false, disableBc: true,
        WebSocketPolyfill: class extends WebSocket {
          constructor(address) { super(address, { headers: headers() }); }
        },
      });
      try {
        const synced = new Promise(resolve => provider.on('sync', value => { if (value) resolve(); }));
        provider.connect();
        await synced;
        return current.getMap('files').get('main.tex').toString();
      } finally { provider.destroy(); current.destroy(); }
    }
    await context.addInitScript(() => {
      localStorage.setItem('strata.latex.editor-tour.v1', 'complete');
      Object.defineProperty(navigator, 'onLine', { get: () => sessionStorage.getItem('simulate-offline') !== '1' });
    });
    await context.route('**/api/latex/**', async route => {
      const request = route.request();
      const { pathname, search } = new URL(request.url());
      if (pathname === '/api/latex/projects/' + projectId) {
        state.reads++;
        if (state.refuse) return route.fulfill({ status: 403, headers: cors, json: { error: 'access-denied' } });
      }
      if (request.method() !== 'GET') state.writes.push(pathname);
      const forwarded = headers();
      for (const [key, value] of Object.entries(request.headers())) {
        if (key.startsWith('x-strata-') || key === 'content-type') forwarded[key] = value;
      }
      const response = await fetch('http://' + host + pathname + search, {
        headers: forwarded, method: request.method(), body: request.postDataBuffer(),
      });
      return route.fulfill({ status: response.status, headers: cors, contentType: response.headers.get('content-type') ?? 'application/json',
        body: Buffer.from(await response.arrayBuffer()) });
    });
    await context.routeWebSocket('**/api/latex/rooms/' + projectId, async socket => {
      state.connections++;
      const upstream = new WebSocket('ws://' + host + '/api/latex/rooms/' + projectId, { headers: headers() });
      socket.onClose(() => upstream.terminate());
      upstream.on('message', (message, binary) => socket.send(binary ? message : message.toString()));
      upstream.on('error', () => {});
      upstream.on('close', () => { void socket.close({ code: 1012 }); });
      socket.onMessage(message => { if (upstream.readyState === WebSocket.OPEN) upstream.send(message); });
      try { await once(upstream, 'open', { signal: AbortSignal.timeout(5_000) }); }
      catch { await socket.close({ code: 1013 }); upstream.terminate(); }
    });
    const page = await context.newPage();
    await page.goto(entry + '&view=account');
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    await expect(button(catalog, 'Refresh projects')).toBeVisible();
    await expect(button(catalog, 'Sign out')).toHaveCount(0);
    await button(catalog, 'Open online').click();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    await expect(source(page)).toContainText(original);
    const id = await draft(page);
    expect(id).toMatch(/^[a-f0-9]{48}$/u);
    await expect.poll(() => marker(page)).toBe(id);
    await expect(button(page, 'Share project')).toBeVisible();
    await source(page).press('Control+End');
    await page.keyboard.insertText('% Saved before closing\n');
    await saved(page);
    await check({ state, page, id, readRoom });
  } finally {
    for (const page of context.pages()) await page.close();
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
    store.close();
    accounts.close();
  }
}

test('direct member links retry safe lookups and never load or send an unrelated offline draft', async ({ context }, info) => {
  await withRoom(context, info, async ({ page: first, state, id }) => {
    await first.close();
    const local = await context.newPage();
    await local.goto(entry);
    await button(local, 'Keep editing locally').click();
    await source(local).press('Control+End');
    await local.keyboard.insertText('% ' + localEdit + '\n');
    await saved(local);
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.exposedDraft = false;
      new MutationObserver(() => {
        if (document.querySelector('.latex-room-rejoin') || document.body?.textContent.includes('Opening local project…') ||
            document.body?.textContent.includes('Keep this local edit until I rejoin.')) {
          window.exposedDraft = true;
        }
      }).observe(document, { childList: true, subtree: true });
    });
    let unavailable = 2;
    let reads = 0;
    await page.route('**/api/latex/projects/' + projectId, route => {
      reads++;
      if (unavailable-- > 0) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
      return route.fallback();
    });
    await page.goto(entry + '&view=shared&project=' + projectId);
    await expect(page.getByRole('alert')).toHaveText('The account service is temporarily unavailable. Try again.');
    expect(reads).toBe(2);
    expect(state.connections).toBe(1);
    await expect(source(page)).toHaveCount(0);
    await button(page, 'Retry').click();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    await expect(source(page)).toContainText(original);
    const fresh = await draft(page);
    expect(fresh).not.toBe(id);
    await expect.poll(() => marker(page)).toBe(fresh);
    expect(await page.evaluate(() => window.exposedDraft)).toBe(false);
    unavailable = 1;
    await page.reload();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    await expect(source(page)).not.toContainText(localEdit);
    expect(await page.evaluate(() => window.exposedDraft)).toBe(false);
    expect(await draft(page)).toBe(fresh);
    expect(reads).toBe(5);
    expect(state.connections).toBe(3);
    expect(state.writes).toEqual([]);
    await expect(source(local)).toContainText(localEdit);
    expect(await draft(local)).toBe(id);
  });
});

test('offers a fresh tab explicit rejoin, keeps local edits through refusal and restores the verified room', async ({ context }, info) => {
  await withRoom(context, info, async ({ page: first, state, id }) => {
    await first.close();
    const page = await context.newPage();
    const rejoin = button(page, 'Rejoin live room');
    const initialReads = state.reads;
    await page.goto(entry);
    await expect(rejoin).toBeVisible({ timeout: 10_000 });
    const timestamp = await page.evaluate(key => localStorage.getItem('strata.latex.modified.v1/' + key), id);
    await expect(page.locator('.latex-room-rejoin time')).toHaveAttribute('datetime', new Date(Number(timestamp)).toISOString());
    await expect(button(page, 'Share project')).toHaveCount(0);
    await expect(source(page)).toContainText('Saved before closing');
    expect(await draft(page)).toBe(id);
    expect(await marker(page)).toBeNull();
    await page.screenshot({ path: info.outputPath('disconnected.png') });
    await button(page, 'Keep editing locally').click();
    await expect(rejoin).toHaveCount(0);
    await expect(button(page, 'Share project')).toHaveCount(0);
    await source(page).press('Control+End');
    await page.keyboard.insertText('% ' + localEdit + '\n');
    await saved(page);
    await page.reload();
    await expect(rejoin).toBeVisible();
    await expect(source(page)).toContainText(localEdit);
    expect(state.connections).toBe(1);
    expect(state.reads).toBe(initialReads);
    expect(state.writes).toEqual([]);
    state.refuse = true;
    await rejoin.click();
    await expect(page.locator('.latex-room-rejoin [role=alert]')).toHaveText(
      'You can’t edit this project online. Your local draft is still here. If access returns, rejoining will share your changes.');
    await expect(source(page)).toContainText(localEdit);
    expect(await marker(page)).toBeNull();
    expect(state.connections).toBe(1);
    expect(state.writes).toEqual([]);
    state.refuse = false;
    await rejoin.click();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    await expect.poll(() => marker(page)).toBe(id);
    await expect(rejoin).toHaveCount(0);
    await saved(page);
    await page.reload();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    await expect(source(page)).toContainText(localEdit);
    expect(await draft(page)).toBe(id);
    expect(state.connections).toBe(3);
  });
});

test('a temporary profile failure still permits signing out from the account menu', async ({ context }, info) => {
  await withRoom(context, info, async ({ page, state }) => {
    await page.route('**/auth/session?include=account-profile', route => route.fulfill({ status: 503, json: { error: 'account-unavailable' } }));
    await page.reload();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    const trigger = page.locator('.workspace-account-trigger');
    const fallback = page.waitForResponse(response => new URL(response.url()).pathname === '/api/latex/auth/session' &&
      !new URL(response.url()).search);
    await trigger.click();
    expect((await fallback).status()).toBe(200);
    const menu = page.getByRole('dialog', { name: 'Account', exact: true });
    await expect(button(menu, 'Sign out')).toBeVisible();
    await page.screenshot({ path: info.outputPath('profile-fallback.png') });
    await button(menu, 'Online projects').click();
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    await expect(button(catalog, 'Refresh projects')).toBeVisible();
    await expect(button(catalog, 'Sign out')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('project-actions.png') });
    await button(catalog, 'Close dialog').click();
    await expect(source(page)).toContainText(original);
    expect(state.writes).toEqual([]);
    await trigger.click();
    await button(menu, 'Sign out').click();
    await expect(source(page)).toContainText(quickStartTitle);
    await expect(source(page)).not.toContainText(original);
    expect(state.writes).toEqual(['/api/latex/auth/logout']);
  });
});

test('opens an editable guest after signing out and conceals the original draft from a second account', async ({ context }, info) => {
  await withRoom(context, info, async ({ page, state, id }) => {
    const pendingInvite = 'strata.latex.invitation-creation.v1/latex/';
    await page.evaluate(key => sessionStorage.setItem(key, 'pending'), pendingInvite);
    await page.locator('.workspace-account-trigger').click();
    await button(page, 'Sign out').click();
    await expect(button(page, 'Sign in')).toBeVisible();
    await expect(source(page)).toContainText(quickStartTitle);
    await expect(source(page)).not.toContainText(original);
    await expect(room(page)).toHaveCount(0);
    expect(await page.evaluate(key => sessionStorage.getItem(key), pendingInvite)).toBeNull();
    await source(page).press('Control+Home');
    await page.keyboard.insertText('% Guest edit\n');
    await saved(page);
    const guest = await draft(page);
    expect(guest).not.toBe(id);
    await page.reload();
    await expect(source(page)).toContainText('Guest edit');
    await button(page, 'Open project list').click();
    const projects = page.getByRole('dialog', { name: 'LaTeX projects' });
    await expect(button(projects, locked)).toBeVisible();
    await expect(projects).not.toContainText(title);
    await page.screenshot({ path: info.outputPath('guest-projects.png') });
    state.current = state.other;
    await page.reload();
    await expect(source(page)).toContainText('Guest edit');
    await button(page, 'Open project list').click();
    await expect(projects).not.toContainText(title);
    await expect(page.locator('.latex-room-rejoin')).toHaveCount(0);
    expect(state.connections).toBe(1);
    state.current = state.signBackIn();
    await page.reload();
    await expect(source(page)).toContainText('Guest edit');
    await button(page, 'Open project list').click();
    await button(projects, title).click();
    await expect(source(page)).toContainText('Saved before closing');
    await expect(source(page)).not.toContainText('Guest edit');
    expect(await draft(page)).toBe(id);
    const notice = page.locator('.latex-room-rejoin');
    await expect(notice).toContainText('Your local draft is still open.');
    await button(notice, 'Online projects').click();
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    await expect(button(catalog, 'Open online')).toBeVisible();
    await expect(button(catalog, 'Continue online')).toHaveCount(0);
    expect(state.connections).toBe(1);
    expect(state.writes).toEqual(['/api/latex/auth/logout']);
  });
});

test('requires explicit consent when an older live tab reloads after detached edits in another tab', async ({ context }, info) => {
  await withRoom(context, info, async ({ page, state, id }) => {
    const second = await context.newPage();
    await second.setViewportSize({ width: 390, height: 780 });
    await second.goto('latex/?lang=zh');
    await expect(button(second, '回到协作')).toBeVisible({ timeout: 10_000 });
    await expect(source(second)).toContainText('Saved before closing');
    await second.screenshot({ path: info.outputPath('mobile-rejoin.png') });
    expect(await second.locator('.latex-room-rejoin').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await button(second, '只在本机写').click();
    await source(second).press('Control+End');
    await second.keyboard.insertText('% ' + localEdit + '\n');
    await saved(second);
    await second.close();
    await page.reload();
    await expect(source(page)).toContainText(localEdit);
    await expect(button(page, 'Rejoin live room')).toBeVisible();
    expect(await draft(page)).toBe(id);
    expect(state.connections).toBe(1);
    expect(state.writes).toEqual([]);
    await button(page, 'Rejoin live room').click();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    await expect.poll(() => marker(page)).toBe(id);
    await page.reload();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    expect(state.connections).toBe(3);
  });
});

test('offers local editing while an offline reload waits, and respects that choice when the network returns', async ({ context }, info) => {
  await withRoom(context, info, async ({ page, state, id }) => {
    await page.evaluate(() => sessionStorage.setItem('simulate-offline', '1'));
    await page.reload();
    await expect(page.locator('.latex-room-rejoin')).toContainText('Waiting for the network. You can keep writing here.');
    await button(page, 'Keep editing locally').click();
    await expect.poll(() => marker(page)).toBeNull();
    await source(page).press('Control+End');
    await page.keyboard.insertText('% ' + localEdit + '\n');
    await saved(page);
    await page.evaluate(() => {
      sessionStorage.removeItem('simulate-offline');
      window.dispatchEvent(new Event('online'));
    });
    await expect(source(page)).toContainText(localEdit);
    await page.reload();
    await expect(button(page, 'Rejoin live room')).toBeVisible();
    await expect(source(page)).toContainText(localEdit);
    expect(await draft(page)).toBe(id);
    expect(state.connections).toBe(1);
    expect(state.writes).toEqual([]);
  });
});

async function updateCount(page, id, seed) {
  return page.evaluate(async ({ id, seed }) => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('strata-latex/' + id);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('updates', seed ? 'readwrite' : 'readonly');
        const store = tx.objectStore('updates');
        const count = store.count();
        if (seed) {
          // Repeat an existing, idempotent Yjs update to reach the real compaction threshold quickly.
          const first = store.getAll(undefined, 1);
          first.onsuccess = () => {
            for (let index = count.result; index < seed; index++) store.add(first.result[0]);
          };
        }
        tx.oncomplete = () => resolve(count.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, { id, seed });
}

test('compacts a live draft without broadcasting edits from a local-only tab', async ({ context }, info) => {
  await withRoom(context, info, async ({ page, state, id, readRoom }) => {
    const second = await context.newPage();
    await second.goto(entry);
    await button(second, 'Keep editing locally').click();
    await updateCount(page, id, 495);
    await page.reload();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    await source(second).press('Control+End');
    await second.keyboard.insertText('% ' + localEdit + '\n');
    await saved(second);
    await source(page).press('Control+End');
    for (let index = 0; index < 8; index++) {
      await page.keyboard.insertText('% Live line ' + index + '\n');
      await saved(page);
    }
    await expect.poll(() => updateCount(page, id), { timeout: 12_000 }).toBeLessThan(10);
    const received = await readRoom();
    expect(received).toContain('Live line 7');
    expect(received).not.toContain(localEdit);
    await expect(source(page)).not.toContainText(localEdit);
    // Rejoining from the older replica cannot authorize the other tab's text.
    await button(room(page), 'Leave live room').click();
    await button(page, 'Rejoin live room').click();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    await expect.poll(() => marker(page)).toBe(id);
    expect(await readRoom()).not.toContain(localEdit);
    await second.close();
    await page.reload();
    await expect(button(page, 'Rejoin live room')).toBeVisible();
    await expect(source(page)).toContainText(localEdit);
    await expect(source(page)).toContainText('Live line 7');
    expect(state.connections).toBe(3);
    await button(page, 'Rejoin live room').click();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    expect(await readRoom()).toContain(localEdit);
    await expect.poll(() => marker(page)).toBe(id);
    await page.reload();
    await expect(room(page)).toHaveAttribute('data-connection', 'synced');
    expect((await readRoom()).split(localEdit)).toHaveLength(2);
  });
});

test('keeps another tab’s local-only edits private through a live database retry', async ({ context }, info) => {
  await withRoom(context, info, async ({ page, state, id, readRoom }) => {
    const second = await context.newPage();
    await second.goto(entry);
    await button(second, 'Keep editing locally').click();
    await source(second).press('Control+End');
    await second.keyboard.insertText('% ' + localEdit + '\n');
    await saved(second);
    await second.close();
    await page.evaluate(id => new Promise((resolve, reject) => {
      const request = indexedDB.open('strata-latex/' + id, 2);
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    }), id);
    await source(page).press('Control+End');
    await page.keyboard.insertText('% Still live after version change\n');
    await button(page, 'Retry local save').click();
    await saved(page);
    await expect(source(page)).not.toContainText(localEdit);
    const received = await readRoom();
    expect(received).toContain('Still live after version change');
    expect(received).not.toContain(localEdit);
    await page.reload();
    await expect(button(page, 'Rejoin live room')).toBeVisible();
    await expect(source(page)).toContainText(localEdit);
    await expect(source(page)).toContainText('Still live after version change');
    expect(state.connections).toBe(1);
  });
});
