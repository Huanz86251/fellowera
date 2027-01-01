import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { WebSocket } from 'ws';
import { WebsocketProvider } from 'y-websocket';
import * as Y from 'yjs';
import { openProjectArchive } from '../../src/latex/archive.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';
import { stringCell } from '../../src/spreadsheet/cells.js';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';

const siteOrigin = 'https://paper.example.test';
const title = 'Shared tide measurements';
const marker = 'Taylor added this after the deletion dialog opened.';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const headers = token => ({ Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + token });

function source(bytes) {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, new Uint8Array(bytes));
    return doc.getMap('files').get('main.tex').toString();
  } finally { doc.destroy(); }
}

test.use({ serviceWorkers: 'block' });

test('a stale deletion opens the collaborator’s working draft for review without deleting the saved project',
  async ({ page, context }, info) => withCollaborator({ page, context }, info, 'delete'));

test('the owner can cancel, detect a changed draft and download the latest ZIP before joining the room',
  async ({ page, context }, info) => withCollaborator({ page, context }, info, 'export'));

test('a draft ZIP waits for the current session when a refocused window missed a switch',
  async ({ page, context }, info) => withCollaborator({ page, context }, info, 'refocus'));

test('two accounts review an ownership transfer, reject an outdated draft and keep editing after acceptance',
  async ({ page, context }, info) => withCollaborator({ page, context }, info, 'transfer'));

async function withCollaborator({ page, context }, info, action) {
  const directory = info.outputPath('room');
  await mkdir(directory, { recursive: true });
  const databasePath = directory + '/accounts.sqlite';
  const accounts = openLatexAccountSessions(databasePath, Date.now);
  const server = createLatexAccountServer({ siteOrigin, apiOrigin: 'https://account.example.test', databasePath,
    identity: { authorizationUrl() { throw Error('Unexpected external login.'); }, exchangeCode() { throw Error('Unexpected exchange.'); } } });
  const db = new DatabaseSync(databasePath);
  const editor = new Y.Doc();
  let provider;
  function enroll(subject) {
    const login = accounts.createLogin();
    expect(accounts.claimLogin(login.token, login.state)).toBeTruthy();
    return accounts.completeLogin(login.token, { issuer: 'https://accounts.google.com', subject,
      displayName: subject, verifiedEmail: subject + '@example.test' });
  }
  try {
    const owner = enroll('Alex');
    const collaborator = enroll('Taylor');
    const { checkpointOwner } = accounts.accountOnboarding(owner);
    accounts.completeAccountOnboarding(owner, checkpointOwner);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const host = '127.0.0.1:' + server.address().port;
    const endpoint = 'http://' + host + '/api/latex/projects';
    const created = await fetch(endpoint, { method: 'POST', headers: { ...headers(owner),
      'X-Strata-Checkpoint-Owner': checkpointOwner, 'Content-Type': 'application/json', 'Idempotency-Key': 'review-before-delete' },
    body: JSON.stringify({ title }) });
    expect(created.status).toBe(201);
    const { projectId } = await created.json();
    db.prepare("INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, 'editor')")
      .run(projectId, accounts.principal(collaborator).accountId);
    const readDraft = db.prepare('SELECT payload FROM latex_working_drafts WHERE project_id = ?');
    const draftText = () => {
      const row = readDraft.get(projectId);
      return row && source(row.payload);
    };
    async function savedText() {
      const response = await fetch(endpoint + '/' + projectId + '/snapshot', { headers: headers(owner) });
      expect(response.status).toBe(200);
      return source(await response.arrayBuffer());
    }
    const saved = await savedText();
    expect(saved).not.toContain(marker);

    const deletions = [];
    const downloads = [];
    let ownerJoins = 0;
    let beforeCheck, afterCheck, delayedProfile;
    let switched = false;
    page.on('download', download => downloads.push(download));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const forward = user => async route => {
      const request = route.request();
      const { pathname, search } = new URL(request.url());
      if (search === '?exportDraft=check') await beforeCheck?.();
      const forwarded = headers(switched ? collaborator : user);
      if (search === '?include=account-profile') await delayedProfile;
      for (const [key, value] of Object.entries(request.headers())) {
        if (key.startsWith('x-strata-') || ['idempotency-key', 'content-type', 'accept'].includes(key)) forwarded[key] = value;
      }
      const response = await fetch('http://' + host + pathname + search, {
        headers: forwarded, method: request.method(), body: request.postDataBuffer(),
      });
      if (search === '?exportDraft=check') await afterCheck?.(response.status);
      if (request.method() === 'DELETE') deletions.push(response.status);
      const exposed = Object.fromEntries([...response.headers].filter(([name]) => name.startsWith('x-strata-')));
      return route.fulfill({ status: response.status, headers: exposed, contentType: response.headers.get('content-type') ?? 'application/json',
        body: Buffer.from(await response.arrayBuffer()) });
    };
    await context.route('**/api/latex/**', forward(owner));
    await context.routeWebSocket('**/api/latex/rooms/' + projectId, async socket => {
      ownerJoins++;
      const upstream = new WebSocket('ws://' + host + '/api/latex/rooms/' + projectId, { headers: headers(owner) });
      socket.onClose(() => upstream.terminate());
      upstream.on('message', (message, binary) => socket.send(binary ? message : message.toString()));
      upstream.on('error', () => {});
      upstream.on('close', () => { void socket.close({ code: 1012 }); });
      socket.onMessage(message => { if (upstream.readyState === WebSocket.OPEN) upstream.send(message); });
      await once(upstream, 'open', { signal: AbortSignal.timeout(5_000) });
    });

    await page.goto('latex/?lang=en&view=account');
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    const project = catalog.getByRole('listitem').filter({ hasText: title });
    const confirm = page.getByRole('dialog', { name: 'Delete cloud project', exact: true });
    const remove = button(confirm, 'Permanently delete cloud project');
    async function openConfirmation() {
      await button(project, 'Cloud storage').click();
      await button(project, 'Delete cloud project…').click();
      await expect(confirm).toContainText(title);
      await expect(remove).toBeEnabled();
    }
    const backup = button(project, 'Download working draft ZIP');
    if (action === 'delete') {
      await openConfirmation();
      await expect(button(confirm, 'Review draft')).toHaveCount(0);
    } else {
      await button(project, 'Cloud storage').click();
      await expect(button(project, 'Delete cloud project…')).toBeVisible();
      await expect(backup).toHaveCount(0);
      await button(project, 'Cloud storage').click();
    }

    // The collaborator writes only to the live room, leaving the saved revision unchanged.
    provider = new WebsocketProvider('ws://' + host + '/api/latex/rooms', projectId, editor, {
      connect: false, disableBc: true,
      WebSocketPolyfill: class extends WebSocket {
        constructor(url) { super(url, { headers: headers(collaborator) }); }
      },
    });
    const ready = new Promise(resolve => provider.on('sync', synced => { if (synced) resolve(); }));
    provider.connect();
    await ready;
    const main = editor.getMap('files').get('main.tex');
    expect(main.toString()).toBe(saved);
    const workbookPath = 'data/温度 & tide.xlsx';
    const recordPath = 'data/calibration.fls';
    const record = new TextEncoder().encode('Station 007, instrument settings\r\n');
    let workbook;
    if (action === 'export') {
      const rows = [['Station', 'Observation'], ['007', '月曜日']].map(row => row.map(stringCell));
      const { blob } = await makeExcel({ sheetName: 'Observations', width: 2, rows });
      workbook = new Uint8Array(await blob.arrayBuffer());
      editor.getMap('files').set(workbookPath, workbook);
      editor.getMap('files').set(recordPath, record);
    }
    main.insert(0, '% ' + marker + '\n');
    await expect.poll(draftText).toContain(marker);
    if (action === 'transfer') {
      const recipient = await context.browser().newContext({ serviceWorkers: 'block' });
      try {
        await recipient.route('**/api/latex/**', forward(collaborator));
        const second = await recipient.newPage();
        second.on('pageerror', error => errors.push(error.message));
        const other = second.locator('.latex-account-project').filter({ hasText: title });
        const outgoing = page.locator('dialog.latex-transfer-dialog');
        const incoming = second.locator('dialog.latex-transfer-dialog');
        const check = button(outgoing, 'Review transfer');
        const offer = button(outgoing, 'Send request');
        const accept = button(incoming, '接受所有权');
        await second.goto(page.url().replace('lang=en', 'lang=zh'));
        await expect(other).toBeVisible();
        await expect(button(other, '查看所有权请求')).toHaveCount(0);
        await button(project, 'Cloud storage').click();
        await button(project, 'Transfer ownership').click();
        await expect(check).toBeDisabled();
        await outgoing.getByRole('combobox').selectOption({ label: 'Taylor' });
        await check.click();
        await expect(offer).toBeEnabled();
        await expect(outgoing).toContainText('Taylor');
        await page.screenshot({ path: info.outputPath('before-offer.png') });
        const changed = '% Unpublished edits during confirmation.';
        main.insert(0, changed + '\n');
        await expect.poll(draftText).toContain(changed);
        await offer.click();
        await expect(outgoing.getByRole('alert')).toContainText('changed');
        await expect(offer).toHaveCount(0);
        await button(outgoing, 'Close').click();
        await button(project, 'Cloud storage').click();
        await button(project, 'Transfer ownership').click();
        await outgoing.getByRole('combobox').selectOption({ label: 'Taylor' });
        await check.click();
        await offer.click();
        await expect(outgoing.getByRole('status')).toContainText('Request sent');
        await button(outgoing, 'Close').click();
        await expect(button(project, 'Awaiting acceptance')).toBeVisible();
        await second.reload();
        await button(other, '查看所有权请求').click();
        await expect(incoming).toContainText('Alex');
        await expect(accept).toBeEnabled();
        await second.screenshot({ path: info.outputPath('before-accept.png') });
        await accept.click();
        await expect(incoming.getByRole('status')).toContainText('所有权已转让');
        await incoming.getByRole('button', { name: '关闭', exact: true }).click();
        await expect(other.locator('dd').first()).toHaveText('所有者');
        await button(catalog, 'Refresh projects').click();
        await expect(project.locator('dd').first()).toHaveText('Editor');
        await expect(button(project, 'Cloud storage')).toHaveCount(0);
        const finalEdit = '% The editor is now the owner.';
        main.insert(0, finalEdit + '\n');
        await expect.poll(draftText).toContain(finalEdit);
        expect(draftText()).toContain(changed);
        expect(draftText()).toContain(marker);
        expect(await savedText()).toBe(saved);

        // The former owner can leave without taking the recipient's source or current work with them.
        const leave = project.getByRole('button', { name: 'Leave project · ' + title, exact: true });
        await leave.click();
        const question = page.getByRole('dialog', { name: 'Leave this project?' });
        await expect(button(question, 'Cancel')).toBeFocused();
        await question.press('Escape');
        await expect(leave).toBeFocused();
        await leave.press('Enter');
        await button(question, 'Leave project').click();
        await expect(catalog.getByRole('status')).toHaveText('You left ' + title + '.');
        await expect(project).toHaveCount(0);
        expect((await fetch(endpoint + '/' + projectId + '/snapshot', { headers: headers(owner) })).status).toBe(404);
        const latest = await fetch(endpoint + '/' + projectId + '/snapshot', { headers: headers(collaborator) });
        expect(latest.status).toBe(200);
        expect(source(await latest.arrayBuffer())).toBe(saved);
        main.insert(0, '% Still editing after departure.\n');
        await expect.poll(draftText).toBe(main.toString());
        expect(deletions).toEqual([]);
        expect(errors).toEqual([]);
        return;
      } finally { await recipient.close(); }
    }
    if (action === 'refocus') {
      accounts.completeAccountOnboarding(collaborator, accounts.accountOnboarding(collaborator).checkpointOwner);
      const profile = page.locator('.workspace-account-trigger');
      await expect(profile).toContainText('Alex');
      await button(project, 'Cloud storage').click();
      for (const change of [false, true]) {
        const pending = Promise.withResolvers();
        const reply = Promise.withResolvers();
        const profileReply = Promise.withResolvers();
        afterCheck = status => { pending.resolve(status); return reply.promise; };
        try {
          await backup.click();
          // Hold a valid final response after the server already checked Alex.
          expect(await pending.promise).toBe(200);
          switched = change;
          delayedProfile = profileReply.promise;
          const refresh = page.waitForRequest(request => request.url().endsWith('/session?include=account-profile'));
          await page.evaluate(() => {
            window.dispatchEvent(new Event('blur'));
            window.dispatchEvent(new Event('focus'));
          });
          await refresh;
          reply.resolve();
          if (change) await expect(project.getByRole('alert')).toContainText('Could not download the working draft');
          else await expect(project).toContainText('The working draft ZIP was sent to your browser');
          await expect.poll(() => downloads.length).toBe(1);
        } finally {
          reply.resolve();
          profileReply.resolve();
        }
      }
      await expect(profile).toContainText('Taylor');
      await expect(backup).toHaveCount(0);
      expect(downloads).toHaveLength(1);
      expect(draftText()).toBe(main.toString());
      expect(errors).toEqual([]);
      return;
    }
    if (action === 'export') {
      await button(project, 'Cloud storage').click();
      await expect(backup).toBeEnabled();
      await backup.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('draft-export.png') });

      const held = Promise.withResolvers();
      const pending = Promise.withResolvers();
      beforeCheck = () => { pending.resolve(); return held.promise; };
      try {
        await backup.click();
        await pending.promise;
        await button(project, 'Cancel').click();
        await expect(backup).toBeEnabled();
      } finally { held.resolve(); }

      const later = '% Updated while downloading. 新一行。';
      beforeCheck = async () => {
        main.insert(0, later + '\n');
        await expect.poll(draftText).toContain(later);
      };
      await backup.click();
      await expect(project.getByRole('alert')).toContainText('The working draft changed');
      await page.screenshot({ path: info.outputPath('draft-changed.png') });
      expect(downloads).toHaveLength(0);

      beforeCheck = undefined;
      await button(project, 'Cloud storage').click();
      await button(project, 'Cloud storage').click();
      const readyDownload = page.waitForEvent('download');
      await backup.click();
      const download = await readyDownload;
      expect(download.suggestedFilename()).toContain('draft v1.zip');
      const bytes = await readFile(await download.path());
      const zip = new ZipReader(new Uint8ArrayReader(bytes));
      try {
        const entries = new Map((await zip.getEntries()).map(entry => [entry.filename, entry]));
        expect(await entries.get('main.tex').getData(new TextWriter())).toBe(main.toString());
        expect([...entries.keys()]).toContain(workbookPath);
        expect(await entries.get(workbookPath).getData(new Uint8ArrayWriter())).toEqual(workbook);
      } finally { await zip.close(); }
      const reopened = await openProjectArchive(new File([bytes], download.suggestedFilename()));
      expect(reopened.files[workbookPath]).toEqual(workbook);
      expect(reopened.files[recordPath]).toEqual(record);
      expect(reopened.files['main.tex']).toBe(main.toString());
      await download.saveAs(info.outputPath('verified-draft.zip'));
      await expect(project).toContainText('The working draft ZIP was sent to your browser');
      await page.screenshot({ path: info.outputPath('draft-downloaded.png') });
      expect(await savedText()).toBe(saved);
      expect(db.prepare('SELECT revision FROM latex_projects WHERE id = ?').get(projectId).revision).toBe(1);
      expect(ownerJoins).toBe(0);
      expect(downloads).toHaveLength(1);
      expect(deletions).toEqual([]);
      expect(errors).toEqual([]);
      return;
    }
    await remove.click();
    await expect(catalog.getByRole('alert')).toContainText('The project changed. Nothing was deleted.');
    expect(deletions).toEqual([409]);
    await expect(button(catalog, 'Retry deletion')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('stale-confirmation.png') });

    await button(catalog, 'Refresh projects').click();
    await openConfirmation();
    await expect(confirm.getByRole('alert')).toContainText('There are edits outside the latest saved version.');
    await page.screenshot({ path: info.outputPath('review-warning.png') });
    await button(confirm, 'Review draft').click();
    await expect(confirm).toBeHidden();
    await expect(catalog).toBeHidden();
    await expect(page.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
    await expect(page.locator('.latex-source .cm-content')).toContainText(marker);
    await page.screenshot({ path: info.outputPath('working-draft.png') });
    expect(await savedText()).toBe(saved);
    expect(db.prepare('SELECT revision FROM latex_projects WHERE id = ?').get(projectId)).toMatchObject({ revision: 1 });
    expect(draftText()).toContain(marker);
    expect(deletions).toEqual([409]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    provider?.destroy();
    editor.destroy();
    db.close();
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
    accounts.close();
  }
}
