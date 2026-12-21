import * as Y from 'yjs';
import { clearDocument } from 'y-indexeddb';
import { createDraftStorage, estimateDraftBytes, readDraftMetadata } from './draftStorage.js';
import { engines, fileSize, newId, projectMaps, projectPath, putProject, snapshot, texFile, validLocalId } from './project.js';
import { templateProject } from './templates.js';
import { addRecoveryPoint, retainSnapshots, versionEvidenceBytes } from './versionRecovery.js';
import { retainReviewRecords, reviewRecordName } from './reviewRecordHistory.js';
import { normalizePdfReadingView } from './pdfReadingView.js';
import { writeWorksheetBindings } from './worksheetBindings.js';

const catalogKey = 'strata.latex.projects.v1';
const modifiedPrefix = 'strata.latex.modified.v1/';
const lastKey = 'strata.latex.last.v1';
const projectViewKey = 'strata.latex.view.v2';
const pdfReadingLimit = 50;
const folderDeviceKey = 'strata.latex.folder-device.v1';
const folderLinkKey = 'linked-folder';
const reviewEvidenceKey = 'manuscript-evidence';
const worksheetEvidenceKey = 'worksheet-page-evidence';
const worksheetEvidenceLimit = 64;
const worksheetEvidenceBytes = 1024 * 1024;
const cloudCopyRevisionKey = 'cloud-copy-revision';
const roomBaseKey = 'before-room-interruption';
const accountRoomKey = 'account-room-session';
const biberDraftOutputKey = 'biber-output-v1';
const retainedPreviewKey = 'last-compiled-preview-v1';
const database = (id) => 'strata-latex/' + id;
const reviewComparisonKey = (id) => 'review-comparison/' + id;
const automaticTrialKey = (id) => 'strata.latex.automatic-trial.v1/' + id;
const roomKey = (id) => 'strata.latex.room.v1/' + id;
const commandRecentsKey = (id) => 'strata.latex.command-recents.v1/' + id;
const sourceFoldsKey = (id) => 'strata.latex.source-folds.v1/' + id;
export const validId = validLocalId;
export const accountProjectsEnabled = typeof __STRATA_LATEX_ACCOUNT_PREVIEW__ !== 'undefined' && __STRATA_LATEX_ACCOUNT_PREVIEW__ ||
  typeof __STRATA_FELLOWERA_PUBLIC_ACCOUNT__ !== 'undefined' && __STRATA_FELLOWERA_PUBLIC_ACCOUNT__;
export const liveRoomsEnabled = !accountProjectsEnabled && (typeof __STRATA_PUBLIC_RELEASE__ === 'undefined' || !__STRATA_PUBLIC_RELEASE__);

function storageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function storageSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function localFolderDevice() {
  const saved = storageGet(folderDeviceKey);
  if (validLocalId(saved)) return saved;
  const id = newId();
  storageSet(folderDeviceKey, id);
  return id;
}

export function projects() {
  try { return JSON.parse(storageGet(catalogKey) || '[]').filter((item) => validId(item.id) && typeof item.title === 'string'); }
  catch { return []; }
}

export async function localProjectBytes(id, signal) {
  if (validId(id)) return estimateDraftBytes(database(id), signal);
}

export function localProjectModified(id) {
  const saved = Number(storageGet(modifiedPrefix + id));
  if (Number.isSafeInteger(saved) && saved > 0 && saved <= 8.64e15) return new Date(saved);
}

// Only successful draft writes count. A separate clock per project avoids
// rewriting the whole catalog or changing the active draft in another tab.
function recordDraftChanges(id, draft) {
  let previous = draft.snapshot();
  let recordedSecond;
  draft.subscribe(() => {
    const state = draft.snapshot();
    if (state === 'saved' && (previous === 'saving' || previous === 'retrying')) {
      const now = Date.now();
      const second = Math.floor(now / 1000);
      if (second !== recordedSecond && storageSet(modifiedPrefix + id, String(now))) recordedSecond = second;
    }
    previous = state;
  });
}

export function watchProjectCatalog(update) {
  const change = ({ key }) => { if (key === catalogKey || key === null || key.startsWith(modifiedPrefix)) update(); };
  window.addEventListener('storage', change);
  return () => window.removeEventListener('storage', change);
}

export function lastProject() {
  let activeDraft;
  try { activeDraft = sessionStorage.getItem(lastKey); } catch { /* The shared catalog still works. */ }
  const catalog = projects();
  return [activeDraft, storageGet(lastKey)].find((id) => catalog.some((item) => item.id === id)) ?? null;
}

export function rememberProject(id, title, joinedAccountRoom = false, { accountDraftOwner, sharedGuestRoom, sharedLinkCopy, importOrigin } = {}) {
  const items = projects();
  const previous = items.find((item) => item.id === id);
  const roomJoinedAt = previous?.roomJoinedAt ?? (joinedAccountRoom ? Date.now() : null);
  const owner = previous?.accountDraftOwner ?? accountDraftOwner;
  const guest = !owner && (previous?.sharedGuestRoom === true || sharedGuestRoom === true);
  const fromOverleaf = previous?.importOrigin === 'overleaf' || importOrigin === 'overleaf';
  const fromSharedLink = previous?.sharedLinkCopy === true || sharedLinkCopy === true;
  const item = { id, title, ...(Number.isSafeInteger(roomJoinedAt) && { roomJoinedAt }),
    ...(owner && { accountDraftOwner: owner }), ...(guest && { sharedGuestRoom: true }), ...(fromOverleaf && { importOrigin: 'overleaf' }),
    ...(fromSharedLink && { sharedLinkCopy: true }) };
  const saved = storageSet(catalogKey, JSON.stringify([item, ...items.filter((entry) => entry.id !== id)])) && storageSet(lastKey, id);
  if (saved) try { sessionStorage.setItem(lastKey, id); } catch { /* Use the browser-wide preference. */ }
  return saved;
}

export function readProjectAccountRoom(id) {
  return validId(id) ? readDraftMetadata(database(id), accountRoomKey) : Promise.resolve(null);
}

export function assignLegacyAccountDraftOwner(id, owner) {
  const items = projects();
  const target = items.find(item => item.id === id);
  if (!target || target.accountDraftOwner || target.sharedGuestRoom || !Number.isSafeInteger(target.roomJoinedAt)) return false;
  return storageSet(catalogKey, JSON.stringify(items.map(item => item === target ? { ...item, accountDraftOwner: owner } : item)));
}

export function automaticTrialPreference(id) {
  try {
    const trial = JSON.parse(storageGet(automaticTrialKey(id)));
    if (trial && typeof trial.path === 'string' && projectPath(trial.path) === trial.path &&
      texFile(trial.path) && engines.includes(trial.engine)) return trial;
  } catch { /* Ignore an unreadable preference. */ }
  return null;
}

export function rememberAutomaticTrial(id, trial) {
  if (trial) storageSet(automaticTrialKey(id), JSON.stringify(trial));
  else try { localStorage.removeItem(automaticTrialKey(id)); } catch { /* Storage can be unavailable. */ }
}

export function rememberedRoom(id) {
  if (!liveRoomsEnabled) return null;
  try {
    const room = JSON.parse(storageGet(roomKey(id)));
    if (typeof room?.server === 'string' && typeof room.name === 'string') return room;
  } catch { /* Ignore an unreadable local connection. */ }
  return null;
}

export function rememberRoom(id, room) {
  if (room) return storageSet(roomKey(id), JSON.stringify({ server: room.server, name: room.name.trim().slice(0, 48) }));
  try { localStorage.removeItem(roomKey(id)); return true; } catch { return false; }
}

export function readCommandRecents(id) {
  const encoded = storageGet(commandRecentsKey(id));
  if (!encoded || encoded.length > 8192) return null;
  try {
    const saved = JSON.parse(encoded);
    if (Array.isArray(saved)) return saved.filter((item) => typeof item === 'string' && item.length <= 1024).slice(0, 5);
  } catch { /* A corrupted preference can be replaced on the next command. */ }
  return null;
}

export function saveCommandRecents(id, recent) {
  storageSet(commandRecentsKey(id), JSON.stringify(recent));
}

function readProjectFolds(id) {
  try {
    const saved = JSON.parse(storageGet(sourceFoldsKey(id)));
    if (Array.isArray(saved)) return new Map(saved.filter(entry => Array.isArray(entry) && Array.isArray(entry[1])));
  } catch { /* Invalid local view settings can be replaced on the next fold. */ }
  return new Map();
}

export function readSourceFolds(id, path) {
  return readProjectFolds(id).get(path) ?? [];
}

export function saveSourceFolds(id, path, folds) {
  const project = readProjectFolds(id);
  if (folds.length) project.set(path, folds);
  else project.delete(path);
  if (project.size) return storageSet(sourceFoldsKey(id), JSON.stringify([...project]));
  try { localStorage.removeItem(sourceFoldsKey(id)); return true; } catch { return false; }
}

function readProjectViews(serialized = storageGet(projectViewKey)) {
  try {
    const saved = JSON.parse(serialized);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const positions = saved.pdfZoomByProject;
      return { ...saved, pdfZoomByProject: positions && typeof positions === 'object' && !Array.isArray(positions) ? positions : {} };
    }
  } catch { /* An unreadable view never changes a project. */ }
  return {};
}

export function readPdfReadingView(id) {
  if (!validId(id) || !projects().some(project => project.id === id)) return null;
  return normalizePdfReadingView(readProjectViews().pdfZoomByProject?.[id]);
}

export function rememberPdfReadingView(id, position) {
  const view = normalizePdfReadingView(position);
  if (!validId(id) || !view) return;
  const openable = new Set(projects().map(project => project.id));
  if (!openable.has(id)) return;
  const previous = storageGet(projectViewKey);
  const preferences = readProjectViews(previous);
  const records = new Map();
  for (const [key, value] of Object.entries(preferences.pdfZoomByProject ?? {}).slice(-pdfReadingLimit)) {
    if (key === id || !openable.has(key)) continue;
    const valid = normalizePdfReadingView(value);
    if (valid) records.set(key, valid);
  }
  records.set(id, view);
  const next = JSON.stringify({
    ...preferences, pdfZoomByProject: Object.fromEntries([...records].slice(-pdfReadingLimit)),
  });
  if (next !== previous) storageSet(projectViewKey, next);
}

function forgetPdfReadingView(id) {
  if (!validId(id)) return;
  const preferences = readProjectViews();
  if (!Object.hasOwn(preferences.pdfZoomByProject ?? {}, id)) return;
  delete preferences.pdfZoomByProject[id];
  storageSet(projectViewKey, JSON.stringify(preferences));
}

export async function forgetProject(id) {
  await clearDocument(database(id));
  try { localStorage.removeItem(modifiedPrefix + id); } catch { /* Storage may be unavailable. */ }
  rememberAutomaticTrial(id, null);
  rememberRoom(id, null);
  try { localStorage.removeItem(commandRecentsKey(id)); } catch { /* Storage may be unavailable. */ }
  try { localStorage.removeItem(sourceFoldsKey(id)); } catch { /* Storage may be unavailable. */ }
  storageSet(catalogKey, JSON.stringify(projects().filter((item) => item.id !== id)));
  forgetPdfReadingView(id);
  if (storageGet(lastKey) === id) storageSet(lastKey, '');
}

const validCloudCopyRevision = (revision) => Number.isSafeInteger(revision) && revision > 0;

export async function createSession(id, data, options) {
  // An existing draft, room or import with stored metadata must load before opening.
  const canOpenBeforeStorage = id === undefined && data && !data.manuscriptEvidence &&
    typeof data.folderName !== 'string' && !options?.cloudCopyRevision;
  if (id === undefined) id = newId();
  if (!validId(id)) throw new Error('This project identifier is invalid.');
  const doc = new Y.Doc();
  let persistence;
  let persistent = false;
  let deadline;
  let abortWaiting;
  const waitSignal = options?.waitSignal;
  try {
    if ('indexedDB' in globalThis) {
      persistence = createDraftStorage(database(id), doc, options);
      await Promise.race([
        persistence.ready,
        new Promise((resolve, reject) => {
          if (canOpenBeforeStorage) deadline = setTimeout(resolve, 3000);
          else if (waitSignal) {
            abortWaiting = () => reject(waitSignal.reason);
            if (waitSignal.aborted) abortWaiting();
            else waitSignal.addEventListener('abort', abortWaiting, { once: true });
          } else deadline = setTimeout(() => reject(new Error('Local project storage did not open.')), 15_000);
        }),
      ]);
      persistent = true;
    }
  } catch {
    persistence?.close();
    persistence = null;
  } finally {
    clearTimeout(deadline);
    if (abortWaiting) waitSignal.removeEventListener('abort', abortWaiting);
  }
  if (persistence) recordDraftChanges(id, persistence.draft);
  const sizeOf = (entry) => Object.values(entry.files).reduce((size, data) => size + fileSize(data), versionEvidenceBytes(entry));
  async function readHistory(key) {
    if (!persistence) throw new Error('Local project storage is unavailable.');
    return await persistence.get(key) || [];
  }
  async function updateHistory(key, changes, storeRelated) {
    await persistence?.ready;
    return new Promise((resolve, reject) => {
      if (!persistence?.db) throw new Error('Local project storage is unavailable.');
      // Keep the existing custom store's read, write and commit in one transaction.
      const transaction = persistence.db.transaction('custom', 'readwrite');
      const store = transaction.objectStore('custom');
      let next;
      let failure;
      transaction.oncomplete = () => resolve(next);
      transaction.onabort = () => reject(failure || transaction.error || new Error('Local version storage was interrupted.'));
      const read = store.get(key);
      read.onsuccess = () => {
        try {
          const previous = read.result || [];
          next = changes(previous);
          if (next !== previous) {
            store.put(next, key);
            storeRelated?.(store, previous, next);
          }
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
    });
  }
  // Only an opaque, device-scoped ID travels with Yjs or its shared undo.
  // Folder names and disk snapshots belong to the browser's local storage.
  const folderPointers = doc.getMap('folderBaselines');
  let device;
  let transientFolders = [];
  let activeFolderLink;
  const folderDevice = () => device ??= localFolderDevice();
  const folderBaselineId = () => folderPointers.get(folderDevice());
  const folderBaselineChange = (baseline) => ({
    types: [folderPointers], apply: () => folderPointers.set(folderDevice(), baseline),
  });
  async function readFolderLink() {
    const record = await persistence?.get(folderLinkKey);
    if (!validLocalId(record?.id) || record.handle?.kind !== 'directory') activeFolderLink = null;
    else if (activeFolderLink?.id !== record.id) activeFolderLink = record;
    // Keep the live handle for this session as well as its serialized locator.
    return activeFolderLink;
  }
  async function changeFolderLink(expectedId, handle, sameDirectory = false) {
    activeFolderLink = await updateHistory(folderLinkKey, (previous) => {
      if ((previous.id ?? null) !== expectedId) {
        throw Object.assign(new Error('This folder connection changed in another tab.'), { code: 'folder-link-changed' });
      }
      return handle ? { id: sameDirectory && previous.id ? previous.id : newId(), handle } : null;
    });
    return activeFolderLink;
  }
  async function saveFolderBaseline(folder) {
    const entry = { ...folder, id: newId() };
    const current = folderBaselineId();
    const insert = (entries) => {
      const next = retainSnapshots([entry, ...entries], 8, 192 * 1024 * 1024, entries.find(({ id }) => id === current));
      if (!next.some(({ id }) => id === entry.id)) throw new Error('The browser could not retain the current and new folder snapshots.');
      return next;
    };
    if (persistence) await updateHistory('folder-baselines', insert);
    else transientFolders = insert(transientFolders);
    return entry.id;
  }
  let cloudCopyRevision;
  let reviewEvidence = [];
  let reviewEvidenceUnavailable = data?.reviewEvidenceUnavailable === true;
  const { settings, files } = projectMaps(doc);
  if (data && !settings.has('main')) {
    doc.transact(() => {
      putProject(doc, data);
      if (data.worksheetBindings) writeWorksheetBindings(doc, data.worksheetBindings, data.files);
    });
    if (validCloudCopyRevision(options?.cloudCopyRevision)) {
      cloudCopyRevision = options.cloudCopyRevision;
      try { await persistence?.set(cloudCopyRevisionKey, cloudCopyRevision); }
      catch { /* The open copy still has its verified source revision. */ }
    }
    if (data.manuscriptEvidence) {
      try {
        const { restoreReviewEvidence } = await import('./review-evidence-archive.js');
        reviewEvidence = await restoreReviewEvidence(data.manuscriptEvidence, doc, files);
        await persistence?.set(reviewEvidenceKey, reviewEvidence);
      } catch { reviewEvidenceUnavailable = true; }
    }
    if (typeof data.folderName === 'string') {
      try {
        const baseline = await saveFolderBaseline({ name: data.folderName, files: data.files });
        folderBaselineChange(baseline).apply();
      } catch { /* The imported project can still be compared without a stored base. */ }
    }
  } else if (persistence) {
    try { reviewEvidence = await persistence.get(reviewEvidenceKey) || []; }
    catch { reviewEvidenceUnavailable = true; }
    try {
      const revision = await persistence.get(cloudCopyRevisionKey);
      if (validCloudCopyRevision(revision)) cloudCopyRevision = revision;
    } catch { /* A local draft can still open without its provenance. */ }
  }
  let roomBase;
  if (persistence && rememberedRoom(id)) {
    try { roomBase = await persistence.get(roomBaseKey); }
    catch { /* The previous draft can still be saved when the room returns. */ }
  }
  return {
    id, doc, cloudCopyRevision, reviewEvidence, reviewEvidenceUnavailable, roomBase, persistent, draft: persistence?.draft, close: () => doc.destroy(),
    bibliographyCache: persistence && {
      read: () => persistence.get(biberDraftOutputKey),
      write: (entry) => persistence.set(biberDraftOutputKey, entry),
    },
    retainedPreview: persistence && {
      read: () => persistence.get(retainedPreviewKey),
      write: (entry, signal) => persistence.retainLatest(retainedPreviewKey, entry, signal),
    },
    folderBaselineId, folderBaselineChange, saveFolderBaseline,
    readFolderLink, changeFolderLink,
    removeReviewEvidence: (id) => persistence && updateHistory(reviewEvidenceKey, (notes) => notes.filter((note) => note.id !== id)),
    readWorksheetEvidence: (scope) => persistence ? readHistory(worksheetEvidenceKey).then((entries) =>
      entries.filter((entry) => entry.scope === scope)) : Promise.resolve([]),
    saveWorksheetEvidence: (entry) => persistence && updateHistory(worksheetEvidenceKey, (entries) => {
      const encoder = new TextEncoder();
      let bytes = 2 + encoder.encode(JSON.stringify(entry)).length;
      if (bytes > worksheetEvidenceBytes) throw new Error('Worksheet evidence is too large for local storage.');
      const next = [entry];
      for (const prior of entries) {
        if (prior.scope === entry.scope && prior.key === entry.key) continue;
        bytes += 1 + encoder.encode(JSON.stringify(prior)).length;
        if (bytes > worksheetEvidenceBytes || next.length >= worksheetEvidenceLimit) break;
        next.push(prior);
      }
      return next;
    }),
    removeWorksheetEvidence: (scope, id) => persistence && updateHistory(worksheetEvidenceKey, (entries) => {
      const remaining = entries.filter((entry) => entry.scope !== scope || entry.note.id !== id);
      return remaining.length === entries.length ? entries : remaining;
    }),
    async readFolderBaseline(baseline) {
      if (!validLocalId(baseline)) return null;
      const values = persistence ? await readHistory('folder-baselines') : transientFolders;
      return values.find(({ id }) => id === baseline) || null;
    },
    readVersions: () => readHistory('versions'),
    readRecovery: () => readHistory('recovery'),
    saveRoomBase: (base) => base ? persistence?.set(roomBaseKey, base) : persistence?.del(roomBaseKey),
    readAccountRoom: () => persistence?.get(accountRoomKey),
    rememberAccountRoom(binding, signal) {
      if (!binding || signal.aborted || doc.isDestroyed || persistence?.draft.snapshot() === 'deleted') return;
      return persistence?.set(accountRoomKey, binding, signal);
    },
    acknowledgeRoomOverlap: (id) => updateHistory('recovery', (entries) => entries.map((entry) =>
      entry.id === id ? { ...entry, roomOverlapReviewed: true } : entry)),
    readReviewRequests: () => readHistory('review-requests'),
    readReviewRecords: () => readHistory('review-records'),
    async readReviewComparison(id) {
      if (!persistence || !validId(id)) throw new Error('Local review comparison storage is unavailable.');
      return await persistence.get(reviewComparisonKey(id));
    },
    saveReviewRecord: (entry, comparison) => updateHistory('review-records',
      (entries) => retainReviewRecords(entries, entry, comparison),
      (store, previous, next) => {
        const kept = new Set(next.filter(({ comparisonBytes }) => comparisonBytes !== undefined).map(({ id }) => id));
        for (const { id, comparisonBytes } of previous) {
          if (comparisonBytes !== undefined && !kept.has(id)) store.delete(reviewComparisonKey(id));
        }
        if (comparison && kept.has(entry.id)) store.put(comparison, reviewComparisonKey(entry.id));
      }),
    renameReviewRecord: (id, value) => updateHistory('review-records', (entries) => {
      if (!entries.some((item) => item.id === id)) throw new Error('This review record is no longer in local history.');
      const name = reviewRecordName(value);
      return entries.map((entry) => entry.id === id ? { ...entry, name } : entry);
    }),
    saveReviewRequest: (entry) => updateHistory('review-requests',
      (entries) => retainSnapshots([entry, ...entries], 8, 192 * 1024 * 1024)),
    saveRecovery: (entry) => updateHistory('recovery', (entries) => addRecoveryPoint(entries, entry)),
    saveVersion: (entry) => updateHistory('versions', (versions) => {
      if (versions.length >= 8 || versions.reduce((size, old) => size + sizeOf(old), sizeOf(entry)) > 160 * 1024 * 1024) {
        throw new Error('Local versions keep up to eight snapshots totaling 160 MiB. Download and remove an older version first.');
      }
      return [entry, ...versions];
    }),
    deleteVersion: (id) => updateHistory('versions', (versions) => {
      const remaining = versions.filter((entry) => entry.id !== id);
      return remaining.length === versions.length ? versions : remaining;
    }),
  };
}

export function projectTemplate(kind, title) {
  return templateProject(kind, title);
}
