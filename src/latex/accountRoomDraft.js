import { webLocales } from '../app/web-locales.js';
import { waitForAccountReadRetry } from '../shared/account-retry.js';
import { isCheckpointOwner, isRoomHistoryId } from './accountCheckpoint.js';
import { accountApiRequest, accountApiUrl } from './accountEndpoint.js';
import { readSharedProject, validAccountProject } from './accountProjectSharing.js';
import { canEditAccountRoom } from './accountRoom.js';
import { validLocalId } from './project.js';
import { sha256 } from './reviewExchange.js';

const reloadKey = 'strataLatexLiveDraft';
const projectPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const temporaryResumeStatus = new Set([408, 500, 502, 503, 504]);

const languageChangeKey = 'strata.latex.room-language.v1';

function workbenchLanguage(url) {
  if (url.hash || url.searchParams.size > 1 || url.searchParams.size && !url.searchParams.has('lang')) return null;
  const language = url.searchParams.get('lang');
  return language === null ? '' : webLocales.some(({ id }) => id === language) ? language : null;
}

// Replacing ?lang= in the address bar creates a new history entry. Pass only
// the local draft intent to this tab. Admission still rechecks the signed-in
// owner, project, local edits, and room history before opening a socket.
export function rememberRoomLanguageChange(id) {
  if (!validLocalId(id) || history.state?.[reloadKey] !== id) return;
  const url = new URL(location.href);
  const lang = workbenchLanguage(url);
  if (lang === null) return;
  try { sessionStorage.setItem(languageChangeKey, JSON.stringify({ id, path: url.pathname, lang, at: Date.now() })); }
  catch { /* Regular reloads still use history state. */ }
}

export function accountRoomReloadDraft() {
  const id = history.state?.[reloadKey];
  const navigation = performance.getEntriesByType?.('navigation')?.[0]?.type;
  let change;
  try {
    const stored = sessionStorage.getItem(languageChangeKey);
    if (stored) {
      sessionStorage.removeItem(languageChangeKey);
      change = JSON.parse(stored);
    }
  } catch { /* Storage can be unavailable. */ }
  if (navigation === 'reload' && validLocalId(id)) return id;
  if (id != null || !validLocalId(change?.id) || !Number.isFinite(change.at) ||
      change.at > Date.now() || Date.now() - change.at > 120_000) return null;
  const url = new URL(location.href);
  const lang = workbenchLanguage(url);
  if (url.pathname !== change.path || lang === null) return null;
  if (navigation === 'navigate' && change.lang !== lang || navigation === 'reload' && change.lang === lang) return change.id;
  return null;
}

export function isCurrentRoomReload(id) {
  return validLocalId(id) && history.state?.[reloadKey] === id;
}

export function rememberAccountRoomReload(id, { consumeAccountEntry = false } = {}) {
  let address;
  if (consumeAccountEntry && validLocalId(id)) {
    const url = new URL(location.href);
    const views = url.searchParams.getAll('view');
    if (!url.hash && views.length === 1 && views[0] === 'account') {
      url.searchParams.delete('view');
      address = url.href;
    }
  }
  if (!address && (history.state?.[reloadKey] ?? null) === id) return;
  replaceReload(id, address);
}

export function clearAccountRoomReloadFor(id) {
  if (isCurrentRoomReload(id)) replaceReload(null);
}

function replaceReload(value, address) {
  const state = { ...history.state };
  if (value) state[reloadKey] = value;
  else delete state[reloadKey];
  try { history.replaceState(state, '', address); return true; }
  catch { return false; }
}

function validPauseMarker(value) {
  if (value?.mode !== 'idle-pause' || value.version !== 1 || !validLocalId(value.id) ||
      typeof value.projectId !== 'string' || !projectPattern.test(value.projectId) ||
      !isRoomHistoryId(value.roomEpoch) || !isRoomHistoryId(value.offerId) ||
      !Number.isSafeInteger(value.generation) || value.generation < 0 || !Number.isSafeInteger(value.revision) || value.revision < 1) return false;
  return true;
}

function readPauseMarker() {
  const value = history.state?.[reloadKey];
  return validPauseMarker(value) ? value : null;
}

export function accountRoomPausedDraft() {
  return performance.getEntriesByType?.('navigation')?.[0]?.type === 'reload' ? readPauseMarker() : null;
}

export function isCurrentAccountRoomPause(marker) {
  const current = readPauseMarker();
  return Boolean(current && marker && current.id === marker.id && current.projectId === marker.projectId && current.roomEpoch === marker.roomEpoch &&
    current.offerId === marker.offerId && current.generation === marker.generation && current.revision === marker.revision);
}

export async function accountRoomBinding(projectId, { checkpointOwner, historyId }) {
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(projectId) ||
      !isCheckpointOwner(checkpointOwner) || !isRoomHistoryId(historyId)) return null;
  const origin = new URL(accountApiUrl('/api/latex/rooms'), location.origin).origin;
  const ownerDigest = await sha256(new TextEncoder().encode(checkpointOwner));
  return { origin, projectId, ownerDigest, historyId };
}

export async function accountRoomMatchesSession(binding, owner) {
  const expected = await accountRoomBinding(binding?.projectId, { checkpointOwner: owner, historyId: binding?.historyId });
  return Boolean(expected && binding.origin === expected.origin && binding.ownerDigest === expected.ownerDigest);
}

function unavailableRoomResume(cause, status = cause?.status, retryAfter) {
  return Object.assign(new Error('Could not verify the room for this local draft.', { cause }), { code: 'room-resume-unavailable', status, retryAfter });
}

export async function readAccountRoomDraftTarget(draft, signal, { minimumRevision = 0, retryTransient = false, request = fetch } = {}) {
  signal.throwIfAborted();
  const binding = await draft.readAccountRoom();
  signal.throwIfAborted();
  if (!binding) return null;

  async function readTarget() {
    const response = await accountApiRequest(request, '/api/latex/auth/session?include=checkpoint-owner', { signal });
    signal.throwIfAborted();
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) return null;
      throw unavailableRoomResume(undefined, response.status, response.headers.get('Retry-After'));
    }
    const scope = await response.json();
    signal.throwIfAborted();
    if (scope?.signedIn === false) return null;
    if (scope?.signedIn !== true || !isCheckpointOwner(scope.checkpointOwner)) throw unavailableRoomResume();
    const matches = await accountRoomMatchesSession(binding, scope.checkpointOwner);
    signal.throwIfAborted();
    if (!matches) return null;
    const project = await readSharedProject(binding.projectId, signal, request);
    signal.throwIfAborted();
    if (!validAccountProject(project) || project.id !== binding.projectId || project.format !== 'yjs-v1' ||
        !canEditAccountRoom(project.role) || project.sharedAccess === true || project.revision < minimumRevision) return null;
    return { project, checkpointOwner: scope.checkpointOwner, historyId: binding.historyId };
  }

  // Repeat only the read-only preflight. A new attempt verifies the named session again before reading the project.
  for (let retries = retryTransient === true ? 1 : 0; ; retries--) {
    try { return await readTarget(); }
    catch (error) {
      signal.throwIfAborted();
      const retryable = error instanceof TypeError || temporaryResumeStatus.has(error?.status);
      if (retryable && retries && await waitForAccountReadRetry(error.retryAfter, signal)) continue;
      if (error?.code === 'room-resume-unavailable') throw error;
      if (retryable || error instanceof SyntaxError || error?.status === 429 || error?.status >= 500) throw unavailableRoomResume(error);
      throw error;
    }
  }
}

export function createAccountRoomIdleDraft(session, canPark) {
  if (typeof canPark !== 'function') throw new TypeError('An idle draft requires a local activity check.');
  const available = () => session.persistent && validLocalId(session.id) && !session.doc.isDestroyed && session.draft?.snapshot() === 'saved';

  async function matchesBinding({ proof, projectId, signal }) {
    if (!available()) return false;
    const binding = await session.readAccountRoom();
    signal.throwIfAborted();
    return binding?.projectId === projectId && binding.historyId === proof.historyId &&
      await accountRoomMatchesSession(binding, proof.checkpointOwner) && available() && !signal.aborted;
  }

  function belongsToOffer(marker, offer, projectId) {
    return marker?.id === session.id && marker.projectId === projectId && marker.roomEpoch === offer.roomEpoch &&
      marker.offerId === offer.offerId && marker.generation === offer.generation;
  }

  return {
    async prepare(context) {
      const { offer, projectId, revision, signal } = context;
      if (!canPark() || !await matchesBinding(context) || !canPark() || signal.aborted || history.state?.[reloadKey] !== session.id) return null;
      const marker = { mode: 'idle-pause', version: 1, id: session.id, projectId, roomEpoch: offer.roomEpoch, offerId: offer.offerId,
        generation: offer.generation, revision };
      if (!validPauseMarker(marker) || !replaceReload(marker) || !belongsToOffer(readPauseMarker(), offer, projectId)) return null;
      return () => { if (belongsToOffer(readPauseMarker(), offer, projectId)) replaceReload(session.id); };
    },
    async canResume(context) {
      return belongsToOffer(readPauseMarker(), context.offer, context.projectId) && await matchesBinding(context) &&
        belongsToOffer(readPauseMarker(), context.offer, context.projectId);
    },
  };
}
