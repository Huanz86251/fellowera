import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test } from '@playwright/test';
import forge from 'node-forge';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';
import { sourceToolbarAction } from './start-project.mjs';

test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1' || process.env.STRATA_PUBLIC_RELEASE === '1',
  'Requires the signed account-preview Workbench.');

const site = 'https://discussion-workbench.example.test';
const api = 'https://discussion-account.example.test';
const redirectUri = 'https://discussion-client.example.test/callback';
const resource = api + '/mcp';
const projectId = 'discussion-audience';
const title = 'Field protocol discussion';
const main = 'main.tex';
const quote = 'Check the field measurements.';
const source = ['\\documentclass{article}', '\\begin{document}', quote, '\\end{document}', ''].join('\n');
const reviewPath = '/api/latex/projects/' + projectId + '/review';
const roomPath = '/api/latex/rooms/' + projectId;
const body = 'Keep this human reply after the audience changes.';
const restoreDescription = 'Allow authorized AI connections to read this discussion, including earlier replies.';
const apps = [
  { clientId: 'discussion-first', name: 'Field reader A', role: 'owner', memberName: 'Discussion owner',
    reply: 'The sampling schedule agrees with the protocol.' },
  { clientId: 'discussion-second', name: 'Field reader B', role: 'editor', memberName: 'Discussion editor',
    reply: 'The measurement labels are consistent.' },
];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const editorSource = page => page.locator('.cm-content');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  if (!server?.listening) return;
  await new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

function loopbackTls() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.setSubject([{ name: 'commonName', value: 'Local discussion room fixture' }]);
  cert.setIssuer(cert.subject.attributes);
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 60 * 60_000);
  cert.setExtensions([{ name: 'basicConstraints', cA: true }, { name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }] }]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(keys.privateKey) };
}

async function approveSdk(endpoint, member, app, clients) {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(24).toString('base64url');
  const binding = { client_id: app.clientId, redirect_uri: redirectUri, resource };
  const url = endpoint + '/oauth/authorize';
  const start = await fetch(url + '?' + new URLSearchParams({
    ...binding, state, response_type: 'code', scope: 'review:read offline_access',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }), { redirect: 'manual' });
  expect(start.status).toBe(303);
  const offerUrl = new URL(start.headers.get('location'), endpoint);
  expect(offerUrl.origin).toBe(endpoint);
  const signed = { Cookie: member.headers.Cookie };
  const offer = await fetch(offerUrl, { headers: signed, redirect: 'manual' });
  expect(offer.status).toBe(200);
  const form = (await offer.text()).match(/<form id="mcp-project-consent"[\s\S]*?<\/form>/u)?.[0];
  expect(form?.includes('name="allow_review_replies"')).toBe(true);
  const fields = new URLSearchParams(Array.from(form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/gu),
    ([, name, value]) => [name, value]));
  fields.set('decision', 'approve');
  fields.set('project_scope', 'selected');
  fields.set('project_id', projectId);
  fields.set('allow_review_replies', '1');
  const approved = await fetch(url, { method: 'POST', redirect: 'manual', headers: { ...signed, Origin: api }, body: fields });
  expect(approved.status).toBe(303);
  const callback = new URL(approved.headers.get('location'));
  expect(callback.origin + callback.pathname).toBe(redirectUri);
  expect(callback.searchParams.get('iss')).toBe(api);
  expect(callback.searchParams.get('state') === state).toBe(true);
  const tokenReply = await fetch(endpoint + '/oauth/token', { method: 'POST', redirect: 'manual', body: new URLSearchParams({
    ...binding, grant_type: 'authorization_code', code: callback.searchParams.get('code'), code_verifier: verifier,
  }) });
  expect(tokenReply.status).toBe(200);
  const tokens = await tokenReply.json();
  expect(tokens.scope.split(' ').sort()).toEqual(['offline_access', 'review:read', 'review:reply']);
  const sdk = new Client({ name: app.name, version: '1.0.0' });
  clients.push(sdk);
  await sdk.connect(new StreamableHTTPClientTransport(new URL('/mcp', endpoint),
    { requestInit: { headers: { Authorization: 'Bearer ' + tokens.access_token } } }));
  return sdk;
}

test('rebinds an Editor’s unsent reply after the Owner withdraws AI access in a signed room',
  async ({ browser, baseURL }, testInfo) => {
    const workbenchUrl = new URL(baseURL);
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(workbenchUrl.hostname);
    const directory = await mkdtemp(join(tmpdir(), 'fellowera-discussion-audience-'));
    const databasePath = join(directory, 'accounts.sqlite');
    const contexts = [];
    const clients = [];
    const sockets = [];
    let accounts, store, server, gateway;
    try {
      accounts = openLatexAccountSessions(databasePath, Date.now);
      store = openLatexCloudStore(databasePath);
      server = createLatexAccountServer({
        siteOrigin: site, apiOrigin: api, databasePath, enableMcp: true,
        mcpOAuthClients: apps.map(({ clientId, name }) => ({ clientId, name, redirectUris: [redirectUri] })),
        identity: { authorizationUrl() { throw new Error('Unexpected sign-in'); }, exchangeCode() { throw new Error('Unexpected sign-in'); } },
      });
      const tls = loopbackTls();
      gateway = createHttpsServer(tls, (_request, response) => response.writeHead(404).end());
      gateway.on('upgrade', (request, socket, head) => server.emit('upgrade', request, socket, head));
      const endpoint = 'http://127.0.0.1:' + await listen(server);
      const room = 'wss://127.0.0.1:' + await listen(gateway) + roomPath;
      const { origin } = workbenchUrl;

      async function enroll({ role, memberName }) {
        const login = accounts.createLogin('en');
        expect(accounts.claimLogin(login.token, login.state)).toBeTruthy();
        const token = accounts.completeLogin(login.token, {
          issuer: 'https://accounts.google.com', subject: 'discussion-' + role,
          displayName: memberName,
        });
        const headers = { Origin: site, Cookie: '__Host-strata-latex-session=' + token };
        const session = await fetch(endpoint + '/api/latex/auth/session?include=checkpoint-owner', { headers });
        expect(session.status).toBe(200);
        return { headers, principal: accounts.principal(token), checkpoint: (await session.json()).checkpointOwner };
      }

      const owner = await enroll(apps[0]);
      const editor = await enroll(apps[1]);
      const manuscript = new Y.Doc();
      try {
        putProject(manuscript, { title, main, engine: 'pdflatex', files: { [main]: source } });
        store.provisionProject({ projectId, ownerId: owner.principal.accountId, title,
          members: [{ accountId: editor.principal.accountId, role: 'editor' }], payload: Y.encodeStateAsUpdate(manuscript) });
      } finally { manuscript.destroy(); }
      const initial = store.readHead(owner.principal, { projectId });
      expect(initial.revision).toBe(1);
      async function ownerPost(path, action, operationId) {
        const response = await fetch(endpoint + path, { method: 'POST', headers: {
          ...owner.headers, 'Content-Type': 'application/json', 'X-Strata-Checkpoint-Owner': owner.checkpoint,
          'Idempotency-Key': operationId,
        }, body: JSON.stringify(action) });
        expect(response.status).toBe(201);
        return response.json();
      }
      const from = source.indexOf(quote);
      const thread = await ownerPost(reviewPath, {
        type: 'thread', revision: initial.revision, body: 'Discuss the saved field protocol.', aiAccess: true,
        anchor: { path: main, from, to: from + quote.length, quote },
      }, 'discussion-thread');
      const { task } = await ownerPost('/api/latex/projects/' + projectId + '/ai-tasks', {
        type: 'create', revision: initial.revision, threadIds: [thread.id], instructions: 'Check the field protocol.',
      }, 'discussion-task');
      for (const [index, member] of [owner, editor].entries()) {
        const app = apps[index];
        const sdk = await approveSdk(endpoint, member, app, clients);
        const result = await sdk.callTool({ name: 'post_review_reply', arguments: {
          projectId, expectedRevision: initial.revision, taskId: task.id, threadId: thread.id,
          operationId: app.clientId + '-reply', body: app.reply,
        } });
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent.event).toMatchObject({
          threadId: thread.id, body: app.reply,
          actor: { role: app.role, displayName: app.memberName, kind: 'ai', mcpClient: { kind: 'oauth', name: app.name } },
        });
      }

      async function openWorkbench(member) {
        const context = await browser.newContext({ locale: 'en', serviceWorkers: 'block' });
        contexts.push(context);
        await context.route(/^https?:\/\//u, route =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const page = await context.newPage();
        const notices = [];
        const reviewWrites = [];
        await page.route('**/api/latex/**', async route => {
          const request = route.request();
          const url = new URL(request.url());
          const headers = { ...member.headers };
          for (const name of ['accept', 'content-type', 'x-strata-checkpoint-owner', 'idempotency-key']) {
            const value = request.headers()[name];
            if (value) headers[name] = value;
          }
          const response = await fetch(endpoint + url.pathname + url.search, {
            headers, method: request.method(), body: request.postDataBuffer() ?? undefined,
            signal: AbortSignal.timeout(8_000),
          });
          if (url.pathname === reviewPath && request.method() === 'POST') {
            reviewWrites.push({ status: response.status, action: request.postDataJSON(), reply: await response.clone().json() });
          }
          const responseHeaders = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' };
          for (const name of ['content-type', 'x-strata-project-revision']) {
            const value = response.headers.get(name);
            if (value) responseHeaders[name] = value;
          }
          await route.fulfill({ status: response.status, headers: responseHeaders, body: Buffer.from(await response.arrayBuffer()) });
        });
        await page.routeWebSocket('**' + roomPath, async browserSocket => {
          const upstream = new WebSocket(room, { ca: tls.cert, headers: member.headers });
          sockets.push(upstream);
          browserSocket.onClose(() => upstream.terminate());
          upstream.on('message', (data, binary) => {
            const message = binary ? data : data.toString();
            if (!binary) {
              const notice = JSON.parse(message);
              if (notice.type === 'review-updated') notices.push(notice);
            }
            browserSocket.send(message);
          });
          upstream.on('error', () => {});
          upstream.on('close', () => { void browserSocket.close({ code: 1012 }); });
          browserSocket.onMessage(message => { if (upstream.readyState === WebSocket.OPEN) upstream.send(message); });
          try { await once(upstream, 'open', { signal: AbortSignal.timeout(5_000) }); }
          catch { await browserSocket.close({ code: 1013 }); upstream.terminate(); }
        });
        await page.goto(new URL('latex/?view=account&lang=en', baseURL).href);
        await button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'Open online').click();
        await expect(page.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
        await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
        const guide = page.locator('[data-latex-editor-tour]');
        await expect(guide).toHaveCount(0);
        await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
        await expect(guide).toHaveCount(0);
        const review = page.getByRole('dialog', { name: 'Review comments' });
        await button(review, 'Cloud review').click();
        const article = review.locator('[data-review-thread="' + thread.id + '"]');
        const log = article.locator('.latex-cloud-discussion-details');
        const summary = article.getByRole('region', { name: 'Discussion summary' });
        await expect(log).toHaveJSProperty('open', false);
        for (const app of apps) await expect(summary.getByText(app.reply, { exact: true })).toBeVisible();
        await log.locator(':scope > summary').press('Enter');
        await expect(log).toHaveJSProperty('open', true);
        for (const app of apps) {
          const reply = article.locator('.latex-cloud-reply').filter({ has: page.getByText(app.reply, { exact: true }) });
          await expect(reply).toBeVisible();
          const attribution = reply.locator('.latex-ai-review-identity');
          await expect(attribution.getByText(app.memberName, { exact: true })).toBeVisible();
          await expect(attribution.getByText(app.name, { exact: true })).toBeVisible();
        }
        return { page, review, article, notices, reviewWrites };
      }

      const ownerView = await openWorkbench(owner);
      const editorView = await openWorkbench(editor);
      await expect(editorView.article.getByRole('group', { name: 'AI access' })).toHaveCount(0);
      const composer = editorView.review.locator('form.latex-cloud-compose');
      await expect(button(composer.getByRole('group', { name: 'AI access' }), 'People only')).toHaveAttribute('aria-pressed', 'true');
      await button(editorView.article, 'Reply').press('Enter');
      const draft = composer.getByRole('textbox', { name: 'Reply to comment' });
      await draft.fill(body);
      await expect(composer.getByText('Allow AI', { exact: true })).toBeVisible();
      const noticeCount = editorView.notices.length;
      const ownerAccess = ownerView.article.getByRole('group', { name: 'AI access' });
      await expect(button(ownerAccess, 'Allow AI')).toHaveAttribute('aria-pressed', 'true');
      await button(ownerAccess, 'People only').press('Enter');
      await expect(button(ownerAccess, 'People only')).toHaveAttribute('aria-pressed', 'true');
      const allowAgain = button(ownerAccess, 'Allow AI');
      await expect(allowAgain).toHaveAttribute('title', restoreDescription);
      await expect(allowAgain).toHaveAttribute('aria-description', restoreDescription);
      const [withdrawal] = ownerView.reviewWrites;
      expect(withdrawal).toMatchObject({ status: 201, action: {
        type: 'ai-access', threadId: thread.id, expectedAiAccessEventId: thread.id, aiAccess: false,
      }, reply: { aiAccess: false } });
      await expect.poll(() => editorView.notices.slice(noticeCount)).toEqual([
        { type: 'review-updated', version: 1, eventId: withdrawal.reply.id },
      ]);
      const peerAudienceNotices = editorView.notices.length - noticeCount;

      await expect(editorView.article.getByText('People only', { exact: true })).toBeVisible();
      await expect(composer.getByText('People only', { exact: true })).toBeVisible();
      await expect(draft).toHaveValue(body);
      const confirm = button(editorView.review, 'Confirm reply audience');
      await expect(confirm).toBeVisible();
      expect(editorView.reviewWrites).toEqual([]);
      await confirm.press('Enter');
      await expect(draft).toHaveValue(body);
      expect(editorView.reviewWrites).toEqual([]);
      await button(editorView.review, 'Add reply').press('Enter');
      for (const view of [ownerView, editorView]) {
        const recent = view.article.locator('.latex-review-recent-comment');
        const log = view.article.locator('.latex-cloud-discussion-details');
        await expect(log.getByText(body, { exact: true })).toBeVisible();
        await expect(recent).toBeHidden();
        await log.locator(':scope > summary').press('Enter');
        await expect(recent.getByText(body, { exact: true })).toBeVisible();
        await expect(log.getByText(body, { exact: true })).toBeHidden();
      }
      expect(editorView.reviewWrites).toMatchObject([{ status: 201, action: {
        type: 'reply', threadId: thread.id, expectedAiAccessEventId: withdrawal.reply.id, body,
      } }]);

      const saved = store.readHead(owner.principal, { projectId });
      expect(saved.revision).toBe(initial.revision);
      expect(saved.snapshot.digest).toBe(initial.snapshot.digest);
      expect(saved.snapshot.snapshotId).toBe(initial.snapshot.snapshotId);
      const readback = new Y.Doc();
      try {
        Y.applyUpdate(readback, saved.snapshot.payload);
        expect(projectMaps(readback).files.get(main).toString()).toBe(source);
      } finally { readback.destroy(); }
      for (const view of [ownerView, editorView]) {
        await button(view.review, 'Close dialog').click();
        await expect.poll(async () => (await editorSource(view.page).locator('.cm-line').allTextContents()).join('\n')).toBe(source);
      }
      await testInfo.attach('discussion-audience', { contentType: 'application/json', body: JSON.stringify({
        revision: saved.revision, snapshotSha256: saved.snapshot.digest, sdkReplies: apps.length,
        peerAudienceNotices,
        confirmedAudienceEventId: editorView.reviewWrites[0].action.expectedAiAccessEventId,
      }) });
    } finally {
      await Promise.allSettled(contexts.map(context => context.close()));
      for (const socket of sockets) socket.terminate();
      await Promise.allSettled(clients.map(client => client.close()));
      server?.closeRooms();
      await close(gateway);
      await close(server);
      store?.close();
      accounts?.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
