import { createWorkerClient } from '../data/client.js';
import { signedRange, signatureLimit } from './signature-ranges.js';

const detachedFormats = new Set(['adbe.pkcs7.detached', 'ETSI.CAdES.detached']);

async function withVerifier(signal, operation) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./signature-verification.worker.js', import.meta.url), { type: 'module' }),
    'The signature check stopped. You can try again.');
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  try { return await operation(worker); }
  finally { signal.removeEventListener('abort', stop); stop(); }
}

export function readSignatureCertificates(files, signal) {
  return withVerifier(signal, (worker) => worker.call('certificates', files));
}

export function verifyPdfSignatures({ reader, file, signatures, anchors, signal, progress, checkedAt = new Date().toISOString() }) {
  return withVerifier(signal, async (worker) => {
    const results = [];
    const selected = signatures.slice(0, signatureLimit);
    for (const signature of selected) {
      signal.throwIfAborted();
      const range = signedRange(signature.byteRange, file.size);
      const issue = range.issue ?? (!detachedFormats.has(signature.subFilter) ? 'format' : null);
      if (issue) results.push({ signature, integrity: 'unsupported', issue });
      else {
        const payload = await reader.signatureData(signature.id).catch(() => null);
        signal.throwIfAborted();
        const views = payload ? [...payload.data, payload.pkcs7] : [];
        const transfer = [...new Set(views.map((bytes) => bytes.buffer)
          .filter((buffer) => buffer instanceof ArrayBuffer))];
        const result = await worker.call('verify', { file, signature, payload, anchors, checkedAt }, null, transfer);
        results.push({ signature, ...result });
      }
      progress?.(results.length, selected.length);
    }
    signal.throwIfAborted();
    return results;
  });
}
