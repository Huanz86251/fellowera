const loopback = '127.0.0.1';
const pollInterval = 300;
const requestDeadline = 5000;
const cleanupDeadline = 2000;
const pendingDisconnects = new Map();

export const reviewConnectionIssue = Object.freeze({ address: 'invalid-relay-address', receipt: 'unconfirmed-relay-result',
  unreachable: 'relay-unreachable' });

// Query without prompting or probing the user's network. Some browsers still
// implement the older combined permission. LAN access alone is not loopback.
export async function localReviewPermission(permissions = globalThis.navigator?.permissions) {
  if (!permissions?.query) return;
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      const status = await permissions.query({ name });
      if (status) return status;
    } catch { /* Unknown permission in this browser. */ }
  }
}

function connectionError(code, message) {
  return Object.assign(new Error(message), { code });
}

function reviewAddress(value) {
  let url;
  try { url = new URL(value); } catch { /* Use the common address guidance for invalid URL syntax. */ }
  if (!url || url.protocol !== 'http:' || url.hostname !== loopback || !url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw connectionError(reviewConnectionIssue.address, 'Use the loopback address printed by the review relay.');
  }
  return url.origin;
}

export async function connectWorkspaceReview({ endpoint, code, runId, signal, dispatch, delivered, disconnected }) {
  const origin = reviewAddress(endpoint.trim());
  const password = code.trim();
  if (!/^[a-zA-Z0-9_-]{32}$/u.test(password)) throw new Error('Enter the browser pairing code.');
  const local = new AbortController();
  const running = AbortSignal.any([signal, local.signal]);
  const active = new Map();
  let timer;
  let polling;
  let closed = false;
  let paused = false;
  let changing = false;
  const headers = { Authorization: 'Bearer ' + password, 'Content-Type': 'application/json' };

  async function post(path, value, operation = running) {
    let response;
    try {
      response = await fetch(origin + '/browser/' + path, {
        method: 'POST', headers, body: JSON.stringify(value), redirect: 'error',
        cache: 'no-store', credentials: 'omit', signal: operation, keepalive: path === 'disconnect' || path === 'cancel',
      });
    } catch (error) {
      if (operation.aborted) throw error;
      throw connectionError(reviewConnectionIssue.unreachable, 'The local review relay could not be reached from this workspace.');
    }
    const body = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error(body?.error?.message ?? 'The local review connection was refused.'), { status: response.status });
    }
    return body;
  }

  const deadline = (operation = running) => AbortSignal.any([operation, AbortSignal.timeout(requestDeadline)]);
  const cleanup = (path, value) => post(path, value, AbortSignal.timeout(cleanupDeadline)).catch(() => {});
  running.throwIfAborted();
  const previous = pendingDisconnects.get(origin);
  if (previous) {
    await new Promise((resolve) => {
      running.addEventListener('abort', resolve, { once: true });
      previous.then(() => {
        running.removeEventListener('abort', resolve);
        resolve();
      });
    });
    running.throwIfAborted();
  }
  const attempt = { runId, expiresAt: Date.now() + requestDeadline };
  const pairingDeadline = deadline();
  let connection;
  try {
    connection = await post('connect', attempt, pairingDeadline);
    if (typeof connection?.sessionId !== 'string' || !connection.sessionId) {
      throw new Error('The local review relay could not confirm the pairing.');
    }
  } catch (error) {
    if (!(error?.status >= 400 && error.status < 500)) {
      const timedOut = pairingDeadline.aborted && !running.aborted;
      await cleanup('cancel', attempt);
      if (timedOut) throw new DOMException('The pairing attempt expired. Grant access and connect again.', 'TimeoutError');
    }
    throw error;
  }
  const { sessionId, features } = connection;

  function cancelActive() {
    for (const operation of active.values()) operation.abort();
    active.clear();
  }

  function close(reason, code) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    local.abort();
    signal.removeEventListener('abort', interrupted);
    cancelActive();
    const disconnectedRelay = cleanup('disconnect', { sessionId });
    pendingDisconnects.set(origin, disconnectedRelay);
    void disconnectedRelay.then(() => {
      if (pendingDisconnects.get(origin) === disconnectedRelay) pendingDisconnects.delete(origin);
    });
    disconnected?.(reason, code);
    return disconnectedRelay;
  }
  const interrupted = () => close();
  signal.addEventListener('abort', interrupted, { once: true });
  if (signal.aborted) await close();

  function invoke({ id, tool, input, client }) {
    if (running.aborted || paused || changing || active.has(id)) return;
    const work = new AbortController();
    active.set(id, work);
    const operation = AbortSignal.any([running, work.signal]);
    void (async () => {
      let result;
      try { result = { value: await dispatch({ id, tool, input, client }, operation) }; }
      catch (error) { result = { error: { code: error.code ?? 'tool-error', message: String(error.message).slice(0, 500) } }; }
      if (!operation.aborted) {
        const sending = deadline(operation);
        const receipt = await post('result', { sessionId, id, ...result }, sending).catch((error) => {
          if (sending.aborted && !operation.aborted) {
            throw connectionError(reviewConnectionIssue.receipt, 'The local relay did not confirm the result. Grant access and connect again.');
          }
          throw error;
        });
        if (receipt.accepted && !operation.aborted) delivered?.({ tool, client, ...result });
      }
    })().catch((error) => {
      if (!operation.aborted) close(error.message, error.code);
    }).finally(() => active.delete(id));
  }

  async function poll() {
    try {
      const { requests } = await post('poll', { sessionId }, deadline());
      if (paused || changing) return;
      for (const request of requests) {
        if (request.cancel) active.get(request.id)?.abort();
        else invoke(request);
      }
    } catch (error) {
      if (!running.aborted) close(error.message);
    } finally {
      polling = null;
      schedulePoll();
    }
  }

  function schedulePoll() {
    if (running.aborted || changing || polling || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      polling = poll();
    }, pollInterval);
  }

  async function setPaused(next) {
    running.throwIfAborted();
    if (paused === next || changing) return paused;
    changing = true;
    clearTimeout(timer);
    timer = undefined;
    if (next) cancelActive();
    try {
      // Finish the outstanding poll before changing the relay state. A request
      // admitted after resuming must be delivered by a poll of that state.
      await polling;
      running.throwIfAborted();
      const result = await post('state', { sessionId, paused: next }, deadline());
      running.throwIfAborted();
      if (result.paused !== next) throw new Error('The local relay could not change workspace access.');
      paused = next;
      return paused;
    } catch (error) {
      if (!running.aborted) close(error.message);
      throw error;
    } finally {
      changing = false;
      schedulePoll();
    }
  }

  if (!running.aborted) polling = poll();
  return { close, setPaused: features?.pause === true ? setPaused : undefined,
    instructions: features?.instructions === true, signal: running };
}
