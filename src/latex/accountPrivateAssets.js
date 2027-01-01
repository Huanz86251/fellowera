import { readBlobBytes } from '../shared/io.js';
import { isCheckpointOwner, isSavedDigest } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { accountUploadResponseMs } from './accountRoomLimits.js';
import { accountQuotaRefusal, readAccountQuotaRefusal } from './accountStorageQuota.js';
import { isPrivateAssetReference, privateAssetUploadPartBytes, privateAssetUploadProgressPath, privateProjectAssets,
  samePrivateAssetReference } from './privateAssetReference.js';
import { fileByteLimit, newId, projectFileLimit, projectMaps, snapshot, textFile, validateFiles } from './project.js';
import { sha256 } from './reviewExchange.js';
import { isSavedImageEvidencePath, maxSavedImageEvidenceBytes } from './savedImageEvidence.js';
import { isSavedPdfEvidencePath, maxSavedPdfEvidenceBytes } from './savedPdfEvidence.js';
import { isSavedWorksheetEvidencePath, maxSavedWorksheetEvidenceBytes } from './savedWorksheetEvidence.js';

const projects = '/api/latex/projects/';
const payload = '/api/latex/payload/';
const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const editorRoles = new Set(['owner', 'editor']);
const strongAssetTag = /^"[a-f0-9]{32}"$/u;
const workingAttachmentLimit = 48 * 1024 * 1024;
// Bound simultaneous body buffers and authorization bursts, not the size of a project or a single file.
const attachmentReadWindow = 8 * 1024 * 1024;
const attachmentReadConcurrency = 4;
const workingAttachmentCaches = new WeakMap();
const workingAttachmentReferences = new WeakMap();

class TransientAttachmentReadError extends Error {}

function transientAttachmentResponse(status) {
  return status === 502 || status === 503 || status === 504;
}

export function needsPrivateAsset(path, bytes) {
  if (bytes <= 0 || textFile(path)) return false;
  // Preserve existing evidence inputs while their readers use inline saved bytes.
  return !(bytes <= maxSavedImageEvidenceBytes && isSavedImageEvidencePath(path) ||
    bytes <= maxSavedPdfEvidenceBytes && isSavedPdfEvidencePath(path) ||
    bytes <= maxSavedWorksheetEvidenceBytes && isSavedWorksheetEvidencePath(path));
}

function requireWorkingRoom(room, proof) {
  if (room?.connection.getStatus() !== 'synced' || !proof?.privateAssets ||
      !isCheckpointOwner(proof.checkpointOwner) || !idPattern.test(proof.roomEpoch ?? '') ||
      room.connection.checkpoint.getCapability() !== proof || !editorRoles.has(room.project.role) ||
      room.project.sharedAccess === true || !idPattern.test(room.project.id)) {
    throw Object.assign(new Error('Open the online project to access its private attachments.'), { code: 'private-room-required' });
  }
}

async function readPrivateHead(projectId, checkpointOwner, signal, request, backupManifest) {
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
  const response = await accountApiRequest(request, projects + projectId, { signal, headers });
  if (!response.ok) throw new Error('Private attachment access could not be verified.');
  const head = await response.json();
  // Editors can read individual files, but an account backup includes only
  // projects still owned at the exact snapshot selected for this archive.
  if (backupManifest && (head?.role !== 'owner' || head.snapshotId !== backupManifest.snapshotId ||
      head.revision !== backupManifest.revision)) {
    throw Object.assign(new Error('The project changed before attachment export.'), { code: 'backup-changed' });
  }
  if (head?.id !== projectId || head.privateAssets !== true || typeof head.snapshotId !== 'string' || !idPattern.test(head.snapshotId) ||
      !Number.isSafeInteger(head.revision) || head.revision <= 0 || !editorRoles.has(head.role) || head.sharedAccess === true) {
    throw new Error('The saved project is unavailable for private attachments.');
  }
  return { projectId, headers, revision: head.revision, snapshotId: head.snapshotId };
}

async function workingScope(room, signal, request) {
  const proof = room?.connection.checkpoint.getCapability();
  requireWorkingRoom(room, proof);
  const head = await readPrivateHead(room.project.id, proof.checkpointOwner, signal, request);
  requireWorkingRoom(room, proof);
  return { ...head, proof, mode: 'working', verify: () => requireWorkingRoom(room, proof) };
}

async function checkPrivateAssetQuota(response) {
  const code = await readAccountQuotaRefusal(response);
  if (code) throw Object.assign(new Error('The account could not accept this attachment.'), { code, status: response.status });
}

function verifyPendingUploads(scope, operations, restartScope) {
  const { projectId, revision, snapshotId } = scope;
  const { checkpointOwner } = scope.proof;
  function sameAccount(operation) {
    return operation.projectId === projectId && operation.checkpointOwner === checkpointOwner;
  }
  if (restartScope && !sameAccount(restartScope) || [...operations.values()].some(operation => !sameAccount(operation))) {
    throw new Error('The signed attachment upload scope has changed.');
  }
  for (const operation of operations.values()) {
    if (operation.resumable && (operation.revision !== revision || operation.snapshotId !== snapshotId)) {
      throw Object.assign(new Error('The saved version changed.'), { code: 'private-asset-upload-base-changed',
        path: operation.path, restartScope: { projectId, checkpointOwner } });
    }
  }
}

async function uploadFile(scope, { path, data, digest }, { operations, signal, request, onProgress }) {
  signal.throwIfAborted();
  scope.verify();
  const { projectId, revision, snapshotId } = scope;
  const key = JSON.stringify([path, digest]);
  const { checkpointOwner } = scope.proof;
  let operation = operations.get(key);
  if (!operation || operation.revision !== revision || operation.snapshotId !== snapshotId || operation.expiresAt <= Date.now()) {
    operation = { id: newId(), expiresAt: Infinity, projectId, revision, snapshotId, path, checkpointOwner, requireMatchingParts: true };
    operations.set(key, operation);
  }
  const reserved = await accountApiRequest(request, projects + scope.projectId + '/private-assets/uploads', {
    method: 'POST', signal,
    headers: { ...scope.headers, 'Content-Type': 'application/json',
      'X-Strata-Expected-Revision': String(scope.revision), 'Idempotency-Key': operation.id },
    body: JSON.stringify({ path, byteLength: data.byteLength, sha256: digest, snapshotId: scope.snapshotId }),
  });
  if (!reserved.ok) {
    await checkPrivateAssetQuota(reserved);
    if (reserved.status === 409 && !operation.resumable) operations.delete(key);
    throw new Error('The attachment upload could not start.');
  }
  const { uploadId, expiresAt } = await reserved.json();
  if (!idPattern.test(uploadId ?? '') || typeof expiresAt !== 'string' || !(Date.parse(expiresAt) > Date.now())) {
    throw new Error('The attachment upload timed out.');
  }
  if (operation.uploadId && operation.uploadId !== uploadId) throw new Error('The attachment reservation changed.');
  const confirmFirst = operation.uploadId === uploadId;
  operation.uploadId = uploadId;
  operation.expiresAt = Date.parse(expiresAt);
  return uploadReservedPrivateAsset(scope, { uploadId, data, digest }, { signal, request, confirmFirst, onProgress, partTransport: operation });
}

function trackPrivateAssetUpload(scope, uploadId, transferId, bytes, signal, request, onProgress) {
  const polling = new AbortController();
  const active = AbortSignal.any([signal, polling.signal]);
  const path = privateAssetUploadProgressPath(uploadId, transferId);
  let latest = 0;
  let timer = setTimeout(poll, 1500);
  function canPoll() {
    if (active.aborted) return false;
    try { scope.verify(); return true; }
    catch { return false; }
  }
  async function poll() {
    if (!canPoll()) return;
    try {
      const response = await accountApiRequest(request, path, { headers: scope.headers,
        signal: AbortSignal.any([active, AbortSignal.timeout(3000)]) });
      if (response.status === 404) return;
      if (response.status === 200) {
        const update = await response.json();
        if (!canPoll()) return;
        if (Number.isSafeInteger(update?.value) && update.value > latest && update.value <= bytes) {
          latest = update.value;
          onProgress(latest);
        }
      }
    } catch { /* The attachment receipt still determines the outcome. */ }
    if (latest < bytes && canPoll()) timer = setTimeout(poll, 1500);
  }
  return () => { clearTimeout(timer); polling.abort(); };
}

async function uploadPrivateAssetParts(upload, data, scope, signal, request, transferId, onProgress, transport) {
  const path = upload + '/parts';
  function verify() {
    signal.throwIfAborted();
    scope.verify();
  }
  let response;
  try { response = await accountApiRequest(request, path, { signal, headers: scope.headers }); }
  catch (error) {
    signal.throwIfAborted();
    // An older split-origin Worker does not grant CORS for the optional endpoint.
    if (transport.resumable) throw error;
    return false;
  }
  if (response.status === 404 || response.status === 405) {
    if (transport.requireMatchingParts && transport.resumable) throw new Error('The attachment part reservation is unavailable.');
    return false;
  }
  if (response.status !== 200) {
    await checkPrivateAssetQuota(response);
    throw new Error('Attachment progress could not be recovered.');
  }
  verify();
  const status = await response.json();
  verify();
  const count = Math.ceil(data.byteLength / privateAssetUploadPartBytes);
  if (!status || typeof status.complete !== 'boolean' || !Array.isArray(status.parts) || status.parts.length > count ||
      status.complete && status.parts.length) throw new Error('The attachment part receipt is invalid.');
  const received = new Map();
  for (const part of status.parts) {
    if (!Number.isInteger(part?.index) || part.index < 0 || part.index >= count || received.has(part.index) ||
        typeof part.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(part.sha256)) {
      throw new Error('The attachment part receipt is invalid.');
    }
    received.set(part.index, part.sha256);
  }
  if (!transport.resumable) {
    transport.resumable = true;
    transport.onResumable?.();
  }
  if (status.complete) return true;
  for (let index = 0; index < count; index++) {
    verify();
    const offset = index * privateAssetUploadPartBytes;
    const part = data.subarray(offset, offset + privateAssetUploadPartBytes);
    const hash = await sha256(part);
    verify();
    const saved = received.get(index);
    if (saved && saved !== hash) {
      if (transport.requireMatchingParts) throw new Error('A retained part does not match the attachment.');
      return false;
    }
    if (!saved) {
      const written = await accountApiRequest(request, path + '/' + index, { method: 'PUT', signal, body: new Blob([part]),
        headers: { ...scope.headers, 'Content-Type': 'application/octet-stream; sha256=' + hash +
          (transferId ? '; transfer=' + transferId : '') } });
      if (written.status !== 204) {
        await checkPrivateAssetQuota(written);
        throw new Error('The attachment part could not be uploaded.');
      }
    }
    verify();
    onProgress(offset + part.byteLength);
  }
  verify();
  const completed = await accountApiRequest(request, path, { method: 'POST', signal, headers: scope.headers });
  if (completed.status !== 204) {
    await checkPrivateAssetQuota(completed);
    throw new Error('The full attachment could not be verified.');
  }
  return true;
}

export async function uploadReservedPrivateAsset(scope, { uploadId, data, digest },
  { signal, request = fetch, confirmFirst = false, onProgress, partTransport }) {
  if (typeof uploadId !== 'string' || !idPattern.test(uploadId)) throw new Error('The attachment upload is invalid.');
  const upload = payload + 'uploads/' + uploadId;
  function verify() {
    signal?.throwIfAborted();
    scope.verify();
  }
  async function confirm(checkForExisting = false) {
    verify();
    const confirmed = await accountApiRequest(request, upload + '/confirm', { method: 'POST', signal, headers: scope.headers });
    // The payload worker returns an empty 409 only when this reserved object is absent.
    if (checkForExisting && confirmed.status === 409 && !confirmed.headers.has('Content-Type')) {
      const reader = confirmed.body?.getReader();
      if (!reader) return null;
      try {
        if ((await reader.read()).done) return null;
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      throw new Error('The private attachment upload could not be confirmed.');
    }
    if (!confirmed.ok) {
      await checkPrivateAssetQuota(confirmed);
      throw new Error('The private attachment upload could not be confirmed.');
    }
    const reference = await confirmed.json();
    if (!isPrivateAssetReference(reference) || reference.assetId !== uploadId ||
        reference.sha256 !== digest || reference.bytes !== data.byteLength) {
      throw new Error('The uploaded attachment did not match the selected file.');
    }
    verify();
    return reference;
  }

  if (confirmFirst) {
    const reference = await confirm(true);
    if (reference) return reference;
  }
  verify();
  const expiry = AbortSignal.timeout(accountUploadResponseMs);
  const uploadSignal = signal ? AbortSignal.any([signal, expiry]) : expiry;
  const transferId = onProgress && data.byteLength > 1024 * 1024 ? newId() : undefined;
  let reported = 0;
  function report(value) {
    if (value <= reported) return;
    reported = value;
    onProgress?.(reported);
  }
  const stop = transferId && trackPrivateAssetUpload(scope, uploadId, transferId, data.byteLength, uploadSignal, request, report);
  let written;
  try {
    if (partTransport && data.byteLength > privateAssetUploadPartBytes) {
      if (await uploadPrivateAssetParts(upload, data, scope, uploadSignal, request, transferId, report, partTransport)) return confirm();
      // The room or selected file may have changed while checking support for parts.
      uploadSignal.throwIfAborted();
      scope.verify();
    }
    written = await accountApiRequest(request, upload, {
      method: 'PUT', signal: uploadSignal, body: new Blob([data]),
      headers: transferId ? { ...scope.headers, 'Content-Type': 'application/octet-stream; transfer=' + transferId } : scope.headers,
    });
  } finally { if (stop) stop(); }
  if (written.status !== 204) {
    await checkPrivateAssetQuota(written);
    throw new Error('The private attachment could not be uploaded.');
  }
  return confirm();
}

async function confirmUploadScope(room, scope, signal, request, operations) {
  signal.throwIfAborted();
  const latest = await workingScope(room, signal, request);
  if (latest.proof !== scope.proof) throw new Error('The signed attachment upload scope has changed.');
  if (latest.snapshotId !== scope.snapshotId || latest.revision !== scope.revision) {
    verifyPendingUploads(latest, operations);
    throw new Error('The online project was saved during upload. Try adding the files again.');
  }
}

function privateUploadFailure(error, path) {
  if (error?.code === 'private-asset-upload-base-changed') return error;
  return Object.assign(new Error('The private attachment could not be uploaded.', { cause: error }), {
    code: accountQuotaRefusal(error?.status, error?.code) ?? 'private-asset-upload', status: error?.status, path,
  });
}

export async function stageAccountPrivateAssets(room, additions, { signal, operations, onProgress, request = fetch, restartScope }) {
  const attachments = Object.entries(additions).filter(([path, data]) => data instanceof Uint8Array && needsPrivateAsset(path, data.byteLength));
  if (!attachments.length) return additions;
  const total = attachments.reduce((sum, [, data]) => sum + data.byteLength, 0);
  const result = { ...additions };
  let read = 0;
  let path = attachments[0][0];
  onProgress?.({ phase: 'upload', path, count: 1, length: attachments.length, read, total });
  try {
    const scope = await workingScope(room, signal, request);
    verifyPendingUploads(scope, operations, restartScope);
    for (const [index, [name, data]] of attachments.entries()) {
      path = name;
      onProgress?.({ phase: 'upload', path, count: index + 1, length: attachments.length, read, total });
      result[path] = await uploadFile(scope, { path, data, digest: await sha256(data) }, { operations, signal, request,
        onProgress: onProgress && (bytes => onProgress({ phase: 'upload', path, count: index + 1, length: attachments.length,
          read: read + bytes, total })) });
      read += data.byteLength;
    }
    await confirmUploadScope(room, scope, signal, request, operations);
    return result;
  } catch (error) {
    signal.throwIfAborted();
    throw privateUploadFailure(error, path);
  }
}

function waitForPublishedAttachment(doc, files, connection, publicationObserved, signal) {
  signal.throwIfAborted();
  // A valid publication response can precede the room echo. The current room and document own this wait.
  return new Promise((resolve, reject) => {
    const aborted = () => finish(signal.reason);
    const stopRoom = connection.subscribe(observe);
    const stopCheckpoint = connection.checkpoint.subscribe(observe);
    function finish(error) {
      files.unobserve(observe);
      doc.off('destroy', observe);
      stopRoom();
      stopCheckpoint();
      signal.removeEventListener('abort', aborted);
      if (error !== undefined) reject(error);
      else resolve();
    }
    function observe() {
      try { if (publicationObserved()) finish(); }
      catch (error) { finish(error); }
    }
    files.observe(observe);
    doc.on('destroy', observe);
    signal.addEventListener('abort', aborted, { once: true });
    observe();
  });
}

export function canReplacePrivateAsset(proof, path, value) {
  return proof?.privateAssetReplacement === true && (isPrivateAssetReference(value) ||
    (proof.privateInlineReplacement === true && value instanceof Uint8Array && needsPrivateAsset(path, value.byteLength)));
}

function replacementChanged(path) {
  return Object.assign(new Error('The attachment changed before it could be replaced.'), {
    code: 'private-asset-replacement-changed', path,
  });
}

export async function replaceAccountPrivateAsset(room, doc, selection, file,
  { signal, operations, onProgress, request = fetch, restartScope }) {
  const { path, reference, proof } = selection;
  const inline = reference instanceof Uint8Array;
  const { files } = projectMaps(doc);
  function requireTarget(allowPublished = false) {
    signal.throwIfAborted();
    if (doc.isDestroyed) throw replacementChanged(path);
    requireWorkingRoom(room, proof);
    if (proof.privateAssetReplacement !== true) throw new Error('Attachment replacement is unavailable in this room.');
    const current = files.get(path);
    if (allowPublished && samePrivateAssetReference(current, selection.publication?.replacement)) return true;
    if (!canReplacePrivateAsset(proof, path, reference) ||
        !(inline ? current === reference : samePrivateAssetReference(current, reference))) throw replacementChanged(path);
    return false;
  }
  requireTarget(Boolean(selection.publication));
  function progress(phase, read) {
    onProgress?.({ phase, path, count: 1, length: 1, total: file.size, read });
  }

  if (!selection.publication) {
    if (textFile(path) || textFile(file.name) || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > fileByteLimit) {
      throw Object.assign(new Error('Choose a nonempty binary file of up to 32 MiB.'), { code: 'private-asset-replacement-input', path });
    }
    const extension = (/\.[a-z0-9]{1,12}$/i.exec(path)?.[0] ?? '').toLowerCase();
    if (extension && !file.name.toLowerCase().endsWith(extension)) {
      throw Object.assign(new Error('Choose a file with the same extension as the attachment.'), {
        code: 'private-asset-replacement-extension', path,
      });
    }
    let data;
    try { data = new Uint8Array(await readBlobBytes(file, (read) => progress('read', read), signal)); }
    catch (error) {
      signal.throwIfAborted();
      throw Object.assign(new Error('Could not read this file', { cause: error }), { code: 'project-file-read', path });
    }
    const digest = await sha256(data);
    const previous = inline
      ? { kind: 'inline-binary-v1', bytes: reference.byteLength, sha256: await sha256(reference) }
      : reference;
    requireTarget();
    if (digest === previous.sha256 && data.byteLength === previous.bytes) return false;
    const draft = snapshot(doc);
    validateFiles({ ...draft.files, [path]: data }, draft.folders);
    try {
      const scope = await workingScope(room, signal, request);
      requireTarget();
      verifyPendingUploads(scope, operations, restartScope);
      progress('upload', 0);
      const replacement = await uploadFile({ ...scope, verify: requireTarget }, { path, data, digest }, { operations, signal, request,
        onProgress: onProgress && (bytes => progress('upload', bytes)) });
      progress('upload', data.byteLength);
      requireTarget();
      selection.publication = { scope, previous, replacement };
    } catch (error) {
      requireTarget();
      throw privateUploadFailure(error, path);
    }
  }

  const { scope, previous, replacement } = selection.publication;
  progress('publish');
  try {
    const response = await accountApiRequest(request, projects + scope.projectId + '/private-assets/replacements', {
      method: 'POST', signal, headers: {
        ...scope.headers, 'Content-Type': 'application/json', 'X-Strata-Expected-Revision': String(scope.revision),
      }, body: JSON.stringify({ path, roomEpoch: proof.roomEpoch, snapshotId: scope.snapshotId, previous, replacement }),
    });
    if (!response.ok) await checkPrivateAssetQuota(response);
    if (response.status === 409) throw replacementChanged(path);
    if (!response.ok) throw new Error('The room could not accept the attachment update.');
    if (!samePrivateAssetReference((await response.json()).reference, replacement)) {
      throw new Error('The room returned a different attachment update.');
    }
    await waitForPublishedAttachment(doc, files, room.connection, () => requireTarget(true), signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error?.code === 'private-asset-replacement-changed' || accountQuotaRefusal(error?.status, error?.code)) {
      throw Object.assign(error, { path });
    }
    requireTarget(true);
    throw Object.assign(new Error('The attachment replacement could not be confirmed.', { cause: error }), {
      code: 'private-asset-publish', path,
    });
  }
  return true;
}

// Both snapshots and attachments have a verified size bound before allocation.
export async function readVerifiedAccountBytes(body, { bytes: size, sha256: digest }, signal, onBytes) {
  const bytes = new Uint8Array(size);
  const reader = body.getReader();
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  let offset = 0;
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (value.byteLength > bytes.byteLength - offset) throw new Error('The cloud file exceeded its recorded length.');
      if (!value.byteLength) continue;
      bytes.set(value, offset);
      offset += value.byteLength;
      if (offset < bytes.byteLength) onBytes?.(offset);
    }
    signal.throwIfAborted();
    if (offset !== bytes.byteLength || await sha256(bytes) !== digest) {
      throw new Error('The download did not match the saved file.');
    }
    signal.throwIfAborted();
    return bytes;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

function workingAttachmentCache(room, scope) {
  const { connection } = room;
  const previous = workingAttachmentCaches.get(connection);
  if (previous?.proof === scope.proof && previous.projectId === scope.projectId) {
    if (scope.revision < previous.revision || scope.revision === previous.revision &&
        previous.snapshotId && previous.snapshotId !== scope.snapshotId) throw new Error('The saved project changed while reading attachments.');
    if (scope.revision > previous.revision) previous.cancelReads();
    previous.revision = scope.revision;
    previous.snapshotId = scope.snapshotId;
    return previous;
  }
  previous?.clear();

  let unsubscribeStatus;
  let unsubscribeProof;
  let unsubscribeSavedHead;
  const cache = {
    proof: scope.proof, projectId: scope.projectId, snapshotId: scope.snapshotId, revision: scope.revision,
    entries: new Map(), pending: new Map(), bytes: 0, closed: false,
    reads: new AbortController(),
    cancelReads(reason = new Error('The saved project changed while reading attachments.')) {
      cache.pending.clear();
      cache.reads.abort(reason);
      if (!cache.closed) cache.reads = new AbortController();
    },
    clear(reason) {
      if (cache.closed) return;
      cache.closed = true;
      cache.entries.clear();
      cache.bytes = 0;
      workingAttachmentCaches.delete(connection);
      unsubscribeStatus?.();
      unsubscribeProof?.();
      unsubscribeSavedHead?.();
      cache.cancelReads(reason);
    },
  };
  function checkScope() {
    try { requireWorkingRoom(room, cache.proof); } catch (error) { cache.clear(error); }
  }
  workingAttachmentCaches.set(connection, cache);
  unsubscribeStatus = connection.subscribe?.(checkScope);
  unsubscribeProof = connection.checkpoint.subscribe?.(checkScope);
  unsubscribeSavedHead = connection.checkpoint.subscribeSavedHead?.(({ revision }, proof) => {
    if (cache.proof === proof && revision > cache.revision) {
      cache.revision = revision;
      cache.snapshotId = undefined;
      cache.cancelReads();
    }
  });
  return cache;
}

function workingAttachmentKey({ path, assetId, bytes, sha256 }) {
  return JSON.stringify([path, assetId, bytes, sha256]);
}

function forgetWorkingAttachment(cache, key) {
  const entry = cache.entries.get(key);
  if (!entry) return;
  cache.bytes -= entry.data.length;
  cache.entries.delete(key);
}

function workingAttachmentPaths(attachments) {
  const paths = new Set();
  let remaining = workingAttachmentLimit;
  for (const asset of attachments) {
    if (asset.bytes > remaining || paths.size >= projectFileLimit) continue;
    paths.add(asset.path);
    remaining -= asset.bytes;
  }
  return paths;
}

// Each view can leave independently. Stop the shared body only when the
// last consumer leaves or the underlying room/snapshot is invalidated.
function joinAttachmentRead(pending, signal, onBytes) {
  return new Promise((resolve, reject) => {
    const reader = { onBytes };
    function detach() {
      signal.removeEventListener('abort', abort);
      pending.readers.delete(reader);
    }
    function abort() {
      detach();
      if (!pending.readers.size) pending.controller.abort(signal.reason);
      reject(signal.reason);
    }
    pending.readers.add(reader);
    signal.addEventListener('abort', abort, { once: true });
    pending.result.then(bytes => { detach(); resolve(bytes); }, error => { detach(); reject(error); });
    if (signal.aborted) abort();
  });
}

async function readAttachment(scope, url, asset, signal, request, onBytes) {
  signal.throwIfAborted();
  scope.verify?.();
  const { headers } = scope;
  const cache = scope.cachedPaths?.has(asset.path) ? scope.cache : null;
  const key = cache && workingAttachmentKey(asset);
  const entry = cache?.entries.get(key);
  if (entry) {
    const head = await accountApiRequest(request, url, { signal, headers, method: 'HEAD' });
    // Some browsers expose an empty Fetch stream on a bodyless HEAD response.
    await head.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    scope.verify();
    if (transientAttachmentResponse(head.status)) {
      throw new TransientAttachmentReadError('The private attachment could not be read.');
    }
    if (head.status === 200 && head.headers.get('content-length') === String(asset.bytes) &&
        head.headers.get('etag') === entry.etag && cache.entries.get(key) === entry) {
      cache.entries.delete(key);
      cache.entries.set(key, entry);
      return entry.data.slice();
    }
    if (cache.entries.get(key) === entry) forgetWorkingAttachment(cache, key);
    if (head.status !== 200 && head.status !== 405) throw new Error('The private attachment could not be read.');
  }

  signal.throwIfAborted();
  scope.verify?.();
  if (!cache) return fetchAttachment(scope, url, asset, signal, request, onBytes);
  const existing = cache.pending.get(key);
  if (existing && !existing.controller.signal.aborted) {
    // Only the original requester is authorized by that GET. A later reader
    // must pass the normal HEAD check before using its own copy of the bytes.
    await joinAttachmentRead(existing, signal, onBytes);
    signal.throwIfAborted();
    scope.verify();
    if (cache.entries.has(key)) return readAttachment(scope, url, asset, signal, request);
    // Missing or weak validators cannot authorize reuse.
    return fetchAttachment(scope, url, asset, signal, request);
  }
  const controller = new AbortController();
  const pending = { controller, readers: new Set() };
  const active = AbortSignal.any([cache.reads.signal, controller.signal]);
  pending.result = fetchAttachment(scope, url, asset, active, request, offset => {
    for (const reader of pending.readers) reader.onBytes?.(offset);
  }, cache, key).finally(() => {
    if (cache.pending.get(key) === pending) cache.pending.delete(key);
  });
  cache.pending.set(key, pending);
  return joinAttachmentRead(pending, signal, onBytes);
}

async function fetchAttachment(scope, url, asset, signal, request, onBytes, cache, key) {
  const response = await accountApiRequest(request, url, { signal, headers: scope.headers, method: 'GET' });
  if (response.status !== 200 || response.headers.get('content-length') !== String(asset.bytes) || !response.body) {
    await response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    scope.verify?.();
    if (transientAttachmentResponse(response.status)) {
      throw new TransientAttachmentReadError('The private attachment could not be read.');
    }
    throw new Error('The private attachment could not be read.');
  }
  const bytes = await readVerifiedAccountBytes(response.body, asset, signal, onBytes);
  scope.verify?.();
  const etag = response.headers.get('etag');
  if (cache && !cache.closed && strongAssetTag.test(etag ?? '') && bytes.length <= workingAttachmentLimit) {
    forgetWorkingAttachment(cache, key);
    while (cache.bytes + bytes.length > workingAttachmentLimit || cache.entries.size >= projectFileLimit) {
      forgetWorkingAttachment(cache, cache.entries.keys().next().value);
    }
    // The compiler and ZIP consumers own their arrays, including on a warm read.
    cache.entries.set(key, { etag, data: bytes.slice() });
    cache.bytes += bytes.length;
  }
  return bytes;
}

export async function materializeAccountPrivateAssets(room, project, { signal, paths, request = fetch, onProgress }) {
  const privateAssets = privateProjectAssets(project);
  const attachments = paths ? privateAssets.filter(({ path }) => paths.has(path)) : privateAssets;
  let cache = workingAttachmentCaches.get(room?.connection);
  const connection = room?.connection;
  // Changing the attachment list invalidates older reads, including a replacement
  // followed by a revert while an earlier HEAD or GET is still in flight.
  const validKeys = privateAssets.map(workingAttachmentKey).sort();
  const referenceKey = validKeys.join('\n');
  const previousReferences = connection && workingAttachmentReferences.get(connection);
  const references = previousReferences?.key === referenceKey ? previousReferences : { key: referenceKey };
  if (connection && references !== previousReferences) {
    workingAttachmentReferences.set(connection, references);
    cache?.cancelReads();
  }
  if (!attachments.length) {
    if (!paths) cache?.clear();
    return project;
  }
  signal.throwIfAborted();
  const progress = attachmentProgress(attachments, onProgress);
  let scope;
  try {
    scope = await workingScope(room, signal, request);
    if (workingAttachmentReferences.get(connection) !== references) throw new Error('The project attachments changed while reading.');
    cache = workingAttachmentCache(room, scope);
    const referenced = new Set(validKeys);
    for (const key of cache.entries.keys()) if (!referenced.has(key)) forgetWorkingAttachment(cache, key);
    const verifyRoom = scope.verify;
    scope.verify = () => {
      verifyRoom();
      if (cache.closed || cache.revision !== scope.revision || cache.snapshotId !== scope.snapshotId ||
          workingAttachmentReferences.get(connection) !== references) throw new Error('The saved project changed while reading attachments.');
    };
    scope.verify();
    // Limit the same project set even for a single-file read. A larger project keeps a useful warm subset.
    const cachedPaths = workingAttachmentPaths(privateAssets);
    const active = AbortSignal.any([signal, cache.reads.signal]);
    const complete = await materialize({ ...scope, cache, cachedPaths }, project, attachments, active, request, progress);
    signal.throwIfAborted();
    scope.verify();
    return complete;
  } catch (error) {
    let preserve = false;
    if (error instanceof TransientAttachmentReadError && scope && cache === workingAttachmentCaches.get(connection)) {
      try { scope.verify(); preserve = true; } catch { /* The original read error still describes the failed operation. */ }
    }
    if (!preserve && !signal.aborted && (!scope || cache?.revision === scope.revision && cache.snapshotId === scope.snapshotId &&
        workingAttachmentReferences.get(connection) === references)) cache?.clear();
    throw error;
  }
}

export async function materializeSavedPrivateAssets(project, draft, { checkpointOwner, signal, onProgress, request = fetch, backupManifest }) {
  const attachments = privateProjectAssets(draft);
  if (!attachments.length) return draft;
  if (!idPattern.test(project?.id ?? '') || !isCheckpointOwner(checkpointOwner)) {
    throw Object.assign(new Error('Open the online project with a verified account to copy its private attachments.'), {
      code: 'private-attachment-copy-unavailable',
    });
  }
  const scope = await readPrivateHead(project.id, checkpointOwner, signal, request, backupManifest);
  if (scope.revision !== project.revision) throw new Error('The online project changed. Open the latest saved copy.');
  return materialize({ ...scope, mode: 'current', onProgress }, draft, attachments, signal, request);
}

export function materializeRetainedPrivateAssets(projectId, version, draft, options) {
  return materializeVersionAssets(projectId, version, draft, options, 'retained');
}

export function materializeDraftExportPrivateAssets(projectId, version, draft, options) {
  return materializeVersionAssets(projectId, version, draft, options, 'draft-export');
}

async function materializeVersionAssets(projectId, version, draft,
  { checkpointOwner, signal, onProgress, request = fetch }, mode) {
  const attachments = privateProjectAssets(draft);
  if (!attachments.length) return draft;
  if (!idPattern.test(projectId ?? '') || !idPattern.test(version?.snapshotId ?? '') || !isCheckpointOwner(checkpointOwner) ||
      !Number.isSafeInteger(version?.revision) || version.revision < 1 ||
      (mode === 'draft-export' && !isSavedDigest(version.sha256))) {
    throw new Error('A verified cloud version is required to download these attachments.');
  }
  const scope = { projectId, snapshotId: version.snapshotId, revision: version.revision, mode,
    ...(mode === 'draft-export' && { draftDigest: version.sha256 }),
    headers: { 'X-Strata-Checkpoint-Owner': checkpointOwner }, onProgress };
  return materialize(scope, draft, attachments, signal, request);
}

function attachmentProgress(attachments, onProgress) {
  if (!onProgress) return;
  const max = attachments.reduce((sum, { bytes }) => sum + bytes, 0);
  let value = 0;
  let reportedAt = -Infinity;
  onProgress({ phase: 'attachments', value, max });
  return (delta, finished) => {
    value += delta;
    const now = performance.now();
    if (finished || now - reportedAt >= 100) {
      reportedAt = now;
      onProgress({ phase: 'attachments', value, max });
    }
  };
}

async function materialize(scope, project, attachments, signal, request, progress = attachmentProgress(attachments, scope.onProgress)) {
  const files = { ...project.files };
  async function read(asset, active) {
    const query = new URLSearchParams({
      path: asset.path, revision: String(scope.revision), scope: scope.mode,
      ...(scope.proof && { roomEpoch: scope.proof.roomEpoch }),
      ...(scope.draftDigest && { draftDigest: scope.draftDigest }),
    });
    const url = payload + 'projects/' + scope.projectId + '/assets/' + asset.assetId + '/versions/' + scope.snapshotId + '?' + query;
    let received = 0;
    const onBytes = progress && (offset => {
      progress(offset - received, false);
      received = offset;
    });
    files[asset.path] = await readAttachment(scope, url, asset, active, request, onBytes);
    active.throwIfAborted();
    scope.verify?.();
    // A cache hit advances preparation too. Count the last bytes only after verification.
    progress?.(asset.bytes - received, true);
  }
  if (scope.mode !== 'working' || attachments.length < 2) {
    for (const asset of attachments) await read(asset, signal);
  } else {
    const stop = new AbortController();
    const active = AbortSignal.any([signal, stop.signal]);
    try {
      for (let start = 0; start < attachments.length;) {
        let end = start + 1;
        let bytes = attachments[start].bytes;
        while (end < attachments.length && end - start < attachmentReadConcurrency &&
            bytes + attachments[end].bytes <= attachmentReadWindow) {
          bytes += attachments[end++].bytes;
        }
        await Promise.all(attachments.slice(start, end).map(asset => read(asset, active)));
        start = end;
      }
    } catch (error) {
      stop.abort(error);
      throw error;
    }
  }
  return { ...project, files };
}
