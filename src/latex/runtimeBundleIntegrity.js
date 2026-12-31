import { computerModernCommonPin, computerModernFullPin, latinModernType1Pin } from './runtime-config.js';

export async function matchesLatinModernType1(data, pin = latinModernType1Pin) {
  if (data?.byteLength !== pin.bytes) return false;
  const digest = await crypto.subtle.digest('SHA-256', data);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return sha256 === pin.sha256;
}

// The compiler embeds the original function source in published workers.
// Reuse the byte verifier without changing those immutable scripts.
const matchesPinnedBytes = matchesLatinModernType1;

// Pin the decoded module. Hosting providers can recompress the archive or
// serve it with Content-Encoding, which Fetch decodes before we read it.
export const wordWasmPin = Object.freeze({
  bytes: 58_580_800,
  sha256: 'b47c9de52b5b45f103c2dac6fea52591aeafe3dd6cafed13331b67575233a2ff',
});

function boundedBody(stream, remaining) {
  return stream.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      remaining -= chunk.byteLength;
      if (remaining < 0) throw new Error('The Word reader exceeds the expected size.');
      controller.enqueue(chunk);
    },
  }));
}

export async function readWordRuntime(response, pin = wordWasmPin) {
  if (response.status !== 200 || !response.body || response.headers.has('Content-Range')) {
    void response.body?.cancel().catch(() => {});
    throw new Error('The Word reader is unavailable.');
  }
  const binary = await new Response(boundedBody(response.body, pin.bytes)).blob();
  const prefix = new Uint8Array(await binary.slice(0, 4).arrayBuffer());
  const compressed = prefix[0] === 0x1f && prefix[1] === 0x8b && prefix[2] === 8;
  let bytes;
  if (compressed) {
    const stream = binary.stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = await new Response(boundedBody(stream, pin.bytes)).arrayBuffer();
  } else if (prefix[0] === 0 && prefix[1] === 0x61 && prefix[2] === 0x73 && prefix[3] === 0x6d) {
    bytes = await binary.arrayBuffer();
  }
  if (!await matchesPinnedBytes(bytes, pin)) throw new Error('The Word reader does not match this release.');
  return { bytes, binary, compressed };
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
