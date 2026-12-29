import assert from 'node:assert/strict';
import test from 'node:test';
import { bufferedFiles, restoredFile } from '../src/shared/local-file-storage.js';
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

test('keeps native files intact and preserves file metadata through the storage fallback', async () => {
  const original = new File([new Uint8Array([255, 0, 17])], 'résumé.bin', { type: 'application/octet-stream', lastModified: 37 });
  const edit = new Blob([], { type: 'text/plain' });
  assert.equal(restoredFile(original), original);
  const encoded = await bufferedFiles([original, edit, undefined]);
  const [source, working, missing] = structuredClone(encoded).map(restoredFile);
  assert.deepEqual([source.name, source.type, source.lastModified], [original.name, original.type, original.lastModified]);
  assert.deepEqual(new Uint8Array(await source.arrayBuffer()), new Uint8Array([255, 0, 17]));
  assert.equal(working instanceof File, false);
  assert.equal(working.type, edit.type);
  assert.equal(working.size, 0);
  assert.equal(missing, undefined);
});

test('checks the combined storage fallback budget before reading any file bytes', async () => {
  let reads = 0;
  class LargeFile extends File {
    get size() { return 16 * 1024 * 1024 + 1; }
    async arrayBuffer() { reads++; return super.arrayBuffer(); }
  }
  const file = new LargeFile([], 'large.dat');
  await assert.rejects(bufferedFiles([file, file]), { name: 'QuotaExceededError' });
  assert.equal(reads, 0);
});
