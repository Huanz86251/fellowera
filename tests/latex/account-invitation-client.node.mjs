import assert from 'node:assert/strict';
import test from 'node:test';
import { webLocales } from '../../src/app/web-locales.js';
import { workspaceAccountMessages } from '../../src/app/workspace-account-copy.js';
import { acceptProjectInvitation, acceptRecipientInvitation, canIssueNamedInvitationRole, createProjectInvitation, emailProjectInvitation, openInvitationCreationDraft,
  previewProjectInvitation, readInvitationSession, readProjectInvitations, readRecipientProjectCatalog } from '../../src/latex/accountInvitations.js';
import { accountProjects, readAccountProjectPage } from '../../src/latex/accountProjectCatalog.js';
import { canReviewNamedCommenterProject, projectRoleName, validAccountProject } from '../../src/latex/accountProjectSharing.js';
import { canEditAccountRoom } from '../../src/latex/accountRoom.js';

const token = 'fe_invite_' + 'A'.repeat(43);
const checkpointOwner = 'B'.repeat(43);
const sessionPath = '/api/latex/auth/session?include=checkpoint-owner';
const invitationPath = '/api/latex/invitations/accept';
const catalogSessionPath = sessionPath + '&recipient-invitations=1&draft-scope=1';
const legacyCatalogPath = '/api/latex/projects';
const inboxCatalogPath = legacyCatalogPath + '?include=recipient-invitations';
const legacyCatalog = { projects: [], hasMore: false };
const invitationId = '7ca81453-dc73-43f3-a34f-2579709937d1';
const expiresAt = 1_900_000_000_000;
const recipientRow = { id: invitationId, role: 'editor', expiresAt, projectTitle: 'Research project', inviterName: 'Researcher' };
const readyInbox = { version: 1, status: 'ready', items: [recipientRow], hasMore: false };

test('reads invitation cooldowns and quota deadlines without automatically repeating a mail request', async t => {
  const now = 1_795_113_600_000;
  t.mock.method(Date, 'now', () => now);
  let reply;
  const calls = t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/latex/projects/study/invitations/' + invitationId + '/email');
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { locale: 'ja', challengeToken: 'fixture' });
    return reply;
  });
  const send = () => emailProjectInvitation('study', invitationId, { checkpointOwner, locale: 'ja', challengeToken: 'fixture' });
  await assert.rejects(emailProjectInvitation('study', invitationId, { checkpointOwner }), { code: 'account-challenge-required' });
  reply = Response.json({ sentAt: now });
  assert.deepEqual(await send(), { sentAt: now, retryAt: now + 60_000 });
  reply = Response.json({ sentAt: now, mailCooldownSeconds: 15 });
  assert.deepEqual(await send(), { sentAt: now, retryAt: now + 15_000 });
  reply = Response.json({ error: 'mail-email-hour', retryAfterSeconds: 128 }, { status: 429 });
  await assert.rejects(send(), { code: 'mail-email-hour', status: 429, retryAt: now + 128_000 });
  reply = Response.json({ error: 'mail-month', retryAfterSeconds: -1 }, { status: 429, headers: { 'Retry-After': '2678400' } });
  await assert.rejects(send(), { code: 'mail-month', status: 429, retryAt: now + 2_678_400_000 });
  assert.equal(calls.mock.callCount(), 4);
});

test('exposes the invitation preview capability only in an opted-in verified session', async (t) => {
  let payload;
  t.mock.method(globalThis, 'fetch', async (path) => {
    assert.equal(path, sessionPath);
    return Response.json(payload);
  });
  payload = { signedIn: true, checkpointOwner, invitationPreviewEnabled: true };
  assert.equal((await readInvitationSession(undefined, { details: true })).invitationPreviewEnabled, true);
  assert.equal(await readInvitationSession(), checkpointOwner);
  for (const invitationPreviewEnabled of [undefined, 1, 'true']) {
    payload = { signedIn: true, checkpointOwner, invitationPreviewEnabled };
    assert.ok(!Object.hasOwn(await readInvitationSession(undefined, { details: true }), 'invitationPreviewEnabled'));
  }
  payload = { signedIn: false, invitationPreviewEnabled: true };
  const anonymous = await readInvitationSession(undefined, { details: true });
  assert.equal(anonymous.checkpointOwner, null);
  assert.ok(!Object.hasOwn(anonymous, 'invitationPreviewEnabled'));
});

test('requests a signed non-accepting preview and exposes only its optional labels', async (t) => {
  const signal = new AbortController().signal;
  let payload = { role: 'editor', projectTitle: 'Invited manuscript', inviterName: 'Synthetic inviter',
    projectId: 'unexpected', email: 'omit@example.test', token };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, invitationPath);
    assert.equal(options.method, 'POST');
    assert.equal(options.signal, signal);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    assert.deepEqual(JSON.parse(options.body), { token, action: 'preview' });
    return Response.json(payload);
  });
  assert.deepEqual(await previewProjectInvitation(token, { checkpointOwner, signal }), {
    role: 'editor', projectTitle: 'Invited manuscript', inviterName: 'Synthetic inviter',
  });
  payload = { role: 'viewer', projectTitle: 'wrong\nline', inviterName: 'name\u202E' };
  assert.deepEqual(await previewProjectInvitation(token, { checkpointOwner, signal }), { role: 'viewer' });
  payload = { role: 'owner', projectTitle: 'Unexpected role' };
  await assert.rejects(previewProjectInvitation(token, { checkpointOwner, signal }), { code: 'invalid-invitation-response' });
});

test('preserves the original accept payload and handles an earlier service without preview', async (t) => {
  const calls = [];
  let previewFailure = { status: 400, error: 'invite-input' };
  const accepted = { projectId: 'approved-project', role: 'editor', status: 'joined' };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, invitationPath);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    const body = JSON.parse(options.body);
    calls.push(body);
    return body.action === 'preview' ? Response.json({ error: previewFailure.error }, { status: previewFailure.status })
      : Response.json(accepted);
  });
  assert.equal(await previewProjectInvitation(token, { checkpointOwner }), null);
  previewFailure = { status: 403, error: 'invite-email-mismatch' };
  await assert.rejects(previewProjectInvitation(token, { checkpointOwner }), { status: 403, code: 'invite-email-mismatch' });
  assert.deepEqual(await acceptProjectInvitation(token, { checkpointOwner }), accepted);
  await assert.rejects(previewProjectInvitation(token, {}), { code: 'review-session-changed' });
  assert.deepEqual(calls, [{ token, action: 'preview' }, { token, action: 'preview' }, { token }]);
});

test('uses the legacy catalog without an advertised inbox and reads the signed inbox again for a known session', async (t) => {
  const calls = [];
  let session = { signedIn: true, checkpointOwner };
  let inbox = readyInbox;
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push(path);
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.cache, 'no-store');
    if (path === catalogSessionPath) return Response.json(session);
    if (path === legacyCatalogPath) return Response.json(legacyCatalog);
    assert.equal(path, inboxCatalogPath);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    return Response.json({ ...legacyCatalog, recipientInvitations: inbox });
  });
  const signal = new AbortController().signal;
  const previous = await accountProjects(signal);
  assert.deepEqual(previous.recipientInvitations, { status: 'legacy' });
  assert.equal(previous.recentOwner, checkpointOwner);
  assert.deepEqual(calls, [catalogSessionPath, legacyCatalogPath]);
  assert.deepEqual(await accountProjects(signal, previous), previous);
  assert.deepEqual(calls.splice(0), [catalogSessionPath, legacyCatalogPath, catalogSessionPath]);

  session = { ...session, recipientInvitationsEnabled: true };
  const first = await accountProjects(signal, previous);
  assert.deepEqual(first.recipientInvitations, { status: 'ready', items: [recipientRow], hasMore: false });
  inbox = { ...inbox, items: [], hasMore: true };
  assert.deepEqual((await accountProjects(signal, first)).recipientInvitations, { status: 'ready', items: [], hasMore: true });
  assert.deepEqual(calls, [catalogSessionPath, inboxCatalogPath, catalogSessionPath, inboxCatalogPath]);
});

test('keeps the verified catalog recents scope through pagination and checkpoint changes', async t => {
  const signal = new AbortController().signal;
  const localDraftOwner = 'R'.repeat(43);
  let current = checkpointOwner;
  let owner = localDraftOwner;
  let signedIn = true;
  const project = { id: 'page-2-editor', role: 'editor', format: 'yjs-v1', revision: 2, committedAt: null };
  const first = Array.from({ length: 100 }, (_, index) => ({
    ...project, id: 'page-1-' + String(index).padStart(3, '0'),
  }));
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === catalogSessionPath) return Response.json({ signedIn, checkpointOwner: current, localDraftOwner: owner,
      recipientInvitationsEnabled: true });
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], current);
    if (path === inboxCatalogPath) return Response.json({ projects: first, hasMore: true, nextCursor: first.at(-1).id,
      recipientInvitations: readyInbox });
    assert.equal(path, legacyCatalogPath + '?after=' + first.at(-1).id);
    return Response.json({ projects: [project], hasMore: false, nextCursor: null });
  });
  const catalog = await accountProjects(signal);
  assert.equal(catalog.checkpointOwner, checkpointOwner);
  assert.equal(catalog.recentOwner, localDraftOwner);
  const page = await readAccountProjectPage(catalog.checkpointOwner, catalog.nextCursor, signal);
  assert.deepEqual(page, { projects: [project], hasMore: false, nextCursor: null });
  assert.equal(({ ...catalog, ...page }).recentOwner, localDraftOwner);

  current = 'C'.repeat(43);
  const renewed = await accountProjects(signal, catalog);
  assert.equal(renewed.checkpointOwner, current);
  assert.equal(renewed.recentOwner, localDraftOwner);
  owner = 'malformed draft scope';
  assert.equal((await accountProjects(signal)).recentOwner, current);
  signedIn = false;
  assert.equal(Object.hasOwn(await accountProjects(signal), 'recentOwner'), false);
});

test('separates verification, an empty inbox, unsupported data, and a catalog failure without retaining old rows', async (t) => {
  const signal = new AbortController().signal;
  let inbox;
  let owner = checkpointOwner;
  let unavailable = 0;
  let legacyRequests = 0;
  t.mock.method(globalThis, 'fetch', async (path) => {
    if (path === catalogSessionPath) return Response.json({ signedIn: true, checkpointOwner, recipientInvitationsEnabled: true });
    if (path === sessionPath) return Response.json({ signedIn: true, checkpointOwner: owner });
    if (path === legacyCatalogPath) {
      legacyRequests++;
      return Response.json(legacyCatalog);
    }
    assert.equal(path, inboxCatalogPath);
    if (unavailable) return new Response(null, { status: unavailable });
    return Response.json({ ...legacyCatalog, recipientInvitations: inbox });
  });
  const cases = [
    [undefined, { status: 'legacy' }],
    [{ ...readyInbox, version: 2 }, { status: 'legacy' }],
    [{ version: 1, status: 'verification-required', items: [], hasMore: false }, { status: 'verification-required' }],
    [{ ...readyInbox, status: 'verification-required' }, { status: 'unavailable' }],
    [{ ...readyInbox, items: [] }, { status: 'ready', items: [], hasMore: false }],
    [{ ...readyInbox, items: [recipientRow, recipientRow] }, { status: 'unavailable' }],
    [{ ...readyInbox, items: [{ ...recipientRow, role: 'owner' }] }, { status: 'unavailable' }],
    [{ ...readyInbox, items: [{ ...recipientRow, expiresAt: -1 }] }, { status: 'unavailable' }],
    [{ ...readyInbox, items: [{ ...recipientRow, id: 'INJECTED' }] }, { status: 'unavailable' }],
  ];
  for (const [value, expected] of cases) {
    inbox = value;
    assert.deepEqual((await accountProjects(signal)).recipientInvitations, expected);
  }
  inbox = { ...readyInbox, items: [{ ...recipientRow, token, email: 'private@example.invalid', projectId: 'unexpected',
    projectTitle: 'Unsafe\nname', inviterName: 'Control\u202E' }] };
  assert.deepEqual((await readRecipientProjectCatalog(checkpointOwner, signal)).recipientInvitations, {
    status: 'ready', items: [{ id: invitationId, role: 'editor', expiresAt }], hasMore: false,
  });
  unavailable = 503;
  assert.deepEqual((await accountProjects(signal)).recipientInvitations, { status: 'unavailable' });
  assert.equal(legacyRequests, 1);
  owner = 'C'.repeat(43);
  await assert.rejects(accountProjects(signal), { code: 'review-session-changed' });
  assert.equal(legacyRequests, 2);
  unavailable = 409;
  await assert.rejects(accountProjects(signal), { status: 409 });
  assert.equal(legacyRequests, 2);
});

test('explicitly accepts by invitation ID with the verified session and keeps the exact replay path', async (t) => {
  const signal = new AbortController().signal;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, invitationPath);
    assert.equal(options.cache, 'no-store');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    calls.push(JSON.parse(options.body));
    if (calls.length === 1) throw new Error('connection dropped');
    if (calls.length === 2) return Response.json({ projectId: 'approved-project', role: 'viewer', status: 'already-member', token });
    return Response.json({ error: 'invite-unavailable' }, { status: 410 });
  });
  await assert.rejects(acceptRecipientInvitation(invitationId, checkpointOwner, signal), /dropped/u);
  assert.deepEqual(calls, [{ invitationId }]);
  assert.deepEqual(await acceptRecipientInvitation(invitationId, checkpointOwner, signal), {
    projectId: 'approved-project', role: 'viewer', status: 'already-member',
  });
  await assert.rejects(acceptRecipientInvitation(invitationId, checkpointOwner, signal), { status: 410, code: 'invite-unavailable' });
  await assert.rejects(acceptRecipientInvitation(token, checkpointOwner, signal), { code: 'invite-unavailable' });
  await assert.rejects(acceptRecipientInvitation(invitationId, null, signal), { code: 'review-session-changed' });
  assert.deepEqual(calls, [{ invitationId }, { invitationId }, { invitationId }]);
});

test('translates recipient inbox labels in every non-base workbench language', () => {
  const labels = [
    'There are no saved projects in this account.',
    'Received invitations',
    'Could not load your invitations. Refresh projects to try again.',
    'Verify the invited email address to see your invitations.',
    'More invitations are available. Refresh projects after responding to these invitations.',
    'Could not confirm acceptance. Refresh projects or try this invitation again.',
    'Commenter',
  ];
  for (const { id } of webLocales) {
    if (id === 'en' || id === 'zh') continue;
    const messages = workspaceAccountMessages(id);
    for (const label of labels) assert.ok(messages[label]?.length && messages[label] !== label, id + ' ' + label);
  }
});

test('reads a named Commenter invitation and account membership without enabling room editing or issuance', async (t) => {
  const signal = new AbortController().signal;
  const pendingPath = legacyCatalogPath + '/approved-project/invitations';
  const row = { ...recipientRow, role: 'commenter' };
  const pending = { id: invitationId, email: 'reader@example.invalid', role: row.role, expiresAt, token };
  const project = { id: 'approved-project', role: row.role, title: row.projectTitle, format: 'yjs-v1', revision: 2, committedAt: null };
  const receipt = { projectId: project.id, role: row.role, status: 'joined' };
  const operation = { id: invitationId, body: { email: pending.email, role: pending.role } };
  const calls = [];

  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([path, options.body && JSON.parse(options.body)]);
    if (path === catalogSessionPath) {
      return Response.json({ signedIn: true, checkpointOwner, recipientInvitationsEnabled: true });
    }
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    if (path === inboxCatalogPath) {
      return Response.json({ projects: [project], hasMore: false, recipientInvitations: { ...readyInbox, items: [row] } });
    }
    if (path === pendingPath) return Response.json({ invitations: [pending] });
    assert.equal(path, invitationPath);
    return Response.json(JSON.parse(options.body).action === 'preview'
      ? { role: row.role, projectTitle: row.projectTitle }
      : receipt);
  });

  const account = await accountProjects(signal);
  assert.deepEqual(account.projects, [project]);
  assert.deepEqual(account.recipientInvitations.items, [row]);
  assert.ok(canReviewNamedCommenterProject(project));
  for (const candidate of [
    { ...project, sharedAccess: true }, { ...project, revision: 0 },
    { ...project, format: 'opaque' }, { ...project, role: 'viewer' },
  ]) assert.equal(canReviewNamedCommenterProject(candidate), false);
  assert.equal(validAccountProject({ ...project, sharedAccess: true }), false);
  assert.equal(validAccountProject({ ...project, role: 'author' }), false);
  for (const role of ['owner', 'editor', 'viewer']) assert.ok(validAccountProject({ ...project, role }));
  assert.deepEqual(['owner', 'editor', 'viewer', 'commenter'].map(canEditAccountRoom), [true, true, false, false]);
  assert.equal(projectRoleName(row.role, (_, english) => english), 'Commenter');
  assert.equal(projectRoleName(row.role, (chinese) => chinese), '批注者');

  assert.deepEqual((await readProjectInvitations(project.id, { checkpointOwner, signal })).invitations, [pending]);
  assert.deepEqual(await previewProjectInvitation(token, { checkpointOwner, signal }), {
    role: row.role, projectTitle: row.projectTitle,
  });
  assert.deepEqual(await acceptProjectInvitation(token, { checkpointOwner, signal }), receipt);
  assert.deepEqual(await acceptRecipientInvitation(invitationId, checkpointOwner, signal), receipt);
  await assert.rejects(createProjectInvitation(project.id, operation, { checkpointOwner, signal }), { code: 'invite-input' });
  assert.deepEqual(calls, [
    [catalogSessionPath, undefined], [inboxCatalogPath, undefined], [pendingPath, undefined],
    [invitationPath, { token, action: 'preview' }], [invitationPath, { token }], [invitationPath, { invitationId }],
  ]);
});

test('negotiates issuance from the current owner invitation listing and keeps the wire payload unchanged', async (t) => {
  const calls = [];
  const projectId = 'owner-project';
  const path = legacyCatalogPath + '/' + projectId + '/invitations';
  const operation = { id: 'a'.repeat(48), body: { email: 'first@example.invalid', role: 'commenter' } };
  const options = { checkpointOwner, signal: new AbortController().signal };
  let enabled;
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    assert.equal(endpoint, path);
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    if (options.method === 'GET') return Response.json({ invitations: [], emailDeliveryEnabled: true, commenterInvitationsEnabled: enabled });
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['Idempotency-Key'], operation.id);
    const body = JSON.parse(options.body);
    calls.push(body);
    return Response.json({ invitation: { id: invitationId, ...body, token, expiresAt } }, { status: 201 });
  });
  for (const disabled of [undefined, false, 1, 'true', null]) {
    enabled = disabled;
    const listing = await readProjectInvitations(projectId, options);
    assert.equal(Object.hasOwn(listing, 'commenterInvitationsEnabled'), false);
    assert.ok(canIssueNamedInvitationRole('viewer', listing.commenterInvitationsEnabled));
    assert.ok(canIssueNamedInvitationRole('editor', listing.commenterInvitationsEnabled));
    assert.equal(canIssueNamedInvitationRole('owner', listing.commenterInvitationsEnabled), false);
    await assert.rejects(createProjectInvitation(projectId, operation, { ...options, ...listing }), { code: 'invite-input' });
  }
  assert.deepEqual(calls, []);
  enabled = true;
  const listing = await readProjectInvitations(projectId, options);
  assert.equal(listing.commenterInvitationsEnabled, true);
  assert.equal(canIssueNamedInvitationRole('commenter', true), true);
  assert.deepEqual(await createProjectInvitation(projectId, operation, { ...options, commenterInvitationsEnabled: true }),
    { id: invitationId, ...operation.body, token, expiresAt });
  for (const role of ['viewer', 'editor']) {
    const standard = { ...operation, body: { ...operation.body, role } };
    assert.equal((await createProjectInvitation(projectId, standard, options)).role, role);
  }
  assert.deepEqual(calls, [operation.body, { ...operation.body, role: 'viewer' }, { ...operation.body, role: 'editor' }]);
});

test('recovers invitation reads without replaying the invitation write or its one-time options', async (t) => {
  const signal = new AbortController().signal;
  const projectId = 'owner-project';
  const operation = { id: 'a'.repeat(48), body: { email: 'first@example.invalid', role: 'viewer' } };
  let reads = 0;
  let writes = 0;
  let retries = 0;
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/latex/projects/' + projectId + '/invitations');
    assert.equal(options.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    if (options.method === 'GET' && ++reads === 2) return Response.json({ invitations: [] });
    if (options.method === 'POST') {
      writes++;
      assert.equal(options.headers['Idempotency-Key'], operation.id);
      assert.deepEqual(JSON.parse(options.body), operation.body);
    }
    return Response.json({ error: 'invitation-unavailable' }, { status: 503 });
  });
  const options = { checkpointOwner, signal, onRetry: () => { retries++; } };
  assert.deepEqual((await readProjectInvitations(projectId, options)).invitations, []);
  await assert.rejects(createProjectInvitation(projectId, operation, options), { status: 503 });
  assert.deepEqual({ reads, writes, retries }, { reads: 2, writes: 1, retries: 1 });
});

test('retains a scoped pending Commenter draft without granting permission to submit it', async (t) => {
  const stored = new Map();
  const globals = {
    location: { pathname: '/latex/' },
    sessionStorage: {
      getItem: key => stored.get(key),
      setItem: (key, value) => stored.set(key, value),
      removeItem: key => stored.delete(key),
    },
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true });
  t.after(() => {
    for (const name of Object.keys(globals)) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else delete globalThis[name];
    }
  });
  t.mock.method(globalThis, 'fetch', () => assert.fail('Blocked draft was posted'));
  const projectId = 'owner-project';
  const operation = { id: 'c'.repeat(48), body: { email: 'first@example.invalid', role: 'commenter' } };
  const original = await openInvitationCreationDraft(checkpointOwner);
  original.save(projectId, operation);
  const restored = await openInvitationCreationDraft(checkpointOwner);
  assert.deepEqual(restored.restore(projectId), operation);
  assert.equal(restored.restore('another-project'), null);
  assert.equal((await openInvitationCreationDraft('T'.repeat(43))).restore(projectId), null);
  await assert.rejects(createProjectInvitation(projectId, restored.restore(projectId), { checkpointOwner }), { code: 'invite-input' });
  assert.deepEqual(restored.restore(projectId), operation);
  restored.clear(projectId);
  assert.equal(restored.restore(projectId), null);
});
