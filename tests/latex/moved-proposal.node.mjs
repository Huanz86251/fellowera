import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as Y from 'yjs';
import { openLatexAccountSessions } from '../../scripts/latex-account-sessions.mjs';
import { openLatexCloudStore } from '../../scripts/latex-cloud-store.mjs';
import { addFiles, projectMaps, putProject, snapshot } from '../../src/latex/project.js';
import { applyProjectTreePlan, planProjectTreeOperation } from '../../src/latex/projectTreeOperations.js';

const projectId = 'field-survey';
const original = 'notes.tex';
const moved = 'chapters/notes.tex';
const source = 'We measured three samples.\r\n';
const revised = 'We measured five samples.\r\n';
const prefix = '% Draft only\r\n';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'moved-proposal-'));
  const database = join(directory, 'accounts.sqlite');
  const sessions = openLatexAccountSessions(database, Date.now);
  const store = openLatexCloudStore(database, { mcpPersonalResource: 'https://fixture.invalid/mcp' });
  const doc = new Y.Doc();
  t.after(() => { doc.destroy(); store.close(); sessions.close(); rmSync(directory, { recursive: true, force: true }); });
  function member(subject) {
    const { token, state } = sessions.createLogin('en');
    assert.ok(sessions.claimLogin(token, state));
    const identity = { issuer: 'https://identity.invalid', subject, displayName: subject };
    return sessions.principal(sessions.completeLogin(token, identity, { state }));
  }
  const owner = member('River');
  const viewer = member('Reader');
  putProject(doc, { title: 'Survey', main: 'root.tex', files: { 'root.tex': 'Root', [original]: source } });
  store.provisionProject({ projectId, ownerId: owner.accountId, title: 'Survey',
    members: [{ accountId: viewer.accountId, role: 'viewer' }], payload: Y.encodeStateAsUpdate(doc) });
  const { token } = store.mcpPersonalTokens.create(owner, { name: 'Research fixture', projectIds: [projectId],
    permissions: ['source', 'propose'], days: 7 });
  const { taskId, threadId } = store.mcpPersonalTokens.authenticate(token, grant => {
    store.mcpProjectContext(grant, projectId, 'source');
    const context = store.mcpProjectContext(grant, projectId, 'propose');
    const actor = { kind: 'personal', grantId: grant.grantId, name: grant.name, displayName: 'River' };
    return store.suggestMcpProjectReview(context, { operationId: 'suggest', expectedRevision: 1, path: original,
      quote: 'three samples', replacement: 'five samples', rationale: 'Update count.' }, actor).receipt;
  }, true);

  const roomEpoch = 'fixture-room';
  const room = epoch => epoch === roomEpoch && { doc, publish({ update }) { Y.applyUpdate(doc, update); } };
  const head = () => store.readHead(owner, { projectId });
  const read = () => store.readAiTaskProposal(owner, projectId, taskId);
  const locations = () => store.readReviewedThreadLocations(viewer, projectId, { threadId, expectedRevision: head().revision });
  const save = () => store.commitSnapshot(owner, { projectId, operationId: 'save-tree', expectedRevision: head().revision,
    payload: Y.encodeStateAsUpdate(doc), format: 'yjs-v1', requireHeadCoverage: true });
  const accept = () => store.decideAiTaskProposal(owner, projectId, taskId, 'accept',
    { acceptedChangeIds: [1], expectedRevision: head().revision, roomEpoch }, 'River', room).publish();
  const undo = () => store.reverseAiTaskProposal(owner, projectId, taskId, 'undo',
    { type: 'revert', decisionOperationId: 'accept', round: 1, expectedRevision: head().revision, roomEpoch }, 'River', room).publish();
  function savedFiles() {
    const copy = new Y.Doc();
    try {
      Y.applyUpdate(copy, head().snapshot.payload);
      return snapshot(copy).files;
    } finally { copy.destroy(); }
  }
  return { doc, head, read, save, accept, undo, savedFiles, locations };
}

function moveAndReuse(doc) {
  const before = snapshot(doc);
  applyProjectTreePlan(doc, before, planProjectTreeOperation(before, {
    kind: 'rename', entry: { kind: 'file', path: original }, destination: moved,
  }));
  addFiles(doc, { [original]: before.files[original] });
}

for (const saved of [false, true]) {
  test('accept and undo follow a ' + (saved ? 'saved' : 'live-only') + ' move past an identical replacement', t => {
    const { doc, save, accept, undo, read, savedFiles, locations } = fixture(t);
    moveAndReuse(doc);
    if (saved) save();
    projectMaps(doc).files.get(moved).insert(0, prefix);
    function check(expected) {
      assert.deepEqual(snapshot(doc).files, { 'root.tex': 'Root', [moved]: prefix + expected, [original]: source });
      assert.deepEqual(savedFiles(), saved ? { 'root.tex': 'Root', [moved]: expected, [original]: source }
        : { 'root.tex': 'Root', [original]: expected });
    }
    accept();
    check(revised);
    assert.equal(read().mayRevert, true);
    assert.equal(read().proposal.changes[0].path, original);
    assert.deepEqual(locations().replacements.map(item => item.path), [saved ? moved : original]);
    undo();
    check(source);
    assert.deepEqual(locations().replacements, []);
    assert.deepEqual(read().reversal.reversedChangeIds, [1]);
  });
}

test('a viewer can locate an accepted passage after a later move without rewriting the proposal history', t => {
  const { doc, accept, save, read, locations } = fixture(t);
  accept();
  moveAndReuse(doc);
  projectMaps(doc).files.get(moved).insert(0, 'Earlier paragraph.\r\n');
  save();
  const result = locations();
  assert.equal(result.acceptedRevision, 2);
  assert.equal(result.revision, 3);
  assert.equal(result.replacements.length, 1);
  const [anchor] = result.replacements;
  assert.equal(anchor.path, moved);
  assert.equal(anchor.quote, 'five samples');
  assert.equal(snapshot(doc).files[moved].slice(anchor.from, anchor.to), anchor.quote);
  assert.equal(read().proposal.changes[0].path, original);
});

test('an identical recreation cannot inherit a pending proposal in either projection', t => {
  const { doc, head, read, accept, save } = fixture(t);
  moveAndReuse(doc);
  projectMaps(doc).files.delete(moved);
  addFiles(doc, { [moved]: source });
  for (const revision of [1, 2]) {
    if (revision === 2) save();
    const before = head();
    assert.throws(accept, { code: 'proposal-apply-conflict', currentRevision: revision, conflictingChangeIds: [1] });
    assert.deepEqual(head(), before);
    assert.deepEqual(snapshot(doc).files, { 'root.tex': 'Root', [original]: source, [moved]: source });
    assert.equal(read().decision, undefined);
  }
});

test('undo cannot target either copy after the accepted text was replaced in the room', t => {
  const { doc, head, read, accept, undo } = fixture(t);
  accept();
  const before = head();
  moveAndReuse(doc);
  projectMaps(doc).files.delete(moved);
  addFiles(doc, { [moved]: revised });
  assert.throws(undo, { code: 'proposal-apply-conflict', currentRevision: 2, conflictingChangeIds: [1] });
  assert.deepEqual(head(), before);
  assert.deepEqual(snapshot(doc).files, { 'root.tex': 'Root', [original]: revised, [moved]: revised });
  assert.equal(read().reversal, undefined);
});
