import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { expect } from '@playwright/test';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const projectId = 'merge-paper';
const siteOrigin = 'https://paper.example.test';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const editor = page => page.locator('.latex-source .cm-content');
const saved = page => expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
export const original = ['\\documentclass{article}', '\\begin{document}', ...Array.from({ length: 38 }, (_, index) => '% Evidence ' + index),
  'Discussion starts here.', 'Next paragraph.', 'References.', '\\end{document}', ''].join('\n');

async function signedPage(context, host, session, errors, traffic, delaySaveReply) {
  const headers = { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + session };
  await context.addInitScript(() => {
    localStorage.setItem('strata.latex.editor-tour.v1', 'complete');
    Object.defineProperty(navigator, 'onLine', { get: () => true });
  });
  await context.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    const forwarded = { ...headers };
    for (const [key, value] of Object.entries(request.headers())) {
      if (key.startsWith('x-strata-') || key === 'content-type' || key === 'accept' || key === 'idempotency-key') forwarded[key] = value;
    }
    const response = await fetch('http://' + host + pathname + search, {
      headers: forwarded, method: request.method(), body: request.postDataBuffer(),
    });
    return route.fulfill({ status: response.status, contentType: response.headers.get('content-type') ?? 'application/json',
      body: Buffer.from(await response.arrayBuffer()) });
  });
  await context.routeWebSocket('**/api/latex/rooms/' + projectId, async socket => {
    const upstream = new WebSocket('ws://' + host + '/api/latex/rooms/' + projectId, { headers });
    socket.onClose(() => upstream.terminate());
    upstream.on('message', (message, binary) => socket.send(binary ? message : message.toString()));
    upstream.on('error', () => {});
    upstream.on('close', () => { void socket.close({ code: 1012 }); });
    socket.onMessage(message => {
      if (typeof message !== 'string' && message[0] === 0) traffic.push(message[1]);
      if (delaySaveReply && typeof message === 'string' && JSON.parse(message).type === 'checkpoint') {
        // Preserve WebSocket order while the author keeps typing on a slow connection.
        upstream.pause();
        delaySaveReply(() => upstream.resume());
      }
      if (upstream.readyState === WebSocket.OPEN) upstream.send(message);
    });
    await once(upstream, 'open', { signal: AbortSignal.timeout(5_000) });
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('latex/?lang=en&view=account');
  await button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'Open online').click();
  await expect(page.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
  await saved(page);
  await editor(page).press('Control+End');
  await expect(editor(page)).toContainText('Discussion starts here.');
  return page;
}

export async function withMergeRoom(browser, context, info, check, { peerName = 'Chris', text = original, files = {}, delaySaveReply } = {}) {
  const other = await browser.newContext({ baseURL: info.project.use.baseURL, serviceWorkers: 'block' });
  const directory = info.outputPath('room');
  await mkdir(directory, { recursive: true });
  const databasePath = directory + '/accounts.sqlite';
  const accounts = openLatexAccountSessions(databasePath, Date.now);
  const store = openLatexCloudStore(databasePath);
  function enroll(subject) {
    const login = accounts.createLogin();
    expect(accounts.claimLogin(login.token, login.state)).toBeTruthy();
    return accounts.completeLogin(login.token, { issuer: 'https://accounts.google.com', subject,
      displayName: subject === 'Chris' ? peerName : subject, verifiedEmail: subject + '@example.test' });
  }
  const owner = enroll('Alex');
  const collaborator = enroll('Chris');
  const makeServer = () => createLatexAccountServer({ siteOrigin, apiOrigin: 'https://account.example.test', databasePath,
    identity: { authorizationUrl() { throw Error('Unexpected external login.'); }, exchangeCode() { throw Error('Unexpected exchange.'); } } });
  let server = makeServer();
  try {
    const principal = accounts.principal(owner);
    const db = new DatabaseSync(databasePath);
    try {
      db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run(projectId, principal.accountId);
      db.prepare("INSERT INTO latex_project_members VALUES (?, ?, 'editor')").run(projectId, accounts.principal(collaborator).accountId);
    } finally { db.close(); }
    const doc = new Y.Doc();
    putProject(doc, { title: 'Offline edits', main: 'main.tex', files: { ...files, 'main.tex': text } });
    store.commitSnapshot(principal, { projectId, operationId: 'seed', expectedRevision: 0,
      payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1' });
    doc.destroy();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const host = '127.0.0.1:' + server.address().port;
    const errors = [];
    const outgoing = { a: [], b: [] };
    const a = await signedPage(context, host, owner, errors, outgoing.a, delaySaveReply);
    const b = await signedPage(other, host, collaborator, errors, outgoing.b);
    async function reopenOwner(inspect) {
      await Promise.all([a.close(), b.close()]);
      server.closeRooms();
      await new Promise(resolve => server.close(resolve));
      const head = () => store.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true, verifySavedHead: true });
      const stored = head();
      expect(stored.workingDigest).toBeTruthy();
      expect(stored.workingDigest).not.toBe(stored.digest);
      server = makeServer();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const fresh = await browser.newContext({ baseURL: info.project.use.baseURL, serviceWorkers: 'block' });
      try {
        const page = await signedPage(fresh, '127.0.0.1:' + server.address().port, owner, errors, []);
        await inspect(page, () => head().headRevision);
      } finally { await fresh.close(); }
    }
    const tourCompleted = () => [owner, collaborator].map(token => accounts.accountOnboarding(token).completed);
    await check({ a, b, errors, outgoing, reopenOwner, tourCompleted });
  } finally {
    await other.close();
    for (const page of context.pages()) await page.close();
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
    store.close();
    accounts.close();
  }
}
