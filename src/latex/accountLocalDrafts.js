import { waitForAccountReadRetry } from '../shared/account-retry.js';
import { watchWorkspaceAccount, workspaceAccountChangeKey } from '../app/workspaceAccount.js';
import { accountApiRequest, accountApiUrl } from './accountEndpoint.js';
import { isCheckpointOwner } from './accountCheckpoint.js';

const identityKey = 'fellowera-latex-draft-account-v1';
const observedOwnerKey = 'fellowera-latex-observed-draft-owner-v1';
const ownerPattern = /^[A-Za-z0-9_-]{43}$/u;
const temporaryDraftAccountStatus = new Set([408, 500, 502, 503, 504]);
const draftAccountFailure = 'Could not confirm the account for this draft.';
export const isLocalDraftOwner = value => typeof value === 'string' && ownerPattern.test(value);

function serviceOrigin() {
  return new URL(accountApiUrl('/api/latex/auth/session'), location.origin).origin;
}

export function localDraftAccountGeneration() {
  try { return localStorage.getItem(workspaceAccountChangeKey) ?? ''; }
  catch { return null; }
}

function observeOwner(owner, generation) {
  try {
    const previous = localStorage.getItem(observedOwnerKey);
    if (previous === owner) return generation;
    if (previous) {
      const next = crypto.randomUUID();
      localStorage.setItem(workspaceAccountChangeKey, next);
      generation = next;
    }
    if (owner) localStorage.setItem(observedOwnerKey, owner);
    else localStorage.removeItem(observedOwnerKey);
  } catch { /* Live account verification does not require browser storage. */ }
  return generation;
}

export const privateRoomDraft = item => isLocalDraftOwner(item?.accountDraftOwner) ||
  Number.isSafeInteger(item?.roomJoinedAt) && item.sharedGuestRoom !== true;

export function allowsLocalDraft(item, account) {
  if (!privateRoomDraft(item)) return true;
  if (item.accountDraftOwner && account?.owner) return account.owner === item.accountDraftOwner;
  return account?.legacy?.has(item.id) === true;
}

export async function readLocalDraftAccount(signal, { retryUnavailable = false, request = fetch } = {}) {
  const change = localDraftAccountGeneration();
  function requireCurrentAccount() {
    signal.throwIfAborted();
    if (change !== localDraftAccountGeneration()) throw new DOMException('The signed-in account changed.', 'AbortError');
  }
  const unavailable = cause => Object.assign(new Error(draftAccountFailure, { cause }), { code: 'draft-account-unavailable' });

  // An opted-in lookup may make one fresh signed retry. The offline draft record grants no access here.
  for (let retries = retryUnavailable === true ? 1 : 0; ; retries--) {
    requireCurrentAccount();
    let response;
    let scope;
    try {
      response = await accountApiRequest(request, '/api/latex/auth/session?include=checkpoint-owner&draft-scope=1', { signal });
      requireCurrentAccount();
      if (response.ok) scope = await response.json();
    } catch (error) {
      requireCurrentAccount();
      if (!(error instanceof TypeError)) throw error;
      if (retries && await waitForAccountReadRetry(null, signal)) continue;
      throw unavailable(error);
    }
    requireCurrentAccount();
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (!temporaryDraftAccountStatus.has(response.status)) throw Object.assign(new Error(draftAccountFailure), { status: response.status });
      if (retries && await waitForAccountReadRetry(response.headers.get('Retry-After'), signal)) continue;
      throw unavailable();
    }

    const { signedIn, checkpointOwner, localDraftOwner } = scope ?? {};
    if (signedIn === false) { observeOwner(null, change); return null; }
    if (signedIn !== true || !isCheckpointOwner(checkpointOwner)) throw new Error(draftAccountFailure);
    const owner = isLocalDraftOwner(localDraftOwner) ? localDraftOwner : null;
    const generation = owner ? observeOwner(owner, change) : change;
    if (generation !== localDraftAccountGeneration()) throw new DOMException('The signed-in account changed.', 'AbortError');
    return { checkpointOwner, owner, generation };
  }
}

export function rememberLocalDraftAccount(account, draft) {
  try {
    const change = localDraftAccountGeneration();
    if (account?.checkpointOwner && account.generation !== change) return;
    const owner = account?.owner;
    const legacy = !owner && account?.legacy?.has(draft) === true;
    if ((!owner && !legacy) || !draft || change === null) sessionStorage.removeItem(identityKey);
    else sessionStorage.setItem(identityKey, JSON.stringify({ owner, legacy, draft, origin: serviceOrigin(), change }));
  } catch { /* An offline reload requires the tab's verified account record. */ }
}

export function offlineLocalDraftAccount(draft) {
  if (!draft) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(identityKey));
    if (saved?.draft !== draft || saved.origin !== serviceOrigin() || saved.change !== localDraftAccountGeneration() ||
        saved.change === null) return null;
    if (isLocalDraftOwner(saved.owner)) return { owner: saved.owner };
    if (saved.legacy === true) return { legacy: new Set([draft]) };
  } catch { /* Ignore unavailable or invalid tab storage. */ }
  return null;
}

export function watchLocalDraftAccount(refresh, invalidate) {
  function accountChanged() {
    invalidate();
    refresh();
  }
  // The verified draft owner can change the storage generation without
  // an explicit sign-in event, even in browsers with a broadcast port.
  return watchWorkspaceAccount(refresh, { onChange: accountChanged, watchStorage: true });
}

export async function verifyLocalDraftRoom(checkpoint, account, signal) {
  if (!account) return null;
  if (checkpoint.getCapability() === undefined) {
    await new Promise((resolve, reject) => {
      const finish = () => {
        stop();
        signal.removeEventListener('abort', finish);
        if (signal.aborted) reject(signal.reason);
        else resolve();
      };
      const stop = checkpoint.subscribe(finish);
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted || checkpoint.getCapability() !== undefined) finish();
    });
  }
  signal.throwIfAborted();
  if (checkpoint.getCapability()?.checkpointOwner !== account.checkpointOwner) {
    throw new Error('The account room session changed.');
  }
  return account.owner;
}
