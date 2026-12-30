import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as Y from 'yjs';
import { createLatexAccountServer } from '../../scripts/latex-account-server.mjs';
import { accountCheckpointOwner, openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { projectMaps, putProject, resolveCloudReviewAnchor, textReviewSourceId } from '../../src/latex/project.js';
import { cloudProposalTrialPlan } from '../../src/latex/reviewProposal.js';

const resource = 'https://research.example.test/mcp';
const clientId = 'licensed-editor-fixture';
const redirectUri = 'https://editor.example.test/callback';
const projectId = 'calibration-mcp';
const neighborId = 'separate-mcp';
const path = 'main.tex';
const alternatePath = 'calibration.tex';
const rawQuote = '\\textbff{Contracted drift result.}';
const fixedQuote = '\\textbf{Contracted drift result.}';
const longQuote = '水'.repeat(2_000);
const rawSource = ['\\documentclass{article}', '\\begin{document}', rawQuote,
  'Repeated sentence.', 'Repeated sentence.', '\\end{document}', ''].join('\r\n');
const roomEpoch = 'fixture-review-room';
const now = () => Date.parse('2026-12-04T19:00:00.000Z');
const command = Object.freeze({ expectedRevision: 1, path, quote: rawQuote, replacement: fixedQuote,
  operationId: 'fix-compile-error', rationale: 'Fix the undefined text command without changing the reported result.',
  questions: ['Should the emphasis be retained?'] });

function fixture(t, { bibliography, extraBibliography } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'fellowera-mcp-suggest-'));
  const database = join(directory, 'account.sqlite3');
  const sessions = openLatexAccountSessions(database, now);
  const policy = { now, mcpPersonalResource: resource,
    mcpOAuthGrants: { resource, clientIds: [clientId], clientRedirects: [{ clientId, redirectUris: [redirectUri] }] },
  };
  const cloud = openLatexCloudStore(database, policy);
  const doc = new Y.Doc();
  t.after(() => {
    cloud.close();
    sessions.close();
    doc.destroy();
    rmSync(directory, { recursive: true, force: true });
  });
  function login(subject, displayName) {
    const flow = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(flow.token, flow.state));
    const token = sessions.completeLogin(flow.token, { issuer: 'https://identity.example.test', subject, displayName }, { state: flow.state });
    return { token, principal: sessions.principal(token), displayName };
  }
  const owner = login('owner', 'Mina Basin');
  const editor = login('editor', 'Rafa Coast');
  const viewer = login('viewer', 'Sam Delta');
  putProject(doc, { title: 'Calibration manuscript', main: path, files: {
    [path]: rawSource, [alternatePath]: ['🔥 Instrument notes.', longQuote, 'Reference calibration.', ''].join('\r\n'),
    'private.txt': rawQuote,
    ...(bibliography !== undefined && { 'library.bib': bibliography }),
    ...(extraBibliography && { 'supplement.bib': extraBibliography }),
  } });
  const payload = Y.encodeStateAsUpdate(doc);
  cloud.provisionProject({ projectId, ownerId: owner.principal.accountId, title: 'Calibration manuscript', payload,
    members: [{ accountId: editor.principal.accountId, role: 'editor' }, { accountId: viewer.principal.accountId, role: 'viewer' }] });
  cloud.provisionProject({ projectId: neighborId, ownerId: owner.principal.accountId, title: 'Calibration manuscript', payload,
    members: [{ accountId: editor.principal.accountId, role: 'editor' }] });
  const authorization = cloud.mcpOAuthGrants.authorization;
  function oauth(actor, allowProposals, allowComments = false) {
    const codeVerifier = 'K'.repeat(48);
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const scope = allowProposals ? 'review:read review:propose' : 'review:read';
    const { requestId } = authorization.start({ clientId, redirectUri, resource, scope,
      responseType: 'code', codeChallenge, codeChallengeMethod: 'S256' });
    const selection = { projectIds: [projectId], allowProposals, ...(allowComments && { allowComments }) };
    const { confirmation } = authorization.open(requestId, actor.token, selection);
    const { code } = authorization.decide(requestId, actor.token, { confirmation, decision: 'approve', ...selection });
    const { access_token: accessToken } = authorization.exchange({ clientId, redirectUri, resource, code, codeVerifier });
    return accessToken;
  }
  function personal(actor, permissions, name) {
    return cloud.mcpPersonalTokens.create(actor.principal, { name, projectIds: [projectId], days: 7, permissions });
  }
  function write(context, kind, input, selectedProject, store) {
    const selection = store.mcpProjectContext(context, selectedProject, 'propose');
    store.mcpProjectContext(context, selectedProject, 'source');
    return store.suggestMcpProjectReview(selection, input, { grantId: context.grantId, kind,
      name: kind === 'oauth' ? 'Observatory OAuth App' : context.name, displayName: sessions.displayName(context) });
  }
  function submit(token, input = command, selectedProject = projectId, store = cloud) {
    return token.startsWith('fe_pat_')
      ? store.mcpPersonalTokens.authenticate(token, context => write(context, 'personal', input, selectedProject, store), true)
      : store.mcpOAuthGrants.authorization.authenticate(token, resource,
        context => write(context, 'oauth', input, selectedProject, store), true);
  }
  function savedFile(selectedPath = path) {
    const { snapshot, revision } = cloud.readHead(owner.principal, { projectId });
    const saved = new Y.Doc();
    try {
      Y.applyUpdate(saved, snapshot.payload);
      return { revision, source: projectMaps(saved).files.get(selectedPath).toString() };
    } finally { saved.destroy(); }
  }
  function storedCounts() {
    const db = new DatabaseSync(database);
    try {
      const rows = table => db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE project_id = ?').get(projectId).n;
      return { threadEvents: rows('latex_review_events'), tasks: rows('latex_ai_tasks'), proposals: rows('latex_ai_task_proposals'),
        decisions: rows('latex_ai_proposal_decisions'), writerNumbers: rows('latex_ai_review_writers'), snapshots: rows('latex_snapshots') };
    } finally { db.close(); }
  }
  const room = epoch => epoch === roomEpoch && { doc, publish({ update }) { Y.applyUpdate(doc, update); } };
  function decide(taskId, accept, operationId) {
    const outcome = cloud.decideAiTaskProposal(owner.principal, projectId, taskId, operationId,
      { acceptedChangeIds: accept ? [1] : [], expectedRevision: savedFile().revision, roomEpoch }, owner.displayName, room);
    outcome.publish?.();
    return outcome.decision;
  }
  return { cloud, database, policy, doc, owner, editor, viewer, oauth, personal, submit, savedFile, storedCounts, decide, room };
}

test('reviews and reverts a first bibliography entry without accepting a filled or replaced live file', t => {
  const { cloud, doc, owner, editor, personal, savedFile, storedCounts, decide, room } = fixture(t, { bibliography: '' });
  const bibliography = 'library.bib';
  const bibtex = '@article{baikal2026, title={A quiet lake calibration}, author={Ada Shore}, year={2026}}';
  const input = { operationId: 'first-library-entry', expectedRevision: 1, bibtex, rationale: 'Compare the background reading.' };
  const credential = personal(editor, ['source', 'propose'], 'Reference editor').token;
  const submit = change => cloud.mcpPersonalTokens.authenticate(credential, current => {
    const scope = cloud.mcpProjectContext(current, projectId, 'source');
    const proposal = cloud.mcpProjectContext(current, scope.projectId, 'propose');
    return cloud.suggestMcpReference(proposal, change, { grantId: current.grantId, kind: 'personal', name: current.name,
      displayName: editor.displayName });
  }, true);
  const { receipt, changed } = submit(input);
  assert.ok(changed);
  assert.equal(receipt.key, 'baikal2026');
  assert.equal(cloud.readAiTaskProposal(owner.principal, projectId, receipt.taskId).proposal.rationale, input.rationale);
  assert.throws(() => submit({ ...input, rationale: 'A different reason.' }), { code: 'operation-conflict' });
  assert.equal(receipt.baseRevision, 1);
  assert.deepEqual(submit(input), { receipt, changed: false });
  assert.deepEqual(savedFile(bibliography), { revision: 1, source: '' });
  const proposal = cloud.readAiTaskProposal(owner.principal, projectId, receipt.taskId).proposal;
  assert.deepEqual(proposal.changes, [{ id: 1, threadId: receipt.threadId, kind: 'first-bibliography-entry',
    path: bibliography, from: 0, to: 0, before: '', after: bibtex + '\n' }]);
  const emptyTrialProject = { main: path, files: { [path]: rawSource, [bibliography]: '' } };
  const trial = cloudProposalTrialPlan(emptyTrialProject, proposal.changes, [1]);
  assert.equal(trial.draft.files[bibliography], bibtex + '\n');
  assert.equal(emptyTrialProject.files[bibliography], '');
  assert.equal(cloudProposalTrialPlan({ ...emptyTrialProject, files: { [path]: rawSource, [bibliography]: '% taken' } },
    proposal.changes, [1]), null);
  const event = cloud.readReviewEvents(owner.principal, projectId, 0, { verifiedCheckpoint: true }).events[0];
  assert.equal(event.anchor.path, path);
  assert.ok(event.anchor.quote.length);

  const filed = projectMaps(doc).files.get(bibliography);
  const competing = '@misc{draft, title={A coauthor entry}}\n';
  filed.insert(0, competing);
  const conflict = { code: 'proposal-apply-conflict', currentRevision: 1, conflictingChangeIds: [1] };
  assert.throws(() => decide(receipt.taskId, true, 'accept-filled-live-file'), conflict);
  assert.equal(filed.toString(), competing);
  filed.delete(0, competing.length);
  const otherRoom = new Y.Doc();
  t.after(() => otherRoom.destroy());
  Y.applyUpdate(otherRoom, Y.encodeStateAsUpdate(doc));
  const replacement = new Y.Text();
  replacement.setAttribute('strata-review-source', textReviewSourceId(filed));
  projectMaps(otherRoom).files.set(bibliography, replacement);
  assert.equal(textReviewSourceId(replacement), textReviewSourceId(filed));
  assert.throws(() => cloud.decideAiTaskProposal(owner.principal, projectId, receipt.taskId, 'accept-replaced-live-file',
    { acceptedChangeIds: [1], expectedRevision: 1, roomEpoch }, owner.displayName,
    () => ({ doc: otherRoom, publish: () => assert.fail('A replaced target cannot be saved.') })), conflict);
  assert.deepEqual(savedFile(bibliography), { revision: 1, source: '' });
  assert.equal(storedCounts().decisions, 0);

  const accepted = decide(receipt.taskId, true, 'accept-first-reference');
  assert.deepEqual(accepted.acceptedChangeIds, [1]);
  assert.deepEqual(savedFile(bibliography), { revision: 2, source: bibtex + '\n' });
  assert.equal(cloud.readAiTaskProposal(owner.principal, projectId, receipt.taskId).mayRevert, true);
  const manuscript = projectMaps(doc).files.get(path);
  const workingChange = '% Coauthor draft stays local to the room\r\n';
  manuscript.insert(0, workingChange);
  const libraryDraft = '@misc{coauthor, title={A still pending reference}}\n';
  filed.insert(filed.length, libraryDraft);
  const undo = { type: 'revert', round: 1, decisionOperationId: accepted.operationId, expectedRevision: 2, roomEpoch };
  const revert = () => cloud.reverseAiTaskProposal(owner.principal, projectId, receipt.taskId, 'revert-first-reference', undo,
    owner.displayName, room);
  const reverted = revert();
  reverted.publish?.();
  assert.equal(reverted.reversal.revision, 3);
  assert.deepEqual(revert().reversal, reverted.reversal);
  assert.deepEqual(savedFile(bibliography), { revision: 3, source: '' });
  assert.deepEqual(savedFile(), { revision: 3, source: rawSource });
  assert.equal(manuscript.toString(), workingChange + rawSource);
  assert.equal(filed.toString(), libraryDraft);
  assert.deepEqual(submit(input), { receipt, changed: false });
});

test('an authorized editor asks to fix a compile error, then a human reviews the AI proposal before any saved source change', t => {
  const { cloud, doc, owner, editor, viewer, oauth, personal, submit, savedFile, storedCounts, decide } = fixture(t);
  const editorOAuth = oauth(editor, true);
  const readOnlyOAuth = oauth(editor, false);
  const viewerPat = personal(viewer, ['source', 'review', 'propose'], 'Viewer Fixture').token;
  const reviewOnlyPat = personal(editor, ['review', 'propose'], 'Source Not Approved').token;
  const proposalPat = personal(editor, ['source', 'review', 'propose'], 'Laboratory CLI').token;
  const empty = storedCounts();
  assert.deepEqual(empty, { threadEvents: 0, tasks: 0, proposals: 0, decisions: 0, writerNumbers: 0, snapshots: 1 });
  assert.equal(submit(readOnlyOAuth), null);
  assert.throws(() => submit(viewerPat), { code: 'access-denied' });
  assert.throws(() => submit(reviewOnlyPat), { code: 'access-denied' });
  assert.throws(() => submit(editorOAuth, command, neighborId), { code: 'access-denied' });
  assert.throws(() => submit(editorOAuth, { ...command, expectedRevision: 2 }), { code: 'revision-conflict', currentRevision: 1 });
  assert.throws(() => submit(editorOAuth, { ...command, quote: 'Repeated sentence.' }), { code: 'suggest-quote-ambiguous' });
  assert.throws(() => submit(editorOAuth, { ...command, quote: 'Edits elsewhere.' }), { code: 'suggest-quote-missing' });
  assert.throws(() => submit(editorOAuth, { ...command, path: 'private.txt' }), { code: 'manuscript-file-unavailable' });
  assert.throws(() => submit(editorOAuth, { ...command, path: '../main.tex' }), { code: 'suggest-input' });
  assert.throws(() => submit(editorOAuth, { ...command, quote: '\uD83D' }), { code: 'suggest-input' });
  assert.deepEqual(storedCounts(), empty);
  const workingFile = projectMaps(doc).files.get(path);
  const workingText = '% unsaved draft line only\r\n';
  workingFile.insert(0, workingText);
  assert.throws(() => submit(editorOAuth, { ...command, quote: workingText }), { code: 'suggest-quote-missing' });

  const sent = submit(editorOAuth);
  assert.equal(sent.changed, true);
  const { taskId, threadId, baseRevision } = sent.receipt;
  assert.deepEqual({ taskId, threadId, baseRevision }, { taskId: 1, threadId: 1, baseRevision: 1 });
  assert.equal(sent.receipt.operationId, undefined);
  assert.deepEqual(submit(editorOAuth), { receipt: sent.receipt, changed: false });
  assert.throws(() => submit(editorOAuth, { ...command, replacement: 'Different replacement' }), { code: 'operation-conflict' });
  const memberTasks = cloud.readAiTasks(editor.principal, projectId, 0, editor.displayName, null,
    { verifiedCheckpoint: true, reviewQueueSupported: true, reviewFilter: 'pending' });
  assert.equal(memberTasks.tasks[0].status, 'review');
  assert.equal(memberTasks.tasks[0].actor.kind, 'ai');
  assert.equal(memberTasks.tasks[0].actor.displayName, editor.displayName);
  assert.deepEqual(memberTasks.tasks[0].actor.mcpClient, { kind: 'oauth', name: 'Observatory OAuth App' });
  assert.deepEqual(memberTasks.tasks[0].threadIds, [threadId]);
  assert.deepEqual(cloud.readAiReviewQueue(owner.principal, projectId), { taskIds: [taskId] });
  assert.deepEqual(cloud.readAiReviewQueue(viewer.principal, projectId), { taskIds: [] });
  const remarks = cloud.readReviewEvents(owner.principal, projectId, 0, { verifiedCheckpoint: true }).events;
  assert.equal(remarks.length, 1);
  const [review] = remarks;
  assert.equal(review.actor.kind, 'ai');
  assert.equal(review.type, 'thread');
  assert.equal(review.body, command.rationale);
  assert.equal(review.anchor.path, path);
  assert.equal(review.anchor.quote, rawQuote);
  assert.ok(resolveCloudReviewAnchor(doc, review.anchor));
  const found = cloud.readAiTaskProposal(owner.principal, projectId, taskId);
  assert.deepEqual(found.proposal.mcpClient, { kind: 'oauth', name: 'Observatory OAuth App' });
  assert.equal(found.proposal.submittedBy.displayName, editor.displayName);
  assert.equal(found.proposal.submittedBy.role, 'editor');
  assert.equal(found.proposal.hostConnectionNumber, memberTasks.tasks[0].actor.hostConnectionNumber);
  assert.notEqual(found.proposal.submittedBy.id, review.actor.id);
  assert.equal(found.proposal.changes[0].before, rawQuote);
  assert.equal(found.proposal.changes[0].after, fixedQuote);
  assert.deepEqual(savedFile(), { revision: 1, source: rawSource });
  assert.equal(workingFile.toString(), workingText + rawSource);
  const declined = decide(taskId, false, 'decline-first-suggestion');
  assert.deepEqual(declined.declinedChangeIds, [1]);
  assert.equal(declined.snapshotId, undefined);
  assert.deepEqual(cloud.readAiReviewQueue(owner.principal, projectId), { taskIds: [] });
  assert.deepEqual(savedFile(), { revision: 1, source: rawSource });

  const next = submit(proposalPat);
  assert.equal(next.receipt.taskId, 2);
  assert.equal(next.receipt.threadId, 2);
  const ready = cloud.readAiTaskProposal(owner.principal, projectId, next.receipt.taskId);
  assert.deepEqual(ready.proposal.mcpClient, { kind: 'personal', name: 'Laboratory CLI' });
  assert.equal(ready.proposal.submittedBy.id, found.proposal.submittedBy.id);
  assert.notEqual(ready.proposal.hostConnectionNumber, found.proposal.hostConnectionNumber);
  assert.deepEqual(savedFile(), { revision: 1, source: rawSource });
  const accepted = decide(next.receipt.taskId, true, 'accept-second-suggestion');
  assert.deepEqual(accepted.acceptedChangeIds, [1]);
  assert.ok(accepted.snapshotId);
  assert.deepEqual(savedFile(), { revision: 2, source: rawSource.replace(rawQuote, fixedQuote) });
  assert.equal(workingFile.toString(), workingText + rawSource.replace(rawQuote, fixedQuote));
  assert.deepEqual(submit(proposalPat), { receipt: next.receipt, changed: false });
  assert.throws(() => submit(proposalPat, { ...command, operationId: 'stale-after-accept' }), { code: 'revision-conflict', currentRevision: 2 });
  assert.deepEqual(storedCounts(), { threadEvents: 2, tasks: 2, proposals: 2, decisions: 2, writerNumbers: 2, snapshots: 2 });
});

test('pending DOI proposals reserve keys across bibliographies and release declined entries', t => {
  const old = '@book{example, title={Completely unrelated saved entry}}\n@misc{note, title={Extra context for a stable end anchor}}\n';
  const { cloud, editor, owner, personal, savedFile, storedCounts, decide, room } = fixture(t, {
    bibliography: old, extraBibliography: '@book{prior, title={Earlier work}, ids={LeCun2015-2}}\n',
  });
  const token = personal(editor, ['source', 'propose'], 'Citation assistant').token;
  const submit = input => cloud.mcpPersonalTokens.authenticate(token, current => {
    const scope = cloud.mcpProjectContext(current, projectId, 'propose');
    return cloud.suggestMcpReference(scope, input, { grantId: current.grantId, kind: 'personal', name: current.name,
      displayName: editor.displayName });
  }, true);
  const entry = (n, bibPath = 'library.bib') => ({
    operationId: 'candidate-' + n, expectedRevision: 1, bibPath, doi: '10.1234/article-' + n,
    bibtex: '@article{LeCun2015, title={{Learning \\& perception ' + n + '}}, year=2015, doi={10.1234/article-' + n + '}}',
  });
  assert.throws(() => submit({ ...entry(1), rationale: '   ' }), { code: 'reference-input' });
  assert.throws(() => submit({ ...entry(1), rationale: 'x'.repeat(2001) }), { code: 'reference-input' });
  const first = submit(entry(1));
  assert.equal(first.receipt.key, 'LeCun2015');
  assert.deepEqual(submit(entry(1)), { ...first, changed: false });
  assert.throws(() => submit({ ...entry(1), rationale: 'Review this bibliography entry.' }), { code: 'operation-conflict' });
  const before = storedCounts();
  assert.throws(() => submit({ ...entry(1, 'supplement.bib'), operationId: 'duplicate-doi', doi: undefined }), {
    code: 'reference-entry-pending',
  });
  assert.deepEqual(storedCounts(), before);
  const second = submit(entry(2, 'supplement.bib'));
  assert.equal(second.receipt.key, 'LeCun2015-3');
  const third = submit(entry(3));
  assert.equal(third.receipt.key, 'LeCun2015-4');
  const { tasks } = cloud.readAiTasks(owner.principal, projectId, 0, owner.displayName, null, { verifiedCheckpoint: true });
  assert.deepEqual(tasks.map(({ reference }) => reference.title), [
    'Learning & perception 1', 'Learning & perception 2', 'Learning & perception 3',
  ]);
  const proposal = cloud.readAiTaskProposal(owner.principal, projectId, third.receipt.taskId).proposal;
  assert.equal(proposal.changes[0].to, old.length);
  assert.ok(!proposal.changes[0].before.includes('example'));
  assert.equal(savedFile('library.bib').source, old);
  decide(first.receipt.taskId, false, 'decline-first');
  const resubmitted = submit({ ...entry(1), operationId: 'resubmit-first' });
  assert.equal(resubmitted.receipt.key, 'LeCun2015');
  assert.deepEqual(submit(entry(3)), { ...third, changed: false });
  const temporary = submit(entry(4));
  const decision = decide(temporary.receipt.taskId, true, 'accept-temporary');
  const revert = cloud.reverseAiTaskProposal(owner.principal, projectId, temporary.receipt.taskId, 'revert-temporary', {
    type: 'revert', round: 1, decisionOperationId: decision.operationId, expectedRevision: 2, roomEpoch,
  }, owner.displayName, room);
  revert.publish();
  assert.equal(savedFile('library.bib').source, old);
  decide(third.receipt.taskId, true, 'accept-third');
  assert.ok(savedFile('library.bib').source.includes('LeCun2015-4'));
  decide(second.receipt.taskId, true, 'accept-second');
  assert.ok(savedFile('supplement.bib').source.includes('LeCun2015-3'));
  decide(resubmitted.receipt.taskId, true, 'accept-first-again');
  const saved = savedFile('library.bib').source;
  assert.ok(saved.includes('LeCun2015-4,') && saved.includes('LeCun2015,'));
  assert.throws(() => submit({ ...entry(3), expectedRevision: savedFile().revision, operationId: 'duplicate-saved' }),
    { code: 'reference-entry-duplicate' });
});

test('verifies a requested DOI outside the write transaction and replays the stored bibliography suggestion', { timeout: 15_000 }, async t => {
  const oldBib = '@article{basin2026,\r\n  title={Calibration Baseline},\r\n  year={2026}\r\n}\r\n';
  const extraBibliography = '@misc{appendix2026, title={Supplementary calibration}}\n';
  const { cloud, database, doc, owner, editor, oauth, personal, savedFile, storedCounts, decide } = fixture(t, {
    bibliography: oldBib, extraBibliography,
  });
  const doi = '10.5555/fellowera.fixture';
  const metadata = { status: 'ok', message: { DOI: doi, type: 'journal-article', title: ['Instrument drift and response'],
    author: [{ family: 'Basin', given: 'Mina' }], published: { 'date-parts': [[2026]] },
    'container-title': ['Calibration Letters'] } };
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  t.after(() => pending.resolve());
  const active = personal(editor, ['source', 'propose'], 'Revocable DOI connection');
  let lookups = 0;
  const unavailableIdentity = () => assert.fail('No outside identity provider is part of this fixture.');
  const server = createLatexAccountServer({ databasePath: database, apiOrigin: new URL(resource).origin,
    siteOrigin: 'https://workbench.example.test', now, enableMcp: true,
    identity: { authorizationUrl: unavailableIdentity, exchangeCode: unavailableIdentity },
    mcpOAuthClients: [{ clientId, name: 'Observatory OAuth App', redirectUris: [redirectUri] }],
    async mcpReferenceFetch(url) {
      assert.equal(new URL(url).origin, 'https://api.crossref.org');
      assert.equal(decodeURIComponent(new URL(url).pathname), '/works/' + doi);
      if (++lookups === 1) {
        started.resolve();
        await pending.promise;
      }
      return Response.json(metadata);
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
  });
  async function connect(token) {
    const sdk = new Client({ name: 'DOI fixture', version: '1.0.0' });
    t.after(() => sdk.close());
    await sdk.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }));
    return sdk;
  }
  const readOnly = await connect(oauth(editor, false));
  assert.ok(!(await readOnly.listTools()).tools.some(tool => tool.name === 'add_reference'));
  const first = await connect(active.token);
  const next = await connect(oauth(editor, true));
  assert.ok((await next.listTools()).tools.some(tool => tool.name === 'add_reference'));
  const args = { expectedRevision: 1, operationId: 'create-cited-ref', bibPath: 'library.bib', doi,
    rationale: 'The instrument calibration is described in this article.' };
  const call = (client, changes) => client.callTool({ name: 'add_reference', arguments: { ...args, ...changes } });
  const empty = storedCounts();
  const wrongProject = await call(next, { projectId: neighborId });
  assert.equal(wrongProject.structuredContent.error, 'access-denied');
  const stale = await call(next, { expectedRevision: 2 });
  assert.equal(stale.structuredContent.error, 'revision-conflict');
  const ambiguous = await call(next, { bibPath: undefined });
  assert.equal(ambiguous.structuredContent.error, 'reference-library-unavailable');
  assert.equal(lookups, 0);
  const interrupted = call(first);
  await Promise.race([started.promise, interrupted.then(result => assert.fail(JSON.stringify(result.structuredContent)))]);
  try {
    assert.deepEqual(storedCounts(), empty);
    const busy = await call(next, { operationId: 'second-lookup-while-first-waits' });
    assert.equal(busy.structuredContent.error, 'reference-doi-busy');
    const overview = await next.callTool({ name: 'get_overview', arguments: { projectId } });
    assert.equal(overview.structuredContent.revision, 1);
    assert.equal(lookups, 1);
    assert.equal(cloud.mcpPersonalTokens.revoke(editor.principal, active.id), true);
  } finally { pending.resolve(); }
  assert.equal((await interrupted).structuredContent.error, 'access-denied');
  assert.deepEqual(storedCounts(), empty);

  const received = await call(next);
  assert.equal(received.isError, undefined);
  const receipt = received.structuredContent;
  assert.equal(receipt.baseRevision, 1);
  assert.equal(receipt.key, 'Basin2026-2');
  assert.deepEqual((await call(next, { doi: doi.toUpperCase() })).structuredContent, receipt);
  assert.equal((await call(next, { rationale: 'Revised reason' })).structuredContent.error, 'operation-conflict');
  assert.equal((await call(next, { operationId: 'already-proposed' })).structuredContent.error, 'reference-entry-pending');
  assert.equal(lookups, 2);
  const { tasks } = cloud.readAiTasks(owner.principal, projectId, 0, owner.displayName, null, { verifiedCheckpoint: true });
  assert.equal(tasks[0].instructions, args.rationale);
  assert.deepEqual(tasks[0].reference, { path: 'library.bib', key: receipt.key, title: 'Instrument drift and response', year: '2026' });
  assert.equal(JSON.stringify(tasks).includes('referenceAddition'), false);
  assert.equal(cloud.readAiTasks(owner.principal, projectId, 0, owner.displayName, null).tasks[0].reference, undefined);
  const proposal = cloud.readAiTaskProposal(owner.principal, projectId, receipt.taskId).proposal;
  assert.equal(proposal.changes.length, 1);
  assert.match(proposal.changes[0].after, /Instrument drift and response/u);
  assert.match(proposal.changes[0].after, /10\.5555\/fellowera\.fixture/u);
  assert.deepEqual(savedFile('library.bib'), { revision: 1, source: oldBib });
  const concurrentEntry = `@misc{${receipt.key}, title={Unrelated draft in another bibliography}}\n`;
  const otherLibrary = projectMaps(doc).files.get('supplement.bib');
  otherLibrary.insert(otherLibrary.length, concurrentEntry);
  assert.throws(() => decide(receipt.taskId, true, 'accept-doi-with-key-conflict'), { code: 'proposal-apply-conflict' });
  assert.deepEqual(savedFile('library.bib'), { revision: 1, source: oldBib });
  assert.equal(storedCounts().decisions, 0);
  assert.equal(otherLibrary.toString(), extraBibliography + concurrentEntry);
  otherLibrary.delete(extraBibliography.length, concurrentEntry.length);
  const decision = decide(receipt.taskId, true, 'accept-doi-reference');
  assert.deepEqual(decision.acceptedChangeIds, [1]);
  const updated = savedFile('library.bib');
  assert.equal(updated.revision, 2);
  assert.ok(updated.source.startsWith(oldBib));
  assert.ok(updated.source.includes(receipt.key));
  assert.deepEqual(savedFile('supplement.bib'), { revision: 2, source: extraBibliography });
  assert.deepEqual((await call(next, { doi: 'https://doi.org/' + doi.toUpperCase() })).structuredContent, receipt);
  assert.equal(lookups, 2);
  assert.equal(storedCounts().proposals, 1);
});

async function suggestionClient(t, database, token) {
  const unavailable = () => assert.fail('No outside provider is part of this fixture.');
  const server = createLatexAccountServer({
    databasePath: database, apiOrigin: new URL(resource).origin, siteOrigin: 'https://workbench.example.test', now, enableMcp: true,
    identity: { authorizationUrl: unavailable, exchangeCode: unavailable },
    mcpOAuthClients: [{ clientId, name: 'Observatory OAuth App', redirectUris: [redirectUri] }],
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
  });
  const url = new URL('http://127.0.0.1:' + server.address().port + '/mcp');
  const headers = { Authorization: 'Bearer ' + token };
  const sdk = new Client({ name: 'Proposal fixture', version: '1.0.0' });
  t.after(() => sdk.close());
  await sdk.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  return { sdk, url, headers };
}

test('authorized MCP suggestions use the same field limits for long multibyte text over HTTP', async t => {
  const { cloud, database, owner, editor, personal, savedFile, storedCounts } = fixture(t);
  const token = personal(editor, ['source', 'propose'], 'Multilingual editor').token;
  const { sdk, url, headers } = await suggestionClient(t, database, token);
  const args = { ...command, projectId, path: alternatePath, quote: longQuote,
    replacement: '潮'.repeat(2_048), rationale: '证'.repeat(2_000) };
  assert.ok(Buffer.byteLength(JSON.stringify(args)) > 16_384);
  const empty = storedCounts();
  const post = (name, auth, input = args) => fetch(url, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name, arguments: input } }),
  });
  const readOnly = personal(editor, ['source'], 'Read only').token;
  assert.equal((await post('suggest', { Authorization: 'Bearer ' + readOnly })).status, 413);
  assert.equal((await post('list_projects', headers)).status, 413);
  assert.equal((await post('suggest', headers, { ...args, rationale: 'x'.repeat(256 * 1024) })).status, 413);
  assert.deepEqual(storedCounts(), empty);
  const call = () => sdk.callTool({ name: 'suggest', arguments: args });
  const result = await call();
  assert.equal(result.isError, undefined);
  const receipt = result.structuredContent;
  assert.deepEqual((await call()).structuredContent, receipt);
  const proposal = cloud.readAiTaskProposal(owner.principal, projectId, receipt.taskId).proposal;
  assert.equal(proposal.changes[0].before, longQuote);
  assert.equal(proposal.changes[0].after, args.replacement);
  assert.equal(proposal.rationale, args.rationale);
  assert.equal(storedCounts().proposals, 1);
  assert.equal(storedCounts().threadEvents, 1);
  assert.equal(savedFile(alternatePath).revision, 1);
});

test('a full project tells MCP to keep the draft in chat until a human frees a task slot', async t => {
  const { database, editor, personal, submit, decide, storedCounts, savedFile } = fixture(t);
  const { token } = personal(editor, ['source', 'propose'], 'Team editor');
  for (let index = 1; index <= 100; index++) {
    assert.equal(submit(token, { ...command, operationId: 'queue-' + index }).receipt.taskId, index);
  }
  const { sdk } = await suggestionClient(t, database, token);
  const call = (index, locale) => sdk.callTool({
    name: 'suggest', _meta: { locale }, arguments: { ...command, projectId, operationId: 'queue-' + index },
  });
  const full = storedCounts();
  for (const [locale, message] of [['zh', /待处理/], ['en', /open AI tasks/]]) {
    const result = await call(101, locale);
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
    assert.equal(result.structuredContent.error, 'ai-task-project-limit');
    assert.equal(result.structuredContent.nextAction, 'show-draft-in-chat');
    assert.match(result.structuredContent.message, message);
  }
  assert.equal((await call(100, 'en')).structuredContent.taskId, 100);
  assert.deepEqual(storedCounts(), full);
  decide(1, false, 'release-first');
  assert.equal((await call(101, 'zh')).structuredContent.taskId, 101);
  assert.equal(storedCounts().proposals, 101);
  assert.deepEqual(savedFile(), { revision: 1, source: rawSource });
});

test('an author can retain multilingual decisions and still review the next suggestion after reopening', t => {
  const { cloud, owner, database, policy, editor, personal, submit, decide, savedFile } = fixture(t);
  const { token } = personal(editor, ['source', 'propose'], 'History editor');
  const input = { ...command, path: alternatePath, quote: longQuote,
    replacement: '潮'.repeat(2_048), rationale: '证'.repeat(2_000) };
  for (let index = 1; index <= 30; index++) {
    const { receipt } = submit(token, { ...input, operationId: 'retain-' + index });
    assert.equal(receipt.taskId, index);
    decide(index, false, 'decline-' + index);
  }
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const row = db.prepare(`SELECT sum(byte_length) AS billed, sum(length(CAST(proposal AS BLOB))) AS actual
      FROM latex_ai_task_proposals`).get();
    assert.equal(row.billed, row.actual);
    assert.ok(row.billed > 512_000);
  } finally { db.close(); }
  const reopened = openLatexCloudStore(database, policy);
  try {
    const next = { ...input, operationId: 'next-after-history' };
    const { receipt } = submit(token, next, projectId, reopened);
    assert.equal(receipt.taskId, 31);
    assert.deepEqual(submit(token, next), { receipt, changed: false });
    for (const store of [cloud, reopened]) {
      const prior = store.readAiTaskProposal(owner.principal, projectId, 1);
      assert.equal(prior.proposal.changes[0].after, input.replacement);
      assert.deepEqual(prior.decision.declinedChangeIds, [1]);
    }
    assert.equal(savedFile(alternatePath).revision, 1);
  } finally { reopened.close(); }
});

test('an editor can suggest ten independent revisions across connections without duplicate writes', t => {
  const { cloud, database, policy, owner, editor, personal, submit, savedFile, storedCounts, decide } = fixture(t);
  const primary = personal(editor, ['source', 'propose'], 'Primary fixture');
  const secondary = personal(editor, ['source', 'propose'], 'Secondary fixture');
  const ownerPat = personal(owner, ['source', 'propose'], 'Owner fixture');
  const unicodeCommand = { ...command, path: alternatePath, quote: '🔥 Instrument notes.\r\n' + longQuote.slice(0, 7),
    replacement: '🌊 Instrument notes.\r\n' + longQuote.slice(0, 7),
    operationId: 'unicode-exact-pending' };
  const unicodeProposal = submit(primary.token, unicodeCommand);
  assert.equal(unicodeProposal.receipt.taskId, 1);
  assert.equal(unicodeProposal.receipt.threadId, 1);
  const note = cloud.readAiTaskProposal(owner.principal, projectId, unicodeProposal.receipt.taskId).proposal.changes[0];
  assert.equal(note.before, unicodeCommand.quote);
  assert.equal(note.after, unicodeCommand.replacement);
  for (let index = 2; index <= 10; index++) {
    const credential = index % 2 ? primary.token : secondary.token;
    assert.equal(submit(credential, { ...command, operationId: 'pending-' + index }).receipt.taskId, index);
  }
  assert.deepEqual(submit(primary.token, unicodeCommand), { receipt: unicodeProposal.receipt, changed: false });
  assert.equal(storedCounts().threadEvents, 10);
  assert.equal(submit(ownerPat.token, { ...command, operationId: 'owner-pending' }).receipt.taskId, 11);
  decide(unicodeProposal.receipt.taskId, false, 'review-opens-slot');
  assert.equal(submit(secondary.token, { ...command, operationId: 'after-decision' }).receipt.taskId, 12);

  const replayStore = openLatexCloudStore(database, policy);
  try {
    assert.deepEqual(submit(primary.token, unicodeCommand, projectId, replayStore), { receipt: unicodeProposal.receipt, changed: false });
  } finally { replayStore.close(); }
  assert.equal(storedCounts().threadEvents, 12);
  assert.deepEqual(savedFile(), { revision: 1, source: rawSource });
});

test('attributes stored suggestion roots in verified member and approved comment reads without sharing task metadata', async t => {
  const { cloud, database, owner, editor, viewer, oauth, personal, submit, savedFile } = fixture(t);
  const rationale = 'Check the same sensor run and preserve measurement provenance.';
  const group = submit(oauth(editor, true), {
    expectedRevision: 1, operationId: 'existing-three-edit-suggestion', rationale,
    changes: [
      { path, quote: rawQuote, replacement: fixedQuote },
      { path, quote: '\\end{document}', replacement: '\\end{document}\n% archived' },
      { path: alternatePath, quote: 'Reference calibration.', replacement: 'Validated reference calibration.' },
    ],
  }).receipt;
  const repeated = 'Repeated sentence.';
  const from = rawSource.indexOf(repeated);
  const manual = cloud.commitReviewAction(owner.principal, projectId, 'manual-review-with-same-text', {
    type: 'thread', revision: 1, anchor: { path, from, to: from + repeated.length, quote: repeated }, body: rationale,
  }, owner.displayName).event;

  const siteOrigin = 'https://workbench.example.test';
  const unavailableProvider = () => assert.fail('No outside identity provider is part of this fixture.');
  const server = createLatexAccountServer({
    databasePath: database, apiOrigin: new URL(resource).origin, siteOrigin, now, enableMcp: true,
    identity: { authorizationUrl: unavailableProvider, exchangeCode: unavailableProvider },
    mcpOAuthClients: [{ clientId, name: 'Observatory OAuth App', redirectUris: [redirectUri] }],
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeRooms();
    await new Promise(resolve => server.close(resolve));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (route, headers) => fetch(origin + route, { headers, signal: AbortSignal.timeout(4_000) });
  const cookie = actor => ({ Origin: siteOrigin, Cookie: '__Host-strata-latex-session=' + actor.token });
  const verified = actor => ({ ...cookie(actor), 'X-Strata-Checkpoint-Owner': accountCheckpointOwner(actor.token, actor.principal) });
  async function sdkFor(token) {
    const client = new Client({ name: 'The same self-reported name', version: '1.0.0' });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }));
    return client;
  }

  const token = personal(editor, ['source', 'review', 'propose'], 'Registered Survey CLI').token;
  const personalSdk = await sdkFor(token);
  const second = await personalSdk.callTool({ name: 'suggest', arguments: {
    ...command, projectId, operationId: 'second-app-same-rationale', rationale,
  } });
  assert.equal(second.isError, undefined);
  const separate = second.structuredContent;
  assert.notEqual(separate.taskId, group.taskId);

  const review = '/api/latex/projects/' + projectId + '/review';
  assert.equal((await request(review)).status, 401);
  assert.equal((await request(review, { ...cookie(owner), 'X-Strata-Checkpoint-Owner': 'z'.repeat(43) })).status, 409);
  const response = await request(review, verified(owner));
  assert.equal(response.status, 200);
  const { events } = await response.json();
  const older = cloud.readAiTaskProposal(owner.principal, projectId, group.taskId).proposal;
  const newer = cloud.readAiTaskProposal(owner.principal, projectId, separate.taskId).proposal;
  assert.notEqual(older.hostConnectionNumber, newer.hostConnectionNumber);
  assert.deepEqual(events.map(event => event.id), [...group.threadIds, manual.id, separate.threadId]);
  for (const [proposal, taskId, threadIds] of [[older, group.taskId, group.threadIds], [newer, separate.taskId, [separate.threadId]]]) {
    const ordered = events.filter(event => threadIds.includes(event.id));
    assert.equal(ordered.length, threadIds.length);
    for (const event of ordered) {
      assert.equal(event.body, rationale);
      assert.equal(event.actor.displayName, 'FellowEra AI');
      assert.notEqual(event.actor.id, proposal.submittedBy.id);
      assert.equal(event.hostConnectionNumber, undefined);
      assert.equal(event.reportedHostClient, undefined);
      assert.equal(event.assistantTaskId, undefined);
      assert.deepEqual(event.assistantSuggestion, {
        taskId,
        actor: { ...proposal.submittedBy, kind: 'ai', mcpClient: proposal.mcpClient, hostConnectionNumber: proposal.hostConnectionNumber },
      });
    }
  }
  assert.equal(events.find(event => event.id === manual.id).assistantSuggestion, undefined);

  const unverified = await request(review, cookie(owner));
  assert.equal(unverified.status, 200);
  const old = await unverified.json();
  assert.deepEqual(old.events, events.map(({ assistantSuggestion, ...event }) => event));
  const member = await request(review, verified(viewer));
  assert.equal(member.status, 200);
  assert.deepEqual((await member.json()).events, events);
  assert.equal((await request('/api/latex/projects/' + neighborId + '/review', verified(viewer))).status, 404);
  const other = await request('/api/latex/projects/' + neighborId + '/review', verified(editor));
  assert.equal(other.status, 200);
  assert.deepEqual((await other.json()).events, []);

  const comments = await sdkFor(oauth(editor, false, true));
  const publicSource = await comments.callTool({ name: 'get_comment', arguments: { projectId, id: group.threadIds[0] } });
  assert.equal(publicSource.isError, undefined);
  const { comment, discussion } = publicSource.structuredContent;
  assert.deepEqual(comment.actor, { ...events[0].actor, displayName: older.submittedBy.displayName,
    role: older.submittedBy.role, mcpClient: older.mcpClient });
  assert.deepEqual(discussion[0].actor, comment.actor);
  assert.equal(comment.origin, 'suggestion');
  const list = async options => {
    const response = await comments.callTool({ name: 'list_comments', arguments: { projectId, ...options } });
    assert.equal(response.isError, undefined);
    return response.structuredContent;
  };
  const page = await list({ author: comment.actor.id, limit: 2 });
  assert.equal(page.comments.length, 2);
  assert.ok(page.nextCursor);
  const rest = await list({ author: comment.actor.id, limit: 2, cursor: page.nextCursor });
  const anchors = [...page.comments, ...rest.comments];
  assert.deepEqual(anchors.map(item => item.id), group.threadIds);
  for (const item of anchors) {
    assert.equal(item.origin, 'suggestion');
    assert.deepEqual(item.actor, comment.actor);
    assert.equal(item.preview, rationale);
  }
  const filtered = await list({ path: alternatePath });
  assert.deepEqual(filtered.comments, [anchors[2]]);
  const all = (await list({})).comments;
  const independent = all.find(item => item.id === separate.threadId);
  assert.equal(independent.preview, rationale);
  assert.equal(independent.origin, 'suggestion');
  assert.notEqual(independent.actor.id, comment.actor.id);
  assert.doesNotMatch(JSON.stringify(anchors), /taskId|threadIds|hostConnectionNumber|submittingGrant/u);
  const publicDiscussion = JSON.stringify(publicSource.structuredContent);
  for (const value of ['assistantSuggestion', 'Registered Survey CLI', 'hostConnectionNumber', 'submittingGrant',
    older.submittedBy.id, editor.principal.accountId]) assert.ok(!publicDiscussion.includes(value));
  assert.deepEqual(savedFile(), { revision: 1, source: rawSource });
});

test('a second MCP client reads the full authorized round while threadId only filters discussion', async t => {
  const { cloud, database, owner, editor, viewer, oauth, personal, decide } = fixture(t);
  const { sdk: writer } = await suggestionClient(t, database, oauth(editor, true, true));
  const { sdk: reviewer } = await suggestionClient(t, database, personal(viewer, ['review'], 'Peer reviewer').token);
  const { sdk: other } = await suggestionClient(t, database, personal(viewer, ['source'], 'Source only').token);
  const changes = [
    { path, quote: rawQuote, replacement: fixedQuote },
    { path: alternatePath, quote: longQuote + '\r\nReference calibration.', replacement: '修订值 🌊' },
  ];
  const receipt = await writer.callTool({ name: 'suggest', arguments: {
    projectId, operationId: 'compare-two-files', expectedRevision: 1, rationale: 'Align the measurements.', changes,
  } });
  assert.equal(receipt.isError, undefined);
  const { taskId, threadIds } = receipt.structuredContent;
  for (const threadId of threadIds) {
    cloud.commitReviewAction(owner.principal, projectId, 'reply-' + threadId,
      { type: 'reply', threadId, expectedAiAccessEventId: threadId, body: 'Check this measurement.' }, owner.displayName);
  }
  const selection = { projectId, taskId, round: 1, threadId: threadIds[0] };
  const read = (sdk, expectedRevision) => sdk.callTool({ name: 'get_task', arguments: { ...selection, expectedRevision } });
  const tools = (await reviewer.listTools()).tools;
  assert.match(tools.find(tool => tool.name === 'get_task').description, /proposal\.changes/u);
  assert.equal((await other.listTools()).tools.some(tool => tool.name === 'get_task'), false);
  const denied = await read(other, 1);
  assert.equal(denied.isError, true);
  assert.ok(!JSON.stringify(denied).includes(changes[1].replacement));
  const pending = await read(reviewer, 1);
  assert.equal(pending.isError, undefined);
  assert.deepEqual(pending.structuredContent.discussion.map(entry => entry.threadId), [threadIds[0]]);
  assert.deepEqual(pending.structuredContent.proposal.changes, changes.map(({ path, quote, replacement }, index) => ({
    changeId: index + 1, threadId: threadIds[index], path, fromLine: index ? 2 : 3, toLine: 3,
    before: quote, after: replacement, status: 'pending',
  })));
  assert.deepEqual(JSON.parse(pending.content[0].text), pending.structuredContent);
  const ahead = await read(reviewer, 2);
  assert.deepEqual(ahead.structuredContent, { error: 'revision-conflict', currentRevision: 1 });
  assert.match(JSON.parse(ahead.content[0].text).message, /revision 2 is newer .* revision 1/u);
  decide(taskId, true, 'adopt-main-change');
  const stale = await read(reviewer, 1);
  assert.deepEqual(stale.structuredContent, { error: 'revision-conflict', currentRevision: 2 });
  assert.match(JSON.parse(stale.content[0].text).message, /revision 1 is older .* revision 2/u);
  const decided = (await read(reviewer, 2)).structuredContent;
  assert.deepEqual(decided.proposal.changes.map(item => item.status), ['accepted', 'declined']);
  assert.equal(decided.proposal.changes[0].before, rawQuote);
  assert.equal(decided.commentResolution, 'independent');
  const thread = await writer.callTool({ name: 'get_comment', arguments: { projectId, id: threadIds[0] } });
  assert.equal(thread.structuredContent.comment.status, 'open');
  assert.ok(!JSON.stringify(thread.structuredContent).includes(changes[1].replacement));
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: alternatePath, visible: false, revision: 2, epoch: 0 });
  for (const expected of [1, 2]) {
    const hidden = await read(reviewer, expected);
    assert.equal(hidden.structuredContent.error, 'access-denied');
    assert.ok(!JSON.stringify(hidden).includes(changes[1].replacement));
  }
});

test('a visible discussion of an empty bibliography cannot reveal an entry after the library is hidden', async t => {
  const { cloud, database, owner, editor, personal } = fixture(t, { bibliography: '' });
  const token = personal(editor, ['source', 'propose', 'review'], 'Library editor').token;
  const { sdk } = await suggestionClient(t, database, token);
  const bibtex = '@article{hidden2026, title={Hidden measurements}, author={Ada Shore}, year={2026}}';
  const submitted = await sdk.callTool({ name: 'add_reference', arguments: {
    projectId, operationId: 'first-entry-review', expectedRevision: 1, bibtex,
  } });
  assert.equal(submitted.isError, undefined);
  const { taskId } = submitted.structuredContent;
  const read = async () => (await sdk.callTool({ name: 'get_task', arguments: { projectId, taskId } })).structuredContent;
  assert.equal((await read()).proposal.changes[0].after, bibtex + '\n');
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: 'library.bib', visible: false, revision: 1, epoch: 0 });
  const hidden = await read();
  assert.equal(hidden.proposal.changesRestricted, true);
  assert.equal(hidden.proposal.changes, undefined);
  assert.ok(!JSON.stringify(hidden).includes('Hidden measurements'));
  cloud.writeProjectFileVisibility(owner.principal, projectId, { path: 'library.bib', visible: true, revision: 1, epoch: 1 });
  assert.equal((await read()).proposal.changes[0].after, bibtex + '\n');
});

test('a bibliography card keeps whole graphemes without shortening the proposed BibTeX', t => {
  const { cloud, editor, owner, personal } = fixture(t, { bibliography: '@book{example, title={Earlier work}}\n' });
  const token = personal(editor, ['source', 'propose'], 'Citation assistant').token;
  const prefix = '🌐🌐' + 'a'.repeat(237);
  const title = prefix + 'e\u0301tude';
  const input = { operationId: 'long-title', expectedRevision: 1, bibPath: 'library.bib',
    bibtex: '@article{study, title={' + title + '}, year=2026}' };
  const { receipt } = cloud.mcpPersonalTokens.authenticate(token, current => {
    const scope = cloud.mcpProjectContext(current, projectId, 'propose');
    return cloud.suggestMcpReference(scope, input, { grantId: current.grantId, kind: 'personal', name: current.name,
      displayName: editor.displayName });
  }, true);
  const { tasks } = cloud.readAiTasks(owner.principal, projectId, 0, owner.displayName, null, { verifiedCheckpoint: true });
  assert.equal(tasks[0].reference.title, prefix);
  const { proposal } = cloud.readAiTaskProposal(owner.principal, projectId, receipt.taskId);
  assert.ok(proposal.changes[0].after.includes(title));
});
