import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { writeBlobToFile } from '../shared/io.js';

function hashCopyStream(file, hash) {
  let bytes = 0;
  return file.stream().pipeThrough(new TransformStream({
    transform(chunk, controller) {
      hash.update(chunk);
      bytes += chunk.byteLength;
      controller.enqueue(chunk);
    },
    flush() {
      if (bytes !== file.size) throw new Error('The file ended before its declared size.');
    },
  }));
}

async function verifySavedCopy(handle, original, digest, signal) {
  const hash = sha256.create();
  try {
    const file = await handle.getFile();
    signal.throwIfAborted();
    if (file.size !== original.size) return null;
    await hashCopyStream(file, hash).pipeTo(new WritableStream(), { signal });
    signal.throwIfAborted();
    return bytesToHex(hash.digest()) === digest ?
      new File([file], original.name, { type: original.type, lastModified: original.lastModified }) : null;
  } catch {
    signal.throwIfAborted();
    return null;
  } finally { hash.destroy(); }
}

export async function writeReaderPdfCopy(handle, file, signal, onProgress) {
  const hash = sha256.create();
  try {
    await writeBlobToFile(handle, { size: file.size, stream: () => hashCopyStream(file, hash) }, signal, onProgress);
    signal.throwIfAborted();
    const readable = await file.slice(0, 1).arrayBuffer().then(() => true, () => false);
    signal.throwIfAborted();
    // Saving over the opened file can invalidate its old disk-backed snapshot.
    return readable ? file : await verifySavedCopy(handle, file, bytesToHex(hash.digest()), signal);
  } finally { hash.destroy(); }
}
