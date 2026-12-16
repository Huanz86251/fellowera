import { accountApiRequest, accountApiUrl } from '../shared/account-api.js';
import { accountRetryAt } from '../shared/account-retry.js';
import { normalizeDigits } from '../shared/locale-number.js';

export const publicAccountEnabled = typeof __STRATA_FELLOWERA_PUBLIC_ACCOUNT__ !== 'undefined' && __STRATA_FELLOWERA_PUBLIC_ACCOUNT__;
export const workspaceAccountEnabled = publicAccountEnabled ||
  typeof __STRATA_LATEX_ACCOUNT_PREVIEW__ !== 'undefined' && __STRATA_LATEX_ACCOUNT_PREVIEW__;
const auth = '/api/latex/auth';
const channelName = 'fellowera-account-session';
export const workspaceAccountChangeKey = 'fellowera-account-change-v1';
const credentialListeners = new Set();
let credentialRequest = false;

function setCredentialRequest(pending) {
  credentialRequest = pending;
  for (const listener of credentialListeners) listener();
}

export const workspaceAuthentication = {
  pending: () => credentialRequest,
  subscribe(listener) {
    credentialListeners.add(listener);
    return () => credentialListeners.delete(listener);
  },
  begin() {
    if (credentialRequest) return false;
    setCredentialRequest(true);
    return true;
  },
  end() { setCredentialRequest(false); },
};

export function workspaceEmailVerificationCode(value) {
  if (typeof value !== 'string' || !/^\p{Nd}{8}$/u.test(value)) return null;
  const normalized = normalizeDigits(value);
  return /^[0-9]{8}$/u.test(normalized) ? normalized : null;
}

export function workspaceSignInOptions(session) {
  const turnstileSiteKey = session?.emailEnabled === true && typeof session.turnstileSiteKey === 'string' &&
    /^[A-Za-z0-9_-]{1,200}$/u.test(session.turnstileSiteKey) ? session.turnstileSiteKey : '';
  const emailEnabled = Boolean(turnstileSiteKey);
  return { emailEnabled, turnstileSiteKey, passwordEnabled: emailEnabled && session.passwordEnabled === true };
}

export function accountPagePath() {
  const url = new URL(window.location.href);
  url.searchParams.delete('account-status');
  return url.pathname + url.search;
}

export function accountGoogleHref(locale) {
  const query = new URLSearchParams({ lang: locale.base, locale: locale.id, return: accountPagePath(), select: 'account' });
  return accountApiUrl(auth + '/login?' + query);
}

export function accountProjectsHref(locale, view = 'account') {
  const path = publicAccountEnabled ? '/latex/' : '/latex-pilot/';
  return path + '?' + new URLSearchParams({ view, lang: locale.id });
}

// Share one port across this page. A BroadcastChannel excludes the sending
// port, so only other pages receive the message after our synchronous event.
const storageOnlyPrefix = 'storage:';
let accountChannel;
let channelUsers = 0;

function openAccountChannel() {
  if (typeof BroadcastChannel === 'undefined') return;
  try { return new BroadcastChannel(channelName); }
  catch { /* Some browser contexts expose the API but disallow opening it. */ }
}

export function announceWorkspaceAccount(source = null) {
  const channel = accountChannel ?? openAccountChannel();
  let marker;
  try {
    const value = (channel ? '' : storageOnlyPrefix) + crypto.randomUUID();
    localStorage.setItem(workspaceAccountChangeKey, value);
    marker = value;
  } catch { /* Account changes can still reach live tabs and windows. */ }
  // A local listener may unmount the last watcher and close the port.
  try { channel?.postMessage(marker && source === null ? { accountChange: marker } : source); }
  finally {
    if (channel && channel !== accountChannel) channel.close();
    window.dispatchEvent(source === null ? new Event(channelName) : new CustomEvent(channelName, { detail: source }));
  }
}

export function restoredOfflineDocument() {
  return performance.getEntriesByType('navigation')[0]?.serverTiming?.some(({ name }) => name === 'fellowera-offline-document') === true;
}

export function watchWorkspaceAccountChanges(refresh, { watchStorage = false } = {}) {
  // Drafts also observe storage-only owner changes. Pair the two deliveries
  // of this exact change in either order, without delaying a new sign-out.
  accountChannel ??= openAccountChannel();
  const channel = accountChannel;
  const pending = watchStorage && channel ? new Map() : null;
  const notify = event => {
    if (pending) {
      const marker = event.type === 'storage' ? event.newValue : event.data?.accountChange;
      if (typeof marker === 'string' && marker && !marker.startsWith(storageOnlyPrefix)) {
        const first = pending.get(marker);
        if (first && first !== event.type) {
          pending.delete(marker);
          return;
        }
        // A storage-only owner update may never have a matching broadcast.
        // Forget old pairs under pressure. An extra read is always safe.
        if (pending.size >= 16) pending.delete(pending.keys().next().value);
        pending.set(marker, event.type);
      }
    }
    refresh(event);
  };
  // Other tabs receive a random change marker even without a broadcast
  // port. Recheck the session without treating the marker as an identity.
  const storageChanged = event => {
    if (event.key !== workspaceAccountChangeKey && event.key !== null) return;
    if (!channel || watchStorage || event.newValue?.startsWith(storageOnlyPrefix)) notify(event);
  };
  window.addEventListener('storage', storageChanged);
  if (channel) {
    channelUsers++;
    channel.addEventListener('message', notify);
  }
  window.addEventListener(channelName, notify);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    window.removeEventListener(channelName, notify);
    window.removeEventListener('storage', storageChanged);
    if (!channel) return;
    channel.removeEventListener('message', notify);
    if (--channelUsers === 0) {
      channel.close();
      accountChannel = undefined;
    }
  };
}

export function watchWorkspaceAccount(refresh, { onChange = refresh, watchStorage } = {}) {
  const stopChanges = watchWorkspaceAccountChanges(onChange, { watchStorage });
  const foreground = () => { if (document.visibilityState !== 'hidden') refresh(); };
  window.addEventListener('focus', foreground);
  window.addEventListener('pageshow', foreground);
  document.addEventListener('visibilitychange', foreground);
  return () => {
    stopChanges();
    window.removeEventListener('focus', foreground);
    window.removeEventListener('pageshow', foreground);
    document.removeEventListener('visibilitychange', foreground);
  };
}

export async function workspaceAccountRequest(path, { body, method, signal } = {}) {
  const response = await accountApiRequest(fetch, auth + path, {
    method: method ?? (body ? 'POST' : 'GET'), signal: signal ?? AbortSignal.timeout(12_000),
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (response.status === 204) return null;
  const receivedAt = Date.now();
  const result = await response.json().catch(() => null);
  const retryAt = accountRetryAt(response.headers.get('retry-after'), receivedAt) ??
    accountRetryAt(result?.retryAfterSeconds, receivedAt);
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.error ?? 'account-unavailable'), {
      code: result?.error ?? 'account-unavailable', status: response.status,
      retryAfter: retryAt === undefined ? 0 : (retryAt - receivedAt) / 1000, retryAt,
    });
  }
  if (path === '/email/start') return { ...result, retryAt: accountRetryAt(result.mailCooldownSeconds, receivedAt) ?? retryAt };
  return result;
}
