import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {
  changePreferences, listLocalDrawings, loadLocalDrawing, openDrawingStore, removeLocalDrawing, saveLocalDrawings,
} from '../../src/diagram/local-store.js';

function drawing(id) {
  return { id, name: 'Board ' + id, kind: 'project', objects: [{ id: 1, asset: 'stamp' }] };
}

function storedCount(db, table) {
  const request = db.transaction(table).objectStore(table).count();
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const stamp = { id: 'stamp', blob: new Blob(['Shared note']) };
const assets = new Map([[stamp.id, stamp]]);
const first = drawing('one');
const second = drawing('two');
const db = await openDrawingStore();
const other = await openDrawingStore();
try {
  const { headers, bytes } = await saveLocalDrawings(db, [first, second], assets, { last: true });
  assert.equal(bytes, headers[0].bytes + headers[1].bytes + stamp.blob.size);
  assert.equal((await listLocalDrawings(other)).preferences.lastProject, first.id);

  // Two tabs edit the same revision. Either can win, but only one can commit.
  const { revision } = headers[0];
  const attempts = await Promise.allSettled([db, other].map((connection, i) =>
    saveLocalDrawings(connection, [{ ...first, name: 'Draft ' + i, revision }], new Map())));
  assert.deepEqual(attempts.filter(result => result.status === 'rejected').map(result => result.reason.name), ['VersionError']);
  const current = await loadLocalDrawing(db, first.id);
  assert.equal(current.revision, revision + 1);
  assert.equal(current.name, 'Draft ' + attempts.findIndex(result => result.status === 'fulfilled'));

  // The stale write comes last so the earlier update must roll back.
  await assert.rejects(saveLocalDrawings(db, [
    { ...second, revision: headers[1].revision, name: 'Partial write', objects: [] },
    { ...first, revision },
  ], assets), { name: 'VersionError' });
  const unchanged = await loadLocalDrawing(other, second.id);
  assert.equal(unchanged.name, second.name);
  assert.deepEqual(unchanged.objects, second.objects);
  await assert.rejects(removeLocalDrawing(other, first.id, revision), { name: 'VersionError' });

  await removeLocalDrawing(other, first.id, current.revision);
  assert.equal((await listLocalDrawings(db)).preferences.lastProject, undefined);
  const kept = await loadLocalDrawing(other, second.id);
  assert.equal(await kept.assets.get('stamp').blob.text(), 'Shared note');
  await removeLocalDrawing(db, second.id, kept.revision);
  const listed = await listLocalDrawings(other);
  assert.equal(listed.records.length, 0);
  assert.equal(listed.bytes, 0);
  for (const table of ['drawings', 'attachments']) assert.equal(await storedCount(other, table), 0, table);
  // Activation in the first tab finishes after deletion in the second.
  await saveLocalDrawings(db, [first, second], assets, { last: true });
  assert.equal((await changePreferences(other, { lastProject: second.id })).lastProject, second.id);
  await changePreferences(db, { lastProject: first.id });
  const opening = loadLocalDrawing(db, second.id);
  const removing = removeLocalDrawing(other, second.id, 1);
  const opened = await opening;
  const [, prefs] = await Promise.all([removing, changePreferences(db, {
    lastProject: opened.id, favorites: ['ellipse'],
  })]);
  assert.deepEqual(prefs, { lastProject: first.id, favorites: ['ellipse'] });
  assert.deepEqual((await listLocalDrawings(other)).preferences, prefs);
  await assert.rejects(saveLocalDrawings(db, [opened], opened.assets, { last: true }), { name: 'VersionError' });

  // Share the synthetic bytes rather than allocating five independent scans.
  const unit = new Blob([new Uint8Array(1024 * 1024)]);
  const blob = new Blob(Array(40).fill(unit));
  const scans = new Map(Array.from({ length: 5 }, (_, index) => {
    const id = 'scan' + index;
    return [id, { id, blob }];
  }));
  const large = { ...drawing('large'), objects: [...scans.keys()].map((asset, id) => ({ id: id + 1, asset })) };
  const prior = await listLocalDrawings(other);
  await assert.rejects(saveLocalDrawings(db, [large], scans, { last: true }), { name: 'QuotaExceededError' });
  assert.deepEqual(await listLocalDrawings(other), prior);
  for (const table of ['drawings', 'attachments']) assert.equal(await storedCount(other, table), 1, table);

  await removeLocalDrawing(other, first.id, 1);
  const ignored = await changePreferences(db, previous => ({ ...previous, lastProject: first.id }));
  assert.deepEqual(ignored, { favorites: ['ellipse'] });
  console.log('Two IndexedDB connections verified revision conflicts, atomic saves, quota rollback, attachment cleanup and resume after deletion.');
} finally {
  db.close();
  other.close();
}
