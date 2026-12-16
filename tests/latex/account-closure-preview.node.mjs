import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as Y from 'yjs';
import { migrateLatexCommenterRoleSchema } from '../../scripts/latex-account-commenter-schema.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { accountProjectCatalogAccept } from '../../src/latex/accountEndpoint.js';
import { putProject } from '../../src/latex/project.js';

const site = 'https://closure.workbench.test';
const api = 'https://closure.account.test';
const auth = '/api/latex/auth';
const previewPath = auth + '/closure-preview';
const projects = '/api/latex/projects';
const markerHeader = 'X-Strata-Checkpoint-Owner';
const day = 24 * 60 * 60_000;
const savedText = 'Private manuscript text excluded from the impact list.\n';
const workingText = '% Private working-draft source excluded too.\n';
const options = { timeout: 12_000 };

async function reply(pending, status = 200) {
  const response = await pending;
  assert.equal(response.status, status, await response.clone().text());
  if (status !== 204) return response.json();
}

async function refuse(pending, status, error) {
  assert.deepEqual(await reply(pending, status), { error });
}

async function fixture(t, { split = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'latex-closure-preview-'));
  const databasePath = join(directory, 'accounts.sqlite');
  let time = Date.UTC(2026, 11, 12);
  const now = () => time;
  openLatexCloudStore(databasePath, { now }).close();
  migrateLatexCommenterRoleSchema(databasePath);
  const store = openLatexCloudStore(databasePath, { now, commenterInvitationsEnabled: true });
  const sessions = openLatexAccountSessions(databasePath, now);
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA foreign_keys = ON');
  const server = createLatexAccountServer({
    databasePath, now, siteOrigin: site, ...(split && { apiOrigin: api }), commenterInvitationsEnabled: true,
    identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail },
  });
  t.after(async () => {
    server.closeRooms();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    db.close();
    sessions.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: t.signal });
  const endpoint = 'http://127.0.0.1:' + server.address().port;

  function request(path, actor, { source = site, headers, ...settings } = {}) {
    return fetch(endpoint + path, { signal: t.signal, ...settings, headers: {
      ...(source !== null && { Origin: source }), ...actor?.headers, ...headers,
    } });
  }

  async function signIn(subject, displayName) {
    const email = subject + '@closure.fixture.invalid';
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const signed = sessions.completeLogin(token, { issuer: 'https://accounts.google.com', subject, displayName,
      verifiedEmail: email, authoritativeEmail: true }, { state });
    const actor = { accountId: sessions.principal(signed).accountId, headers: { Cookie: '__Host-strata-latex-session=' + signed }, email, displayName };
    const { checkpointOwner } = await reply(request(auth + '/session?include=checkpoint-owner', actor));
    assert.match(checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
    actor.headers[markerHeader] = checkpointOwner;
    return actor;
  }

  function provision(id, title, owner, members = [], { working = false } = {}) {
    const doc = new Y.Doc();
    try {
      putProject(doc, { title, main: 'main.tex', files: { 'main.tex': savedText } });
      const existing = members.filter(([, role]) => role !== 'commenter').map(([actor, role]) => ({ accountId: actor.accountId, role }));
      const { receipt } = store.provisionProject({ projectId: id, title, ownerId: owner.accountId, members: existing,
        payload: Y.encodeStateAsUpdate(doc) });
      const add = db.prepare("INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, 'commenter')");
      for (const [actor, role] of members) if (role === 'commenter') add.run(id, actor.accountId);
      if (working) {
        const main = doc.getMap('files').get('main.tex');
        main.insert(main.length, workingText);
        store.saveWorkingDraft({ accountId: owner.accountId }, id, receipt, undefined, () => Y.encodeStateAsUpdate(doc));
      }
      return receipt;
    } finally { doc.destroy(); }
  }

  function post(path, actor, input, headers) {
    return request(path, actor, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input) });
  }

  async function offer(id, owner, editor) {
    const path = projects + '/' + id;
    const { members } = await reply(request(path + '/sharing', owner));
    const memberId = members.find(member => member.role === 'editor' && member.displayName === editor.displayName)?.removalId;
    assert.ok(memberId);
    const { fingerprint } = await reply(post(path + '/transfer', owner, { action: 'preview', memberId }));
    return reply(post(path + '/transfer', owner, { action: 'offer', memberId, fingerprint }));
  }

  function preview(actor) {
    return reply(request(previewPath, actor));
  }

  return { db, now, advance: ms => { time += ms; }, request, post, signIn, provision, offer, preview, endpoint };
}

test('lists every owned and joined project and exposes collaborator labels and working drafts only at their existing scope', options, async t => {
  const f = await fixture(t);
  const [author, peer, noName, emailName, other] = await Promise.all([
    f.signIn('author', 'Sample Author'), f.signIn('peer', 'Named Researcher'), f.signIn('unnamed'),
    f.signIn('mailbox-name', 'custom@closure.fixture.invalid'), f.signIn('other', 'Other Author'),
  ]);

  // Neither side of the ordinary signed catalog can contain this account's complete inventory.
  const project = f.db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
  const member = f.db.prepare('INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, ?)');
  f.db.exec('BEGIN');
  for (let index = 0; index < 106; index++) {
    const serial = String(index).padStart(3, '0');
    project.run('owned-' + serial, author.accountId);
    project.run('shared-' + serial, other.accountId);
    member.run('shared-' + serial, author.accountId, index % 2 ? 'editor' : 'viewer');
  }
  // Old rows can carry a redundant member entry for their current owner.
  member.run('owned-000', author.accountId, 'viewer');
  f.db.exec('COMMIT');

  f.provision('zz-owned', 'Latest owned manuscript', author, [[peer, 'editor'], [noName, 'commenter'], [emailName, 'viewer']], { working: true });
  f.provision('zz-joined-editor', 'Joined editor draft', other, [[author, 'editor'], [peer, 'viewer']], { working: true });
  f.provision('zz-joined-viewer', 'Joined viewer draft', other, [[author, 'viewer'], [peer, 'editor']], { working: true });
  f.provision('zz-joined-commenter', 'Joined commenter draft', other, [[author, 'commenter'], [peer, 'editor']], { working: true });
  f.provision('stranger-only', 'Separate account only', other, [], { working: true });
  const raw = await f.request(previewPath, author);
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('Cache-Control'), 'private, no-store');
  const serialized = await raw.text();
  const result = JSON.parse(serialized);
  assert.equal(result.version, 1);
  assert.equal(result.ownedProjects.length, 107);
  assert.equal(result.joinedProjects.length, 109);
  assert.deepEqual(result.blockers, ['owned-projects']);
  assert.deepEqual(result.pendingTransfers, []);
  assert.deepEqual(result.ownedProjects[0], { id: 'owned-000', title: 'owned-000', revision: 0, hasWorkingDraft: false, collaborators: [] });
  assert.deepEqual(result.joinedProjects[0], { id: 'shared-000', title: 'shared-000', revision: 0, hasWorkingDraft: null, role: 'viewer' });
  const owned = result.ownedProjects.at(-1);
  assert.equal(owned.revision, 1);
  assert.equal(owned.title, 'Latest owned manuscript');
  assert.equal(owned.hasWorkingDraft, true);
  assert.deepEqual([...owned.collaborators].sort((a, b) => a.role.localeCompare(b.role)), [
    { role: 'commenter' }, { role: 'editor', displayName: 'Named Researcher' }, { role: 'viewer' },
  ]);
  assert.deepEqual(result.joinedProjects.filter(row => row.id.startsWith('zz-')), [
    { id: 'zz-joined-commenter', title: 'Joined commenter draft', revision: 1, hasWorkingDraft: null, role: 'commenter' },
    { id: 'zz-joined-editor', title: 'Joined editor draft', revision: 1, hasWorkingDraft: true, role: 'editor' },
    { id: 'zz-joined-viewer', title: 'Joined viewer draft', revision: 1, hasWorkingDraft: null, role: 'viewer' },
  ]);
  assert.ok(result.joinedProjects.every(row => !Object.hasOwn(row, 'collaborators')));
  for (const excluded of [savedText.trim(), workingText.trim(), 'Separate account only', emailName.displayName, noName.email,
    emailName.email, author.accountId, peer.accountId, author.headers[markerHeader], 'digest', 'snapshotId', 'removalId']) {
    assert.equal(serialized.includes(excluded), false, excluded);
  }
  const peerResult = await f.preview(peer);
  assert.deepEqual(peerResult.blockers, []);
  assert.deepEqual(peerResult.ownedProjects, []);
  assert.equal(peerResult.joinedProjects.find(({ id }) => id === 'zz-owned').hasWorkingDraft, true);
  assert.ok(peerResult.joinedProjects.every(row => !Object.hasOwn(row, 'collaborators')));
  assert.equal(JSON.stringify(peerResult).includes('Named Researcher'), false);
});

test('reads current offers only for the offering owner and exact receiving editor while every remaining owner project blocks', options, async t => {
  const f = await fixture(t);
  const [account, peer, other] = await Promise.all([
    f.signIn('account', 'Closure Account'), f.signIn('peer', 'Transfer Peer'), f.signIn('other', 'Separate Owner'),
  ]);
  f.provision('offer-out', 'Offer sent', account, [[peer, 'editor']]);
  f.provision('offer-in', 'Offer received', other, [[account, 'editor'], [peer, 'viewer']]);
  f.provision('stale-offer', 'Stale member grant', account, [[peer, 'editor']]);
  f.provision('expired-offer', 'Expired member grant', account, [[peer, 'editor']]);
  f.provision('declined-offer', 'Declined offer', account, [[peer, 'editor']]);
  f.provision('another-offer', 'Offer between other accounts', other, [[account, 'editor'], [peer, 'editor']]);
  const outgoing = await f.offer('offer-out', account, peer);
  const incoming = await f.offer('offer-in', other, account);
  await f.offer('stale-offer', account, peer);
  await f.offer('expired-offer', account, peer);
  const declined = await f.offer('declined-offer', account, peer);
  await f.offer('another-offer', other, peer);
  await reply(f.post(projects + '/declined-offer/transfer', peer, { action: 'decline', id: declined.id }));
  f.db.prepare("UPDATE latex_project_members SET role = 'viewer' WHERE project_id = 'stale-offer' AND account_id = ?").run(peer.accountId);
  f.db.prepare("UPDATE latex_project_transfers SET expires_ms = ? WHERE project_id = 'expired-offer'").run(f.now());
  const result = await f.preview(account);
  assert.deepEqual(result.blockers, ['owned-projects']);
  assert.deepEqual(result.ownedProjects.map(row => row.id), ['declined-offer', 'expired-offer', 'offer-out', 'stale-offer']);
  assert.deepEqual(result.pendingTransfers, [
    { projectId: 'offer-in', direction: 'incoming', expiresAt: incoming.expiresAt },
    { projectId: 'offer-out', direction: 'outgoing', expiresAt: outgoing.expiresAt },
  ]);
  result.pendingTransfers.forEach(({ expiresAt }) => assert.equal(new Date(expiresAt).getTime(), expiresAt));
  assert.ok(!JSON.stringify(result).includes(incoming.id));
  assert.ok(!JSON.stringify(result).includes(outgoing.id));
  assert.deepEqual((await f.preview(peer)).pendingTransfers.map(({ projectId, direction }) => ({ projectId, direction })), [
    { projectId: 'another-offer', direction: 'incoming' }, { projectId: 'offer-out', direction: 'incoming' },
  ]);
});

test('uses a signed cookie and exact checkpoint, never refreshes credentials or writes SQLite, and keeps method and origin checks', options, async t => {
  const f = await fixture(t);
  const [owner, second] = await Promise.all([f.signIn('owner', 'Preview Owner'), f.signIn('second', 'Other Account')]);
  f.provision('signed-project', 'Signed project', owner, [], { working: true });
  const { link } = await reply(f.post(projects + '/signed-project/sharing', owner, { role: 'viewer', duration: '1h', password: '' },
    { 'Idempotency-Key': 'preview-guest' }), 201);
  const redemption = await f.post('/api/latex/project-access/redeem', null, { token: link.token, password: '' });
  assert.equal(redemption.status, 200);
  const guest = { headers: { Cookie: redemption.headers.getSetCookie()[0].split(';', 1)[0] } };
  await refuse(f.request(previewPath), 401, 'sign-in-required');
  await refuse(f.request(previewPath, guest), 401, 'sign-in-required');
  await refuse(f.request(previewPath, owner, { headers: { [markerHeader]: second.headers[markerHeader] } }), 409, 'review-session-changed');
  await refuse(f.request(previewPath, { headers: { Cookie: owner.headers.Cookie } }), 409, 'review-session-changed');
  await refuse(f.request(previewPath, owner, { headers: { Authorization: 'Bearer synthetic-fixture' } }), 404, 'not-found');
  await refuse(f.request(previewPath, owner, { source: 'https://different.origin.test' }), 403, 'request-origin');
  await refuse(f.request(previewPath, owner, { source: null, headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, 'request-origin');
  await refuse(f.request(previewPath + '?accountId=second', owner), 400, 'account-closure-preview-input');
  const method = await f.post(previewPath, owner, {});
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('Allow'), 'GET');
  const cors = await f.request(previewPath, undefined, { method: 'OPTIONS', headers: {
    'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': markerHeader,
  } });
  assert.equal(cors.status, 204);
  assert.equal(cors.headers.get('Access-Control-Allow-Origin'), site);
  assert.equal(cors.headers.get('Access-Control-Allow-Methods'), 'GET');

  const withBody = await new Promise((resolve, reject) => {
    const pending = httpRequest(f.endpoint + previewPath, { method: 'GET', signal: t.signal,
      headers: { Origin: site, ...owner.headers, 'Content-Length': 1 } }, async response => {
      const chunks = [];
      for await (const part of response) chunks.push(part);
      resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) });
    });
    pending.on('error', reject);
    pending.end('x');
  });
  assert.deepEqual(withBody, { status: 400, body: { error: 'account-closure-preview-input' } });
  f.advance(day + 60_000);
  const dataVersion = f.db.prepare('PRAGMA data_version');
  const version = dataVersion.get().data_version;
  f.db.exec('BEGIN IMMEDIATE');
  try {
    const first = await f.request(previewPath, owner, { source: null });
    assert.equal(first.status, 200);
    assert.equal(first.headers.has('Set-Cookie'), false);
    assert.deepEqual((await first.json()).blockers, ['owned-projects']);
    assert.equal((await f.preview(owner)).ownedProjects[0].hasWorkingDraft, true);
  } finally { f.db.exec('ROLLBACK'); }
  assert.equal(dataVersion.get().data_version, version);
  await reply(f.request(auth + '/logout', owner, { method: 'POST' }), 204);
  await refuse(f.request(previewPath, owner), 401, 'sign-in-required');
  assert.deepEqual(await f.preview(second), { version: 1, ownedProjects: [], joinedProjects: [], pendingTransfers: [], blockers: [] });
});

test('checks request origin on the same-origin deployment too', options, async t => {
  const f = await fixture(t, { split: false });
  const account = await f.signIn('same-origin', 'Same Origin');
  assert.equal((await f.request(previewPath, account, { source: null, headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200);
  await refuse(f.request(previewPath, account, { source: 'https://different.origin.test' }), 403, 'request-origin');
  await refuse(f.request(previewPath, account, { source: null, headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, 'request-origin');
});

test('reads the exact signed catalog row beyond its first page with the same transfer controls and membership', options, async t => {
  const f = await fixture(t);
  const [owner, editor, outsider] = await Promise.all([
    f.signIn('owner', 'Catalog Owner'), f.signIn('editor', 'Catalog Editor'), f.signIn('outsider', 'Catalog Outsider'),
  ]);
  const project = f.db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
  f.db.exec('BEGIN');
  for (let index = 0; index < 103; index++) project.run('owned-' + String(index).padStart(3, '0'), owner.accountId);
  f.db.exec('COMMIT');
  const id = 'zz-late-project';
  f.provision(id, 'Late shared project', owner, [[editor, 'editor']]);
  const path = projects + '/' + id;
  const headers = { Accept: accountProjectCatalogAccept };
  const read = actor => f.request(path, actor, { headers });
  const readPage = (actor, query = '') => reply(f.request(projects + query, actor, { headers }));
  const first = await readPage(owner);
  assert.ok(first.hasMore);
  assert.ok(!first.projects.some(row => row.id === id));
  const available = await reply(read(owner));
  assert.equal(available.transfer, 'available');
  assert.ok(!Object.hasOwn(available, 'leaveId'));
  assert.equal((await reply(f.request(path, owner))).transfer, undefined);

  await f.offer(id, owner, editor);
  const outgoing = await reply(read(owner));
  const incoming = await reply(read(editor));
  const lastPage = await readPage(owner, '?after=' + first.nextCursor);
  const ownerRow = lastPage.projects.find(row => row.id === id);
  const memberRow = (await readPage(editor)).projects.find(row => row.id === id);
  assert.equal(outgoing.transfer, 'offered');
  assert.equal(incoming.transfer, 'incoming');
  assert.match(incoming.leaveId, /^[A-Za-z0-9_-]{43}$/u);
  assert.deepEqual(outgoing, ownerRow);
  assert.deepEqual(incoming, memberRow);
  const legacyEditor = await reply(f.request(path, editor));
  assert.equal(legacyEditor.transfer, undefined);
  assert.equal(legacyEditor.leaveId, incoming.leaveId);
  await refuse(f.request(path, editor, { headers: { ...headers, [markerHeader]: owner.headers[markerHeader] } }),
    409, 'review-session-changed');

  const { link } = await reply(f.post(path + '/sharing', owner, { role: 'editor', duration: '1h', password: '' },
    { 'Idempotency-Key': 'catalog-direct-link' }), 201);
  const redemption = await f.post('/api/latex/project-access/redeem', null, { token: link.token, password: '' });
  assert.equal(redemption.status, 200);
  const guest = { headers: { Cookie: redemption.headers.getSetCookie()[0].split(';', 1)[0] } };
  assert.equal((await reply(f.request(path, guest))).sharedAccess, true);
  await refuse(read(guest), 401, 'sign-in-required');
  const withGuest = actor => ({ ...actor, headers: { ...actor.headers, Cookie: actor.headers.Cookie + '; ' + guest.headers.Cookie } });
  await refuse(read(withGuest(outsider)), 404, 'not-found');
  assert.deepEqual(await reply(read(withGuest(editor))), incoming);
  await refuse(f.request(path, withGuest(editor), { headers: { ...headers, Authorization: 'Bearer synthetic-fixture' } }), 404, 'not-found');
  f.advance(31 * day);
  await refuse(read(owner), 401, 'sign-in-required');
});
