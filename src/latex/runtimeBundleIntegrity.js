import { computerModernCommonPin, computerModernFullPin, latinModernType1Pin } from './runtime-config.js';

export async function matchesLatinModernType1(data, pin = latinModernType1Pin) {
  if (data?.byteLength !== pin.bytes) return false;
  const digest = await crypto.subtle.digest('SHA-256', data);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return sha256 === pin.sha256;
}

export async function fetchLatinModernType1(url, signal, onTransfer) {
  async function inspect(cache) {
    signal?.throwIfAborted();
    const response = await fetch(url, {
      cache, signal, headers: { 'X-FellowEra-Runtime-Bundle': latinModernType1Pin.name },
    });
    if (!response.ok) throw new Error('Could not load Latin Modern Type 1 (HTTP ' + response.status + ').');
    const received = await response.arrayBuffer();
    signal?.throwIfAborted();
    onTransfer?.(received.byteLength);
    let decoded = received;
    if (response.headers.get('Content-Encoding') !== 'br') {
      try {
        const stream = new Blob([received]).stream().pipeThrough(new DecompressionStream('gzip'));
        decoded = await new Response(stream).arrayBuffer();
      } catch {
        signal?.throwIfAborted();
        return null;
      }
    }
    const valid = await matchesLatinModernType1(decoded);
    signal?.throwIfAborted();
    return valid ? decoded : null;
  }

  const original = await inspect('default');
  if (original) return original;
  let refreshFailure;
  try {
    const refreshed = await inspect('reload');
    if (refreshed) return refreshed;
  } catch (error) {
    signal?.throwIfAborted();
    refreshFailure = error;
  }
  const error = new Error(refreshFailure
    ? 'Could not refresh the Latin Modern Type 1 bundle: ' + refreshFailure.message
    : 'The Latin Modern Type 1 bundle did not match the pinned version.', { cause: refreshFailure });
  error.name = 'RuntimeBundleIntegrityError';
  throw error;
}

export function computerModernPin(name) {
  if (name === computerModernFullPin.name) return computerModernFullPin;
  if (name === computerModernCommonPin.name) return computerModernCommonPin;
  return null;
}

export async function fetchComputerModernBundle(url, pin, signal, onTransfer) {
  async function inspect(cache) {
    signal?.throwIfAborted();
    const response = await fetch(url, { cache, signal, headers: { 'X-FellowEra-Runtime-Bundle': pin.name } });
    if (!response.ok) throw new Error('Could not load Computer Modern fonts (HTTP ' + response.status + ').');
    const received = await response.arrayBuffer();
    signal?.throwIfAborted();
    onTransfer?.(received.byteLength);
    let decoded = received;
    // A browser has already decoded any HTTP Content-Encoding.
    const signature = new Uint8Array(received, 0, Math.min(2, received.byteLength));
    if (signature[0] === 0x1f && signature[1] === 0x8b) {
      try {
        const stream = new Blob([received]).stream().pipeThrough(new DecompressionStream('gzip'));
        decoded = await new Response(stream).arrayBuffer();
      } catch {
        signal?.throwIfAborted();
        return null;
      }
    }
    const valid = await matchesLatinModernType1(decoded, pin);
    signal?.throwIfAborted();
    return valid ? decoded : null;
  }

  const original = await inspect('default');
  if (original) return original;
  let refreshFailure;
  try {
    const refreshed = await inspect('reload');
    if (refreshed) return refreshed;
  } catch (error) {
    signal?.throwIfAborted();
    refreshFailure = error;
  }
  const error = new Error(refreshFailure
    ? 'Could not refresh the Computer Modern font bundle: ' + refreshFailure.message
    : 'The Computer Modern font bundle did not match the pinned version.', { cause: refreshFailure });
  error.name = 'RuntimeBundleIntegrityError';
  throw error;
}
