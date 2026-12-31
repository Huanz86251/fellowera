import { delayClipboardPermission } from '../fixtures/clipboard-permission.mjs';
import { openWithExample, localVersionsAction, quickStartTitle } from './start-project.mjs';
import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { citationSource, quote as sourcePassage, texWithCite } from '../fixtures/evidence/citation-files.mjs';
import { openProjectArchive } from '../../src/latex/archive.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const source = (page) => page.locator('.cm-content');
const share = (page) => page.getByRole('dialog', { name: 'Live collaboration' });
const roomButton = (page) => page.getByRole('button', { name: /^Share(?: · (?:Local draft|Review update))?$/u });

async function expectRoomNotice(page, state) {
  const control = roomButton(page);
  const [name, hint, description] = {
    offline: ['Share · Local draft', 'Relay unavailable. Editing the local draft.', 'Editing the local draft.'],
    overlap: ['Share · Review update', 'Review overlap with edits made offline', 'Room changes to review'],
    clear: ['Share', 'Share'],
  }[state];
  await expect(control).toHaveAccessibleName(name, { timeout: 20_000 });
  await expect(control).toHaveAttribute('data-action-tooltip-label', hint);
  if (description) await expect(control).toHaveAttribute('aria-description', description);
  else await expect(control).not.toHaveAttribute('aria-description');
}

async function roomStorageTab(page, baseURL) {
  const tab = await page.context().newPage();
  const address = new URL('room-storage-fixture.html', baseURL).href;
  await tab.route(address, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Room storage fixture</title>' }));
  await tab.goto(address);
  return tab;
}

async function bindRoom(tab, id, server) {
  await tab.evaluate(({ id, server }) => {
    localStorage.setItem('strata.latex.room.v1/' + id, JSON.stringify({ server, name: 'Guest' }));
  }, { id, server });
}

async function append(page, line) {
  await source(page).press('Control+End');
  await page.keyboard.insertText('\n% ' + line + '\n');
  await expect(source(page)).toContainText(line);
}

async function readVersionDownload(page, row, label) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(row, label).click()]);
  const bytes = await readFile(await download.path());
  return openProjectArchive(new File([bytes], download.suggestedFilename()));
}

async function warmOffline(page) {
  await expect.poll(() => page.evaluate(async () => {
    const scope = new URL('./', document.baseURI);
    const name = (await caches.keys()).find((cache) => cache.endsWith(scope.href));
    if (!name || !navigator.serviceWorker.controller) return false;
    const cache = await caches.open(name);
    const page = await cache.match(new URL('?strata-offline-document=2', scope));
    const shell = /<meta name="strata-latex-offline-shell" content="([^"]+)">/.exec(await page?.text())?.[1].split(' ');
    const review = shell?.find((file) => /\/review-evidence-archive-/.test(file));
    return Boolean(review && await cache.match(new URL(review, scope)));
  }), { timeout: 30_000 }).toBe(true);
  await button(page, 'Compile').click();
  await expect(page.locator('.latex-preview-footer [role=status]')).toContainText('Compiled', { timeout: 65_000 });
}

test('the room relay accepts each configured origin and rejects another', async ({ baseURL }) => {
  const address = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192') + '/' + '0'.repeat(48);
  function accepts(origin) {
    return new Promise((resolve) => {
      const socket = new WebSocket(address, { origin, handshakeTimeout: 5000 });
      socket.once('open', () => { socket.close(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
  }
  expect(await accepts(new URL(baseURL).origin)).toBe(true);
  expect(await accepts('https://room-recipient.example')).toBe(true);
  expect(await accepts('https://unlisted-workbench.example')).toBe(false);
});

test('reviews a room code or invitation link in the local editor before joining', async ({ page, browser, baseURL }, testInfo) => {
  const url = new URL('latex/?lang=en', baseURL).href;
  const endpoint = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  await page.goto(url);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'Shareable draft.tex', mimeType: 'text/plain',
    buffer: Buffer.from('\\documentclass{article}\n\\begin{document}\nShareable room draft.\n\\end{document}\n'),
  });
  await expect(source(page)).toContainText('Shareable room draft.');
  await roomButton(page).click();
  await share(page).getByLabel('Relay address').fill(endpoint);
  await share(page).getByLabel('Display name').fill('Room host');
  await button(share(page), 'Connect').click();
  await expect(share(page).getByRole('status')).toHaveText('Synced');
  const invite = new URL(await share(page).getByLabel('Invite link (grants edit access)').inputValue());
  await expect(share(page).getByText('This relay is on this device.', { exact: false })).toBeVisible();
  await expect(button(share(page), 'Copy room code')).toHaveCount(0);
  const denyCopy = await delayClipboardPermission(page, () => button(share(page), 'Copy invite link').click());
  await page.keyboard.press('Escape');
  await expect(share(page)).toHaveCount(0);
  expect(await denyCopy()).toBe(0);

  const context = await browser.newContext({ viewport: { width: 320, height: 540 }, hasTouch: true });
  try {
    const guest = await context.newPage();
    const connections = [];
    guest.on('websocket', (socket) => connections.push(socket.url()));
    await openWithExample(guest, new URL('latex/?lang=zh', baseURL).href);
    const original = quickStartTitle;
    await expect(source(guest)).toContainText(original);
    await button(guest, '协作').tap();
    const panel = guest.getByRole('dialog', { name: '实时协作' });
    await expect(panel).toBeVisible();
    await guest.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(button(guest, '协作')).toBeFocused();
    await button(guest, '协作').tap();
    const openJoin = button(panel, '加入房间');
    const entry = panel.getByLabel('邀请链接或房间码');
    await openJoin.press('Enter');
    await expect(entry).toBeFocused();
    await entry.fill(invite.hash + '&relay=' + encodeURIComponent('wss://wrong-relay.invalid/room'));
    await button(panel, '加入项目').tap();
    await expect(panel.getByRole('alert')).toContainText('请粘贴邀请链接或房间码');
    expect(connections).toEqual([]);
    await expect(source(guest)).toContainText(original);
    await button(panel, '返回').press('Enter');
    await expect(openJoin).toBeFocused();
    await openJoin.tap();
    await entry.fill(invite.href);
    await expect(panel.locator('code')).toHaveText(endpoint);
    await entry.fill(invite.hash);
    await expect(panel.locator('code')).toHaveText(endpoint);
    await panel.getByLabel('显示名称').fill('窄屏共同作者');
    expect(connections).toEqual([]);
    await guest.screenshot({ path: testInfo.outputPath('room-code-review-320.png') });
    await button(panel, '加入项目').tap();
    await expect(source(guest)).toContainText('Shareable room draft.');
    expect(connections.every((address) => address.startsWith(endpoint + '/'))).toBe(true);
    expect(connections.length).toBeGreaterThan(0);
    await append(guest, 'Received from the local invitation form.');
    await expect(source(page)).toContainText('Received from the local invitation form.');
    await button(guest, '协作').tap();
    await expect(panel.getByRole('status')).toHaveText('已同步');
    await button(panel, '加入房间').tap();
    const other = new URLSearchParams(invite.hash.slice(1));
    other.set('relay', 'wss://wrong-relay.invalid/room');
    await entry.fill('#' + other);
    await button(panel, '加入项目').tap();
    await expect(panel.getByRole('alert')).toContainText('此项目已绑定另一个中继');
    await expect(source(guest)).toContainText('Received from the local invitation form.');
    expect(connections.every((address) => address.startsWith(endpoint + '/'))).toBe(true);

    const tab = await roomStorageTab(guest, baseURL);
    await bindRoom(tab, other.get('room'), other.get('relay'));
    await entry.fill(invite.hash);
    await button(panel, '加入项目').tap();
    await expect(panel.getByRole('alert')).toContainText('此项目已绑定另一个中继');
    await entry.fill('#' + other);
    await button(panel, '加入项目').tap();
    await expect(panel.getByRole('alert')).toContainText('此项目已绑定另一个中继');
    await expect(source(guest)).toContainText('Received from the local invitation form.');
    expect(connections.every((address) => address.startsWith(endpoint + '/'))).toBe(true);
  } finally { await context.close(); }
});

test('keeps the local draft when a pending room open is canceled or its relay changes', async ({ page, baseURL }) => {
  const url = new URL('latex/?lang=en', baseURL).href;
  const endpoint = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const active = quickStartTitle;
  await openWithExample(page, url);
  await expect(source(page)).toContainText(active);
  const lastProject = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
  const local = await lastProject();
  expect(local).toMatch(/^[a-f0-9]{48}$/);
  const localTitle = await button(page, 'Open project list').innerText();
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'Saved invite.tex', mimeType: 'text/plain',
    buffer: Buffer.from('\\documentclass{article}\n\\begin{document}\nCached invited draft.\n\\end{document}\n'),
  });
  await expect(source(page)).toContainText('Cached invited draft.');
  const id = await lastProject();
  expect(id).not.toBe(local);
  await button(page, 'Open project list').click();
  const catalog = page.getByRole('dialog', { name: 'LaTeX projects' });
  await button(catalog, localTitle).click();
  await expect(source(page)).toContainText(active);
  const tab = await roomStorageTab(page, baseURL);
  const connected = [];
  page.on('websocket', (socket) => connected.push(socket.url()));
  const invitation = '#' + new URLSearchParams({ relay: endpoint, room: id });

  async function holdOpening() {
    await page.bringToFront();
    await page.evaluate((id) => {
      const name = 'strata-latex/' + id;
      const nativeOpen = IDBFactory.prototype.open;
      const nativeClose = IDBDatabase.prototype.close;
      const success = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess');
      const delayed = new WeakSet();
      const probe = window.roomReadProbe = { release: null, closed: false };
      probe.restore = () => {
        IDBFactory.prototype.open = nativeOpen;
        IDBDatabase.prototype.close = nativeClose;
        Object.defineProperty(IDBRequest.prototype, 'onsuccess', success);
      };
      IDBFactory.prototype.open = function (database, ...args) {
        const request = nativeOpen.call(this, database, ...args);
        if (database === name) delayed.add(request);
        return request;
      };
      IDBDatabase.prototype.close = function () {
        if (this.name === name) probe.closed = true;
        return nativeClose.call(this);
      };
      Object.defineProperty(IDBRequest.prototype, 'onsuccess', {
        ...success,
        set(callback) {
          if (!delayed.has(this) || !callback) return success.set.call(this, callback);
          success.set.call(this, function (event) { probe.release = () => callback.call(this, event); });
        },
      });
    }, id);
    await roomButton(page).click();
    await button(share(page), 'Join a room').click();
    await share(page).getByLabel('Invitation link or room code').fill(invitation);
    await button(share(page), 'Join project').click();
    await page.waitForFunction(() => typeof window.roomReadProbe.release === 'function');
  }

  try {
    await bindRoom(tab, id, endpoint);
    await holdOpening();
    await button(share(page), 'Back').click();
    await page.evaluate(() => window.roomReadProbe.release());
    await page.waitForFunction(() => window.roomReadProbe.closed);
    await expect(source(page)).toContainText(active);
    expect(await lastProject()).toBe(local);
    expect(connected).toEqual([]);
    await page.reload();
    await expect(source(page)).toContainText(active);

    await holdOpening();
    await expect(share(page).getByRole('alert')).toContainText('The saved room draft could not be opened.', { timeout: 20_000 });
    await expect(source(page)).toContainText(active);
    expect(await lastProject()).toBe(local);
    expect(connected).toEqual([]);
    await expect(button(share(page), 'Join project')).toBeEnabled();
    await page.evaluate(() => window.roomReadProbe.release());
    await page.waitForFunction(() => window.roomReadProbe.closed);
    await button(share(page), 'Back').click();
    await expect(button(share(page), 'Join a room')).toBeFocused();
    await page.reload();
    await expect(source(page)).toContainText(active);

    await holdOpening();
    await bindRoom(tab, id, 'wss://alternate-room.invalid/room');
    await page.evaluate(() => window.roomReadProbe.release());
    await expect(share(page).getByRole('alert')).toContainText('already uses a different relay');
    await page.waitForFunction(() => window.roomReadProbe.closed);
    await expect(source(page)).toContainText(active);
    expect(await lastProject()).toBe(local);
    expect(connected).toEqual([]);

    await bindRoom(tab, id, endpoint);
    await page.evaluate(() => window.roomReadProbe.restore());
    await page.bringToFront();
    await button(share(page), 'Join project').click();
    await expect(source(page)).toContainText('Cached invited draft.');
    expect(await lastProject()).toBe(id);
    await expect.poll(() => connected.some((address) => address.startsWith(endpoint + '/'))).toBe(true);
  } finally { await tab.close(); }
});

test('projects a live peer selection and clears its caret when the author leaves the editor', async ({ page, browser, baseURL }) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW === '1' || process.env.STRATA_PUBLIC_RELEASE === '1',
    'Live relay rooms are part of the local collaboration build.');
  test.setTimeout(28_000);
  const url = new URL('latex/?lang=en', baseURL).href;
  const endpoint = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const peerContext = await browser.newContext({ serviceWorkers: 'block' });
  try {
    await page.goto(url);
    const selected = 'River selection 🌊.';
    await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
      name: 'River.tex', mimeType: 'text/plain', buffer: Buffer.from('% Shared observations\n' + selected + '\n'),
    });
    await expect(source(page)).toContainText(selected);
    await roomButton(page).click({ timeout: 5_000 });
    await share(page).getByLabel('Relay address').fill(endpoint);
    await share(page).getByLabel('Display name').fill('River author');
    await button(share(page), 'Connect').click();
    await expect(share(page).getByRole('status')).toHaveText('Synced');
    const invitation = await share(page).getByLabel('Invite link (grants edit access)').inputValue();
    await page.keyboard.press('Escape');
    const peer = await peerContext.newPage();
    await openWithExample(peer, url);
    await roomButton(peer).click();
    await button(share(peer), 'Join a room').click();
    await share(peer).getByLabel('Invitation link or room code').fill(invitation);
    await share(peer).getByLabel('Display name').fill('River reviewer');
    await button(share(peer), 'Join project').click();
    await expect(source(peer)).toContainText(selected);
    await page.bringToFront();
    await source(page).press('Control+Home');
    await source(page).press('ArrowDown');
    await source(page).press('Shift+End');
    await expect.poll(() => page.evaluate(() => document.getSelection().toString())).toBe(selected);
    const marked = peer.locator('.cm-ySelection');
    await expect(marked).toHaveCount(1);
    await expect(marked).toHaveText(selected);
    await expect(peer.locator('.cm-ySelectionCaret')).toHaveAttribute('data-author', 'River author');
    expect(await marked.evaluate(el => el.closest('.cm-line').textContent)).toBe(selected);
    await button(page, 'Open project list').focus();
    await expect(marked).toHaveCount(0);
    await expect(peer.locator('.cm-ySelectionCaret')).toHaveCount(0);
  } finally { await peerContext.close(); }
});

test('keeps an unsaved draft when joining a different self-hosted project', async ({ page, context, baseURL }) => {
  const url = new URL('latex/?lang=en', baseURL).href;
  const endpoint = 'ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192');
  const original = 'Draft before switching rooms';
  const guestEdit = 'Uncommitted local result';
  const hostTitle = 'Self-hosted manuscript';
  const activeId = (tab) => tab.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
  const saveState = (tab) => tab.locator('.latex-local');
  const connections = [];
  page.on('websocket', (socket) => {
    if (socket.url().startsWith(endpoint + '/')) connections.push(socket.url());
  });
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const request = Reflect.apply(add, this, args);
      if (window.failNextRoomDraftWrite && this.name === 'updates' && this.transaction.db.name.startsWith('strata-latex/')) {
        window.failNextRoomDraftWrite = false;
        request.addEventListener('success', () => this.transaction.abort());
      }
      return request;
    };
  });
  async function openTex(tab, title) {
    await tab.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
      name: title + '.tex', mimeType: 'text/plain', buffer: Buffer.from('% ' + title + '\n'),
    });
    await expect(source(tab)).toContainText(title);
    await expect(saveState(tab)).toHaveAttribute('data-save-state', 'saved');
  }
  await page.goto(url);
  await openTex(page, original);
  const previous = await activeId(page);
  const host = await context.newPage();
  try {
    await host.goto(url);
    await openTex(host, hostTitle);
    const room = await activeId(host);
    expect(room).not.toBe(previous);
    await roomButton(host).click();
    await share(host).getByLabel('Relay address').fill(endpoint);
    await share(host).getByLabel('Display name').fill('Local host');
    await button(share(host), 'Connect').click();
    await expect(share(host).getByRole('status')).toHaveText('Synced');
    const invitation = await share(host).getByLabel('Invite link (grants edit access)').inputValue();
    await host.keyboard.press('Escape');

    await page.bringToFront();
    await page.evaluate(() => { window.failNextRoomDraftWrite = true; });
    await append(page, guestEdit);
    await expect(saveState(page)).toHaveAttribute('data-save-state', 'failed');
    const notice = page.getByRole('complementary', { name: 'Draft storage' });
    const showInvitation = async () => {
      await roomButton(page).click();
      await button(share(page), 'Join a room').click();
      await share(page).getByLabel('Invitation link or room code').fill(invitation);
      await share(page).getByLabel('Display name').fill('Local guest');
    };
    await showInvitation();
    await button(share(page), 'Join project').click();
    await expect(share(page)).toHaveCount(0);
    await expect(page.getByText('Retry local save before switching projects.', { exact: true })).toBeVisible();
    await expect(source(page)).toContainText(guestEdit);
    expect(await activeId(page)).toBe(previous);
    expect(connections).toEqual([]);
    const archive = await readVersionDownload(page, notice, 'Download draft ZIP');
    expect(archive.files[original + '.tex']).toContain(guestEdit);

    await button(notice, 'Retry local save').click();
    await expect(saveState(page)).toHaveAttribute('data-save-state', 'saved');
    await showInvitation();
    await button(share(page), 'Join project').click();
    await expect(source(page)).toContainText(hostTitle);
    expect(await activeId(page)).toBe(room);
    await expect.poll(() => connections.length).toBe(1);
    await append(host, 'Received through the local relay after retry.');
    await expect(source(page)).toContainText('Received through the local relay after retry.');
  } finally { await host.close(); }
});

test('reopens a cached room and restores its local version after receiving shared edits', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(160_000);
  const url = new URL('latex/?lang=en', baseURL).href;
  const port = process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192';
  const fixture = '\\documentclass{article}\n\\begin{document}\nShared starting manuscript.\n\\end{document}\n';
  await page.goto(url);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'Room manuscript.tex', mimeType: 'text/plain', buffer: Buffer.from(fixture),
  });
  await expect(source(page)).toContainText('Shared starting manuscript.');
  await roomButton(page).click();
  await share(page).getByLabel('Relay address').fill('ws://127.0.0.1:' + port);
  await share(page).getByLabel('Display name').fill('Room author');
  await button(share(page), 'Connect').click();
  await expect(share(page).getByRole('status')).toHaveText('Synced');
  const invite = await share(page).getByLabel('Invite link (grants edit access)').inputValue();
  await page.keyboard.press('Escape');

  const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  let offline = false;
  let client;
  let remote;
  await context.routeWebSocket(new RegExp('ws://127[.]0[.]0[.]1:' + port + '/'), (route) => {
    if (offline) { void route.close({ code: 1001 }); return; }
    client = route;
    remote = route.connectToServer();
  });
  async function cutConnection() {
    offline = true;
    await context.setOffline(true);
    await remote.close({ code: 1001 }).catch(() => {});
    await client.close({ code: 1001 }).catch(() => {});
  }
  async function returnConnection() {
    offline = false;
    await context.setOffline(false);
  }
  try {
    let peer = await context.newPage();
    await peer.goto(invite);
    await peer.getByLabel('Display name').fill('Returning collaborator');
    await button(peer, 'Join project').click();
    await expect(source(peer)).toContainText('Shared starting manuscript.');
    await warmOffline(peer);
    await roomButton(peer).click();
    await expect(share(peer).getByRole('status')).toHaveText('Synced');
    await peer.keyboard.press('Escape');

    await cutConnection();
    await expectRoomNotice(peer, 'offline');
    await append(peer, 'Peer note from the short outage.');
    await append(page, 'Host note during the short outage.');
    await expect(source(peer)).not.toContainText('Host note during the short outage.');
    await returnConnection();
    await expect(source(peer)).toContainText('Host note during the short outage.', { timeout: 20_000 });
    await expect(source(page)).toContainText('Peer note from the short outage.');

    await cutConnection();
    const lastDraft = 'Last local draft before closing the browser.';
    await append(peer, lastDraft);
    await expect.poll(async () => {
      const updates = await peer.evaluate(async () => {
        const project = localStorage.getItem('strata.latex.last.v1');
        if (!/^[a-f0-9]{48}$/.test(project || '')) throw new Error('The local room identifier is missing');
        const db = await new Promise((resolve, reject) => {
          const open = indexedDB.open('strata-latex/' + project);
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        try {
          return await new Promise((resolve, reject) => {
            const transaction = db.transaction('updates', 'readonly');
            const read = transaction.objectStore('updates').getAll();
            transaction.oncomplete = () => resolve(read.result.map(value => Array.from(value)));
            transaction.onerror = () => reject(transaction.error);
          });
        } finally {
          db.close();
        }
      });
      const reopened = new Y.Doc();
      try {
        for (const row of updates) Y.applyUpdate(reopened, Uint8Array.from(row));
        return [...reopened.getMap('files').values()].some(value => value.toString().includes(lastDraft));
      } finally {
        reopened.destroy();
      }
    }, { timeout: 10_000, intervals: [10, 25, 100] }).toBe(true);
    await peer.close();
    await append(page, 'New host wording while the peer was away.');
    peer = await context.newPage();
    await peer.goto(url);
    await expect(source(peer)).toContainText('Last local draft before closing the browser.');
    await expect(source(peer)).not.toContainText('New host wording while the peer was away.');
    await roomButton(peer).click();
    await expect(share(peer).getByRole('status')).toHaveText('Disconnected. Reconnecting…');
    await expect(share(peer).getByLabel('Display name')).toHaveValue('Returning collaborator');
    await peer.screenshot({ path: testInfo.outputPath('room-reopens-offline.png') });
    await returnConnection();
    await expect(share(peer).getByRole('status')).toHaveText('Synced', { timeout: 20_000 });
    await expect(source(peer)).toContainText('New host wording while the peer was away.');
    await expect(source(page)).toContainText('Last local draft before closing the browser.');

    // A reconnect without new content keeps the earlier draft from the real room update.
    await cutConnection();
    await expect(share(peer).getByRole('status')).toHaveText('Disconnected. Reconnecting…');
    await returnConnection();
    await expect(share(peer).getByRole('status')).toHaveText('Synced', { timeout: 20_000 });

    await button(share(peer), 'View local versions').click();
    const versions = peer.getByRole('dialog', { name: 'Local versions' });
    const previous = versions.getByRole('group', { name: 'Local draft before room update', exact: true }).first();
    await expect(previous).toBeVisible();
    await peer.screenshot({ path: testInfo.outputPath('before-room-update-version.png') });
    await button(previous, 'Compare & restore').click();
    await expect(versions.locator('.diff-added').filter({ hasText: 'New host wording while the peer was away.' })).toHaveCount(1);
    await expect(versions.locator('.diff-added').filter({ hasText: 'Last local draft before closing the browser.' })).toHaveCount(0);
    await button(versions, 'Select all').click();
    await versions.getByRole('button', { name: /^Review restoration/u }).click();
    await expect(versions.getByText(/Selected changes will sync to the room/u)).toBeVisible();
    await source(page).press('Control+Home');
    await page.keyboard.insertText('% A separate host edit during review.\n');
    await expect(source(peer)).toContainText('A separate host edit during review.');
    await button(versions, 'Confirm restore').click();
    await expect(versions.getByRole('alert')).toContainText('The current project changed');
    await button(versions, 'Refresh comparison').click();
    await versions.locator('.latex-version-hunk').filter({ hasText: 'New host wording while the peer was away.' })
      .getByRole('checkbox', { name: /^Select this change/u }).check();
    await versions.getByRole('button', { name: /^Review restoration/u }).click();
    await button(versions, 'Confirm restore').click();
    await expect(source(peer)).not.toContainText('New host wording while the peer was away.');
    await expect(source(page)).not.toContainText('New host wording while the peer was away.');
    await expect(source(page)).toContainText('Last local draft before closing the browser.');
    await expect(source(page)).toContainText('A separate host edit during review.');
    if (await versions.isVisible()) await peer.keyboard.press('Escape');

    await roomButton(peer).click();
    await button(share(peer), 'Disconnect').click();
    await expect(button(share(peer), 'Connect')).toBeVisible();
    await expect(button(share(peer), 'Connect')).toBeFocused();
    await peer.reload();
    await expect(source(peer)).toContainText('Last local draft before closing the browser.');
    await roomButton(peer).click();
    await expect(button(share(peer), 'Connect')).toBeVisible();
    await expect(share(peer).getByLabel('Relay address')).toHaveValue('');
    await peer.keyboard.press('Escape');
    await (await localVersionsAction(peer)).click();
    await versions.getByRole('button', { name: /^Recovery points/u }).click();
    await button(previous, 'Open a copy').click();
    await expect(source(peer)).toContainText('Last local draft before closing the browser.');
    await expect(source(peer)).not.toContainText('A separate host edit during review.');
    await expect(source(page)).toContainText('A separate host edit during review.');
    await roomButton(peer).click();
    await expect(button(share(peer), 'Connect')).toBeVisible();
  } finally { await context.close(); }
});

test('keeps private citation evidence in named and pre-update local versions and reads it back from an optional ZIP', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(140_000);
  const url = new URL('latex/?lang=en', baseURL).href;
  const port = process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192';
  let offline = false;
  let localRoute;
  let hostRoute;
  await page.context().routeWebSocket(new RegExp('ws://127[.]0[.]0[.]1:' + port + '/'), (route) => {
    if (offline) { void route.close({ code: 1001 }); return; }
    localRoute = route;
    hostRoute = route.connectToServer();
  });
  await page.goto(url);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'Private citation proof.tex', mimeType: 'text/plain', buffer: Buffer.from(texWithCite),
  });
  await expect(source(page)).toContainText('cite{encoder2019}');
  await roomButton(page).click();
  await share(page).getByLabel('Relay address').fill('ws://127.0.0.1:' + port);
  await button(share(page), 'Connect').click();
  await expect(share(page).getByRole('status')).toHaveText('Synced');
  const invite = await share(page).getByLabel('Invite link (grants edit access)').inputValue();
  await page.keyboard.press('Escape');

  const other = await browser.newContext();
  try {
    const peer = await other.newPage();
    await peer.goto(invite);
    await peer.getByLabel('Display name').fill('Independent coauthor');
    await button(peer, 'Join project').click();
    await expect(source(peer)).toContainText('cite{encoder2019}');

    await button(page, 'Compile').click();
    const link = page.locator('.latex-paper[data-page="1"] button.latex-pdf-link');
    await expect(link).toBeVisible({ timeout: 65_000 });
    await link.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Ask about this selection' }).click();
    const panel = page.getByRole('complementary', { name: 'Evidence review' });
    await button(panel, 'Read selection').click();
    await button(panel, 'Check cited passage').click();
    const passage = page.getByRole('dialog', { name: 'Check cited passage' });
    await passage.getByLabel('Choose source PDFs').setInputFiles(await citationSource());
    await passage.getByLabel('Exact passage to find').fill(sourcePassage);
    await button(passage, 'Search selected PDFs').click();
    await expect(passage.getByRole('blockquote').last()).toHaveText(sourcePassage);
    await button(passage, 'Include in evidence PDF').click();
    await button(panel, 'Close evidence review').click();
    const savedEvidence = button(page, 'Manuscript evidence · 1');
    await expect(savedEvidence).toBeEnabled();
    await expect(button(peer, 'Manuscript evidence · 1')).toHaveCount(0);

    await (await localVersionsAction(page)).click();
    const versions = page.getByRole('dialog', { name: 'Local versions' });
    await versions.getByLabel('Version name').fill('Reviewed draft');
    await button(versions, 'Save current version').click();
    const named = versions.getByRole('group', { name: 'Reviewed draft', exact: true });
    await expect(named.getByText('Evidence saved with this version · 1')).toBeVisible();
    const ordinary = await readVersionDownload(page, named, 'Download project ZIP');
    const carried = await readVersionDownload(page, named, 'Download ZIP with evidence');
    expect(ordinary.manuscriptEvidence).toBeUndefined();
    expect(carried.files).toEqual(ordinary.files);
    expect(carried.manuscriptEvidence.records[0].evidence.source.quote).toBe(sourcePassage);
    await page.keyboard.press('Escape');

    offline = true;
    await hostRoute.close({ code: 1001 }).catch(() => {});
    await localRoute.close({ code: 1001 }).catch(() => {});
    await expectRoomNotice(page, 'offline');
    await append(peer, 'New edit while the reviewer was offline.');
    offline = false;
    await expect(source(page)).toContainText('New edit while the reviewer was offline.', { timeout: 20_000 });
    await page.setViewportSize({ width: 320, height: 640 });
    const versionsAction = await localVersionsAction(page);
    await expect(versionsAction).toHaveText('Local versions');
    await expect(versionsAction).toBeInViewport();
    await (await localVersionsAction(page)).click();
    await versions.getByRole('button', { name: /^Recovery points/u }).click();
    const previous = versions.getByRole('group', { name: 'Local draft before room update', exact: true }).first();
    await expect(previous.getByText('Evidence saved with this version · 1')).toBeVisible();
    const preUpdate = await readVersionDownload(page, previous, 'Download ZIP with evidence');
    expect(preUpdate.files[preUpdate.main]).not.toContain('New edit while the reviewer was offline.');
    expect(preUpdate.manuscriptEvidence.records[0].evidence.source.quote).toBe(sourcePassage);
    await expect(button(previous, 'Compare & restore')).toBeInViewport();
    await expect(button(previous, 'Download project ZIP')).toHaveText('Project ZIP');
    await expect(button(previous, 'Download ZIP with evidence')).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('version-evidence-at-320px.png') });
    await button(previous, 'Open a copy').click();
    await expect(source(page)).toContainText('cite{encoder2019}');
    await expect(source(page)).not.toContainText('New edit while the reviewer was offline.');
    await expect(source(peer)).toContainText('New edit while the reviewer was offline.');
    await page.setViewportSize({ width: 1440, height: 900 });
    await button(page, 'Compile').click();
    await expect(savedEvidence).toBeEnabled({ timeout: 65_000 });
    await savedEvidence.click();
    const archive = page.getByRole('dialog', { name: 'Export manuscript versions' });
    await expect(archive.getByRole('checkbox').first()).toBeChecked();
    await expect(archive.getByRole('blockquote').first()).toHaveText('[1]');
  } finally { await other.close(); }
});

test('edits and reopens a received manuscript with its carried citation on its first offline import', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(160_000);
  const url = new URL('latex/?lang=en', baseURL).href;
  const manuscript = { name: 'Cited manuscript.tex', mimeType: 'text/plain', buffer: Buffer.from(texWithCite) };
  async function openSource(tab, name = manuscript.name) {
    await tab.goto(url);
    await tab.getByLabel('Choose LaTeX project').setInputFiles({ ...manuscript, name });
    await expect(source(tab)).toContainText('cite{encoder2019}');
  }
  await openSource(page);
  await button(page, 'Compile').click();
  const native = page.locator('.latex-paper[data-page="1"] button.latex-pdf-link');
  await expect(native).toBeVisible({ timeout: 65_000 });
  await native.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Ask about this selection' }).click();
  const panel = page.getByRole('complementary', { name: 'Evidence review' });
  await button(panel, 'Read selection').click();
  await button(panel, 'Check cited passage').click();
  const check = page.getByRole('dialog', { name: 'Check cited passage' });
  await check.getByLabel('Choose source PDFs').setInputFiles(await citationSource());
  await check.getByLabel('Exact passage to find').fill(sourcePassage);
  await button(check, 'Search selected PDFs').click();
  await expect(check.getByRole('blockquote').last()).toHaveText(sourcePassage);
  await button(check, 'Include in evidence PDF').click();
  await button(panel, 'Close evidence review').click();
  await roomButton(page).click();
  await button(share(page), 'Export manuscript with evidence').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button(page.getByRole('dialog', { name: 'Export manuscript versions' }), 'Download review ZIP with evidence').click(),
  ]);
  const zip = await readFile(await download.path());

  const context = await browser.newContext();
  try {
    const recipient = await context.newPage();
    await openSource(recipient, 'Prepare local runtime.tex');
    await warmOffline(recipient);
    await context.setOffline(true);
    await recipient.reload();
    await recipient.getByLabel('Choose LaTeX project').setInputFiles({
      name: 'Received manuscript.review.zip', mimeType: 'application/zip', buffer: zip,
    });
    await expect(recipient.getByRole('button', { name: 'Open project list' })).toContainText('Cited manuscript');
    await append(recipient, 'A note added in the received project while offline.');
    await button(recipient, 'Compile').click();
    await expect(recipient.locator('.latex-preview-footer [role=status]')).toContainText('Compiled');
    await button(recipient, 'Manuscript evidence · 1').click();
    const delivery = recipient.getByRole('dialog', { name: 'Export manuscript versions' });
    await expect(delivery.getByRole('blockquote').first()).toHaveText('[1]');
    await button(delivery, 'Locate and continue reviewing').click();
    const resumed = recipient.getByRole('complementary', { name: 'Evidence review' });
    await expect(resumed.getByRole('blockquote').first()).toHaveText('[1]');
    await button(resumed, 'Read selection').click();
    await expect(resumed.getByRole('region', { name: 'TeX citation command' }).locator('code')).toHaveText('\\cite{encoder2019}');
    await recipient.screenshot({ path: testInfo.outputPath('reopened-received-evidence-offline.png') });
    await button(resumed, 'Close evidence review').click();
    await roomButton(recipient).click();
    await expect(button(share(recipient), 'Connect')).toBeVisible();
    await expect(share(recipient).getByLabel('Relay address')).toHaveValue('');
  } finally { await context.close(); }
});

test('reviews a text insertion left by an offline line removal and keeps the adjacent room edit', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(130_000);
  const url = new URL('latex/?lang=en', baseURL).href;
  const port = process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192';
  const endpoint = process.env.STRATA_LATEX_TEST_ROOM_URL || 'ws://127.0.0.1:' + port;
  const original = '\\documentclass{article}\n\\begin{document}\nTotal 1200 units.\nReference 205 units.\n\\end{document}\n';
  const sourceLine = (tab, word) => tab.locator('.cm-line').filter({ hasText: word });
  async function expectAmount(tab, prefix, amount) {
    await expect.poll(() => sourceLine(tab, prefix).evaluate((line) => {
      const approvedText = line.cloneNode(true);
      approvedText.querySelectorAll('.cm-ySelectionInfo, .cm-ySelectionCaret, .yRemoteSelectionHead').forEach((mark) => mark.remove());
      return approvedText.textContent.replace(/\u2060/gu, '');
    }), { timeout: 20_000 }).toBe(prefix + amount + ' units.');
  }
  async function replaceAmount(tab, prefix, before, after) {
    const line = sourceLine(tab, prefix);
    await line.click();
    await tab.keyboard.press('Home');
    for (let column = 0; column < prefix.length; column++) await tab.keyboard.press('ArrowRight');
    for (let digit = 0; digit < before.length; digit++) await tab.keyboard.press('Shift+ArrowRight');
    await tab.keyboard.insertText(after);
    await expectAmount(tab, prefix, after);
  }
  async function expectRoomToolbar(tab, label) {
    const launcher = button(tab, 'Share · ' + label);
    await expect(launcher).toHaveText(label);
    const projectTitle = button(tab, 'Open project list');
    await expect(projectTitle).toHaveAccessibleDescription(/Reconnection ledger/);
    const toolbar = await launcher.evaluate((target) => {
      const box = target.getBoundingClientRect();
      const bar = target.closest('.latex-topbar');
      const title = bar.querySelector('.latex-project-title span');
      const compile = bar.querySelector('.latex-run-action button').getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(target.querySelector('span'));
      const label = text.getBoundingClientRect();
      return {
        statusFits: label.left >= box.left && label.right <= box.right && bar.scrollWidth <= bar.clientWidth,
        touchFits: box.width >= 44 && box.height >= 44
          && target.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
        titleFits: title.clientWidth >= 40 && (window.innerWidth > 320 || title.scrollWidth <= title.clientWidth),
        compileFits: compile.left >= 0 && compile.right <= window.innerWidth,
      };
    });
    expect(toolbar, `Room controls at ${tab.viewportSize().width}px`).toEqual({ statusFits: true, touchFits: true, titleFits: true, compileFits: true });
  }
  async function compareUpdate(tab) {
    await roomButton(tab).tap();
    const overlap = share(tab).getByRole('complementary', { name: 'Room update to review' });
    await expect(overlap).toContainText('Reconnection ledger.tex');
    await button(overlap, 'Compare update').click();
    return tab.getByRole('dialog', { name: 'Local versions' });
  }
  async function reviewChange(versions, change) {
    const field = versions.getByRole('checkbox', { name: 'Select text change ' + change, exact: true });
    await field.scrollIntoViewIfNeeded();
    expect(await field.evaluate((control) => {
      const label = control.closest('label');
      const box = label.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return box.height >= 44 && label.contains(hit);
    })).toBe(true);
    await field.tap();
    await expect(field).toBeChecked();
    await button(versions, 'Review restoration (1)').tap();
    await expect(versions.getByRole('heading', { name: 'Confirm restoration in this project' })).toBeFocused();
  }

  await page.goto(url);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'Reconnection ledger.tex', mimeType: 'text/plain', buffer: Buffer.from(original),
  });
  await expect(sourceLine(page, 'Total 1200 units.')).toBeVisible();
  await roomButton(page).click();
  await share(page).getByLabel('Relay address').fill(endpoint);
  await button(share(page), 'Connect').click();
  await expect(share(page).getByRole('status')).toHaveText('Synced');
  const invite = await share(page).getByLabel('Invite link (grants edit access)').inputValue();
  await page.keyboard.press('Escape');

  const context = await browser.newContext({ viewport: { width: 1000, height: 720 }, hasTouch: true,
    ignoreHTTPSErrors: Boolean(process.env.STRATA_LATEX_TEST_ROOM_URL) });
  let offline = false;
  let sockets;
  await context.routeWebSocket((address) => address.href.startsWith(endpoint + '/'), (route) => {
    if (offline) { void route.close({ code: 1001 }); return; }
    sockets = [route, route.connectToServer()];
  });
  try {
    let guest = await context.newPage();
    await guest.goto(invite);
    await guest.getByLabel('Display name').fill('Offline author');
    await button(guest, 'Join project').click();
    await expect(sourceLine(guest, 'Total 1200 units.')).toBeVisible();
    await warmOffline(guest);
    await roomButton(guest).click();
    await expect(share(guest).getByRole('status')).toHaveText('Synced');
    await guest.keyboard.press('Escape');
    offline = true;
    await context.setOffline(true);
    for (const socket of sockets) await socket.close({ code: 1001 }).catch(() => {});
    await expectRoomNotice(guest, 'offline');
    await guest.setViewportSize({ width: 320, height: 640 });
    await expectRoomToolbar(guest, 'Local draft');
    await guest.screenshot({ path: testInfo.outputPath('offline-room-toolbar-320.png') });
    await guest.setViewportSize({ width: 1000, height: 720 });
    await sourceLine(guest, 'Total 1200 units.').click();
    await guest.keyboard.press('Home');
    await guest.keyboard.press('Shift+End');
    await guest.keyboard.press('Shift+ArrowRight');
    await guest.keyboard.press('Backspace');
    await expect(sourceLine(guest, 'Total')).toHaveCount(0);
    await expect(sourceLine(guest, 'Reference 205 units.')).toBeVisible();
    await guest.close();

    await replaceAmount(page, 'Total ', '1200', '1300');
    await replaceAmount(page, 'Reference ', '205', '210');
    guest = await context.newPage();
    await guest.goto(url);
    await expect(sourceLine(guest, 'Total')).toHaveCount(0);
    await expect(sourceLine(guest, 'Reference 205 units.')).toBeVisible();
    offline = false;
    await context.setOffline(false);
    await expectAmount(guest, '1300Reference ', '210');
    await expectRoomNotice(guest, 'overlap');
    await guest.reload();
    await expectRoomNotice(guest, 'overlap');

    for (const width of [521, 621, 681, 781, 900, 901, 1024, 320]) {
      await guest.setViewportSize({ width, height: 640 });
      await expectRoomToolbar(guest, 'Review update');
    }
    await guest.screenshot({ path: testInfo.outputPath('reconnected-room-toolbar-320.png') });
    const updateAction = button(guest, 'Share · Review update');
    await guest.locator('.latex-export-menu > summary').focus();
    for (let step = 0; step < 9; step++) {
      if (await updateAction.evaluate(element => element === document.activeElement)) break;
      await guest.keyboard.press('Tab');
    }
    await expect(updateAction).toBeFocused();
    await guest.keyboard.press('Enter');
    await expect(button(share(guest), 'Close dialog')).toBeFocused();
    await guest.keyboard.press('Tab');
    await expect(button(share(guest), 'View local versions')).toBeFocused();
    await guest.keyboard.press('Tab');
    await expect(button(share(guest), 'Compare update')).toBeFocused();
    await guest.keyboard.press('Enter');
    const keyboardComparison = guest.getByRole('dialog', { name: 'Local versions' });
    await expect(keyboardComparison.getByRole('heading', { name: 'Local draft before room update' })).toBeFocused();
    await guest.keyboard.press('Escape');
    await expect(keyboardComparison).toHaveCount(0);
    await expect(updateAction).toBeFocused();
    let versions = await compareUpdate(guest);
    await reviewChange(versions, '10');
    await button(versions, 'Confirm restore').tap();
    await expect(versions).toHaveCount(0);
    await expectAmount(page, '1300Reference ', '205');
    await expectRoomNotice(guest, 'overlap');

    await replaceAmount(page, '1300Reference ', '205', '225');
    versions = await compareUpdate(guest);
    await expect(versions.locator('.diff-added')).toContainText('1300Reference 225 units.');
    await reviewChange(versions, '1300');
    await expect(versions.getByRole('list', { name: 'Changes to restore' })).toContainText('1300');
    await guest.screenshot({ path: testInfo.outputPath('deletion-fragment-320.png') });
    await replaceAmount(page, '1300Reference ', '225', '230');
    await expectAmount(guest, '1300Reference ', '230');
    await button(versions, 'Confirm restore').tap();
    await expect(versions.getByRole('alert')).toContainText('The current project changed');
    await expectAmount(page, '1300Reference ', '230');
    await expectRoomNotice(guest, 'overlap');
    await button(versions, 'Refresh comparison').tap();
    await expect(versions.locator('.diff-added')).toContainText('1300Reference 230 units.');
    await reviewChange(versions, '1300');
    await button(versions, 'Confirm restore').tap();
    await expect(versions).toHaveCount(0);
    await expectAmount(page, 'Reference ', '230');
    await expect(sourceLine(guest, '1300Reference')).toHaveCount(0);
    await expectRoomNotice(guest, 'clear');

    await button(guest, 'Compile').tap();
    const preview = button(guest.getByRole('navigation', { name: 'Workbench panels' }), 'Preview');
    if (await preview.getAttribute('aria-pressed') !== 'true') await preview.tap();
    await expect(guest.locator('.latex-paper .textLayer')).toContainText('Reference 230 units.', { timeout: 65_000 });
    await expect(guest.locator('.latex-paper .textLayer')).not.toContainText('1300');
    const [pdf] = await Promise.all([guest.waitForEvent('download'),
      button(guest.locator('.latex-preview-actions'), 'Download PDF').tap()]);
    await pdf.saveAs(testInfo.outputPath('resolved-room.pdf'));
    await guest.locator('.latex-export-menu > summary').tap();
    const [zip] = await Promise.all([guest.waitForEvent('download'), button(guest, 'Download source ZIP').tap()]);
    await zip.saveAs(testInfo.outputPath('resolved-room.zip'));
    const documents = await openProjectArchive(new File([await readFile(await zip.path())], zip.suggestedFilename()));
    expect(documents.files[documents.main]).toBe(original.replace('Total 1200 units.\n', '').replace('205', '230'));
  } finally { await context.close(); }
});

test('offers a comparison when two offline and online edits change the same manuscript line', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(130_000);
  const url = new URL('latex/?lang=en', baseURL).href;
  const port = process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192';
  const fixture = '\\documentclass{article}\n\\begin{document}\nTotal 1200 units.\n\\end{document}\n';
  await page.goto(url);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'Concurrent edits.tex', mimeType: 'text/plain', buffer: Buffer.from(fixture),
  });
  const totalLine = (tab) => tab.locator('.cm-line').filter({ hasText: 'Total ' });
  const total = (tab) => totalLine(tab).evaluate((line) => {
    const text = line.cloneNode(true);
    for (const caret of text.querySelectorAll('.cm-ySelectionInfo, .cm-ySelectionCaret, .yRemoteSelectionHead')) caret.remove();
    return text.textContent.replace(/\u2060/gu, '');
  });
  async function setTotal(tab, value) {
    await totalLine(tab).click();
    await tab.keyboard.press('Home');
    for (let column = 0; column < 6; ++column) await tab.keyboard.press('ArrowRight');
    for (let digit = 0; digit < 4; ++digit) await tab.keyboard.press('Shift+ArrowRight');
    await tab.keyboard.insertText(value);
    await expect.poll(() => total(tab)).toBe('Total ' + value + ' units.');
  }
  await expect(totalLine(page)).toContainText('Total 1200 units.');
  await roomButton(page).click();
  await share(page).getByLabel('Relay address').fill('ws://127.0.0.1:' + port);
  await button(share(page), 'Connect').click();
  await expect(share(page).getByRole('status')).toHaveText('Synced');
  const invite = await share(page).getByLabel('Invite link (grants edit access)').inputValue();
  await page.keyboard.press('Escape');

  const context = await browser.newContext();
  let offline = false;
  let sockets;
  await context.routeWebSocket(new RegExp('ws://127[.]0[.]0[.]1:' + port + '/'), (route) => {
    if (offline) { void route.close({ code: 1001 }); return; }
    sockets = [route, route.connectToServer()];
  });
  try {
    let guest = await context.newPage();
    await guest.goto(invite);
    await guest.getByLabel('Display name').fill('Offline contributor');
    await button(guest, 'Join project').click();
    await expect(totalLine(guest)).toContainText('Total 1200 units.');
    await warmOffline(guest);
    await roomButton(guest).click();
    await expect(share(guest).getByRole('status')).toHaveText('Synced');
    await guest.keyboard.press('Escape');
    offline = true;
    await context.setOffline(true);
    for (const socket of sockets) await socket.close({ code: 1001 }).catch(() => {});
    await expectRoomNotice(guest, 'offline');
    await setTotal(guest, '1190');
    await guest.close();
    await setTotal(page, '1300');

    guest = await context.newPage();
    await guest.goto(url);
    await expect.poll(() => total(guest)).toBe('Total 1190 units.');
    offline = false;
    await context.setOffline(false);
    await expectRoomNotice(guest, 'overlap');
    await guest.reload();
    await expectRoomNotice(guest, 'overlap');
    await roomButton(guest).click();
    const reminder = share(guest).getByRole('complementary', { name: 'Room update to review' });
    await expect(reminder).toContainText('Concurrent edits.tex');
    await guest.screenshot({ path: testInfo.outputPath('overlapping-room-update.png') });
    await button(reminder, 'Compare update').click();
    const versions = guest.getByRole('dialog', { name: 'Local versions' });
    await expect(versions.locator('.diff-removed').filter({ hasText: 'Total 1190 units.' })).toHaveCount(1);
    await expect(versions.locator('.diff-added').filter({ hasText: /Total (?:11901300|13001190) units[.]/u })).toHaveCount(1);
    await versions.locator('.latex-version-hunk').getByRole('checkbox', { name: /^Select this change/u }).check();
    await versions.getByRole('button', { name: /^Review restoration/u }).click();
    await button(versions, 'Confirm restore').click();
    await expect.poll(() => total(page)).toBe('Total 1190 units.');
    await expect.poll(() => total(guest)).toBe('Total 1190 units.');
    await expectRoomNotice(guest, 'clear');
  } finally { await context.close(); }
});
