import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountProjectMemberId, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

const accountBase = '/api/latex';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

test('opens the exact saved secondary comment source for a Viewer and refuses later revoked access', async ({ page, baseURL }, evidence) => {
  test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1' || process.env.STRATA_PUBLIC_RELEASE === '1',
    'Requires an account-preview workbench.');
  const directory = await mkdtemp(join(tmpdir(), 'fellowera-review-source-'));
  const databasePath = join(directory, 'account.sqlite');
  const site = 'https://workbench.saved-review.example.test';
  const api = 'https://account.saved-review.example.test';
  const resource = api + '/mcp';
  const redirectUri = 'https://app.saved-review.example.test/callback';
  const app = { clientId: 'saved-review-witness', name: 'Saved source witness', redirectUris: [redirectUri] };
  const projectId = 'calibration-notes';
  const projectPath = accountBase + '/projects/' + projectId;
  const main = 'main.tex';
  const path = 'sections/results.tex';
  const quote = 'The sample 🧪 is stable.';
  const source = ['First observation.', quote, 'Second observation.', quote, ''].join('\r\n');
  const normalized = source.replaceAll('\r\n', '\n');
  const comment = 'Check the second observation in this file.';
  const localText = 'Keep this unrelated local manuscript.';
  const newerText = 'A new saved observation must stay hidden.';
  const accounts = openLatexAccountSessions(databasePath, Date.now);
  const store = openLatexCloudStore(databasePath, { mcpOAuthGrants: {
    resource, clientIds: [app.clientId], clientRedirects: [app],
  } });
  const doc = new Y.Doc();
  const server = createLatexAccountServer({ siteOrigin: site, apiOrigin: api, databasePath, enableMcp: true,
    enableMcpReadActivity: true, mcpOAuthClients: [app],
    identity: { authorizationUrl() { throw Error('Unexpected external sign-in'); }, exchangeCode() { throw Error('Unexpected external sign-in'); } } });
  const sdk = new Client({ name: app.name, version: '1.0.0' });
  const blocked = Promise.withResolvers();
  const release = Promise.withResolvers();
  const reads = [];
  const mutations = [];
  const rooms = [];
  let holdNextSnapshot = false;
  let startedMcp = false;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const endpoint = 'http://127.0.0.1:' + server.address().port;
    async function enroll(role) {
      const email = role + '@saved-review.example.test';
      const login = accounts.createLogin('en');
      expect(accounts.claimLogin(login.token, login.state)).toBeTruthy();
      const token = accounts.completeLogin(login.token, {
        issuer: 'https://accounts.google.com', subject: role, verifiedEmail: email, displayName: role === 'owner' ? 'Paper owner' : 'Paper viewer',
      });
      const headers = { Cookie: '__Host-strata-latex-session=' + token, Origin: site };
      const session = await fetch(endpoint + accountBase + '/auth/session?include=checkpoint-owner', { headers });
      expect(session.status).toBe(200);
      const { checkpointOwner } = await session.json();
      return { email, token, accountId: accounts.principal(token).accountId, headers: {
        ...headers, 'X-Strata-Checkpoint-Owner': checkpointOwner,
      } };
    }
    const owner = await enroll('owner');
    const viewer = await enroll('viewer');
    const write = (actor, address, operationId, body) => fetch(endpoint + address, { method: 'POST',
      headers: { ...actor.headers, 'Content-Type': 'application/json', 'Idempotency-Key': operationId },
      body: JSON.stringify(body) });
    putProject(doc, { title: 'Calibration notes', main, engine: 'pdflatex', files: {
      [main]: '\\documentclass{article}\n\\begin{document}\n' + quote + '\n\\end{document}\n', [path]: source,
    } });
    const initial = Buffer.from(Y.encodeStateAsUpdate(doc));
    store.provisionProject({ projectId, ownerId: owner.accountId, title: 'Calibration notes', members: [], payload: initial });
    const offered = await write(owner, projectPath + '/invitations', 'invite-viewer', { role: 'viewer', email: viewer.email });
    expect(offered.status).toBe(201);
    const { invitation } = await offered.json();
    const accepted = await write(viewer, accountBase + '/invitations/accept', 'accept-viewer', { token: invitation.token });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ projectId, role: 'viewer' });
    const from = source.lastIndexOf(quote);
    const authored = await write(owner, projectPath + '/review', 'comment-on-second-occurrence', {
      type: 'thread', revision: 1, body: comment, anchor: { path, from, to: from + quote.length, quote },
    });
    expect(authored.status).toBe(201);
    const thread = await authored.json();

    const authorization = store.mcpOAuthGrants.authorization;
    const verifier = randomBytes(32).toString('base64url');
    const { requestId } = authorization.start({ clientId: app.clientId, redirectUri, resource, responseType: 'code',
      scope: 'review:read offline_access', codeChallenge: createHash('sha256').update(verifier).digest('base64url'), codeChallengeMethod: 'S256' });
    const { confirmation } = authorization.open(requestId, owner.token, { projectIds: [projectId] });
    const { code } = authorization.decide(requestId, owner.token, { confirmation, decision: 'approve', projectIds: [projectId] });
    const { access_token } = authorization.exchange({ clientId: app.clientId, redirectUri, resource, code, codeVerifier: verifier });
    await sdk.connect(new StreamableHTTPClientTransport(new URL(endpoint + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + access_token } },
    }));
    startedMcp = true;
    const read = await sdk.callTool({ name: 'read', arguments: { projectId, path, expectedRevision: 1, fromLine: 2 } });
    expect(read.isError).not.toBe(true);
    expect(read.structuredContent).toMatchObject({ path, revision: 1, fromLine: 2 });

    page.on('websocket', socket => {
      if (new URL(socket.url()).pathname.startsWith(accountBase + '/rooms/')) rooms.push('attempt');
    });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const cors = { 'Access-Control-Allow-Origin': new URL(baseURL).origin, 'Access-Control-Allow-Credentials': 'true' };
    await page.route('**/api/latex/**', async route => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...cors,
        'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': 'X-Strata-Checkpoint-Owner, X-Strata-Expected-Revision' } });
      const { pathname, search, searchParams } = new URL(request.url());
      if (request.method() !== 'GET') {
        mutations.push([request.method(), pathname]);
        return route.abort();
      }
      const headers = { Origin: site, Cookie: viewer.headers.Cookie };
      for (const name of ['accept', 'x-strata-checkpoint-owner', 'x-strata-expected-revision']) {
        const value = request.headers()[name];
        if (value) headers[name] = value;
      }
      const response = await fetch(endpoint + pathname + search, { headers });
      const body = Buffer.from(await response.arrayBuffer());
      if (pathname === projectPath + '/snapshot') {
        reads.push({ kind: 'snapshot', expected: headers['x-strata-expected-revision'], status: response.status,
          revision: response.headers.get('x-strata-project-revision'), ...(response.ok && { sha256: digest(body) }) });
        if (holdNextSnapshot && response.status === 200) {
          holdNextSnapshot = false;
          blocked.resolve();
          await release.promise;
        }
      }
      if (pathname === accountBase + '/auth/session' && searchParams.get('project') === projectId) {
        reads.push({ kind: 'scope', status: response.status, signedIn: response.ok && JSON.parse(body).signedIn });
      }
      const responseHeaders = { ...cors, 'Access-Control-Expose-Headers': 'X-Strata-Project-Revision' };
      for (const name of ['content-type', 'x-strata-project-revision']) {
        if (response.headers.has(name)) responseHeaders[name] = response.headers.get(name);
      }
      return route.fulfill({ status: response.status, headers: responseHeaders, body });
    });

    await page.goto('latex/?lang=en');
    await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({ name: 'Local control.tex',
      mimeType: 'text/plain', buffer: Buffer.from('\\documentclass{article}\n\\begin{document}\n' + localText + '\n\\end{document}\n') });
    const editor = page.locator('.cm-content');
    const localId = () => page.evaluate(() => localStorage.getItem('strata.latex.last.v1'));
    await expect(editor).toContainText(localText);
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    const originalId = await localId();
    expect(originalId).toBeTruthy();
    await button(page, 'Open project list').click();
    await button(page.getByRole('dialog', { name: 'LaTeX projects', exact: true }), 'Online projects').click();
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    const review = page.getByRole('dialog', { name: 'View cloud review', exact: true });
    const row = review.locator('[data-review-thread="' + thread.id + '"]');
    const openSource = button(row, 'View saved source');
    await button(catalog, 'View cloud review').click();
    await expect(row.getByText(comment, { exact: true })).toBeVisible();
    await button(review, 'AI activity').click();
    const activity = review.getByRole('region', { name: 'AI activity' });
    await expect(activity.getByRole('listitem').getByText(app.name, { exact: true })).toBeVisible();
    await expect(activity.getByText(path, { exact: true })).toBeVisible();
    await expect(activity.getByRole('button', { name: /in source|source selection|view saved source/i })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    expect(reads.filter(entry => entry.kind === 'snapshot')).toEqual([]);
    await button(review, 'Cloud review').click();
    await expect(button(row, 'Open source selection')).toHaveCount(0);
    await openSource.press('Enter');
    const savedSource = review.getByRole('textbox', { name: path, exact: true });
    const second = normalized.lastIndexOf(quote);
    await expect(savedSource).toHaveValue(normalized);
    await expect(savedSource).toBeFocused();
    await expect(savedSource).not.toBeEditable();
    await expect.poll(() => savedSource.evaluate(element => [element.selectionStart, element.selectionEnd]))
      .toEqual([second, second + quote.length]);
    expect(reads.slice(-2)).toEqual([
      { kind: 'snapshot', expected: '1', status: 200, revision: '1', sha256: digest(initial) },
      { kind: 'scope', status: 200, signedIn: true },
    ]);

    await review.locator('.latex-saved-review-source > summary').click();
    await expect(review.locator('.latex-saved-review-source textarea')).toHaveCount(0);
    projectMaps(doc).files.get(path).insert(0, newerText + '\r\n');
    const later = Buffer.from(Y.encodeStateAsUpdate(doc));
    const saved = await fetch(endpoint + projectPath + '/snapshot', { method: 'PUT', body: later, headers: {
      ...owner.headers, 'Content-Type': 'application/vnd.strata.yjs-covered-update',
      'X-Strata-Expected-Revision': '1', 'Idempotency-Key': 'save-a-new-observation',
    } });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ snapshotRevision: 2 });
    await openSource.click();
    await expect(review.getByRole('alert')).toContainText('The saved version changed');
    await expect(savedSource).toHaveCount(0);
    expect(reads.at(-1)).toMatchObject({ kind: 'snapshot', expected: '1', status: 409 });

    await button(review, 'Close dialog').click();
    await button(catalog, 'Refresh projects').click();
    await button(catalog, 'View cloud review').click();
    await expect(row.getByText(comment, { exact: true })).toBeVisible();
    await page.evaluate(sentinel => {
      document.documentElement.dataset.savedReviewExposed = 'false';
      const observe = () => {
        const sources = document.querySelectorAll('.latex-saved-review-source textarea');
        if (Array.from(sources).some(element => element.value.includes(sentinel))) document.documentElement.dataset.savedReviewExposed = 'true';
      };
      new MutationObserver(observe).observe(document.body, { childList: true, subtree: true, characterData: true });
    }, newerText);
    holdNextSnapshot = true;
    try {
      await openSource.click();
      await expect.poll(() => reads.at(-1)?.expected).toBe('2');
      await blocked.promise;
      expect(reads.at(-1)).toEqual({ kind: 'snapshot', expected: '2', status: 200, revision: '2', sha256: digest(later) });
      const sharing = await fetch(endpoint + projectPath + '/sharing', { headers: owner.headers });
      expect(sharing.status).toBe(200);
      const { members } = await sharing.json();
      const member = members.find(entry => entry.id === accountProjectMemberId(projectId, viewer.accountId));
      expect(member).toMatchObject({ role: 'viewer', removalId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u) });
      const revoked = await fetch(endpoint + projectPath + '/sharing/members/' + member.removalId, {
        method: 'DELETE', headers: owner.headers,
      });
      expect(revoked.status).toBe(204);
    } finally { release.resolve(); }
    await expect(review.getByRole('alert')).toContainText('The account session changed');
    expect(reads.at(-1)).toEqual({ kind: 'scope', status: 200, signedIn: false });
    await expect(row).toHaveCount(0);
    await expect(savedSource).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-saved-review-exposed', 'false');
    await button(review, 'Close dialog').click();
    await button(catalog, 'Close dialog').click();
    await button(page.getByRole('dialog', { name: 'LaTeX projects', exact: true }), 'Close dialog').click();
    await expect(editor).toBeEditable();
    await expect(editor).toContainText(localText);
    expect(await localId()).toBe(originalId);
    expect(mutations).toEqual([]);
    expect(rooms).toEqual([]);
    expect(pageErrors).toEqual([]);
    await evidence.attach('saved-viewer-source-reads', { body: JSON.stringify(reads), contentType: 'application/json' });
  } finally {
    release.resolve();
    if (startedMcp) await sdk.close();
    if (server.listening) {
      server.closeRooms();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    doc.destroy();
    store.close();
    accounts.close();
    await rm(directory, { recursive: true, force: true });
  }
});
