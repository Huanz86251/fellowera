import { bufferedFiles, restoredFile, supportsStoredBlobs } from '../shared/local-file-storage.js';
import { localId } from './media.js';
import { boardContent, documentAssets, documentBoards } from './pages.js';
import { withoutDrawingPageLinks } from './page-links.js';
import { favoriteShapes, storageBudget } from './project-file.js';

const databaseName = 'strata-drawing-workspace';
const tables = ['directory', 'drawings', 'attachments', 'preferences'];
const request = (result) => new Promise((resolve, reject) => {
  result.onsuccess = () => resolve(result.result);
  result.onerror = () => reject(result.error);
});

export async function openDrawingStore() {
  const opening = indexedDB.open(databaseName, 1);
  opening.onupgradeneeded = () => {
    for (const name of tables) opening.result.createObjectStore(name);
  };
  const db = await request(opening);
  db.onversionchange = () => db.close();
  return db;
}

async function transaction(db, mode, operation) {
  const tx = db.transaction(tables, mode);
  const stores = Object.fromEntries(tables.map((table) => [table, tx.objectStore(table)]));
  const complete = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new DOMException('The local save was interrupted.', 'AbortError'));
  });
  try {
    const result = await operation(stores);
    await complete;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* The browser already ended this transaction. */ }
    await complete.catch(() => {});
    throw error;
  }
}

function attachmentSizes(directory) {
  return new Map(directory.flatMap(({ assets }) => assets.map(({ id, size }) => [id, size])));
}

function storageSize(directory, assets = attachmentSizes(directory)) {
  return directory.reduce((total, item) => total + item.bytes, 0) + [...assets.values()].reduce((total, size) => total + size, 0);
}

export function listLocalDrawings(db) {
  return transaction(db, 'readonly', async ({ directory, preferences }) => {
    const [records, prefs] = await Promise.all([request(directory.getAll()), request(preferences.get('workspace'))]);
    records.sort((a, b) => b.updated - a.updated);
    return { records, bytes: storageSize(records), preferences: prefs ?? {} };
  });
}

export function changePreferences(db, change) {
  return transaction(db, 'readwrite', async ({ directory, preferences }) => {
    const prior = (await request(preferences.get('workspace'))) ?? {};
    const patch = { ...(typeof change === 'function' ? change(prior) : change) };
    // Activation follows a separate read. Another tab may have deleted the project
    // since then. Validate in this write transaction and preserve unrelated changes.
    if (patch.lastProject != null && (await request(directory.get(patch.lastProject)))?.kind !== 'project') {
      delete patch.lastProject;
    }
    const next = { ...prior, ...patch };
    preferences.put(next, 'workspace');
    return next;
  });
}

export function loadLocalDrawing(db, id) {
  return transaction(db, 'readonly', async ({ directory, drawings, attachments }) => {
    const [header, entry] = await Promise.all([request(directory.get(id)), request(drawings.get(id))]);
    if (!entry || !header) throw new Error('This local drawing was removed.');
    const assets = await Promise.all(header.assets.map(({ id }) => request(attachments.get(id))));
    if (assets.some((asset) => !asset)) throw new Error('A local attachment is missing.');
    return { ...entry, ...header, assets: new Map(assets.map((asset) => [asset.id, { ...asset, blob: restoredFile(asset.blob) }])) };
  });
}

export async function saveLocalDrawings(db, items, source, { last, favorites } = {}) {
  let prepared = source;
  if (source?.size && !await supportsStoredBlobs(db, 'attachments')) {
    // Materialize only new attachments, outside the atomic revision check.
    const known = new Set(await request(db.transaction('attachments').objectStore('attachments').getAllKeys()));
    const used = new Set(items.flatMap(item => [...documentAssets(item)]));
    const fresh = [...source].filter(([id]) => used.has(id) && !known.has(id));
    const files = await bufferedFiles(fresh.map(([, asset]) => asset.blob));
    prepared = new Map(fresh.map(([id, asset], index) => [id, { ...asset, blob: files[index] }]));
  }
  return transaction(db, 'readwrite', async ({ directory, drawings, attachments, preferences }) => {
    const saved = await request(directory.getAll());
    const previous = new Map(saved.map((entry) => [entry.id, entry]));
    const existingAssets = attachmentSizes(saved);
    const next = new Map(previous);
    const headers = [];
    for (const item of items) {
      const id = item.id ?? localId();
      const old = previous.get(id);
      if ((old?.revision ?? 0) !== (item.revision ?? 0)) throw new DOMException('This drawing changed in another tab.', 'VersionError');
      const snapshot = item.pages ? { pages: item.pages, activePageId: item.activePageId } : boardContent(item);
      if (item.kind !== 'project') snapshot.objects = withoutDrawingPageLinks(snapshot.objects);
      const assets = [...documentAssets(snapshot)].map((key) => {
        const size = existingAssets.get(key) ?? source.get(key)?.blob.size;
        if (size === undefined) throw new Error('A referenced attachment is missing.');
        return { id: key, size };
      });
      const header = { id, kind: item.kind, name: item.name, revision: (old?.revision ?? 0) + 1, updated: Date.now(),
        count: documentBoards(snapshot).reduce((total, page) => total + page.objects.length, 0),
        pageCount: snapshot.pages?.length, bytes: new Blob([JSON.stringify(snapshot), item.name]).size, assets };
      next.set(id, header);
      headers.push(header);
      drawings.put(snapshot, id);
      directory.put(header, id);
    }
    const records = [...next.values()];
    const used = attachmentSizes(records);
    const bytes = storageSize(records, used);
    if (bytes > storageBudget && bytes > storageSize(saved, existingAssets)) throw new DOMException('This workspace has reached its local storage budget.', 'QuotaExceededError');
    for (const id of used.keys()) {
      if (existingAssets.has(id)) continue;
      if (!prepared.has(id)) throw new DOMException('A drawing attachment changed in another tab.', 'VersionError');
      attachments.put(prepared.get(id), id);
    }
    for (const id of existingAssets.keys()) if (!used.has(id)) attachments.delete(id);
    let prefs = (await request(preferences.get('workspace'))) ?? {};
    if (last || favorites) {
      prefs = { ...prefs };
      if (last) prefs.lastProject = headers[0].id;
      if (favorites) prefs.favorites = favoriteShapes([...(prefs.favorites ?? []), ...favorites]);
      preferences.put(prefs, 'workspace');
    }
    return { headers, bytes, records: records.sort((a, b) => b.updated - a.updated), preferences: prefs };
  });
}

export function removeLocalDrawing(db, id, revision) {
  return transaction(db, 'readwrite', async ({ directory, drawings, attachments, preferences }) => {
    const records = await request(directory.getAll());
    const current = records.find((item) => item.id === id);
    if (current && current.revision !== revision) throw new DOMException('This item changed in another tab. Open the project list again.', 'VersionError');
    const remaining = records.filter((item) => item.id !== id);
    const used = attachmentSizes(remaining);
    for (const asset of current?.assets ?? []) if (!used.has(asset.id)) attachments.delete(asset.id);
    drawings.delete(id);
    directory.delete(id);
    const prefs = (await request(preferences.get('workspace'))) ?? {};
    if (prefs.lastProject === id) {
      delete prefs.lastProject;
      preferences.put(prefs, 'workspace');
    }
    return { records: remaining.sort((a, b) => b.updated - a.updated), bytes: storageSize(remaining, used), preferences: prefs };
  });
}
