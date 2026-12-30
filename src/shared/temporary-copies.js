import { cleanLocalTransfers, transferDatabase } from './local-file-transfer.js';
import { databasePrefix, discardExpired, readRequest } from './recovery-storage.js';

const notification = 'fellowera-clear-temporary';

export function onTemporaryCopiesCleared(browser, clear) {
  try {
    const channel = new browser.BroadcastChannel(notification);
    channel.onmessage = (event) => { if (event.data === 'clear') clear(); };
    return () => channel.close();
  } catch {
    // A storage policy may allow IndexedDB while restricting channels.
    const handle = (event) => { if (event.key === notification && event.newValue) clear(); };
    browser.addEventListener('storage', handle);
    return () => browser.removeEventListener('storage', handle);
  }
}

export async function clearTemporaryCopies(browser) {
  const storage = browser.indexedDB;
  await cleanLocalTransfers(true);
  if (typeof storage.databases !== 'function') throw new Error('Cannot list temporary copies.');
  const databases = await storage.databases();
  for (const { name } of databases) {
    if (name?.startsWith(databasePrefix)) await readRequest(storage.deleteDatabase(name));
  }
  // Other tabs may have an active document. Invalidate only their recovery
  // bookkeeping, never the files or changes they are currently editing.
  try {
    const channel = new browser.BroadcastChannel(notification);
    try { channel.postMessage('clear'); }
    finally { channel.close(); }
  } catch {
    try {
      browser.localStorage.setItem(notification, String(Date.now()));
      browser.localStorage.removeItem(notification);
    } catch { /* Storage has already been cleared. Cross-tab notices are optional. */ }
  }
}

export function maintainTemporaryCopies(browser) {
  let running = false;
  async function sweep() {
    if (running) return;
    running = true;
    try {
      const storage = browser.indexedDB;
      const databases = await storage.databases?.();
      await Promise.allSettled([
        discardExpired(storage, new Set(), Date.now()),
        (!databases || databases.some(item => item.name === transferDatabase)) && cleanLocalTransfers(),
      ]);
    } catch { /* Storage policies must not block a tool from opening. */ }
    finally { running = false; }
  }
  void sweep();
  browser.setInterval(sweep, 60_000);
  browser.addEventListener('pageshow', sweep);
  browser.document.addEventListener('visibilitychange', sweep);
}
