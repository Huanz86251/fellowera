import assert from 'node:assert/strict';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { createDocumentRefresh } from '../../src/app/document-refresh.js';
import { bufferedFiles } from '../../src/shared/local-file-storage.js';
import { snapshotLifetime, storeName, tabKey, useDatabase } from '../../src/shared/recovery-storage.js';

async function workspace(ids) {
  const markers = new Map();
  const browser = {
    crypto: globalThis.crypto,
    sessionStorage: {
      getItem: name => markers.get(name) ?? null,
      setItem: (name, value) => markers.set(name, value),
      removeItem: name => markers.delete(name),
    },
    history: { state: null, replaceState(state) { this.state = state; } },
    performance: { getEntriesByType: () => [{ type: 'reload' }] },
    indexedDB: new IDBFactory(),
  };
  const reload = () => createDocumentRefresh(browser, null);
  const marker = () => JSON.parse(browser.sessionStorage.getItem(tabKey));
  const writer = reload();
  for (const [index, id] of ids.entries()) {
    writer.select(id, ids.slice(0, index + 1));
    // Node structuredClone does not preserve File names. Exercise the browser's buffered fallback.
    const [source] = await bufferedFiles([new File(['{"value":0}'], id + '.json')]);
    const written = await writer.save({ id, source, mode: 'json', dirty: true, checkpoint: { value: index + 1 } }, writer.mark(id));
    assert.equal(written, true);
  }
  return { browser, marker, reload };
}

// Abort after all three requests succeed, before the transaction commits.
async function interrupt(reader, name, count, onAbort) {
  const get = IDBObjectStore.prototype.get;
  let attempts = 0;
  try {
    IDBObjectStore.prototype.get = function (key) {
      const request = get.call(this, key);
      if (key === 'working' && this.transaction.db.name === name && ++attempts <= count) {
        request.addEventListener('success', () => {
          this.transaction.abort();
          onAbort?.();
        });
      }
      return request;
    };
    return await reader.read();
  } finally {
    IDBObjectStore.prototype.get = get;
    assert.equal(attempts, onAbort ? 1 : Math.min(count + 1, 2));
  }
}

async function assertCleared({ browser, marker, reload }) {
  assert.equal(marker(), null);
  assert.equal(browser.history.state?.[tabKey], undefined);
  assert.deepEqual(await browser.indexedDB.databases(), []);
  assert.equal(await reload().read(), null);
}

for (const ids of [['a'], ['a', 'b', 'c']]) {
  for (const id of ids) {
    for (const aborts of [0, 1, 2]) {
      const fixture = await workspace(ids);
      const { reload, marker } = fixture;
      const name = marker().documents.find(entry => entry.id === id).name;
      const reader = reload();
      const pending = interrupt(reader, name, aborts);
      if (aborts === 2 && ids.length === 1) {
        await assert.rejects(pending, /unavailable/);
      } else {
        const document = await pending;
        assert.equal(document.partial, aborts === 2);
        assert.deepEqual(document.order, ids.filter(key => key !== id || aborts < 2));
        reader.select(document.id, document.order);
      }
      // Subsequent reload must restore the exact edits, even after a sibling took focus.
      const next = reload();
      const active = await next.read();
      assert.deepEqual(active.order, ids);
      for (const record of [active, ...active.retained]) {
        assert.equal(record.source.name, record.id + '.json');
        assert.equal(record.dirty, true);
        assert.deepEqual(record.checkpoint, { value: ids.indexOf(record.id) + 1 });
      }
      next.select(active.id, [active.id]);
      assert.deepEqual((await reload().read()).order, [active.id]);
      await next.clear();
      await assertCleared(fixture);
    }
  }
}

for (const action of ['clear', 'forgetSnapshots']) {
  const fixture = await workspace(['a', 'b']);
  const reader = fixture.reload();
  let cleared;
  const result = await interrupt(reader, fixture.marker().documents[0].name, 1, () => { cleared = reader[action](); });
  assert.equal(result, null);
  await cleared;
  await assertCleared(fixture);
}

for (const action of ['clear', 'forgetSnapshots', 'replace']) {
  const fixture = await workspace(['a', 'b']);
  const reader = fixture.reload();
  const record = await interrupt(reader, fixture.marker().name, 2);
  reader.select(record.id, record.order);
  if (action === 'replace') {
    reader.select('new', ['new']);
    assert.deepEqual(fixture.marker().documents.map(doc => doc.id), ['new']);
    await reader.clear();
  } else await reader[action]();
  await assertCleared(fixture);
}

for (const change of [{ id: 'wrong' }, { savedAt: Date.now() - snapshotLifetime }]) {
  for (const ids of [['invalid'], ['keep', 'invalid']]) {
    const fixture = await workspace(ids);
    const { name, id, documents } = fixture.marker();
    await useDatabase(fixture.browser.indexedDB, name, database => {
      database.transaction(storeName, 'readwrite').objectStore(storeName).put({ id, savedAt: Date.now(), ...change }, 'state');
    });
    const reader = fixture.reload();
    const pending = ids.length === 1 ? reader.read() : interrupt(reader, documents[0].name, 2);
    await assert.rejects(pending, /unavailable/);
    if (ids.length > 1) {
      assert.deepEqual(fixture.marker().documents.map(doc => doc.id), ['keep']);
      assert.deepEqual((await fixture.reload().read()).order, ['keep']);
      await reader.clear();
    }
    await assertCleared(fixture);
  }
}
console.log('Checked interrupted workspace restore, tab closure, cross-tab clearing and invalid snapshots.');
