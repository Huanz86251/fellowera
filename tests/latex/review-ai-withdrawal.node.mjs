import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { postAccountReview, readAccountReviewFeed } from '../../src/latex/accountReview.js';
import { reviewEventLimit, withdrawalAudienceId } from '../../src/latex/cloudReviewAudience.js';
import { putProject } from '../../src/latex/project.js';

const owner = { accountId: 'fixture-project-owner' };
const main = 'main.tex';
const quote = 'Test manuscript passage.';
const resource = 'https://account.withdrawal.invalid/mcp';
const audience = 'https://account.withdrawal.invalid/api/latex/mcp';
const marker = 'A'.repeat(43);
const client = { verifiedCheckpoint: true };

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-review-withdrawal-'));
  const databasePath = join(directory, 'review.sqlite');
  const open = () => openLatexCloudStore(databasePath, { mcpPersonalResource: resource });
  let store = open();
  const sql = new DatabaseSync(databasePath);
  const doc = new Y.Doc();
  t.after(() => {
    store.close();
    sql.close();
    doc.destroy();
    rmSync(directory, { recursive: true, force: true });
  });
  putProject(doc, { title: 'Review withdrawal', main, files: { [main]: quote } });
  const { projectId } = store.createProject({ operationId: 'provision', checkpointOwner: marker, input: { title: 'Review withdrawal' },
    source: Y.encodeStateAsUpdate(doc) }, () => owner);
  const review = (operationId, action, profile = client) =>
    store.commitReviewAction(owner, projectId, operationId, action, 'Fixture owner', profile);
  const { event: root } = review('root', { type: 'thread', aiAccess: true, revision: 1,
    anchor: { path: main, from: 0, to: quote.length, quote }, body: 'Review root.' });
  const { token } = store.mcpPersonalTokens.create(owner, { name: 'Fixture application', projectIds: [projectId], days: 7,
    permissions: ['source', 'review', 'review:read-comments'] });
  const { task } = store.commitAiTask(owner, projectId, 'task', { type: 'create', revision: 1,
    threadIds: [root.id], instructions: 'Check the numbers.' }, 'Fixture owner');
  const { grant } = store.updateAiHostAccess(owner, projectId, task.id, audience, true);
  store.claimAiTask(audience, grant.token);
  const readComment = (selection = {}) => store.mcpPersonalTokens.authenticate(token, scope =>
    store.readMcpProjectComment(store.mcpProjectContext(scope, projectId, 'review:read-comments'), { id: root.id, ...selection }));
  const readTask = () => store.readAiTaskDiscussion(audience, grant.token, { threadId: root.id });
  const readTaskUpdates = () => store.readAiTaskUpdates(audience, grant.token, reviewEventLimit);
  const feed = (after, profile = client) => store.readReviewEvents(owner, projectId, after, profile);
  const change = (operationId, aiAccess, expectedAiAccessEventId) => review(operationId,
    { type: 'ai-access', threadId: root.id, aiAccess, expectedAiAccessEventId });
  const reopen = () => { store.close(); store = open(); };
  const reply = () => store.postAiTaskReply(audience, grant.token, {
    operationId: 'final-review-answer', threadId: root.id, body: 'The measurement needs units.',
  });
  return { sql, projectId, root, reply, report: review, readComment, readTask, readTaskUpdates, feed, change, reopen };
}

function fillOrdinaryJournal(sql, projectId, root, limit = reviewEventLimit) {
  sql.prepare(`WITH RECURSIVE ids(id) AS (VALUES (2) UNION ALL SELECT id + 1 FROM ids WHERE id < $limit)
    INSERT INTO latex_review_events (project_id, event_id, owner_id, actor_id, operation_id, digest, thread_id, type, byte_length, event)
    SELECT $project, id, $owner, $owner, 'prior-' || id, 'fixture', 1, 'reply', 210,
      json_object('id', id, 'threadId', 1, 'type', 'reply', 'body', 'Existing reply.', 'revision', 1,
        'actor', json($actor), 'committedAt', $time) FROM ids`).run({ $project: projectId, $owner: owner.accountId,
    $actor: JSON.stringify(root.actor), $time: root.committedAt, $limit: limit });
}

test('advises a task host to request reopening only with room for its reply and a final resolution', t => {
  for (const spare of [3, 2, 1, 0]) {
    const { sql, projectId, root, report, reply, change } = fixture(t);
    fillOrdinaryJournal(sql, projectId, root, reviewEventLimit - spare - 1);
    const close = key => report(key, { type: 'resolve', threadId: root.id });
    close('before-answer');
    assert.throws(reply, { code: 'review-state-conflict', replyBlockedByCapacity: spare < 3 });
    const reopen = () => report('reopen-for-answer', { type: 'reopen', threadId: root.id });
    if (spare >= 2) {
      reopen();
      if (spare === 3) {
        const answer = reply();
        assert.equal(answer.event.id, reviewEventLimit - 1);
        close('after-answer');
        assert.deepEqual(reply(), { ...answer, replayed: true });
      } else {
        assert.throws(reply, { code: 'review-project-limit' });
        close('close-without-room');
      }
    } else assert.throws(reopen, { code: 'review-project-limit' });
    change('withdraw', false, root.id);
    assert.throws(reply, { code: 'access-denied' });
  }
});

test('withdraws a legacy thread with all ordinary event IDs used and survives replay and restart', t => {
  const { sql, projectId, root, report, readComment, readTask, feed, change, reopen } = fixture(t);
  sql.prepare("UPDATE latex_review_events SET event = json_remove(event, '$.aiAccess') WHERE project_id = ? AND event_id = ?")
    .run(projectId, root.id);
  fillOrdinaryJournal(sql, projectId, root);
  assert.equal(readComment().comment.id, root.id);
  assert.equal(readTask().threadId, root.id);
  const initial = change('stop', false, root.id);
  const version = withdrawalAudienceId(root.id);
  assert.equal(initial.event.id, version);
  assert.equal(initial.event.type, 'ai-access');
  assert.equal(initial.event.aiAccess, false);
  assert.deepEqual(initial.event.actor, root.actor);
  assert.deepEqual(feed(reviewEventLimit, {}).events, []);
  assert.equal(feed(reviewEventLimit, {}).aiAccessWithdrawals, undefined);
  assert.deepEqual(feed(reviewEventLimit).aiAccessWithdrawals, [{ threadId: root.id, aiAccessEventId: version }]);
  assert.equal(feed(reviewEventLimit - 1).events[0].id, reviewEventLimit);
  assert.throws(readComment, { code: 'review-comment-missing' });
  assert.throws(readTask, { code: 'access-denied' });
  assert.throws(() => report('stale-private-note', { type: 'reply', threadId: root.id, expectedAiAccessEventId: root.id,
    body: 'Draft held under an outdated audience.' }), { code: 'review-ai-access-conflict', aiAccess: false, aiAccessEventId: version });
  assert.throws(() => change('repeat-off', false, version), { code: 'review-ai-access-conflict', aiAccess: false, aiAccessEventId: version });
  assert.throws(() => change('cannot-enable', true, version), { code: 'review-project-limit' });
  reopen();
  assert.deepEqual(change('stop', false, root.id), { ...initial, replayed: true });
  assert.throws(() => change('stop', true, version), { code: 'operation-conflict' });
  assert.equal(sql.prepare('SELECT count(*) AS total FROM latex_review_ai_withdrawals').get().total, 1);
  assert.equal(sql.prepare('SELECT max(event_id) AS last FROM latex_review_events WHERE project_id = ?').get(projectId).last, reviewEventLimit);
});

test('closes a legacy full journal while preserving the old review feed and notifying scoped MCP readers', t => {
  const { sql, projectId, root, report, readComment, readTask, readTaskUpdates, feed, change, reopen } = fixture(t);
  const profile = { ...client, capacityResolutionProfile: true };
  const action = { type: 'resolve-at-capacity', threadId: root.id };
  assert.throws(() => report('close', action, profile), { code: 'review-state-conflict' });
  assert.equal(feed(root.id, profile).capacityResolutions, undefined);
  fillOrdinaryJournal(sql, projectId, root);

  assert.throws(() => report('ordinary-close', { type: 'resolve', threadId: root.id }), { code: 'review-project-limit' });
  assert.throws(() => report('close', action, {}), { code: 'review-session-changed' });
  assert.throws(() => report('close', action), { code: 'review-client-update-required' });
  const lastPage = feed(reviewEventLimit - 1);
  assert.deepEqual(feed(reviewEventLimit, profile).capacityResolutions, []);
  assert.equal(feed(0, profile).capacityResolutions, undefined);
  const oldComment = readComment({ limit: 1 });
  assert.equal(oldComment.comment.status, 'open');
  assert.ok(oldComment.nextCursor);
  const oldTask = readTaskUpdates();
  assert.equal(readTask().resolved, false);

  const first = report('close', action, profile);
  assert.deepEqual(first, { replayed: false, event: { ...action, revision: 1,
    actor: root.actor, committedAt: first.event.committedAt } });
  assert.deepEqual(feed(reviewEventLimit - 1), lastPage);
  assert.deepEqual(feed(reviewEventLimit, profile).capacityResolutions, [first.event]);
  assert.throws(() => report('second-close', action, profile), { code: 'review-state-conflict' });
  assert.throws(() => report('close', { ...action, threadId: 2 }, profile), { code: 'operation-conflict' });
  assert.equal(readComment().comment.status, 'resolved');
  assert.throws(() => readComment({ cursor: oldComment.nextCursor }), { code: 'review-comments-cursor' });
  assert.equal(readTask().resolved, true);
  const taskUpdate = readTaskUpdates();
  assert.deepEqual(taskUpdate.capacityResolvedThreadIds, [root.id]);
  assert.equal(taskUpdate.nextAfter, oldTask.nextAfter);
  assert.notEqual(taskUpdate.statusCursor, oldTask.statusCursor);

  // Older writers can still record their own withdrawal with this ID.
  const withdrawal = change('close', false, root.id);
  assert.equal(withdrawal.event.id, withdrawalAudienceId(root.id));
  reopen();
  assert.deepEqual(report('close', action, profile), { ...first, replayed: true });
  assert.deepEqual(change('close', false, root.id), { ...withdrawal, replayed: true });
  assert.deepEqual(feed(reviewEventLimit, profile).capacityResolutions, [first.event]);
  assert.throws(readTask, { code: 'access-denied' });
});

test('returns to the ordinary journal when storage becomes available without reviving stale permissions', async t => {
  const { sql, projectId, root, readComment, feed, change } = fixture(t);
  const bytes = sql.prepare('UPDATE latex_review_events SET byte_length = ? WHERE project_id = ? AND event_id = ?');
  bytes.run(5_000_000, projectId, root.id);
  const original = change('stop-1', false, root.id);
  const firstVersion = withdrawalAudienceId(root.id);
  assert.equal(original.event.id, firstVersion);
  assert.throws(() => change('no-room', true, firstVersion), { code: 'review-owner-limit' });
  bytes.run(Buffer.byteLength(JSON.stringify(root)), projectId, root.id);
  const enabled = change('allow-again', true, firstVersion).event;
  assert.equal(enabled.id, root.id + 1);
  assert.equal(readComment().comment.id, root.id);
  const post = (action, event) => postAccountReview(projectId, 'fixture-browser', action, { checkpointOwner: marker,
    request: async () => Response.json(event) });
  assert.deepEqual(await post({ type: 'ai-access', threadId: root.id, expectedAiAccessEventId: firstVersion, aiAccess: true }, enabled), enabled);
  assert.deepEqual(await post({ type: 'ai-access', threadId: root.id, expectedAiAccessEventId: root.id, aiAccess: false }, original.event), original.event);
  assert.deepEqual(change('stop-1', false, root.id), { ...original, replayed: true });
  bytes.run(5_000_000, projectId, root.id);
  const later = change('stop-2', false, enabled.id).event;
  assert.equal(later.id, withdrawalAudienceId(enabled.id));
  assert.deepEqual(change('stop-1', false, root.id), { ...original, replayed: true });
  assert.throws(() => change('stop-1', true, later.id), { code: 'operation-conflict' });
  assert.throws(readComment, { code: 'review-comment-missing' });
  const page = feed(enabled.id);
  const read = await readAccountReviewFeed(projectId, enabled.id, { checkpointOwner: marker, request: async () => Response.json(page) });
  assert.deepEqual(read.events, []);
  assert.deepEqual(read.aiAccessWithdrawals, [{ threadId: root.id, aiAccessEventId: later.id }]);
  await assert.rejects(readAccountReviewFeed(projectId, enabled.id, { request: async () => Response.json(page) }),
    { code: 'review-invalid-response' });
  assert.equal(sql.prepare('SELECT count(*) AS total FROM latex_review_ai_withdrawals').get().total, 2);
});

test('reserves ordinary review events to close every open thread near the project limit', t => {
  const { root, report, feed, change } = fixture(t);
  const anchor = { path: main, from: 0, to: quote.length, quote };
  const newThread = body => ({ type: 'thread', revision: 1, anchor, body });
  report('resolve-original', { type: 'resolve', threadId: root.id });
  let closedThreadId;
  for (let pair = 2; pair <= reviewEventLimit / 2 - 2; pair++) {
    const { event } = report('history-thread-' + pair, newThread('Earlier discussion.'));
    closedThreadId = event.id;
    report('history-resolve-' + pair, { type: 'resolve', threadId: event.id });
  }

  const reopen = { type: 'reopen', threadId: root.id };
  const reopened = report('reopen-original', reopen);
  assert.equal(reopened.event.id, reviewEventLimit - 3);
  const profile = { ...client, capacityResolutionProfile: true };
  assert.equal(feed(reopened.event.id, profile).discussionSlots, undefined);
  const { event: lastThread } = report('last-thread', newThread('A second open discussion.'));
  assert.equal(lastThread.id, reviewEventLimit - 2);
  assert.equal(feed(lastThread.id, profile).discussionSlots, 0);
  assert.equal(feed(0, profile).discussionSlots, undefined);
  assert.equal(feed(lastThread.id).discussionSlots, undefined);
  assert.equal(feed(lastThread.id, { capacityResolutionProfile: true }).discussionSlots, undefined);

  assert.throws(() => report('extra-reply', {
    type: 'reply', threadId: root.id, body: 'This would spend one of the two close slots.',
    expectedAiAccessEventId: root.id,
  }), { code: 'review-project-limit' });
  assert.throws(() => report('extra-thread', newThread('Should not open a third discussion.')),
    { code: 'review-project-limit' });
  assert.throws(() => report('extra-reopen', { type: 'reopen', threadId: closedThreadId }),
    { code: 'review-project-limit' });
  assert.deepEqual(report('reopen-original', reopen), { ...reopened, replayed: true });

  const withdrawal = change('withdraw-with-close-slots', false, root.id);
  assert.equal(withdrawal.event.id, withdrawalAudienceId(root.id));
  assert.equal(withdrawal.event.type, 'ai-access');
  assert.deepEqual(feed(reviewEventLimit - 2).events, []);
  assert.deepEqual(feed(reviewEventLimit - 2).aiAccessWithdrawals,
    [{ threadId: root.id, aiAccessEventId: withdrawal.event.id }]);

  const closeReopened = report('resolve-reopened', { type: 'resolve', threadId: root.id });
  assert.equal(feed(closeReopened.event.id, profile).discussionSlots, 0);
  const closeLast = report('resolve-last', { type: 'resolve', threadId: lastThread.id });
  assert.deepEqual([closeReopened.event.id, closeLast.event.id], [reviewEventLimit - 1, reviewEventLimit]);
  assert.deepEqual(feed(reviewEventLimit - 2).events, [closeReopened.event, closeLast.event]);
  assert.equal(feed(reviewEventLimit, profile).discussionSlots, undefined);
});
