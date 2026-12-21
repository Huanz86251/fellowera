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
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction('files', 'readwrite');
        const store = tx.objectStore('files');
        // An interrupted navigation may have left a transfer behind.
        store.delete(IDBKeyRange.upperBound(String(Date.now() - lifetime + 1), true));
        const read = key && !value ? store.get(key) : null;
        if (clear) store.clear();
        else if (value) store.add(value, key);
        else if (key) store.delete(key);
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
  if (key) return transfer(key);
}

export function cleanLocalTransfers(clear = false) {
  return transfer(null, null, clear);
}
