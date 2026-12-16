import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WebSocket } from 'ws';
import * as Y from 'yjs';
import { createLatexAccountBackup, restoreLatexAccountBackup } from '../../scripts/latex-account-backup.mjs';
import { migrateLatexCommenterRoleSchema } from '../../scripts/latex-account-commenter-schema.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { activateReviewArchiveLayout, packArchivedReviewEvent } from '../../scripts/latex-review-archive-storage.mjs';
import { commenterReviewAccept } from '../../src/latex/accountEndpoint.js';
import { reviewEventLimit } from '../../src/latex/cloudReviewAudience.js';
import { putProject } from '../../src/latex/project.js';

const siteOrigin = 'https://guest-review.example.test';
const projectId = '104';
const path = '/api/latex/projects/' + projectId;
const issue = path + '/sharing';
const redeem = '/api/latex/project-access/redeem';
const feed = path + '/guest-review';
const review = path + '/review';
const session = '/api/latex/auth/session?include=checkpoint-owner&project=' + projectId + '&guest=commenter';
const marker = 'X-Strata-Checkpoint-Owner';
const grant = { role: 'commenter', duration: '24h', password: '' };
const quote = 'Rainfall at station 07';
const thread = { type: 'thread', revision: 1, anchor: { path: 'main.tex', from: 0, to: quote.length, quote },
  body: 'Should the station be named in this caption?' };
const reply = threadId => ({ type: 'reply', threadId, body: 'A second thought about the caption.' });

function json(headers, body, operation) {
  return { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': operation },
    body: JSON.stringify(body) };
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'latex-guest-comments-'));
  const databasePath = join(dir, 'account.sqlite');
  let time = 1_800_000_000_000;
  const now = () => time;
  let server, base;
  async function stop() {
    server?.closeRooms();
    server?.closeAllConnections();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  const sessions = openLatexAccountSessions(databasePath, now);
  function member(subject) {
    const login = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(login.token, login.state));
    const token = sessions.completeLogin(login.token, { issuer: siteOrigin, subject, displayName: subject }, { state: login.state });
    const principal = sessions.principal(token);
    return { principal, headers: { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + token,
      [marker]: accountCheckpointOwner(token, principal), Accept: commenterReviewAccept } };
  }
  const owner = member('River');
  const editor = member('Estuary');
  sessions.close();
  const store = openLatexCloudStore(databasePath, { now });
  const doc = new Y.Doc();
  putProject(doc, { title: 'Field report', main: 'main.tex', files: { 'main.tex': quote + '.\n' } });
  const payload = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  store.provisionProject({ projectId, title: 'Field report', ownerId: owner.principal.accountId,
    members: [{ accountId: editor.principal.accountId, role: 'editor' }], payload });
  const legacy = store.createProjectShare(owner.principal, projectId, 'legacy', { ...grant, role: 'viewer' });
  store.close();
  function inspect(callback, file = databasePath) {
    const db = new DatabaseSync(file);
    try { return callback(db); } finally { db.close(); }
  }
  // Simulate the schema before the grant table existed. The viewer must survive both opens.
  inspect(db => {
    db.exec('DROP TABLE latex_project_share_commenters');
    db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run('105', owner.principal.accountId);
  });
  migrateLatexCommenterRoleSchema(databasePath);
  async function start(enabled = true) {
    await stop();
    server = createLatexAccountServer({ siteOrigin, databasePath, now, identity: {
      authorizationUrl() { assert.fail(); }, exchangeCode() { assert.fail(); },
    }, commenterInvitationsEnabled: enabled, commenterReviewEnabled: true });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = 'http://127.0.0.1:' + server.address().port;
  }
  await start();
  const request = (url, options) => fetch(base + url, { signal: AbortSignal.timeout(5_000), ...options });
  async function result(url, options, status) {
    const response = await request(url, options);
    assert.equal(response.status, status, url + ' ' + await response.clone().text());
    return response.status === 204 ? null : response.json();
  }
  const get = (url, headers, status = 200) => result(url, { headers }, status);
  const post = (url, headers, data, key, status = 201) => result(url, json(headers, data, key), status);
  const link = async (operation, input = grant) => (await post(issue, owner.headers, input, operation)).link;
  async function open({ token }, password = '', previous = {}) {
    const response = await request(redeem, json({ Origin: siteOrigin, ...previous }, { token, password }, 'redeem'));
    assert.equal(response.status, 200, await response.clone().text());
    const Cookie = response.headers.getSetCookie().find(value => value.startsWith('__Host-fellowera-project=')).split(';')[0];
    const receipt = await response.json();
    assert.equal(receipt.projectId, projectId);
    if (receipt.role === 'commenter') assert.match(receipt.checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
    return { Cookie, Origin: siteOrigin, ...(receipt.checkpointOwner && { [marker]: receipt.checkpointOwner }) };
  }
  return { start, stop, base: () => base, request, post, get, open, link, legacy, inspect, dir, databasePath,
    owner: owner.headers, editor: editor.headers, payload, advance: ms => { time += ms; } };
}

test('direct comments remain scoped to one guest lease, including both-cookie requests and interleaved team events', async t => {
  const { post, get, request, owner, editor, legacy, link, open, start, inspect, base, payload } = await fixture(t);
  const unsupported = '/api/latex/projects/105/sharing';
  assert.equal((await get(unsupported, owner)).guestCommenterEnabled, undefined);
  await post(unsupported, owner, grant, 'empty', 400);
  const protectedGrant = { ...grant, password: 'field notes' };
  const created = await link('guest-link', protectedGrant);
  assert.equal(created.role, 'commenter');
  assert.deepEqual(await link('guest-link', protectedGrant), created);
  await post(issue, owner, { ...protectedGrant, role: 'viewer' }, 'guest-link', 409);
  await post(issue, owner, grant, 'legacy', 409);
  await post(issue, editor, grant, 'non-owner', 404);
  await start();
  const listing = await get(issue, owner);
  assert.equal(listing.guestCommenterEnabled, true);
  assert.deepEqual(listing.links.map(item => item.role).sort(), ['commenter', 'viewer']);
  assert.equal(listing.links.find(item => item.id === created.id).token, created.token);
  const viewer = await open(legacy);
  const sharedEditor = await open(await link('edit', { ...grant, role: 'editor' }));
  for (const guest of [viewer, sharedEditor]) {
    await get(feed, { ...guest, [marker]: owner[marker] }, 401);
    await post(feed, guest, thread, 'invalid', 401);
  }
  for (const password of ['', 'incorrect']) {
    await post(redeem, { Origin: siteOrigin }, { token: created.token, password }, 'password', 403);
  }
  const a = await open(created, protectedGrant.password);
  const b = await open(created, protectedGrant.password);
  assert.notEqual(a[marker], b[marker]);
  assert.deepEqual(await open(created, '', a), a);
  assert.equal((await get(issue, owner)).links.find(item => item.id === created.id).activeSessions, 2);
  const both = { ...a, Cookie: owner.Cookie + '; ' + a.Cookie };
  for (const url of [feed, path + '?guest=commenter', path + '/snapshot?guest=commenter']) {
    await get(url, { Cookie: both.Cookie }, 409);
    await get(url, { ...both, [marker]: owner[marker] }, 409);
    await get(url, { ...both, [marker]: b[marker] }, 409);
    await get(url, owner, 401);
  }
  assert.deepEqual(await get(session, { Cookie: both.Cookie }), { signedIn: true, checkpointOwner: a[marker], guestCommenterEnabled: true });
  assert.deepEqual(await get(session, owner), { signedIn: false });
  assert.equal((await get(session.replace('&guest=commenter', ''), a)).checkpointOwner, a[marker]);
  const info = await get(path + '?guest=commenter', both);
  assert.equal(info.role, 'commenter');
  assert.equal(info.sharedAccess, true);
  assert.equal(info.guestCommenterEnabled, true);
  assert.equal(info.revision, 1);
  assert.equal((await get(path, a)).role, 'commenter');
  assert.equal((await get(path, { ...both, [marker]: owner[marker] })).role, 'owner');
  assert.deepEqual(new Uint8Array(await (await request(path + '/snapshot?guest=commenter', { headers: both })).arrayBuffer()), payload);
  assert.equal((await get(path + '/membership', a)).role, 'commenter');
  for (const headers of [a, both]) {
    const socket = new WebSocket(base().replace('http:', 'ws:') + '/api/latex/rooms/' + projectId, { headers });
    const [, rejected] = await once(socket, 'unexpected-response');
    rejected.resume();
    assert.equal(rejected.statusCode, 403);
    const save = await request(path + '/snapshot', { method: 'PUT', headers: { ...headers, 'X-Strata-Expected-Revision': '1',
      'Content-Type': 'application/vnd.strata.yjs-covered-update', 'Idempotency-Key': 'guest-save' }, body: payload });
    assert.equal(save.status, headers === a ? 403 : 409);
  }
  for (const url of [path, path + '/snapshot', path + '/storage', '/api/latex/projects']) await get(url, both, 409);
  for (const url of [review, path + '/ai-tasks', issue, path + '/storage', path + '/review-inbox', path + '/transfer',
    path + '?exportDraft=1', '/api/latex/projects', path + '/ai-tasks/1/shared-evidence']) await get(url, a, 401);
  await get(path + '/snapshots', a, 404);
  await post('/api/latex/mcp', a, {}, 'mcp', 404);
  await post(path + '/ai-tasks', a, {}, 'tasks', 401);
  await get(review, both, 409);
  await post(review, both, thread, 'as-member', 409);
  await get('/api/latex/projects/105/guest-review', both, 401);
  await post(feed, { ...a, Origin: 'https://unrelated.example.test' }, thread, 'origin', 403);
  await post(feed, { Cookie: a.Cookie, Origin: siteOrigin }, thread, 'no-marker', 409);
  await post(feed, { ...both, [marker]: owner[marker] }, thread, 'wrong-marker', 409);
  await post(feed, { ...a, Authorization: 'Bearer unrelated' }, thread, 'unrelated', 404);
  for (const query of ['?view=ai-activity', '?after=-1', '?after=1&after=2', '?after=9007199254740992']) await get(feed + query, a, 400);
  await post(feed + '?after=0', a, thread, 'after', 400);
  await post(feed, a, { ...thread, revision: 0 }, 'stale', 409);
  await post(feed, a, { ...thread, anchor: { ...thread.anchor, quote: quote.toUpperCase() } }, 'wrong', 422);
  await post(feed, a, { ...thread, actor: { role: 'owner' } }, 'identity', 400);
  for (const type of ['ai-access', 'resolve', 'reopen', 'resolve-at-capacity', 'decide']) {
    await post(feed, a, { type, threadId: 1 }, type, 403);
  }
  await post(feed, a, { ...thread, aiAccess: true }, 'ai', 403);
  await post(review, owner, { ...thread, body: 'Private opening' }, 'internal');
  const first = await post(feed, both, thread, 'root');
  assert.equal(first.id, 2);
  assert.equal(first.threadId, 2);
  assert.equal(first.aiAccess, false);
  assert.match(first.actor.id, /^[A-Za-z0-9_-]{43}$/u);
  assert.deepEqual(first.actor, { id: first.actor.id, role: 'commenter', guest: true, displayName: 'Guest commenter' });
  assert.deepEqual(await post(feed, a, thread, 'root', 200), first);
  await post(feed, a, { ...thread, body: 'changed' }, 'root', 409);
  await post(feed, a, reply(1), 'team-only', 404);
  await post(feed, a, reply('2'), 'id-as-string', 400);
  await post(feed, b, reply(2), 'cross', 404);
  assert.deepEqual((await get(feed, b)).events, []);
  const other = await post(feed, b, thread, 'root');
  assert.notEqual(other.actor.id, first.actor.id);
  await post(review, editor, { ...reply(2), body: 'Private team reply' }, 'member');
  const follow = await post(feed, a, reply(2), 'follow');
  assert.equal(follow.id, 5);
  assert.deepEqual(follow.actor, first.actor);
  assert.deepEqual(await get(feed + '?after=0', both), {
    guestReview: true, commenterReviewEnabled: true, hasMore: false, events: [first, follow],
  });
  assert.deepEqual((await get(feed + '?after=2', a)).events, [follow]);
  assert.deepEqual((await get(feed, b)).events, [other]);
  const team = (await get(review, editor)).events;
  assert.deepEqual(team.map(event => event.id), [1, 2, 3, 4, 5]);
  assert.deepEqual([team[1], team[2], team[4]], [first, other, follow]);
  const change = await post(review, owner, { type: 'ai-access', threadId: 2, aiAccess: true, expectedAiAccessEventId: 2 }, 'audience');
  await post(feed, a, reply(2), 'late', 409);
  await post(feed, a, { ...reply(2), expectedAiAccessEventId: change.id }, 'forced', 409);
  assert.deepEqual((await get(feed, a)).events, [first, follow]);
  assert.deepEqual(new Uint8Array(await (await request(path + '/snapshot', { headers: owner })).arrayBuffer()), payload);
  assert.equal(inspect(db => db.prepare('SELECT writes FROM latex_project_share_commenters WHERE link_id = ?').get(created.id)).writes, 3);
  await start(false);
  assert.equal((await get(issue, owner)).guestCommenterEnabled, undefined);
  await post(issue, owner, grant, 'disabled', 400);
  await post(redeem, { Origin: siteOrigin }, { token: created.token, password: protectedGrant.password }, 'off', 410);
  await get(feed, a, 404);
  await start();
  assert.deepEqual(await post(feed, a, thread, 'root', 200), first);
  await open(legacy, '', a);
  await get(feed, a, 401);
  const fresh = await open(created, protectedGrant.password);
  assert.deepEqual((await get(feed, fresh)).events, []);
});

test('rechecks guest authorization after a stalled body, before replay, on lease expiry and after ownership transfer', async t => {
  const { base, request, post, get, owner, editor, open, link, inspect, advance } = await fixture(t);
  const created = await link('revoke');
  const a = await open(created);
  const both = { ...a, Cookie: a.Cookie + '; ' + owner.Cookie };
  const first = await post(feed, a, thread, 'first');
  const pending = httpRequest(base() + feed, { method: 'POST', headers: { ...both, Expect: '100-continue',
    'Content-Type': 'application/json', 'Idempotency-Key': 'pending' }, signal: AbortSignal.timeout(5_000) });
  const continued = once(pending, 'continue');
  const response = once(pending, 'response');
  pending.flushHeaders();
  await continued;
  const revoked = await request(issue + '/' + created.id, { method: 'DELETE', headers: owner });
  assert.equal(revoked.status, 204);
  pending.end(JSON.stringify(reply(first.id)));
  const [refusal] = await response;
  refusal.resume();
  assert.equal(refusal.statusCode, 401);
  await post(feed, both, thread, 'first', 401);
  await get(feed, both, 401);
  await get(path + '?guest=commenter', both, 401);
  await get(path + '/snapshot?guest=commenter', both, 401);
  assert.deepEqual(await get(session, both), { signedIn: false });
  await post(issue, owner, grant, 'revoke', 410);
  await post(issue, owner, { ...grant, role: 'viewer' }, 'revoke', 409);
  assert.deepEqual((await get(review, owner)).events, [first]);

  const short = await link('hour', { ...grant, duration: '1h' });
  const b = await open(short);
  const day = await link('day');
  const c = await open(day);
  const hour = 3_600_000;
  advance(hour);
  await get(feed, b, 401);
  await post(feed, b, thread, 'expired', 401);
  await post(redeem, { Origin: siteOrigin }, { token: short.token, password: '' }, 'expired', 410);
  const active = await post(feed, c, thread, 'active');
  advance(3 * hour);
  await get(feed, c, 401);
  const renewed = await open(day);
  assert.deepEqual((await get(feed, renewed)).events, []);
  await post(feed, renewed, reply(active.id), 'renewed', 404);

  const transfer = path + '/transfer';
  const memberId = (await get(issue, owner)).members.find(item => item.role === 'editor').removalId;
  const { fingerprint } = await post(transfer, owner, { action: 'preview', memberId }, 'preview', 200);
  const { id } = await post(transfer, owner, { action: 'offer', memberId, fingerprint }, 'offer', 200);
  const incoming = await get(transfer, editor);
  await post(transfer, editor, { action: 'accept', id, fingerprint: incoming.fingerprint }, 'accept', 200);
  await get(feed, renewed, 401);
  await post(redeem, { Origin: siteOrigin }, { token: day.token, password: '' }, 'after-transfer', 410);
  assert.deepEqual((await get(review, editor)).events, [first, active]);
  assert.equal(inspect(db => db.prepare('SELECT count(*) AS n FROM latex_project_share_sessions').get()).n, 0);
});

test('pages sparse events, replays after a concurrent save, and charges a bounded allocation across all leases', async t => {
  const { request, post, get, owner, editor, open, link, inspect, payload } = await fixture(t);
  const created = await link('shared');
  const a = await open(created);
  const b = await open(created);
  const root = await post(feed, a, thread, 'first');
  const doc = new Y.Doc();
  Y.applyUpdate(doc, payload);
  doc.getMap('files').get('main.tex').insert(0, 'Updated. ');
  const save = await request(path + '/snapshot', { method: 'PUT', headers: { ...editor, 'X-Strata-Expected-Revision': '1',
    'Content-Type': 'application/vnd.strata.yjs-covered-update', 'Idempotency-Key': 'new-save' }, body: Y.encodeStateAsUpdate(doc) });
  doc.destroy();
  assert.equal(save.status, 200, await save.text());
  assert.deepEqual(await post(feed, a, thread, 'first', 200), root);
  await post(feed, a, thread, 'outdated', 409);
  await post(feed, a, { ...thread, revision: 2 }, 'moved', 422);
  const updated = { ...thread, revision: 2, anchor: { ...thread.anchor, from: 9, to: quote.length + 9 } };
  const second = await post(feed, b, updated, 'second');
  const allowance = Math.floor(reviewEventLimit / 5);
  const expected = [root];
  for (let index = 2; index < allowance; index++) {
    if (index === 101) await post(review, owner, reply(root.id), 'private');
    expected.push(await post(feed, a, reply(root.id), String(index)));
  }
  const events = [];
  let more;
  do {
    const page = await get(feed + '?after=' + (events.at(-1)?.id ?? 0), a);
    events.push(...page.events);
    more = page.hasMore;
    if (more) assert.equal(page.events.length, 100);
  } while (more);
  assert.deepEqual(events, expected);
  assert.deepEqual(await post(feed, b, reply(second.id), 'over', 507), { error: 'guest-review-limit' });
  assert.deepEqual(await post(feed, a, thread, 'first', 200), root);
  assert.equal(inspect(db => db.prepare('SELECT writes FROM latex_project_share_commenters').get()).writes, allowance);
  await post(review, owner, reply(root.id), 'member-after-limit');
  assert.equal((await get(path, owner)).revision, 2);
});

test('guest attribution survives archived event projection and backup without restoring link authority', async t => {
  const { post, get, owner, open, link, inspect, stop, start, databasePath, dir } = await fixture(t);
  const created = await link('archive');
  const guest = await open(created);
  const note = { ...thread, body: 'Seasonal variation. '.repeat(80) };
  const event = await post(feed, guest, note, 'message');
  await post(review, owner, { type: 'resolve', threadId: event.id }, 'close');
  await post(feed, guest, reply(event.id), 'closed', 409);
  await stop();
  inspect(db => {
    db.exec('BEGIN IMMEDIATE');
    activateReviewArchiveLayout(db);
    const rows = db.prepare('SELECT event_id, event_frame FROM latex_review_events WHERE project_id = ?').all(projectId);
    for (const row of rows) {
      const { frame, digest, packed } = packArchivedReviewEvent(row.event_frame);
      if (row.event_id === event.id) assert.ok(packed);
      db.prepare('UPDATE latex_review_events SET event_frame = ?, archive_body = ?, archive_event_sha256 = ? WHERE project_id = ? AND event_id = ?')
        .run(frame, packed, digest, projectId, row.event_id);
    }
    db.exec('COMMIT');
  });
  await start();
  assert.deepEqual(await post(feed, guest, note, 'message', 200), event);
  assert.deepEqual((await get(feed, guest)).events, [event]);
  assert.deepEqual((await get(review, owner)).events[0], event);
  await stop();
  const options = { keyFile: join(dir, 'backup.key'), archive: join(dir, 'backup.bin') };
  await writeFile(options.keyFile, randomBytes(32), { mode: 0o600 });
  await createLatexAccountBackup({ ...options, database: databasePath });
  const database = join(dir, 'restored.sqlite');
  await restoreLatexAccountBackup({ ...options, database });
  inspect(db => {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('SELECT count(*) AS n FROM latex_project_share_sessions').get().n, 0);
    assert.equal(db.prepare('SELECT revoked FROM latex_project_share_links WHERE id = ?').get(created.id).revoked, 1);
    assert.equal(db.prepare('SELECT writes FROM latex_project_share_commenters WHERE link_id = ?').get(created.id).writes, 1);
    const restored = db.prepare('SELECT event_frame FROM latex_review_events WHERE project_id = ? AND event_id = ?').get(projectId, event.id);
    assert.deepEqual(JSON.parse(restored.event_frame).actor, event.actor);
  }, database);
});
