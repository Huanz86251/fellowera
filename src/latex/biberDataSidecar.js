import { biberDataPin } from './runtime-config.js';
import { decodeBiberDataFrames } from './biberDataFrames.js';

// Fetch may have removed the HTTP gzip layer. A host can also gzip the
// gzip file itself. Inspect the stream after transfer decoding, including
// a gzip signature split across two packets, without buffering the file.
async function hasGzipHeader(sample) {
  const reader = sample.getReader();
  let first;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return false;
      if (!value.length) continue;
      if (first !== undefined) return first === 0x1f && value[0] === 0x8b;
      if (value.length > 1) return value[0] === 0x1f && value[1] === 0x8b;
      first = value[0];
    }
  } finally {
    // A tee's cancel promise settles only after its other branch finishes.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function tryBiberDataSidecar(packageUrl, size, { onProgress, onFallback } = {}) {
  const { bytes, compressedBytes, file, sha256: originalSha256 } = biberDataPin;
  if (size !== bytes) return null;
  let decoder;
  try {
    decoder = new DecompressionStream('gzip');
  } catch {
    return null;
  }

  let arrived = 0;
  try {
    const response = await fetch(new URL(file, packageUrl));
    if (response.status !== 200 || !response.body || response.headers.has('Content-Range')) {
      await response.body?.cancel();
      return null;
    }
    const [sample, payload] = response.body.tee();
    const compressed = await hasGzipHeader(sample);
    const expected = compressed ? compressedBytes : biberDataPin.framedBytes;
    const measured = payload.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        arrived += chunk.byteLength;
        if (arrived > expected) throw new RangeError('The Biber download exceeded its pinned size.');
        if (arrived < expected) onProgress?.(arrived, expected);
        controller.enqueue(chunk);
      },
    }));
    const decoded = new Uint8Array(size);
    const reader = (compressed ? measured.pipeThrough(decoder) : measured).getReader();
    try {
      await decodeBiberDataFrames(reader, decoded);
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', decoded));
    const sha256 = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    if (arrived === expected && sha256 === originalSha256) {
      onProgress?.(arrived, expected);
      return decoded.buffer;
    }
  } catch {
    // Fall through to the same canonical package fallback as the bundled worker.
  }
  if (arrived) onFallback?.();
  return null;
}
