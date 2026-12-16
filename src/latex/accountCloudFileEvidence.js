import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { sha256 } from './reviewExchange.js';
import { inspectSavedImagePng, isSavedImageEvidencePath, maxSavedImageEvidenceBytes, maxSavedImageEvidenceDimension,
  maxSavedImageEvidencePixels, maxSavedImageEvidenceReasonLength, savedImageEvidenceAccept, savedImageEvidenceMediaType } from './savedImageEvidence.js';
import { isSavedTextEvidencePath, maxSavedTextEvidenceBytes } from './savedTextEvidence.js';

export { isSavedTextEvidencePath, maxSavedTextEvidenceBytes };

const positive = value => Number.isSafeInteger(value) && value > 0;
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const attachmentId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const encoder = new TextEncoder();
const controlText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export async function fingerprintSavedTextEvidence(text) {
  if (typeof text !== 'string' || !text || !text.isWellFormed() || controlText.test(text)) {
    throw Object.assign(new Error('A saved UTF-8 text file is required.'), { code: 'cloud-evidence-input' });
  }
  if (text.length > maxSavedTextEvidenceBytes) {
    throw Object.assign(new Error('The saved text file is too large.'), { code: 'cloud-evidence-size' });
  }
  const bytes = encoder.encode(text);
  if (bytes.byteLength > maxSavedTextEvidenceBytes) {
    throw Object.assign(new Error('The saved text file is too large.'), { code: 'cloud-evidence-size' });
  }
  return { sha256: await sha256(bytes), byteLength: bytes.byteLength };
}

export function isSavedImageEvidenceReason(value) {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= maxSavedImageEvidenceReasonLength &&
    value.isWellFormed() && !controlText.test(value);
}

function imageInputIssue() {
  return Object.assign(new Error('A supported static PNG is required.'), { code: 'cloud-evidence-input' });
}

export async function fingerprintSavedImageEvidence(bytes, signal) {
  const { width, height, rowBytes, dataChunks } = inspectSavedImagePng(bytes);
  const maximum = rowBytes * height;
  const reader = new Blob(dataChunks).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let offset = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > maximum) throw imageInputIssue();
      // A legal scanline starts with one of the five PNG reconstruction filters.
      for (let byte = Math.ceil(offset / rowBytes) * rowBytes - offset; byte < value.length; byte += rowBytes) {
        if (value[byte] > 4) throw imageInputIssue();
      }
      offset += value.length;
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw imageInputIssue();
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (offset !== maximum) throw imageInputIssue();
  return { mediaType: savedImageEvidenceMediaType, width, height, sha256: await sha256(bytes), byteLength: bytes.byteLength };
}

function imageDimensions(image) {
  return positive(image.width) && positive(image.height) && image.width <= maxSavedImageEvidenceDimension &&
    image.height <= maxSavedImageEvidenceDimension && image.width * image.height <= maxSavedImageEvidencePixels;
}

function confirmReceipt(record, { projectId, task }, image = false) {
  const { actor } = record ?? {};
  if (!attachmentId(record?.id) || record.projectId !== projectId || record.taskId !== task.id ||
      !task.threadIds.includes(record.threadId) || !positive(record.revision) || !digest(record.sha256) ||
      !positive(record.byteLength) || record.kind !== 'project_file' ||
      !date(record.sharedAt) || record.revokedAt !== undefined && !date(record.revokedAt) ||
      !isCheckpointOwner(actor?.id) || !['owner', 'editor'].includes(actor.role) ||
      actor.displayName !== null && !(typeof actor.displayName === 'string' && actor.displayName.length <= 120) ||
      (image ? record.mediaType !== savedImageEvidenceMediaType || !isSavedImageEvidencePath(record.path) ||
        record.byteLength > maxSavedImageEvidenceBytes || !imageDimensions(record) ||
        !isSavedImageEvidenceReason(record.why) || record.why !== record.why.trim() :
        record.mediaType !== 'text/plain' || record.encoding !== 'utf-8' || !isSavedTextEvidencePath(record.path) ||
        record.byteLength > maxSavedTextEvidenceBytes)) {
    throw new Error('The saved file evidence receipt could not be confirmed.');
  }
  const { id, threadId, revision, path, sha256, byteLength, sharedAt, revokedAt } = record;
  return { id, threadId, revision, path, sha256, byteLength, sharedAt, ...(revokedAt && { revokedAt }),
    ...(image && { mediaType: record.mediaType, width: record.width, height: record.height, why: record.why }),
    actor: { id: actor.id, role: actor.role, displayName: actor.displayName } };
}

async function fileEvidenceRequest({ projectId, task, checkpointOwner }, { signal, method = 'GET', id, operation, images, request = fetch } = {}) {
  if (!identifier(projectId) || !positive(task?.id) || !isCheckpointOwner(checkpointOwner) || id !== undefined && !attachmentId(id)) {
    throw new TypeError('A verified task is required.');
  }
  const path = '/api/latex/projects/' + projectId + '/ai-tasks/' + task.id + '/shared-file-evidence' + (id ? '/' + id : '');
  const headers = { 'X-Strata-Checkpoint-Owner': checkpointOwner };
  if (images) headers.Accept = savedImageEvidenceAccept;
  if (operation) Object.assign(headers, { 'Content-Type': 'application/json', 'Idempotency-Key': operation.id });
  const response = await accountApiRequest(request, path, { method, headers, signal, ...(operation && { body: operation.body }) });
  if (!response.ok) {
    const issue = await response.json().catch(() => null);
    throw Object.assign(new Error('The saved file evidence request failed.'), { method, status: response.status, code: issue?.error });
  }
  if (method === 'DELETE' && !images) {
    if (response.status !== 204) throw new Error('Revocation could not be confirmed.');
    return;
  }
  if (response.status !== 200 && !(method === 'POST' && response.status === 201)) throw new Error('Sharing could not be confirmed.');
  return response.json();
}

export async function readCloudFileEvidence(scope, { includeImages, ...options } = {}) {
  const result = await fileEvidenceRequest(scope, { ...options, images: includeImages });
  const images = result?.imageAttachments;
  if (result?.projectId !== scope.projectId || result.taskId !== scope.task.id || !Array.isArray(result.attachments) ||
      images !== undefined && (!includeImages || !Array.isArray(images))) throw new Error('The saved file evidence list could not be confirmed.');
  const records = [...result.attachments, ...(images ?? [])];
  if (records.length > 8 || new Set(records.map(item => item?.id)).size !== records.length ||
      records.some(item => item?.revokedAt !== undefined)) throw new Error('The saved file evidence list could not be confirmed.');
  const { savedHead } = result;
  if (savedHead !== undefined && (!positive(savedHead?.revision) || !identifier(savedHead.snapshotId))) {
    throw new Error('The saved file version could not be confirmed.');
  }
  return { attachments: result.attachments.map(item => confirmReceipt(item, scope)),
    ...(images && { imageAttachments: images.map(item => confirmReceipt(item, scope, true)) }),
    ...(savedHead && { savedHead: { revision: savedHead.revision, snapshotId: savedHead.snapshotId } }) };
}

export function savedFileEvidenceAction(preview) {
  const { threadId, revision, snapshotId, path, sha256, mediaType, why } = preview;
  return { threadId, revision, snapshotId, path, sha256, ...(mediaType && { mediaType, why }) };
}

export async function shareCloudFileEvidence(scope, operation, preview, options) {
  const { threadId, revision, snapshotId, path, sha256, mediaType, why } = preview;
  const image = mediaType === savedImageEvidenceMediaType;
  if (!identifier(operation?.id) || !scope.task.threadIds.includes(threadId) || !positive(revision) || !identifier(snapshotId) ||
      !digest(sha256) || operation.body !== JSON.stringify(savedFileEvidenceAction(preview)) ||
      (image ? !isSavedImageEvidencePath(path) || !isSavedImageEvidenceReason(why) || why !== why.trim() || !imageDimensions(preview) :
        mediaType !== undefined || !isSavedTextEvidencePath(path))) {
    throw new TypeError('A reviewed saved file is required.');
  }
  const result = await fileEvidenceRequest(scope, { ...options, method: 'POST', operation, images: image });
  const receipt = confirmReceipt(result?.receipt, scope, image);
  if (receipt.threadId !== threadId || receipt.revision !== revision || receipt.path !== path || receipt.sha256 !== sha256 ||
      receipt.byteLength !== preview.byteLength || image && (receipt.width !== preview.width || receipt.height !== preview.height || receipt.why !== why)) {
    throw new Error('Sharing could not be confirmed.');
  }
  return receipt;
}

export async function revokeCloudFileEvidence(scope, id, { image, ...options } = {}) {
  if (!attachmentId(id)) throw new TypeError('A saved file evidence receipt is required.');
  const receipt = await fileEvidenceRequest(scope, { ...options, method: 'DELETE', id, images: image });
  if (image && (receipt?.id !== id || !date(receipt.revokedAt))) throw new Error('Revocation could not be confirmed.');
  return receipt;
}
