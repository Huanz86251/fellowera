import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { cleanLocalTransfers, stageLocalTransfer, takeLocalTransfer } from '../../src/shared/local-file-transfer.js';

globalThis.location = new URL('https://example.test/viewer/');
const initialTime = Date.UTC(2026, 1, 28, 23, 59, 59, 500);
let now = initialTime;

// Node clones File as Blob. The cross-engine tests check real File metadata.
async function stage(kind, tag) {
  const bytes = Uint8Array.of(tag, 0, 13, 10, 255, 0xc4, 0x91);
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const value = kind === 'file' ? blob : [blob, blob.slice(1)];
  const path = await stageLocalTransfer(kind, value, './open.html?lang=fr');
  assert.ok(path.startsWith('/viewer/open.html?lang=fr#local-' + kind + '='));
  return { hash: new URL(path, location).hash, kind, bytes };
}

async function inspect({ hash, kind, bytes }, expected) {
  const wrongKind = kind === 'file' ? 'office' : 'file';
  assert.equal(await takeLocalTransfer(wrongKind, hash), undefined);
  const reads = await Promise.all(Array.from({ length: 4 }, () => takeLocalTransfer(kind, hash)));
  const claimed = reads.filter(Boolean);
  assert.equal(claimed.length, Number(expected));
  if (expected) {
    const [a, b] = kind === 'file' ? [claimed[0]] : claimed[0];
    assert.deepEqual(new Uint8Array(await a.arrayBuffer()), bytes);
    assert.equal(a.type, 'application/octet-stream');
    if (kind !== 'file') assert.deepEqual(new Uint8Array(await b.arrayBuffer()), bytes.slice(1));
  }
  assert.equal(await takeLocalTransfer(kind, hash), undefined);
}

async function interruptedClaim() {
  const entry = await stage('office', 42);
  // Abort after the read succeeds. The associated delete must roll back too.
  const get = IDBObjectStore.prototype.get;
  let interrupted = false;
  try {
    IDBObjectStore.prototype.get = function (key) {
      const read = get.call(this, key);
      read.onsuccess = () => {
        interrupted = true;
        this.transaction.abort();
      };
      return read;
    };
    await assert.rejects(takeLocalTransfer(entry.kind, entry.hash));
  } finally { IDBObjectStore.prototype.get = get; }
  assert.ok(interrupted);
  await inspect(entry, true);
}

const clock = Date.now;
Date.now = () => now;
try {
  await cleanLocalTransfers(true);
  await interruptedClaim();
  let checked = 0;
  for (const order of [['file', 'office', 'yaml'], ['yaml', 'office', 'file'], ['office', 'file', 'yaml']]) {
    for (const delay of [0, 299_999, 300_000, 300_001]) {
      for (const clear of [false, true]) {
        // Two batches a millisecond apart straddle the same expiry boundary.
        const first = await Promise.all(order.map((kind, index) => stage(kind, index)));
        now++;
        const second = await Promise.all(order.map((kind, index) => stage(kind, 20 + index)));
        assert.equal(new Set([...first, ...second].map(entry => entry.hash)).size, 6);
        now += delay;
        await cleanLocalTransfers(clear);
        await Promise.all(first.reverse().map(entry => inspect(entry, !clear && delay + 1 < 300_000)));
        await Promise.all(second.map(entry => inspect(entry, !clear && delay < 300_000)));
        checked += first.length + second.length;
      }
    }
  }
  console.log('Checked rollback and four concurrent claims per key for ' + checked + ' local transfers.');
} finally { Date.now = clock; }
