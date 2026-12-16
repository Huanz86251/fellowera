import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import * as Y from 'yjs';
import { createAccountSnapshotSaver } from '../../src/latex/accountSave.js';
import { projectMaps, putProject } from '../../src/latex/project.js';
import { startCloudEntryPreview } from '../../src/latex/useCloudEntryPreview.js';

const main = 'main.tex';
const manuscript = ['\\begin{document}', 'Gauge 🌊 saved at noon.', '\\end{document}', ''].join('\r\n');

function workspace(t, options = {}) {
  const doc = new Y.Doc();
  putProject(doc, { title: 'Water level', main, files: {
    [main]: manuscript, 'references.bib': '@book{gauge, title={Field gauge}}\n', ...options.files,
  } });
  const digest = createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest('hex');
  const project = { id: 'water-level', role: 'editor', format: 'yjs-v1', revision: 5, ...options.project };
  let proof = { checkpointOwner: 'a'.repeat(43), historyId: '95a54a86-777d-41a6-bb15-1cc9ece1fc93', revision: 5,
    confirmedHead: { revision: 5, digest: options.badDigest ? '0'.repeat(64) : digest } };
  let status = 'synced';
  let sessionChanged = false;
  let historyIssue;
  if (options.noProof) proof = null;
  const checkpoint = { getCapability: () => proof, getHistoryIssue: () => historyIssue, hasSessionChanged: () => sessionChanged,
    subscribe: () => () => {}, subscribeSavedHead: () => () => {} };
  const saver = createAccountSnapshotSaver(doc, project, { checkpoint,
    request: () => assert.fail('Opening a preview should never send a snapshot write') });
  const room = { project, connection: { checkpoint, getStatus: () => status }, saver };
  const calls = [];
  const attempted = new WeakSet();
  let activeRoom = room;
  t.after(() => { saver.close(); doc.destroy(); });
  return { doc, room, calls, attempted, setStatus: value => { status = value; },
    changeIdentity: () => { sessionChanged = true; }, loseHistory: () => { historyIssue = 'history-changed'; },
    replaceProof: () => { proof = { ...proof }; }, leave: () => { activeRoom = null; },
    ready() {
      return new Promise(resolve => {
        if (saver.getState().status === 'saved') { resolve(); return; }
        const off = saver.subscribe(() => { if (saver.getState().status === 'saved') { off(); resolve(); } });
      });
    },
    start() {
      return startCloudEntryPreview({ room, doc, attempted, isCurrentRoom: () => activeRoom === room,
        runVerified: (source, isCurrent, runOptions) => { calls.push({ source, isCurrent, runOptions }); } });
    },
  };
}

test('waits for the real saver to verify the opened bytes and offers the same saved source once', { timeout: 2_000 }, async t => {
  const space = workspace(t);
  assert.equal(space.room.saver.getState().status, 'changed');
  assert.equal(space.start(), false);
  await space.ready();
  assert.equal(space.start(), true);
  assert.equal(space.start(), false);
  assert.equal(space.calls.length, 1);
  const [call] = space.calls;
  assert.equal(call.source.files[main], manuscript);
  assert.deepEqual(call.runOptions, { idleOnly: true });
  assert.equal(call.isCurrent(), true);
  projectMaps(space.doc).files.get(main).insert(0, 'Different local draft\r\n');
  assert.equal(space.room.saver.getState().status, 'changed');
  assert.equal(call.isCurrent(), false);
  assert.equal(space.start(), false);
});

test('requires the current account room, editor role and exact confirmed revision', { timeout: 2_000 }, async t => {
  const viewer = workspace(t, { project: { role: 'viewer' } });
  const sharedLink = workspace(t, { project: { sharedAccess: true } });
  const noHistory = workspace(t);
  const wrongBytes = workspace(t, { badDigest: true });
  const oldRoom = workspace(t);
  const current = workspace(t);
  const missingProof = workspace(t, { noProof: true });
  await Promise.all([viewer, sharedLink, noHistory, oldRoom, current].map(space => space.ready()));
  noHistory.loseHistory();
  oldRoom.leave();
  for (const space of [viewer, sharedLink, noHistory, wrongBytes, oldRoom, missingProof]) {
    assert.equal(space.start(), false);
    assert.deepEqual(space.calls, []);
  }
  current.setStatus('offline');
  assert.equal(current.start(), false);
  current.setStatus('synced');
  assert.equal(current.start(), true);
  current.replaceProof();
  assert.equal(current.calls[0].isCurrent(), false);
  const replacedIdentity = workspace(t);
  await replacedIdentity.ready();
  assert.equal(replacedIdentity.start(), true);
  replacedIdentity.changeIdentity();
  assert.equal(replacedIdentity.calls[0].isCurrent(), false);
});

test('a default cloud open waits for an explicit compile when the saved draft has private attachments', { timeout: 2_000 }, async t => {
  const privateRoom = workspace(t, { files: {
    'photo.png': { kind: 'private-asset-v1', assetId: 'field-photo', bytes: 20_527_304, sha256: 'c'.repeat(64) },
  } });
  const inline = workspace(t, { files: { 'photo.png': new Uint8Array([1, 2, 3]) } });
  await Promise.all([privateRoom.ready(), inline.ready()]);
  assert.equal(privateRoom.start(), false);
  assert.deepEqual(privateRoom.calls, []);
  assert.equal(privateRoom.attempted.has(privateRoom.room), false);
  assert.equal(inline.start(), true);
});
