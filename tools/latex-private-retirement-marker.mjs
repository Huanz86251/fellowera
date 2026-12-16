import { privateAssetMaxBytes } from '../src/latex/privateAssetReference.js';

const format = 'fellow-era/private-retirement-marker/v1';
const stagePartFormat = 'fellow-era/private-stage-part-retirement-marker/v1';
const observedStagePartFormat = 'fellow-era/private-stage-part-retirement-marker/v2';
const emptySha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const versionPattern = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etagPattern = /^[a-f0-9]{32}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, pattern) => typeof value === 'string' && pattern.test(value);
const validBytes = value => Number.isSafeInteger(value) && value > 0 && value <= privateAssetMaxBytes;
const held = reason => ({ status: 'held', reason });

function sameGeneration(first, second) {
  return first.key === second.key && first.bytes === second.bytes && first.sha256 === second.sha256 &&
    first.r2Version === second.r2Version && first.etag === second.etag;
}

function pinnedOriginal(value, key, bytes, sha256) {
  if (!record(value)) return null;
  const original = { key: value.key, bytes: value.bytes, sha256: value.sha256, r2Version: value.r2Version, etag: value.etag };
  return original.key === key && original.bytes === bytes && original.sha256 === sha256 &&
    text(original.r2Version, versionPattern) && text(original.etag, etagPattern) ? original : null;
}

const generationIdentity = ({ key, bytes, sha256, r2Version, etag }) => [key, bytes, sha256, r2Version, etag];

function subject(value) {
  if (!record(value) || !record(value.object) || !Object.hasOwn(value, 'original')) return null;
  const { attemptId, identitySha256 } = value;
  const { objectId, key, projectId, ownerId, state, bytes, sha256, r2Version, etag, uploadExpiresAt } = value.object;
  if (!text(attemptId, idPattern) || !text(identitySha256, sha256Pattern) || !text(objectId, idPattern) ||
      !text(projectId, idPattern) || !text(ownerId, idPattern) || key !== `staged/${objectId}` ||
      !validBytes(bytes) || !text(sha256, sha256Pattern) || !Number.isSafeInteger(uploadExpiresAt) || uploadExpiresAt < 0) {
    return null;
  }
  const observed = state === 'pending-observed' && text(r2Version, versionPattern) && text(etag, etagPattern);
  const unobserved = state === 'pending-unobserved' && r2Version === null && etag === null;
  if (!observed && !unobserved) return null;

  let original = null;
  if (!unobserved || value.original !== null) {
    original = pinnedOriginal(value.original, key, bytes, sha256);
    if (!original || (observed && (original.r2Version !== r2Version || original.etag !== etag))) return null;
  }
  return { key, original, canonical: [format, attemptId, identitySha256,
    [objectId, key, projectId, ownerId, state, bytes, sha256, r2Version, etag, uploadExpiresAt],
    original ? generationIdentity(original) : null] };
}

function stagePartSubject(value) {
  if (!record(value) || !record(value.object) || Object.hasOwn(value, 'projectId') || Object.hasOwn(value.object, 'projectId')) return null;
  const { stageId, identitySha256, partSha256, attemptId } = value;
  const { objectId, key, bytes, sha256, r2Version, etag } = value.object;
  if (!text(stageId, idPattern) || !text(identitySha256, sha256Pattern) || !text(partSha256, sha256Pattern) ||
      !text(attemptId, idPattern) || !text(objectId, idPattern) || !objectId.startsWith('create-') || objectId.length === 7 ||
      key !== `staged/${objectId}` || !validBytes(bytes) || !text(sha256, sha256Pattern) || r2Version != null || etag != null) {
    return null;
  }
  const part = [stageId, identitySha256, partSha256, attemptId, [objectId, key, bytes, sha256]];
  if (!Object.hasOwn(value, 'original')) return { key, original: null, canonical: [stagePartFormat, ...part] };

  const namespaceSha256 = value.namespaceSha256;
  const original = pinnedOriginal(value.original, key, bytes, sha256);
  if (!text(namespaceSha256, sha256Pattern) || !original) return null;
  return { key, original, canonical: [observedStagePartFormat, namespaceSha256, ...part, generationIdentity(original)] };
}

function hex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function digest(canonical) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical)));
  return hex(new Uint8Array(hash));
}

export async function privateRetirementMarkerDigest(value) {
  const pin = subject(value);
  if (!pin) throw new TypeError('Invalid private retirement marker subject');
  return digest(pin.canonical);
}

export function privateStagePartMarkerPayload(value) {
  const pin = stagePartSubject(value);
  if (!pin) throw new TypeError('Invalid private stage part marker subject');
  return pin.canonical;
}

export async function privateStagePartMarkerDigest(value) {
  return digest(privateStagePartMarkerPayload(value));
}

function generation(value) {
  if (!record(value) || typeof value.key !== 'string' || !Number.isSafeInteger(value.size) || value.size < 0 ||
      !text(value.version, versionPattern) || !text(value.etag, etagPattern)) return null;
  const checksum = value.checksums?.sha256;
  let bytes;
  if (checksum instanceof ArrayBuffer) bytes = new Uint8Array(checksum);
  else if (ArrayBuffer.isView(checksum)) bytes = new Uint8Array(checksum.buffer, checksum.byteOffset, checksum.byteLength);
  if (bytes?.length !== 32) return null;
  return { key: value.key, bytes: value.size, sha256: hex(bytes), r2Version: value.version, etag: value.etag };
}

function exactMarker(value, observed, key, retirementSha256, original) {
  const metadata = value.customMetadata;
  return observed.key === key && observed.bytes === 0 && observed.sha256 === emptySha256 &&
    (!original || observed.r2Version !== original.r2Version) && record(metadata) && Object.keys(metadata).length === 2 &&
    metadata['fellowera-retired'] === 'v1' && metadata.retirement === retirementSha256;
}

export async function writePrivateRetirementMarker(bucket, value) {
  return writeMarker(bucket, value, subject(value));
}

// Verify the proposed pin before the settlement records it. An exact marker also
// supports an interrupted legacy attempt whose original generation is still known.
export async function observePrivateRetirementOriginal(bucket, value) {
  const pin = subject(value);
  if (!pin) return held('invalid-approval');
  if (typeof bucket?.head !== 'function') return held('provider-unavailable');
  const result = await readRetirementBasis(bucket, pin, await digest(pin.canonical));
  return result.status === 'held' ? result : { status: 'verified' };
}

async function readRetirementBasis(bucket, { original, key }, retirementSha256) {
  let object;
  try {
    object = await bucket.head(key);
  } catch {
    return held('provider-unavailable');
  }
  if (object === null) return original ? held('original-missing') : { status: 'original' };
  const observed = generation(object);
  if (!observed) return held('provider-observation-incomplete');
  if (exactMarker(object, observed, key, retirementSha256, original)) return { status: 'marker', observed };
  return original && sameGeneration(observed, original) ? { status: 'original' } : held('provider-conflict');
}

// The approved claim attests prior absence or the pinned provider generation for this sealed part.
export async function writePrivateStagePartMarker(bucket, value) {
  return writeMarker(bucket, value, stagePartSubject(value));
}

// The caller verifies its durable claim, writer fence and backup coverage before invoking this adapter.
// R2 matches an ETag at commit. The writer fence must exclude same-ETag replacement between HEAD and PUT.
async function writeMarker(bucket, value, pin) {
  if (!pin) return held('invalid-approval');
  if (value.approved !== true || value.writerBarrierVerified !== true || value.backupCoverageCleared !== true) {
    return held('coverage-unavailable');
  }
  if (typeof bucket?.head !== 'function' || typeof bucket?.put !== 'function') return held('provider-unavailable');

  const { original, key, canonical } = pin;
  const retirementSha256 = await digest(canonical);
  const markerMatches = (metadata, observed) => exactMarker(metadata, observed, key, retirementSha256, original);
  const verified = ({ bytes, sha256, r2Version, etag }) => ({ status: 'verified', key, retirementSha256,
    marker: { bytes, sha256, r2Version, etag } });

  const before = await readRetirementBasis(bucket, pin, retirementSha256);
  if (before.status === 'held') return before;
  if (before.status === 'marker') return verified(before.observed);

  let written = null;
  try {
    written = await bucket.put(key, new Uint8Array(0), {
      onlyIf: original ? { etagMatches: original.etag } : new Headers({ 'If-None-Match': '*' }),
      sha256: emptySha256,
      customMetadata: { 'fellowera-retired': 'v1', retirement: retirementSha256 }
    });
  } catch {
    // A timed-out or lost response may follow a committed PUT. Read back the same attempt.
  }

  let after;
  try {
    after = await bucket.head(key);
  } catch {
    return held('provider-unavailable');
  }
  if (after === null) return held('marker-unverified');
  const observed = generation(after);
  if (!observed) return held('provider-observation-incomplete');
  if (!markerMatches(after, observed)) {
    return held(original && sameGeneration(observed, original) ? 'marker-unverified' : 'provider-conflict');
  }

  if (written != null) {
    const putResult = generation(written);
    if (!putResult || !markerMatches(written, putResult)) return held('provider-observation-incomplete');
    if (!sameGeneration(observed, putResult)) return held('provider-conflict');
  }
  return verified(observed);
}
