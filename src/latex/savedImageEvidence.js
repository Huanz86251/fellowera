import { projectPath } from './projectPaths.js';

export const savedImageEvidenceAccept = 'application/vnd.fellowera.saved-image-evidence+json';
export const savedImageEvidenceMediaType = 'image/png';
export const maxSavedImageEvidenceBytes = 300_000;
export const maxSavedImageEvidenceDimension = 2048;
export const maxSavedImageEvidencePixels = 2_097_152;
export const maxSavedImageEvidenceReasonLength = 300;

export function isSavedImageEvidencePath(path) {
  if (typeof path !== 'string' || !path.isWellFormed() || path.trim() !== path || !/\.png$/iu.test(path) ||
      /\p{Cf}|%[a-f0-9]{2}/iu.test(path)) return false;
  try { projectPath(path); return true; } catch { return false; }
}

const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const channelCounts = { 0: 1, 2: 3, 4: 2, 6: 4 };
const metadataLengths = { cHRM: 32, gAMA: 4, pHYs: 9, sRGB: 1 };
const viewOf = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function fail(code = 'cloud-evidence-input') {
  throw Object.assign(new Error(code), { code });
}

function imageHeader(chunk) {
  if (chunk.length !== 13) fail();
  const view = viewOf(chunk);
  const width = view.getUint32(0);
  const height = view.getUint32(4);
  const [depth, color, compression, filter, interlace] = chunk.subarray(8);
  const channels = channelCounts[color];
  if (!width || !height || !channels || compression || filter || interlace ||
      (color === 0 ? ![1, 2, 4, 8].includes(depth) : depth !== 8)) fail();
  if (width > maxSavedImageEvidenceDimension || height > maxSavedImageEvidenceDimension ||
      width * height > maxSavedImageEvidencePixels) fail('cloud-evidence-size');
  const rowBytes = 1 + Math.ceil(width * channels * depth / 8);
  return { width, height, color, depth, rowBytes };
}

function validateMetadata(type, chunk, header, seen, afterImageData) {
  if (type === 'tEXt') {
    const separator = chunk.indexOf(0);
    if (separator < 1 || separator > 79 || chunk.indexOf(0, separator + 1) !== -1) fail();
    return;
  }
  if (afterImageData || seen.has(type)) fail();
  seen.add(type);
  if (type === 'tRNS') {
    const samples = header.color === 0 ? 1 : header.color === 2 ? 3 : 0;
    if (!samples || chunk.length !== samples * 2) fail();
    const view = viewOf(chunk);
    for (let offset = 0; offset < chunk.length; offset += 2) {
      if (view.getUint16(offset) >= 2 ** header.depth) fail();
    }
    return;
  }
  if (!Object.hasOwn(metadataLengths, type) || chunk.length !== metadataLengths[type] ||
      type === 'gAMA' && viewOf(chunk).getUint32(0) === 0 ||
      type === 'pHYs' && chunk[8] > 1 || type === 'sRGB' && chunk[0] > 3) fail();
}

// Inspect bounded static PNG framing before opening an image decoder.
export function inspectSavedImagePng(bytes, checkChunk) {
  if (!(bytes instanceof Uint8Array)) fail();
  if (bytes.length > maxSavedImageEvidenceBytes) fail('cloud-evidence-size');
  if (signature.some((byte, index) => bytes[index] !== byte)) fail();
  const view = viewOf(bytes);
  const dataChunks = [];
  const seenMetadata = new Set();
  let header;
  let endedImageData = false;
  for (let offset = signature.length; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const dataOffset = offset + 8;
    const end = dataOffset + length;
    if (end + 4 > bytes.length || checkChunk && !checkChunk(bytes.subarray(offset + 4, end), view.getUint32(end))) fail();
    const type = String.fromCharCode(...bytes.subarray(offset + 4, dataOffset));
    const chunk = bytes.subarray(dataOffset, end);
    if (!header) {
      if (type !== 'IHDR') fail();
      header = imageHeader(chunk);
    } else if (type === 'IDAT') {
      if (endedImageData) fail();
      dataChunks.push(chunk);
    } else if (type === 'IEND') {
      if (length !== 0 || end + 4 !== bytes.length || !dataChunks.length) fail();
      return { width: header.width, height: header.height, rowBytes: header.rowBytes, dataChunks };
    } else {
      if (dataChunks.length) endedImageData = true;
      validateMetadata(type, chunk, header, seenMetadata, endedImageData);
    }
    offset = end + 4;
  }
  fail();
}
