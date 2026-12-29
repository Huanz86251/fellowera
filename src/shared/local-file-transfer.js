import { bufferedFiles, restoredFile, supportsStoredBlobs } from './local-file-storage.js';

// These tools are separate HTML documents. A move between them, including
// into Office's isolated page, must keep names and file contents on-device.
// Retain the old LaTeX database and key format for launches already in flight.
const lifetime = 5 * 60_000;
const localTransfer = /^#local-(file|office|yaml)=(\d{13}-[a-f0-9-]{36})$/;

export function localTransferKey(hash, kind) {
  const match = localTransfer.exec(hash);
  if (match && match[1] === kind) return match[2] + (kind === 'file' ? '' : ':' + kind);
}

function transfer(key, value, clear = false) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('fellowera-latex-import', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Temporary storage is in use.'));
    request.onsuccess = async () => {
      const db = request.result;
      try {
        let stored = value;
        if (value && !await supportsStoredBlobs(db, 'files')) {
          const files = await bufferedFiles(Array.isArray(value) ? value : [value]);
          stored = Array.isArray(value) ? files : files[0];
        }
        const tx = db.transaction('files', 'readwrite');
        const store = tx.objectStore('files');
        if (stored) store.add(stored, key);
        // An interrupted navigation may have left a transfer behind.
        store.delete(IDBKeyRange.upperBound(String(Date.now() - lifetime + 1), true));
        const read = key && !value ? store.get(key) : null;
        if (clear) store.clear();
        else if (read) store.delete(key);
        tx.oncomplete = () => resolve(read?.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

export async function stageLocalTransfer(kind, value, href) {
  const target = new URL(href, location.href);
  const hash = '#local-' + kind + '=' + Date.now() + '-' + crypto.randomUUID();
  await transfer(localTransferKey(hash, kind), value);
  return target.pathname + target.search + hash;
}

export function takeLocalTransfer(kind, hash) {
  const key = localTransferKey(hash, kind);
  if (key) return transfer(key).then(value => Array.isArray(value) ? value.map(restoredFile) : restoredFile(value));
}

export function cleanLocalTransfers(clear = false) {
  return transfer(null, null, clear);
}
