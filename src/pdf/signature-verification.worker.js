import { readLocalCertificates, verifyDetachedCms } from './signature-cms.js';
import { signedRange, verifiedByteSpans } from './signature-ranges.js';

async function verify({ file, signature, payload, anchors, checkedAt }) {
  const range = signedRange(signature.byteRange, file.size);
  if (range.issue) return { integrity: 'unsupported', issue: range.issue };
  const data = await verifiedByteSpans(file, range, payload);
  if (!data) return { integrity: 'unsupported', issue: 'coverage' };
  const result = await verifyDetachedCms(payload.pkcs7, data, signature.subFilter, anchors, new Date(checkedAt));
  if (result.integrity !== 'verified') return result;
  const laterRevisions = signature.modificationsAfterSignature || 0;
  return { ...result, signedEnd: range.end, laterRevisions, extraBytes: file.size - range.end };
}

self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    const value = action === 'certificates' ? await readLocalCertificates(payload) : await verify(payload);
    self.postMessage({ id, value });
  } catch (error) { self.postMessage({ id, error: { message: error.message, name: error.name } }); }
};
