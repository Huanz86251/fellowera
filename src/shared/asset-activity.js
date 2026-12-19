// Asset loading can be several layers below a user operation. Each
// window and task worker tracks its own requests until success or cancellation.
// Show one at a time, preserving the start time when another chunk arrives.
const transfers = new Map();
const listeners = new Set();
export const activeAsset = () => transfers.values().next().value;
export function watchAssetActivity(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function reportAsset(source, progress) {
  const previous = activeAsset();
  if (progress) {
    const startedAt = transfers.get(source)?.startedAt ?? performance.now();
    transfers.set(source, { progress, startedAt });
  } else transfers.delete(source);
  if (activeAsset() !== previous) for (const notify of listeners) notify();
}
