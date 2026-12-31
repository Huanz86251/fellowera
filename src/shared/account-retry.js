import { accountApiRequest } from './account-api.js';
import copy from './account-retry-copy.json' with { type: 'json' };
import readCopy from './account-read-retry-copy.json' with { type: 'json' };

const unavailable = new Set([502, 503, 504]);
const maximumRetryDelay = 5_000;

export function accountReadRetryDelay(hint, maximum = maximumRetryDelay) {
  if (!hint) return 0;
  const delay = /^\d+$/u.test(hint) ? Number(hint) * 1000 : Math.max(0, Date.parse(hint) - Date.now());
  return Number.isFinite(delay) && delay <= maximum ? delay : undefined;
}

function waitForRetry(delay, signal) {
  signal?.throwIfAborted();
  if (!delay) return;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, delay);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

// A draft retry must restart the whole signed read, including its session check.
// Stagger recovering tabs and let the existing recovery UI handle longer outages.
export async function waitForAccountReadRetry(hint, signal, minimum = 150) {
  const delay = accountReadRetryDelay(hint);
  if (delay === undefined) return false;
  const staggered = Math.max(minimum, delay) + Math.floor(Math.random() * 150);
  await waitForRetry(Math.min(maximumRetryDelay, staggered), signal);
  signal.throwIfAborted();
  return true;
}

// A successful status does not guarantee that the JSON stream finished.
// A dropped body is a transport error. Only a complete, malformed document
// can use the caller's existing payload validation fallback.
export async function readAccountJson(response, signal, { invalidAsNull = false } = {}) {
  if (signal?.aborted) {
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
  }
  const result = response.status === 204 ? null : await response.json().catch(error => {
    signal?.throwIfAborted();
    if (!response.ok || invalidAsNull && error instanceof SyntaxError) return null;
    throw error;
  });
  signal?.throwIfAborted();
  return result;
}

// Keep attempts scoped to safe reads, including the response body. Callers interpret
// the final HTTP response and keep their existing session, permission and rate handling.
export async function accountApiRead(request, path, { signal, headers, credentials, onRetry, retryStatuses = unavailable } = {}) {
  async function read(timeout, retry) {
    signal?.throwIfAborted();
    const deadline = AbortSignal.timeout(timeout);
    const attempt = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response;
    try {
      response = await accountApiRequest(request, path, {
        method: 'GET', headers, signal: attempt, ...(credentials !== undefined && { credentials }),
      });
      if (retry && retryStatuses.has(response.status)) {
        const delay = accountReadRetryDelay(response.headers.get('Retry-After'));
        if (delay !== undefined) {
          void response.body?.cancel().catch(() => {});
          return { delay };
        }
      }
      const result = await readAccountJson(response, response.ok ? attempt : signal);
      signal?.throwIfAborted();
      return { response, result };
    } catch (error) {
      signal?.throwIfAborted();
      if (retry && (!response || response.ok) && (deadline.aborted || error instanceof TypeError)) return { delay: 0 };
      throw error;
    }
  }

  const first = await read(15_000, true);
  if (first.delay === undefined) return first;
  signal?.throwIfAborted();
  onRetry?.();
  await waitForRetry(first.delay, signal);
  return read(30_000, false);
}

export function accountReadRetryMessage(localeId) {
  return Object.hasOwn(readCopy, localeId) ? readCopy[localeId] : readCopy.en;
}

export function accountRetryAt(retryAfter, now = Date.now()) {
  const seconds = typeof retryAfter === 'string' && /^\d+$/u.test(retryAfter.trim()) ? Number(retryAfter) : retryAfter;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return undefined;
  const deadline = now + seconds * 1000;
  return Number.isSafeInteger(deadline) && Math.abs(deadline) <= 8_640_000_000_000_000 ? deadline : undefined;
}

export function formatAccountRetryTime(deadline, locale) {
  if (!Number.isFinite(deadline) || Math.abs(deadline) > 8_640_000_000_000_000) return undefined;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(deadline);
}

export function accountRetryCopy(localeId) {
  return (Object.hasOwn(copy, localeId) ? copy[localeId] : copy.en).split('{time}');
}
