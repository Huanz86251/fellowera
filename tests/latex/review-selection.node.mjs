import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import * as Y from 'yjs';
import { accountCheckpointOwner } from '../../scripts/latex-account-sessions.mjs';
import { verifyTextAnchor } from '../../scripts/latex-cloud-reviews.mjs';
import { postAccountReview } from '../../src/latex/accountReview.js';
import { openAiTaskDraftStorage } from '../../src/latex/aiTaskDraftStorage.js';
import { compileThreadMatches, isCompileTaskAction } from '../../src/latex/compilationTaskDraft.js';
import { openReviewDraftStorage } from '../../src/latex/reviewDraftStorage.js';
import { compileDiagnosticCommentRange } from '../../src/latex/compileReportDiagnostics.js';
import { createAccountSnapshotSaver } from '../../src/latex/accountSave.js';
import { projectMaps, putProject, resolveCloudReviewAnchor, textReviewSourceId } from '../../src/latex/project.js';
import { holdCloudReviewSelection, holdSavedReviewSelection } from '../../src/latex/reviewSelection.js';

const path = 'methods.tex';
const quote = '同一段潮位 🌊\r\nReference β.';
const source = 'First observation\r\n' + quote + '\r\nBoundary\r\n' + quote + '\r\nClosing\r\n';
const rawOffset = source.lastIndexOf(quote);
const historyId = 'a4b59866-9c62-414f-9c60-41ae3e2af1a5';
const savedDigest = doc => createHash('sha256').update(Y.encodeStateAsUpdate(doc)).digest('hex');

function reviewRoom(t) {
  const author = new Y.Doc();
  const peer = new Y.Doc();
  putProject(author, { title: 'Tide observations', main: path, files: { [path]: source } });
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(author));
  const project = { id: 'review-selection-fixture', revision: 1 };
  const owner = accountCheckpointOwner(randomBytes(32).toString('base64url'), { accountId: 'first-owner' });
  const peerOwner = accountCheckpointOwner(randomBytes(32).toString('base64url'), { accountId: 'second-editor' });
  const files = projectMaps(author).files;
  const observers = new Set();
  const attempts = [];
  let status = 'synced';
  let sessionChanged = false;
  let capability = { roomEpoch: 'first-room', checkpointOwner: owner, revision: 1, historyId };
  const checkpoint = {
    getCapability: () => capability,
    hasSessionChanged: () => sessionChanged,
    canStartSave: () => status === 'synced',
    subscribe(listener) {
      observers.add(listener);
      return () => observers.delete(listener);
    },
    async send(operation, signal, onSent) {
      signal.throwIfAborted();
      onSent();
      const receipt = Promise.withResolvers();
      const bytes = Y.encodeStateAsUpdate(author);
      attempts.push({ bytes, operation, receipt });
      return receipt.promise;
    },
  };
  const connection = { checkpoint, getStatus: () => status };
  const saver = createAccountSnapshotSaver(author, project, { checkpoint });
  const room = { project, connection, saver };
  const normalized = source.replace(/\r\n/gu, '\n');
  const selection = { path, source: normalized, from: normalized.lastIndexOf(quote.replace('\r\n', '\n')),
    to: normalized.lastIndexOf(quote.replace('\r\n', '\n')) + quote.length - 1 };
  t.after(() => { saver.close(); author.destroy(); peer.destroy(); });
  return {
    author, files, peerOwner, saver, attempts, room, owner, selection,
    get proofContext() { return [project.id, author, connection, owner, capability, saver]; },
    changePeer(change) {
      const before = Y.encodeStateVector(peer);
      peer.transact(() => change(projectMaps(peer).files));
      Y.applyUpdate(author, Y.encodeStateAsUpdate(peer, before));
    },
    acknowledge(index) {
      const { operation, receipt, bytes } = attempts[index];
      const revision = operation.expectedRevision + 1;
      receipt.resolve({ type: 'checkpoint-result', version: 1, roomEpoch: operation.roomEpoch,
        operationId: operation.id, clientGeneration: operation.generation, generation: index + 1, status: 200,
        receipt: { projectId: project.id, status: 'committed', snapshotRevision: revision, headRevision: revision,
          digest: createHash('sha256').update(bytes).digest('hex') } });
    },
    admission({ newStatus, changed = false, next }) {
      status = newStatus;
      sessionChanged = changed;
      capability = next;
      for (const listener of observers) listener();
    },
  };
}

test('a peer insertion relocates the original quote, then an explicit checkpoint confirms one scoped review body', async (t) => {
  const state = reviewRoom(t);
  const selected = holdCloudReviewSelection(state.selection, state.files, state.room);
  t.after(selected.close);
  assert.equal(selected.getAnchor().from, rawOffset);
  assert.equal(selected.getAnchor().quote, quote);
  assert.equal(selected.confirmed(...state.proofContext), null);
  state.changePeer(files => files.get(path).insert(rawOffset, quote + '\r\n'));
  assert.equal(selected.getAnchor().from, rawOffset + quote.length + 2);
  assert.equal(selected.confirmed(...state.proofContext), null);
  assert.equal(state.attempts.length, 0);
  const save = state.saver.save();
  assert.equal(selected.confirmed(...state.proofContext), null);
  assert.equal(state.attempts.length, 1);
  state.acknowledge(0);
  await save;
  assert.equal(state.saver.getConfirmedSavedDigest(), savedDigest(state.author));
  const target = selected.confirmed(...state.proofContext);
  assert.equal(target.revision, 2);
  assert.equal(target.anchor.from, rawOffset + quote.length + 2);
  assert.equal(target.anchor.quote, quote);
  assert.equal(target.anchor.to - target.anchor.from, quote.length);
  let posts = 0;
  const body = 'Preserve this review text until publication.';
  const published = await postAccountReview(state.room.project.id, 'explicit-thread-operation', { type: 'thread', ...target, body }, {
    checkpointOwner: state.owner,
    request: async (url, request) => {
      posts++;
      assert.equal(url, '/api/latex/projects/review-selection-fixture/review');
      assert.equal(request.headers['X-Strata-Checkpoint-Owner'], state.owner);
      const action = JSON.parse(request.body);
      assert.deepEqual(Object.keys(action.anchor).sort(), ['from', 'path', 'quote', 'sourceId', 'to']);
      const saved = new Y.Doc();
      try {
        Y.applyUpdate(saved, state.attempts[0].bytes);
        const file = projectMaps(saved).files.get(path);
        assert.equal(file.toString(), source.slice(0, rawOffset) + quote + '\r\n' + source.slice(rawOffset));
        return Response.json({ type: 'thread', id: 1, threadId: 1, revision: 2,
          anchor: verifyTextAnchor(file, action.anchor), body,
          actor: { id: 'k'.repeat(43), role: 'owner', kind: 'human', displayName: 'Survey owner' },
          committedAt: '2026-12-05T09:00:00.000Z' }, { status: 201 });
      } finally { saved.destroy(); }
    },
  });
  assert.equal(published.body, body);
  assert.equal(posts, 1);
  assert.equal(state.attempts.length, 1);
});

test('a newer edit prevents an old save from unlocking, and identical replacement retires the old selection', async (t) => {
  const state = reviewRoom(t);
  const selected = holdCloudReviewSelection(state.selection, state.files, state.room);
  t.after(selected.close);
  const before = state.saver.save();
  state.changePeer(files => files.get(path).insert(0, '% Peer preamble\r\n'));
  state.acknowledge(0);
  await before;
  assert.equal(state.saver.getState().status, 'changed');
  assert.equal(selected.confirmed(...state.proofContext), null);
  assert.equal(state.attempts.length, 1);
  const exact = state.saver.save();
  state.acknowledge(1);
  await exact;
  assert.equal(selected.confirmed(...state.proofContext).revision, 3);
  const start = selected.getAnchor().from;
  const offset = start + quote.indexOf('Reference') + 2;
  const after = state.files.get(path).toString();
  state.changePeer(files => {
    const text = files.get(path);
    text.delete(offset, 3);
    text.insert(offset, after.slice(offset, offset + 3));
  });
  assert.equal(state.files.get(path).toString(), after);
  assert.equal(selected.getAnchor(), null);
  const sameText = state.saver.save();
  state.acknowledge(2);
  await sameText;
  assert.equal(selected.confirmed(...state.proofContext), null);
});

test('the original selection reacquires proof only with a matching joined room and surviving Y.Text', async (t) => {
  const state = reviewRoom(t);
  const held = holdCloudReviewSelection(state.selection, state.files, state.room);
  t.after(held.close);
  const save = state.saver.save();
  state.acknowledge(0);
  await save;
  assert.equal(held.confirmed(...state.proofContext).revision, 2);

  const oldReviewRead = state.proofContext;
  const digest = savedDigest(state.author);
  const original = { roomEpoch: 'new-transport', checkpointOwner: state.owner, historyId, revision: 2,
    confirmedHead: { revision: 2, digest } };
  state.admission({ newStatus: 'offline', next: undefined });
  assert.equal(held.confirmed(...state.proofContext), null);
  state.admission({ newStatus: 'synced', next: original });
  await new Promise(resolve => {
    const stop = state.saver.subscribe(() => {
      if (state.saver.getConfirmedSavedDigest() !== digest) return;
      stop();
      resolve();
    });
  });
  assert.equal(held.confirmed(...state.proofContext).revision, 2);
  assert.equal(held.confirmed(...oldReviewRead), null);
  const differentHistory = { ...original, historyId: 'b4b59866-9c62-414f-9c60-41ae3e2af1a5' };
  state.admission({ newStatus: 'synced', next: differentHistory });
  assert.equal(held.confirmed(...state.proofContext), null);
  state.admission({ newStatus: 'synced', changed: true, next: { ...original, checkpointOwner: state.peerOwner } });
  assert.equal(held.confirmed(...state.proofContext), null);

  state.changePeer(files => {
    const text = files.get(path);
    const copy = new Y.Text(text.toString());
    copy.setAttribute('strata-review-source', held.getAnchor().sourceId);
    files.set(path, copy);
  });
  assert.equal(held.getAnchor(), null);
});

function savedReview(t, files, revision = 7) {
  const original = new Y.Doc();
  const doc = new Y.Doc();
  putProject(original, { title: 'Saved tide observations', main: path, files });
  const bytes = Y.encodeStateAsUpdate(original);
  original.destroy();
  Y.applyUpdate(doc, bytes);
  t.after(() => { if (!doc.isDestroyed) doc.destroy(); });
  return { bytes, context: { doc, projectId: 'saved-review-fixture', checkpointOwner: 's'.repeat(43), revision } };
}

test('saved review uses raw offsets for the exact duplicated quote and signed revision', (t) => {
  const passage = '第二处潮位 🌊\r\nReference β.\rCited method';
  const main = 'Cover\n' + passage + '\r\nFirst end\rHeading\n' + passage + '\n';
  const { bytes, context } = savedReview(t, { [path]: main, 'appendix.tex': 'Same words\r\n' + passage + '\n' });
  const display = main.replace(/\r\n?/gu, '\n');
  const visible = passage.replace(/\r\n?/gu, '\n');
  const start = display.lastIndexOf(visible);
  const from = main.lastIndexOf(passage);
  const selection = { path, source: display, from: start, to: start + visible.length };
  const held = holdSavedReviewSelection(selection, context);
  assert.ok(held);
  t.after(held.close);
  const sourceId = textReviewSourceId(context.doc.getMap('files').get(path));
  const expected = { path, from, to: from + passage.length, quote: passage, sourceId };
  assert.ok(from > main.indexOf(passage));
  assert.deepEqual(held.confirmed({ ...context }), { revision: 7, anchor: expected });
  for (const current of [null, { ...context, projectId: 'different-project' },
    { ...context, checkpointOwner: 't'.repeat(43) }, { ...context, revision: 6 }, { ...context, revision: 8 }]) {
    assert.equal(held.confirmed(current), null);
  }

  const readback = new Y.Doc();
  try {
    Y.applyUpdate(readback, bytes);
    assert.equal(held.confirmed({ ...context, doc: readback }), null);
    const files = readback.getMap('files');
    const serverAnchor = verifyTextAnchor(files.get(path), held.confirmed(context).anchor);
    assert.deepEqual(resolveCloudReviewAnchor(readback, serverAnchor), { source: main, from, to: from + passage.length });
    const otherSource = files.get('appendix.tex').toString();
    const otherDisplay = otherSource.replace(/\r\n?/gu, '\n');
    const otherFrom = otherDisplay.indexOf(visible);
    const otherRawFrom = otherSource.indexOf(passage);
    assert.throws(() => verifyTextAnchor(files.get('appendix.tex'), { ...expected,
      path: 'appendix.tex', from: otherRawFrom, to: otherRawFrom + passage.length,
    }), { code: 'review-anchor-mismatch' });
    const other = holdSavedReviewSelection({ path: 'appendix.tex', source: otherDisplay, from: otherFrom, to: otherFrom + visible.length }, context);
    assert.ok(other);
    t.after(other.close);
    assert.equal(other.confirmed(context).anchor.from, otherRawFrom);
    assert.equal(other.confirmed(context).anchor.quote, passage);
    assert.notEqual(other.confirmed(context).anchor.sourceId, sourceId);

    files.get(path).insert(from, '% Later neighboring edit\n');
    assert.deepEqual(held.confirmed(context), { revision: 7, anchor: expected });
    const next = { ...context, doc: readback, revision: 8 };
    assert.equal(held.confirmed(next), null);
    const nextDisplay = files.get(path).toString().replace(/\r\n?/gu, '\n');
    const nextFrom = nextDisplay.lastIndexOf(visible);
    const reselected = holdSavedReviewSelection({ path, source: nextDisplay, from: nextFrom, to: nextFrom + visible.length }, next);
    assert.ok(reselected);
    t.after(reselected.close);
    assert.deepEqual(reselected.confirmed(next), { revision: 8, anchor: { ...expected,
      from: expected.from + '% Later neighboring edit\n'.length, to: expected.to + '% Later neighboring edit\n'.length,
    } });
  } finally { readback.destroy(); }
});

test('saved review requires valid UTF-16 offsets and applies the raw quote length limit', (t) => {
  const raw = 'x'.repeat(2_047) + '\r\n' + '🌊';
  const { context } = savedReview(t, { [path]: raw });
  const display = raw.replace('\r\n', '\n');
  const select = (from, to, source = display) => ({ path, source, from, to });
  for (const invalid of [
    select(-1, 1), select(0.5, 1.5), select(1, 1), select(1, NaN), select(0, display.length + 1),
    select(2_048, 2_049), select(2_049, 2_050), select(0, 2_048), select(0, 2, 'x'.repeat(display.length)),
    { ...select(0, 1), path: 'missing.tex' },
  ]) assert.equal(holdSavedReviewSelection(invalid, context), null);
  for (const invalid of [null, { ...context, revision: 0 }, { ...context, revision: '7' }, { ...context, checkpointOwner: 'other' }]) {
    assert.equal(holdSavedReviewSelection(select(0, 1), invalid), null);
  }
  const bounded = holdSavedReviewSelection(select(1, 2_048), context);
  const supplementary = holdSavedReviewSelection(select(2_049, 2_051, raw), context);
  assert.ok(bounded && supplementary);
  t.after(() => { bounded.close(); supplementary.close(); });
  assert.equal(bounded.confirmed(context).anchor.quote, 'x'.repeat(2_046) + '\r\n');
  assert.equal(bounded.confirmed(context).anchor.to - bounded.confirmed(context).anchor.from, 2_048);
  assert.equal(supplementary.confirmed(context).anchor.quote, '🌊');
  assert.equal(supplementary.confirmed(context).anchor.to - supplementary.confirmed(context).anchor.from, 2);
});

test('a saved selection never rebases when its snapshot changes, closes, or has a pending update', (t) => {
  const files = { [path]: 'Heading\r\nMeasured depth\n', 'appendix.tex': 'Unchanged companion.' };
  const selection = { path, source: files[path], from: 9, to: 23 };
  const corrupt = savedReview(t, files);
  const held = holdSavedReviewSelection(selection, corrupt.context);
  assert.equal(held.confirmed(corrupt.context).anchor.quote, 'Measured depth');
  const text = corrupt.context.doc.getMap('files').get(path);
  corrupt.context.doc.transact(() => {
    text.delete(9, 1);
    text.insert(9, 'M');
  });
  assert.equal(text.toString(), files[path]);
  assert.equal(held.confirmed(corrupt.context), null);
  held.close();

  const closed = savedReview(t, files);
  const other = holdSavedReviewSelection(selection, closed.context);
  closed.context.doc.getMap('files').get('appendix.tex').insert(0, '% An unexpected mutation\n');
  assert.equal(other.confirmed(closed.context), null);
  const disposed = holdSavedReviewSelection(selection, closed.context);
  disposed.close();
  disposed.close();
  assert.equal(disposed.confirmed(closed.context), null);
  const destroyed = holdSavedReviewSelection(selection, closed.context);
  closed.context.doc.destroy();
  assert.equal(destroyed.confirmed(closed.context), null);

  const incomplete = savedReview(t, files);
  const waiting = holdSavedReviewSelection(selection, incomplete.context);
  t.after(waiting.close);
  const foreign = new Y.Doc();
  try {
    putProject(foreign, { title: 'Unbased snapshot split', main: path, files });
    const before = Y.encodeStateVector(foreign);
    foreign.getMap('files').get(path).insert(9, 'unsent ');
    Y.applyUpdate(incomplete.context.doc, Y.encodeStateAsUpdate(foreign, before));
    assert.ok(incomplete.context.doc.store.pendingStructs);
    assert.equal(waiting.confirmed(incomplete.context), null);
    assert.equal(holdSavedReviewSelection(selection, incomplete.context), null);
  } finally { foreign.destroy(); }
});

test('a diagnostic comment uses the exact compiled line of the confirmed saved version without issuing a checkpoint', async (t) => {
  const state = reviewRoom(t);
  const initial = state.saver.save();
  state.acknowledge(0);
  await initial;
  const proof = { capability: state.proofContext[4], revision: 2, savedDigest: state.saver.getConfirmedSavedDigest() };
  const issue = { severity: 'error', message: 'Missing $ inserted.', path, line: 5 };
  const range = compileDiagnosticCommentRange(issue, { files: { [path]: source } });
  const held = holdCloudReviewSelection(range, state.files, state.room, proof);
  t.after(held.close);
  assert.equal(held.fromCompilation, true);
  assert.equal(held.getAnchor().from, rawOffset);
  assert.equal(held.getAnchor().quote, quote.split('\r\n')[0]);
  assert.equal(held.confirmed(...state.proofContext).revision, 2);
  assert.equal(state.attempts.length, 1);

  state.changePeer(files => files.get(path).insert(0, '% Peer unsaved\r\n'));
  assert.equal(held.confirmed(...state.proofContext), null);
  assert.equal(state.attempts.length, 1);
  const newer = state.saver.save();
  state.acknowledge(1);
  await newer;
  assert.equal(state.saver.getState().revision, 3);
  assert.equal(held.confirmed(...state.proofContext), null);
  assert.equal(state.attempts.length, 2);
});

test('a diagnostic comment does not reuse another capability or a replaced source with identical visible text', async (t) => {
  const state = reviewRoom(t);
  const initial = state.saver.save();
  state.acknowledge(0);
  await initial;
  const proof = { capability: state.proofContext[4], revision: 2, savedDigest: state.saver.getConfirmedSavedDigest() };
  const issue = { severity: 'error', message: 'Undefined control sequence.', path, line: 5 };
  const range = compileDiagnosticCommentRange(issue, { files: { [path]: source } });
  assert.equal(holdCloudReviewSelection(range, state.files, state.room, { ...proof, capability: { ...proof.capability } }), null);
  const held = holdCloudReviewSelection(range, state.files, state.room, proof);
  t.after(held.close);
  assert.ok(held.confirmed(...state.proofContext));
  state.changePeer(files => files.set(path, new Y.Text(source)));
  assert.equal(held.getAnchor(), null);
  assert.equal(held.confirmed(...state.proofContext), null);
  assert.equal(state.attempts.length, 1);
});

test('only a real authored compiler error can offer an exact comment range', () => {
  const source = 'Duplicate \\badCommand 🌊\r\n\r\nDuplicate \\badCommand 🌊\n';
  const files = { [path]: source, 'other.ind': source, '../methods.tex': source };
  const offset = source.lastIndexOf('\\badCommand');
  const issue = { severity: 'error', message: 'Undefined control sequence.', path, line: 3,
    commandLocation: { command: '\\badCommand', offset } };
  const comment = value => compileDiagnosticCommentRange({ ...issue, ...value }, { files });
  assert.deepEqual(comment(), { path, source, from: offset, to: offset + 11 });
  assert.equal(comment({ commandLocation: { ...issue.commandLocation, offset: source.indexOf('\\badCommand') } }), null);
  assert.equal(comment({ line: 2, commandLocation: undefined }), null);
  assert.equal(comment({ severity: 'warning' }), null);
  assert.equal(comment({ runtime: true }), null);
  assert.equal(comment({ index: { line: 3 } }), null);
  assert.equal(comment({ path: 'other.ind' }), null);
  assert.equal(comment({ path: '../methods.tex' }), null);
  assert.equal(comment({ path: '', line: undefined }), null);
  assert.equal(compileDiagnosticCommentRange({ ...issue, commandLocation: undefined, line: 1 },
    { files: { [path]: 'z'.repeat(2_049) } }), null);
});

test('a compile task starts with the confirmed firsthand thread and exact saved source identity', async (t) => {
  const state = reviewRoom(t);
  const saved = state.saver.save();
  state.acknowledge(0);
  await saved;
  const held = holdCloudReviewSelection(state.selection, state.files, state.room);
  t.after(held.close);
  const proof = held.confirmed(...state.proofContext);
  const anchor = verifyTextAnchor(state.files.get(path), proof.anchor);
  const marker = { threadId: 43, revision: 2, historyId };
  const thread = { id: 43, revision: 2, anchor, actor: { role: 'editor' } };
  assert.equal(compileThreadMatches(marker, thread, historyId, 2, state.author), true);
  assert.equal(compileThreadMatches(marker, thread, historyId, 3, state.author), false);
  assert.equal(compileThreadMatches(marker, thread, 'c7aa240e-58e1-4d53-8f00-721a6f3a8121', 2, state.author), false);
  assert.equal(compileThreadMatches(marker, { ...thread, id: 44 }, historyId, 2, state.author), false);
  assert.equal(compileThreadMatches(marker, { ...thread, actor: { role: 'commenter' } }, historyId, 2, state.author), false);
  assert.equal(compileThreadMatches(marker, { ...thread, state: { type: 'resolve' } }, historyId, 2, state.author), false);
  state.changePeer(files => files.get(path).insert(0, '% Nearby change.\r\n'));
  assert.equal(compileThreadMatches(marker, thread, historyId, 2, state.author), false);
  state.changePeer(files => files.set(path, new Y.Text(source)));
  assert.equal(compileThreadMatches(marker, thread, historyId, 2, state.author), false);
});

test('a compile-linked task draft recovers text and exact selection without leaking the selection to an older client', async (t) => {
  const values = new Map();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index],
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  } });
  t.after(() => prior ? Object.defineProperty(globalThis, 'sessionStorage', prior) : delete globalThis.sessionStorage);
  const marker = { threadId: 43, revision: 2, historyId };
  const instructions = 'Prepare a narrow fix for this exact compiler error.';
  const owner = 't'.repeat(43);
  const project = 'compile-task-storage';
  const slot = await openAiTaskDraftStorage(project, owner);
  const draft = { threadIds: [marker.threadId], instructions, sourceRange: null, compileThread: marker, pending: null };
  assert.equal(slot.save(draft), true);
  const key = [...values.keys()][0];
  const stored = JSON.parse(values.get(key));
  assert.deepEqual(stored, { threadIds: [], instructions, sourceRange: null, pending: null, compileThread: marker });
  const recovered = (await openAiTaskDraftStorage(project, owner)).record;
  assert.deepEqual(recovered, { ...draft, evidenceOperations: [] });
  assert.equal((await openAiTaskDraftStorage(project, 'v'.repeat(43))).record, null);

  const action = { type: 'create', threadIds: [43], revision: 2, instructions };
  const pending = { id: 'a'.repeat(48), action };
  assert.equal(isCompileTaskAction(marker, action), true);
  assert.equal(isCompileTaskAction(marker, { ...action, useLatestIfUnchanged: true }), false);
  assert.equal(slot.save({ ...draft, pending }), true);
  assert.deepEqual((await openAiTaskDraftStorage(project, owner)).record.pending, pending);
  assert.deepEqual(JSON.parse(values.get(key)).pending, pending);
  for (const mode of ['comments', 'propose', 'edit']) {
    const chosen = { ...pending, action: { ...action, mode } };
    assert.equal(isCompileTaskAction(marker, chosen.action), true);
    assert.equal(slot.save({ ...draft, mode, pending: chosen }), true);
    const recovered = (await openAiTaskDraftStorage(project, owner)).record;
    assert.equal(recovered.mode, mode);
    assert.deepEqual(recovered.pending, chosen);
    assert.deepEqual(recovered.compileThread, marker);
  }
  assert.equal(isCompileTaskAction(marker, { ...action, mode: 'other' }), false);
  assert.equal(slot.save({ ...draft, pending }), true);
  assert.equal(slot.save({ ...draft, threadIds: [43, 44] }), false);
  assert.equal(slot.save({ ...draft, pending: { ...pending, action: { ...action, revision: 3 } } }), false);
  assert.deepEqual((await openAiTaskDraftStorage(project, owner)).record.pending, pending);

  assert.equal(slot.save({ threadIds: [], instructions, sourceRange: null, pending: null }), true);
  assert.deepEqual((await openAiTaskDraftStorage(project, owner)).record,
    { threadIds: [], instructions, sourceRange: null, pending: null, evidenceOperations: [] });
});

test('an unconfirmed diagnostic comment restores the original body and submission key with local provenance only', async () => {
  const owner = 's'.repeat(43);
  const project = 'compile-review-storage';
  const slot = await openReviewDraftStorage(project, owner);
  const action = { type: 'thread', revision: 2, body: 'Check the exact error.', anchor: {
    path, from: 4, to: 8, quote: 'test', sourceId: '101:12',
  } };
  const pending = { id: 'c'.repeat(48), action, draftKey: 'new', compileHistoryId: historyId };
  slot.save({ entries: [['new', action.body]], replyTo: null, pending });
  const restored = (await openReviewDraftStorage(project, owner)).record;
  assert.deepEqual(restored.pending, pending);
  assert.equal(restored.pending.action.compileHistoryId, undefined);
  assert.equal((await openReviewDraftStorage(project, 'z'.repeat(43))).record, null);
});
