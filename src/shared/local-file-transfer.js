import { bufferedFiles, restoredFile, supportsStoredBlobs } from './local-file-storage.js';
import { readRequest } from './recovery-storage.js';

// These tools are separate HTML documents. A move between them, including
// into Office's isolated page, must keep names and file contents on-device.
// Retain the old LaTeX database and key format for launches already in flight.
export const transferDatabase = 'fellowera-latex-import';
const lifetime = 5 * 60_000;
const localTransfer = /^#local-(file|office|yaml)=(\d{13}-[a-f0-9-]{36})$/;

export function localTransferKey(hash, kind) {
  const match = localTransfer.exec(hash);
  if (match && match[1] === kind) return match[2] + (kind === 'file' ? '' : ':' + kind);
}

function transfer(key, value) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(transferDatabase, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Temporary storage is in use.'));
    request.onsuccess = async () => {
      const db = request.result;
      let cleared = false;
      db.onversionchange = () => {
        cleared = true;
        db.close();
      };
      try {
        let stored = value;
        if (value && !await supportsStoredBlobs(db, 'files')) {
          const files = await bufferedFiles(Array.isArray(value) ? value : [value]);
          stored = Array.isArray(value) ? files : files[0];
        }
        if (cleared) throw new DOMException('Temporary copies cleared.', 'AbortError');
        const tx = db.transaction('files', 'readwrite');
        const store = tx.objectStore('files');
        if (stored) store.add(stored, key);
        // An interrupted navigation may have left a transfer behind.
        store.delete(IDBKeyRange.upperBound(String(Date.now() - lifetime + 1), true));
        const read = key && !value ? store.get(key) : null;
        if (read) store.delete(key);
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
  // Deleting this transfer-only database also invalidates open connections
  // still buffering files in another tab. Clearing the store alone cannot.
  if (clear) return readRequest(indexedDB.deleteDatabase(transferDatabase));
  return transfer(null, null);
}
