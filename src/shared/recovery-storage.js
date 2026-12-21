export const tabKey = 'fellowera:document-refresh';
export const databasePrefix = tabKey + ':';
export const snapshotLifetime = 24 * 60 * 60 * 1000;
export const storeName = 'document';
export function readRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => reject(new Error('Temporary storage is in use.'));
    request.onerror = () => reject(request.error);
  });
}

async function openRecovery(indexedDB, name) {
  const request = indexedDB.open(name, 1);
  let created = false;
  request.onupgradeneeded = () => {
    created = true;
    request.result.createObjectStore(storeName);
  };
  const database = await readRequest(request);
  database.onversionchange = () => database.close();
  return { database, created };
}

export async function useDatabase(indexedDB, name, run) {
  const { database, created } = await openRecovery(indexedDB, name);
  try { return await run(database, created); }
  finally { database.close(); }
}

export async function discardExpired(indexedDB, currentNames, now) {
  if (typeof indexedDB.databases !== 'function') return;
  for (const { name } of await indexedDB.databases()) {
    if (!name?.startsWith(databasePrefix) || currentNames.has(name)) continue;
    const createdAt = Number(name.slice(databasePrefix.length).split(':', 1)[0]);
    if (!Number.isFinite(createdAt) || now - createdAt < snapshotLifetime) continue;
    const record = await useDatabase(indexedDB, name, (database) =>
      readRequest(database.transaction(storeName).objectStore(storeName).get('state')));
    if (now - (record?.savedAt ?? createdAt) >= snapshotLifetime) {
      await readRequest(indexedDB.deleteDatabase(name));
    }
  }
}
