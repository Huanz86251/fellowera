import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as browserTest } from '@playwright/test';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

const accountBase = '/api/latex';
const projectId = 'history-directory-fixture';
const project = accountBase + '/projects/' + projectId;
const retained = project + '/snapshots';
const roomPath = accountBase + '/rooms/' + projectId;
const site = 'https://workbench.history.example.test';
const main = 'main.tex';
const markers = ['History older observation.', 'History middle observation.', 'History current observation.'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

const test = browserTest.extend({
  historyFixture: async ({ page, baseURL }, use) => {
    const folder = await mkdtemp(join(tmpdir(), 'fellowera-saved-history-'));
    const databasePath = join(folder, 'account.sqlite');
    const accounts = openLatexAccountSessions(databasePath, Date.now);
    const store = openLatexCloudStore(databasePath);
    const doc = new Y.Doc();
    const unexpected = () => { throw new Error('Expected an existing synthetic signed session.'); };
    const server = createLatexAccountServer({ siteOrigin: site, apiOrigin: 'https://account.history.example.test', databasePath,
      privateAssets: { projectIds: [projectId], controlKey: randomBytes(32), intentKey: randomBytes(32) },
      identity: { authorizationUrl: unexpected, exchangeCode: unexpected },
    });
    let peer;
    const state = { nextActors: null, holdZipSession: false, actors: [], snapshots: [], unexpectedWrites: [],
      released: Promise.withResolvers(), zipSessionStatus: null, checkpoint: null };
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const endpoint = 'http://127.0.0.1:' + server.address().port;
      function signIn(subject, name) {
        const login = accounts.createLogin('en');
        expect(accounts.claimLogin(login.token, login.state)).toBeTruthy();
        const token = accounts.completeLogin(login.token, { issuer: 'https://accounts.google.com', subject, displayName: name });
        const principal = accounts.principal(token);
        const checkpoint = accountCheckpointOwner(token, principal);
        // Keep the read-only audit strict. Finish the editor tour before observing requests.
        expect(accounts.completeAccountOnboarding(token, checkpoint)).toMatchObject({ completed: true });
        return { principal, checkpoint, headers: { Origin: site, Cookie: '__Host-strata-latex-session=' + token,
          'X-Strata-Checkpoint-Owner': checkpoint } };
      }
      const owner = signIn('owner', 'History owner');
      const laterOwner = signIn('owner', 'History owner');
      const editor = signIn('editor', 'History editor');
      expect(laterOwner.principal.accountId).toBe(owner.principal.accountId);
      expect(laterOwner.checkpoint).not.toBe(owner.checkpoint);
      const title = 'Saved history directory study';
      const source = marker => '\\documentclass{article}\n\\begin{document}\n' + marker + '\n\\end{document}\n';
      putProject(doc, { title, main, engine: 'pdflatex', files: { [main]: source(markers[0]) } });
      store.provisionProject({ projectId, ownerId: owner.principal.accountId,
        members: [{ accountId: editor.principal.accountId, role: 'editor' }], title, payload: Y.encodeStateAsUpdate(doc) });
      const versions = [store.readHead(owner.principal, { projectId }).snapshot];
      let lastMarker = markers[0];
      async function saveVersion(marker, byEditor = false, bibliography) {
        const revision = versions.length;
        const file = projectMaps(doc).files.get(main);
        doc.transact(() => {
          file.delete(0, file.length);
          file.insert(0, source(marker));
          if (bibliography !== undefined) projectMaps(doc).files.set('refs.bib', new Y.Text(bibliography));
        });
        const saved = await fetch(endpoint + project + '/snapshot', { method: 'PUT', body: Buffer.from(Y.encodeStateAsUpdate(doc)),
          headers: { ...(byEditor ? editor : owner).headers, 'Content-Type': 'application/vnd.strata.yjs-covered-update',
            'X-Strata-Expected-Revision': String(revision), 'Idempotency-Key': 'history-fixture-' + revision } });
        expect(saved.status).toBe(200);
        expect(await saved.json()).toMatchObject({ snapshotRevision: revision + 1 });
        versions.push(store.readHead(owner.principal, { projectId }).snapshot);
        lastMarker = marker;
      }
      for (const marker of markers.slice(1)) await saveVersion(marker);
      const cors = { 'Access-Control-Allow-Origin': new URL(baseURL).origin, 'Access-Control-Allow-Credentials': 'true' };
      await page.route('**/api/latex/**', async route => {
        const request = route.request();
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...cors,
          'Access-Control-Allow-Methods': 'GET', 'Access-Control-Allow-Headers': 'X-Strata-Checkpoint-Owner, X-Strata-Expected-Revision' } });
        const { pathname, search, searchParams } = new URL(request.url());
        if (request.method() !== 'GET') {
          state.unexpectedWrites.push([request.method(), pathname]);
          return route.abort();
        }
        const actors = pathname === retained && searchParams.get('actors') === '1';
        const next = actors ? state.nextActors : null;
        if (actors) state.nextActors = null;
        const session = next === 'editor' || state.foreground?.switched ? editor : owner;
        const headers = { Origin: site, Cookie: session.headers.Cookie };
        for (const name of ['accept', 'x-strata-checkpoint-owner', 'x-strata-expected-revision']) {
          if (request.headers()[name]) headers[name] = request.headers()[name];
        }
        if (actors && next === 'temporary') {
          expect(headers['x-strata-checkpoint-owner']).toBe(owner.checkpoint);
          state.actors.push(503);
          return route.fulfill({ status: 503, headers: { ...cors, 'Retry-After': '1' }, json: { error: 'account-maintenance' } });
        }
        const response = await fetch(endpoint + pathname + search, { headers });
        if (actors) state.actors.push(response.status);
        const body = Buffer.from(await response.arrayBuffer());
        if (pathname.startsWith(retained + '/')) {
          state.snapshots.push({ revision: Number(headers['x-strata-expected-revision']), status: response.status, sha256: digest(body) });
        }
        if (state.foreground && pathname === accountBase + '/auth/session' &&
            (searchParams.get('include') === 'account-profile' || searchParams.has('draft-scope'))) {
          state.foreground.status = response.status;
          await state.foreground.release.promise;
        }
        if ((state.holdZipSession && pathname === accountBase + '/auth/session' && searchParams.get('project') === projectId) ||
            (state.holdZipCheck && pathname === retained && searchParams.get('before') === '2')) {
          state.holdZipSession = false;
          state.holdZipCheck = false;
          state.zipSessionStatus = response.status;
          await state.released.promise;
        }
        const outgoing = { ...cors,
          'Access-Control-Expose-Headers': 'X-Strata-Project-Revision, X-Strata-Snapshot-Id, X-Strata-Snapshot-Sha256' };
        for (const name of ['content-type', 'content-length', 'x-strata-project-revision', 'x-strata-snapshot-id', 'x-strata-snapshot-sha256']) {
          if (response.headers.has(name)) outgoing[name] = response.headers.get(name);
        }
        return route.fulfill({ status: response.status, headers: outgoing, body });
      });
      await page.routeWebSocket('**' + roomPath, async socket => {
        peer = new WebSocket(endpoint.replace(/^http/u, 'ws') + roomPath, { headers: owner.headers });
        const upstream = peer;
        socket.onClose(() => upstream.terminate());
        upstream.on('error', () => {});
        upstream.on('close', () => { void socket.close({ code: 1012 }); });
        upstream.on('message', (message, binary) => {
          if (!binary) {
            try {
              const frame = JSON.parse(message.toString());
              if (frame.type === 'checkpoint-ready') state.checkpoint = {
                revision: frame.revision, retained: frame.retainedDownloads === true,
                signed: frame.checkpointOwner === owner.checkpoint, sha256: frame.savedDigest,
              };
            } catch { /* Ignore non-checkpoint room messages. */ }
          }
          socket.send(binary ? message : message.toString());
        });
        socket.onMessage(message => { if (upstream.readyState === WebSocket.OPEN) upstream.send(message); });
        try { await once(upstream, 'open', { signal: AbortSignal.timeout(5_000) }); }
        catch { await socket.close({ code: 1013 }); upstream.terminate(); }
      });

      await page.goto('latex/?view=account&lang=en');
      const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
      await button(catalog, 'Open online').click();
      await expect(page.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
      await expect.poll(() => state.checkpoint).toEqual({ revision: 3, retained: true, signed: true, sha256: versions[2].digest });
      const editorSource = page.locator('.cm-content');
      await expect(editorSource).toContainText(markers[2]);
      const guide = page.locator('.latex-editor-tour');
      if (await guide.isVisible()) await button(guide, 'Skip').click();
      const history = page.getByRole('dialog', { name: 'Version history', exact: true });
      async function open() {
        const file = page.locator('[data-workbench-menu="file"]');
        await file.locator('summary').click();
        await button(file, 'Version history').press('Enter');
      }
      async function releaseOlderVersion(revision = 1) {
        const url = endpoint + retained + '/' + versions[revision - 1].snapshotId;
        const response = await fetch(url, { method: 'DELETE', headers: laterOwner.headers });
        expect(response.status).toBe(200);
        const removed = await fetch(url, { headers: { ...laterOwner.headers, 'X-Strata-Expected-Revision': String(revision) } });
        expect(removed.status).toBe(404);
      }
      async function verifyHead() {
        expect(store.readHead(owner.principal, { projectId }).snapshot.digest).toBe(versions.at(-1).digest);
        if (lastMarker.includes('\n')) {
          // CodeMirror virtualizes long chapters. Copy the full editor selection.
          await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
          await page.keyboard.press('Escape');
          await expect(history).toBeHidden();
          await editorSource.press('ControlOrMeta+a');
          await editorSource.press('ControlOrMeta+c');
          await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(source(lastMarker));
        } else await expect(editorSource).toContainText(lastMarker);
        expect(state.unexpectedWrites).toEqual([]);
      }
      await use({ history, state, open, versions, verifyHead, releaseOlderVersion, saveVersion });
    } finally {
      state.released.resolve();
      state.foreground?.release.resolve();
      await page.unrouteAll({ behavior: 'wait' });
      peer?.terminate();
      if (server.listening) {
        server.closeRooms();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
      doc.destroy();
      store.close();
      accounts.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
});
test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1' || process.env.STRATA_PUBLIC_RELEASE === '1',
  'Requires an account-preview workbench.');

test('steps through saved changes without writing, fetching another snapshot or moving past the ends', async ({ page, historyFixture }, info) => {
  const { history, open, saveVersion, versions, verifyHead, state } = historyFixture;
  const chapter = number => Array.from({ length: 12 }, (_, i) =>
    'Observation ' + (i + 1) + ': ' + number + '\n' +
    Array.from({ length: 10 }, (_, j) => 'Sample ' + i + '-' + j + ' was collected.').join('\n')).join('\n');
  await saveVersion(chapter(10), false, 'Old reference.');
  await saveVersion(chapter(20), true, 'New reference.');
  await open();
  await history.getByRole('combobox', { name: 'From version' }).selectOption(versions[3].snapshotId);
  await button(history, 'Compare saved versions').click();
  const panel = history.getByRole('region', { name: 'Version comparison', exact: true });
  const changes = panel.locator('.latex-version-hunk');
  await expect(changes).toHaveCount(12);
  const before = button(panel, 'Previous change');
  const after = button(panel, 'Next change');
  const readCount = state.snapshots.length;
  const active = panel.locator('.latex-version-hunk[aria-current="step"]');
  await expect(before).toBeDisabled();
  await expect(active).toContainText('Observation 1: 10');
  for (let index = 2; index <= 12; index++) {
    await after.press('Enter');
    await expect(active).toContainText('Observation ' + index + ': 20');
    await expect(active.locator('.diff-location')).toBeInViewport({ ratio: 0.95 });
    await expect(after).toBeFocused();
  }
  await expect(after).toBeDisabled();
  await after.press('Enter');
  await expect(active).toContainText('Observation 12: 20');
  await before.click();
  await expect(active).toContainText('Observation 11: 10');
  await expect(active.locator('.diff-location')).toBeInViewport({ ratio: 0.95 });
  await history.screenshot({ path: info.outputPath('saved-steps.png') });
  await panel.evaluate(node => { node.scrollTop = 0; });
  await expect(active).toContainText('Observation 1: 10');
  await expect(before).toBeDisabled();
  await after.click();
  await expect(active).toContainText('Observation 2: 20');
  const select = panel.getByRole('combobox', { name: 'Changed files' });
  await select.selectOption('refs.bib');
  await expect(changes).toHaveCount(1);
  await expect(after).toHaveCount(0);
  await select.selectOption('main.tex');
  await expect(active).toContainText('Observation 1: 10');
  await expect(before).toBeDisabled();
  expect(state.snapshots.length).toBe(readCount);
  await verifyHead();
});

test('viewing a peer save selects its exact download without reversing the comparison', async ({ page, historyFixture }) => {
  const { history, versions, state, saveVersion, verifyHead } = historyFixture;
  await saveVersion('New result from the coauthor.', true);
  const notice = page.locator('[data-room-notice="version"]');
  await expect(notice).toContainText('New cloud version 4');
  await expect(notice).toContainText('History editor');
  await button(notice, 'View').click();
  const selected = history.locator('.latex-cloud-history-rows button[aria-pressed=true]');
  await expect(selected).toContainText('Version 4');
  await expect(history.getByRole('combobox', { name: 'From version' })).toHaveValue(versions[2].snapshotId);
  await expect(history.getByRole('combobox', { name: 'To version' })).toHaveValue(versions[3].snapshotId);
  const [zip] = await Promise.all([page.waitForEvent('download'), button(history, 'Download source ZIP for version 4').click()]);
  expect(zip.suggestedFilename()).toMatch(/v4\.zip$/u);
  expect(state.snapshots).toEqual([{ revision: 4, status: 200, sha256: versions[3].digest }]);
  await history.locator('.latex-cloud-history-rows button').filter({ hasText: 'Version 3' }).click();
  await expect(selected).toContainText('Version 3');
  await expect(button(history, 'Download source ZIP for version 3')).toBeEnabled();
  await verifyHead();
});

test('a delayed notice keeps its selected revision after more saves and a refresh', async ({ page, historyFixture }) => {
  const { history, versions, saveVersion, verifyHead } = historyFixture;
  await saveVersion('Review this version from the editor.', true);
  const view = button(page.locator('[data-room-notice="version"]'), 'View');
  await view.focus();
  await saveVersion('Later change in a second tab.');
  await saveVersion('Latest change in a second tab.');
  await view.click();
  const rows = history.locator('.latex-cloud-history-rows button');
  const selected = history.locator('.latex-cloud-history-rows button[aria-pressed=true]');
  await expect(rows.first()).toContainText('Version 6');
  await expect(selected).toContainText('Version 4');
  await button(history, 'Refresh saved versions').click();
  await expect(button(history, 'Download source ZIP for version 4')).toBeEnabled();
  await expect(selected).toContainText('Version 4');
  const from = history.getByRole('combobox', { name: 'From version' });
  const to = history.getByRole('combobox', { name: 'To version' });
  await expect(from).toHaveValue(versions[2].snapshotId);
  await expect(to).toHaveValue(versions[3].snapshotId);
  await expect(history.getByText('Choose two saved versions to compare.')).toHaveCount(0);
  await button(history, 'Compare saved versions').click();
  const comparison = history.getByRole('region', { name: 'Version comparison', exact: true });
  await expect(comparison).toContainText('Review this version from the editor.');
  await expect(comparison).not.toContainText('Latest change in a second tab.');
  await to.selectOption(versions[5].snapshotId);
  await expect(selected).toContainText('Version 4');
  const actions = history.getByRole('group', { name: 'Version 4', exact: true });
  await expect(button(actions, 'Download source ZIP for version 4')).toBeEnabled();
  await verifyHead();
});

test('refreshing a stale restore keeps new peer text independently selectable', async ({ page, historyFixture }) => {
  const { history, saveVersion, open, versions, state } = historyFixture;
  const changed = markers[2] + ' Initial addition.';
  const later = ' New peer text.';
  await saveVersion(changed, true);
  await open();
  const panel = history.locator('.latex-cloud-history-content');
  await button(history, 'Restore selected changes').click();
  await panel.getByRole('checkbox', { name: /Select this change/ }).check();
  await panel.getByRole('button', { name: /Review restoration/ }).click();
  await saveVersion(changed + later, true);
  await expect(page.locator('.cm-content')).toContainText(changed + later);
  await button(panel, 'Confirm restore').click();
  await expect(panel.getByRole('alert')).toContainText('The current project changed');
  await button(panel, 'Refresh comparison').click();
  const choices = panel.locator('.latex-version-fragment');
  await expect(choices).toHaveCount(2);
  await choices.filter({ hasText: 'Initial addition.' }).getByRole('checkbox').check();
  await panel.getByRole('button', { name: /Review restoration/ }).click();
  await expect(panel.locator('.latex-version-confirm')).not.toContainText('New peer text.');
  await button(panel, 'Confirm restore').click();
  await expect(history).toBeHidden();
  await expect(page.locator('.cm-content')).toContainText(markers[2] + later);
  expect(versions).toHaveLength(5);
  expect(state.unexpectedWrites).toEqual([]);
});

test('a long cloud restore keeps exceptions on other pages and previews whole numbers', async ({ page, historyFixture }) => {
  const { history, saveVersion, open, versions, state } = historyFixture;
  const text = (alpha, beta) => Array.from({ length: 17 }, (_, i) =>
    'Paragraph ' + (i + 1) + '\n' + 'Alpha ' + alpha(i) + ' and beta ' + beta(i) + '.').join('\n');
  await saveVersion(text(() => 10, () => 20), true);
  await saveVersion(text(() => 11, () => 21), true);
  await open();
  await button(history, 'Restore selected changes').click();
  const panel = history.locator('.latex-cloud-history-content');
  const number = panel.locator('.pagination input');
  async function visit(index) {
    await number.fill(String(index));
    await number.press('Enter');
    await expect(number).toHaveValue(String(index));
  }
  const parts = panel.locator('.latex-version-fragment');
  await expect(parts).toHaveCount(16);
  await expect(parts.first().locator('code')).toHaveText(['11', '10']);
  await expect(parts.nth(1).locator('code')).toHaveText(['21', '20']);
  await button(panel, 'Select all').click();
  await visit(3);
  await expect(parts).toHaveCount(2);
  await parts.first().getByRole('checkbox').uncheck();
  await visit(1);
  await parts.nth(1).getByRole('checkbox').uncheck();
  await panel.getByRole('button', { name: /Review restoration/ }).click();
  const excerpts = panel.locator('.latex-restore-excerpt');
  await expect(excerpts.first().locator('code')).toHaveText(['11', '10']);
  await visit(3);
  await expect(excerpts).toHaveCount(1);
  await expect(excerpts.first().locator('code')).toHaveText(['21', '20']);
  await button(panel, 'Back to differences').click();
  await expect(number).toHaveValue('1');
  await expect(parts.nth(1).getByRole('checkbox')).not.toBeChecked();
  await visit(3);
  await expect(parts.first().getByRole('checkbox')).not.toBeChecked();
  await panel.getByRole('button', { name: /Review restoration/ }).click();
  await button(panel, 'Confirm restore').click();
  await expect(history).toBeHidden();
  const expected = text(i => i === 16 ? 11 : 10, i => i === 0 ? 21 : 20);
  await expect.poll(() => page.locator('.cm-content').evaluate(node => node.cmTile.root.view.state.doc.toString())).toContain(expected);
  expect(versions).toHaveLength(5);
  expect(state.unexpectedWrites).toEqual([]);
});

test('file switches and review paging stay on the intended source and selected lines', async ({ page, historyFixture }) => {
  const { history, saveVersion, open, state } = historyFixture;
  const sections = (label, count) => Array.from({ length: 20 }, (_, i) =>
    label + ' ' + (i + 1) + '\nSample ' + count(i) + '.').join('\n');
  await saveVersion(sections('Section', () => 12), true, sections('Reference', () => 10));
  await saveVersion(sections('Section', () => 57), true, sections('Reference', () => 86));
  await open();
  await button(history, 'Restore selected changes').click();
  const panel = history.locator('.latex-cloud-history-content');
  const file = panel.getByRole('combobox', { name: 'Changed files' });
  const pager = panel.locator('.pagination input');
  async function except(index) {
    await pager.fill(String(index));
    await pager.press('Enter');
    await expect(pager).toHaveValue(String(index));
    await panel.locator('.latex-version-hunk').first().getByRole('checkbox').uncheck();
  }
  await button(panel, 'Select all').click();
  await except(2);
  await file.selectOption('refs.bib');
  await except(3);
  for (const [path, index] of [['main.tex', '2'], ['refs.bib', '3']]) {
    await file.selectOption(path);
    await expect(pager).toHaveValue(index);
    await expect(panel.locator('.latex-version-hunk').first().getByRole('checkbox')).not.toBeChecked();
  }
  await panel.getByRole('button', { name: /Review restoration/ }).click();
  const refs = panel.getByRole('listitem', { name: 'refs.bib' });
  const next = button(refs, 'Next items page');
  await next.click();
  await expect(refs.locator('.pagination input')).toHaveValue('2');
  await expect(refs.locator('strong')).toBeInViewport();
  await expect(next).toBeInViewport();
  await expect(refs.locator('.latex-restore-line > span').first()).toHaveText('Current line 18');
  await expect(refs.locator('.latex-restore-line code').first()).toHaveText('Sample 86.');
  await button(panel, 'Confirm restore').click();
  await expect(history).toBeHidden();
  const source = () => page.locator('.latex-source .cm-content').evaluate(node => node.cmTile.root.view.state.doc.toString());
  await expect.poll(source).toContain(sections('Section', i => i === 8 ? 57 : 12));
  await page.locator('.latex-file-row').filter({ hasText: 'refs.bib' }).click();
  await expect.poll(source).toBe(sections('Reference', i => i === 16 ? 86 : 10));
  expect(state.unexpectedWrites).toEqual([]);
});

test('a released save notice never silently selects another download', async ({ page, historyFixture }) => {
  const { history, saveVersion, releaseOlderVersion, verifyHead } = historyFixture;
  await saveVersion('Another author saved this line.', true);
  const view = button(page.locator('[data-room-notice="version"]'), 'View');
  await view.focus();
  await saveVersion('Newer work from my other tab.');
  await releaseOlderVersion(4);
  await view.click();
  const rows = history.locator('.latex-cloud-history-rows button');
  await expect(rows).toHaveCount(4);
  await expect(history.locator('[aria-pressed=true]')).toHaveCount(0);
  await expect(history.locator('.latex-cloud-history-downloads')).toHaveCount(0);
  await expect(button(history, 'Compare saved versions')).toHaveCount(0);
  await expect(history.getByRole('status').filter({ hasText: 'Version 4' })).toBeVisible();
  await rows.first().click();
  await expect(button(history, 'Download source ZIP for version 5')).toBeEnabled();
  await verifyHead();
});

test('keeps a signed saved timeline usable while its author directory is temporarily unavailable', async ({ historyFixture }, evidence) => {
  const { history, state, open, versions, verifyHead } = historyFixture;
  const rows = history.locator('.latex-cloud-history-rows li');
  state.nextActors = 'temporary';
  await open();
  const alert = history.getByRole('alert');
  await expect(alert).toBeVisible();
  expect(await alert.textContent()).toBe('The account service is temporarily unavailable. Try again.');
  await expect(rows).toHaveCount(3);
  await expect(history.getByRole('combobox', { name: 'From version' })).toHaveValue(versions[1].snapshotId);
  expect(state.actors).toEqual([503]);
  expect(state.snapshots).toEqual([]);

  await button(history, 'Refresh saved versions').click();
  const actors = history.getByRole('combobox', { name: 'Saved by', exact: true });
  await expect(actors).toBeEnabled();
  await expect(actors.locator('option')).toContainText(['Everyone', 'History owner']);
  await expect(history.getByRole('alert')).toHaveCount(0);
  expect(state.actors).toEqual([503, 200]);
  await history.getByRole('combobox', { name: 'From version' }).selectOption(versions[0].snapshotId);
  await button(history, 'Compare saved versions').click();
  const comparison = history.getByRole('region', { name: 'Version comparison', exact: true });
  await expect(comparison).toContainText(markers[0]);
  await expect(comparison).toContainText(markers[2]);
  expect(state.snapshots.toSorted((left, right) => left.revision - right.revision)).toEqual([0, 2].map(i => ({
    revision: i + 1, status: 200, sha256: versions[i].digest,
  })));

  state.nextActors = 'editor';
  await button(history, 'Refresh saved versions').click();
  await expect(history.getByRole('alert')).toHaveText('Could not read or download saved versions. Check your project access and try again.');
  await expect(rows).toHaveCount(0);
  await expect(actors).toHaveCount(0);
  await expect(button(history, 'Compare saved versions')).toHaveCount(0);
  expect(state.actors).toEqual([503, 200, 404]);
  await verifyHead();
  await evidence.attach('signed-history-read-statuses', { body: JSON.stringify({ actors: state.actors, snapshots: state.snapshots }),
    contentType: 'application/json' });
});

for (const switched of [true, false]) {
  test(`a refocused history ZIP checks the ${switched ? 'changed' : 'unchanged'} account before the profile refresh finishes`,
    async ({ page, historyFixture }) => {
      const { history, state, open, versions, verifyHead } = historyFixture;
      const downloads = [];
      page.on('download', value => downloads.push(value.suggestedFilename()));
      await open();
      await history.getByRole('combobox', { name: 'From version' }).selectOption(versions[0].snapshotId);
      state.holdZipCheck = true;
      await button(history, 'Download source ZIP for version 1').click();
      await expect.poll(() => state.zipSessionStatus).toBe(200);
      expect(state.snapshots).toEqual([{ revision: 1, status: 200, sha256: versions[0].digest }]);

      // The browser missed the session notice. The old owner's successful
      // version check arrives before the foreground profile reads complete.
      state.foreground = { switched, release: Promise.withResolvers() };
      try {
        await page.evaluate(() => {
          window.dispatchEvent(new Event('blur'));
          window.dispatchEvent(new Event('focus'));
        });
        await expect.poll(() => state.foreground.status).toBe(200);
        state.released.resolve();
        await expect.poll(async () => downloads.length > 0 || await history.getByRole('alert').count() > 0).toBe(true);
        expect(downloads).toHaveLength(switched ? 0 : 1);
        if (switched) await expect(history.getByRole('alert')).toContainText('Check your project access');
        else expect(downloads[0]).toMatch(/v1\.zip$/u);
        await verifyHead();
      } finally { state.foreground.release.resolve(); }
      if (switched) await expect(history).toBeHidden();
    });
}

test('refuses a saved source ZIP when a retained version is released during preparation', async ({ page, historyFixture }, evidence) => {
  const { history, state, open, versions, verifyHead, releaseOlderVersion } = historyFixture;
  const downloaded = [];
  page.on('download', value => downloaded.push(value.suggestedFilename()));
  await open();
  await history.getByRole('combobox', { name: 'From version' }).selectOption(versions[0].snapshotId);
  state.holdZipSession = true;
  try {
    await button(history, 'Download source ZIP for version 1').click();
    await expect.poll(() => state.snapshots.length).toBe(1);
    await expect.poll(() => state.zipSessionStatus).toBe(200);
    expect(state.snapshots).toEqual([{ revision: 1, status: 200, sha256: versions[0].digest }]);
    await releaseOlderVersion();
  } finally { state.released.resolve(); }

  // Wait for either outcome so the old code fails on actual delivery instead of timing out.
  await expect.poll(async () => downloaded.length ? 'download' : await history.getByRole('alert').count() ? 'refusal' : 'working')
    .not.toBe('working');
  expect(downloaded).toEqual([]);
  await expect(history.getByRole('alert')).toHaveText('This version is unavailable. Refresh saved versions and try again.');
  await verifyHead();
  await evidence.attach('signed-zip-release', { body: JSON.stringify({ sourceReads: state.snapshots, downloaded }),
    contentType: 'application/json' });
});
