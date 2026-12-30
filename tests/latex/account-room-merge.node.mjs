import assert from 'node:assert/strict';
import test from 'node:test';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { createRoomMergeReview, roomBeforeMerge, roomMergeSummary } from '../../src/latex/accountRoomMerge.js';
import { projectMaps, putProject, snapshot } from '../../src/latex/project.js';
import { captureRoomDeparture, restoreRoomDeparture, roomDepartureRecord, roomDepartureSnapshot } from '../../src/latex/roomDeparture.js';
import { captureRoomDraft, saveRoomDraft } from '../../src/latex/useRecoveryJournal.js';

const path = 'main.tex';
const baseline = 'A\r\nShared sentence.\r\nB\r\nC\r\n';
function copies(t) {
  const local = new Y.Doc();
  const room = new Y.Doc();
  putProject(local, { main: path, files: { [path]: baseline } });
  const departure = Y.encodeStateAsUpdate(local);
  Y.applyUpdate(room, departure);
  t.after(() => { local.destroy(); room.destroy(); });
  return { local, room, departure, draft: projectMaps(local).files.get(path), peer: projectMaps(room).files.get(path) };
}

function frame(write) {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  write(encoder);
  return encoding.toUint8Array(encoder).buffer;
}

function exchange({ local, room, review }) {
  review.begin();
  review.frame(frame(encoder => sync.writeSyncStep1(encoder, room)));
  const vector = Y.encodeStateVector(local);
  review.frame(frame(encoder => sync.writeSyncStep2(encoder, room, vector)));
  Y.applyUpdate(local, Y.encodeStateAsUpdate(room, vector));
}

test('a failed recovery keeps only differing local text including edits made during admission', async t => {
  const { local, room, draft, peer } = copies(t);
  const review = createRoomMergeReview(local);
  projectMaps(local).files.set('constant.tex', new Y.Text('unchanged'));
  projectMaps(local).files.set('private.png', new Uint8Array([9, 10]));
  review.leave();
  review.begin();
  review.frame(frame(encoder => sync.writeSyncStep1(encoder, room)));
  const vector = Y.encodeStateVector(local);
  draft.insert(3, 'New field note 🌿 ');
  review.editing();
  const expected = draft.toString();
  peer.insert(3, 'Peer change ');
  review.frame(frame(encoder => sync.writeSyncStep2(encoder, room, vector)));
  Y.applyUpdate(local, Y.encodeStateAsUpdate(room, vector));
  review.backup(Promise.reject(new DOMException('Full', 'QuotaExceededError')));
  review.finish(() => assert.fail('Already attempted the backup.'));
  draft.insert(0, 'Later ');
  assert.deepEqual(await review.getSnapshot().summary.unsaved, [[path, expected]]);
  review.close();
  assert.equal(review.getSnapshot().summary, undefined);
});

test('reconstructs the room before upload after a cold return and locates the three merged lines', t => {
  const { local, room, draft, peer } = copies(t);
  draft.insert(3, 'LOCAL ');
  peer.insert(3, 'ROOM ');
  draft.insert(draft.toString().lastIndexOf('C'), 'LOCAL-ONLY\r\n');
  peer.insert(peer.toString().lastIndexOf('C'), 'ROOM-ONLY\r\n');
  const localFiles = snapshot(local).files;
  const roomFiles = snapshot(room).files;
  const increment = Y.encodeStateAsUpdate(room, Y.encodeStateVector(local));
  const vector = Y.snapshot(room).sv;
  Y.applyUpdate(local, increment);
  const merged = snapshot(local).files;
  const remote = roomBeforeMerge(local, vector, increment);
  assert.deepEqual(remote, roomFiles);
  const summary = roomMergeSummary(localFiles, remote, merged);
  assert.equal(summary.rows.length, 3);
  assert.deepEqual([summary.local, summary.room, summary.both], [2, 2, 1]);
  assert.equal(summary.rows[0].line, 2);
  assert.equal(summary.rows[0].side, 'both');
  assert.equal(summary.rows.find(row => row.side === 'local').snippet, 'LOCAL-ONLY');
  assert.equal(summary.rows.find(row => row.side === 'room').snippet, 'ROOM-ONLY');
  assert.equal(summary.files[path], merged[path]);
  assert.deepEqual(snapshot(local).files, merged);
});

test('uses the untouched departure for garbage-collected deletions and never invents an author without it', t => {
  const { local, room, draft, peer, departure } = copies(t);
  draft.delete(3, 6);
  peer.insert(3, 'Revised ');
  const increment = Y.encodeStateAsUpdate(room, Y.encodeStateVector(local));
  const localFiles = snapshot(local).files;
  Y.applyUpdate(local, increment);
  const vector = Y.snapshot(room).sv;
  const remote = roomBeforeMerge(local, vector, increment, departure);
  assert.deepEqual(remote, snapshot(room).files);
  assert.equal(roomMergeSummary(localFiles, remote, snapshot(local).files).both, 1);
  assert.equal(roomBeforeMerge(local, vector, increment), null);
  const unknown = roomMergeSummary(localFiles, null, snapshot(local).files);
  assert.equal(unknown.incomplete, true);
  assert.equal(unknown.rows[0].side, 'unknown');
  assert.equal(unknown.both, 0);
});

test('a room edit and a disconnected deletion before it do not mark the next surviving line as shared', () => {
  const summary = roomMergeSummary({ [path]: 'B\rC' }, { [path]: 'A\rNew B\rC' }, { [path]: 'New B\rC' });
  assert.equal(summary.both, 0);
  assert.equal(summary.rows.find(row => row.side === 'room').line, 1);
  const deletion = summary.rows.find(row => row.side === 'local');
  assert.equal(deletion.removed, true);
  assert.equal(deletion.line, undefined);
});

test('the recovery entry holds the pre-transaction draft and a failed write cannot offer a comparison', async t => {
  for (const fail of [false, true]) {
    const { local, room, draft, peer } = copies(t);
    const review = createRoomMergeReview(local);
    review.leave();
    draft.insert(3, 'Local ');
    peer.insert(3, 'Room ');
    const saved = [];
    const capture = captureRoomDraft({ persistent: true, doc: local, async saveRecovery(entry) {
      if (fail) throw Error('Storage unavailable.');
      saved.push(entry);
      return saved;
    } });
    local.once('afterTransaction', transaction => review.backup(capture(transaction)));
    const expected = draft.toString();
    exchange({ local, room, review });
    review.finish(() => assert.fail('The post-merge replica cannot replace the original.'));
    const { summary } = review.getSnapshot();
    assert.equal(summary.both, 1);
    if (fail) {
      assert.equal(await summary.backup, null);
      assert.deepEqual(await summary.unsaved, [[path, expected]]);
    } else {
      assert.deepEqual(await summary.unsaved, []);
      assert.equal(await summary.backup, saved[0].id);
      assert.equal(saved[0].files[path], expected);
      assert.notEqual(saved[0].files[path], draft.toString());
    }
    review.dismiss();
    assert.equal(review.getSnapshot().summary, null);
    review.close();
  }
});

test('a local-only upload gets its own recovery point and an unchanged return is quiet', async t => {
  const { local, room, draft } = copies(t);
  const review = createRoomMergeReview(local);
  exchange({ local, room, review });
  review.finish(() => assert.fail('An unchanged replica needs no backup.'));
  assert.equal(review.getSnapshot().summary, undefined);
  draft.insert(0, 'More text ');
  exchange({ local, room, review });
  review.finish(() => review.backup([{ id: 'copy', reason: 'before-room-sync' }]));
  const { summary } = review.getSnapshot();
  assert.equal(summary.local, 1);
  assert.equal(summary.room, 0);
  assert.equal(await summary.backup, 'copy');
});

test('a remote insertion above a local edit keeps the merged line address', () => {
  const summary = roomMergeSummary({ [path]: 'A\nLocal B\n' }, { [path]: 'Room\nA\nB\n' }, { [path]: 'Room\nA\nLocal B\n' });
  assert.deepEqual(summary.rows.map(({ side, line }) => [side, line]), [['room', 1], ['local', 3]]);
});

test('oversize and incomplete replies use a bounded, unattributed summary', t => {
  const { local, room } = copies(t);
  assert.equal(roomBeforeMerge(local, undefined, Y.encodeStateAsUpdate(room)), null);
  const summary = roomMergeSummary({ [path]: baseline }, { [path]: baseline }, { [path]: 'x'.repeat(530_000) });
  assert.equal(summary.incomplete, true);
  assert.deepEqual(summary.rows, [{ path, side: 'unknown' }]);
});

test('a resumed exchange stops a conflicting file before either Yjs replica changes', async t => {
  for (const replace of [false, true]) {
    for (const localWins of [true, false]) {
      const { local, room } = copies(t);
      local.clientID = localWins ? 200 : 100;
      room.clientID = localWins ? 100 : 200;
      const review = createRoomMergeReview(local);
      review.leave();
      const name = replace ? path : 'collision.tex';
      local.getMap('files').set(name, new Y.Text('Original local source'));
      room.getMap('files').set(name, new Y.Text('Original remote source'));
      review.begin();
      review.frame(frame(encoder => sync.writeSyncStep1(encoder, room)));
      review.frame(frame(encoder => sync.writeSyncStep2(encoder, room, Y.encodeStateVector(local))));
      assert.equal(review.intercept(), true);
      assert.equal(local.getMap('files').get(name).toString(), 'Original local source');
      assert.equal(room.getMap('files').get(name).toString(), 'Original remote source');
      const { roomSourceConflicts } = await import('../../src/latex/roomSourceConflict.js');
      assert.deepEqual(roomSourceConflicts(local).getSnapshot(), [{ path: name, local: 'Original local source', room: 'Original remote source' }]);
    }
  }
});

function intercept(review, local, room) {
  review.begin();
  review.frame(frame(encoder => sync.writeSyncStep1(encoder, room)));
  const vector = review.needsRoomState() ? Uint8Array.of(0) : Y.encodeStateVector(local);
  review.frame(frame(encoder => sync.writeSyncStep2(encoder, room, vector)));
  return review.intercept();
}

test('a deletion or reassignment never hides a concurrent text edit on return', t => {
  for (const replace of [false, true]) {
    for (const localEdits of [true, false]) {
      const { local, room } = copies(t);
      const review = createRoomMergeReview(local);
      review.leave();
      const deleting = (localEdits ? room : local).getMap('files');
      const editing = (localEdits ? local : room).getMap('files');
      deleting.delete(path);
      if (replace) deleting.set(path, new Y.Text('New entry'));
      editing.get(path).insert(0, 'Keep me');
      assert.equal(intercept(review, local, room), true);
      assert.match(editing.get(path).toString(), /^Keep me/u);
      assert.equal(deleting.get(path)?.toString(), replace ? 'New entry' : undefined);
    }
  }
});

test('ordinary one-sided changes and an unchanged resume stay automatic', t => {
  for (const change of ['none', 'delete', 'replace', 'create', 'same']) {
    const { local, room } = copies(t);
    const review = createRoomMergeReview(local);
    review.leave();
    if (change === 'delete') room.getMap('files').delete(path);
    if (change === 'replace') room.getMap('files').set(path, new Y.Text('New entry'));
    if (change === 'create') local.getMap('files').set('new.tex', new Y.Text('Local only'));
    if (change === 'same') {
      local.getMap('files').set('new.tex', new Y.Text('Same'));
      room.getMap('files').set('new.tex', new Y.Text('Same'));
    }
    assert.equal(intercept(review, local, room), false, change);
  }
});

test('a cold return stops deletion or replacement that would drop an edit from the other replica', t => {
  const stopped = [];
  for (const replace of [true, false]) {
    for (const localEdits of [true, false]) {
      const { local, room } = copies(t);
      const review = createRoomMergeReview(local);
      const files = (localEdits ? room : local).getMap('files');
      files.delete(path);
      if (replace) files.set(path, new Y.Text('Replacement'));
      (localEdits ? local : room).getMap('files').get(path).insert(0, 'Keep me');
      stopped.push(intercept(review, local, room));
    }
  }
  assert.deepEqual(stopped, [true, true, true, true]);
});

test('a local rename cannot clear a concurrently created room file at the old path', t => {
  for (const cold of [false, true]) {
    const { local, room } = copies(t);
    const review = createRoomMergeReview(local);
    if (!cold) review.leave();
    local.clientID = 200;
    room.clientID = 100;
    const files = local.getMap('files');
    files.set('draft.tex', new Y.Text('First version'));
    room.getMap('files').set('draft.tex', new Y.Text('Concurrent draft'));
    files.delete('draft.tex');
    files.set('renamed.tex', new Y.Text('First version'));
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(room));
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(local));
    assert.equal(copy.getMap('files').has('draft.tex'), false);
    copy.destroy();
    assert.equal(intercept(review, local, room), true, cold ? 'cold' : 'warm');
  }
});

test('ordinary text edits request only incremental data on both warm and cold returns', t => {
  for (const cold of [false, true]) {
    const { local, room, draft, peer } = copies(t);
    const review = createRoomMergeReview(local);
    if (!cold) review.leave();
    draft.delete(0, 1);
    draft.insert(0, 'Offline');
    peer.insert(5, 'Online');
    assert.equal(intercept(review, local, room), false);
    assert.equal(review.needsRoomState(), false);
    assert.ok(Y.encodeStateAsUpdate(room, Y.encodeStateVector(local)).length < Y.encodeStateAsUpdate(room).length);
  }
});

test('a reloaded draft distinguishes earlier deletions from concurrent erasure without retaining file bytes', t => {
  for (const deletingLocalFile of [true, false]) {
    for (const edit of ['unchanged', 'delete', 'same-length', 'legacy-delete']) {
      const { local, room, draft, peer } = copies(t);
      draft.delete(0, 1);
      local.getMap('files').set('photo.png', Uint8Array.of(1, 2));
      Y.applyUpdate(room, Y.encodeStateAsUpdate(local));
      const marker = structuredClone(captureRoomDeparture(local));
      assert.deepEqual(marker, new Map([[path, baseline.length - 1], ['photo.png', null]]));
      (deletingLocalFile ? local : room).getMap('files').delete(path);
      const editing = deletingLocalFile ? peer : draft;
      if (edit !== 'unchanged') editing.delete(3, 2);
      if (edit === 'same-length') editing.insert(3, 'AB');
      const cold = new Y.Doc();
      t.after(() => cold.destroy());
      Y.applyUpdate(cold, Y.encodeStateAsUpdate(local));
      restoreRoomDeparture(cold, edit === 'legacy-delete' ? true : marker);
      const review = createRoomMergeReview(cold);
      assert.equal(intercept(review, cold, room), edit !== 'unchanged', edit);
      assert.deepEqual(snapshot(cold).files, snapshot(local).files);
    }
  }
});

test('a detached edit uses one baseline until confirmed and ordinary inserts still request only a delta', t => {
  const { local, room, draft, peer } = copies(t);
  const prior = captureRoomDeparture(local);
  draft.insert(0, 'New text');
  peer.insert(0, 'First line');
  assert.equal(captureRoomDeparture(local), prior);
  const review = createRoomMergeReview(local);
  assert.equal(intercept(review, local, room), false);
  assert.equal(review.needsRoomState(), false);
  restoreRoomDeparture(local, null);
  assert.equal(captureRoomDeparture(local).get(path), draft.length);
});

function replaceWord(text, word, replacement) {
  const start = text.toString().indexOf(word);
  assert.ok(start >= 0);
  text.delete(start, word.length);
  text.insert(start, replacement);
}

function previewExchange(review, local, room) {
  const blocked = intercept(review, local, room);
  if (!review.retryFull()) return blocked;
  assert.equal(blocked, false);
  review.frame(frame(encoder => sync.writeSyncStep2(encoder, room, Uint8Array.of(0))));
  return review.intercept();
}

test('merge summaries clip both inserted and deleted lines at whole characters', () => {
  const prefix = 'x'.repeat(179);
  for (const cluster of ['🧭', 'e\u0301', 'ن\u0651', '👩‍🔬']) {
    const line = prefix + cluster + ' notes';
    const inserted = roomMergeSummary({ [path]: '' }, { [path]: line }, { [path]: line });
    const deleted = roomMergeSummary({ [path]: line }, { [path]: '' }, { [path]: '' });
    assert.equal(deleted.rows[0].snippet, prefix);
    assert.equal(inserted.rows[0].snippet, prefix);
    assert.equal(inserted.rows[0].length, line.length);
  }
});

test('room choice previews preserve graphemes on both edges of the surrounding context', async t => {
  const { roomSourceConflicts } = await import('../../src/latex/roomSourceConflict.js');
  const { local, room, draft, peer } = copies(t);
  const before = 'a'.repeat(63);
  const after = 'b'.repeat(63);
  replaceWord(draft, 'Shared', '🧭' + before + 'Shared' + after + 'e\u0301');
  Y.applyUpdate(room, Y.encodeStateAsUpdate(local));
  const review = createRoomMergeReview(local);
  review.leave();
  replaceWord(draft, 'Shared', 'Local');
  replaceWord(peer, 'Shared', 'Online');
  assert.equal(previewExchange(review, local, room), true);
  const [choice] = roomSourceConflicts(local).getSnapshot().changes;
  assert.deepEqual(choice.local, { line: 2, before, text: 'Local', after });
  assert.deepEqual(choice.room, { line: 2, before, text: 'Online', after });
});

test('reviewing two replacements never broadcasts the raw splice, including after a cold restart', async t => {
  const { roomSourceConflicts } = await import('../../src/latex/roomSourceConflict.js');
  const { approveRoomText } = await import('../../src/latex/roomTextConflict.js');
  for (const cold of [false, true]) {
    const { local, room, draft, peer } = copies(t);
    const review = createRoomMergeReview(local);
    if (!cold) review.leave();
    replaceWord(draft, 'Shared', 'hot');
    replaceWord(peer, 'Shared', 'nights');
    replaceWord(draft, 'sentence', '窓');
    replaceWord(peer, 'sentence', '結果');
    draft.insert(draft.length, 'Local appendix');
    peer.insert(0, 'Room title\n');
    const before = draft.toString();
    const notices = roomSourceConflicts(local);
    assert.equal(previewExchange(review, local, room), true);
    const initial = notices.getSnapshot();
    assert.deepEqual(initial.changes.map(({ local, room }) => [local.text, room.text]), [['hot', 'nights'], ['窓', '結果']]);
    assert.equal(initial.changes[0].local.line, 2);
    assert.equal(initial.changes[0].room.line, 3);
    assert.equal(approveRoomText(local, initial, ['local']), false);
    notices.dismiss();
    assert.equal(previewExchange(review, local, room), true);
    assert.equal(approveRoomText(local, notices.getSnapshot(), ['local', 'room']), true);
    replaceWord(peer, 'nights', 'days');
    assert.equal(previewExchange(review, local, room), true);
    assert.equal(notices.getSnapshot().changes[0].room.text, 'days');
    assert.equal(draft.toString(), before);
    assert.equal(approveRoomText(local, notices.getSnapshot(), ['local', 'room']), true);
    assert.equal(previewExchange(review, local, room), false);
    const states = [];
    room.on('afterTransaction', () => states.push(peer.toString()));
    Y.applyUpdate(local, review.resolution());
    Y.applyUpdate(room, Y.encodeStateAsUpdate(local, Y.encodeStateVector(room)));
    const expected = 'Room title\nA\r\nhot 結果.\r\nB\r\nC\r\nLocal appendix';
    assert.deepEqual(states, [expected]);
    assert.equal(draft.toString(), expected);
    assert.ok(Y.equalSnapshots(Y.snapshot(local), Y.snapshot(room)));
    review.finish(() => {});
    assert.deepEqual(review.getSnapshot().summary.resolved, { local: 1, room: 1 });
  }
});

test('identical offline replacements coalesce and adjacent independent words remain intact', t => {
  const { local, room, draft, peer } = copies(t);
  const review = createRoomMergeReview(local);
  review.leave();
  for (const text of [draft, peer]) replaceWord(text, 'Shared', 'Common');
  replaceWord(draft, 'sentence', 'example');
  peer.insert(peer.length, 'Notes');
  assert.equal(previewExchange(review, local, room), false);
  Y.applyUpdate(local, review.resolution());
  Y.applyUpdate(room, Y.encodeStateAsUpdate(local, Y.encodeStateVector(room)));
  assert.equal(draft.toString(), 'A\r\nCommon example.\r\nB\r\nC\r\nNotes');
  assert.equal(peer.toString(), draft.toString());
});

test('a deliberate deletion can be kept instead of a conflicting replacement', async t => {
  const { roomSourceConflicts } = await import('../../src/latex/roomSourceConflict.js');
  const { approveRoomText } = await import('../../src/latex/roomTextConflict.js');
  const { local, room, draft, peer } = copies(t);
  const review = createRoomMergeReview(local);
  review.leave();
  replaceWord(draft, 'Shared ', 'Revised ');
  peer.delete(3, 7);
  assert.equal(previewExchange(review, local, room), true);
  const notice = roomSourceConflicts(local).getSnapshot();
  assert.equal(notice.changes[0].room.text, '');
  assert.equal(approveRoomText(local, notice, ['room']), true);
  assert.equal(previewExchange(review, local, room), false);
  Y.applyUpdate(local, review.resolution());
  Y.applyUpdate(room, Y.encodeStateAsUpdate(local, Y.encodeStateVector(room)));
  assert.equal(draft.toString(), baseline.replace('Shared ', ''));
  assert.equal(peer.toString(), draft.toString());
  review.finish(() => {});
  assert.deepEqual(review.getSnapshot().summary.resolved, { local: 0, room: 1 });
});

test('adjacent unseparated inserts inside prose require review, while separate lines and spaced inserts do not', t => {
  for (const [first, second, blocked] of [['warm', 'hot', true], ['暖かい', '寒い', true], ['hot ', 'warm ', false], ['hot\n', 'warm\n', false]]) {
    const { local, room, draft, peer } = copies(t);
    const review = createRoomMergeReview(local);
    review.leave();
    draft.insert(10, first);
    peer.insert(10, second);
    assert.equal(previewExchange(review, local, room), blocked, first);
  }
});

test('a reload keeps the deletion clock for a delete vs. replace conflict, in either direction', async t => {
  const { roomSourceConflicts } = await import('../../src/latex/roomSourceConflict.js');
  for (const deleteLocally of [false, true]) {
    const { local, room, draft, peer } = copies(t);
    captureRoomDeparture(local);
    const marker = structuredClone(roomDepartureRecord(local));
    assert.ok(marker.clock instanceof Uint8Array);
    const original = Y.snapshot(local);
    (deleteLocally ? draft : peer).delete(3, 7);
    replaceWord(deleteLocally ? peer : draft, 'Shared ', 'Revised ');
    const cold = new Y.Doc();
    t.after(() => cold.destroy());
    Y.applyUpdate(cold, Y.encodeStateAsUpdate(local));
    restoreRoomDeparture(cold, marker);
    assert.ok(Y.equalSnapshots(roomDepartureSnapshot(cold), original));
    const review = createRoomMergeReview(cold);
    assert.equal(previewExchange(review, cold, room), true);
    const { changes } = roomSourceConflicts(cold).getSnapshot();
    assert.equal(changes.length, 1);
    assert.equal(changes[0].local.text, deleteLocally ? '' : 'Revised ');
    assert.equal(changes[0].room.text, deleteLocally ? 'Revised ' : '');
    restoreRoomDeparture(cold, null);
    assert.equal(roomDepartureSnapshot(cold), undefined);
  }
});

test('the receiver saves only on the room notice and locates overwritten text in the previous copy', async t => {
  for (const choice of ['local', 'room']) {
    const { approveRoomText } = await import('../../src/latex/roomTextConflict.js');
    const { roomSourceConflicts } = await import('../../src/latex/roomSourceConflict.js');
    const { local, room, draft, peer } = copies(t);
    const review = createRoomMergeReview(local);
    review.leave();
    replaceWord(draft, 'Shared', '新しい');
    draft.insert(0, 'New heading\r\n');
    replaceWord(peer, 'Shared', 'Evening');
    const previous = peer.toString();
    const saved = [];
    const session = { persistent: true, doc: room, saveRecovery(entry) { saved.push(entry); return [entry]; } };
    const receiver = createRoomMergeReview(room, files => saveRoomDraft(session, files));
    assert.equal(previewExchange(review, local, room), true);
    assert.ok(approveRoomText(local, roomSourceConflicts(local).getSnapshot(), [choice]));
    assert.equal(previewExchange(review, local, room), false);
    Y.applyUpdate(local, review.resolution());
    room.once('afterTransaction', receiver.incoming);
    Y.applyUpdate(room, Y.encodeStateAsUpdate(local, Y.encodeStateVector(room)));
    assert.equal(saved.length, 0);
    const merged = Y.encodeStateAsUpdate(room);
    receiver.peer({ displayName: 'Chris', lines: choice === 'local' ? 2 : 1 });
    const { replacement } = receiver.getSnapshot().peer;
    if (choice === 'room') {
      assert.equal(replacement, undefined);
      assert.equal(saved.length, 0);
    } else {
      assert.equal(replacement.path, path);
      assert.equal(replacement.line, 2);
      const id = await replacement.backup;
      assert.equal(saved.length, 1);
      assert.equal(saved[0].id, id);
      assert.equal(saved[0].files[path], previous);
      assert.deepEqual(await replacement.unsaved, []);
      assert.deepEqual(Y.encodeStateAsUpdate(room), merged);
      receiver.dismissPeer();
      receiver.peer({ displayName: 'Chris', lines: 1 });
      assert.equal(receiver.getSnapshot().peer.replacement, undefined);
      assert.equal(saved.length, 1);
    }
    receiver.close();
  }
});

test('fallback shares no originals and keeps only replaced text locally until dismissal or an account change', async t => {
  for (const scenario of ['storage-failed', 'mixed', 'expired', 'account-changed']) {
    const { local, room, draft } = copies(t);
    const attempts = [];
    const receiver = createRoomMergeReview(room, originals => {
      attempts.push(originals);
      throw new Error('Storage full.');
    });
    replaceWord(draft, 'Shared', 'Evening');
    if (scenario === 'mixed') {
      const { files } = projectMaps(local);
      files.set('figure.png', new Uint8Array([1, 2, 3]));
      files.set('new.tex', new Y.Text('Added text'));
    }
    room.once('afterTransaction', receiver.incoming);
    Y.applyUpdate(room, Y.encodeStateAsUpdate(local, Y.encodeStateVector(room)));
    if (scenario === 'expired') receiver.clearPrevious();
    if (scenario === 'account-changed') receiver.clearNotices();
    receiver.peer({ displayName: null, lines: null });
    const { replacement } = receiver.getSnapshot().peer;
    if (scenario === 'storage-failed' || scenario === 'mixed') {
      assert.equal(await replacement.backup, null);
      assert.deepEqual(await replacement.unsaved, [[path, baseline]]);
      assert.equal(JSON.stringify(receiver.getSnapshot()).includes('Shared sentence'), false);
    } else assert.equal(replacement, undefined);
    assert.equal(attempts.length, Number(scenario === 'storage-failed'));
    receiver.clearNotices();
    assert.deepEqual(receiver.getSnapshot(), {});
    receiver.close();
  }
});

test('an earlier deletion next to a new one must not hide a conflicting replacement', async t => {
  const { roomSourceConflicts } = await import('../../src/latex/roomSourceConflict.js');
  const { approveRoomText } = await import('../../src/latex/roomTextConflict.js');
  for (const choice of ['local', 'room']) {
    const { local, room, draft, peer } = copies(t);
    draft.delete(3, 7); // Both replicas had already removed "Shared " before disconnecting.
    Y.applyUpdate(room, Y.encodeStateAsUpdate(local));
    const review = createRoomMergeReview(local);
    review.leave();
    draft.delete(3, 8);
    replaceWord(peer, 'sentence', 'paragraph');
    const before = [draft.toString(), peer.toString()];
    assert.equal(previewExchange(review, local, room), true);
    assert.deepEqual([draft.toString(), peer.toString()], before);
    const notice = roomSourceConflicts(local).getSnapshot();
    assert.deepEqual(notice.changes.map(item => [item.local.text, item.room.text]), [['', 'paragraph']]);
    assert.ok(approveRoomText(local, notice, [choice]));
    assert.equal(previewExchange(review, local, room), false);
    Y.applyUpdate(local, review.resolution());
    Y.applyUpdate(room, Y.encodeStateAsUpdate(local, Y.encodeStateVector(room)));
    assert.equal(draft.toString(), before[choice === 'room' ? 1 : 0]);
    assert.equal(peer.toString(), draft.toString());
    assert.ok(Y.equalSnapshots(Y.snapshot(local), Y.snapshot(room)));
  }
});
