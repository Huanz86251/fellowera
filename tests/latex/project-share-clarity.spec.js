import { expect, test } from '@playwright/test';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { workspaceAccountMessages } from '../../src/app/workspace-account-copy.js';
import { putProject } from '../../src/latex/project.js';

const api = '/api/latex';
const project = { id: 'share-manuscript', title: 'Confirmed manuscript', role: 'owner', revision: 2,
  format: 'yjs-v1', committedAt: '2026-12-01T10:20:00.000Z' };
const path = api + '/projects/' + project.id;
const savedAt = '2026-12-01T10:30:00.000Z';
const original = '\\documentclass{article}\n\\begin{document}\nContents of confirmed version two.\n\\end{document}\n';
const unpublished = '% New working edit\n';
const owner = 'c'.repeat(43);
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Uses the private account workbench.');
test.use({ serviceWorkers: 'block' });

test('rechecks an interrupted named invitation before offering acceptance', async ({ page }) => {
  const token = 'fe_invite_' + 'A'.repeat(43);
  const calls = [];
  let resume;
  const ready = new Promise(resolve => { resume = resolve; });
  await page.route('**' + api + '/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === api + '/auth/session') {
      return route.fulfill({ json: { signedIn: true, checkpointOwner: owner, invitationPreviewEnabled: true } });
    }
    expect(pathname).toBe(api + '/invitations/accept');
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    calls.push(request.postDataJSON());
    expect(calls.at(-1)).toEqual({ token, action: 'preview' });
    if (calls.length === 1) return route.fulfill({ status: 503, json: { error: 'temporarily-unavailable' } });
    await ready;
    return route.fulfill({ json: { role: 'viewer', projectTitle: 'Saltmarsh field notes', inviterName: 'Taylor' } });
  });
  await page.goto('latex/?lang=en&view=invite#project-invite=' + token);
  const dialog = page.getByRole('dialog', { name: 'Project invitation', exact: true });
  const accept = button(dialog, 'Accept project invitation');
  const retry = button(dialog, 'Retry');
  await expect(dialog.getByRole('alert')).toContainText('Could not confirm the invitation operation.');
  await expect(accept).toHaveCount(0);
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(retry).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect.poll(() => calls.length).toBe(2);
  resume();
  await expect(dialog.getByRole('heading', { name: 'Saltmarsh field notes' })).toBeVisible();
  await expect(dialog.getByText('Taylor', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Viewer', { exact: true })).toBeVisible();
  await expect(accept).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(calls).toEqual([{ token, action: 'preview' }, { token, action: 'preview' }]);
});

for (const [previewEnabled, role] of [[true, 'editor'], [false, 'editor'], [false, 'viewer']]) {
  const description = (previewEnabled ? 'named' : 'legacy') + ' signed invitation' + (role === 'viewer' ? ' as a viewer' : '');
  test('keeps the current draft while accepting a ' + description, async ({ page }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => { throw new DOMException('Local project storage is blocked', 'InvalidStateError'); };
    });
    const invited = { ...project, id: '48faa7ee-442b-4dac-9b54-6ed464da28bd', role,
      title: previewEnabled ? 'Manuscript shared for review' : undefined };
    const inviter = 'Fixture project owner';
    const token = 'fe_invite_' + 'A'.repeat(43);
    const posts = [];
    let accepted = false;
    let reviewReads = 0;
    let rooms = 0;
    await page.routeWebSocket('**' + api + '/rooms/**', socket => {
      rooms++;
      socket.close();
    });
    await page.route('**' + api + '/**', route => {
      const request = route.request();
      const { pathname, searchParams } = new URL(request.url());
      if (pathname === api + '/auth/session') {
        const advertise = previewEnabled && searchParams.get('include') === 'checkpoint-owner';
        return route.fulfill({ json: { signedIn: true, checkpointOwner: owner, emailEnabled: true,
          ...(advertise && { invitationPreviewEnabled: true }) } });
      }
      if (pathname === api + '/projects') {
        expect(request.method()).toBe('GET');
        return route.fulfill({ json: { projects: accepted ? [invited] : [], hasMore: false } });
      }
      if (pathname === api + '/invitations/accept') {
        expect(request.method()).toBe('POST');
        expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
        const body = request.postDataJSON();
        posts.push(body);
        if (body.action === 'preview') {
          expect(previewEnabled).toBe(true);
          expect(body).toEqual({ token, action: 'preview' });
          return route.fulfill({ json: { projectTitle: invited.title, inviterName: inviter, role: invited.role } });
        }
        expect(body).toEqual({ token });
        accepted = true;
        return route.fulfill({ json: { projectId: invited.id, role: invited.role, status: 'joined' } });
      }
      if (role === 'viewer' && pathname === api + '/projects/' + invited.id + '/review') {
        expect(accepted).toBe(true);
        expect(request.method()).toBe('GET');
        expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
        reviewReads++;
        return route.fulfill({ json: { events: [], hasMore: false } });
      }
      throw new Error('Unexpected invitation request ' + request.method() + ' ' + pathname);
    });
    await page.goto('latex/?lang=en');
    const retainedText = 'Original local draft remains open.';
    await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
      name: 'Original draft.tex', mimeType: 'text/plain',
      buffer: Buffer.from('\\documentclass{article}\n\\begin{document}\n' + retainedText + '\n\\end{document}\n'),
    });
    const editor = page.locator('.cm-content');
    await expect(editor).toContainText(retainedText);
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'unavailable');
    await page.evaluate(value => { location.hash = 'project-invite=' + value; }, token);
    const dialog = page.getByRole('dialog', { name: 'Project invitation', exact: true });
    const accept = button(dialog, 'Accept project invitation');
    await expect(accept).toBeVisible();
    await expect(dialog.getByText('Sign in and verify the invited email address to join.', { exact: true })).toHaveCount(0);
    if (previewEnabled) {
      await expect(dialog.getByRole('heading', { name: invited.title, exact: true })).toBeVisible();
      await expect(dialog.getByText(inviter, { exact: true })).toBeVisible();
      await expect(dialog.getByText('Editor', { exact: true })).toBeVisible();
      await expect(dialog.getByText('You’re signed in with the invited account.', { exact: true })).toBeVisible();
    } else {
      await expect(dialog.getByText('You’re signed in. Accept this invitation to join the project.', { exact: true })).toBeVisible();
    }
    expect(posts).toEqual(previewEnabled ? [{ token, action: 'preview' }] : []);
    expect(accepted).toBe(false);
    if (role === 'viewer') await accept.press('Enter');
    else await accept.click();
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    await expect(catalog.getByRole('status').filter({ hasText: 'You joined the project.' })).toHaveText(
      previewEnabled ? 'You joined the project. ' + invited.title : 'You joined the project.');
    await expect(catalog.getByRole('alert')).toContainText('Save the current local draft before switching projects');
    if (!previewEnabled) await expect(catalog.getByText('Shared project', { exact: true })).toBeVisible();
    await expect(catalog).not.toContainText(invited.id);
    const primary = role === 'viewer' ? 'View cloud review' : 'Open online';
    await expect(catalog.locator('button:focus')).toHaveText(primary, { timeout: 7_000 });
    await expect(button(catalog, 'Continue online')).toHaveCount(0);
    await expect(button(catalog, 'Share project')).toHaveCount(0);
    if (role === 'editor') {
      const row = catalog.getByRole('listitem').filter({ has: button(page, 'Open online') });
      await expect(row.getByText('Only the owner can invite people.', { exact: true })).toBeVisible();
    }
    if (role === 'viewer') {
      await expect(button(catalog, 'Open online')).toHaveCount(0);
      await page.keyboard.press('Tab');
      await expect(button(catalog, 'MCP')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(button(catalog, 'Open a local copy')).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(button(catalog, 'MCP')).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(button(catalog, 'View cloud review')).toBeFocused();
      expect(reviewReads).toBe(0);
      await page.keyboard.press('Enter');
      const review = page.getByRole('dialog', { name: 'View cloud review', exact: true });
      await expect(review.getByText('No cloud comments yet.', { exact: true })).toBeVisible();
      expect(reviewReads).toBe(1);
      await expect(review.locator('.latex-cloud-compose')).toHaveCount(0);
      const focusedHint = review.locator('[data-action-tooltip-active="true"]:focus');
      if (await focusedHint.count()) {
        await page.keyboard.press('Escape');
        await expect(focusedHint).toHaveCount(0);
        await expect(review).toBeVisible();
      }
      await page.keyboard.press('Escape');
      await expect(review).toHaveCount(0);
      await expect(button(catalog, 'View cloud review')).toBeFocused();
    }
    expect(rooms).toBe(0);
    await expect(editor).toContainText(retainedText);
    expect(posts).toEqual(previewEnabled ? [{ token, action: 'preview' }, { token }] : [{ token }]);
  });
}

function savedManuscript() {
  const doc = new Y.Doc();
  putProject(doc, { title: project.title, main: 'paper.tex', files: { 'paper.tex': original } });
  return doc;
}

for (const changesSession of [false, true]) {
  test(`accepts the exact saved viewer project ${changesSession ? 'and blocks a changed account before adoption' : 'and retains the previous local draft'}`, async ({ page }) => {
    const invited = { ...project, role: 'viewer' };
    const sibling = { ...project, id: 'other-available-project', title: 'Unrelated manuscript', role: 'editor' };
    const token = 'fe_invite_' + 'A'.repeat(43);
    const posts = [];
    const reads = [];
    let scopes = 0;
    let rooms = 0;
    const doc = savedManuscript();
    const saved = Buffer.from(Y.encodeStateAsUpdate(doc));
    doc.destroy();
    await page.routeWebSocket('**' + api + '/rooms/**', () => { rooms++; });
    await page.route('**' + api + '/**', route => {
      const request = route.request();
      const { pathname, searchParams } = new URL(request.url());
      if (pathname === api + '/auth/session') {
        const scope = searchParams.get('project');
        if (scope) {
          expect(scope).toBe(invited.id);
          scopes++;
          return route.fulfill({ json: { signedIn: true, checkpointOwner: changesSession && scopes === 2 ? 'd'.repeat(43) : owner } });
        }
        return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
      }
      if (pathname === api + '/invitations/accept') {
        expect(request.method()).toBe('POST');
        expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
        posts.push(request.postDataJSON());
        return route.fulfill({ json: { projectId: invited.id, role: 'editor', status: 'already-member' } });
      }
      expect(request.method()).toBe('GET');
      reads.push(pathname);
      if (pathname === api + '/projects') return route.fulfill({ json: { projects: [sibling], hasMore: true } });
      if (pathname === path) return route.fulfill({ json: invited });
      if (pathname === path + '/snapshot') {
        expect(request.headers()['x-strata-expected-revision']).toBe(String(invited.revision));
        return route.fulfill({ body: saved, headers: {
          'Content-Type': 'application/vnd.strata.yjs-update', 'X-Strata-Project-Revision': String(invited.revision),
          'Access-Control-Expose-Headers': 'X-Strata-Project-Revision',
        } });
      }
      throw new Error('Unexpected viewer invitation request ' + pathname);
    });

    await page.goto('latex/?lang=en');
    const originalTitle = 'Personal laboratory draft';
    await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
      name: originalTitle + '.tex', mimeType: 'text/plain', buffer: Buffer.from(original),
    });
    const editor = page.locator('.cm-content');
    await expect(editor).toContainText('Contents of confirmed version two.');
    await editor.press('Control+Home');
    const retained = '% Do not replace this working source';
    await page.keyboard.insertText(retained + '\n');
    await expect(editor).toContainText(retained);
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    const currentDraft = () => page.evaluate(() => sessionStorage.getItem('strata.latex.last.v1'));
    const draft = await currentDraft();
    expect(draft).toBeTruthy();
    await page.evaluate(value => { location.hash = 'project-invite=' + value; }, token);
    const dialog = page.getByRole('dialog', { name: 'Project invitation', exact: true });
    await button(dialog, 'Accept project invitation').click();
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    if (changesSession) {
      await expect(catalog.getByRole('alert')).toBeVisible();
      await expect(catalog.getByRole('status').filter({ hasText: 'You already have access to this project.' })).toContainText(invited.title);
      await expect(editor).toContainText(retained);
      expect(await currentDraft()).toBe(draft);
    } else {
      await expect(catalog).toHaveCount(0);
      await expect(page.getByRole('status').filter({ hasText: 'You already have access to this project.' })).toContainText(invited.title);
      await expect(editor).not.toContainText(retained);
      await expect(editor).toContainText('Contents of confirmed version two.');
      expect(await currentDraft()).not.toBe(draft);
      await button(page, 'Open project list').click();
      await button(page.getByRole('dialog', { name: 'LaTeX projects', exact: true }), originalTitle).click();
      await expect(editor).toContainText(retained);
      expect(await currentDraft()).toBe(draft);
    }
    expect(reads).toEqual([api + '/projects', path, path + '/snapshot']);
    expect(posts).toEqual([{ token }]);
    expect(scopes).toBe(2);
    expect(rooms).toBe(0);
  });
}

const pendingSave = 'Access is unchanged. Save the latest edits to the cloud, then try again.';
const reopenCopy = 'Use the original share link or access code to reopen this project.';

for (const [locale, missingAccess, instruction] of [
  ['en', 401, reopenCopy],
  ['de', 404, 'Öffnen Sie dieses Projekt erneut mit dem ursprünglichen Freigabelink oder Zugangscode.'],
  ['zh-hant', 401, '請使用原本的分享連結或存取碼重新開啟此專案。'],
]) {
  test(`reopens a shared project after the browser lease expires (${locale})`, async ({ page, baseURL }) => {
    const t = key => workspaceAccountMessages(locale)[key] ?? key;
    const shared = { ...project, role: 'viewer', sharedAccess: true };
    const token = 'fe_share_' + 'G'.repeat(43);
    const expired = 'fe_share_' + 'H'.repeat(43);
    const blocked = 'fe_share_' + 'B'.repeat(43);
    const password = 'Synthetic project password';
    const title = 'My local manuscript remains open.';
    const posts = [];
    const reads = [];
    let admitted = false;
    await page.route('**' + api + '/**', async route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: false } });
      if (pathname === path) {
        expect(request.method()).toBe('GET');
        reads.push(admitted ? 200 : missingAccess);
        return admitted ? route.fulfill({ json: shared }) : route.fulfill({ status: missingAccess,
          json: { error: missingAccess === 401 ? 'sign-in-required' : 'not-found' } });
      }
      if (pathname === api + '/project-access/redeem') {
        expect(request.method()).toBe('POST');
        const body = request.postDataJSON();
        posts.push(body);
        if (body.token === blocked) return route.fulfill({ status: 503, json: { error: 'working-draft-busy' } });
        if (body.token === expired) return route.fulfill({ status: 410, json: { error: 'share-unavailable' } });
        expect(body.token).toBe(token);
        if (body.password !== password) return route.fulfill({ status: 403, json: { error: 'share-password-required' } });
        admitted = true;
        return route.fulfill({ json: { projectId: shared.id, role: shared.role, expiresAt: Date.now() + 14_400_000 } });
      }
      throw new Error('Unexpected sharing request ' + request.method() + ' ' + pathname);
    });
    const originalLink = new URL('latex/', baseURL);
    if (locale !== 'en') originalLink.searchParams.set('lang', locale);
    originalLink.hash = 'project-share=' + token;
    const editor = page.locator('.cm-content');
    if (locale === 'en') {
      await page.goto('latex/');
      await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
        name: 'Retained draft.tex', mimeType: 'text/plain', buffer: Buffer.from(title),
      });
      await expect(editor).toContainText(title);
      await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
      await page.evaluate(hash => { location.hash = hash; }, originalLink.hash);
    } else await page.goto(originalLink.href);
    const dialog = page.getByRole('dialog', { name: t('Shared project'), exact: true });
    const paste = dialog.getByRole('textbox', { name: t('Share link or access code'), exact: true });
    const pwd = dialog.getByLabel(t('Project password'), { exact: true });
    const submit = button(dialog, t('Open shared project'));
    const heading = dialog.getByRole('heading', { name: shared.title, exact: true });
    async function authorizeLink() {
      await submit.click();
      await expect(pwd).toBeFocused();
      await pwd.fill(password);
      await submit.click();
      await expect(heading).toBeVisible();
    }
    if (locale === 'en') await expect(editor).toContainText(title); // In-place link keeps the already open draft.
    await authorizeLink();
    const sanitized = new URL(page.url());
    expect([sanitized.searchParams.get('view'), sanitized.searchParams.get('project'), sanitized.hash]).toEqual(['shared', shared.id, '']);
    await page.reload();
    await expect(heading).toBeVisible();
    expect(posts).toHaveLength(2);

    admitted = false;
    await page.reload();
    await expect(dialog.getByText(instruction, { exact: true })).toBeVisible();
    await expect(paste).toBeFocused();
    expect(posts).toHaveLength(2);
    if (locale === 'en') {
      await expect(editor).toHaveCount(0);
      await paste.fill('Not a share code');
      await submit.click();
      await expect(dialog.getByRole('alert')).toHaveText(t('Enter a valid FellowEra share link or access code.'));
      expect(posts).toHaveLength(2);
      await paste.fill(expired);
      await submit.click();
      await expect(dialog.getByRole('alert')).toHaveText(t('Could not open this shared project. Ask the project owner for a new link.'));
      await expect(paste).toBeVisible();
      await expect(heading).toHaveCount(0);
      expect(posts).toHaveLength(3);
      await paste.fill(blocked);
      await submit.click();
      await expect(dialog.getByRole('alert')).toHaveText(pendingSave);
      await expect(paste).toHaveValue(blocked);
      expect(posts).toHaveLength(4);
    }
    await paste.fill(locale === 'zh-hant' ? token : originalLink.href);
    await authorizeLink();
    expect(posts.slice(-2)).toEqual([{ token, password: '' }, { token, password }]);
    await page.reload();
    await expect(heading).toBeVisible();
    expect(reads).toEqual([200, 200, missingAccess, 200, 200]);
    expect(posts).toHaveLength(locale === 'en' ? 6 : 4);
    expect(new URL(page.url()).hash).toBe('');
    expect(await page.evaluate(secret => !JSON.stringify([history.state, Object.entries(localStorage), Object.entries(sessionStorage)]).includes(secret), token)).toBe(true);
    if (locale === 'en') await expect(editor).toHaveCount(0);
  });
}

test('shows link expiry, valid browser sessions and confirms one named link while saving a viewer version explicitly', async ({ page }) => {
  const expiresAt = Date.now() + 3_600_000;
  const firstLink = { id: 'a1a1a1a1-1111-4111-8111-aaaaaaaaaaaa', token: 'fe_share_' + 'A'.repeat(43),
    role: 'editor', activeSessions: 1, expiresAt };
  const targetLink = { id: 'b2b2b2b2-2222-4222-8222-bbbbbbbbbbbb', token: 'fe_share_' + 'B'.repeat(42) + 'A',
    role: 'editor', activeSessions: 2, expiresAt };
  let links = [firstLink, targetLink];
  let confirmedVersion = { revision: project.revision, committedAt: project.committedAt };
  const revocations = [];
  const saves = [];
  let accessReads = 0;
  let failReadback = true;
  let rejectedOperation;
  const doc = savedManuscript();
  const initial = encoding.createEncoder();
  encoding.writeVarUint(initial, 0);
  sync.writeSyncStep2(initial, doc);
  doc.destroy();
  await page.routeWebSocket('**' + api + '/rooms/' + project.id, (socket) => {
    socket.send(Buffer.from(encoding.toUint8Array(initial)));
    socket.onMessage((message) => {
      if (message.toString() === 'Strata/checkpoint-v1') {
        socket.send(JSON.stringify({ type: 'checkpoint-ready', version: 1, roomEpoch: 'share-owner-room',
          revision: project.revision, checkpointOwner: owner }));
      } else if (typeof message === 'string') {
        const request = JSON.parse(message);
        expect(request).toMatchObject({ type: 'checkpoint', roomEpoch: 'share-owner-room', expectedRevision: 2 });
        if (!rejectedOperation) {
          rejectedOperation = request.operationId;
          socket.send(JSON.stringify({ type: 'checkpoint-result', version: 1, roomEpoch: 'share-owner-room',
            operationId: request.operationId, clientGeneration: request.clientGeneration, generation: 1,
            status: 409, error: 'snapshot-head-not-covered' }));
          return;
        }
        expect(request.operationId).not.toBe(rejectedOperation);
        saves.push(request.operationId);
        confirmedVersion = { revision: 3, committedAt: savedAt };
        socket.send(JSON.stringify({ type: 'checkpoint-result', version: 1, roomEpoch: 'share-owner-room',
          operationId: request.operationId, clientGeneration: request.clientGeneration, generation: 1, status: 200,
          receipt: { status: 'committed', projectId: project.id, snapshotRevision: 3, headRevision: 3 } }));
      }
    });
  });
  await page.route('**' + api + '/**', (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
    if (pathname === api + '/projects') return route.fulfill({ json: { projects: [project], hasMore: false } });
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    if (pathname === path + '/membership' && request.method() === 'GET') {
      expect(new URL(request.url()).search).toBe('?include=room-access');
      return route.fulfill({ json: { version: 1, recoveryReadOnly: false } });
    }
    if (pathname === path + '/review-inbox' && request.method() === 'GET') return route.fulfill({ json: { taskIds: [] } });
    if (pathname === path + '/invitations' && request.method() === 'GET') return route.fulfill({ json: { invitations: [] } });
    if (pathname === path + '/sharing' && request.method() === 'GET') {
      accessReads++;
      if (saves.length && failReadback) {
        // A failed receipt read must not be treated as a failed write.
        failReadback = false;
        return route.fulfill({ status: 200, json: { members: null } });
      }
      return route.fulfill({ json: { confirmedVersion, links, members: [{ id: 'fixture-owner', role: 'owner' }] } });
    }
    if (pathname.startsWith(path + '/sharing/') && request.method() === 'DELETE') {
      const id = pathname.split('/').at(-1);
      revocations.push(id);
      if (revocations.length === 1) return route.fulfill({ status: 503, json: { error: 'working-draft-busy' } });
      links = links.filter((link) => link.id !== id);
      return route.fulfill({ status: 204 });
    }
    throw new Error('Unexpected owner request ' + request.method() + ' ' + pathname);
  });

  await page.goto('latex/?view=account&lang=en');
  await button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'Open online').click();
  await expect(page.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
  const source = page.locator('.cm-content');
  await source.click();
  await source.press('Control+Home');
  await page.keyboard.insertText(unpublished);
  await expect(source).toContainText('New working edit');
  await page.locator('.latex-cloud-share-trigger').click();
  const sharing = page.getByRole('dialog', { name: 'Share project', exact: true });
  await expect(sharing.getByText('Viewers see version 2', { exact: false })).toBeVisible();
  await expect(sharing.locator('time[datetime="' + project.committedAt + '"]')).toHaveText(/^Saved /);
  await expect(button(sharing, 'Refresh access')).toHaveCount(0);
  await expect(button(sharing, 'Check cloud save')).toHaveCount(0);
  await expect(button(sharing, 'Save cloud version')).toBeEnabled();
  expect(saves).toHaveLength(0);
  await sharing.getByText('Direct access links', { exact: true }).click();
  const unaffected = sharing.getByRole('listitem').filter({ hasText: 'A1A1A1A1' });
  const target = sharing.getByRole('listitem').filter({ hasText: 'B2B2B2B2' });
  await expect(target.getByText('Browser sessions: 2', { exact: true })).toBeVisible();
  await expect(target.getByText(/^Expires /)).toBeVisible();
  await expect(sharing.getByText('including idle browsers.', { exact: false })).toBeVisible();
  links = [firstLink, { ...targetLink, activeSessions: 1 }];
  await button(sharing, 'Refresh session counts').click();
  await expect(target.getByText('Browser sessions: 1', { exact: true })).toBeVisible();

  await button(target, 'Revoke link').click();
  const confirmation = target.getByRole('group', { name: 'Revoke link B2B2B2B2?', exact: true });
  await expect(button(confirmation, 'Cancel')).toBeFocused();
  await expect(confirmation.getByText('Revoking this link ends access for every browser using it.')).toBeVisible();
  expect(revocations).toEqual([]);
  await button(confirmation, 'Cancel').click();
  await expect(confirmation).toHaveCount(0);
  await expect(button(target, 'Revoke link')).toBeFocused();
  expect(revocations).toEqual([]);
  await button(target, 'Revoke link').click();
  await button(confirmation, 'Confirm revocation').click();
  await expect(sharing.getByRole('alert')).toHaveText(pendingSave);
  await expect(confirmation).toBeVisible();
  expect(revocations).toEqual([targetLink.id]);
  await button(confirmation, 'Confirm revocation').click();
  await expect(target).toHaveCount(0);
  await expect(unaffected).toBeVisible();
  expect(revocations).toEqual([targetLink.id, targetLink.id]);

  await button(sharing, 'Save cloud version').click();
  const warning = 'Not saved to the cloud. This draft is missing edits. Check the shared project before retrying.';
  await expect(sharing.getByRole('alert')).toHaveText(warning, { timeout: 5000 });
  await expect(sharing.getByText('Viewers see version 2', { exact: false })).toBeVisible();
  await expect(page.locator('[data-header-save-status]')).toHaveAttribute('data-state', 'unsaved');
  await expect(page.locator('[data-cloud-save="head-not-covered"]')).toContainText(warning);
  await expect(source).toContainText('New working edit');
  expect(saves).toHaveLength(0);

  await button(sharing, 'Save cloud version').click();
  await expect(sharing.getByRole('alert')).toHaveText('Could not confirm access. Try again.');
  await expect(sharing.locator('.latex-sharing-version')).toHaveCount(0);
  await expect(button(sharing, 'Save cloud version')).toHaveCount(0);
  await button(sharing, 'Refresh access').click();
  await expect(sharing.getByText('Viewers see version 3', { exact: false })).toBeVisible();
  await expect(button(sharing, 'Refresh access')).toHaveCount(0);
  await expect(button(sharing, 'Save cloud version')).toHaveCount(0);
  await expect(sharing.locator('time[datetime="' + savedAt + '"]')).toHaveText(/^Saved /);
  expect(saves).toHaveLength(1);
  expect(accessReads).toBe(4);
  await expect(source).toContainText('New working edit');
});

test('reconciles a member role change after an interrupted response without repeating the write', async ({ page }) => {
  const invited = { id: 'recipient', displayName: 'Invited researcher', role: 'editor', removalId: 'a'.repeat(43) };
  const confirmedVersion = { revision: project.revision, committedAt: project.committedAt };
  const doc = savedManuscript();
  const initial = encoding.createEncoder();
  encoding.writeVarUint(initial, 0);
  sync.writeSyncStep2(initial, doc);
  doc.destroy();
  let member = invited;
  let editingEnabled = false;
  let loseNextRead = false;
  const edits = [];
  await page.routeWebSocket('**' + api + '/rooms/' + project.id, socket => {
    socket.send(Buffer.from(encoding.toUint8Array(initial)));
    socket.onMessage(message => {
      if (message.toString() === 'Strata/checkpoint-v1') socket.send(JSON.stringify({ type: 'checkpoint-ready',
        version: 1, roomEpoch: 'share-member-role', revision: project.revision, checkpointOwner: owner }));
    });
  });
  await page.route('**' + api + '/**', route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
    if (pathname === api + '/projects') return route.fulfill({ json: { projects: [project], hasMore: false } });
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    if (pathname === path + '/review-inbox') return route.fulfill({ json: { taskIds: [] } });
    if (pathname === path + '/invitations') return route.fulfill({ json: { invitations: [] } });
    if (pathname === path + '/sharing') {
      expect(request.method()).toBe('GET');
      if (loseNextRead) {
        loseNextRead = false;
        return route.abort('failed');
      }
      return route.fulfill({ json: { confirmedVersion, links: [], members: [member],
        ...(editingEnabled && { memberRoleEditingEnabled: true }) } });
    }
    expect(pathname).toBe(path + '/sharing/members/' + invited.removalId);
    expect(request.method()).toBe('PATCH');
    edits.push(request.postDataJSON());
    if (edits.length === 1) return route.fulfill({ status: 503, json: { error: 'working-draft-busy' } });
    member = { ...invited, role: 'viewer', removalId: 'b'.repeat(42) + 'A' };
    loseNextRead = true;
    return route.abort('failed');
  });

  await page.goto('latex/?view=account&lang=en');
  await button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'Open online').click();
  await expect(page.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
  await page.locator('.latex-cloud-share-trigger').click();
  const sharing = page.getByRole('dialog', { name: 'Share project', exact: true });
  const row = sharing.locator('.latex-project-access-row').filter({ hasText: invited.displayName });
  const launch = button(row, 'Role · Invited researcher · Editor');
  await expect(row).toContainText('Editor');
  await expect(launch).toHaveCount(0);
  editingEnabled = true;
  await button(sharing, 'Close dialog').click();
  await page.locator('.latex-cloud-share-trigger').click();
  await launch.press('Enter');
  const group = row.getByRole('group', { name: 'Role', exact: true });
  const selection = group.getByRole('combobox', { name: 'Role', exact: true });
  await expect(selection).toBeFocused();
  await selection.press('Escape');
  await expect(group).toHaveCount(0);
  await expect(launch).toBeFocused();
  expect(edits).toEqual([]);
  await launch.press('Enter');
  await selection.selectOption('viewer');
  await button(group, 'Apply').click();
  await expect(sharing.getByRole('alert')).toHaveText(pendingSave);
  await expect(selection).toHaveValue('viewer');
  expect(edits).toEqual([{ role: 'viewer' }]);
  await button(group, 'Apply').click();
  await expect(sharing.getByRole('alert')).toBeVisible();
  expect(edits).toHaveLength(2);
  await button(group, 'Refresh access').click();
  await expect(button(row, 'Role · Invited researcher · Viewer')).toBeVisible();
  await expect(sharing.getByRole('heading', { name: 'People with access' })).toBeFocused();
  await expect(sharing.getByText('Viewers see version 2', { exact: false })).toBeVisible();
  expect(edits).toEqual([{ role: 'viewer' }, { role: 'viewer' }]);
});

test('shows the confirmed date before a viewer opens the saved copy at a mobile width', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 680 });
  const locale = workspaceAccountMessages('ar');
  const doc = savedManuscript();
  const saved = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  const requests = [];
  let rooms = 0;
  await page.routeWebSocket('**' + api + '/rooms/**', () => { rooms++; });
  await page.route('**' + api + '/**', (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: false } });
    requests.push([request.method(), pathname]);
    if (pathname === path) return route.fulfill({ json: { ...project, role: 'viewer', sharedAccess: true } });
    if (pathname === path + '/snapshot') {
      expect(request.headers()['x-strata-expected-revision']).toBe(String(project.revision));
      return route.fulfill({ body: saved, headers: {
        'Content-Type': 'application/vnd.strata.yjs-update',
        'X-Strata-Project-Revision': String(project.revision),
        'Access-Control-Expose-Headers': 'X-Strata-Project-Revision',
      } });
    }
    throw new Error('Unexpected viewer request ' + request.method() + ' ' + pathname);
  });
  await page.goto('latex/?view=shared&project=' + project.id + '&lang=ar');
  const sharing = page.getByRole('dialog', { name: locale['Shared project'], exact: true });
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const revision = new Intl.NumberFormat('ar').format(2);
  await expect(sharing.getByText(locale['Confirmed cloud version {revision}'].replace('{revision}', revision), { exact: false })).toBeVisible();
  await expect(sharing.locator('time[datetime="' + project.committedAt + '"]')).toBeVisible();
  await expect(sharing.getByText(locale['Viewers open the last confirmed cloud version. Working edits appear after an editor saves a new version.'],
    { exact: true })).toBeVisible();
  await expect(button(sharing, locale['Open online'])).toHaveCount(0);
  expect(requests).toEqual([['GET', path]]);
  await button(sharing, locale['Open a local copy']).click();
  await expect(page.locator('.cm-content')).toContainText('Contents of confirmed version two.');
  expect(rooms).toBe(0);
  expect(requests).toEqual([['GET', path], ['GET', path + '/snapshot']]);
});

test('starts one account catalog check when a dormant tab becomes visible', async ({ page }) => {
  await page.addInitScript(() => {
    window.accountTabDormant = true;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.accountTabDormant });
  });
  const started = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  const calls = [];
  await page.route('**' + api + '/**', async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    expect(request.method()).toBe('GET');
    if (pathname === api + '/auth/session') {
      if (searchParams.get('include') === 'account-profile') return route.fulfill({ json: { signedIn: true } });
      expect(searchParams.get('include')).toBe('checkpoint-owner');
      calls.push('session');
      started.resolve();
      await unblock.promise;
      return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
    }
    if (pathname === api + '/projects') {
      calls.push('projects');
      return route.fulfill({ json: { projects: [project], hasMore: false } });
    }
    throw new Error('Unexpected dormant catalog request ' + pathname);
  });
  try {
    await page.goto('latex/?view=account&lang=en');
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    await expect(catalog).toBeVisible();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(calls).toEqual([]);
    await expect(catalog.getByText(project.title, { exact: true })).toHaveCount(0);
    const foreground = () => page.evaluate(() => {
      window.accountTabDormant = false;
      for (let event = 0; event < 3; event++) document.dispatchEvent(new Event('visibilitychange'));
    });
    await foreground();
    await started.promise;
    await foreground();
    expect(calls).toEqual(['session']);
    unblock.resolve();
    await expect(catalog.getByText(project.title, { exact: true })).toBeVisible();
    await foreground();
    expect(calls).toEqual(['session', 'projects']);
  } finally { unblock.resolve(); }
});


test('rechecks pending invitations in an open catalog Share dialog and stops when no invitations remain', async ({ page }) => {
  const accepted = { id: 'reviewer-mail', email: 'study.editor@example.test', role: 'editor' };
  const removed = { id: 'removed-mail', email: 'study.viewer@example.test', role: 'viewer' };
  const expiresAt = Date.now() + 7 * 86_400_000;
  let pending = [accepted, removed].map(row => ({ ...row, expiresAt, token: 'fe_invite_' + 'A'.repeat(43) }));
  let members = [{ id: 'project-owner', displayName: 'Project owner', role: 'owner' }];
  const reads = [];
  await page.clock.install();
  await page.routeWebSocket('**' + api + '/rooms/**', () => {
    throw new Error('Catalog Share should not open a live room.');
  });
  await page.route('**' + api + '/**', route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    expect(request.method()).toBe('GET');
    if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
    if (pathname === api + '/projects') return route.fulfill({ json: { projects: [project], hasMore: false } });
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    if (pathname === path + '/invitations') {
      reads.push('invitations');
      return route.fulfill({ json: { invitations: pending } });
    }
    if (pathname === path + '/sharing') {
      reads.push('sharing');
      return route.fulfill({ json: { links: [], members } });
    }
    throw new Error('Unexpected catalog Share request ' + pathname);
  });
  await page.goto('latex/?view=account&lang=en');
  await button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'Share project').click();
  const share = page.getByRole('dialog', { name: 'Share project', exact: true });
  const pendingList = share.getByRole('region', { name: 'Pending invitations' });
  const update = share.getByRole('status').filter({ hasText: 'New project members' });
  await expect(pendingList.getByRole('listitem')).toHaveCount(2);
  await expect(share.getByText('Project owner', { exact: true })).toBeVisible();
  await expect(update).toHaveCount(0);
  const email = share.getByLabel('Invite by email', { exact: true });
  await email.fill('unsent@example.test');
  pending = [];
  members = [...members, { id: 'new-editor', displayName: 'Study editor', email: accepted.email, role: 'editor' }];

  await page.clock.fastForward(15_000);
  await expect(update).toContainText('Study editor');
  await expect(pendingList.getByText('No pending invitations.', { exact: true })).toBeVisible();
  await expect(share.locator('.latex-project-access').getByRole('listitem').filter({ hasText: 'Study editor' })).toContainText('Editor');
  await expect(update.getByRole('listitem')).toHaveCount(1);
  await expect(email).toBeFocused();
  await expect(email).toHaveValue('unsent@example.test');
  expect(reads.sort()).toEqual(['invitations', 'invitations', 'sharing', 'sharing']);
  await page.clock.fastForward(30_000);
  expect(reads).toHaveLength(4);
});

for (const focused of ['member', 'link', 'manual copy', 'email']) {
  test('keeps catalog Share focus when another tab removes access: ' + focused, async ({ page }) => {
    const expiry = Date.now() + 3_600_000;
    const ownerRow = { id: 'original-owner', role: 'owner', displayName: 'Project owner' };
    const member = { id: 'external-editor', role: 'editor', displayName: 'External editor', removalId: 'e'.repeat(43) };
    const link = { id: 'b2b2b2b2-2222-4222-8222-bbbbbbbbbbbb', token: 'fe_share_' + 'B'.repeat(42) + 'A',
      expiresAt: expiry, activeSessions: 1, role: 'viewer' };
    const pending = { id: 'active-invitation', email: 'later@example.test', expiresAt: expiry, role: 'viewer', token: 'fe_invite_' + 'A'.repeat(43) };
    const refresh = Promise.withResolvers();
    let reads = 0;
    let removed = false;
    if (focused === 'manual copy') await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.execCommand = () => false;
    });
    await page.clock.install();
    await page.routeWebSocket('**' + api + '/rooms/**', () => {
      throw new Error('Catalog Share should not open a live room.');
    });
    await page.route('**' + api + '/**', async route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      expect(request.method()).toBe('GET');
      if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
      if (pathname === api + '/projects') return route.fulfill({ json: { projects: [project], hasMore: false } });
      expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
      if (pathname === path + '/invitations') return route.fulfill({ json: { invitations: [pending] } });
      if (pathname === path + '/sharing') {
        reads++;
        if (reads > 1) await refresh.promise;
        return route.fulfill({ json: { members: removed ? [ownerRow] : [ownerRow, member],
          links: removed ? [] : [link], memberRoleEditingEnabled: true } });
      }
      throw new Error('Unexpected catalog Share request ' + pathname);
    });
    await page.goto('latex/?view=account&lang=en');
    await button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'Share project').click();
    const dialog = page.getByRole('dialog', { name: 'Share project', exact: true });
    const memberRow = dialog.getByRole('listitem').filter({ hasText: member.displayName });
    const linkRow = dialog.getByRole('listitem').filter({ hasText: 'B2B2B2B2' });
    const direct = dialog.getByText('Direct access links', { exact: true });
    const email = dialog.getByLabel('Invite by email', { exact: true });
    await expect(memberRow).toBeVisible();
    await direct.click();
    await expect(linkRow).toBeVisible();
    await email.fill('unsent@example.test');
    const manualCopy = dialog.getByLabel('Copy this access code', { exact: true });
    if (focused === 'manual copy') {
      await button(linkRow, 'Copy access code').click();
      await expect(manualCopy).toHaveValue(link.token);
    }
    const oldControl = focused === 'manual copy' ? manualCopy : focused === 'link' ? button(linkRow, 'Revoke link')
      : button(memberRow, 'Remove member');
    await oldControl.focus();
    try {
      await page.clock.fastForward(15_000);
      await expect.poll(() => reads).toBe(2);
      await expect(oldControl).toBeFocused();
      if (focused === 'email') await email.focus();
      removed = true;
    } finally { refresh.resolve(); }
    await expect(memberRow).toHaveCount(0);
    await expect(linkRow).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(manualCopy).toHaveCount(0);
    const expected = focused === 'email' ? email : focused === 'link' || focused === 'manual copy' ? direct
      : dialog.getByRole('heading', { name: 'People with access', exact: true });
    await expect(expected).toBeFocused();
    await expect(email).toHaveValue('unsent@example.test');
    expect(reads).toBe(2);
  });
}

test('recovers a failed sharing read and issues a commenter link only when available', async ({ page }) => {
  const writes = [];
  let reads = 0;
  let enabled = false;
  await page.route('**' + api + '/**', route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
    if (pathname === api + '/projects') return route.fulfill({ json: { projects: [project], hasMore: false } });
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    if (pathname === path + '/invitations') return route.fulfill({ json: { invitations: [], commenterInvitationsEnabled: true } });
    expect(pathname).toBe(path + '/sharing');
    if (request.method() === 'GET') {
      if (++reads === 1) return route.fulfill({ json: { members: [] } });
      return route.fulfill({ json: { links: [], members: [{ id: 'existing', role: 'owner' }],
        confirmedVersion: project, ...(enabled && { guestCommenterEnabled: true }) } });
    }
    expect(request.method()).toBe('POST');
    writes.push(request.postDataJSON());
    return route.fulfill({ json: { link: { id: 'aaaa1111-1111-4111-8111-aaaaaaaaaaaa',
      token: 'fe_share_' + 'A'.repeat(43), role: 'commenter', expiresAt: Date.now() + 86_400_000 } } });
  });
  await page.goto('latex/?view=account&lang=en');
  const opener = button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'Share project');
  const dialog = page.getByRole('dialog', { name: 'Share project', exact: true });
  await opener.click();
  await expect(dialog.getByRole('alert')).toHaveText('Could not confirm access. Try again.');
  const address = dialog.getByLabel('Invite by email');
  await address.fill('still-typing@example.test');
  await button(dialog, 'Refresh access').click();
  await expect(address).toHaveValue('still-typing@example.test');
  await expect(button(dialog, 'Refresh access')).toHaveCount(0);
  const direct = dialog.getByText('Direct access links', { exact: true });
  await direct.click();
  const role = dialog.getByRole('combobox', { name: 'Link role', exact: true });
  await expect(role.getByRole('option')).toHaveText(['Viewer', 'Editor']);
  await button(dialog, 'Close dialog').click();
  enabled = true;
  await opener.click();
  await direct.click();
  await expect(role.getByRole('option')).toHaveText(['Viewer', 'Commenter', 'Editor']);
  await role.selectOption('commenter');
  await expect(dialog.getByText(/They see only their own comments/)).toBeVisible();
  await expect(dialog.getByText(/For longer access, invite by email/)).toBeVisible();
  await button(dialog, 'Create direct link').click();
  await expect(dialog.getByRole('listitem').filter({ hasText: 'AAAA1111' })).toContainText('Commenter');
  expect(writes).toEqual([{ role: 'commenter', duration: '24h', password: '' }]);

  // Another device revokes the link. A delayed clipboard confirmation must
  // not advise the user to share an access code that no longer works.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: () => new Promise(resolve => { window.finishGuestCopy = resolve; }),
    } });
  });
  await button(dialog, 'Copy direct link').click();
  await button(dialog, 'Refresh session counts').click();
  await expect(dialog.getByRole('listitem').filter({ hasText: 'AAAA1111' })).toHaveCount(0);
  await page.evaluate(async () => {
    window.finishGuestCopy();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(dialog.getByText('Project link copied.')).toHaveCount(0, { timeout: 1500 });
});

for (const role of ['owner', 'editor']) {
  test('manages only the signed ' + role + ' side of an MCP connection without changing human access', async ({ page }) => {
    const mine = role === 'editor';
    const app = { id: 'x'.repeat(43), name: 'Delta', kind: 'oauth', displayName: 'Jun', role: 'editor', mine,
      approvalReference: 'EE00-BB11-ABCD-0123', canEditFiles: true, canCreateComment: true,
      canSubmitProposal: true, ownerMode: mine ? 'comment' : 'edit', memberMode: mine ? 'edit' : 'comment', mode: 'comment' };
    const updates = [];
    const researcher = { id: 'jun', removalId: 'b'.repeat(43), role: 'editor', displayName: 'Jun' };
    await page.route('**' + api + '/**', route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner: owner } });
      if (pathname === api + '/projects') return route.fulfill({ json: { projects: [{ ...project, role }], hasMore: false } });
      expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
      if (!mine && pathname === path + '/invitations') return route.fulfill({ json: { invitations: [] } });
      if (!mine && pathname === path + '/sharing') return route.fulfill({ json: {
        links: [], members: [researcher], memberRoleEditingEnabled: true, memberCommenterEnabled: true,
      } });
      expect(pathname).toBe(path + '/mcp-connections');
      if (request.method() === 'POST') {
        updates.push(request.postDataJSON());
        app[mine ? 'memberMode' : 'ownerMode'] = 'comment';
        if (updates.length === 1) return route.fulfill({ status: 409, json: { error: 'project-app-conflict' } });
      }
      return route.fulfill({ json: { projectId: project.id, role, apps: [app] } });
    });
    await page.goto('latex/?view=account&lang=en');
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    await button(catalog, mine ? 'MCP' : 'Share project').click();
    const dialog = page.getByRole('dialog', { name: mine ? 'MCP connections' : 'Share project', exact: true });
    const email = dialog.getByLabel('Invite by email', { exact: true });
    if (!mine) {
      await email.fill('draft@example.test');
      await button(dialog, 'MCP connections').click();
    } else await expect(email).toHaveCount(0);
    const row = dialog.locator('.latex-project-app');
    await expect(row.locator('.latex-app-effective')).toHaveText('Comments only');
    await expect(row.getByRole('button')).toHaveCount(2);
    await expect(button(row, 'Can edit')).toHaveAttribute('aria-pressed', 'true');
    await expect(row.locator('.latex-app-limit')).toContainText(mine ? 'project owner' : 'person who connected');
    await button(row, 'Can comment').press('Enter');
    await expect(dialog.getByText(/Permissions changed/)).toBeVisible();
    await button(dialog.locator('.latex-project-apps'), 'Refresh').click();
    await expect(button(row, 'Can comment')).toHaveAttribute('aria-pressed', 'true');
    await expect(row.locator('.latex-app-limit')).toContainText('Both');
    expect(updates).toEqual([{ id: app.id, expectedMode: 'edit', mode: 'comment' }]);
    if (!mine) {
      await button(dialog, 'Members and invitations').click();
      await expect(email).toHaveValue('draft@example.test');
      await button(dialog, 'Role · Jun · Editor').click();
      const choices = dialog.locator('.latex-member-role-edit');
      await expect(choices.getByRole('option')).toHaveText(['Viewer', 'Commenter', 'Editor']);
      await choices.locator('select').selectOption('commenter');
      await expect(choices.getByRole('status')).toContainText('cannot use MCP');
      await button(choices, 'Cancel').click();
    }
  });
}
