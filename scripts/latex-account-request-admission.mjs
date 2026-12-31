export const defaultAccountRequestAdmission = Object.freeze({
  perPrincipal: 4,
  uploads: 12,
  uploadBytes: 100_000_000,
  browserWrites: 24,
  mcpReads: 24,
  mcpReadsPerPrincipal: 8,
  mcpWrites: 12,
  mcpWaits: 24,
  waitMs: 2_000,
  mcpReadWaitMs: 4_500,
});

export function accountRequestAdmissionPolicy(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !Object.hasOwn(defaultAccountRequestAdmission, key))) {
    throw new TypeError('Unknown account request admission option.');
  }
  const policy = { ...defaultAccountRequestAdmission, ...input };
  // Existing deployments may set a shared deadline, including zero to disable queuing.
  if (Object.hasOwn(input, 'waitMs') && !Object.hasOwn(input, 'mcpReadWaitMs')) policy.mcpReadWaitMs = input.waitMs;
  if (Object.entries(policy).some(([key, value]) => !Number.isSafeInteger(value) ||
      (key === 'waitMs' || key === 'mcpReadWaitMs' ? value < 0 || value > 2_147_483_647 : value < 1))) {
    throw new TypeError('Account request admission requires positive safe integer limits and a valid wait duration.');
  }
  return policy;
}

// Pending requests do not read bodies or take active permits. Release wakes an eligible
// request even when the oldest request is still held by its own account or byte budget.
export function createAccountRequestLane({
  limit, perPrincipal, waitMs, byteLimit = Infinity, principalByteLimit = byteLimit, maxWaiting = limit, yieldOnRelease = false,
}) {
  let active = 0;
  let reservedBytes = 0;
  const byPrincipal = new Map();
  const bytesByPrincipal = new Map();
  const waiting = new Set();
  const waitingByPrincipal = new Map();

  function changeCount(counts, principal, change) {
    const count = (counts.get(principal) ?? 0) + change;
    if (count) counts.set(principal, count);
    else counts.delete(principal);
  }

  const fits = (principal, bytes) => bytes <= byteLimit - reservedBytes &&
    bytes <= principalByteLimit - (bytesByPrincipal.get(principal) ?? 0);

  function take(principal, bytes) {
    if (active >= limit || (byPrincipal.get(principal) ?? 0) >= perPrincipal || !fits(principal, bytes)) {
      return null;
    }
    active++;
    reservedBytes += bytes;
    changeCount(bytesByPrincipal, principal, bytes);
    changeCount(byPrincipal, principal, 1);
    let held = true;
    const close = () => {
      if (!held) return;
      held = false;
      // Defer only the accounting. The response, database transaction and input
      // buffer can all finish now. Non-queueing lanes must always release inline.
      if (yieldOnRelease && waitMs) setImmediate(release);
      else release();
    };

    // Content-Length is a size check, not a claim on other accounts' memory.
    // Never queue a partial stream holding bytes while waiting for another stream.
    close.resize = total => {
      const extra = total - bytes;
      if (!held || !Number.isSafeInteger(total) || extra < 0 || !fits(principal, extra)) return false;
      reservedBytes += extra;
      changeCount(bytesByPrincipal, principal, extra);
      bytes = total;
      return true;
    };
    return close;

    function release() {
      active--;
      reservedBytes -= bytes;
      changeCount(bytesByPrincipal, principal, -bytes);
      changeCount(byPrincipal, principal, -1);
      for (const pending of waiting) {
        if (active >= limit) break;
        if (pending.response.destroyed || performance.now() >= pending.deadline) pending.finish(null);
        else {
          const next = take(pending.principal, pending.bytes);
          if (next) pending.finish(next);
        }
      }
    }
  }

  return function admit(principal, response, bytes = 0) {
    if (response.destroyed || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > Math.min(byteLimit, principalByteLimit)) return null;
    const permit = take(principal, bytes);
    if (permit || !waitMs) return permit;
    // A busy poll can receive another request before expired timers run.
    // All waiters share waitMs, so only the oldest prefix can have expired.
    const now = performance.now();
    for (const pending of waiting) {
      if (pending.deadline > now) break;
      pending.finish(null);
    }
    if (waiting.size >= maxWaiting || (waitingByPrincipal.get(principal) ?? 0) >= perPrincipal) return null;
    return new Promise(resolve => {
      const deadline = now + waitMs;
      const cancel = () => pending.finish(null);
      const timer = setTimeout(cancel, waitMs).unref();
      const pending = {
        principal, response, bytes, deadline,
        finish(release) {
          if (!waiting.delete(pending)) return;
          clearTimeout(timer);
          response.off('close', cancel);
          changeCount(waitingByPrincipal, principal, -1);
          resolve(release);
        },
      };
      waiting.add(pending);
      changeCount(waitingByPrincipal, principal, 1);
      response.once('close', cancel);
    });
  };
}

// A batch of already admitted SDK reads can otherwise run synchronous SQLite
// queries and serialize replies back-to-back in one poll. Space out their
// starts so incoming edits get a chance to run even during the first batch.
// Each callback holds a permit, so there are at most limit of them. Do not
// add a second admission queue or hold up uploads, mutations or long polls.
export function createMcpReadLane(options) {
  const admit = createAccountRequestLane({ ...options, yieldOnRelease: true });
  if (!options.waitMs) return admit;

  const ready = new Set();
  let nextTurn;
  function startNext() {
    nextTurn = undefined;
    // Discard dead slots in this turn, but start only one live SDK call.
    for (const start of ready) if (start()) break;
    if (ready.size) nextTurn = setImmediate(startNext);
  }

  return async function admitRead(principal, response) {
    // Waiting for a permit and waiting for a turn share one time budget.
    const deadline = performance.now() + options.waitMs;
    const release = await admit(principal, response);
    if (!release) return null;
    const live = await new Promise(resolve => {
      const cancel = () => {
        if (ready.delete(start)) resolve(false);
      };
      const start = () => {
        ready.delete(start);
        response.off('close', cancel);
        const usable = !response.destroyed && performance.now() < deadline;
        resolve(usable);
        return usable;
      };
      if (response.destroyed || performance.now() >= deadline) return resolve(false);
      ready.add(start);
      response.once('close', cancel);
      nextTurn ??= setImmediate(startNext);
    });
    if (!live || response.destroyed) {
      release();
      return null;
    }
    return release;
  };
}
