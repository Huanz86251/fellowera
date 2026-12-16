import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket } from 'ws';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { migrateLatexCommenterRoleSchema } from '../../scripts/latex-account-commenter-schema.mjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { accountProjectCatalogAccept } from '../../src/latex/accountEndpoint.js';
import { putProject } from '../../src/latex/project.js';

const origin = 'https://leave.example.test';
const apiOrigin = 'https://account.leave.example.test';
const auth = '/api/latex/auth';
const projects = '/api/latex/projects';
const checkpointHeader = 'X-Strata-Checkpoint-Owner';
const title = 'Shared canvas';
const initialText = 'Existing source in the saved version.\n';
const manuscript = 'z-manuscript';
const project = (id = manuscript) => projects + '/' + id;
const membership = id => project(id) + '/membership';
const leaveInput = membershipId => ({ action: 'leave', membershipId });
const testLimits = { timeout: 15_000 };

async function reply(pending, status = 200) {
  const response = await pending;
  assert.equal(response.status, status, await response.clone().text());
  if (status !== 204) return response.json();
}

async function rejected(pending, status, error) {
  assert.deepEqual(await reply(pending, status), { error });
}

function waitFor(source, name, matches, signal) {
  return new Promise((resolve, reject) => {
    const remove = () => {
      source.off(name, listener);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => { remove(); reject(signal.reason); };
    const listener = (value, ...details) => {
      if (!matches(value, ...details)) return;
      remove();
      resolve(value);
    };
    source.on(name, listener);
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'latex-member-leave-'));
  const databasePath = join(directory, 'account.sqlite');
  const now = () => Date.UTC(2026, 11, 12);
  openLatexCloudStore(databasePath, { now }).close();
  migrateLatexCommenterRoleSchema(databasePath);
  const store = openLatexCloudStore(databasePath, { now, commenterInvitationsEnabled: true });
  const sessions = openLatexAccountSessions(databasePath, now);
  const db = new DatabaseSync(databasePath);
  const rooms = new Set();
  const server = createLatexAccountServer({ databasePath, now, siteOrigin: origin, apiOrigin, workingDraftMs: 60_000,
    commenterInvitationsEnabled: true, identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail } });
  t.after(async () => {
    for (const room of rooms) room.close();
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
  const base = 'http://127.0.0.1:' + server.address().port;

  function request(path, actor, { headers, ...options } = {}) {
    return fetch(base + path, { signal: t.signal, ...options, headers: { Origin: origin, ...actor?.headers, ...headers } });
  }

  function post(path, actor, input, headers) {
    return request(path, actor, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input) });
  }

  async function signIn(subject) {
    const email = subject + '@account.fixture.invalid';
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const signed = sessions.completeLogin(token, { issuer: 'https://identity.leave.example.test', subject, displayName: subject,
      verifiedEmail: email, authoritativeEmail: true }, { state });
    const accountId = sessions.principal(signed).accountId;
    const headers = { Cookie: '__Host-strata-latex-session=' + signed };
    const { checkpointOwner } = await reply(request(auth + '/session?include=checkpoint-owner', { headers }));
    assert.match(checkpointOwner, /^[A-Za-z0-9_-]{43}$/u);
    headers[checkpointHeader] = checkpointOwner;
    return { subject, accountId, email, headers };
  }

  function provision(owner, members, id = manuscript) {
    const doc = new Y.Doc();
    try {
      putProject(doc, { title, main: 'main.tex', files: { 'main.tex': initialText } });
      return store.provisionProject({ projectId: id, ownerId: owner.accountId, title, members: members.map(([member, role]) =>
        ({ accountId: member.accountId, role })), payload: Y.encodeStateAsUpdate(doc) }).receipt;
    } finally { doc.destroy(); }
  }

  async function room(actor, id = manuscript) {
    const doc = new Y.Doc();
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/api/latex/rooms/' + id, {
      origin, headers: { Cookie: actor.headers.Cookie },
    });
    const connection = {
      close() { rooms.delete(connection); ws.terminate(); doc.destroy(); },
    };
    rooms.add(connection);
    const synced = Promise.withResolvers();
    ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      const decoder = decoding.createDecoder(data);
      if (decoding.readVarUint(decoder) !== 0) return;
      const type = decoding.readVarUint(decoder);
      if (type === sync.messageYjsSyncStep2 || type === sync.messageYjsUpdate) {
        Y.applyUpdate(doc, decoding.readVarUint8Array(decoder));
        if (type === sync.messageYjsSyncStep2) synced.resolve();
      }
    });
    function control(type, status) {
      return waitFor(ws, 'message', (data, isBinary) => {
        if (isBinary) return false;
        const message = JSON.parse(data.toString());
        return message.type === type && (status === undefined || message.status === status);
      }, t.signal);
    }
    await once(ws, 'open', { signal: t.signal });
    const hello = control('checkpoint-ready');
    ws.send(Buffer.from('Strata/checkpoint-v1'));
    await hello;
    const tracking = control('working-draft');
    ws.send(Buffer.from('Strata/working-draft-v1'));
    const query = encoding.createEncoder();
    encoding.writeVarUint(query, 0);
    sync.writeSyncStep1(query, doc);
    ws.send(encoding.toUint8Array(query));
    await Promise.all([tracking, synced.promise]);
    const source = doc.getMap('files').get('main.tex');
    return { ws, source, control, async append(text) {
      const pending = control('working-draft', 'pending');
      const prior = Y.encodeStateVector(doc);
      source.insert(source.length, text);
      const frame = encoding.createEncoder();
      encoding.writeVarUint(frame, 0);
      sync.writeUpdate(frame, Y.encodeStateAsUpdate(doc, prior));
      ws.send(encoding.toUint8Array(frame));
      await pending;
    } };
  }

  function cold(id = manuscript) {
    const state = store.loadRoomState(id, { includeHead: true, includeWorkingDraft: true, verifySavedHead: true });
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state.update);
      return { ...state, text: doc.getMap('files').get('main.tex').toString() };
    } finally { doc.destroy(); }
  }

  const catalog = (actor, query = '') => reply(request(projects + query, actor, { headers: { Accept: accountProjectCatalogAccept } }));
  const leave = (actor, leaveId, id) => post(membership(id), actor, leaveInput(leaveId));
  const info = (actor, id) => reply(request(project(id), actor));
  const invite = (owner, recipient, role, operation) => reply(post(project() + '/invitations', owner, { email: recipient.email, role },
    { 'Idempotency-Key': operation }), 201).then(value => value.invitation);
  const accept = (actor, invitation) => post('/api/latex/invitations/accept', actor, { token: invitation.token });

  function pauseLeave(actor, leaveId) {
    const body = JSON.stringify(leaveInput(leaveId));
    const result = Promise.withResolvers();
    const pending = httpRequest(base + membership(), { method: 'POST', signal: t.signal, headers: {
      Origin: origin, ...actor.headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Expect: '100-continue',
    } }, async response => {
      const parts = [];
      for await (const part of response) parts.push(part);
      result.resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(parts).toString()) });
    });
    pending.once('error', result.reject);
    const admitted = once(pending, 'continue', { signal: t.signal });
    pending.flushHeaders();
    return { admitted, finish() { pending.end(body); return result.promise; } };
  }

  return { db, signIn, request, post, provision, room, cold, catalog, leave, info, invite, accept, pauseLeave };
}

test('the signed catalog exposes only the caller’s current named member grant on every page and in the inbox', testLimits, async t => {
  const f = await fixture(t);
  const [owner, editor, commenter, viewer, other] = await Promise.all(['Owner', 'Editor', 'Commenter', 'Viewer', 'Other'].map(f.signIn));
  f.provision(owner, [[editor, 'editor'], [viewer, 'viewer']]);
  await reply(f.accept(commenter, await f.invite(owner, commenter, 'commenter', 'invite-commenter')));
  f.provision(editor, [], 'a-owned-by-editor');
  f.db.exec('BEGIN');
  const insertProject = f.db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)');
  const insertMember = f.db.prepare("INSERT INTO latex_project_members (project_id, account_id, role) VALUES (?, ?, 'viewer')");
  for (let index = 0; index < 102; index++) {
    const id = 'page-' + String(index).padStart(3, '0');
    insertProject.run(id, other.accountId);
    insertMember.run(id, editor.accountId);
  }
  f.db.exec('COMMIT');
  const first = await f.catalog(editor, '?include=recipient-invitations');
  assert.equal(first.recipientInvitations.version, 1);
  assert.equal(first.projects.length, 100);
  assert.equal(first.projects[0].role, 'owner');
  assert.equal(Object.hasOwn(first.projects[0], 'leaveId'), false);
  first.projects.slice(1).forEach(row => assert.match(row.leaveId, /^[A-Za-z0-9_-]{43}$/u));
  const second = await f.catalog(editor, '?after=' + first.nextCursor);
  assert.equal(second.nextCursor, null);
  const named = second.projects.find(row => row.id === manuscript);
  assert.match(named.leaveId, /^[A-Za-z0-9_-]{43}$/u);
  assert.equal((await f.info(editor)).leaveId, named.leaveId);
  assert.equal(Object.hasOwn((await f.catalog(owner)).projects[0], 'leaveId'), false);
  for (const [actor, role] of [[commenter, 'commenter'], [viewer, 'viewer']]) {
    const row = (await f.catalog(actor)).projects[0];
    assert.equal(row.role, role);
    assert.match(row.leaveId, /^[A-Za-z0-9_-]{43}$/u);
    assert.notEqual(row.leaveId, named.leaveId);
    assert.equal((await f.info(actor)).leaveId, row.leaveId);
    assert.equal((await reply(f.request(membership(), actor))).role, role);
  }
  const { projects: legacy } = await reply(f.request(projects, editor));
  assert.ok(legacy.every(row => !Object.hasOwn(row, 'leaveId')));
  for (const headers of [{ [checkpointHeader]: '' }, { [checkpointHeader]: owner.headers[checkpointHeader] }]) {
    const info = await reply(f.request(project(), editor, { headers }));
    assert.equal(Object.hasOwn(info, 'leaveId'), false);
  }
  const preflight = await f.request(membership(), undefined, { method: 'OPTIONS', headers: {
    'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-strata-checkpoint-owner',
  } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /POST/u);
});

test('leave rejects another actor, a prior role, a replaced grant and a prior owner', testLimits, async t => {
  const f = await fixture(t);
  const [owner, editor, successor, viewer, commenter, stranger] =
    await Promise.all(['Owner', 'Editor', 'Successor', 'Viewer', 'Commenter', 'Stranger'].map(f.signIn));
  f.provision(owner, [[successor, 'editor'], [viewer, 'viewer']]);
  await reply(f.accept(commenter, await f.invite(owner, commenter, 'commenter', 'invite-commenter')));
  const firstInvite = await f.invite(owner, editor, 'editor', 'invite-first');
  await reply(f.accept(editor, firstInvite));
  const editorId = (await f.info(editor)).leaveId;
  const { members } = await reply(f.request(project() + '/sharing', owner));
  const manageEditor = members.find(member => member.displayName === editor.subject).removalId;
  assert.notEqual(editorId, manageEditor);
  const viewerId = (await f.info(viewer)).leaveId;
  const commenterId = (await f.info(commenter)).leaveId;
  await rejected(f.leave(owner, editorId), 409, 'membership-changed');
  await rejected(f.leave(stranger, editorId), 409, 'membership-changed');
  await rejected(f.leave(editor, viewerId), 409, 'membership-changed');
  await rejected(f.leave(editor, manageEditor), 409, 'membership-changed');
  await rejected(f.post(membership(), editor, { ...leaveInput(editorId), accountId: viewer.accountId }), 400, 'membership-input');
  await rejected(f.post(membership(), editor, leaveInput(editorId), { Origin: 'https://untrusted.example.test' }), 403, 'request-origin');
  await rejected(f.post(membership(), editor, leaveInput(editorId), { [checkpointHeader]: viewer.headers[checkpointHeader] }), 409, 'review-session-changed');
  await reply(f.request(project() + '/sharing/members/' + manageEditor, owner, { method: 'PATCH', headers: {
    'Content-Type': 'application/json',
  }, body: JSON.stringify({ role: 'viewer' }) }), 204);
  await rejected(f.leave(editor, editorId), 409, 'membership-changed');
  const viewerEditor = await f.info(editor);
  assert.equal(viewerEditor.role, 'viewer');
  assert.notEqual(viewerEditor.leaveId, editorId);
  await reply(f.leave(editor, viewerEditor.leaveId), 204);
  await rejected(f.leave(editor, viewerEditor.leaveId), 409, 'membership-changed');
  await rejected(f.accept(editor, firstInvite), 410, 'invite-unavailable');
  const secondInvite = await f.invite(owner, editor, 'editor', 'invite-again');
  await reply(f.accept(editor, secondInvite));
  const rejoined = (await f.info(editor)).leaveId;
  assert.notEqual(rejoined, editorId);
  await rejected(f.leave(editor, editorId), 409, 'membership-changed');
  assert.equal((await f.info(editor)).role, 'editor');

  const memberId = members.find(member => member.displayName === successor.subject).removalId;
  const transfer = project() + '/transfer';
  const { fingerprint } = await reply(f.post(transfer, owner, { action: 'preview', memberId }));
  const { id } = await reply(f.post(transfer, owner, { action: 'offer', memberId, fingerprint }));
  assert.equal((await reply(f.post(transfer, successor, { action: 'accept', id, fingerprint }))).state, 'accepted');
  await rejected(f.leave(viewer, viewerId), 409, 'membership-changed');
  await rejected(f.leave(commenter, commenterId), 409, 'membership-changed');
  await rejected(f.leave(editor, rejoined), 409, 'membership-changed');
  assert.equal(Object.hasOwn(await f.info(successor), 'leaveId'), false);
  for (const actor of [viewer, commenter, editor]) {
    await reply(f.leave(actor, (await f.info(actor)).leaveId), 204);
    await rejected(f.request(membership(), actor), 404, 'not-found');
  }
  assert.equal((await f.info(owner)).role, 'editor');
  assert.equal((await f.info(successor)).role, 'owner');
});

test('leaving keeps pending edits, other room peers and guest access, and invalidates a transfer to the departing editor', testLimits, async t => {
  const f = await fixture(t);
  const [owner, editor, peer, viewer] = await Promise.all(['Owner', 'Editor', 'Peer', 'Viewer'].map(f.signIn));
  f.provision(owner, [[editor, 'editor'], [peer, 'editor'], [viewer, 'viewer']]);
  const { link } = await reply(f.post(project() + '/sharing', owner, { role: 'editor', duration: '1h', password: '' },
    { 'Idempotency-Key': 'independent-link' }), 201);
  const session = await f.post('/api/latex/project-access/redeem', null, { token: link.token, password: '' });
  assert.equal(session.status, 200);
  const guest = { headers: { Cookie: session.headers.getSetCookie()[0].split(';')[0] } };
  const guestInfo = await f.info(guest);
  assert.equal(guestInfo.sharedAccess, true);
  assert.equal(Object.hasOwn(guestInfo, 'leaveId'), false);
  const combined = { headers: { ...viewer.headers, Cookie: viewer.headers.Cookie + '; ' + guest.headers.Cookie } };
  assert.equal((await f.info(combined)).role, 'viewer');
  assert.equal((await f.info(combined)).leaveId, (await f.info(viewer)).leaveId);
  assert.equal((await reply(f.request(membership(), combined))).role, 'editor');
  const sessionPath = auth + '/session?include=checkpoint-owner&project=' + manuscript;
  assert.equal((await reply(f.request(sessionPath, combined))).checkpointOwner, viewer.headers[checkpointHeader]);
  const guestCheckpoint = (await reply(f.request(sessionPath, guest))).checkpointOwner;
  assert.equal((await reply(f.request(sessionPath, combined, { headers: { [checkpointHeader]: guestCheckpoint } }))).checkpointOwner, guestCheckpoint);

  const leaveId = (await f.info(editor)).leaveId;
  await rejected(f.leave(guest, leaveId), 401, 'sign-in-required');
  const transfer = project() + '/transfer';
  const { members } = await reply(f.request(project() + '/sharing', owner));
  const memberId = members.find(member => member.displayName === editor.subject).removalId;
  const { fingerprint } = await reply(f.post(transfer, owner, { action: 'preview', memberId }));
  await reply(f.post(transfer, owner, { action: 'offer', memberId, fingerprint }));
  assert.equal((await f.catalog(editor)).projects[0].transfer, 'incoming');

  const departing = await f.room({ headers: { ...editor.headers, Cookie: editor.headers.Cookie + '; ' + guest.headers.Cookie } });
  const continuing = await f.room(peer);
  const author = await f.room(owner);
  const guestRoom = await f.room(guest);
  const extra = 'Accepted from a departing editor.\n';
  await departing.append(extra);
  assert.equal(f.cold().text, initialText);
  const retired = once(departing.ws, 'close', { signal: t.signal });
  const notified = author.control('project-access-updated');
  await reply(f.leave(editor, leaveId), 204);
  await Promise.all([retired, notified]);
  assert.equal(f.cold().headRevision, 1);
  assert.equal(f.cold().text, initialText + extra);
  assert.equal(continuing.ws.readyState, WebSocket.OPEN);
  assert.equal(guestRoom.ws.readyState, WebSocket.OPEN);
  assert.equal((await f.info(guest)).sharedAccess, true);
  assert.equal((await f.info(peer)).role, 'editor');
  assert.equal((await f.info(viewer)).role, 'viewer');
  assert.equal((await f.catalog(owner)).projects[0].transfer, 'available');
  assert.equal((await f.catalog(editor)).projects.length, 0);
  await rejected(f.request(project() + '/snapshot', editor), 404, 'not-found');
  assert.equal((await reply(f.request(auth + '/session', editor))).signedIn, true);
  const freshGuest = await f.post('/api/latex/project-access/redeem', null, { token: link.token, password: '' });
  assert.equal(freshGuest.status, 200);
});

test('draft storage refusal holds the current grant and session revocation during the body read prevents leave', testLimits, async t => {
  const f = await fixture(t);
  const [owner, editor, viewer] = await Promise.all(['Owner', 'Editor', 'Viewer'].map(f.signIn));
  f.provision(owner, [[editor, 'editor'], [viewer, 'viewer']]);
  const leaveId = (await f.info(editor)).leaveId;
  const room = await f.room(editor);
  const extra = 'Keep the live edit until the store confirms it.\n';
  await room.append(extra);
  f.db.exec(`CREATE TRIGGER fixture_refuse_draft BEFORE INSERT ON latex_working_drafts
    BEGIN SELECT RAISE(ABORT, 'synthetic draft storage refusal'); END`);
  try {
    await rejected(f.leave(editor, leaveId), 503, 'working-draft-busy');
    assert.equal((await f.info(editor)).leaveId, leaveId);
    assert.equal(room.ws.readyState, WebSocket.OPEN);
    assert.equal(f.cold().text, initialText);
  } finally {
    f.db.exec('DROP TRIGGER fixture_refuse_draft');
  }

  const held = f.pauseLeave(viewer, (await f.info(viewer)).leaveId);
  await held.admitted;
  await reply(f.post(auth + '/logout', viewer, {}), 204);
  assert.deepEqual(await held.finish(), { status: 401, body: { error: 'sign-in-required' } });
  assert.equal((await f.info(await f.signIn(viewer.subject))).role, 'viewer');
  await reply(f.leave(editor, leaveId), 204);
  assert.equal(f.cold().text, initialText + extra);
});

test('sign out waits for a refused working draft and preserves it for a cold room', testLimits, async t => {
  const f = await fixture(t);
  const [owner, editor] = await Promise.all(['Owner', 'Editor'].map(f.signIn));
  f.provision(owner, [[editor, 'editor']]);
  const editing = await f.room(editor);
  const extra = 'Pending editor text before sign out.\n';
  await editing.append(extra);
  assert.equal(editing.source.toString(), initialText + extra);
  f.db.exec(`CREATE TRIGGER fixture_refuse_signout_draft BEFORE INSERT ON latex_working_drafts
    BEGIN SELECT RAISE(ABORT, 'synthetic draft storage refusal'); END`);
  try {
    await rejected(f.post(auth + '/logout', editor, {}), 503, 'working-draft-busy');
    assert.equal((await reply(f.request(auth + '/session', editor))).signedIn, true);
    assert.equal(editing.ws.readyState, WebSocket.OPEN);
    assert.equal(editing.source.toString(), initialText + extra);
    assert.equal(f.cold().text, initialText);
  } finally {
    f.db.exec('DROP TRIGGER fixture_refuse_signout_draft');
  }
  await reply(f.post(auth + '/logout', editor, {}), 204);
  assert.equal(f.cold().text, initialText + extra);
  const closed = once(editing.ws, 'close', { signal: t.signal });
  editing.ws.terminate();
  await closed;
  const reopened = await f.room(owner);
  assert.equal(reopened.source.toString(), initialText + extra);
  assert.equal(f.cold().text, initialText + extra);
});

test('member removal waits for a refused draft without affecting another project', testLimits, async t => {
  const f = await fixture(t);
  const [owner, editor] = await Promise.all(['Owner', 'Editor'].map(f.signIn));
  f.provision(owner, [[editor, 'editor']]);
  f.provision(owner, [[editor, 'editor']], 'other-project');
  const { members } = await reply(f.request(project() + '/sharing', owner));
  const removalId = members.find(member => member.displayName === editor.subject).removalId;
  const remove = () => f.request(project() + '/sharing/members/' + removalId, owner, { method: 'DELETE' });
  const editing = await f.room(editor);
  const other = await f.room(editor, 'other-project');
  const extra = 'Pending editor text before removal.\n';
  await editing.append(extra);
  f.db.exec(`CREATE TRIGGER fixture_refuse_removal_draft BEFORE INSERT ON latex_working_drafts
    WHEN NEW.project_id = 'z-manuscript' BEGIN SELECT RAISE(ABORT, 'synthetic draft storage refusal'); END`);
  try {
    await rejected(remove(), 503, 'working-draft-busy');
    assert.equal((await f.info(editor)).role, 'editor');
    assert.equal(editing.ws.readyState, WebSocket.OPEN);
    assert.equal(editing.source.toString(), initialText + extra);
    assert.equal(f.cold().text, initialText);
    await other.append('Independent project edit.\n');
    assert.equal(other.source.toString(), initialText + 'Independent project edit.\n');
  } finally {
    f.db.exec('DROP TRIGGER fixture_refuse_removal_draft');
  }
  await reply(remove(), 204);
  assert.equal(f.cold().text, initialText + extra);
  const reopened = await f.room(owner);
  assert.equal(reopened.source.toString(), initialText + extra);
  assert.equal((await f.info(editor, 'other-project')).role, 'editor');
  assert.equal(other.ws.readyState, WebSocket.OPEN);
  const otherOwner = await f.room(owner, 'other-project');
  const expectedOther = initialText + 'Independent project edit.\nStill editable.\n';
  const delivered = new Promise(resolve => {
    const observe = () => {
      if (otherOwner.source.toString() !== expectedOther) return;
      otherOwner.source.unobserve(observe);
      resolve();
    };
    otherOwner.source.observe(observe);
  });
  const before = Y.encodeStateVector(other.source.doc);
  other.source.insert(other.source.length, 'Still editable.\n');
  const frame = encoding.createEncoder();
  encoding.writeVarUint(frame, 0);
  sync.writeUpdate(frame, Y.encodeStateAsUpdate(other.source.doc, before));
  other.ws.send(encoding.toUint8Array(frame));
  await delivered;
  assert.equal(otherOwner.source.toString(), expectedOther);
});
