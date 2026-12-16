import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rm } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { putProject } from '../../src/latex/project.js';

const projectId = 'notify-preview-audit';
const title = 'Tidal study broadcast trial';
const site = 'https://notify-workbench.example.test';
const api = 'https://notify-account.example.test';
const project = '/api/latex/projects/' + projectId;
const statusPath = project + '/compilation-success';
const roomPath = '/api/latex/rooms/' + projectId;
const first = 'The tidal calibration starts at the north pier.';
const second = 'The second observation was taken at noon.';
const workingOnly = 'Receiver working note.';
const tex = [
  '\\documentclass{article}', '\\pagestyle{empty}', '\\begin{document}',
  first, '\\newpage', second, '\\end{document}', '',
].join('\n');
const button = (root, name) => root.getByRole('button', { name, exact: true });
const compilation = page => page.getByRole('group', { name: 'Project compilation result' });
const mainPdf = page => page.locator('.latex-preview .latex-stage');
const paper = root => root.locator('.latex-paper[data-active=true] .textLayer');
const empty = page => mainPdf(page).getByRole('heading', { name: 'Preview after compiling', exact: true });
const source = page => page.locator('.latex-source .cm-content');
const notify = page => page.getByRole('checkbox', { name: 'Notify collaborators', exact: true });
const receiptVersion = revision => `Successful browser compilation reported for saved version ${revision}.`;

test('opted-in ordinary compilation reports in three seconds and opt-out suppresses a newer version', async ({ browser, baseURL }, info) => {
  // Two real account sessions share a loopback room. Hold the receiver's first
  // compile to distinguish a notice from an unsolicited build or PDF transfer.
  const fixture = info.outputPath('fixture');
  await mkdir(fixture, { recursive: true });
  const databasePath = fixture + '/accounts.sqlite';
  const sessions = openLatexAccountSessions(databasePath, Date.now);
  const store = openLatexCloudStore(databasePath);
  const account = createLatexAccountServer({ siteOrigin: site, apiOrigin: api, databasePath,
    identity: { authorizationUrl() { throw Error('Unexpected external sign-in.'); }, exchangeCode() { throw Error('Unexpected exchange.'); } },
  });
  const contexts = [];
  const errors = [];
  const abandoned = [];
  const steps = {};
  const peers = {};
  const pageJobs = page => page.evaluate(() => {
    const { sent, held, completed } = window.compileJobs;
    return { sent, held, completed };
  });
  let phase = 'join';
  let head;

  function enroll(name, role) {
    const login = sessions.createLogin('en');
    expect(sessions.claimLogin(login.token, login.state)).toBeTruthy();
    const token = sessions.completeLogin(login.token, { issuer: 'https://notify-identities.example.test',
      subject: role, displayName: name, verifiedEmail: role + '@notify-identities.example.test' });
    const principal = sessions.principal(token);
    const checkpoint = accountCheckpointOwner(token, principal);
    expect(sessions.completeAccountOnboarding(token, checkpoint)).toMatchObject({ completed: true });
    return { principal, role, signed: { Origin: site, Cookie: '__Host-strata-latex-session=' + token },
      checkpoint };
  }

  try {
    const author = enroll('Alice Tide', 'owner');
    const receiver = enroll('Ben Current', 'editor');
    const document = new Y.Doc();
    try {
      putProject(document, { title, main: 'paper.tex', engine: 'pdflatex', files: { 'paper.tex': tex } });
      store.provisionProject({ projectId, ownerId: author.principal.accountId, title,
        members: [{ accountId: receiver.principal.accountId, role: receiver.role }], payload: Y.encodeStateAsUpdate(document) });
    } finally { document.destroy(); }
    const { revision, snapshot } = store.readHead(author.principal, { projectId });
    head = { revision, digest: createHash('sha256').update(snapshot.payload).digest('hex') };
    expect(head.revision).toBe(1);
    account.listen(0, '127.0.0.1');
    await once(account, 'listening');
    const endpoint = 'http://127.0.0.1:' + account.address().port;

    async function open(actor, holdEntry = false) {
      const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
      contexts.push(context);
      const peer = peers[actor.role] = { notices: [], requests: [], notifySocketWrites: [], checkpoint: null, reloads: 0 };
      await context.addInitScript(({ holdEntry }) => {
        const jobs = window.compileJobs = { holdEntry, sent: 0, held: 0, completed: [] };
        const NativeWorker = window.Worker;
        window.Worker = class extends NativeWorker {
          #nativeRequest;

          constructor(url, options) {
            super(url, options);
            if (!/\/strata-compiler-v\d+\.js$/u.test(new URL(url, location.href).pathname)) return;
            this.addEventListener('message', event => {
              const message = event.data;
              const request = this.#nativeRequest;
              if (!event.isTrusted || !request || message?.type !== 'compile-response' || message.id !== request.id) return;
              jobs.completed.push({ sequence: request.sequence, at: Date.now(), success: message.success === true,
                pdfBytes: message.pdfData?.byteLength ?? 0 });
            }, { capture: true });
          }

          postMessage(message, ...args) {
            if (message?.type === 'compile' && message.engine === 'pdflatex') {
              if (jobs.holdEntry) {
                jobs.holdEntry = false;
                jobs.held++;
                return;
              }
              this.#nativeRequest = { id: message.id, sequence: ++jobs.sent };
            }
            return super.postMessage(message, ...args);
          }
        };
      }, { holdEntry });
      await context.route('**/*', async route => {
        const input = route.request();
        const url = new URL(input.url());
        const body = input.postDataBuffer();
        if (!url.pathname.startsWith('/api/latex/')) {
          if (url.origin === new URL(baseURL).origin) {
            if (phase === 'notify enabled' && !['GET', 'HEAD', 'OPTIONS'].includes(input.method())) {
              peer.requests.push({ phase, method: input.method(), path: url.pathname, bytes: body?.length ?? 0 });
            }
            return route.continue();
          }
          abandoned.push({ role: actor.role, origin: url.origin, path: url.pathname });
          return route.abort();
        }
        const headers = { ...actor.signed };
        for (const [name, value] of Object.entries(input.headers())) {
          if (name.startsWith('x-strata-') || ['content-type', 'accept', 'idempotency-key'].includes(name)) headers[name] = value;
        }
        const record = { phase, method: input.method(), path: url.pathname + url.search, at: Date.now(), bytes: body?.length ?? 0 };
        if (url.pathname === statusPath && record.method === 'POST') record.body = input.postDataJSON();
        if (url.pathname === project + '/compilation' && record.method === 'POST') record.action = input.postDataJSON()?.type;
        if (url.pathname.startsWith(project) || phase === 'notify enabled') peer.requests.push(record);
        const reply = await fetch(endpoint + url.pathname + url.search, { method: record.method, headers,
          body: body ?? undefined, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        record.status = reply.status;
        const accounted = { 'Access-Control-Allow-Origin': new URL(baseURL).origin, 'Access-Control-Allow-Credentials': 'true' };
        for (const [name, value] of reply.headers) if (name.startsWith('x-strata-') || ['content-type', 'content-length', 'retry-after'].includes(name)) accounted[name] = value;
        return route.fulfill({ status: reply.status, headers: accounted, body: Buffer.from(await reply.arrayBuffer()) });
      });
      await context.routeWebSocket('**' + roomPath, async browserSocket => {
        const upstream = new WebSocket(endpoint.replace(/^http/u, 'ws') + roomPath, { headers: actor.signed });
        browserSocket.onClose(() => upstream.terminate());
        browserSocket.onMessage(message => {
          if (phase === 'notify enabled') peer.notifySocketWrites.push({ binary: typeof message !== 'string', bytes: Buffer.byteLength(message) });
          if (upstream.readyState === WebSocket.OPEN) upstream.send(message);
        });
        upstream.on('error', () => {});
        upstream.on('close', () => { void browserSocket.close({ code: 1012 }); });
        upstream.on('message', (data, binary) => {
          if (binary) return browserSocket.send(data);
          const raw = data.toString();
          const wire = JSON.parse(raw);
          if (wire.type === 'checkpoint-ready') peer.checkpoint = { revision: wire.revision, hasRoom: Boolean(wire.roomEpoch),
            supportsCompilationSuccess: wire.compilationSuccess === true };
          if (wire.type === 'compilation-success-updated') peer.notices.push(wire);
          return browserSocket.send(raw);
        });
        await once(upstream, 'open', { signal: AbortSignal.timeout(7000) });
      });

      const page = await context.newPage();
      page.on('pageerror', error => errors.push({ role: actor.role, message: error.message }));
      page.on('domcontentloaded', () => { peer.reloads++; });
      await page.goto('latex/?view=account&lang=en');
      const dialog = page.getByRole('dialog', { name: 'Online projects', exact: true });
      await button(dialog.getByRole('listitem').filter({ hasText: title }), 'Open online').click();
      await expect(page.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
      await expect(source(page)).toContainText(first);
      expect(peer.checkpoint).toEqual({ revision: 1, hasRoom: true, supportsCompilationSuccess: true });
      return page;
    }

    async function signedRead(actor) {
      const reply = await fetch(endpoint + statusPath, {
        headers: { ...actor.signed, 'X-Strata-Checkpoint-Owner': actor.checkpoint }, signal: AbortSignal.timeout(5000),
      });
      expect(reply.status).toBe(200);
      return reply.json();
    }

    async function runCompile(page) {
      const prior = (await pageJobs(page)).sent;
      const trigger = button(page, 'Compile');
      await trigger.click();
      await expect.poll(async () => (await pageJobs(page)).completed.some(job =>
        job.sequence > prior && job.success && job.pdfBytes > 0), { timeout: 55_000 }).toBe(true);
      await expect(trigger).toBeEnabled({ timeout: 30_000 });
      return (await pageJobs(page)).completed.find(job => job.sequence > prior && job.success && job.pdfBytes > 0);
    }

    const a = await open(author);
    await expect(paper(mainPdf(a))).toContainText(first, { timeout: 70_000 });
    steps.entryAuthorJobs = await pageJobs(a);
    const b = await open(receiver, true);
    await expect.poll(async () => (await pageJobs(b)).held, { timeout: 70_000 }).toBe(1);
    await button(b, 'Stop').click();
    await expect(empty(b)).toBeVisible();
    steps.stoppedReceiverEntry = await pageJobs(b);
    await expect(compilation(b).getByText(receiptVersion(1), { exact: true })).toHaveCount(0);
    expect(await signedRead(receiver)).toEqual({ version: 1, receipt: null });

    phase = 'default ordinary compile';
    await a.bringToFront();
    await expect(notify(a)).toBeVisible();
    await expect(notify(a)).not.toBeChecked();
    const defaultBuild = await runCompile(a);
    await expect(paper(mainPdf(a))).toContainText(first);
    await expect(a.locator('.latex-preview-page-total')).toHaveText('/ 2');
    const share = button(compilation(a), 'Share successful compilation');
    await expect(share).toBeEnabled();
    await b.waitForTimeout(3250);
    await expect(empty(b)).toBeVisible();
    await expect(compilation(b).getByText(receiptVersion(1), { exact: true })).toHaveCount(0);
    expect(peers.editor.notices).toEqual([]);
    expect(await signedRead(receiver)).toEqual({ version: 1, receipt: null });
    expect(peers.owner.requests.filter(request => request.path === statusPath && request.method === 'POST')).toEqual([]);
    steps.defaultOrdinary = { authorPages: 2, receiverObservedMsAfterNativeSuccess: Date.now() - defaultBuild.at, receiverNoticeCount: 0,
      receiverBuilds: (await pageJobs(b)).sent };

    phase = 'notify enabled';
    await notify(a).check();
    await expect(notify(a)).toBeChecked();
    expect(await signedRead(receiver)).toEqual({ version: 1, receipt: null });
    expect(peers.owner.requests.filter(request => request.path === statusPath && request.method === 'POST')).toEqual([]);
    await b.evaluate(({ actor, report }) => {
      const observer = new MutationObserver(() => {
        const status = document.querySelector('.latex-project-compilation-success .latex-project-compilation-receipt');
        if (!status?.getClientRects().length || status.querySelector('strong')?.textContent !== actor ||
            status.querySelector('p')?.textContent !== report) return;
        window.receiptVisibleAt = Date.now();
        observer.disconnect();
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    }, { actor: 'Alice Tide', report: receiptVersion(1) });
    const clickStarted = Date.now();
    const optedInBuild = await runCompile(a);
    await expect(compilation(b).getByText('Alice Tide', { exact: true })).toBeVisible({ timeout: 3000 });
    await expect(compilation(b).getByText(receiptVersion(1), { exact: true })).toBeVisible();
    const firstVisible = await b.evaluate(() => window.receiptVisibleAt);
    const elapsed = firstVisible - optedInBuild.at;
    expect(elapsed).toBeGreaterThanOrEqual(0);
    expect(elapsed).toBeLessThanOrEqual(3000);
    const read = await signedRead(receiver);
    const writes = Object.values(peers).flatMap(peer => peer.requests).filter(request =>
      request.phase === phase && !['GET', 'HEAD', 'OPTIONS'].includes(request.method));
    expect(writes).toHaveLength(1);
    const [post] = writes;
    expect(post).toMatchObject({ path: statusPath, method: 'POST', status: 201 });
    expect(Object.keys(post.body).toSorted()).toEqual(['revision', 'roomEpoch', 'savedDigest']);
    expect(post.body).toMatchObject({ revision: 1, savedDigest: head.digest });
    expect(post.bytes).toBe(Buffer.byteLength(JSON.stringify(post.body)));
    expect(post.at).toBeGreaterThanOrEqual(optedInBuild.at);
    expect(read.receipt).toMatchObject({ projectId, revision: 1, savedDigest: head.digest,
      actor: { displayName: 'Alice Tide', role: 'owner' } });
    expect(Object.keys(read.receipt).toSorted()).toEqual(['actor', 'id', 'projectId', 'reportedAt', 'revision', 'savedDigest']);
    expect(peers.editor.notices).toEqual([{ type: 'compilation-success-updated', version: 1, revision: 1, roomEpoch: post.body.roomEpoch }]);
    expect(peers.editor.requests.filter(request => request.phase === phase && request.path === statusPath && request.method === 'GET'))
      .toHaveLength(1);
    expect(Object.values(peers).flatMap(peer => peer.notifySocketWrites.filter(frame => frame.binary))).toEqual([]);
    expect((await pageJobs(b)).sent).toBe(0);
    await expect(empty(b)).toBeVisible();
    steps.enabled = { nativeSuccessToVisibleMs: elapsed, compileClickToVisibleMs: firstVisible - clickStarted,
      status: post.status, version: read.receipt.revision, actor: read.receipt.actor.displayName,
      authorPdfBytes: optedInBuild.pdfBytes, peerBuilds: 0, postBytes: post.bytes, wsBytes: Buffer.byteLength(JSON.stringify(peers.editor.notices[0])) };

    phase = 'independent saved preview';
    const edited = source(b).locator('.cm-line').filter({ hasText: first });
    await edited.click();
    await edited.press('End');
    await b.keyboard.insertText(' ' + workingOnly);
    await expect(source(b)).toContainText(workingOnly);
    await expect(source(a)).toContainText(workingOnly);
    const preview = button(compilation(b), 'Preview saved version 1');
    await expect(preview).toBeEnabled();
    await preview.click();
    const figure = compilation(b).getByRole('figure', { name: 'Based on cloud version 1' });
    await expect(paper(figure)).toContainText(first, { timeout: 65_000 });
    await expect(paper(figure)).not.toContainText(workingOnly);
    await expect(figure.getByText('of 2', { exact: true })).toBeVisible();
    await button(figure, 'Based on cloud version 1 next page').click();
    await expect(paper(figure)).toContainText(second);
    await expect(source(b)).toContainText(workingOnly);
    await expect(empty(b)).toBeVisible();
    expect(peers.editor.requests.filter(({ phase, method, path }) => phase === 'independent saved preview' &&
      method === 'GET' && path.includes('/snapshot'))).toHaveLength(1);
    expect((await pageJobs(b)).sent).toBeGreaterThan(0);
    steps.independent = { pages: 2, secondPage: second, sourceEdited: workingOnly, editorJobs: await pageJobs(b), primaryPreviewEmpty: true };

    phase = 'disable and save a newer version';
    await a.bringToFront();
    await notify(a).uncheck();
    await expect(notify(a)).not.toBeChecked();
    const headerSave = a.locator('[data-header-save-status]');
    await headerSave.click();
    const saveDialog = a.getByRole('dialog', { name: 'Room details', exact: true });
    await button(saveDialog, 'Save cloud version').click();
    await expect(saveDialog.getByRole('status')).toContainText('Cloud version 2 saved.');
    await button(saveDialog, 'Close dialog').click();
    await expect(headerSave).toHaveAttribute('aria-label', 'Cloud · Synced · v2');
    await expect(notify(a)).not.toBeChecked();
    await expect(compilation(b).getByText(receiptVersion(1), { exact: true })).toHaveCount(0);
    expect(await signedRead(receiver)).toEqual({ version: 1, receipt: null });
    expect(store.readHead(author.principal, { projectId }).revision).toBe(2);

    phase = 'notify disabled on version 2';
    const disabledBuild = await runCompile(a);
    await expect(paper(mainPdf(a))).toContainText(workingOnly);
    await expect(button(compilation(a), 'Share successful compilation')).toBeVisible();
    const currentStage = await mainPdf(a).boundingBox();
    await b.bringToFront();
    await source(b).press('Control+End');
    await b.keyboard.insertText('\n% Uncompiled peer edit');
    await expect(source(a)).toContainText('Uncompiled peer edit');
    await expect(a.locator('.latex-preview-pending')).toContainText('Last successful PDF');
    await expect(compilation(a)).toHaveCount(0);
    expect(await mainPdf(a).boundingBox()).toEqual(currentStage);
    await b.waitForTimeout(3250);
    await expect(compilation(b).getByText(receiptVersion(2), { exact: true })).toHaveCount(0);
    expect(await signedRead(receiver)).toEqual({ version: 1, receipt: null });
    expect(peers.editor.notices.map(notice => notice.revision)).toEqual([1]);
    expect(peers.owner.requests.filter(request => request.path === statusPath && request.method === 'POST')).toHaveLength(1);
    steps.disabled = { version: 2, authorPdfBytes: disabledBuild.pdfBytes, receiverObservedMsAfterNativeSuccess: Date.now() - disabledBuild.at,
      receiverNoticeCountForVersion: 0, totalSuccessPosts: 1 };
    expect(errors).toEqual([]);
    expect(abandoned).toEqual([]);
    expect(peers.owner.reloads).toBe(1);
    expect(peers.editor.reloads).toBe(1);
    await info.attach('Peer compile timing', { body: JSON.stringify(steps), contentType: 'application/json' });
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    account.closeRooms();
    await new Promise(resolve => account.close(resolve));
    store.close();
    sessions.close();
    await rm(fixture, { recursive: true, force: true });
  }
});
