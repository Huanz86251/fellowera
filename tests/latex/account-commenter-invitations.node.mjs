import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { migrateLatexCommenterRoleSchema } from '../../scripts/latex-account-commenter-schema.mjs';
import { commenterReviewAccept } from '../../src/latex/accountEndpoint.js';
import { snapshot as projectSnapshot } from '../../src/latex/project.js';

const origin = 'https://named-review.example.test';
const auth = '/api/latex/auth';
const projects = '/api/latex/projects';
const acceptPath = '/api/latex/invitations/accept';
const sessionCookie = '__Host-strata-latex-session';
const loginCookie = '__Host-strata-latex-login';
const title = 'Estuary covariate review';
const actors = ['owner', 'legacy-editor', 'legacy-viewer', 'inbox-commenter', 'link-commenter', 'removed-commenter',
  'held-recipient', 'withdrawn-recipient', 'unrelated', 'expiry-recipient'];
const email = (subject) => subject + '@fixture.invalid';
const checksum = (bytes) => createHash('sha256').update(bytes).digest('hex');

function jsonRequest(headers, body, operation, method = 'POST') {
  return { method, headers: { ...headers, Origin: origin, 'Content-Type': 'application/json',
    ...(operation && { 'Idempotency-Key': operation }) }, body: JSON.stringify(body) };
}

function cookie(response, name) {
  return response.headers.getSetCookie().find(value => value.startsWith(name + '='))?.split(';')[0] ?? null;
}

async function result(response, status) {
  assert.equal(response.status, status, await response.clone().text());
  return status === 204 ? null : response.json();
}

function inspect(path, sql, ...values) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return db.prepare(sql).all(...values).map(row => ({ ...row })); } finally { db.close(); }
}

function capture(supportsCommenterInvitations) {
  const attempts = [];
  let holdNext = false;
  const deliver = async (event) => {
    attempts.push(event);
    if (holdNext) {
      holdNext = false;
      throw new Error('Synthetic unconfirmed delivery');
    }
  };
  if (supportsCommenterInvitations) deliver.supportsCommenterInvitations = true;
  return { deliver, attempts, withholdOnce: () => { holdNext = true; } };
}

async function socketStatus(base, projectId, headers) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const socket = new WebSocket(base.replace('http:', 'ws:') + '/api/latex/rooms/' + projectId,
    { headers, handshakeTimeout: 4000 });
  socket.once('unexpected-response', (_request, response) => {
    response.resume();
    resolve(response.statusCode);
  });
  socket.once('error', reject);
  socket.once('open', () => socket.close());
  socket.once('close', () => resolve(101));
  return promise;
}

test('accepts verified named Commenter invitations once and administers their records with issuance disabled', { timeout: 25_000 }, async (t) => {
  const folder = await mkdtemp('/tmp/latex-named-commenter-');
  const databasePath = join(folder, 'accounts.db');
  let time = 1_800_000_000_000;
  let live = null;
  const exchanged = [];
  const identity = {
    authorizationUrl({ state }) {
      const url = new URL('https://provider.fixture.invalid/authorize');
      url.searchParams.set('state', state);
      return url.href;
    },
    async exchangeCode({ code }) {
      assert.ok(actors.includes(code));
      exchanged.push(code);
      return { issuer: 'https://accounts.google.com', subject: code, displayName: code, verifiedEmail: email(code), authoritativeEmail: true };
    },
  };
  const baseConfig = { databasePath, siteOrigin: origin, identity, now: () => time, enableInvitationLogin: true, enableMcp: false,
    accountTurnstile: { siteKey: 'fixture-site-key', verify: async (_, action) => action === 'invite-email' } };
  let http;
  async function start(options = {}) {
    live = createLatexAccountServer({ ...baseConfig, ...options });
    live.listen(0, '127.0.0.1');
    await once(live, 'listening');
    http = 'http://127.0.0.1:' + live.address().port;
  }
  async function stop() {
    if (!live) return;
    const closed = once(live, 'close');
    live.closeRooms();
    live.close();
    await closed;
    live = null;
  }
  t.after(async () => {
    await stop();
    await rm(folder, { force: true, recursive: true });
  });
  const request = (path, options = {}) => fetch(http + path, { redirect: 'manual', signal: AbortSignal.timeout(5000), ...options });
  async function signIn(subject) {
    const opening = await request(auth + '/login?lang=en');
    assert.equal(opening.status, 303);
    const state = new URL(opening.headers.get('location')).searchParams.get('state');
    const parameters = new URLSearchParams({ state, code: subject });
    const callback = await request(auth + '/callback?' + parameters, { headers: { Cookie: cookie(opening, loginCookie) } });
    assert.equal(callback.status, 303);
    const account = cookie(callback, sessionCookie);
    assert.ok(account);
    const session = await result(await request(auth + '/session?include=checkpoint-owner', { headers: { Cookie: account } }), 200);
    assert.equal(session.signedIn, true);
    assert.match(session.checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
    return { Cookie: account, Origin: origin, 'X-Strata-Checkpoint-Owner': session.checkpointOwner };
  }

  const legacyCapture = capture(false);
  await start({ invitationEmail: legacyCapture.deliver });
  const people = Object.create(null);
  for (const subject of actors) people[subject] = await signIn(subject);
  const owner = people.owner;
  const create = async (label) => {
    const response = await request(projects, jsonRequest(owner, { title: label }, 'project-' + label.split(' ')[0]));
    const { projectId } = await result(response, 201);
    return [projectId, projects + '/' + projectId];
  };
  const [projectId, path] = await create(title);
  const [, sibling] = await create('Neighbor manuscript');
  const ownerInvitations = () => request(path + '/invitations', { headers: owner });
  const sharing = () => request(path + '/sharing', { headers: owner });
  const legacyCreate = (subject, role, operation = 'invite-' + subject, projectPath = path, headers = owner) =>
    request(projectPath + '/invitations', jsonRequest(headers, { email: email(subject), role }, operation));
  const invite = async (...args) => (await result(await legacyCreate(...args), 201)).invitation;
  const preview = (invitation, subject) => request(acceptPath, jsonRequest(people[subject], { token: invitation.token, action: 'preview' }));
  const accept = (invitation, subject, fromInbox = false) => request(acceptPath, jsonRequest(people[subject],
    fromInbox ? { invitationId: invitation.id } : { token: invitation.token }));
  const inbox = async (subject) => (await result(await request(projects + '?include=recipient-invitations', { headers: people[subject] }), 200)).recipientInvitations;
  let mailAttempt = 0;
  const mail = (invitation, locale) => request(path + '/invitations/' + invitation.id + '/email',
    jsonRequest(owner, { locale, challengeToken: 'fixture-invitation-' + ++mailAttempt }));
  const revoke = (invitation) => request(path + '/invitations/' + invitation.id + '/revoke', jsonRequest(owner, {}));
  const patchRole = (row, role, projectPath = path, headers = owner) =>
    request(projectPath + '/sharing/members/' + row.removalId, jsonRequest(headers, { role }, null, 'PATCH'));
  const role = (subject, projectPath = path) => request(projectPath + '/membership', { headers: people[subject] });
  const startInviteSignIn = (invitation) =>
    request(auth + '/login', jsonRequest({}, { token: invitation.token, lang: 'en' }));
  const version = async (headers = owner) => {
    const read = await request(path + '/snapshot', { headers });
    assert.equal(read.status, 200);
    return { revision: Number(read.headers.get('x-strata-project-revision')), bytes: new Uint8Array(await read.arrayBuffer()) };
  };

  assert.equal((await result(await ownerInvitations(), 200)).commenterInvitationsEnabled, undefined);
  assert.deepEqual(await result(await legacyCreate('inbox-commenter', 'commenter'), 400), { error: 'invite-input' });
  const legacyEditor = await invite('legacy-editor', 'editor');
  const legacyViewer = await invite('legacy-viewer', 'viewer');
  assert.ok((await result(await mail(legacyEditor, 'fr'), 200)).sentAt);
  assert.ok((await result(await mail(legacyViewer, 'fr'), 200)).sentAt);
  assert.deepEqual(legacyCapture.attempts.map(({ context }) => context.role), ['editor', 'viewer']);
  assert.deepEqual(await result(await accept(legacyEditor, 'legacy-editor'), 200), { projectId, role: 'editor', status: 'joined' });
  assert.deepEqual(await result(await accept(legacyViewer, 'legacy-viewer', true), 200), { projectId, role: 'viewer', status: 'joined' });
  const original = await version();
  assert.equal(original.revision, 1);
  await stop();

  assert.throws(() => createLatexAccountServer({ ...baseConfig, commenterInvitationsEnabled: true }), /Migrate the account database/u);
  assert.equal(migrateLatexCommenterRoleSchema(databasePath), 'migrated');
  await start({ commenterInvitationsEnabled: true, invitationEmail: legacyCapture.deliver });
  assert.equal((await result(await ownerInvitations(), 200)).commenterInvitationsEnabled, true);
  assert.equal((await request(path + '/invitations', { headers: people['legacy-viewer'] })).status, 403);
  assert.equal((await legacyCreate('inbox-commenter', 'commenter', 'non-owner-create', path, people['legacy-editor'])).status, 403);

  const badLink = await request(path + '/sharing', jsonRequest(owner, { role: 'commenter', duration: '24h', password: '' }, 'commenter-direct'));
  assert.deepEqual(await result(badLink, 400), { error: 'share-input' });
  const inReview = await invite('inbox-commenter', 'commenter');
  const linked = await invite('link-commenter', 'commenter');
  const removed = await invite('removed-commenter', 'commenter');
  const held = await invite('held-recipient', 'commenter');
  const withdrawn = await invite('withdrawn-recipient', 'commenter');
  assert.deepEqual(await invite('inbox-commenter', 'commenter'), inReview);
  assert.deepEqual(await result(await legacyCreate('inbox-commenter', 'viewer'), 409), { error: 'operation-conflict' });
  assert.deepEqual((await result(await ownerInvitations(), 200)).invitations.map(({ role }) => role), Array(5).fill('commenter'));
  assert.deepEqual(await result(await mail(inReview, 'fr'), 503), { error: 'invite-email-unavailable' });
  assert.equal(legacyCapture.attempts.length, 2);
  assert.equal(inspect(databasePath, 'SELECT count(*) AS count FROM latex_project_invitation_emails WHERE invitation_id = ?', inReview.id)[0].count, 0);
  assert.deepEqual((await inbox('inbox-commenter')).items, []);
  assert.deepEqual(await result(await preview(inReview, 'inbox-commenter'), 200), { role: 'commenter', projectTitle: title, inviterName: 'owner' });
  assert.deepEqual(await result(await preview(inReview, 'unrelated'), 403), { error: 'invite-email-mismatch' });
  assert.deepEqual(await result(await accept(inReview, 'unrelated'), 403), { error: 'invite-email-mismatch' });
  assert.deepEqual(await result(await accept(inReview, 'unrelated', true), 410), { error: 'invite-unavailable' });
  const issuedLogin = await startInviteSignIn(held);
  const { authorizationUrl } = await result(issuedLogin, 200);
  const heldState = new URL(authorizationUrl).searchParams.get('state');
  const heldLoginCookie = cookie(issuedLogin, loginCookie);
  assert.ok(heldState && heldLoginCookie);
  await stop();

  const captured = capture(true);
  await start({ commenterInvitationsEnabled: true, commenterReviewEnabled: true, invitationEmail: captured.deliver });
  captured.withholdOnce();
  assert.deepEqual(await result(await mail(inReview, 'fr'), 503), { error: 'invite-email-unconfirmed' });
  assert.deepEqual((await inbox('inbox-commenter')).items, [{
    id: inReview.id, role: 'commenter', expiresAt: inReview.expiresAt, projectTitle: title, inviterName: 'owner',
  }]);
  assert.deepEqual((await inbox('unrelated')).items, []);
  assert.ok((await result(await mail(inReview, 'ar'), 200)).sentAt);
  assert.equal(captured.attempts.length, 2);
  assert.deepEqual(captured.attempts[0], captured.attempts[1]);
  assert.equal(new URL(captured.attempts[1].link).searchParams.get('lang'), 'fr');
  assert.deepEqual(captured.attempts[1].context, {
    role: 'commenter', projectTitle: title, inviterName: 'owner', messageVersion: 2, expiresAt: inReview.expiresAt,
  });
  const joined = { projectId, role: 'commenter', status: 'joined' };
  const racing = await Promise.all([accept(inReview, 'inbox-commenter', true), accept(inReview, 'inbox-commenter')]);
  for (const response of racing) assert.deepEqual(await result(response, 200), joined);
  assert.deepEqual((await inbox('inbox-commenter')).items, []);
  assert.deepEqual(await result(await accept(linked, 'link-commenter'), 200), joined);
  assert.deepEqual(await result(await accept(removed, 'removed-commenter'), 200), joined);
  for (const invitation of [held, withdrawn]) assert.ok((await result(await mail(invitation, 'en'), 200)).sentAt);
  assert.equal(await result(await revoke(withdrawn), 204), null);
  assert.deepEqual(await result(await accept(withdrawn, 'withdrawn-recipient', true), 410), { error: 'invite-unavailable' });
  assert.deepEqual(await result(await preview(withdrawn, 'withdrawn-recipient'), 410), { error: 'invite-unavailable' });

  assert.deepEqual(await result(await accept(inReview, 'inbox-commenter'), 200), joined);
  const { projects: listing } = await result(await request(projects, { headers: people['inbox-commenter'] }), 200);
  assert.deepEqual(listing.map(({ id, role }) => [id, role]), [[projectId, 'commenter']]);
  const currentProject = await result(await request(path, { headers: people['inbox-commenter'] }), 200);
  assert.equal(currentProject.role, 'commenter');
  assert.equal(currentProject.sharedAccess, undefined);
  assert.equal((await result(await role('inbox-commenter'), 200)).role, 'commenter');
  assert.equal((await role('inbox-commenter', sibling)).status, 404);
  assert.equal(await socketStatus(http, projectId, people['inbox-commenter']), 403);
  assert.equal(await socketStatus(http, projectId, people['legacy-viewer']), 403);
  assert.equal(await socketStatus(http, projectId, people['legacy-editor']), 101);

  const password = 'local fixture password';
  const { link } = await result(await request(path + '/sharing',
    jsonRequest(owner, { role: 'editor', duration: '24h', password }, 'independent-editor-link')), 201);
  const guestResponse = await request('/api/latex/project-access/redeem', jsonRequest({}, { token: link.token, password }));
  assert.equal(guestResponse.status, 200);
  const guest = { Origin: origin, Cookie: cookie(guestResponse, '__Host-fellowera-project') };
  assert.ok(guest.Cookie);
  assert.equal(await socketStatus(http, projectId, guest), 101);
  const { link: viewerLink } = await result(await request(path + '/sharing',
    jsonRequest(owner, { role: 'viewer', duration: '24h', password: '' }, 'independent-viewer-link')), 201);
  const viewerGuestResponse = await request('/api/latex/project-access/redeem', jsonRequest({}, { token: viewerLink.token, password: '' }));
  assert.equal(viewerGuestResponse.status, 200);
  const viewerGuest = { Origin: origin, Cookie: cookie(viewerGuestResponse, '__Host-fellowera-project') };
  assert.equal((await result(await request(path + '/membership', { headers: viewerGuest }), 200)).role, 'viewer');
  assert.equal(await socketStatus(http, projectId, viewerGuest), 403);

  const reviewer = { ...people['inbox-commenter'], Accept: commenterReviewAccept };
  const read = await version(reviewer);
  assert.deepEqual(read, original);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, original.bytes);
  const source = projectSnapshot(doc).files['main.tex'];
  doc.destroy();
  const passage = String.raw`\documentclass`;
  const from = source.indexOf(passage);
  assert.ok(from >= 0);
  const note = { type: 'thread', revision: original.revision,
    anchor: { path: 'main.tex', from, to: from + passage.length, quote: passage }, body: 'Please explain these covariates.' };
  const thread = await result(await request(path + '/review', jsonRequest(reviewer, note, 'named-comment')), 201);
  assert.equal(thread.actor.role, 'commenter');
  const save = await request(path + '/snapshot', { method: 'PUT', headers: { ...reviewer,
    'Content-Type': 'application/vnd.strata.yjs-covered-update', 'Idempotency-Key': 'reviewer-source-save',
    'X-Strata-Expected-Revision': '1' }, body: read.bytes });
  const deniedSave = await save.json();
  assert.ok((save.status === 404 && deniedSave.error === 'not-found') ||
    (save.status === 403 && deniedSave.error === 'edit-access-required'));
  const roster = (await result(await sharing(), 200)).members;
  const row = (subject, members = roster) => members.find(({ displayName }) => displayName === subject);
  const alice = row('inbox-commenter');
  const bob = row('link-commenter');
  const dean = row('removed-commenter');
  for (const member of [alice, bob, dean]) assert.equal(member.role, 'commenter');
  const expiry = await invite('expiry-recipient', 'commenter');
  const pendingWithFlag = (await result(await ownerInvitations(), 200)).invitations;
  assert.deepEqual(pendingWithFlag.map(({ id }) => id).sort(), [held.id, expiry.id].sort());
  await stop();

  await start({ invitationEmail: captured.deliver });
  const ownerOff = await result(await ownerInvitations(), 200);
  assert.equal(ownerOff.commenterInvitationsEnabled, undefined);
  assert.deepEqual(ownerOff.invitations, pendingWithFlag);
  assert.deepEqual((await inbox('held-recipient')).items.map(({ role }) => role), ['commenter']);
  assert.deepEqual(await result(await legacyCreate('unrelated', 'commenter', 'disabled-create'), 400), { error: 'invite-input' });
  assert.deepEqual(await result(await preview(held, 'held-recipient'), 410), { error: 'invite-unavailable' });
  assert.deepEqual(await result(await accept(held, 'held-recipient', true), 410), { error: 'invite-unavailable' });
  assert.deepEqual(await result(await startInviteSignIn(held), 410), { error: 'invite-unavailable' });
  const providerCalls = exchanged.length;
  const staleCallback = new URLSearchParams({ state: heldState, code: 'held-recipient' });
  const deniedLogin = await request(auth + '/callback?' + staleCallback,
    { headers: { Cookie: heldLoginCookie, Accept: 'application/json' } });
  assert.deepEqual(await result(deniedLogin, 410), { error: 'invite-unavailable' });
  assert.equal(cookie(deniedLogin, sessionCookie), null);
  assert.equal(exchanged.length, providerCalls);
  assert.equal(await result(await revoke(held), 204), null);
  assert.deepEqual((await inbox('held-recipient')).items, []);
  assert.equal((await result(await role('inbox-commenter'), 200)).role, 'commenter');
  assert.equal(await socketStatus(http, projectId, people['inbox-commenter']), 403);
  assert.equal(await socketStatus(http, projectId, guest), 101);
  assert.deepEqual(await result(await accept(inReview, 'inbox-commenter', true), 200), joined);

  assert.equal((await patchRole(alice, 'viewer', path, people['legacy-editor'])).status, 404);
  assert.deepEqual(await result(await patchRole(alice, 'viewer', sibling), 409), { error: 'member-role-conflict' });
  assert.equal(await result(await patchRole(alice, 'viewer'), 204), null);
  assert.equal(await result(await patchRole(bob, 'editor'), 204), null);
  assert.deepEqual(await result(await patchRole(alice, 'editor'), 409), { error: 'member-role-conflict' });
  assert.equal(await result(await request(path + '/sharing/members/' + dean.removalId, { method: 'DELETE', headers: owner }), 204), null);
  const updated = (await result(await sharing(), 200)).members;
  assert.equal(row('inbox-commenter', updated).id, alice.id);
  assert.notEqual(row('inbox-commenter', updated).removalId, alice.removalId);
  assert.equal(row('inbox-commenter', updated).role, 'viewer');
  assert.equal(row('link-commenter', updated).role, 'editor');
  assert.equal(row('removed-commenter', updated), undefined);
  assert.equal((await result(await role('inbox-commenter'), 200)).role, 'viewer');
  assert.equal((await result(await role('link-commenter'), 200)).role, 'editor');
  assert.equal((await role('removed-commenter')).status, 404);
  assert.equal(await socketStatus(http, projectId, people['link-commenter']), 101);
  assert.deepEqual(await result(await accept(inReview, 'inbox-commenter', true), 200), joined);
  assert.deepEqual(await result(await accept(removed, 'removed-commenter'), 410), { error: 'invite-unavailable' });
  const history = await result(await request(path + '/review', { headers: { ...owner, Accept: commenterReviewAccept } }), 200);
  assert.deepEqual(history.events, [thread]);
  assert.equal((await request(path + '/review', { headers: owner })).status, 409);
  assert.deepEqual(await version(), original);
  for (const item of [inReview, linked, removed]) {
    assert.deepEqual(inspect(databasePath, 'SELECT role, accepted_role, accepted_status FROM latex_project_invitations WHERE id = ?', item.id),
      [{ role: 'commenter', accepted_role: 'commenter', accepted_status: 'joined' }]);
  }

  await stop();
  time = expiry.expiresAt;
  await start({ commenterInvitationsEnabled: true, invitationEmail: captured.deliver });
  people['expiry-recipient'] = await signIn('expiry-recipient');
  assert.deepEqual(await result(await preview(expiry, 'expiry-recipient'), 410), { error: 'invite-unavailable' });
  assert.deepEqual(await result(await accept(expiry, 'expiry-recipient'), 410), { error: 'invite-unavailable' });
  console.log(JSON.stringify({ savedRevision: original.revision, savedSha256: checksum(original.bytes), namedAcceptPaths: ['reserved-inbox', 'email-bound-link'],
    concurrentSameInviteReceipts: racing.length, legacyMailRoles: legacyCapture.attempts.map(({ context }) => context.role),
    capturedCommenterMailRetries: 2, emptyInboxForUnrelated: true, roleTransitionsWithFlagOff: ['viewer', 'editor', 'removed'],
    retiredAndExpiredInvitations: true, unchangedAuditRole: thread.actor.role, directGuestRooms: { editor: 101, viewer: 403 },
    namedCommenterRoom: 403, inFlightInviteLoginStoppedBeforeExternalExchange: true,
    namedCommenterSnapshotWrite: save.status, modelConfigured: false, actualMail: false }));
});
