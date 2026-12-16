const tabKey = 'fellowera:document-refresh';
const databasePrefix = tabKey + ':';
const snapshotLifetime = 24 * 60 * 60 * 1000;
const storeName = 'document';
const maxPdfDraftFallback = 16;

export function refreshKey(crypto) {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, '0')).join('');
}

function readRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function completed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error ?? new Error('The recovery transaction was aborted.'));
  });
}

async function openRecovery(indexedDB, name) {
  const request = indexedDB.open(name, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(storeName);
  return readRequest(request);
}

async function useDatabase(indexedDB, name, run) {
  const database = await openRecovery(indexedDB, name);
  try { return await run(database); }
  finally { database.close(); }
}

async function discardExpired(indexedDB, currentNames, now) {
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

function recoveryTarget(candidate) {
  if (typeof candidate?.name !== 'string' || !candidate.name.startsWith(databasePrefix) ||
      typeof candidate.id !== 'string' || typeof candidate.version !== 'string') return null;
  const { pdfDraftFallback } = candidate;
  const validFallback = typeof pdfDraftFallback?.version === 'string' && Array.isArray(pdfDraftFallback.indices) &&
    pdfDraftFallback.indices.length <= maxPdfDraftFallback && pdfDraftFallback.indices.every((index) =>
      Number.isInteger(index) && index >= 0 && index < maxPdfDraftFallback);
  return { name: candidate.name, id: candidate.id, version: candidate.version,
    ...(validFallback && { pdfDraftFallback: { version: pdfDraftFallback.version, indices: pdfDraftFallback.indices } }) };
}

function savedPdfDrafts({ mode, view }) {
  return mode === 'pdf' && Array.isArray(view?.annotationDrafts) ? view.annotationDrafts.slice(0, maxPdfDraftFallback) : [];
}

function nextPdfDraftFallback(target, previous, drafts, start) {
  if (!previous?.drafts.length || !Array.isArray(drafts)) return null;
  const existing = target.pdfDraftFallback;
  // Start from a confirmed version. Later marks may narrow its selection.
  const candidates = start && previous.version === target.version ? previous.drafts.map((_, index) => index) :
    existing?.version === previous.version ? existing.indices : [];
  const live = new Set(drafts.filter((item) => item?.anchor && item.page).map((item) => JSON.stringify(item)));
  const indices = candidates.filter((index) => previous.drafts[index]?.anchor && live.has(JSON.stringify(previous.drafts[index])));
  return indices.length ? { version: previous.version, indices } : null;
}

export function createDocumentRefresh(browser, scope) {
  let activeId = null;
  let targets = new Map();
  const saved = new Map();
  let installed = false;
  let queue = Promise.resolve();

  function enqueue(run) {
    const next = queue.then(run);
    queue = next.catch(() => {});
    return next;
  }

  function writeIntent(id, nextTargets) {
    const entry = nextTargets.get(id);
    const previous = browser.sessionStorage.getItem(tabKey);
    browser.sessionStorage.setItem(tabKey, JSON.stringify({ ...entry, scope, documents: [...nextTargets.values()] }));
    try {
      if (browser.history.state?.[tabKey] !== entry.name) {
        browser.history.replaceState({ ...browser.history.state, [tabKey]: entry.name }, '');
      }
    } catch (error) {
      try {
        if (previous === null) browser.sessionStorage.removeItem(tabKey);
        else browser.sessionStorage.setItem(tabKey, previous);
      } catch { /* The browser may have changed its storage policy. */ }
      throw error;
    }
    activeId = id;
    targets = nextTargets;
  }

  function removeMarker(name) {
    try {
      if (!name || JSON.parse(browser.sessionStorage.getItem(tabKey))?.name === name) browser.sessionStorage.removeItem(tabKey);
    }
    catch { /* A storage policy can reject either mechanism independently. */ }
    try {
      const history = { ...browser.history.state };
      if (name && history[tabKey] !== name) return;
      delete history[tabKey];
      browser.history.replaceState(Object.keys(history).length ? history : null, '');
    } catch { /* The local files can still be removed if navigation has started. */ }
  }

  function discardTargets(entries) {
    if (!entries.length) return Promise.resolve();
    for (const { id } of entries) saved.delete(id);
    return enqueue(() => Promise.all(entries.map(({ name }) => readRequest(browser.indexedDB.deleteDatabase(name)))));
  }

  function clear() {
    const name = targets.get(activeId)?.name;
    const entries = [...targets.values()];
    activeId = null;
    targets = new Map();
    if (!name) return Promise.resolve();
    removeMarker(name);
    return discardTargets(entries);
  }

  return {
    async read() {
      if (installed) return null;
      installed = true;
      const navigation = browser.performance.getEntriesByType('navigation')[0];
      let candidate;
      try { candidate = JSON.parse(browser.sessionStorage.getItem(tabKey)); }
      catch { return null; }
      const active = recoveryTarget(candidate);
      const current = navigation?.type === 'reload' && active && candidate.scope === scope &&
        active.name === browser.history.state?.[tabKey];
      if (!current) {
        void discardExpired(browser.indexedDB, new Set(), Date.now()).catch(() => {});
        if (candidate || browser.history.state?.[tabKey]) removeMarker();
        return null;
      }

      const admitted = new Map();
      const names = new Set([active.name]);
      const manifest = candidate.documents;
      let partial = manifest !== undefined && !Array.isArray(manifest);
      const entries = Array.isArray(manifest) ? manifest : [active];
      for (const item of entries) {
        const entry = recoveryTarget(item);
        if (!entry || admitted.has(entry.id) || (entry.id !== active.id && names.has(entry.name))) {
          partial = true;
          continue;
        }
        if (entry.id === active.id) {
          partial ||= entry.name !== active.name || entry.version !== active.version;
          admitted.set(entry.id, active);
        } else {
          admitted.set(entry.id, entry);
          names.add(entry.name);
        }
      }
      if (!admitted.has(active.id)) {
        partial = true;
        admitted.set(active.id, active);
      }
      activeId = active.id;
      targets = admitted;
      const now = Date.now();
      void discardExpired(browser.indexedDB, names, now).catch(() => {});

      const recordedDrafts = new Map();
      const records = await enqueue(async () => {
        const available = new Map();
        for (const entry of admitted.values()) {
          try {
            const record = await useDatabase(browser.indexedDB, entry.name, async (database) => {
              const store = database.transaction(storeName).objectStore(storeName);
              const [state, source, working] = await Promise.all(['state', 'source', 'working'].map((key) => readRequest(store.get(key))));
              return { state, source, working };
            });
            const { state, source, working } = record;
            if (state?.id !== entry.id || !(source instanceof File) || !Number.isFinite(state.savedAt) ||
                now - state.savedAt >= snapshotLifetime) continue;
            const stale = state.version !== entry.version;
            const drafts = savedPdfDrafts(state);
            recordedDrafts.set(entry.id, drafts);
            const fallback = entry.pdfDraftFallback;
            // Only reuse a draft from the exact durable copy that authorized it.
            const view = stale && state.mode === 'pdf' && state.view?.annotationDrafts ?
              { ...state.view, annotationDrafts: fallback && fallback.version === state.version ?
                drafts.filter((_, index) => fallback.indices.includes(index)) : [] } : state.view;
            available.set(entry.id, { ...state, source, working, view, partial: stale || Boolean(state.incomplete) });
          } catch { /* A failed copy does not prevent reopening the other documents. */ }
        }
        return available;
      });
      if (targets !== admitted) return null;
      if (!records.size) {
        await clear();
        throw new Error('The current recovery snapshot is unavailable.');
      }
      for (const [id, { source, working, version, savedAt }] of records) {
        saved.set(id, { source, working, version, savedAt, drafts: recordedDrafts.get(id) });
      }
      const selected = records.has(active.id) ? active.id : [...records.keys()].at(-1);
      if (records.size !== admitted.size) {
        partial = true;
        const removed = [...admitted.values()].filter(({ id }) => !records.has(id));
        const viable = new Map([...admitted].filter(([id]) => records.has(id)));
        try {
          writeIntent(selected, viable);
          void discardTargets(removed).catch(() => {});
        } catch { /* The available copies can still be opened. */ }
      }
      const order = [...records.keys()];
      const retained = [...records.values()].filter(({ id }) => id !== selected);
      return { ...records.get(selected), retained, order, partial: partial || [...records.values()].some((record) => record.partial) };
    },

    select(id, orderedIds) {
      const active = targets.get(id) ?? {
        name: databasePrefix + Date.now() + ':' + refreshKey(browser.crypto),
        id,
        version: refreshKey(browser.crypto),
      };
      const next = new Map();
      for (const openId of orderedIds) {
        const entry = openId === id ? active : targets.get(openId);
        if (entry) next.set(openId, entry);
      }
      if (!next.has(id)) next.set(id, active);
      const removed = [...targets.values()].filter((entry) => !next.has(entry.id));
      writeIntent(id, next);
      void discardTargets(removed).catch(() => {});
    },

    mark(id, { annotationDrafts, startPdfDraftFallback = false } = {}) {
      const target = targets.get(id);
      if (!target) return null;
      const version = refreshKey(browser.crypto);
      const pdfDraftFallback = nextPdfDraftFallback(target, saved.get(id), annotationDrafts, startPdfDraftFallback);
      writeIntent(activeId, new Map(targets).set(id, { name: target.name, id, version, ...(pdfDraftFallback && { pdfDraftFallback }) }));
      return version;
    },

    hasSavedCopy(id) {
      const target = targets.get(id);
      const previous = saved.get(id);
      if (id !== activeId || !target || !previous || Date.now() - previous.savedAt >= snapshotLifetime) return false;
      try {
        const intent = JSON.parse(browser.sessionStorage.getItem(tabKey));
        return intent?.id === id && intent.name === target.name && intent.version === target.version &&
          intent.scope === scope && browser.history.state?.[tabKey] === target.name;
      } catch { return false; }
    },

    save({ source, working, ...state }, version = null) {
      const target = targets.get(state.id);
      if (!target) return Promise.resolve(false);
      const expectedVersion = version ?? target.version;
      const currentTarget = () => {
        const current = targets.get(state.id);
        return current?.name === target.name ? current : null;
      };
      return enqueue(async () => {
        if (currentTarget()?.version !== expectedVersion) return false;
        const previous = saved.get(state.id);
        if (!version && previous?.version !== expectedVersion) return false;
        const savedAt = Date.now();
        await useDatabase(browser.indexedDB, target.name, async (database) => {
          const transaction = database.transaction(storeName, 'readwrite');
          const done = completed(transaction);
          const store = transaction.objectStore(storeName);
          // Transactions that change the view should not rewrite the file data.
          try {
            if (source !== previous?.source) store.put(source, 'source');
            if (working !== previous?.working) {
              if (working) store.put(working, 'working');
              else store.delete('working');
            }
            store.put({ ...state, savedAt, version: expectedVersion }, 'state');
          } catch (error) {
            transaction.abort();
            await done.catch(() => {});
            throw error;
          }
          await done;
        });
        if (currentTarget()) saved.set(state.id, { source, working, version: expectedVersion, savedAt, drafts: savedPdfDrafts(state) });
        return currentTarget()?.version === expectedVersion;
      });
    },

    clear,
  };
}
