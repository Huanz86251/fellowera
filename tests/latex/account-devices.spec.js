import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';

const siteOrigin = 'https://paper.example.test';
const devicesPath = '/api/latex/auth/devices';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const draftId = page => page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
const source = page => page.locator('.latex-source .cm-content');
const saved = page => expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
const agents = {
  A: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132.0.0.0 Safari/537.36',
  B: 'Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0',
  C: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.2 Safari/605.1.15',
  D: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/132.0.0.0 Safari/537.36',
};

// Each isolated Chromium context uses one synthetic login with the real loopback service.
// Keep sending it after sign-out to check that the service itself rejects the device.
async function withDevices(browser, info, check) {
  const directory = info.outputPath('devices');
  await mkdir(directory, { recursive: true });
  const databasePath = directory + '/accounts.sqlite';
  const accounts = openLatexAccountSessions(databasePath, Date.now);
  const server = createLatexAccountServer({ siteOrigin, apiOrigin: 'https://account.example.test', databasePath,
    identity: { authorizationUrl() { throw Error('Unexpected external login.'); }, exchangeCode() { throw Error('Unexpected exchange.'); } } });
  const contexts = [];
  const writes = [];
  const errors = [];
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const host = 'http://127.0.0.1:' + server.address().port;
    const baseURL = info.project.use.baseURL;
    async function open(device) {
      const name = device === 'D' ? 'Casey' : 'Alex';
      const userAgent = agents[device];
      const login = accounts.createLogin();
      expect(accounts.claimLogin(login.token, login.state)).toBeTruthy();
      const session = accounts.completeLogin(login.token, { issuer: 'https://accounts.google.com', subject: name,
        displayName: name, verifiedEmail: name + '@example.test' }, { userAgent });
      const { checkpointOwner } = accounts.accountOnboarding(session);
      accounts.completeAccountOnboarding(session, checkpointOwner);
      const context = await browser.newContext({ baseURL, userAgent, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
      contexts.push(context);
      await context.route('**/*', async route => {
        const request = route.request();
        const { origin, pathname, search } = new URL(request.url());
        if (!pathname.startsWith('/api/latex/')) return origin === new URL(baseURL).origin ? route.continue() : route.abort();
        const headers = { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + session };
        for (const [key, value] of Object.entries(request.headers())) {
          if (key.startsWith('x-strata-') || ['user-agent', 'content-type', 'accept'].includes(key)) headers[key] = value;
        }
        const method = request.method();
        if (pathname.startsWith(devicesPath) && method !== 'GET') writes.push({ device, method, pathname });
        const response = await fetch(host + pathname + search, { headers, method, body: request.postDataBuffer() });
        return route.fulfill({ status: response.status, contentType: response.headers.get('content-type') ?? 'application/json',
          headers: { 'Access-Control-Allow-Origin': new URL(baseURL).origin, 'Access-Control-Allow-Credentials': 'true' },
          body: Buffer.from(await response.arrayBuffer()) });
      });
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      await page.goto('latex/?lang=en');
      const marker = 'Local notes from ' + device;
      await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
        name: device + '.tex', mimeType: 'text/plain', buffer: Buffer.from('% ' + marker + '\n'),
      });
      await expect(source(page)).toContainText(marker);
      await expect(button(page, 'Account: ' + name)).toBeVisible();
      await saved(page);
      const draft = await draftId(page);
      expect(draft).toBeTruthy();
      const dialog = page.getByRole('dialog', { name: 'Signed-in devices', exact: true });
      const rows = dialog.getByRole('region', { name: 'Signed-in devices' }).getByRole('listitem');
      async function readDevices(trigger, status = 200) {
        const response = page.waitForResponse(item => new URL(item.url()).pathname === devicesPath && item.request().method() === 'GET');
        await trigger.click();
        const result = await response;
        expect(result.status()).toBe(status);
        if (!result.ok()) return;
        const { devices } = await result.json();
        await expect(rows).toHaveCount(devices.length);
        return devices;
      }
      async function showDevices() {
        await button(page, 'Account: ' + name).click();
        await button(page.getByRole('dialog', { name: 'Account', exact: true }), 'Settings').click();
        return readDevices(button(page.getByRole('dialog', { name: 'Account settings' }), 'Signed-in devices'));
      }
      const refresh = status => readDevices(button(dialog, 'Refresh'), status);
      async function verifyEditor(signedIn) {
        const response = page.waitForResponse(item => {
          const url = new URL(item.url());
          return url.pathname === '/api/latex/auth/session' && url.searchParams.get('include') === 'account-profile';
        });
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        const profile = await response;
        expect((await profile.json()).signedIn).toBe(signedIn);
        await expect(button(page, signedIn ? 'Account: ' + name : 'Sign in')).toBeVisible();
        await expect(source(page)).toContainText(marker);
        expect(await draftId(page)).toBe(draft);
        await saved(page);
      }
      return { page, dialog, rows, showDevices, refresh, verifyEditor };
    }
    const devices = await Promise.all(Object.keys(agents).map(open));
    await check(...devices, writes);
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
    accounts.close();
  }
}

test('checks the profile once when the template gallery opens and rechecks after leaving the window', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    const original = window.fetch;
    const reads = window.profileReads = [];
    window.fetch = function (resource, options) {
      const url = new URL(resource.url ?? resource, location.href);
      if (url.pathname !== '/api/latex/auth/session' || url.searchParams.get('include') !== 'account-profile') {
        return original.call(this, resource, options);
      }
      // Keep the responses independent of abort so a late result can still reach the component.
      return new Promise(resolve => reads.push({
        signal: options.signal,
        finish: data => resolve(Response.json(data)),
      }));
    };
  });
  await page.goto(new URL('/latex/?lang=en', baseURL).href);
  const profile = page.locator('.latex-template-dialog .workspace-account-trigger');
  await expect(profile).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.profileReads.length)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.profileReads.map(read => read.signal.aborted))).toEqual([false]);
  expect(await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    return window.profileReads.map(read => read.signal.aborted);
  })).toEqual([true, false]);
  await page.evaluate(() => window.profileReads[1].finish({ signedIn: true, account: { displayName: 'Harriet' } }));
  await expect(profile).toHaveText('Harriet');
  await page.evaluate(() => window.profileReads[0].finish({ signedIn: true, account: { displayName: 'Alex' } }));
  await expect(profile).toHaveText('Harriet');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.profileReads[2].finish({ signedIn: false });
  });
  await expect(profile).toHaveText('Sign in');
});

test('signing out still updates a background tab when the sender cannot open a broadcast channel', async ({ page, context, baseURL }) => {
  let signedIn = true;
  let signOuts = 0;
  const headers = { 'Access-Control-Allow-Origin': new URL(baseURL).origin, 'Access-Control-Allow-Credentials': 'true' };
  await context.route('**/api/latex/auth/**', route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === 'GET' && pathname === '/api/latex/auth/session') {
      return route.fulfill({ headers, json: signedIn ? { signedIn, account: { displayName: 'Rowan' } } : { signedIn } });
    }
    if (request.method() === 'POST' && pathname === '/api/latex/auth/logout') {
      signedIn = false;
      signOuts++;
      return route.fulfill({ headers, status: 204 });
    }
    return route.abort();
  });
  const open = async tab => {
    await tab.goto('latex/?lang=en');
    await expect(button(tab, 'Account: Rowan')).toBeVisible();
  };
  await open(page);
  const sender = await context.newPage();
  await sender.addInitScript(() => {
    Object.defineProperty(window, 'BroadcastChannel', { value: class {
      constructor() { throw new DOMException('Unavailable in this context', 'SecurityError'); }
    } });
  });
  await open(sender);
  await button(sender, 'Account: Rowan').click();
  await button(sender, 'Sign out').click();
  await expect(button(sender, 'Sign in')).toBeVisible();
  await expect(button(page, 'Sign in')).toBeVisible();
  expect(signOuts).toBe(1);
});

for (const bulk of [false, true]) {
  test(bulk ? 'signs out all other devices while keeping this device and a separate account'
    : 'signs out one selected device while preserving two other sessions and a separate account', async ({ browser }, info) => {
    await withDevices(browser, info, async (a, b, c, d, writes) => {
      const target = (await b.showDevices()).find(device => device.current);
      expect(target.label).toBe('Firefox · Linux');
      const { page, dialog, rows } = a;
      await a.showDevices();
      await expect(rows).toHaveCount(3);
      const current = rows.filter({ hasText: 'This device' });
      await expect(current).toHaveCount(1);
      await expect(current).toContainText('Chrome · Windows');
      await expect(current).toContainText('Last active');
      await expect(current).toContainText('Signed in');
      await expect(button(current, 'Sign out')).toHaveCount(0);
      const selected = rows.filter({ hasText: 'Firefox' });
      await expect(selected).toContainText(target.label);
      const action = bulk ? 'Sign out other devices' : 'Sign out';
      const start = () => button(bulk ? dialog : selected, action).click();
      const confirmation = dialog.getByRole('group').filter({ has: button(page, 'Cancel') });
      await start();
      await expect(button(confirmation, 'Cancel')).toBeFocused();
      await button(confirmation, 'Cancel').click();
      await expect(confirmation).toHaveCount(0);
      await expect(button(bulk ? dialog : selected, action)).toBeFocused();
      expect(writes).toEqual([]);
      expect(await b.refresh()).toHaveLength(3);

      await start();
      await expect(button(confirmation, action)).toBeVisible();
      await page.screenshot({ path: info.outputPath('confirmation.png') });
      const method = bulk ? 'POST' : 'DELETE';
      const pathname = devicesPath + '/' + (bulk ? 'sign-out-others' : target.id);
      const response = page.waitForResponse(item => new URL(item.url()).pathname === pathname && item.request().method() === method);
      await button(confirmation, action).click();
      expect((await response).status()).toBe(204);
      await expect(rows).toHaveCount(bulk ? 1 : 2);
      await expect(current).toHaveCount(1);
      await expect(selected).toHaveCount(0);
      await expect(dialog.getByRole('status')).toHaveText(bulk ? 'Other devices signed out.' : 'Device signed out.');
      if (bulk) {
        await expect(dialog).toContainText('Only this device is signed in.');
        await expect(button(dialog, action)).toHaveCount(0);
      }
      await page.screenshot({ path: info.outputPath('remaining.png') });
      await button(dialog, 'Close dialog').click();

      await b.refresh(401);
      const signIn = b.page.getByRole('dialog', { name: 'Sign in', exact: true });
      await expect(signIn).toBeVisible();
      await b.page.screenshot({ path: info.outputPath('device-refresh-sign-in.png') });
      await button(signIn, 'Close dialog').click();
      await b.verifyEditor(false);
      await b.page.screenshot({ path: info.outputPath('signed-out-editor.png') });
      await source(b.page).press('Control+End');
      await b.page.keyboard.insertText('% Kept editing locally after sign-out');
      await expect(source(b.page)).toContainText('Kept editing locally after sign-out');
      await saved(b.page);
      await b.page.reload();
      await expect(source(b.page)).toContainText('Kept editing locally after sign-out');
      await b.verifyEditor(false);
      await c.verifyEditor(!bulk);
      await a.verifyEditor(true);
      expect(await d.showDevices()).toHaveLength(1);
      await expect(d.rows).toContainText('This device');
      await button(d.dialog, 'Close dialog').click();
      await d.verifyEditor(true);
      expect(writes).toEqual([{ device: 'A', method, pathname }]);
    });
  });
}
