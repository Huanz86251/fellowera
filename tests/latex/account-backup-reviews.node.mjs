import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { readAccountBackupReviews } from '../../src/latex/accountBackupReviews.js';
import { commenterReviewAccept } from '../../src/latex/accountEndpoint.js';
import { reviewCapacityResolutionAccept, reviewEventLimit } from '../../src/latex/cloudReviewAudience.js';
import { projectMaps, putProject } from '../../src/latex/project.js';

const projectId = 'review-backup-fixture';
const route = '/api/latex/projects/' + projectId + '/review';
const checkpointOwner = 's'.repeat(43);
const viewerMemberId = 'o'.repeat(43);
const now = () => 1_800_000_000_000;
const committedAt = new Date(now()).toISOString();
const path = 'chapters/main.tex';
const quote = '🧪 原稿\r\nCafé';
const anchor = { path, from: 0, to: quote.length, quote };
const owner = { id: viewerMemberId, role: 'owner', displayName: '林博士' };
const editor = { id: 'e'.repeat(43), role: 'editor', displayName: 'Editor' };
const revision = 1;

function event(id, type, data = {}) {
  return { id, type, threadId: 1, revision, committedAt, actor: owner, ...data };
}

function root(id = 1, data = {}) {
  return event(id, 'thread', { threadId: id, aiAccess: false, body: 'People-only comment.',
    anchor: { ...anchor, sourceId: '42:8123', start: { item: { client: 42, clock: 8123 } }, end: {} }, ...data });
}

function signedPage(events, hasMore = false, extra = {}) {
  return Response.json({ events, hasMore, aiAccessSupported: true, viewerMemberId, ...extra });
}

function read(request, options = {}) {
  return readAccountBackupReviews(projectId, checkpointOwner, { request, ...options });
}

test('exports exact human and AI discussion text, source and latest status with only displayable attribution', async () => {
  const body = ' e\u0301\r\n原话 user-text@example.invalid  ';
  const replyBody = 'ChatGPT Round 1 |  Keep this literal prefix and spacing.';
  const ai = { ...editor, kind: 'ai', mcpClient: { kind: 'oauth', name: 'ChatGPT' } };
  const events = [
    root(1, { body, operationId: 'private-operation', attachments: [{ id: 'private-attachment' }] }),
    event(2, 'reply', { actor: { ...editor, role: 'commenter', displayName: null }, body: '回复\r\nDo not trim.' }),
    event(3, 'reply', { aiAccess: true, body: 'AI access enabled.' }),
    event(4, 'reply', { actor: { ...ai, accountId: 'private-account', email: 'private-email@example.invalid' }, body: replyBody,
      assistantTaskId: 93278, replyAuthorId: 'r'.repeat(43), submittingGrant: { kind: 'task', grantId: 'g'.repeat(43) },
      hostConnectionNumber: 62344, reportedHostClient: { name: 'Private host label', version: '1.2.3' },
      conclusion: 'Quoted conclusion.', position: 'partial',
      structuredReply: { summary: replyBody, points: [{ stance: 'agree', topic: 'Method', text: 'Keep the original.',
        option: 'Check twice', evidence: [{ path: 'secret-source.tex', fromLine: 1, toLine: 2 }],
        sections: [{ title: 'Point detail', text: '原话' }] }], sections: [{ title: 'Notes', text: 'Full discussion.' }] } }),
    event(5, 'resolve', { actor: editor }),
    event(6, 'reopen'),
    event(7, 'reply', { aiAccess: false, body: 'AI access disabled.' }),
    root(8, { actor: { ...editor, displayName: 'hidden-name@example.invalid' }, body: 'Second root.' }),
    event(9, 'resolve', { threadId: 8 }),
    event(10, 'reply', { body: 'Human decision reason.', reviewDecision: { taskId: 93278, topic: 'discussion',
      throughEventId: 4, previousDecisionId: 0, outcome: 'custom', reason: 'Human decision reason.' } }),
  ];
  const requests = [];
  const result = await read((url, init) => {
    requests.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['X-Strata-Checkpoint-Owner'], checkpointOwner);
    assert.equal(init.headers.Accept, `${commenterReviewAccept}, ${reviewCapacityResolutionAccept}`);
    return signedPage(events);
  });
  assert.deepEqual(requests, [route + '?after=0']);
  const ownerByline = { committedAt, author: { displayName: owner.displayName, role: 'owner' } };
  const source = { ...anchor, revision };
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { threads: [
    { body: 'Second root.', committedAt, author: { displayName: null, role: 'editor' }, source, status: 'resolved',
      lastStateChange: ownerByline, replies: [] },
    { body, ...ownerByline, source, status: 'open', lastStateChange: ownerByline, replies: [
      { body: '回复\r\nDo not trim.', committedAt, author: { displayName: null, role: 'commenter' } },
      { body: replyBody, committedAt, author: { displayName: editor.displayName, role: 'editor', kind: 'ai', clientName: 'ChatGPT' },
        conclusion: 'Quoted conclusion.', position: 'partial', points: [{ stance: 'agree', topic: 'Method', text: 'Keep the original.',
          option: 'Check twice', sections: [{ title: 'Point detail', text: '原话' }] }], sections: [{ title: 'Notes', text: 'Full discussion.' }] },
      { body: 'Human decision reason.', ...ownerByline },
    ] },
  ] });
});

test('rejects contradictory discussion changes across pages while allowing later edits and distinct threads', async () => {
  const first = [root(), root(2), ...Array.from({ length: 97 }, (_, index) =>
    event(index + 3, 'reply', { body: `Reply ${index + 3}` })), event(100, 'resolve', { revision: 2 })];
  const readNext = (...events) => read(url => url.endsWith('=0') ? signedPage(first, true) : signedPage(events));
  const valid = await readNext(event(101, 'resolve', { threadId: 2, revision: 2 }),
    event(102, 'reopen', { revision: 3 }), event(103, 'reply', { revision: 3, body: 'Updated after reopening.' }));
  assert.deepEqual(valid.threads.map(thread => thread.status), ['resolved', 'open']);
  assert.equal(valid.threads[1].replies.at(-1).body, 'Updated after reopening.');
  await assert.rejects(readNext(event(101, 'resolve', { revision: 2 })), { code: 'review-invalid-response' });
  await assert.rejects(readNext(event(101, 'reopen', { threadId: 2, revision: 2 })), { code: 'review-invalid-response' });
  await assert.rejects(readNext(event(101, 'reply', { threadId: 2, revision: 1, body: 'Stale continuation.' })),
    { code: 'review-invalid-response' });
});

test('reads every page and requires current resolution receipts at the journal limit', async () => {
  const events = [root(), ...Array.from({ length: reviewEventLimit - 1 }, (_, index) =>
    event(index + 2, 'reply', { body: `Reply ${index + 2}` }))];
  events.at(-1).revision = 2;
  const lastResolution = { type: 'resolve-at-capacity', threadId: 1, revision: 2, committedAt, actor: editor };
  const cursors = [];
  const request = resolution => url => {
    const after = Number(new URL(url, 'https://account.example.test').searchParams.get('after'));
    cursors.push(after);
    const end = after + 100;
    const hasMore = end < events.length;
    return signedPage(events.slice(after, end), hasMore, hasMore ? {} : { capacityResolutions: resolution });
  };
  const result = await read(request([lastResolution]));
  assert.deepEqual(cursors, Array.from({ length: reviewEventLimit / 100 }, (_, index) => index * 100));
  const [thread] = result.threads;
  assert.equal(thread.replies.length, reviewEventLimit - 1);
  assert.equal(thread.replies.at(-1).body, `Reply ${reviewEventLimit}`);
  assert.equal(thread.status, 'resolved');
  assert.deepEqual(thread.lastStateChange, { committedAt, author: { displayName: editor.displayName, role: 'editor' } });
  assert.equal((await read(request([]))).threads[0].status, 'open');
  await assert.rejects(read(request(undefined)), { code: 'review-invalid-response' });
  await assert.rejects(read(request([{ ...lastResolution, threadId: 2 }])), { code: 'review-invalid-response' });
  await assert.rejects(read(request([{ ...lastResolution, revision: 1 }])), { code: 'review-invalid-response' });
  await assert.rejects(read(request([{ ...lastResolution, revision: 3 }]), { expectedRevision: 2 }), { code: 'backup-changed' });
});

test('rejects incomplete or invalid feeds and preserves existing service errors and cancellation', async () => {
  assert.deepEqual(await read(() => signedPage([])), { threads: [] });
  await assert.rejects(readAccountBackupReviews(projectId, undefined, { request: assert.fail }), TypeError);
  await assert.rejects(read(() => new Response('<html>unavailable</html>')), { code: 'review-invalid-response' });
  await assert.rejects(read(() => signedPage([root(), event(3, 'reply', { body: 'Sequence gap.' })])),
    { code: 'review-invalid-response' });
  await assert.rejects(read(() => signedPage([root(), event(2, 'reply', { body: 'Reply without its thread.', threadId: 0 })])),
    { code: 'review-invalid-response' });
  await assert.rejects(read(() => signedPage([root(), event(2, 'reply', { body: 'Reply to first thread.' }),
    event(3, 'reply', { threadId: 2, body: 'Reply to a non-thread event.' })])), { code: 'review-invalid-response' });
  await assert.rejects(read(() => signedPage([root(1, { anchor: { ...root().anchor, path: '../outside.tex' } })])),
    { code: 'review-invalid-response' });

  const first = [root(), ...Array.from({ length: 99 }, (_, index) => event(index + 2, 'reply', { body: `Reply ${index}` }))];
  assert.equal((await read(() => signedPage(first))).threads[0].replies.length, 99);
  const paged = second => url => url.endsWith('=0') ? signedPage(first, true) : second();
  await assert.rejects(read(paged(() => signedPage([]))), { code: 'review-invalid-response' });
  const continuation = [event(101, 'reply', { body: 'Reply on the continuation.' })];
  await assert.rejects(read(paged(() => signedPage(continuation, false, { viewerMemberId: editor.id }))),
    { code: 'review-invalid-response' });
  await assert.rejects(read(paged(() => Response.json({ error: 'review-session-changed' }, { status: 409 }))),
    { code: 'review-session-changed', status: 409 });
  await assert.rejects(read(paged(() => Response.json({ error: 'service-unavailable' }, { status: 503 }))),
    { code: 'service-unavailable', status: 503 });

  const stop = new AbortController();
  await assert.rejects(read(paged(() => { stop.abort(); return signedPage(continuation); }), { signal: stop.signal }), { name: 'AbortError' });
  await assert.rejects(read(assert.fail, { signal: stop.signal }), { name: 'AbortError' });
});

test('requires a signed member projection when a legacy service omits its capability', async () => {
  const legacy = () => Response.json({ events: [root()], hasMore: false });
  await assert.rejects(read(legacy), { code: 'review-invalid-response' });
});

test('reads people-only reviews through signed loopback account HTTP with MCP disabled', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'account-backup-reviews-'));
  const databasePath = join(directory, 'account.sqlite');
  const siteOrigin = 'https://review-backup.example.test';
  let server;
  t.after(async () => {
    if (server?.listening) {
      server.closeRooms();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await rm(directory, { recursive: true, force: true });
  });

  const sessions = openLatexAccountSessions(databasePath, now);
  function signIn(subject) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const signed = sessions.completeLogin(token, { issuer: 'https://identity.example.test', subject, displayName: subject }, { state });
    return { principal: sessions.principal(signed), headers: { Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + signed } };
  }
  const owner = signIn('Loopback owner');
  const editor = signIn('Loopback editor');
  const outsider = signIn('Loopback outsider');
  sessions.close();

  const store = openLatexCloudStore(databasePath, { now });
  const doc = new Y.Doc();
  try {
    const title = 'Account review backup';
    putProject(doc, { title, main: path, files: { [path]: quote } });
    store.provisionProject({ projectId, ownerId: owner.principal.accountId, title, payload: Y.encodeStateAsUpdate(doc),
      members: [{ accountId: editor.principal.accountId, role: 'editor' }] });
    const reviewClient = { verifiedCheckpoint: true };
    const { event: discussion } = store.commitReviewAction(owner.principal, projectId, 'open-root',
      { type: 'thread', revision, anchor, body: '仅人类可以查看的正文。' }, 'Loopback owner', reviewClient);
    assert.equal(discussion.aiAccess, false);
    projectMaps(doc).files.get(path).insert(quote.length, ' Revised.');
    const newer = store.commitSnapshot(owner.principal, { projectId, expectedRevision: 1, operationId: 'save-next',
      payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
    store.commitReviewAction(editor.principal, projectId, 'editor-reply', { type: 'reply', threadId: discussion.id,
      expectedAiAccessEventId: discussion.id, body: 'Exact reply 🧪' }, 'Loopback editor', reviewClient);
    assert.equal(store.deleteSnapshot(owner.principal, { projectId, snapshotId: newer.snapshotId }), true);
    const restored = store.readHead(owner.principal, { projectId });
    assert.equal(restored.revision, 3);
    assert.equal(restored.snapshot.snapshotRevision, 1);
    store.commitReviewAction(owner.principal, projectId, 'close-root', { type: 'resolve', threadId: discussion.id },
      'Loopback owner', reviewClient);
  } finally {
    doc.destroy();
    store.close();
  }

  server = createLatexAccountServer({ databasePath, now, siteOrigin, identity: { authorizationUrl: assert.fail, exchangeCode: assert.fail } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: t.signal });
  const loopback = 'http://127.0.0.1:' + server.address().port;
  async function session(actor) {
    const response = await fetch(loopback + '/api/latex/auth/session?include=checkpoint-owner', { headers: actor.headers });
    assert.equal(response.status, 200);
    const { checkpointOwner } = await response.json();
    return checkpointOwner;
  }
  const [ownerMarker, strangerMarker] = await Promise.all([session(owner), session(outsider)]);
  const request = actor => (url, init) => fetch(loopback + url, { ...init, headers: { ...actor.headers, ...init.headers } });
  async function feed() {
    const response = await request(owner)(route + '?after=0', { headers: { 'X-Strata-Checkpoint-Owner': ownerMarker } });
    assert.equal(response.status, 200);
    return response.json();
  }
  const before = await feed();
  assert.equal(before.aiAccessSupported, true);
  assert.equal(before.aiActivity, undefined);
  assert.deepEqual(before.events.map(event => event.revision), [1, 2, 3]);
  await assert.rejects(readAccountBackupReviews(projectId, ownerMarker, { request: request(owner), expectedRevision: 2 }),
    { code: 'backup-changed' });
  const result = await readAccountBackupReviews(projectId, ownerMarker, { request: request(owner), expectedRevision: 3 });
  assert.deepEqual(result, { threads: [{ body: '仅人类可以查看的正文。', committedAt, author: { displayName: 'Loopback owner', role: 'owner' },
    source: { ...anchor, revision }, status: 'resolved', lastStateChange: { committedAt, author: { displayName: 'Loopback owner', role: 'owner' } },
    replies: [{ body: 'Exact reply 🧪', committedAt, author: { displayName: 'Loopback editor', role: 'editor' } }] }] });
  assert.deepEqual(await feed(), before);
  await assert.rejects(readAccountBackupReviews(projectId, strangerMarker, { request: request(outsider) }), { code: 'not-found', status: 404 });
  await assert.rejects(readAccountBackupReviews(projectId, ownerMarker, { request: request(outsider) }),
    { code: 'review-session-changed', status: 409 });
});
