import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject } from '../../src/latex/project.js';

const resource = 'https://workspace.example.test/mcp';
const legacyAudience = 'https://workspace.example.test/api/latex/mcp';
const clientId = 'test-review-client';
const redirectUri = 'https://assistant.example.test/callback';
const projectId = 'calibration-study';
const otherProjectId = 'other-study';
const path = 'notes/observations.tex';
const quote = 'Wave 🌊 count\r\nThe peak was ten.';
const neighborQuote = 'A separate observer logged counts.';
const instructions = '请核对观测🌊\r\nKeep \\emph{count} exact.';
const comment = '河段🌊观测记录\r\nKeep \\emph{wave} exactly.';
const humanReply = 'Ten is a count, not a fraction.\r\nCount only direct observations 🌊.';
const assistantReply = 'Private assistant work-in-progress.';
const neighborComment = 'Unlinked private comment.';
const otherProjectComment = 'Different project with the same task number.';
const otherSource = 'Separate project text.';
const roomEpoch = 'verified-fixture-room';
const source = ['\\documentclass{article}', '\\begin{document}', quote, neighborQuote, '\\end{document}', ''].join('\r\n');

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-mcp-task-'));
  const database = join(directory, 'fixture.sqlite3');
  let time = Date.parse('2026-12-04T18:49:00.000Z');
  const now = () => time;
  const sessions = openLatexAccountSessions(database, now);
  const cloud = openLatexCloudStore(database, {
    now, mcpPersonalResource: resource,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] },
  });
  const doc = new Y.Doc();
  const otherDoc = new Y.Doc();
  t.after(() => {
    cloud.close();
    sessions.close();
    doc.destroy();
    otherDoc.destroy();
    rmSync(directory, { force: true, recursive: true });
  });
  function login(subject, displayName) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.example.test', subject, displayName }, { state: flow.state });
    const principal = sessions.principal(token);
    assert.ok(principal);
    return { principal, token, displayName };
  }
  const owner = login('owner', 'Lin Estuary');
  const editor = login('editor', 'Sora Field');
  const viewer = login('viewer', 'Pilar Reyes');
  const other = login('other', 'Camille Basin');
  putProject(doc, { title: 'Tidal calibration', main: path, files: { [path]: source } });
  putProject(otherDoc, { title: 'Other study', main: path, files: { [path]: otherSource } });
  cloud.provisionProject({ projectId, ownerId: owner.principal.accountId, title: 'Tidal calibration',
    members: [{ accountId: editor.principal.accountId, role: 'editor' }, { accountId: viewer.principal.accountId, role: 'viewer' }],
    payload: Y.encodeStateAsUpdate(doc) });
  cloud.provisionProject({ projectId: otherProjectId, ownerId: other.principal.accountId, title: 'Other study',
    members: [{ accountId: viewer.principal.accountId, role: 'viewer' }], payload: Y.encodeStateAsUpdate(otherDoc) });
  let eventNumber = 0;
  function addThread(actor, text, excerpt, id = projectId, files = source) {
    const from = files.indexOf(excerpt);
    return cloud.commitReviewAction(actor.principal, id, 'thread-' + (++eventNumber), {
      type: 'thread', aiAccess: true, revision: 1, anchor: { path, from, to: from + excerpt.length, quote: excerpt }, body: text,
    }, actor.displayName).event;
  }
  function addReply(actor, threadId, body) {
    time += 1_000;
    return cloud.commitReviewAction(actor.principal, projectId, 'reply-' + (++eventNumber),
      { type: 'reply', threadId, expectedAiAccessEventId: threadId, body }, actor.displayName).event;
  }
  function addTask(actor, threadIds, text, id = projectId) {
    return cloud.commitAiTask(actor.principal, id, 'create-task-' + (++eventNumber),
      { type: 'create', revision: 1, threadIds, instructions: text }, actor.displayName).task;
  }
  const thread = addThread(owner, comment, quote);
  const neighbor = addThread(editor, neighborComment, neighborQuote);
  const outside = addThread(other, otherProjectComment, otherSource, otherProjectId, otherSource);
  const task = addTask(owner, [thread.id], instructions);
  const otherTask = addTask(other, [outside.id], 'Separate review request.', otherProjectId);
  assert.equal(otherTask.id, task.id);
  const authorization = cloud.mcpOAuthGrants.authorization;
  function oauth({ actor = viewer, approved = [projectId], taskIds } = {}) {
    const codeVerifier = 'f'.repeat(48);
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const { requestId } = authorization.start({
      clientId, redirectUri, resource, scope: 'review:read', responseType: 'code', codeChallenge, codeChallengeMethod: 'S256',
    });
    const selection = taskIds ? { projectId, taskIds } : { projectIds: approved };
    const { confirmation } = authorization.open(requestId, actor.token, selection);
    const { code } = authorization.decide(requestId, actor.token, { confirmation, decision: 'approve', ...selection });
    const { access_token: credential } = authorization.exchange({ clientId, redirectUri, resource, code, codeVerifier });
    assert.ok(credential);
    return credential;
  }
  function personal(permissions) {
    return cloud.mcpPersonalTokens.create(viewer.principal, {
      name: 'Fixture review client', projectIds: [projectId], days: 7, permissions,
    }).token;
  }
  const doRead = (callback, id = projectId) => (scope) => callback(cloud.mcpProjectContext(scope, id, 'review'));
  const readOAuth = (token, callback, id) => authorization.authenticate(token, resource, doRead(callback, id));
  const readPersonal = (token, callback, id) => cloud.mcpPersonalTokens.authenticate(token, doRead(callback, id));
  function claim(target = task) {
    const { grant } = cloud.updateAiHostAccess(owner.principal, projectId, target.id, legacyAudience, true);
    cloud.observeAiHostClient(legacyAudience, grant.token, { name: 'Private Host Fixture', version: '2.0.1' });
    cloud.claimAiTask(legacyAudience, grant.token);
    return grant.token;
  }
  const liveRoom = (epoch) => epoch === roomEpoch && { doc, publish({ update }) { Y.applyUpdate(doc, update); } };
  return { cloud, database, doc, owner, editor, viewer, task, thread, neighbor,
    addReply, addTask, authorization, oauth, personal, readOAuth, readPersonal, liveRoom, claim };
}

test('project OAuth and PAT read only saved task-linked human discussion and a stable bounded cursor', (t) => {
  const { cloud, database, task, thread, neighbor, editor, viewer, addReply, addTask, claim,
    oauth, personal, readOAuth, readPersonal } = fixture(t);
  const onlyReview = oauth();
  const pat = personal(['review']);
  const sourceOnly = personal(['source']);
  const unrelatedOAuth = oauth({ approved: [otherProjectId] });
  const get = (options = {}) => (context) => cloud.readMcpConnectionTask(context,
    { taskId: task.id, ...options }, legacyAudience);
  const first = readOAuth(onlyReview, get());
  assert.equal(first.status, 'waiting');
  assert.equal(first.revision, 1);
  assert.equal(first.taskRevision, 1);
  assert.equal(first.instructions, instructions);
  assert.deepEqual(first.discussion, [{ id: thread.id, threadId: thread.id, type: 'thread', body: comment,
    committedAt: thread.committedAt, actor: { role: 'owner', displayName: 'Lin Estuary' }, revision: 1, anchor: { path, quote } }]);
  assert.equal(first.reviewCursor, thread.id);
  assert.equal(first.nextAfter, undefined);
  assert.deepEqual(readPersonal(pat, get()), first);
  assert.throws(() => readPersonal(sourceOnly, get()), { code: 'access-denied' });
  assert.throws(() => readOAuth(onlyReview, get(), otherProjectId), { code: 'access-denied' });
  assert.throws(() => readOAuth(unrelatedOAuth, get()), { code: 'access-denied' });
  assert.equal(readOAuth(unrelatedOAuth, get(), otherProjectId).discussion[0].body, otherProjectComment);
  assert.throws(() => readOAuth(onlyReview, get({ threadId: neighbor.id })), { code: 'review-thread-not-authorized' });
  assert.throws(() => readOAuth(onlyReview, get({ taskId: 99 })), { code: 'access-denied' });
  assert.throws(() => readOAuth(onlyReview, get({ expectedRevision: 2 })), { code: 'revision-conflict', currentRevision: 1 });
  for (const invalid of [{ after: -1 }, { after: 1.5 }, { limit: 0 }, { limit: 21 }, { round: 5 }]) {
    assert.throws(() => readOAuth(onlyReview, get(invalid)), { code: 'ai-task-input' });
  }
  const multi = addTask(editor, [thread.id, neighbor.id], 'Review both independent observations.');
  const selected = readOAuth(onlyReview, get({ taskId: multi.id, threadId: neighbor.id }));
  assert.deepEqual(selected.threadIds, [thread.id, neighbor.id]);
  assert.deepEqual(selected.discussion.map(({ body }) => body), [neighborComment]);
  const legacy = claim();
  assert.equal(readOAuth(onlyReview, get()).status, 'processing');
  cloud.postAiTaskReply(legacyAudience, legacy, { operationId: 'assistant-draft', threadId: thread.id, body: assistantReply });
  addReply(editor, neighbor.id, neighborComment);
  const response = addReply(editor, thread.id, humanReply);
  const result = readPersonal(pat, get({ after: first.reviewCursor, limit: 1 }));
  assert.deepEqual(result.discussion, [{ id: response.id, threadId: thread.id, type: 'reply', body: humanReply,
    committedAt: response.committedAt, actor: { role: 'editor', displayName: 'Sora Field' } }]);
  assert.equal(result.reviewCursor, response.id);
  assert.equal(result.nextAfter, undefined);
  const latest = readOAuth(onlyReview, get({ after: result.reviewCursor }));
  assert.deepEqual(latest.discussion, []);
  assert.equal(latest.reviewCursor, result.reviewCursor);
  const old = cloud.readAiTaskDiscussion(legacyAudience, legacy, { threadId: thread.id });
  assert.ok(old.recentDiscussion.some(event => event.body === assistantReply && event.actor.kind === 'ai'));
  assert.ok(!JSON.stringify(readOAuth(onlyReview, get())).includes(assistantReply));
  assert.ok(!JSON.stringify(readOAuth(onlyReview, get())).includes('Private Host Fixture'));

  const longBodies = Array.from({ length: 5 }, (_, index) => index + '水'.repeat(3_900) + '\r\n🌊');
  for (const body of longBodies) addReply(editor, thread.id, body);
  const page = readOAuth(onlyReview, get({ after: result.reviewCursor }));
  assert.deepEqual(page.discussion.map(({ body }) => body), longBodies.slice(0, 3));
  assert.ok(Buffer.byteLength(JSON.stringify(page.discussion)) <= 40_960);
  assert.equal(page.nextAfter, page.reviewCursor);
  addReply(editor, thread.id, 'Latest saved human reply.');
  const rest = readPersonal(pat, get({ after: page.nextAfter }));
  assert.deepEqual(rest.discussion.map(({ body }) => body), [...longBodies.slice(3), 'Latest saved human reply.']);
  assert.equal(rest.nextAfter, undefined);
  assert.equal(new Set([...page.discussion, ...rest.discussion].map(({ id }) => id)).size, 6);

  const separate = new DatabaseSync(database);
  try {
    assert.equal(separate.prepare('DELETE FROM latex_project_members WHERE project_id = ? AND account_id = ?')
      .run(projectId, viewer.principal.accountId).changes, 1);
  } finally { separate.close(); }
  assert.equal(readOAuth(onlyReview, get()), null);
  assert.equal(readPersonal(pat, get()), null);
  assert.equal(readOAuth(unrelatedOAuth, get(), otherProjectId).discussion[0].body, otherProjectComment);
});

test('project task reads expose exact edits but keep private rationale and decision fields in SQLite', t => {
  const { cloud, owner, thread, task, oauth, readOAuth, claim, liveRoom } = fixture(t);
  const token = oauth();
  const get = context => cloud.readMcpConnectionTask(context, { taskId: task.id }, legacyAudience);
  const rationale = 'For the author only. ' + '潮'.repeat(900);
  const replacement = 'Daily total 🌊'.repeat(75);
  const questions = ['请检查 "观测"。\r\nWhich \\emph{observer}?', 'Use the same UTC date 🌊?'];
  const { receipt } = cloud.submitAiTaskProposal(legacyAudience, claim(), {
    operationId: 'large-proposal', baseRevision: 1, rationale, questions,
    changes: [{ threadId: thread.id, before: 'ten', after: replacement }],
  });
  const proposal = { round: 1, baseRevision: 1, submittedAt: receipt.submittedAt, questions };
  const operation = 'private-human-decline';
  function readSummary(status) {
    const read = StatementSync.prototype.get;
    const fields = [];
    const watch = t.mock.method(StatementSync.prototype, 'get', function (...args) {
      const row = read.apply(this, args);
      if (row) fields.push(...Object.values(row).filter(value => typeof value === 'string'));
      return row;
    });
    let result;
    try { result = readOAuth(token, get); } finally { watch.mock.restore(); }
    assert.ok(fields.some(value => value.includes('Which')), 'the stored question was read');
    for (const text of [rationale, operation]) {
      assert.ok(!fields.some(value => value.includes(text)), 'private proposal and decision data stayed in SQLite');
    }
    assert.deepEqual(result.proposal, { ...proposal, changes: [{ changeId: 1, threadId: thread.id, path,
      fromLine: 4, toLine: 4, before: 'ten', after: replacement, status }] });
    return result;
  }
  assert.equal(readSummary('pending').decision, undefined);
  cloud.decideAiTaskProposal(owner.principal, projectId, task.id, operation,
    { acceptedChangeIds: [], expectedRevision: 1, roomEpoch }, owner.displayName, liveRoom);
  assert.equal(readSummary('declined').decision.outcome, 'declined');
  const original = cloud.readAiTaskProposal(owner.principal, projectId, task.id, 1).proposal;
  assert.equal(original.rationale, rationale);
  assert.equal(original.changes[0].after, replacement);
});

test('a historical proposal distinguishes missing questions from an explicit null and an empty list', t => {
  const { cloud, database, thread, task, personal, readPersonal, claim } = fixture(t);
  const pat = personal(['review']);
  cloud.submitAiTaskProposal(legacyAudience, claim(), {
    operationId: 'historic-questions', baseRevision: 1, rationale: 'Check the entry.',
    changes: [{ threadId: thread.id, before: 'ten', after: 'eleven' }],
  });
  const db = new DatabaseSync(database);
  try {
    const args = [projectId, task.id, 1];
    const get = () => readPersonal(pat, scope => cloud.readMcpConnectionTask(scope, { taskId: task.id }, legacyAudience)).proposal;
    assert.deepEqual(get().questions, []);
    db.prepare(`UPDATE latex_ai_task_proposals SET proposal = json_remove(proposal, '$.questions', '$.changeLines')
      WHERE project_id = ? AND task_id = ? AND round = ?`).run(...args);
    const missing = get();
    assert.equal(missing.questions, undefined);
    assert.deepEqual(missing.changes, [{ changeId: 1, threadId: thread.id, path, fromLine: 4, toLine: 4,
      before: 'ten', after: 'eleven', status: 'pending' }]);
    assert.ok(!Object.hasOwn(JSON.parse(JSON.stringify(missing)), 'questions'));
    db.prepare(`UPDATE latex_ai_task_proposals SET proposal = json_set(proposal, '$.questions', NULL)
      WHERE project_id = ? AND task_id = ? AND round = ?`).run(...args);
    assert.equal(get().questions, null);
  } finally { db.close(); }
});

test('project task listing and follow-up bind current saved revisions, round decisions and previous granular grants', (t) => {
  const { cloud, doc, owner, editor, task, thread, neighbor, addTask, authorization, oauth, readOAuth, liveRoom, claim } = fixture(t);
  const token = oauth();
  const get = (options = {}) => (context) => cloud.readMcpConnectionTask(context,
    { taskId: task.id, ...options }, legacyAudience);
  const list = (options, audience = legacyAudience) => (context) => cloud.listMcpConnectionTasks(context, options, audience);
  const second = addTask(editor, [neighbor.id], 'Wait for notes before proposing changes.');
  const canceled = addTask(owner, [neighbor.id], 'A selected task that will be canceled.');
  const limited = oauth({ actor: owner, taskIds: [task.id, canceled.id] });
  const listLimited = (audience = legacyAudience) => authorization.authenticate(limited, resource, list({}, audience));
  const taskEntry = { id: task.id, threadIds: [thread.id] };
  assert.deepEqual(listLimited(), { projectId, revision: 1,
    tasks: [{ ...taskEntry, status: 'waiting' }, { id: canceled.id, threadIds: [neighbor.id], status: 'waiting' }] });
  cloud.commitAiTask(owner.principal, projectId, 'cancel-fixture', { type: 'cancel', taskId: canceled.id }, owner.displayName);
  assert.deepEqual(listLimited(), { projectId, revision: 1, tasks: [{ ...taskEntry, status: 'waiting' }] });
  assert.throws(() => authorization.authenticate(limited, resource, get({ taskId: second.id })), { code: 'access-denied' });
  assert.equal(readOAuth(token, get({ taskId: canceled.id })).status, 'canceled');
  const first = readOAuth(token, list({ limit: 1 }));
  assert.deepEqual(first, { projectId, revision: 1, tasks: [{ id: task.id, threadIds: [thread.id], status: 'waiting' }], nextAfter: task.id });
  assert.deepEqual(readOAuth(token, list({ after: first.nextAfter, limit: 1 })).tasks,
    [{ id: second.id, threadIds: [neighbor.id], status: 'waiting' }]);
  const legacy = claim();
  assert.equal(readOAuth(token, list()).tasks[0].status, 'processing');
  assert.deepEqual(listLimited().tasks, [{ ...taskEntry, status: 'processing' }]);
  const unrelatedAudience = 'https://other.example.test/api/latex/mcp';
  assert.equal(readOAuth(token, list({}, unrelatedAudience)).tasks[0].status, 'waiting');
  assert.deepEqual(listLimited(unrelatedAudience).tasks, [{ ...taskEntry, status: 'waiting' }]);

  const change = { threadId: thread.id, before: 'ten', after: 'eleven' };
  const question = '枚举问题 🌊\r\nWhich observer recorded the revised count?';
  const send = (operationId, options = {}) => cloud.submitAiTaskProposal(legacyAudience, legacy,
    { operationId, baseRevision: 1, rationale: 'Private draft rationale.', questions: [question], changes: [change], ...options });
  send('legacy-proposal-1');
  assert.throws(() => send('duplicate-pending'), { code: 'proposal-already-submitted' });
  const proposed = readOAuth(token, get());
  assert.equal(proposed.status, 'review');
  assert.equal(proposed.nextRound, undefined);
  assert.deepEqual(proposed.proposal.questions, [question]);
  assert.equal(proposed.proposal.baseRevision, 1);
  assert.equal(proposed.proposal.round, 1);
  assert.equal(proposed.decision, undefined);
  assert.deepEqual(proposed.proposal.changes, [{ ...change, changeId: 1, path, fromLine: 4, toLine: 4, status: 'pending' }]);
  assert.equal(authorization.authenticate(limited, resource, get()).proposal.changes, undefined);
  assert.ok(!JSON.stringify(proposed).includes('Private draft rationale'));
  assert.equal(readOAuth(token, list()).tasks[0].round, 1);
  assert.deepEqual(listLimited().tasks, [{ ...taskEntry, status: 'review', round: 1 }]);
  const decline = cloud.decideAiTaskProposal(owner.principal, projectId, task.id, 'human-decline',
    { acceptedChangeIds: [], expectedRevision: 1, roomEpoch }, owner.displayName, liveRoom).decision;
  const reviewed = readOAuth(token, get());
  assert.equal(reviewed.status, 'reviewed');
  assert.equal(reviewed.nextRound, 2);
  assert.equal(reviewed.proposal.changes[0].status, 'declined');
  assert.deepEqual(reviewed.decision, { round: 1, outcome: 'declined', acceptedChangeIds: [], declinedChangeIds: [1],
    revision: 1, decidedAt: decline.decidedAt });
  assert.equal(readOAuth(token, list()).tasks[0].outcome, 'declined');
  assert.deepEqual(listLimited().tasks, [{ ...taskEntry, status: 'reviewed', round: 1, outcome: 'declined' }]);

  send('legacy-proposal-2', { round: 2, changes: [change, { threadId: thread.id, before: 'peak', after: 'crest' }] });
  assert.equal(readOAuth(token, get({ round: 1 })).decision.outcome, 'declined');
  assert.equal(readOAuth(token, get({ round: 1 })).nextRound, undefined);
  assert.equal(readOAuth(token, get()).proposal.round, 2);
  assert.deepEqual(listLimited().tasks, [{ ...taskEntry, status: 'review', round: 2 }]);
  const acceptance = cloud.decideAiTaskProposal(owner.principal, projectId, task.id, 'human-accept',
    { acceptedChangeIds: [1], expectedRevision: 1, roomEpoch, round: 2 }, owner.displayName, liveRoom);
  assert.ok(acceptance.decision.snapshotId);
  acceptance.publish();
  assert.ok(projectMaps(doc).files.get(path).toString().includes('The peak was eleven.'));
  const diagnostic = 'Private user-shared TeX diagnostics.';
  cloud.reportAiTaskCompilation(owner.principal, projectId, task.id, 'report-private-compilation',
    { roomEpoch, decisionOperationId: 'human-accept', revision: 2, outcome: 'failed',
      diagnostics: [{ severity: 'error', path, line: 3, message: diagnostic }] }, owner.displayName, liveRoom);
  const accepted = readOAuth(token, get({ expectedRevision: 2 }));
  assert.equal(accepted.revision, 2);
  assert.equal(accepted.taskRevision, 1);
  assert.equal(accepted.status, 'reviewed');
  assert.equal(accepted.nextRound, 3);
  assert.equal(accepted.proposal.baseRevision, 1);
  assert.deepEqual(accepted.proposal.changes.map(edit => edit.status), ['accepted', 'declined']);
  assert.equal(accepted.commentResolution, 'independent');
  assert.deepEqual(accepted.decision, { round: 2, outcome: 'accepted', acceptedChangeIds: [1], declinedChangeIds: [2],
    revision: 2, decidedAt: acceptance.decision.decidedAt });
  assert.throws(() => readOAuth(token, get({ expectedRevision: 1 })), { code: 'revision-conflict', currentRevision: 2 });
  assert.equal(readOAuth(token, list()).tasks[0].outcome, 'accepted');
  assert.deepEqual(listLimited(), { projectId, revision: 2, tasks: [{ ...taskEntry, status: 'reviewed', round: 2, outcome: 'accepted' }] });
  assert.equal(cloud.readAiTaskStatus(legacyAudience, legacy).compilation.diagnostics[0].message, diagnostic);
  const beforeUndo = cloud.readAiTaskUpdates(legacyAudience, legacy, 0);
  assert.equal(beforeUndo.reversal, undefined);
  const undo = cloud.reverseAiTaskProposal(owner.principal, projectId, task.id, 'human-revert',
    { type: 'revert', decisionOperationId: 'human-accept', expectedRevision: 2, roomEpoch, round: 2 }, owner.displayName, liveRoom);
  undo.publish();
  const reverted = readOAuth(token, get({ expectedRevision: 3 }));
  assert.equal(reverted.decision.outcome, 'reverted');
  assert.deepEqual(reverted.proposal.changes.map(edit => edit.status), ['reverted', 'declined']);
  assert.deepEqual(readOAuth(token, get({ round: 1 })).proposal, reviewed.proposal);
  assert.deepEqual(reverted.decision, { ...accepted.decision, outcome: 'reverted' });
  const reversal = { fromRevision: 2, revision: 3, reversedChangeIds: [1], reversedAt: undo.reversal.reversedAt };
  assert.deepEqual(reverted.reversal, reversal);
  assert.equal(readOAuth(token, list()).tasks[0].outcome, 'reverted');
  assert.deepEqual(listLimited(), { projectId, revision: 3, tasks: [{ ...taskEntry, status: 'reviewed', round: 2, outcome: 'reverted' }] });
  assert.deepEqual(readOAuth(token, get({ round: 1 })).decision, reviewed.decision);
  assert.equal(readOAuth(token, get({ round: 1 })).reversal, undefined);
  const afterUndo = cloud.readAiTaskUpdates(legacyAudience, legacy, beforeUndo.nextAfter);
  assert.notEqual(afterUndo.statusCursor, beforeUndo.statusCursor);
  assert.deepEqual(afterUndo.reversal, reversal);
  assert.deepEqual(cloud.readAiTaskStatus(legacyAudience, legacy).reversal, reversal);
  assert.equal(afterUndo.compilation.revision, 2);
  assert.equal(afterUndo.currentRevision, 3);
  for (const internal of [diagnostic, owner.principal.accountId, 'snapshotId', 'operationId', 'grantId', 'hostConnectionNumber',
    'appliedAnchors', 'threadContinuations', 'Private Host Fixture', 'Private draft rationale']) {
    assert.ok(!JSON.stringify([accepted, reverted]).includes(internal), internal);
  }
});

test('one project read preserves all eight ordered edits, including a deletion and the maximum replacement', t => {
  const { cloud, task, thread, claim, personal, readPersonal } = fixture(t);
  const replacements = ['Tide', '🌊'.repeat(1_024), 'level', 'Its', '', 'reached', '15', '!'];
  const changes = ['Wave', '🌊', 'count', 'The', 'peak', 'was', 'ten', '.'].map((before, index) =>
    ({ threadId: thread.id, before, after: replacements[index] }));
  cloud.submitAiTaskProposal(legacyAudience, claim(), {
    operationId: 'full-round', baseRevision: 1, rationale: 'Keep the edits as separate decisions.', changes,
  });
  const result = readPersonal(personal(['review']), scope =>
    cloud.readMcpConnectionTask(scope, { taskId: task.id, limit: 1 }, legacyAudience));
  assert.deepEqual(result.proposal.changes, changes.map((edit, index) => {
    const line = index < 3 ? 3 : 4;
    return { ...edit, changeId: index + 1, path, fromLine: line, toLine: line, status: 'pending' };
  }));
});
