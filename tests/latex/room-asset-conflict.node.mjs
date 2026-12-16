import assert from 'node:assert/strict';
import test from 'node:test';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { createRoomMergeReview } from '../../src/latex/accountRoomMerge.js';
import { restoreRoomDeparture } from '../../src/latex/roomDeparture.js';
import { roomSourceConflicts } from '../../src/latex/roomSourceConflict.js';
import { inspectRoomAssets, needsColdAssetState } from '../../src/latex/roomAssetConflict.js';
import { isPrivateAssetReference } from '../../src/latex/privateAssetReference.js';

const path = 'figures/plot.png';
const bytes = tag => Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, tag);
const reference = tag => ({ kind: 'private-asset-v1', assetId: 'figure-' + tag, sha256: String(tag).repeat(64), bytes: 13 });
const files = doc => doc.getMap('files');
const vector = doc => Y.decodeStateVector(Y.encodeStateVector(doc));

function copy(t, original, client) {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  if (original) Y.applyUpdate(doc, Y.encodeStateAsUpdate(original));
  doc.clientID = client;
  return doc;
}

function drafts(t, original, localWins = true, deleted = false) {
  const before = copy(t, null, 10);
  files(before).set('main.tex', new Y.Text('A manuscript.'));
  if (original !== undefined) files(before).set(path, original);
  if (deleted) files(before).delete(path);
  const local = copy(t, before, localWins ? 200 : 100);
  const room = copy(t, before, localWins ? 100 : 200);
  const baseline = new Map([...files(before)].map(([name, value]) => [name, value instanceof Y.Text ? value.length : null]));
  return { before, local, room, baseline };
}

function check(t, { before, local, room, baseline }, expected, legacy = expected) {
  const originalLocal = Y.encodeStateAsUpdate(local);
  const originalRoom = Y.encodeStateAsUpdate(room);
  assert.deepEqual(inspectRoomAssets(local, room, before), expected, 'warm reconnect');
  const restored = copy(t, local, 300);
  assert.deepEqual(inspectRoomAssets(restored, room, undefined, baseline), expected, 'cold reconnect');
  assert.deepEqual(inspectRoomAssets(restored, room), legacy, 'cold reconnect without a baseline');
  assert.deepEqual(Y.encodeStateAsUpdate(restored), originalLocal);
  assert.deepEqual(Y.encodeStateAsUpdate(local), originalLocal);
  assert.deepEqual(Y.encodeStateAsUpdate(room), originalRoom);
}

test('independent additions and replacements preserve both byte sequences regardless of the Yjs winner', t => {
  for (const original of [undefined, bytes(0)]) {
    for (const localWins of [false, true]) {
      const pair = drafts(t, original, localWins);
      files(pair.local).set(path, bytes(1));
      files(pair.room).set(path, bytes(2));
      assert.equal(needsColdAssetState(pair.local, vector(pair.room)), true);
      check(t, pair, [{ path, local: bytes(1), room: bytes(2) }]);
    }
  }
});

test('a deletion cannot silently undo a replacement in either direction, even without a new room clock', t => {
  for (const localDeletes of [true, false]) {
    const pair = drafts(t, bytes(0));
    const replacing = files(localDeletes ? pair.room : pair.local);
    const deleting = files(localDeletes ? pair.local : pair.room);
    deleting.delete(path);
    replacing.set(path, bytes(1));
    replacing.set(path, bytes(2));
    assert.equal(needsColdAssetState(pair.local, vector(pair.room)), true);
    check(t, pair, [{ path, local: localDeletes ? undefined : bytes(2), room: localDeletes ? bytes(2) : undefined }]);
  }
});

test('renames protect both a colliding destination and a transient old path that would erase another attachment', t => {
  const destination = drafts(t, bytes(0));
  const local = files(destination.local);
  local.set('renamed.png', local.get(path));
  local.delete(path);
  files(destination.room).set('renamed.png', bytes(1));
  check(t, destination, [{ path: 'renamed.png', local: bytes(0), room: bytes(1) }]);

  for (const localWins of [true, false]) {
    const pair = drafts(t, undefined, localWins);
    files(pair.local).set(path, bytes(1));
    files(pair.local).delete(path);
    files(pair.local).set('renamed.png', bytes(1));
    files(pair.room).set(path, bytes(2));
    assert.equal(needsColdAssetState(pair.local, vector(pair.room)), true);
    const merged = copy(t, pair.room, 400);
    Y.applyUpdate(merged, Y.encodeStateAsUpdate(pair.local));
    assert.equal(files(merged).has(path), !localWins);
    check(t, pair, localWins ? [{ path, local: undefined, room: bytes(2) }] : []);
  }
});

test('ordinary one-sided adds, replacements and deletions and matching concurrent writes stay automatic', t => {
  for (const localChanges of [true, false]) {
    for (const [original, change] of [[undefined, bytes(1)], [bytes(0), bytes(2)], [bytes(0), undefined],
      [reference(1), reference(2)], [bytes(0), reference(1)], [new Y.Text('Earlier label'), bytes(1)]]) {
      const pair = drafts(t, original);
      const changed = files(localChanges ? pair.local : pair.room);
      if (change === undefined) changed.delete(path);
      else changed.set(path, change);
      check(t, pair, []);
    }
  }
  for (const value of [bytes(7), new Uint8Array(), reference(2)]) {
    const pair = drafts(t, bytes(0));
    files(pair.local).set(path, value);
    files(pair.room).set(path, structuredClone(value));
    check(t, pair, []);
  }
});

test('a recorded absence permits reusing a previously deleted path without mistaking it for a concurrent deletion', t => {
  const pair = drafts(t, bytes(0), true, true);
  files(pair.local).set(path, bytes(3));
  check(t, pair, [], [{ path, local: bytes(3), room: undefined }]);
});

test('private references remain structured, including mixed text, byte and deletion conflicts', t => {
  for (const replacement of [reference(2), bytes(2), new Y.Text('A label'), undefined]) {
    const pair = drafts(t, reference(0));
    files(pair.local).set(path, reference(1));
    if (replacement === undefined) files(pair.room).delete(path);
    else files(pair.room).set(path, replacement);
    assert.equal(needsColdAssetState(pair.local, vector(pair.room)), true);
    const room = replacement instanceof Y.Text ? 'A label' : replacement;
    check(t, pair, [{ path, local: reference(1), room }]);
    assert.ok(isPrivateAssetReference(inspectRoomAssets(pair.local, pair.room)[0].local));
  }
});

test('mixed content edits preserve actual text, including a deletion visible only through the previous length', t => {
  for (const deleting of [false, true]) {
    const pair = drafts(t, new Y.Text('No change'));
    const text = files(pair.room).get(path);
    if (deleting) text.delete(0, 3);
    else text.insert(0, 'Still ');
    files(pair.local).set(path, bytes(1));
    const conflicts = [{ path, local: bytes(1), room: text.toString() }];
    check(t, pair, conflicts);
  }
});

test('cold transfers stay incremental for ordinary text, unchanged attachments and independent one-sided writes', t => {
  const pair = drafts(t, bytes(0));
  files(pair.local).get('main.tex').insert(0, 'Local ');
  files(pair.room).get('main.tex').insert(0, 'Room ');
  assert.equal(needsColdAssetState(pair.local, vector(pair.room)), false);
  files(pair.room).set(path, bytes(1));
  assert.equal(needsColdAssetState(pair.local, vector(pair.room)), false);
  files(pair.local).delete('main.tex');
  assert.equal(needsColdAssetState(pair.local, vector(pair.room)), false);
  const added = drafts(t);
  files(added.local).set(path, bytes(1));
  files(added.local).set(path, bytes(2));
  assert.equal(needsColdAssetState(added.local, vector(added.room)), false);
  files(added.local).delete(path);
  assert.equal(needsColdAssetState(added.local, vector(added.room)), false);
});

function syncFrame(write) {
  const out = encoding.createEncoder();
  encoding.writeVarUint(out, 0);
  write(out);
  return encoding.toUint8Array(out).buffer;
}

test('room admission checks actual sync frames before releasing conflicting attachments to Yjs', t => {
  for (const cold of [true, false]) {
    for (const initial of [undefined, bytes(0)]) {
      const { local, room, baseline } = drafts(t, initial);
      let review = createRoomMergeReview(local);
      review.leave();
      files(local).set(path, bytes(1));
      files(room).set(path, reference(2));
      const joining = cold ? copy(t, local, 300) : local;
      if (cold) {
        review.close();
        restoreRoomDeparture(joining, baseline);
        review = createRoomMergeReview(joining);
      }
      review.begin();
      review.frame(syncFrame(out => sync.writeSyncStep1(out, room)));
      assert.equal(review.needsRoomState(), cold);
      const request = cold ? Uint8Array.of(0) : Y.encodeStateVector(joining);
      review.frame(syncFrame(out => sync.writeSyncStep2(out, room, request)));
      assert.equal(review.intercept(), true);
      assert.deepEqual(roomSourceConflicts(joining).getSnapshot(), [{ path, local: bytes(1), room: reference(2) }]);
      assert.deepEqual(files(joining).get(path), bytes(1));
      assert.deepEqual(files(room).get(path), reference(2));
      review.close();
    }
  }
});
