import { expect, test } from '@playwright/test';
import * as Y from 'yjs';
import { putProject } from '../../src/latex/project.js';
import { postAccountReview, readAccountReviewFeed } from '../../src/latex/accountReview.js';

test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Uses the private account workbench.');
test.use({ serviceWorkers: 'block' });

const project = { id: 'guest-paper', title: 'Saved manuscript', role: 'commenter', revision: 2, format: 'yjs-v1', committedAt: null };
const guest = { ...project, sharedAccess: true, guestCommenterEnabled: true };
const api = '/api/latex';
const path = api + '/projects/' + project.id;
const checkpointOwner = 'g'.repeat(43);
const memberCheckpoint = 'm'.repeat(43);
const token = 'fe_share_' + 'x'.repeat(43);
const actor = { id: 'a'.repeat(43), role: 'commenter', guest: true, displayName: 'Guest commenter' };
const committedAt = '2026-12-10T23:00:00.000Z';
const guestPage = { guestReview: true, commenterReviewEnabled: true, hasMore: false };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const notice = 'Your comments go to the project team. You can only see comments you leave in this session.';
const teamOnly = 'Only project members can see this reply.';
const paper = revision => 'Observed mean loss in version ' + revision + '.';

function snapshot(revision, files = { 'paper.tex': paper(revision) }) {
  const doc = new Y.Doc();
  putProject(doc, { title: project.title, main: 'paper.tex', files });
  const payload = Buffer.from(Y.encodeStateAsUpdate(doc));
  doc.destroy();
  return payload;
}

const root = { type: 'thread', id: 1, threadId: 1, revision: 2, actor, committedAt, body: 'Check this mean.',
  anchor: { path: 'paper.tex', from: 0, to: 8, quote: 'Observed', start: {}, end: {} }, aiAccess: false };

test('keeps the sparse guest feed separate from contiguous team pages and receipts', async () => {
  const options = { checkpointOwner, guestReview: true };
  const reply = { type: 'reply', id: 8, threadId: 1, revision: 2, actor, committedAt, body: 'Follow-up.' };
  const request = async () => Response.json({ ...guestPage, events: [root, reply] });
  const member = { ...actor, guest: undefined, displayName: 'Member' };
  expect((await readAccountReviewFeed(project.id, 0, { ...options, request })).events).toEqual([root, reply]);
  const invalid = { code: 'review-invalid-response' };
  await expect(readAccountReviewFeed(project.id, 0, { checkpointOwner, request })).rejects.toMatchObject(invalid);
  for (const events of [[root, root], [reply, root], [root, { ...reply, actor: member }],
    [root, { ...reply, actor: { ...actor, id: 'b'.repeat(43) } }]]) {
    await expect(readAccountReviewFeed(project.id, 0, { ...options, request: async () => Response.json({ ...guestPage, events }) }))
      .rejects.toMatchObject(invalid);
  }
  const team = async () => Response.json({ events: [root, reply], hasMore: false });
  for (const guestReview of [false, true]) {
    await expect(readAccountReviewFeed(project.id, 0, { checkpointOwner, guestReview, request: team })).rejects.toMatchObject(invalid);
    await expect(postAccountReview(project.id, 'op', { type: 'reply', threadId: 1, body: reply.body },
      { checkpointOwner, guestReview, request: async () => Response.json({ ...reply, actor: guestReview ? member : actor }) }))
      .rejects.toMatchObject(invalid);
  }
});

test('opens the guest manuscript beside an account, recovers a stale selection and ends access on revocation', async ({ page }, info) => {
  const history = [];
  const writes = [];
  const unexpected = [];
  const cursors = [];
  let revision = 2;
  let revoked = false;
  let redeemed = false;
  await page.routeWebSocket('**/api/latex/rooms/**', socket => { unexpected.push('room'); socket.close(); });
  await page.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname, search, searchParams } = new URL(request.url());
    const owner = request.headers()['x-strata-checkpoint-owner'];
    const respond = (json, status = 200) => route.fulfill({ json, status });
    if (pathname === api + '/project-access/redeem') {
      expect(request.postDataJSON()).toEqual({ token, password: '' });
      redeemed = true;
      return respond({ projectId: project.id, role: 'commenter', checkpointOwner });
    }
    if (pathname === api + '/auth/session') {
      if (!searchParams.has('project')) return respond({ signedIn: true, checkpointOwner: memberCheckpoint });
      expect(search).toBe('?include=checkpoint-owner&project=' + project.id + '&guest=commenter');
      expect(redeemed).toBe(true);
      if (owner) expect(owner).toBe(checkpointOwner);
      return respond(revoked ? { signedIn: false } : { signedIn: true, checkpointOwner, guestCommenterEnabled: true });
    }
    expect(owner).toBe(checkpointOwner);
    if (pathname === path || pathname === path + '/snapshot') {
      expect(search).toBe('?guest=commenter');
      expect(request.method()).toBe('GET');
      if (pathname === path) return respond({ ...guest, revision });
      expect(request.headers()['x-strata-expected-revision']).toBe(String(revision));
      return route.fulfill({ body: snapshot(revision), contentType: 'application/vnd.strata.yjs-update',
        headers: { 'X-Strata-Project-Revision': String(revision), 'Access-Control-Expose-Headers': 'X-Strata-Project-Revision' } });
    }
    if (pathname === path + '/guest-review') {
      if (revoked) return respond({ error: 'sign-in-required' }, 401);
      if (request.method() === 'GET') {
        expect(search).toMatch(/^\?after=\d+$/u);
        const after = Number(searchParams.get('after'));
        cursors.push(after);
        return respond({ ...guestPage, events: history.filter(entry => entry.id > after) });
      }
      expect(search).toBe('');
      expect(request.method()).toBe('POST');
      expect(request.headers()['idempotency-key']).toBeTruthy();
      const action = request.postDataJSON();
      writes.push(action);
      if (action.revision === 2) {
        revision++;
        return respond({ error: 'revision-conflict' }, 409);
      }
      const event = action.type === 'thread' ? { ...root, ...action, id: 5, threadId: 5, anchor: { ...root.anchor, ...action.anchor } }
        : { ...action, id: 9, actor, revision, committedAt };
      history.push(event);
      return respond(event, 201);
    }
    unexpected.push(pathname);
    return route.abort();
  });
  await page.goto('latex/?lang=en#project-share=' + token);
  const shared = page.getByRole('dialog', { name: 'Shared project' });
  const open = button(shared, 'Open for comments');
  await button(shared, 'Open shared project').click();
  await expect(shared).toContainText(notice);
  await expect(shared).not.toContainText(/Open online|Open a local copy/u);
  expect(page.url()).not.toContain(token);
  expect(page.url()).not.toContain(checkpointOwner);
  await open.click();
  const review = page.getByRole('dialog', { name: 'View cloud review' });
  const source = review.getByRole('textbox', { name: 'paper.tex' });
  await expect(source).toHaveValue(paper(2));
  await expect(source).not.toBeEditable();
  await expect(review).toContainText(notice);
  await expect(review).not.toContainText(/AI tasks|AI access|Resolve comment/u);
  const composer = review.getByRole('textbox', { name: 'New cloud comment' });
  const submit = button(review, 'Add cloud comment');
  const select = async () => {
    await source.evaluate(field => {
      field.focus();
      field.setSelectionRange(0, 8);
      field.dispatchEvent(new Event('select', { bubbles: true }));
    });
    await source.press('Shift');
  };
  await select();
  await composer.fill(root.body);
  await submit.click();
  await button(review, 'Load latest saved version').click();
  await expect(source).toHaveValue(paper(3));
  await expect(composer).toHaveValue(root.body);
  await expect(submit).toBeDisabled();
  await select();
  await submit.click();
  await button(review, 'Reply').click();
  await expect(review).not.toContainText(teamOnly);
  await review.getByRole('textbox', { name: 'Reply to comment' }).fill('Use denominator n.');
  await button(review, 'Add reply').click();
  const thread = review.locator('[data-review-thread="5"]');
  await expect(thread).toContainText('Use denominator n.');
  await expect(thread).toContainText('Guest');
  await expect(thread).not.toContainText('Guest commenter');
  await expect.poll(() => cursors).toContain(5);
  expect(writes.map(action => action.revision)).toEqual([2, 3, undefined]);
  expect(writes[1]).toEqual({ type: 'thread', revision: 3, body: root.body,
    anchor: { path: 'paper.tex', from: 0, to: 8, quote: 'Observed', sourceId: expect.any(String) } });
  expect(writes[2]).toEqual({ type: 'reply', threadId: 5, body: 'Use denominator n.' });
  await page.reload();
  await open.click();
  await expect(thread).toContainText('Use denominator n.');
  await expect(source).toHaveValue(paper(3));
  await page.screenshot({ path: info.outputPath('guest-review.png') });
  revoked = true;
  await button(review, 'Refresh cloud review').click();
  await expect(review).toHaveCount(0);
  await expect(shared.getByRole('textbox', { name: 'Share link or access code' })).toBeFocused();
  await page.reload();
  await expect(shared.getByRole('textbox', { name: 'Share link or access code' })).toBeVisible();
  await expect(open).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test('shows guests by role and explains team visibility before a named member replies', async ({ page }, info) => {
  const replies = [];
  const question = 'راجع المتوسط ٤.';
  const history = [{ ...root, body: question }];
  await page.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true, checkpointOwner: memberCheckpoint } });
    if (pathname === api + '/projects') return route.fulfill({ json: { projects: [project], hasMore: false } });
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(memberCheckpoint);
    expect(pathname).toBe(path + '/review');
    if (request.method() === 'GET') return route.fulfill({ json: {
      events: history.filter(event => event.id > Number(searchParams.get('after'))), hasMore: false, commenterReviewEnabled: true,
    } });
    const reply = request.postDataJSON();
    replies.push(reply);
    const event = { ...reply, actor: { id: 'm'.repeat(43), displayName: 'Named reviewer', role: 'commenter' },
      id: 2, revision: 2, committedAt };
    history.push(event);
    return route.fulfill({ json: event, status: 201 });
  });
  await page.goto('latex/?lang=en&view=account');
  await button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'View cloud review').click();
  const review = page.getByRole('dialog', { name: 'View cloud review' });
  await expect(review).not.toContainText(notice);
  await expect(review.getByText('Guest', { exact: true })).toBeVisible();
  await button(review, 'Reply').click();
  await expect(review.getByText(teamOnly, { exact: true })).toBeVisible();
  const message = review.locator('.latex-cloud-thread-message p');
  const citation = review.locator('.latex-cloud-compose blockquote');
  for (const text of [message, citation]) {
    await expect(text).toHaveText(question);
    await expect(text).toHaveCSS('direction', 'rtl');
  }
  const field = review.getByRole('textbox', { name: 'Reply to comment' });
  await field.fill('إجابة خاصة.');
  await expect(field).toHaveCSS('direction', 'rtl');
  await field.fill('Private response.');
  await expect(field).toHaveCSS('direction', 'ltr');
  await page.screenshot({ path: info.outputPath('team-reply.png') });
  await button(review, 'Add reply').click();
  await expect(review.locator('[data-review-thread="1"]')).toContainText('Private response.');
  expect(replies).toEqual([{ type: 'reply', threadId: 1, body: 'Private response.' }]);
});

test('a guest checkpoint or role mismatch never opens the signed account project', async ({ page }) => {
  const requests = [];
  let substituted = true;
  await page.route('**/api/latex/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === api + '/project-access/redeem') return route.fulfill({ json: { projectId: project.id, role: 'commenter', checkpointOwner } });
    if (pathname === api + '/auth/session') return route.fulfill({ json: { signedIn: true,
      ...(searchParams.has('guest') && { guestCommenterEnabled: true }), checkpointOwner: substituted ? memberCheckpoint : checkpointOwner } });
    requests.push(pathname);
    return route.fulfill({ json: { ...project, role: 'owner' } });
  });
  await page.goto('latex/?lang=en#project-share=' + token);
  const shared = page.getByRole('dialog', { name: 'Shared project' });
  await button(shared, 'Open shared project').click();
  const paste = shared.getByRole('textbox', { name: 'Share link or access code' });
  await expect(paste).toBeFocused();
  expect(requests).toEqual([]);
  substituted = false;
  await paste.fill(token);
  await button(shared, 'Open shared project').click();
  await expect(paste).toBeFocused();
  await expect(shared).not.toContainText(/Open for comments|Open online|Open a local copy/u);
  expect(requests).toEqual([path]);
});

async function openGuestReview(page, saved, readOrWrite) {
  await page.route('**/api/latex/**', async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: searchParams.has('guest')
      ? { signedIn: true, guestCommenterEnabled: true, checkpointOwner } : { signedIn: false } });
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
    if (pathname === path) return route.fulfill({ json: guest });
    if (pathname === path + '/snapshot') return route.fulfill({ body: saved, contentType: 'application/vnd.strata.yjs-update',
      headers: { 'X-Strata-Project-Revision': '2', 'Access-Control-Expose-Headers': 'X-Strata-Project-Revision' } });
    expect(pathname).toBe(path + '/guest-review');
    return readOrWrite(route, request, searchParams);
  });
  await page.goto('latex/?lang=en&view=shared&project=' + guest.id + '&guest=commenter');
  await button(page, 'Open for comments').click();
  return page.getByRole('dialog', { name: 'View cloud review' });
}

test('retains the guest draft but never reuses a stale selection after a long passage or file change', async ({ page }) => {
  const saved = snapshot(2, {
    'paper.tex': 'e\u0301 measures error.\r\n👩🏽‍🔬 Study design.\r\n' + 'Results.\r\n'.repeat(300),
    'appendix.tex': 'Details.\r\nMethods and data.',
  });
  const writes = [];
  const review = await openGuestReview(page, saved, (route, request) => {
    if (request.method() === 'GET') return route.fulfill({ json: { ...guestPage, events: [] } });
    const action = request.postDataJSON();
    writes.push(action);
    return route.fulfill({ status: 201, json: { ...root, ...action, anchor: { ...root.anchor, ...action.anchor } } });
  });
  const source = review.getByRole('textbox', { name: 'paper.tex' });
  const draft = review.getByRole('textbox', { name: 'New cloud comment' });
  const submit = button(review, 'Add cloud comment');
  const citation = review.locator('.latex-cloud-compose code');
  await draft.fill('Which observations are included?');
  await expect(source).not.toBeEditable();
  const sourceTop = (await source.boundingBox()).y;
  await source.press('Control+Home');
  await source.press('ArrowUp');
  await source.press('Shift+ArrowRight');
  await expect(citation).toHaveText('e\u0301');
  await source.press('Shift+End');
  await expect(citation).toHaveText('e\u0301 measures error.');
  await expect(submit).toBeEnabled();
  await source.press('Control+a');
  await expect(review.getByText('Select a shorter passage to add a comment.')).toBeVisible();
  expect((await source.boundingBox()).y).toBeCloseTo(sourceTop, 0);
  await expect(citation).toHaveCount(0);
  await expect(submit).toBeDisabled();
  await source.press('Control+Home');
  await source.press('ArrowDown');
  await source.press('Shift+ArrowRight');
  await expect(citation).toHaveText('👩🏽‍🔬');
  await expect(submit).toBeEnabled();
  await review.getByRole('combobox', { name: 'Source file' }).selectOption('appendix.tex');
  await expect(citation).toHaveCount(0);
  await expect(submit).toBeDisabled();
  await expect(draft).toHaveValue('Which observations are included?');
  const appendix = review.getByRole('textbox', { name: 'appendix.tex' });
  await appendix.press('Control+End');
  await appendix.press('ArrowDown');
  await appendix.press('Shift+Home');
  await expect(citation).toHaveText('Methods and data.');
  await submit.click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ type: 'thread', revision: 2, body: 'Which observations are included?',
    anchor: { path: 'appendix.tex', from: 10, to: 27, quote: 'Methods and data.' } });
});

test('responds to blocked replies, a full link and a lease change during a guest write', async ({ page }) => {
  const failures = [[409, 'review-ai-access-conflict'], [507, 'guest-review-limit'], [409, 'review-session-changed']];
  const review = await openGuestReview(page, snapshot(2), (route, request, searchParams) => {
    if (request.method() === 'GET') return route.fulfill({ json: { ...guestPage, events: searchParams.get('after') === '0' ? [root] : [] } });
    const [status, error] = failures.shift();
    return route.fulfill({ status, json: { error } });
  });
  await button(review, 'Reply').click();
  const reply = review.getByRole('textbox', { name: 'Reply to comment' });
  const submit = button(review, 'Add reply');
  await reply.fill('A private follow-up.');
  await submit.click();
  await expect(review.getByRole('alert')).toContainText('You can no longer reply here.');
  await expect(reply).toHaveValue('A private follow-up.');
  await submit.click();
  await expect(review.getByRole('alert')).toContainText('This link has reached its comment limit.');
  await submit.click();
  await expect(review).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Share link or access code' })).toBeFocused();
  expect(failures).toHaveLength(0);
});

test('closing a guest review cancels a pending read before any source is requested', async ({ page }) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const reads = [];
  await page.route('**/api/latex/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: searchParams.has('guest')
      ? { signedIn: true, guestCommenterEnabled: true, checkpointOwner } : { signedIn: false } });
    if (pathname === path) return route.fulfill({ json: guest });
    reads.push(pathname);
    if (pathname !== path + '/guest-review') return route.abort();
    started.resolve();
    await release.promise;
    return route.fulfill({ json: { ...guestPage, events: [root] } });
  });
  await page.goto('latex/?lang=en&view=shared&project=' + guest.id + '&guest=commenter');
  await button(page, 'Open for comments').click();
  const review = page.getByRole('dialog', { name: 'View cloud review' });
  try {
    await started.promise;
    const aborted = page.waitForEvent('requestfailed', request => request.url().includes('/guest-review?'));
    await button(review, 'Close dialog').click();
    await aborted;
  } finally { release.resolve(); }
  await expect(review).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has('guest')).toBe(false);
  expect(reads).toEqual([path + '/guest-review']);
});
