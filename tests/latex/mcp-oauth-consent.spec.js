import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import forge from 'node-forge';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';

function loopbackTls() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.setSubject([{ name: 'commonName', value: 'Local consent fixture' }]);
  cert.setIssuer(cert.subject.attributes);
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 60 * 60_000);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(keys.privateKey) };
}

// Real navigations are essential here. A fetch or a single mocked callback misses
// Chromium applying the form's policy again on the client's second redirect.
for (const decision of ['approve', 'deny']) {
  const automatic = decision === 'approve';
  test('OAuth ' + decision + ' reaches the client’s second origin ' + (automatic ? 'automatically' : 'without JavaScript'), async ({ browser }) => {
    const directory = await mkdtemp(join(tmpdir(), 'fellowera-consent-'));
    const databasePath = join(directory, 'account.sqlite');
    const accounts = openLatexAccountSessions(databasePath, Date.now);
    const gateway = createHttpsServer(loopbackTls());
    const context = await browser.newContext({ ignoreHTTPSErrors: true, javaScriptEnabled: automatic });
    let server;
    try {
      gateway.listen(0, '127.0.0.1');
      await once(gateway, 'listening');
      const port = gateway.address().port;
      const api = 'https://127.0.0.1:' + port;
      const redirectUri = 'https://callback.localhost:' + port + '/callback?client=demo';
      const finished = 'https://app.localhost:' + port + '/finished';
      const clientId = 'demo-client';
      const state = randomBytes(24).toString('base64url');
      server = createLatexAccountServer({
        siteOrigin: 'https://workbench.localhost:' + port, apiOrigin: api, databasePath, enableMcp: true,
        mcpOAuthClients: [{ clientId, name: 'Demo app', redirectUris: [redirectUri] }],
        identity: { authorizationUrl() { throw Error('Unexpected sign-in'); }, exchangeCode() { throw Error('Unexpected sign-in'); } },
      });
      const callbacks = [];
      gateway.on('request', (request, response) => {
        const url = new URL(request.url, 'https://' + request.headers.host);
        if (url.origin === api) return server.emit('request', request, response);
        if (url.origin === new URL(redirectUri).origin && url.pathname === '/callback') {
          callbacks.push({ method: request.method, referrer: request.headers.referer, params: url.searchParams });
          return response.writeHead(302, { Location: finished }).end();
        }
        if (url.href === finished) return response.writeHead(200, { 'Content-Type': 'text/plain' }).end('Returned to app');
        response.writeHead(404).end();
      });
      const login = accounts.createLogin('en');
      expect(accounts.claimLogin(login.token, login.state)).toBeTruthy();
      const token = accounts.completeLogin(login.token, { issuer: 'https://identity.localhost', subject: 'consent-user' });
      await context.addCookies([{ name: '__Host-strata-latex-session', value: token, url: api, secure: true, httpOnly: true, sameSite: 'Lax' }]);
      const page = await context.newPage();
      if (automatic) await page.clock.install();
      const authorize = api + '/oauth/authorize';
      const offer = await page.goto(authorize + '?' + new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, resource: api + '/mcp', response_type: 'code', scope: 'review:read', state,
        code_challenge: createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url'), code_challenge_method: 'S256',
      }));
      expect(offer.status()).toBe(200);
      if (automatic) {
        // Exercise the watchdog without actually sending a decision.
        const form = page.locator('#mcp-project-consent');
        await page.setViewportSize({ width: 360, height: 720 });
        await form.locator('#comments-preset').click();
        await form.locator('[name=project_scope][value=selected]').check();
        await form.locator('button[value=approve]').click();
        await expect(form.locator('#selection-error')).toBeFocused();
        await expect(form.locator('#selection-error')).toContainText('No cloud projects');
        await expect(form).not.toHaveAttribute('aria-busy', 'true');
        await expect(form.locator('[name=allow_project_write]')).not.toBeChecked();
        await expect(form.locator('[name=allow_comments]')).toBeChecked();
        await expect(form.locator('button[value=deny]')).toBeEnabled();
        await page.locator('#oauth-language').selectOption('ja');
        await page.locator('form[method=get] button[type=submit]').click();
        await expect(form.locator('[name=project_scope][value=selected]')).toBeChecked();
        await expect(form.locator('[name=allow_project_write]')).not.toBeChecked();
        await form.locator('button[value=approve]').click();
        await expect(form.locator('#selection-error')).toContainText('選択できるクラウドプロジェクトがありません。');
        await form.locator('[name=project_scope][value=all]').check();
        await expect(form.locator('#selection-error')).toBeHidden();
        await form.dispatchEvent('submit');
        await expect(page.locator('#decision-pending')).toBeVisible();
        await page.clock.fastForward(15_100);
        await expect(form).not.toHaveAttribute('aria-busy', 'true');
        await expect(page.locator('#decision-stalled')).toBeVisible();
        await expect(form.locator('button[value=approve]')).toBeDisabled();
        expect(callbacks).toHaveLength(0);
        await page.reload();
      }
      await page.locator('#mcp-project-consent button[value="' + decision + '"]').click();
      if (!automatic) {
        await expect(page.locator('#oauth-continue')).toBeVisible();
        expect(callbacks).toHaveLength(0);
        await page.locator('#oauth-continue').click();
      }
      await expect(page).toHaveURL(finished, { timeout: 5000 });
      await expect(page.locator('body')).toHaveText('Returned to app');
      expect(callbacks).toHaveLength(1);
      const [{ method, referrer, params }] = callbacks;
      expect(method).toBe('GET');
      expect(referrer).toBeUndefined();
      expect(params.get('client')).toBe('demo');
      expect(params.get('state')).toBe(state);
      expect(params.get('iss')).toBe(api);
      expect(Boolean(params.get('code'))).toBe(automatic);
      expect(params.get('error')).toBe(automatic ? null : 'access_denied');
    } finally {
      await context.close();
      gateway.closeAllConnections();
      await new Promise(resolve => gateway.close(resolve));
      server?.closeRooms();
      if (server) await new Promise(resolve => server.close(resolve));
      accounts.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
}
