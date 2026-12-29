// Some temporary WebKit stores accept structured data but reject Blob/File.
// Test with a single write before any other request in the transaction. A
// rejected blob after another request can leave WebKit waiting indefinitely.
// The probe always rolls back and never uses any of the document's content.
let support;
export function supportsStoredBlobs(db, table) {
  support ??= new Promise((resolve, reject) => {
    const tx = db.transaction(table, 'readwrite');
    let written = false;
    tx.onabort = () => {
      if (written) resolve(true);
      else if (tx.error?.name === 'UnknownError' || tx.error?.name === 'DataCloneError') resolve(false);
      else reject(tx.error ?? new Error('Local storage check interrupted.'));
    };
    try {
      const probe = tx.objectStore(table).put(new Blob(['.']), 'blob-check');
      probe.onsuccess = () => {
        written = true;
        tx.abort();
      };
    } catch (error) {
      if (error.name === 'DataCloneError') resolve(false);
      else reject(error);
    }
  }).catch(error => {
    support = undefined;
    throw error;
  });
  return support;
}

// Only the fallback needs a full extra copy in memory. Bound the whole batch
// before reading the first file. A rejected write leaves the prior version intact.
export async function bufferedFiles(files) {
  const bytes = files.reduce((sum, file) => sum + (file?.size ?? 0), 0);
  if (bytes > 32 * 1024 * 1024) {
    throw new DOMException('Too much data for temporary file storage.', 'QuotaExceededError');
  }
  return Promise.all(files.map(async file => {
    if (!(file instanceof Blob)) return file;
    const stored = { localFileBytes: await file.arrayBuffer(), type: file.type };
    if (file instanceof File) return { ...stored, name: file.name, lastModified: file.lastModified };
    return stored;
  }));
}

export function restoredFile(value) {
  if (!(value?.localFileBytes instanceof ArrayBuffer)) return value;
  const { localFileBytes, name, type, lastModified } = value;
  return typeof name === 'string' ? new File([localFileBytes], name, { type, lastModified }) :
    new Blob([localFileBytes], { type });
}
