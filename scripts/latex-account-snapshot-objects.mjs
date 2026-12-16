import { createHash } from 'node:crypto';

const maxPendingReads = 4;
const maxPendingBytes = 16 * 1024 * 1024;
const readDeadlineMs = 10_000;

function readExpired(controller, expiresAt) {
  if (performance.now() >= expiresAt) controller.abort();
  return controller.signal.aborted;
}

async function verifyObject(adapter, objectId, snapshot, controller, expiresAt) {
  try {
    const { signal } = controller;
    const chunks = await adapter.open(objectId, snapshot, signal);
    const expired = readExpired(controller, expiresAt);
    if (chunks === null) return { kind: expired ? 'unavailable' : 'missing' };
    if (expired) {
      if (typeof chunks[Symbol.asyncDispose] === 'function') await chunks[Symbol.asyncDispose]();
      else {
        const iterator = (chunks[Symbol.asyncIterator] ?? chunks[Symbol.iterator]).call(chunks);
        await iterator.return?.();
      }
      return { kind: 'unavailable' };
    }
    const payload = Buffer.alloc(snapshot.byteLength);
    const hash = createHash('sha256');
    let offset = 0;
    for await (const chunk of chunks) {
      if (readExpired(controller, expiresAt)) return { kind: 'unavailable' };
      if (!(chunk instanceof Uint8Array) || chunk.byteLength > payload.byteLength - offset) return { kind: 'unavailable' };
      payload.set(chunk, offset);
      const end = offset + chunk.byteLength;
      hash.update(payload.subarray(offset, end));
      offset = end;
    }
    const matches = offset === payload.byteLength && hash.digest('hex') === snapshot.digest;
    if (!readExpired(controller, expiresAt) && matches) return { kind: 'verified', payload };
  } catch {
    // Only an explicit absence can use the local copy. A failed read may have been partial.
  }
  return { kind: 'unavailable' };
}

export function createLatexSnapshotObjectReader(adapter) {
  if (typeof adapter?.locate !== 'function' || typeof adapter.open !== 'function') {
    throw new TypeError('Supply a snapshot object locator and reader.');
  }
  const pending = new Map();
  let pendingBytes = 0;
  return {
    locate(snapshot) {
      try {
        // The locator is synchronous and identifies an immutable version of the object.
        const objectId = adapter.locate(Object.freeze(snapshot));
        if (objectId === null || typeof objectId === 'string' && objectId) return objectId;
      } catch {
        // Present the same error for an invalid locator and an unavailable lookup.
      }
      throw Object.assign(new Error('The snapshot object could not be located.'), { code: 'snapshot-unavailable' });
    },
    read(objectId, snapshot) {
      const key = JSON.stringify([snapshot.projectId, snapshot.snapshotId, objectId, snapshot.digest, snapshot.byteLength]);
      const inFlight = pending.get(key);
      if (inFlight) return inFlight;
      const { byteLength } = snapshot;
      if (pending.size >= maxPendingReads || byteLength > maxPendingBytes - pendingBytes) {
        return Promise.resolve({ kind: 'busy' });
      }

      pendingBytes += byteLength;
      const controller = new AbortController();
      const expiresAt = performance.now() + readDeadlineMs;
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => {
          resolve({ kind: 'unavailable' });
          controller.abort();
        }, readDeadlineMs);
      });
      const verification = verifyObject(adapter, objectId, snapshot, controller, expiresAt).finally(() => {
        clearTimeout(timer);
        // A provider that ignores cancellation still occupies its slot until it stops.
        pendingBytes -= byteLength;
        pending.delete(key);
      });
      const read = Promise.race([verification, deadline]);
      pending.set(key, read);
      return read;
    },
  };
}
