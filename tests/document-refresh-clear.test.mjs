import assert from 'node:assert/strict';
import test from 'node:test';
import { createDocumentRefresh } from '../src/app/document-refresh.js';

test('clearing temporary copies invalidates queued and delayed checkpoints while leaving further edits possible', async () => {
  const markers = new Map();
  const writes = [];
  const browser = {
    crypto: globalThis.crypto,
    sessionStorage: {
      getItem: (name) => markers.get(name) ?? null,
      setItem: (name, value) => markers.set(name, value),
      removeItem: (name) => markers.delete(name),
    },
    history: { state: null, replaceState(state) { this.state = state; } },
    indexedDB: {
      open() { writes.push('unexpected'); throw new Error('Stale recovery write'); },
      deleteDatabase() {
        const request = {};
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    },
  };
  const refresh = createDocumentRefresh(browser, 'test');
  refresh.select('example', ['example']);
  const oldVersion = refresh.mark('example');
  const snapshot = { id: 'example', source: new File(['sample'], 'example.txt') };
  const queued = refresh.save(snapshot, oldVersion);
  await refresh.forgetSnapshots();
  assert.equal(await queued, false);
  assert.equal(await refresh.save(snapshot, oldVersion), false);
  assert.equal(await refresh.save(snapshot), false);
  assert.equal(markers.size, 0);
  assert.deepEqual(writes, []);
  assert.notEqual(refresh.mark('example'), oldVersion);
  assert.equal(markers.size, 1);
});
