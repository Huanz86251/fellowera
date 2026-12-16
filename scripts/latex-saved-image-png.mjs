import { crc32, inflateSync } from 'node:zlib';
import { inspectSavedImagePng } from '../src/latex/savedImageEvidence.js';

function invalid() {
  throw Object.assign(new Error('cloud-evidence-input'), { code: 'cloud-evidence-input' });
}

export function validateSavedImagePng(bytes, { canonical = false } = {}) {
  const { width, height, rowBytes, dataChunks } = inspectSavedImagePng(bytes, (chunk, expected) =>
    (!canonical || ['IHDR', 'IDAT', 'IEND'].includes(Buffer.from(chunk.subarray(0, 4)).toString('ascii'))) && crc32(chunk) === expected);
  const compressed = Buffer.concat(dataChunks);
  const expected = height * rowBytes;
  let decoded;
  try {
    decoded = inflateSync(compressed, { maxOutputLength: expected, info: true });
  } catch { invalid(); }
  if (decoded.engine.bytesWritten !== compressed.length || decoded.buffer.length !== expected) invalid();
  for (let offset = 0; offset < expected; offset += rowBytes) {
    if (decoded.buffer[offset] > 4) invalid();
  }
  return { width, height };
}
